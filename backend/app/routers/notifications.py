from fastapi import APIRouter, Depends, HTTPException

from ..database import get_db
from ..security import get_current_user

router = APIRouter(prefix="/notifications", tags=["notifications"])


def _serialize(row) -> dict:
    row = dict(row)
    return {
        "id": row["id"],
        "order_id": row["order_id"],
        "type": row["type"],
        "title": row["title"],
        "body": row["body"],
        "read_at": row["read_at"],
        "created_at": row["created_at"],
    }


def _unread_count(db, user_id: int) -> int:
    return db.execute(
        "SELECT COUNT(*) FROM notifications WHERE user_id = ? AND read_at IS NULL",
        (user_id,),
    ).fetchone()[0]


@router.get("")
def list_notifications(user: dict = Depends(get_current_user)):
    with get_db() as db:
        rows = db.execute(
            "SELECT * FROM notifications WHERE user_id = ? "
            "ORDER BY created_at DESC, id DESC LIMIT 30",
            (user["id"],),
        ).fetchall()
        unread = _unread_count(db, user["id"])
    return {"unread_count": unread, "items": [_serialize(row) for row in rows]}


@router.patch("/{notification_id}/read")
def mark_notification_read(notification_id: int, user: dict = Depends(get_current_user)):
    with get_db() as db:
        row = db.execute(
            "SELECT * FROM notifications WHERE id = ? AND user_id = ?",
            (notification_id, user["id"]),
        ).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Notification introuvable")
        if row["read_at"] is None:
            db.execute(
                "UPDATE notifications SET read_at = datetime('now') WHERE id = ?",
                (notification_id,),
            )
        row = db.execute(
            "SELECT * FROM notifications WHERE id = ?", (notification_id,)
        ).fetchone()
        unread = _unread_count(db, user["id"])
    return {"item": _serialize(row), "unread_count": unread}


@router.post("/read-all")
def mark_all_notifications_read(user: dict = Depends(get_current_user)):
    with get_db() as db:
        cur = db.execute(
            "UPDATE notifications SET read_at = datetime('now') "
            "WHERE user_id = ? AND read_at IS NULL",
            (user["id"],),
        )
    return {"ok": True, "updated": cur.rowcount, "unread_count": 0}
