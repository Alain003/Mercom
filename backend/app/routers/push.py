from fastapi import APIRouter, Depends, HTTPException, Request

from .. import push
from ..schemas import PushSubscriptionIn, PushUnsubscribeIn
from ..security import get_current_user

router = APIRouter(prefix="/push", tags=["push"])


@router.get("/config")
def push_config():
    return push.public_config()


@router.post("/subscribe")
def subscribe(
    payload: PushSubscriptionIn,
    request: Request,
    user: dict = Depends(get_current_user),
):
    keys = payload.keys or {}
    try:
        subscription = push.save_subscription(
            user["id"],
            payload.endpoint,
            keys.get("p256dh", ""),
            keys.get("auth", ""),
            request.headers.get("user-agent", ""),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {
        "ok": True,
        "subscription": subscription,
        "count": push.count_subscriptions(user["id"]),
    }


@router.delete("/subscribe")
def unsubscribe(
    payload: PushUnsubscribeIn | None = None,
    endpoint: str = "",
    user: dict = Depends(get_current_user),
):
    target = endpoint or (payload.endpoint if payload else "")
    try:
        removed = push.delete_subscription(user["id"], target)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {
        "ok": True,
        "removed": removed,
        "count": push.count_subscriptions(user["id"]),
    }


@router.post("/test")
def test_push(user: dict = Depends(get_current_user)):
    return {"ok": True, **push.send_test(user["id"])}
