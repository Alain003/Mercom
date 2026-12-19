import json
import re

from fastapi import APIRouter, Depends, HTTPException

from ..database import get_db
from ..schemas import OrderIn, OrderStatusIn
from ..security import get_current_user, get_current_user_optional, require_merchant

router = APIRouter(prefix="/orders", tags=["orders"])

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")

ORDER_SELECT = (
    "SELECT o.*, c.share_code, c.selections_json, c.nom AS config_nom, "
    "p.id AS product_id, p.nom AS product_nom, p.merchant_id "
    "FROM orders o JOIN configurations c ON c.id = o.configuration_id "
    "JOIN products p ON p.id = c.product_id "
)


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
        "share_code": row["share_code"],
        "config_nom": row["config_nom"],
        "product_id": row["product_id"],
        "product_nom": row["product_nom"],
        "selections": json.loads(row["selections_json"]),
    }


@router.post("", status_code=201)
def create_order(payload: OrderIn, user: dict | None = Depends(get_current_user_optional)):
    name = payload.customer_name.strip()
    email = payload.customer_email.strip().lower()
    if not name:
        raise HTTPException(status_code=400, detail="Le nom est requis")
    if not EMAIL_RE.match(email):
        raise HTTPException(status_code=400, detail="Adresse e-mail invalide")
    with get_db() as db:
        cfg = db.execute(
            "SELECT c.*, p.is_published FROM configurations c "
            "JOIN products p ON p.id = c.product_id WHERE c.share_code = ?",
            (payload.share_code.strip(),),
        ).fetchone()
        if cfg is None:
            raise HTTPException(status_code=404, detail="Configuration introuvable")
        if not cfg["is_published"]:
            raise HTTPException(status_code=400, detail="Ce produit n'est plus disponible")
        unit_price = float(cfg["total_price"])
        total_price = round(unit_price * payload.quantity, 2)
        cur = db.execute(
            "INSERT INTO orders (configuration_id, customer_id, customer_name, customer_email, "
            "quantity, message, unit_price, total_price, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')",
            (
                cfg["id"],
                user["id"] if user else None,
                name,
                email,
                payload.quantity,
                payload.message.strip(),
                unit_price,
                total_price,
            ),
        )
        row = db.execute(ORDER_SELECT + "WHERE o.id = ?", (cur.lastrowid,)).fetchone()
    return _serialize_order(row)


@router.get("")
def list_orders(status: str = "", user: dict = Depends(require_merchant)):
    sql = ORDER_SELECT + "WHERE p.merchant_id = ? "
    params: list = [user["id"]]
    if status:
        if status not in ("pending", "accepted", "refused", "completed"):
            raise HTTPException(status_code=400, detail="Statut invalide")
        sql += "AND o.status = ? "
        params.append(status)
    sql += "ORDER BY o.created_at DESC, o.id DESC"
    with get_db() as db:
        rows = db.execute(sql, params).fetchall()
    return [_serialize_order(r) for r in rows]


@router.get("/mine")
def my_orders(user: dict = Depends(get_current_user)):
    with get_db() as db:
        rows = db.execute(
            ORDER_SELECT + "WHERE o.customer_id = ? ORDER BY o.created_at DESC, o.id DESC",
            (user["id"],),
        ).fetchall()
    return [_serialize_order(r) for r in rows]


@router.patch("/{order_id}/status")
def update_order_status(
    order_id: int, payload: OrderStatusIn, user: dict = Depends(require_merchant)
):
    with get_db() as db:
        row = db.execute(ORDER_SELECT + "WHERE o.id = ?", (order_id,)).fetchone()
        if row is None or row["merchant_id"] != user["id"]:
            raise HTTPException(status_code=404, detail="Demande introuvable")
        db.execute("UPDATE orders SET status = ? WHERE id = ?", (payload.status, order_id))
        row = db.execute(ORDER_SELECT + "WHERE o.id = ?", (order_id,)).fetchone()
    return _serialize_order(row)
