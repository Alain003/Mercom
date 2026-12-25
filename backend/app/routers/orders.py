import base64
import binascii
import csv
import io
import json
import re
import secrets
import uuid
from datetime import datetime
from urllib.parse import quote

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request
from fastapi.responses import Response
from PIL import Image

from .. import config, emailer, payments, push
from ..database import get_db
from ..events import broker
from ..order_pdf import PAYMENT_STATUS_LABELS, STATUS_LABELS
from ..pdf_archive import get_or_create_archive
from ..rate_limit import client_ip, enforce_order_rate_limit
from ..schemas import OrderIn, OrderQuoteIn, OrderStatusIn, PaymentIn, SimpleOrderIn
from ..security import (
    create_order_track_token,
    get_current_user,
    get_current_user_optional,
    require_merchant,
    verify_order_track_token,
)
from .notifications import create_notification

router = APIRouter(prefix="/orders", tags=["orders"])

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
PREVIEW_FORMATS = {"PNG", "JPEG", "WEBP"}
ORDER_STATUSES = ("pending", "accepted", "refused", "completed")
STOCK_HOLD_STATUSES = {"accepted", "completed"}
PAYMENT_KIND_LABELS = {"deposit": "Acompte", "balance": "Solde"}

ORDER_SELECT = (
    "SELECT o.*, c.share_code, c.selections_json, c.nom AS config_nom, "
    "p.id AS product_id, p.nom AS product_nom, p.merchant_id, p.product_type AS product_type, "
    "p.tva_rate AS product_tva_rate, p.stock_quantity AS product_stock_quantity, "
    "u.nom AS merchant_nom, u.email AS merchant_email "
    "FROM orders o JOIN configurations c ON c.id = o.configuration_id "
    "JOIN products p ON p.id = c.product_id "
    "JOIN users u ON u.id = p.merchant_id "
)


def _round_money(value) -> float:
    try:
        return round(float(value or 0), 2)
    except (TypeError, ValueError):
        return 0.0


def _decrement_stock(db, product_id: int, quantity: int) -> bool:
    cur = db.execute(
        "UPDATE products SET stock_quantity = stock_quantity - ? "
        "WHERE id = ? AND stock_quantity IS NOT NULL AND stock_quantity >= ?",
        (quantity, product_id, quantity),
    )
    return cur.rowcount == 1


def _compute_totals(
    subtotal: float,
    tva_rate: float,
    discount_type: str = "",
    discount_value: float = 0,
) -> dict:
    subtotal = _round_money(subtotal)
    tva_rate = float(tva_rate or 0)
    discount_value = float(discount_value or 0)
    if discount_type == "percent":
        discount_amount = _round_money(subtotal * min(max(discount_value, 0), 100) / 100)
    elif discount_type == "amount":
        discount_amount = _round_money(min(max(discount_value, 0), subtotal))
    else:
        discount_type = ""
        discount_value = 0.0
        discount_amount = 0.0
    taxable = _round_money(subtotal - discount_amount)
    tva_amount = _round_money(taxable * tva_rate / 100)
    total_price = _round_money(taxable + tva_amount)
    return {
        "subtotal": subtotal,
        "discount_type": discount_type,
        "discount_value": _round_money(discount_value),
        "discount_amount": discount_amount,
        "tva_rate": tva_rate,
        "tva_amount": tva_amount,
        "total_price": total_price,
    }


def _financial_fields(row) -> dict:
    row = dict(row)
    quantity = int(row.get("quantity") or 0)
    unit_price = _round_money(row.get("unit_price"))
    if row.get("subtotal") is None:
        subtotal = _round_money(unit_price * quantity)
    else:
        subtotal = _round_money(row.get("subtotal"))
    discount_type = row.get("discount_type") or ""
    discount_value = _round_money(row.get("discount_value"))
    discount_amount = _round_money(row.get("discount_amount"))
    tva_rate = float(row.get("tva_rate") or 0)
    if row.get("tva_amount") is None:
        tva_amount = _round_money((subtotal - discount_amount) * tva_rate / 100)
    else:
        tva_amount = _round_money(row.get("tva_amount"))
    total_price = _round_money(row.get("total_price"))
    payment_status = row.get("payment_status") or "unpaid"
    deposit_percent = float(row.get("deposit_percent") or 0)
    deposit_amount = _round_money(row.get("deposit_amount"))
    amount_paid = _round_money(row.get("amount_paid"))
    if payment_status in ("paid", "refunded"):
        amount_due = 0.0
    elif payment_status == "deposit_paid":
        amount_due = max(0.0, _round_money(total_price - amount_paid))
    elif deposit_amount > 0:
        amount_due = max(0.0, _round_money(deposit_amount - amount_paid))
    else:
        amount_due = max(0.0, _round_money(total_price - amount_paid))
    return {
        "subtotal": subtotal,
        "discount_type": discount_type,
        "discount_value": discount_value,
        "discount_amount": discount_amount,
        "tva_rate": tva_rate,
        "tva_amount": tva_amount,
        "total_price": total_price,
        "payment_status": payment_status,
        "payment_status_label": PAYMENT_STATUS_LABELS.get(payment_status, payment_status),
        "deposit_percent": deposit_percent,
        "deposit_amount": deposit_amount,
        "amount_paid": amount_paid,
        "amount_due": amount_due,
        "payment_reference": row.get("payment_reference") or "",
        "paid_at": row.get("paid_at"),
    }


def _normalize_preview(raw: str | None) -> bytes | None:
    if not raw:
        return None
    value = raw.strip()
    if value.startswith("data:"):
        _, _, value = value.partition(",")
    try:
        data = base64.b64decode(value, validate=True)
    except (binascii.Error, ValueError):
        raise HTTPException(status_code=400, detail="Aperçu 3D invalide")
    if not data:
        return None
    if len(data) > config.MAX_ORDER_PREVIEW_SIZE:
        raise HTTPException(status_code=413, detail="Aperçu 3D trop volumineux")
    try:
        probe = Image.open(io.BytesIO(data))
        probe.verify()
        image = Image.open(io.BytesIO(data))
        image.load()
    except Exception:
        raise HTTPException(status_code=415, detail="Aperçu 3D invalide ou corrompu")
    if image.format not in PREVIEW_FORMATS:
        raise HTTPException(status_code=415, detail="Format d'aperçu non supporté")
    if image.width > config.MAX_IMAGE_DIMENSION or image.height > config.MAX_IMAGE_DIMENSION:
        raise HTTPException(status_code=400, detail="Aperçu 3D trop grand")
    has_alpha = image.mode in ("RGBA", "LA") or "transparency" in image.info
    if image.mode not in ("RGB", "RGBA"):
        image = image.convert("RGBA" if has_alpha else "RGB")
    image.thumbnail(
        (config.MAX_ORDER_PREVIEW_DIMENSION, config.MAX_ORDER_PREVIEW_DIMENSION),
        Image.Resampling.LANCZOS,
    )
    output = io.BytesIO()
    image.save(output, "WEBP", quality=85, method=4)
    result = output.getvalue()
    if len(result) > config.MAX_ORDER_PREVIEW_SIZE:
        raise HTTPException(status_code=413, detail="Aperçu 3D trop volumineux")
    return result


def _serialize_order(row) -> dict:
    row = dict(row)
    data = {
        "id": row["id"],
        "status": row["status"],
        "quantity": row["quantity"],
        "customer_name": row["customer_name"],
        "customer_email": row["customer_email"],
        "message": row["message"],
        "unit_price": float(row["unit_price"]),
        "total_price": float(row["total_price"]),
        "created_at": row["created_at"],
        "updated_at": row.get("updated_at") or row["created_at"],
        "merchant_reply": row.get("merchant_reply") or "",
        "share_code": row["share_code"],
        "config_nom": row["config_nom"],
        "product_id": row["product_id"],
        "product_nom": row["product_nom"],
        "product_type": row.get("product_type") or "customizable",
        "merchant_nom": row.get("merchant_nom") or "",
        "selections": json.loads(row["selections_json"]),
        "preview_url": (
            f"/api/uploads/previews/{row['preview_filename']}"
            if row.get("preview_filename")
            else None
        ),
        "pdf_url": f"/api/orders/{row['id']}/pdf",
    }
    data.update(_financial_fields(row))
    return data


def _serialize_public_order(row, token: str) -> dict:
    row = dict(row)
    data = {
        "id": row["id"],
        "status": row["status"],
        "quantity": row["quantity"],
        "unit_price": float(row["unit_price"]),
        "total_price": float(row["total_price"]),
        "created_at": row["created_at"],
        "updated_at": row.get("updated_at") or row["created_at"],
        "merchant_reply": row.get("merchant_reply") or "",
        "share_code": row["share_code"],
        "config_nom": row["config_nom"],
        "product_id": row["product_id"],
        "product_nom": row["product_nom"],
        "product_type": row.get("product_type") or "customizable",
        "merchant_nom": row.get("merchant_nom") or "",
        "selections": json.loads(row["selections_json"]),
        "preview_url": (
            f"/api/uploads/previews/{row['preview_filename']}"
            if row.get("preview_filename")
            else None
        ),
        "pdf_url": f"/api/orders/track/{token}/pdf",
    }
    data.update(_financial_fields(row))
    return data


def _base_url(request: Request) -> str:
    if config.FRONTEND_URL:
        return config.FRONTEND_URL
    return str(request.base_url).rstrip("/")


def _finish_new_order(
    row,
    notification: dict,
    merchant_id: int,
    request: Request,
    background: BackgroundTasks,
    merchant_email: str,
) -> dict:
    broker.publish(merchant_id, "notification", notification)
    background.add_task(push.dispatch_notification, merchant_id, notification)
    order = _serialize_order(row)
    order["tracking_token"] = create_order_track_token(order["id"])
    if merchant_email:
        background.add_task(
            emailer.send_order_created,
            merchant_email,
            order,
            f"{_base_url(request)}/dashboard.html#order-{order['id']}",
        )
    return order


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _query_merchant_orders(db, merchant_id: int, status: str = "", q: str = ""):
    status = status.strip()
    if status and status not in ORDER_STATUSES:
        raise HTTPException(status_code=400, detail="Statut invalide")
    sql = ORDER_SELECT + "WHERE p.merchant_id = ? "
    params: list = [merchant_id]
    if status:
        sql += "AND o.status = ? "
        params.append(status)
    search = q.strip()
    if search:
        pattern = f"%{_escape_like(search)}%"
        sql += (
            "AND (o.customer_name LIKE ? ESCAPE '\\' "
            "OR o.customer_email LIKE ? ESCAPE '\\' "
            "OR p.nom LIKE ? ESCAPE '\\' "
            "OR CAST(o.id AS TEXT) LIKE ? ESCAPE '\\') "
        )
        params.extend([pattern] * 4)
    sql += "ORDER BY o.created_at DESC, o.id DESC"
    return db.execute(sql, params).fetchall()


def _find_tracked_order(db, token: str):
    order_id = verify_order_track_token(token)
    if order_id is None:
        raise HTTPException(status_code=404, detail="Demande introuvable")
    row = db.execute(ORDER_SELECT + "WHERE o.id = ?", (order_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Demande introuvable")
    return row


def _payment_due(row, kind: str) -> tuple[float, float, str]:
    row = dict(row)
    fin = _financial_fields(row)
    payment_status = fin["payment_status"]
    total_price = fin["total_price"]
    deposit_amount = fin["deposit_amount"]
    amount_paid = fin["amount_paid"]
    if payment_status == "refunded":
        raise HTTPException(status_code=400, detail="Cette demande a été remboursée")
    if payment_status == "paid":
        raise HTTPException(status_code=400, detail="Cette demande est déjà payée")
    if row["status"] not in ("accepted", "completed"):
        raise HTTPException(
            status_code=400,
            detail="Cette demande doit être acceptée avant de pouvoir être payée",
        )
    if kind == "deposit":
        if deposit_amount <= 0:
            raise HTTPException(
                status_code=400, detail="Aucun acompte n'est demandé pour cette demande"
            )
        if payment_status not in ("unpaid", "deposit_paid"):
            raise HTTPException(status_code=400, detail="Paiement impossible pour ce statut")
        if payment_status == "deposit_paid" or amount_paid >= deposit_amount - 0.005:
            raise HTTPException(status_code=400, detail="L'acompte est déjà réglé")
        due = _round_money(deposit_amount - amount_paid)
        new_paid = _round_money(amount_paid + due)
        new_status = "paid" if new_paid >= total_price - 0.005 else "deposit_paid"
    else:
        if payment_status == "deposit_paid":
            due = _round_money(total_price - amount_paid)
        elif payment_status == "unpaid":
            if deposit_amount > 0 and amount_paid < deposit_amount - 0.005:
                raise HTTPException(
                    status_code=400, detail="Réglez d'abord l'acompte demandé"
                )
            due = _round_money(total_price - amount_paid)
        else:
            raise HTTPException(status_code=400, detail="Paiement impossible pour ce statut")
        if due <= 0:
            raise HTTPException(status_code=400, detail="Le solde est déjà réglé")
        new_paid = _round_money(amount_paid + due)
        new_status = "paid"
    return due, new_paid, new_status


def _apply_payment(
    db,
    row,
    kind: str,
    *,
    reference: str | None = None,
    provider: str = "simulated",
    expected_amount: float | None = None,
) -> tuple:
    row = dict(row)
    order_id = row["id"]
    due, new_paid, new_status = _payment_due(row, kind)
    if expected_amount is not None and abs(float(expected_amount) - due) > 0.005:
        raise HTTPException(
            status_code=409,
            detail="Le montant dû a changé depuis l'ouverture du paiement",
        )
    simulated = provider == "simulated"
    if not reference:
        prefix = "SIM" if simulated else "PAY"
        reference = f"{prefix}-{order_id}-{uuid.uuid4().hex[:8].upper()}"
    db.execute(
        "UPDATE orders SET payment_status = ?, amount_paid = ?, payment_reference = ?, "
        "paid_at = datetime('now'), updated_at = datetime('now') WHERE id = ?",
        (new_status, new_paid, reference, order_id),
    )
    label = PAYMENT_KIND_LABELS.get(kind, "Paiement")
    notif_title = (
        f"Paiement simulé reçu — demande n°{order_id}"
        if simulated
        else f"Paiement reçu — demande n°{order_id}"
    )
    notification = create_notification(
        db,
        row["merchant_id"],
        order_id,
        "payment_received",
        notif_title,
        f"{label} de {due:.2f} MGA réglé (référence {reference}).",
    )
    updated_row = db.execute(ORDER_SELECT + "WHERE o.id = ?", (order_id,)).fetchone()
    payment = {
        "simulated": simulated,
        "provider": provider,
        "kind": kind,
        "amount": due,
        "reference": reference,
        "status": new_status,
    }
    return updated_row, payment, notification


def _start_stripe_checkout(
    request: Request, row, kind: str, token: str | None = None
) -> tuple:
    snapshot = dict(row)
    try:
        due, _, _ = _payment_due(snapshot, kind)
        base = _base_url(request)
        query = f"token={quote(token, safe='')}&" if token else ""
        success_url = (
            f"{base}/mes-demandes.html?{query}payment=success"
            "&session_id={CHECKOUT_SESSION_ID}"
        )
        cancel_url = f"{base}/mes-demandes.html?{query}payment=cancel"
        session = payments.create_checkout_session(
            snapshot,
            kind,
            due,
            success_url=success_url,
            cancel_url=cancel_url,
        )
    except payments.PaymentError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc))
    with get_db() as db:
        current = db.execute(
            ORDER_SELECT + "WHERE o.id = ?", (snapshot["id"],)
        ).fetchone()
        if current is None:
            raise HTTPException(status_code=404, detail="Demande introuvable")
        due_now, _, _ = _payment_due(current, kind)
        if abs(due_now - due) > 0.005:
            raise HTTPException(
                status_code=409,
                detail="Le montant dû a changé, relancez le paiement",
            )
        currency = (config.STRIPE_CURRENCY or "mga").lower()
        payments.save_payment_session(
            db,
            snapshot["id"],
            kind,
            due,
            currency,
            session["id"],
            session.get("payment_intent") or "",
        )
        updated_row = db.execute(
            ORDER_SELECT + "WHERE o.id = ?", (snapshot["id"],)
        ).fetchone()
    payment = {
        "simulated": False,
        "provider": "stripe",
        "kind": kind,
        "amount": due,
        "currency": currency.upper(),
        "reference": session["id"],
        "session_id": session["id"],
        "checkout_url": session["url"],
        "status": "requires_payment",
    }
    return updated_row, payment


def _tracking_urls(request: Request, order_id: int) -> tuple[str, str]:
    token = create_order_track_token(order_id)
    base = _base_url(request)
    tracking_url = f"{base}/mes-demandes.html?token={quote(token, safe='')}"
    pdf_url = f"{base}/api/orders/track/{token}/pdf"
    return tracking_url, pdf_url


def _pdf_response(row, archive: dict) -> Response:
    row = dict(row)
    pdf = archive["pdf"]
    filename = f"devis-F3D-{row['id']}.pdf"
    return Response(
        content=pdf,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "private, no-store",
            "X-PDF-Version": str(archive.get("version", "")),
            "X-PDF-SHA256": str(archive.get("sha256", "")),
            "X-PDF-Archived": "reuse" if archive.get("reused") else "new",
        },
    )


def _csv_safe(value) -> str:
    text = "" if value is None else str(value)
    if text.startswith(("=", "+", "-", "@", "\t", "\r")):
        return "'" + text
    return text


def _csv_number(value) -> str:
    try:
        return f"{float(value):.2f}".replace(".", ",")
    except (TypeError, ValueError):
        return "0,00"


@router.post("", status_code=201)
def create_order(
    payload: OrderIn,
    request: Request,
    background: BackgroundTasks,
    user: dict | None = Depends(get_current_user_optional),
):
    enforce_order_rate_limit(client_ip(request))
    if payload.website.strip():
        raise HTTPException(status_code=400, detail="Demande invalide")
    name = payload.customer_name.strip()
    email = payload.customer_email.strip().lower()
    if not name:
        raise HTTPException(status_code=400, detail="Le nom est requis")
    if not EMAIL_RE.match(email):
        raise HTTPException(status_code=400, detail="Adresse e-mail invalide")
    preview_bytes = _normalize_preview(payload.preview_image)
    preview_filename = f"{uuid.uuid4().hex}.webp" if preview_bytes else None
    preview_path = config.PREVIEWS_DIR / preview_filename if preview_filename else None
    try:
        with get_db() as db:
            cfg = db.execute(
                "SELECT c.*, p.is_published, p.merchant_id, p.nom AS product_nom, "
                "p.tva_rate, p.stock_quantity, "
                "u.nom AS merchant_nom, u.email AS merchant_email "
                "FROM configurations c JOIN products p ON p.id = c.product_id "
                "JOIN users u ON u.id = p.merchant_id WHERE c.share_code = ?",
                (payload.share_code.strip(),),
            ).fetchone()
            if cfg is None:
                raise HTTPException(status_code=404, detail="Configuration introuvable")
            if not cfg["is_published"]:
                raise HTTPException(status_code=400, detail="Ce produit n'est plus disponible")
            stock = cfg["stock_quantity"]
            if stock is not None and payload.quantity > stock:
                raise HTTPException(
                    status_code=400,
                    detail=(
                        f"Stock insuffisant : {stock} unité"
                        + ("s" if stock > 1 else "")
                        + " disponible"
                        + ("s" if stock > 1 else "")
                    ),
                )
            unit_price = _round_money(cfg["total_price"])
            subtotal = _round_money(unit_price * payload.quantity)
            tva_rate = float(cfg["tva_rate"] or 0)
            totals = _compute_totals(subtotal, tva_rate)
            total_price = totals["total_price"]
            if preview_path is not None:
                config.PREVIEWS_DIR.mkdir(parents=True, exist_ok=True)
                preview_path.write_bytes(preview_bytes)
            cur = db.execute(
                "INSERT INTO orders (configuration_id, customer_id, customer_name, customer_email, "
                "quantity, message, unit_price, subtotal, discount_type, discount_value, "
                "discount_amount, tva_rate, tva_amount, total_price, preview_filename, status, "
                "payment_status) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', 0, 0, ?, ?, ?, ?, 'pending', 'unpaid')",
                (
                    cfg["id"],
                    user["id"] if user else None,
                    name,
                    email,
                    payload.quantity,
                    payload.message.strip(),
                    unit_price,
                    subtotal,
                    tva_rate,
                    totals["tva_amount"],
                    total_price,
                    preview_filename,
                ),
            )
            order_id = cur.lastrowid
            merchant_id = cfg["merchant_id"]
            notification = create_notification(
                db,
                merchant_id,
                order_id,
                "new_order",
                f"Nouvelle demande de devis n°{order_id}",
                f"{name} · {payload.quantity} × {cfg['product_nom']}",
            )
            row = db.execute(ORDER_SELECT + "WHERE o.id = ?", (order_id,)).fetchone()
    except Exception:
        if preview_path is not None:
            preview_path.unlink(missing_ok=True)
        raise
    return _finish_new_order(
        row, notification, merchant_id, request, background, cfg["merchant_email"]
    )


@router.post("/simple", status_code=201)
def create_simple_order(
    payload: SimpleOrderIn,
    request: Request,
    background: BackgroundTasks,
    user: dict | None = Depends(get_current_user_optional),
):
    enforce_order_rate_limit(client_ip(request))
    if payload.website.strip():
        raise HTTPException(status_code=400, detail="Demande invalide")
    name = payload.customer_name.strip()
    email = payload.customer_email.strip().lower()
    if not name:
        raise HTTPException(status_code=400, detail="Le nom est requis")
    if not EMAIL_RE.match(email):
        raise HTTPException(status_code=400, detail="Adresse e-mail invalide")
    with get_db() as db:
        row = db.execute(
            "SELECT p.*, u.nom AS merchant_nom, u.email AS merchant_email "
            "FROM products p JOIN users u ON u.id = p.merchant_id WHERE p.id = ?",
            (payload.product_id,),
        ).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Produit introuvable")
        product = dict(row)
        if product.get("product_type") != "simple":
            raise HTTPException(
                status_code=400,
                detail="Ce produit n'est pas un produit simple",
            )
        if not product["is_published"]:
            raise HTTPException(status_code=400, detail="Ce produit n'est plus disponible")
        stock = product["stock_quantity"]
        if stock is not None and payload.quantity > stock:
            raise HTTPException(
                status_code=400,
                detail=(
                    f"Stock insuffisant : {stock} unité"
                    + ("s" if stock > 1 else "")
                    + " disponible"
                    + ("s" if stock > 1 else "")
                ),
            )
        unit_price = _round_money(product["base_price"])
        subtotal = _round_money(unit_price * payload.quantity)
        tva_rate = float(product["tva_rate"] or 0)
        totals = _compute_totals(subtotal, tva_rate)
        share_code = secrets.token_urlsafe(8)
        while db.execute(
            "SELECT 1 FROM configurations WHERE share_code = ?", (share_code,)
        ).fetchone():
            share_code = secrets.token_urlsafe(8)
        user_id = user["id"] if user else None
        cur_cfg = db.execute(
            "INSERT INTO configurations "
            "(share_code, product_id, user_id, nom, selections_json, total_price) "
            "VALUES (?, ?, ?, '', '[]', ?)",
            (share_code, product["id"], user_id, unit_price),
        )
        order_cur = db.execute(
            "INSERT INTO orders (configuration_id, customer_id, customer_name, "
            "customer_email, quantity, message, unit_price, subtotal, discount_type, "
            "discount_value, discount_amount, tva_rate, tva_amount, total_price, "
            "preview_filename, status, payment_status) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', 0, 0, ?, ?, ?, NULL, 'pending', 'unpaid')",
            (
                cur_cfg.lastrowid,
                user_id,
                name,
                email,
                payload.quantity,
                payload.message.strip(),
                unit_price,
                subtotal,
                tva_rate,
                totals["tva_amount"],
                totals["total_price"],
            ),
        )
        order_id = order_cur.lastrowid
        merchant_id = product["merchant_id"]
        notification = create_notification(
            db,
            merchant_id,
            order_id,
            "new_order",
            f"Nouvelle demande de devis n°{order_id}",
            f"{name} · {payload.quantity} × {product['nom']}",
        )
        order_row = db.execute(
            ORDER_SELECT + "WHERE o.id = ?", (order_id,)
        ).fetchone()
    return _finish_new_order(
        order_row, notification, merchant_id, request, background, product["merchant_email"]
    )


@router.get("")
def list_orders(
    status: str = "",
    q: str = Query("", max_length=100),
    user: dict = Depends(require_merchant),
):
    with get_db() as db:
        rows = _query_merchant_orders(db, user["id"], status, q)
    return [_serialize_order(r) for r in rows]


@router.get("/pending-count")
def pending_orders_count(user: dict = Depends(require_merchant)):
    with get_db() as db:
        row = db.execute(
            "SELECT COUNT(*) AS total FROM orders o "
            "JOIN configurations c ON c.id = o.configuration_id "
            "JOIN products p ON p.id = c.product_id "
            "WHERE p.merchant_id = ? AND o.status = 'pending'",
            (user["id"],),
        ).fetchone()
    return {"pending": int(row["total"]) if row else 0}


@router.get("/mine")
def my_orders(user: dict = Depends(get_current_user)):
    with get_db() as db:
        rows = db.execute(
            ORDER_SELECT + "WHERE o.customer_id = ? ORDER BY o.created_at DESC, o.id DESC",
            (user["id"],),
        ).fetchall()
    return [_serialize_order(r) for r in rows]


@router.get("/export.csv")
def export_orders_csv(
    request: Request,
    status: str = "",
    q: str = Query("", max_length=100),
    user: dict = Depends(require_merchant),
):
    with get_db() as db:
        rows = _query_merchant_orders(db, user["id"], status, q)
    base = _base_url(request)
    output = io.StringIO(newline="")
    output.write("\ufeff")
    writer = csv.writer(output, delimiter=";", lineterminator="\r\n")
    writer.writerow(
        [
            "Numéro",
            "Date",
            "Statut",
            "Client",
            "E-mail",
            "Produit",
            "Quantité",
            "Prix unitaire",
            "Total",
            "Message",
            "Réponse commerçant",
            "Code de partage",
            "Aperçu",
            "Sous-total HT",
            "Type de remise",
            "Valeur remise",
            "Remise",
            "TVA (%)",
            "Montant TVA",
            "Total TTC",
            "Acompte (%)",
            "Acompte demandé",
            "Montant payé",
            "Reste à payer",
            "Statut paiement",
        ]
    )
    for row in rows:
        data = _serialize_order(row)
        preview = base + data["preview_url"] if data["preview_url"] else ""
        writer.writerow(
            [
                data["id"],
                data["created_at"],
                STATUS_LABELS.get(data["status"], data["status"]),
                _csv_safe(data["customer_name"]),
                _csv_safe(data["customer_email"]),
                _csv_safe(data["product_nom"]),
                data["quantity"],
                _csv_number(data["unit_price"]),
                _csv_number(data["total_price"]),
                _csv_safe(data["message"]),
                _csv_safe(data["merchant_reply"]),
                _csv_safe(data["share_code"]),
                _csv_safe(preview),
                _csv_number(data["subtotal"]),
                _csv_safe(data["discount_type"]),
                _csv_number(data["discount_value"]),
                _csv_number(data["discount_amount"]),
                _csv_number(data["tva_rate"]),
                _csv_number(data["tva_amount"]),
                _csv_number(data["total_price"]),
                _csv_number(data["deposit_percent"]),
                _csv_number(data["deposit_amount"]),
                _csv_number(data["amount_paid"]),
                _csv_number(data["amount_due"]),
                PAYMENT_STATUS_LABELS.get(data["payment_status"], data["payment_status"]),
            ]
        )
    filename = f"demandes-devis-{datetime.now().strftime('%Y-%m-%d')}.csv"
    return Response(
        content=output.getvalue().encode("utf-8"),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.get("/track/{token}")
def track_order(token: str):
    with get_db() as db:
        row = _find_tracked_order(db, token)
    return _serialize_public_order(row, token)


@router.get("/track/{token}/pdf")
def track_order_pdf(token: str):
    with get_db() as db:
        row = _find_tracked_order(db, token)
        archive = get_or_create_archive(db, row)
    return _pdf_response(row, archive)


@router.post("/track/{token}/pay")
def pay_tracked_order(
    token: str,
    payload: PaymentIn,
    request: Request,
    background: BackgroundTasks,
):
    with get_db() as db:
        row = _find_tracked_order(db, token)
    if payments.is_stripe_mode():
        updated_row, payment = _start_stripe_checkout(
            request, row, payload.kind, token=token
        )
        data = _serialize_public_order(updated_row, token)
        data["payment"] = payment
        return data
    with get_db() as db:
        row = _find_tracked_order(db, token)
        notify_user_id = row["merchant_id"]
        updated_row, payment, notification = _apply_payment(db, row, payload.kind)
    broker.publish(notify_user_id, "notification", notification)
    background.add_task(push.dispatch_notification, notify_user_id, notification)
    data = _serialize_public_order(updated_row, token)
    data["payment"] = payment
    if row["customer_email"]:
        tracking_url, pdf_url = _tracking_urls(request, row["id"])
        background.add_task(
            emailer.send_payment_receipt,
            row["customer_email"],
            data,
            payment,
            tracking_url,
            pdf_url,
        )
    return data


@router.get("/{order_id}/pdf")
def get_order_pdf(order_id: int, user: dict = Depends(get_current_user)):
    with get_db() as db:
        row = db.execute(ORDER_SELECT + "WHERE o.id = ?", (order_id,)).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Demande introuvable")
        is_merchant = user["role"] == "merchant" and row["merchant_id"] == user["id"]
        is_customer = row["customer_id"] == user["id"]
        if not is_merchant and not is_customer:
            raise HTTPException(status_code=404, detail="Demande introuvable")
        archive = get_or_create_archive(db, row)
    return _pdf_response(row, archive)


@router.patch("/{order_id}/quote")
def update_order_quote(
    order_id: int,
    payload: OrderQuoteIn,
    request: Request,
    background: BackgroundTasks,
    user: dict = Depends(require_merchant),
):
    with get_db() as db:
        old = db.execute(ORDER_SELECT + "WHERE o.id = ?", (order_id,)).fetchone()
        if old is None or old["merchant_id"] != user["id"]:
            raise HTTPException(status_code=404, detail="Demande introuvable")
        if old["status"] not in ("pending", "accepted"):
            raise HTTPException(
                status_code=400,
                detail="Une demande clôturée ne peut plus être modifiée",
            )
        old_fin = _financial_fields(old)
        if old_fin["payment_status"] != "unpaid" or old_fin["amount_paid"] > 0:
            raise HTTPException(
                status_code=400,
                detail="Un paiement a déjà été enregistré pour cette demande",
            )
        if payload.discount_type == "" and payload.discount_value > 0:
            raise HTTPException(
                status_code=400, detail="Choisissez un type de remise pour appliquer un montant"
            )
        if payload.discount_type == "percent" and payload.discount_value > 100:
            raise HTTPException(status_code=400, detail="La remise en pourcentage est limitée à 100 %")
        totals = _compute_totals(
            old_fin["subtotal"],
            old_fin["tva_rate"],
            payload.discount_type,
            payload.discount_value,
        )
        deposit_percent = float(payload.deposit_percent)
        deposit_amount = _round_money(totals["total_price"] * deposit_percent / 100)
        changed = (
            old_fin["discount_type"] != totals["discount_type"]
            or abs(old_fin["discount_value"] - totals["discount_value"]) > 0.001
            or abs(old_fin["discount_amount"] - totals["discount_amount"]) > 0.001
            or abs(old_fin["tva_amount"] - totals["tva_amount"]) > 0.001
            or abs(old_fin["total_price"] - totals["total_price"]) > 0.001
            or abs(old_fin["deposit_percent"] - deposit_percent) > 0.001
            or abs(old_fin["deposit_amount"] - deposit_amount) > 0.001
        )
        notification = None
        notify_user_id = None
        if changed:
            db.execute(
                "UPDATE orders SET discount_type = ?, discount_value = ?, discount_amount = ?, "
                "tva_amount = ?, total_price = ?, deposit_percent = ?, deposit_amount = ?, "
                "payment_status = 'unpaid', updated_at = datetime('now') WHERE id = ?",
                (
                    totals["discount_type"],
                    totals["discount_value"],
                    totals["discount_amount"],
                    totals["tva_amount"],
                    totals["total_price"],
                    deposit_percent,
                    deposit_amount,
                    order_id,
                ),
            )
            if old["customer_id"]:
                body = (
                    f"Nouveau total TTC : {totals['total_price']:.2f} MGA."
                    + (
                        f" Acompte demandé : {deposit_amount:.2f} MGA ({deposit_percent:g} %)."
                        if deposit_amount > 0
                        else ""
                    )
                )
                notify_user_id = old["customer_id"]
                notification = create_notification(
                    db,
                    notify_user_id,
                    order_id,
                    "quote_updated",
                    f"Devis mis à jour — demande n°{order_id}",
                    body,
                )
        row = db.execute(ORDER_SELECT + "WHERE o.id = ?", (order_id,)).fetchone()
    if notification:
        broker.publish(notify_user_id, "notification", notification)
        background.add_task(push.dispatch_notification, notify_user_id, notification)
    updated = _serialize_order(row)
    if changed and old["customer_email"]:
        tracking_url, pdf_url = _tracking_urls(request, order_id)
        background.add_task(
            emailer.send_order_updated,
            old["customer_email"],
            updated,
            tracking_url,
            pdf_url,
        )
    return updated


@router.post("/{order_id}/pay")
def pay_order(
    order_id: int,
    payload: PaymentIn,
    request: Request,
    background: BackgroundTasks,
    user: dict = Depends(get_current_user),
):
    with get_db() as db:
        row = db.execute(ORDER_SELECT + "WHERE o.id = ?", (order_id,)).fetchone()
        if row is None or row["customer_id"] != user["id"]:
            raise HTTPException(status_code=404, detail="Demande introuvable")
    if payments.is_stripe_mode():
        updated_row, payment = _start_stripe_checkout(request, row, payload.kind)
        data = _serialize_order(updated_row)
        data["payment"] = payment
        return data
    with get_db() as db:
        row = db.execute(ORDER_SELECT + "WHERE o.id = ?", (order_id,)).fetchone()
        if row is None or row["customer_id"] != user["id"]:
            raise HTTPException(status_code=404, detail="Demande introuvable")
        notify_user_id = row["merchant_id"]
        updated_row, payment, notification = _apply_payment(db, row, payload.kind)
    broker.publish(notify_user_id, "notification", notification)
    background.add_task(push.dispatch_notification, notify_user_id, notification)
    data = _serialize_order(updated_row)
    data["payment"] = payment
    if row["customer_email"]:
        tracking_url, pdf_url = _tracking_urls(request, order_id)
        background.add_task(
            emailer.send_payment_receipt,
            row["customer_email"],
            data,
            payment,
            tracking_url,
            pdf_url,
        )
    return data


@router.patch("/{order_id}/status")
def update_order_status(
    order_id: int,
    payload: OrderStatusIn,
    request: Request,
    background: BackgroundTasks,
    user: dict = Depends(require_merchant),
):
    if payload.status is None and payload.merchant_reply is None:
        raise HTTPException(status_code=400, detail="Aucune modification fournie")
    refunded_stripe_ids: list[int] = []
    if payments.is_stripe_mode():
        with get_db() as db:
            pre = db.execute(ORDER_SELECT + "WHERE o.id = ?", (order_id,)).fetchone()
            if pre is None or pre["merchant_id"] != user["id"]:
                raise HTTPException(status_code=404, detail="Demande introuvable")
            target_status = payload.status or pre["status"]
            pre_payment_status = pre["payment_status"] or "unpaid"
            refund_sessions = []
            if target_status == "refused" and pre_payment_status in ("deposit_paid", "paid"):
                refund_sessions = [
                    dict(session)
                    for session in db.execute(
                        "SELECT * FROM payment_sessions WHERE order_id = ? AND status = 'paid' "
                        "ORDER BY id",
                        (order_id,),
                    ).fetchall()
                ]
                if not refund_sessions:
                    raise HTTPException(
                        status_code=502,
                        detail="Paiement Stripe introuvable pour le remboursement",
                    )
        for session in refund_sessions:
            try:
                payments.create_refund(session)
            except payments.PaymentError as exc:
                raise HTTPException(status_code=exc.status_code, detail=str(exc))
            refunded_stripe_ids.append(session["id"])
    with get_db() as db:
        old = db.execute(ORDER_SELECT + "WHERE o.id = ?", (order_id,)).fetchone()
        if old is None or old["merchant_id"] != user["id"]:
            raise HTTPException(status_code=404, detail="Demande introuvable")
        new_status = payload.status or old["status"]
        new_reply = (
            (old["merchant_reply"] or "")
            if payload.merchant_reply is None
            else payload.merchant_reply.strip()
        )
        old_reply = old["merchant_reply"] or ""
        status_changed = new_status != old["status"]
        reply_changed = new_reply != old_reply
        refunded = False
        payment_status = old["payment_status"] or "unpaid"
        if new_status == "refused" and payment_status in ("deposit_paid", "paid"):
            payment_status = "refunded"
            refunded = True
        reopened_after_refund = (
            status_changed and payment_status == "refunded" and new_status != "refused"
        )
        if reopened_after_refund:
            payment_status = "unpaid"
        if status_changed:
            stock_before = old["status"] in STOCK_HOLD_STATUSES
            stock_after = new_status in STOCK_HOLD_STATUSES
            if stock_before != stock_after:
                if stock_after:
                    if not _decrement_stock(db, old["product_id"], old["quantity"]):
                        current = db.execute(
                            "SELECT stock_quantity FROM products WHERE id = ?",
                            (old["product_id"],),
                        ).fetchone()
                        remaining = current["stock_quantity"] if current else None
                        if remaining is not None:
                            remaining = max(0, int(remaining))
                            raise HTTPException(
                                status_code=400,
                                detail=(
                                    "Stock insuffisant pour accepter cette demande : "
                                    f"{remaining} unité"
                                    + ("s" if remaining > 1 else "")
                                    + " disponible"
                                    + ("s" if remaining > 1 else "")
                                ),
                            )
                else:
                    db.execute(
                        "UPDATE products SET stock_quantity = stock_quantity + ? "
                        "WHERE id = ? AND stock_quantity IS NOT NULL",
                        (old["quantity"], old["product_id"]),
                    )
        if refunded and payments.is_stripe_mode():
            for session_id in refunded_stripe_ids:
                db.execute(
                    "UPDATE payment_sessions SET status = 'refunded', "
                    "refunded_at = datetime('now') WHERE id = ?",
                    (session_id,),
                )
        if status_changed or reply_changed or refunded:
            db.execute(
                "UPDATE orders SET status = ?, merchant_reply = ?, payment_status = ?, "
                "updated_at = datetime('now') WHERE id = ?",
                (new_status, new_reply, payment_status, order_id),
            )
        if reopened_after_refund:
            db.execute(
                "UPDATE orders SET amount_paid = 0, payment_reference = '', paid_at = NULL "
                "WHERE id = ?",
                (order_id,),
            )
        row = db.execute(ORDER_SELECT + "WHERE o.id = ?", (order_id,)).fetchone()
        if row["customer_id"] and (status_changed or reply_changed or refunded):
            if reply_changed and not status_changed and not refunded:
                notification_type = "reply_added"
                title = f"Réponse du commerçant — demande n°{order_id}"
                body = new_reply[:500] if new_reply else "La réponse du commerçant a été mise à jour."
            else:
                notification_type = "status_changed"
                title = f"Demande n°{order_id} : {STATUS_LABELS.get(new_status, new_status)}"
                body = "Votre demande de devis a changé de statut."
                if reopened_after_refund:
                    body += "\nPaiement remboursé : un nouveau règlement est requis."
                if reply_changed and new_reply:
                    body += f"\nRéponse : {new_reply[:500]}"
                if refunded:
                    body += (
                        "\nPaiement remboursé via Stripe."
                        if payments.is_stripe_mode()
                        else "\nPaiement simulé remboursé."
                    )
            notification = create_notification(
                db,
                row["customer_id"],
                order_id,
                notification_type,
                title,
                body,
            )
        else:
            notification = None
        notify_user_id = row["customer_id"] if notification else None
    if notification:
        broker.publish(notify_user_id, "notification", notification)
        background.add_task(push.dispatch_notification, notify_user_id, notification)
    updated = _serialize_order(row)
    if status_changed or reply_changed or refunded:
        tracking_url, pdf_url = _tracking_urls(request, order_id)
        if old["customer_email"]:
            background.add_task(
                emailer.send_order_updated,
                old["customer_email"],
                updated,
                tracking_url,
                pdf_url,
            )
    return updated
