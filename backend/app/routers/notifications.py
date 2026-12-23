import asyncio
import json

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse

from .. import config
from ..database import get_db
from ..events import broker
from ..security import get_current_user

router = APIRouter(prefix="/notifications", tags=["notifications"])


def serialize_notification(row) -> dict:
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


def create_notification(
    db, user_id: int, order_id: int | None, notif_type: str, title: str, body: str
) -> dict:
    cur = db.execute(
        "INSERT INTO notifications (user_id, order_id, type, title, body) "
        "VALUES (?, ?, ?, ?, ?)",
        (user_id, order_id, notif_type, title, body),
    )
    row = db.execute(
        "SELECT * FROM notifications WHERE id = ?", (cur.lastrowid,)
    ).fetchone()
    return serialize_notification(row)


def _list_for_user(db, user_id: int) -> dict:
    rows = db.execute(
        "SELECT * FROM notifications WHERE user_id = ? "
        "ORDER BY created_at DESC, id DESC LIMIT 30",
        (user_id,),
    ).fetchall()
    return {
        "unread_count": _unread_count(db, user_id),
        "items": [serialize_notification(row) for row in rows],
    }


@router.get("")
def list_notifications(user: dict = Depends(get_current_user)):
    with get_db() as db:
        return _list_for_user(db, user["id"])


@router.get("/stream")
async def stream_notifications(request: Request, user: dict = Depends(get_current_user)):
    with get_db() as db:
        sync_data = _list_for_user(db, user["id"])
    user_id = user["id"]
    heartbeat = max(float(config.SSE_HEARTBEAT_SECONDS), 0.05)

    async def event_generator():
        queue = broker.subscribe(user_id)
        try:
            yield "retry: 5000\n\n"
            yield (
                "event: sync\ndata: "
                + json.dumps(sync_data, ensure_ascii=False)
                + "\n\n"
            )
            while True:
                if await request.is_disconnected():
                    break
                try:
                    payload = await asyncio.wait_for(queue.get(), timeout=heartbeat)
                except asyncio.TimeoutError:
                    yield ": ping\n\n"
                    continue
                event = payload.get("event") or "notification"
                data = json.dumps(payload.get("data") or {}, ensure_ascii=False)
                yield f"event: {event}\ndata: {data}\n\n"
        except asyncio.CancelledError:
            raise
        finally:
            broker.unsubscribe(user_id, queue)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
        },
    )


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
    return {"item": serialize_notification(row), "unread_count": unread}


@router.post("/read-all")
def mark_all_notifications_read(user: dict = Depends(get_current_user)):
    with get_db() as db:
        cur = db.execute(
            "UPDATE notifications SET read_at = datetime('now') "
            "WHERE user_id = ? AND read_at IS NULL",
            (user["id"],),
        )
    return {"ok": True, "updated": cur.rowcount, "unread_count": 0}
