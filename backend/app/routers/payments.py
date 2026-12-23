import hashlib
import json

from fastapi import APIRouter, BackgroundTasks, HTTPException, Request

from .. import emailer, payments, push
from ..database import get_db
from ..events import broker
from .notifications import create_notification
from .orders import (
    ORDER_SELECT,
    _apply_payment,
    _serialize_order,
    _tracking_urls,
)

router = APIRouter(prefix="/payments", tags=["payments"])


@router.get("/config")
def payment_config():
    return payments.public_config()


def _intent_id(obj: dict) -> str:
    intent = obj.get("payment_intent")
    if isinstance(intent, dict):
        return str(intent.get("id") or "")
    return str(intent or "")


def _finish_event(
    db,
    event_row_id: int,
    status: str,
    *,
    order_id: int | None = None,
    session_id: str = "",
) -> None:
    short_session = (session_id or "")[:255]
    db.execute(
        "UPDATE payment_events SET status = ?, order_id = COALESCE(?, order_id), "
        "session_id = CASE WHEN ? <> '' THEN ? ELSE session_id END, "
        "processed_at = datetime('now') WHERE id = ?",
        (status, order_id, short_session, short_session, event_row_id),
    )


def _process_checkout_session(db, event_type: str, obj: dict, event_row_id: int) -> dict:
    session_id = str(obj.get("id") or "")[:255]
    metadata = obj.get("metadata") if isinstance(obj.get("metadata"), dict) else {}
    session_row = db.execute(
        "SELECT * FROM payment_sessions WHERE session_id = ?", (session_id,)
    ).fetchone()
    if session_row is None:
        _finish_event(db, event_row_id, "ignored", session_id=session_id)
        return {"result": "ignored", "reason": "session_inconnue", "session_id": session_id}
    session_row = dict(session_row)
    order_id = session_row["order_id"]
    metadata_order = str(metadata.get("order_id") or "")
    metadata_kind = str(metadata.get("kind") or "")
    if metadata_order and metadata_order != str(order_id):
        _finish_event(db, event_row_id, "error", order_id=order_id, session_id=session_id)
        return {"result": "error", "reason": "metadata_invalide", "order_id": order_id}
    if metadata_kind and metadata_kind != session_row["kind"]:
        _finish_event(db, event_row_id, "error", order_id=order_id, session_id=session_id)
        return {"result": "error", "reason": "metadata_invalide", "order_id": order_id}
    payment_status = str(obj.get("payment_status") or "").lower()
    if event_type == "checkout.session.completed" and payment_status != "paid":
        _finish_event(db, event_row_id, "ignored", order_id=order_id, session_id=session_id)
        return {
            "result": "ignored",
            "reason": "paiement_non_regle",
            "order_id": order_id,
            "session_id": session_id,
        }
    if session_row["status"] in ("paid", "refunded"):
        _finish_event(db, event_row_id, "ignored", order_id=order_id, session_id=session_id)
        return {
            "result": "ignored",
            "reason": "session_deja_traitee",
            "order_id": order_id,
            "session_id": session_id,
        }
    currency = str(obj.get("currency") or "").lower()
    try:
        amount_total = int(obj.get("amount_total"))
    except (TypeError, ValueError):
        amount_total = -1
    expected_minor = payments.amount_to_minor(
        session_row["amount"], session_row["currency"]
    )
    if currency != str(session_row["currency"]).lower() or amount_total != expected_minor:
        _finish_event(db, event_row_id, "error", order_id=order_id, session_id=session_id)
        return {
            "result": "error",
            "reason": "montant_invalide",
            "order_id": order_id,
            "session_id": session_id,
        }
    order_row = db.execute(ORDER_SELECT + "WHERE o.id = ?", (order_id,)).fetchone()
    if order_row is None:
        _finish_event(db, event_row_id, "error", order_id=order_id, session_id=session_id)
        return {"result": "error", "reason": "commande_introuvable", "order_id": order_id}
    intent_id = _intent_id(obj) or session_row["payment_intent"]
    reference = intent_id or session_id
    try:
        updated_row, payment, notification = _apply_payment(
            db,
            order_row,
            session_row["kind"],
            reference=reference,
            provider="stripe",
            expected_amount=session_row["amount"],
        )
    except HTTPException as exc:
        _finish_event(db, event_row_id, "error", order_id=order_id, session_id=session_id)
        return {
            "result": "error",
            "reason": str(exc.detail),
            "order_id": order_id,
            "session_id": session_id,
        }
    db.execute(
        "UPDATE payment_sessions SET status = 'paid', payment_intent = ?, "
        "completed_at = datetime('now') WHERE id = ?",
        (intent_id, session_row["id"]),
    )
    _finish_event(db, event_row_id, "processed", order_id=order_id, session_id=session_id)
    payment["session_id"] = session_id
    receipt = None
    if order_row["customer_email"]:
        receipt_data = _serialize_order(updated_row)
        receipt_data["payment"] = payment
        receipt = {
            "order_id": order_id,
            "email": order_row["customer_email"],
            "order": receipt_data,
            "payment": payment,
        }
    return {
        "result": "processed",
        "reason": "paiement_enregistre",
        "order_id": order_id,
        "session_id": session_id,
        "payment": payment,
        "notifications": [(order_row["merchant_id"], notification)],
        "receipt": receipt,
    }


def _process_charge_refunded(db, obj: dict, event_row_id: int) -> dict:
    intent_id = _intent_id(obj)
    if not intent_id:
        _finish_event(db, event_row_id, "ignored")
        return {"result": "ignored", "reason": "payment_intent_absent"}
    sessions = [
        dict(row)
        for row in db.execute(
            "SELECT * FROM payment_sessions WHERE payment_intent = ? ORDER BY id",
            (intent_id,),
        ).fetchall()
    ]
    if not sessions:
        _finish_event(db, event_row_id, "ignored")
        return {"result": "ignored", "reason": "session_inconnue"}
    order_ids = sorted({row["order_id"] for row in sessions})
    event_order_id = order_ids[0] if len(order_ids) == 1 else None
    if not bool(obj.get("refunded")):
        _finish_event(db, event_row_id, "ignored", order_id=event_order_id)
        return {
            "result": "ignored",
            "reason": "remboursement_partiel",
            "order_id": event_order_id,
        }
    for session in sessions:
        if session["status"] != "refunded":
            db.execute(
                "UPDATE payment_sessions SET status = 'refunded', "
                "refunded_at = datetime('now') WHERE id = ?",
                (session["id"],),
            )
    notifications = []
    for order_id in order_ids:
        remaining = db.execute(
            "SELECT COUNT(*) FROM payment_sessions WHERE order_id = ? AND status = 'paid'",
            (order_id,),
        ).fetchone()[0]
        if remaining:
            continue
        order_row = db.execute(ORDER_SELECT + "WHERE o.id = ?", (order_id,)).fetchone()
        if order_row is None:
            continue
        current_status = order_row["payment_status"] or "unpaid"
        if current_status not in ("paid", "deposit_paid"):
            continue
        db.execute(
            "UPDATE orders SET payment_status = 'refunded', updated_at = datetime('now') "
            "WHERE id = ?",
            (order_id,),
        )
        if order_row["customer_id"]:
            notification = create_notification(
                db,
                order_row["customer_id"],
                order_id,
                "payment_refunded",
                f"Paiement remboursé — demande n°{order_id}",
                "Le paiement a été remboursé via Stripe.",
            )
            notifications.append((order_row["customer_id"], notification))
    _finish_event(db, event_row_id, "processed", order_id=event_order_id)
    return {
        "result": "processed",
        "reason": "remboursement_enregistre",
        "order_id": event_order_id,
        "notifications": notifications,
    }


def _process_checkout_expired(db, obj: dict, event_row_id: int) -> dict:
    session_id = str(obj.get("id") or "")[:255]
    row = db.execute(
        "SELECT * FROM payment_sessions WHERE session_id = ?", (session_id,)
    ).fetchone()
    if row is None:
        _finish_event(db, event_row_id, "ignored", session_id=session_id)
        return {"result": "ignored", "reason": "session_inconnue", "session_id": session_id}
    if row["status"] == "pending":
        db.execute(
            "UPDATE payment_sessions SET status = 'expired' WHERE id = ?", (row["id"],)
        )
    _finish_event(db, event_row_id, "processed", order_id=row["order_id"], session_id=session_id)
    return {
        "result": "processed",
        "reason": "session_expiree",
        "order_id": row["order_id"],
        "session_id": session_id,
    }


@router.post("/stripe/webhook")
async def stripe_webhook(request: Request, background: BackgroundTasks):
    payload = await request.body()
    try:
        payments.verify_webhook_signature(
            payload, request.headers.get("stripe-signature")
        )
    except payments.WebhookSignatureError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except payments.PaymentError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc))
    try:
        event = json.loads(payload.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        raise HTTPException(status_code=400, detail="Charge utile JSON invalide")
    if not isinstance(event, dict):
        raise HTTPException(status_code=400, detail="Événement Stripe invalide")
    event_id = event.get("id")
    event_type = event.get("type")
    if not isinstance(event_id, str) or not event_id or not isinstance(event_type, str) or not event_type:
        raise HTTPException(status_code=400, detail="Événement Stripe invalide")
    event_id = event_id[:255]
    event_type = event_type[:120]
    payload_hash = hashlib.sha256(payload).hexdigest()
    data = event.get("data") if isinstance(event.get("data"), dict) else {}
    obj = data.get("object") if isinstance(data.get("object"), dict) else {}
    with get_db() as db:
        cur = db.execute(
            "INSERT OR IGNORE INTO payment_events "
            "(provider, event_id, event_type, payload_hash, status) "
            "VALUES ('stripe', ?, ?, ?, 'received')",
            (event_id, event_type, payload_hash),
        )
        if cur.rowcount == 0:
            existing = db.execute(
                "SELECT status FROM payment_events WHERE event_id = ?", (event_id,)
            ).fetchone()
            return {
                "received": True,
                "duplicate": True,
                "event_id": event_id,
                "status": existing["status"] if existing else "received",
            }
        event_row_id = cur.lastrowid
        if event_type in (
            "checkout.session.completed",
            "checkout.session.async_payment_succeeded",
        ):
            result = _process_checkout_session(db, event_type, obj, event_row_id)
        elif event_type == "charge.refunded":
            result = _process_charge_refunded(db, obj, event_row_id)
        elif event_type == "checkout.session.expired":
            result = _process_checkout_expired(db, obj, event_row_id)
        else:
            _finish_event(db, event_row_id, "ignored")
            result = {"result": "ignored", "reason": "type_evenement_ignore"}
    notifications = result.pop("notifications", [])
    receipt = result.pop("receipt", None)
    for user_id, notification in notifications:
        broker.publish(user_id, "notification", notification)
        background.add_task(push.dispatch_notification, user_id, notification)
    if receipt:
        tracking_url, pdf_url = _tracking_urls(request, receipt["order_id"])
        background.add_task(
            emailer.send_payment_receipt,
            receipt["email"],
            receipt["order"],
            receipt["payment"],
            tracking_url,
            pdf_url,
        )
    return {
        "received": True,
        "duplicate": False,
        "event_id": event_id,
        "type": event_type,
        **result,
    }
