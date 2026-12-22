import base64
import binascii
import csv
import io
import json
import re
import uuid
from datetime import datetime
from urllib.parse import quote

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request
from fastapi.responses import Response
from PIL import Image

from .. import config, emailer
from ..database import get_db
from ..order_pdf import STATUS_LABELS, build_order_pdf
from ..rate_limit import client_ip, enforce_order_rate_limit
from ..schemas import OrderIn, OrderStatusIn
from ..security import (
    create_order_track_token,
    get_current_user,
    get_current_user_optional,
    require_merchant,
    verify_order_track_token,
)

router = APIRouter(prefix="/orders", tags=["orders"])

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
PREVIEW_FORMATS = {"PNG", "JPEG", "WEBP"}
ORDER_STATUSES = ("pending", "accepted", "refused", "completed")

ORDER_SELECT = (
    "SELECT o.*, c.share_code, c.selections_json, c.nom AS config_nom, "
    "p.id AS product_id, p.nom AS product_nom, p.merchant_id, "
    "u.nom AS merchant_nom, u.email AS merchant_email "
    "FROM orders o JOIN configurations c ON c.id = o.configuration_id "
    "JOIN products p ON p.id = c.product_id "
    "JOIN users u ON u.id = p.merchant_id "
)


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
    image.save(output, "WEBP", quality=85, method=6)
    result = output.getvalue()
    if len(result) > config.MAX_ORDER_PREVIEW_SIZE:
        raise HTTPException(status_code=413, detail="Aperçu 3D trop volumineux")
    return result


def _serialize_order(row) -> dict:
    row = dict(row)
    return {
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
        "merchant_nom": row.get("merchant_nom") or "",
        "selections": json.loads(row["selections_json"]),
        "preview_url": (
            f"/api/uploads/previews/{row['preview_filename']}"
            if row.get("preview_filename")
            else None
        ),
        "pdf_url": f"/api/orders/{row['id']}/pdf",
    }


def _serialize_public_order(row, token: str) -> dict:
    row = dict(row)
    return {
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
        "merchant_nom": row.get("merchant_nom") or "",
        "selections": json.loads(row["selections_json"]),
        "preview_url": (
            f"/api/uploads/previews/{row['preview_filename']}"
            if row.get("preview_filename")
            else None
        ),
        "pdf_url": f"/api/orders/track/{token}/pdf",
    }


def _base_url(request: Request) -> str:
    if config.FRONTEND_URL:
        return config.FRONTEND_URL
    return str(request.base_url).rstrip("/")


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


def _pdf_response(row) -> Response:
    row = dict(row)
    preview_path = (
        config.PREVIEWS_DIR / row["preview_filename"]
        if row.get("preview_filename")
        else None
    )
    pdf = build_order_pdf(row, preview_path)
    filename = f"devis-F3D-{row['id']}.pdf"
    return Response(
        content=pdf,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "private, no-store",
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
                "u.nom AS merchant_nom, u.email AS merchant_email "
                "FROM configurations c JOIN products p ON p.id = c.product_id "
                "JOIN users u ON u.id = p.merchant_id WHERE c.share_code = ?",
                (payload.share_code.strip(),),
            ).fetchone()
            if cfg is None:
                raise HTTPException(status_code=404, detail="Configuration introuvable")
            if not cfg["is_published"]:
                raise HTTPException(status_code=400, detail="Ce produit n'est plus disponible")
            unit_price = float(cfg["total_price"])
            total_price = round(unit_price * payload.quantity, 2)
            if preview_path is not None:
                config.PREVIEWS_DIR.mkdir(parents=True, exist_ok=True)
                preview_path.write_bytes(preview_bytes)
            cur = db.execute(
                "INSERT INTO orders (configuration_id, customer_id, customer_name, customer_email, "
                "quantity, message, unit_price, total_price, preview_filename, status) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')",
                (
                    cfg["id"],
                    user["id"] if user else None,
                    name,
                    email,
                    payload.quantity,
                    payload.message.strip(),
                    unit_price,
                    total_price,
                    preview_filename,
                ),
            )
            order_id = cur.lastrowid
            db.execute(
                "INSERT INTO notifications (user_id, order_id, type, title, body) "
                "VALUES (?, ?, 'new_order', ?, ?)",
                (
                    cfg["merchant_id"],
                    order_id,
                    f"Nouvelle demande de devis n°{order_id}",
                    f"{name} · {payload.quantity} × {cfg['product_nom']}",
                ),
            )
            row = db.execute(ORDER_SELECT + "WHERE o.id = ?", (order_id,)).fetchone()
    except Exception:
        if preview_path is not None:
            preview_path.unlink(missing_ok=True)
        raise
    order = _serialize_order(row)
    order["tracking_token"] = create_order_track_token(order["id"])
    if cfg["merchant_email"]:
        background.add_task(
            emailer.send_order_created,
            cfg["merchant_email"],
            order,
            f"{_base_url(request)}/dashboard.html#order-{order['id']}",
        )
    return order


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
    return _pdf_response(row)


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
    return _pdf_response(row)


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
        if status_changed or reply_changed:
            db.execute(
                "UPDATE orders SET status = ?, merchant_reply = ?, "
                "updated_at = datetime('now') WHERE id = ?",
                (new_status, new_reply, order_id),
            )
        row = db.execute(ORDER_SELECT + "WHERE o.id = ?", (order_id,)).fetchone()
        if row["customer_id"] and (status_changed or reply_changed):
            if reply_changed and not status_changed:
                notification_type = "reply_added"
                title = f"Réponse du commerçant — demande n°{order_id}"
                body = new_reply[:500] if new_reply else "La réponse du commerçant a été mise à jour."
            else:
                notification_type = "status_changed"
                title = f"Demande n°{order_id} : {STATUS_LABELS.get(new_status, new_status)}"
                body = "Votre demande de devis a changé de statut."
                if reply_changed and new_reply:
                    body += f"\nRéponse : {new_reply[:500]}"
            db.execute(
                "INSERT INTO notifications (user_id, order_id, type, title, body) "
                "VALUES (?, ?, ?, ?, ?)",
                (row["customer_id"], order_id, notification_type, title, body),
            )
    updated = _serialize_order(row)
    if status_changed or reply_changed:
        token = create_order_track_token(order_id)
        base = _base_url(request)
        tracking_url = f"{base}/mes-demandes.html?token={quote(token, safe='')}"
        pdf_url = f"{base}/api/orders/track/{token}/pdf"
        if old["customer_email"]:
            background.add_task(
                emailer.send_order_updated,
                old["customer_email"],
                updated,
                tracking_url,
                pdf_url,
            )
    return updated
