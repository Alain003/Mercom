import base64
import json
import logging
import re
from pathlib import Path
from urllib.parse import urlparse

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.serialization import (
    Encoding,
    NoEncryption,
    PrivateFormat,
)
from py_vapid import Vapid
from pywebpush import WebPushException, webpush

from . import config
from .database import get_db

logger = logging.getLogger("forma3d.push")

KEY_RE = re.compile(r"^[A-Za-z0-9_\-+/]{16,512}={0,2}$")
_VAPID_CACHE: dict[str, tuple[str, str]] = {}


def _public_key_b64(vapid: Vapid) -> str:
    raw = vapid.public_key.public_bytes(
        serialization.Encoding.X962,
        serialization.PublicFormat.UncompressedPoint,
    )
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _normalize_private_pem(value: str) -> str:
    text = value.strip()
    if not text:
        raise ValueError("Clé privée VAPID vide")
    if text.startswith("-----BEGIN"):
        return text.replace("\\n", "\n")
    path = Path(text)
    if path.is_file():
        return path.read_text(encoding="utf-8")
    try:
        padded = text + "=" * (-len(text) % 4)
        decoded = base64.urlsafe_b64decode(padded).decode("utf-8")
        if decoded.startswith("-----BEGIN"):
            return decoded
    except Exception:
        pass
    raise ValueError("Clé privée VAPID invalide")


def _encode_vapid_key(pem: str) -> str:
    key = serialization.load_pem_private_key(pem.encode("utf-8"), password=None)
    der = key.private_bytes(Encoding.DER, PrivateFormat.PKCS8, NoEncryption())
    return base64.urlsafe_b64encode(der).rstrip(b"=").decode("ascii")


def _dev_key_paths() -> tuple[Path, Path]:
    return (
        config.DATA_DIR / "vapid_private_key.pem",
        config.DATA_DIR / "vapid_public_key.txt",
    )


def _load_or_create_dev_keys() -> tuple[str, str]:
    private_path, public_path = _dev_key_paths()
    cache_key = str(private_path)
    if cache_key in _VAPID_CACHE:
        return _VAPID_CACHE[cache_key]
    if private_path.is_file():
        try:
            pem = private_path.read_text(encoding="utf-8")
            vapid = Vapid.from_pem(pem.encode("utf-8"))
            public = _public_key_b64(vapid)
            encoded = _encode_vapid_key(pem)
            _VAPID_CACHE[cache_key] = (public, encoded)
            return public, encoded
        except Exception:
            logger.warning("Clés VAPID locales illisibles, régénération")
    config.DATA_DIR.mkdir(parents=True, exist_ok=True)
    vapid = Vapid()
    vapid.generate_keys()
    pem = Vapid.private_pem(vapid).decode("utf-8")
    public = _public_key_b64(vapid)
    encoded = _encode_vapid_key(pem)
    private_path.write_text(pem, encoding="utf-8")
    public_path.write_text(public, encoding="utf-8")
    logger.info("Clés VAPID générées localement dans %s", private_path)
    _VAPID_CACHE[cache_key] = (public, encoded)
    return public, encoded


def get_vapid_keys() -> tuple[str, str] | None:
    public = config.VAPID_PUBLIC_KEY.strip()
    private = config.VAPID_PRIVATE_KEY.strip()
    if public and private:
        try:
            pem = _normalize_private_pem(private)
            return public, _encode_vapid_key(pem)
        except ValueError as exc:
            logger.error("Configuration VAPID invalide : %s", exc)
            return None
    if config.IS_PRODUCTION:
        return None
    return _load_or_create_dev_keys()


def is_configured() -> bool:
    return get_vapid_keys() is not None


def public_config() -> dict:
    keys = get_vapid_keys()
    return {
        "enabled": keys is not None,
        "simulated": keys is None,
        "public_key": keys[0] if keys else "",
        "vapid_subject": config.VAPID_SUBJECT,
    }


def serialize_subscription(row) -> dict:
    row = dict(row)
    return {
        "id": row["id"],
        "endpoint": row["endpoint"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _validate_endpoint(endpoint: str) -> str:
    endpoint = (endpoint or "").strip()
    if not endpoint or len(endpoint) > 2048:
        raise ValueError("Endpoint push invalide")
    parsed = urlparse(endpoint)
    if parsed.scheme != "https" or not parsed.netloc:
        raise ValueError("Endpoint push invalide (HTTPS requis)")
    return endpoint


def _validate_key(name: str, value: str) -> str:
    value = (value or "").strip()
    if not KEY_RE.match(value):
        raise ValueError(f"Clé push {name} invalide")
    return value


def save_subscription(
    user_id: int,
    endpoint: str,
    p256dh: str,
    auth: str,
    user_agent: str = "",
) -> dict:
    endpoint = _validate_endpoint(endpoint)
    p256dh = _validate_key("p256dh", p256dh)
    auth = _validate_key("auth", auth)
    user_agent = (user_agent or "")[:300]
    with get_db() as db:
        db.execute(
            """
            INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(endpoint) DO UPDATE SET
                user_id = excluded.user_id,
                p256dh = excluded.p256dh,
                auth = excluded.auth,
                user_agent = excluded.user_agent,
                updated_at = datetime('now')
            """,
            (user_id, endpoint, p256dh, auth, user_agent),
        )
        max_subs = max(1, config.MAX_PUSH_SUBSCRIPTIONS_PER_USER)
        rows = db.execute(
            "SELECT id FROM push_subscriptions WHERE user_id = ? "
            "ORDER BY updated_at DESC, id DESC",
            (user_id,),
        ).fetchall()
        for extra in rows[max_subs:]:
            db.execute("DELETE FROM push_subscriptions WHERE id = ?", (extra["id"],))
        row = db.execute(
            "SELECT * FROM push_subscriptions WHERE endpoint = ?", (endpoint,)
        ).fetchone()
        return serialize_subscription(row)


def delete_subscription(user_id: int, endpoint: str) -> bool:
    endpoint = (endpoint or "").strip()
    if not endpoint:
        raise ValueError("Endpoint push manquant")
    with get_db() as db:
        cur = db.execute(
            "DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?",
            (user_id, endpoint),
        )
        return cur.rowcount > 0


def count_subscriptions(user_id: int) -> int:
    with get_db() as db:
        return int(
            db.execute(
                "SELECT COUNT(*) FROM push_subscriptions WHERE user_id = ?",
                (user_id,),
            ).fetchone()[0]
        )


def build_payload(user: dict | None, notification: dict) -> dict:
    role = (user or {}).get("role", "customer")
    order_id = notification.get("order_id")
    url = "/"
    if order_id:
        url = (
            f"/dashboard.html#order-{order_id}"
            if role == "merchant"
            else f"/mes-demandes.html#order-{order_id}"
        )
    notif_id = notification.get("id")
    return {
        "title": notification.get("title") or "Forma3D",
        "body": notification.get("body") or "",
        "url": url,
        "type": notification.get("type") or "notification",
        "order_id": order_id,
        "notification_id": notif_id,
        "tag": f"forma3d-{notif_id}" if notif_id else "forma3d-test",
        "icon": "/favicon.svg",
    }


def _deliver(subscription: dict, payload: dict, vapid_keys: tuple[str, str]) -> str:
    subscription_info = {
        "endpoint": subscription["endpoint"],
        "keys": {"p256dh": subscription["p256dh"], "auth": subscription["auth"]},
    }
    try:
        webpush(
            subscription_info=subscription_info,
            data=json.dumps(payload, ensure_ascii=False),
            vapid_private_key=vapid_keys[1],
            vapid_claims={"sub": config.VAPID_SUBJECT},
            timeout=config.PUSH_TIMEOUT_SECONDS,
            ttl=config.PUSH_TTL_SECONDS,
        )
        return "sent"
    except WebPushException as exc:
        response = getattr(exc, "response", None)
        status = getattr(response, "status_code", None)
        if status in (404, 410):
            return "gone"
        logger.warning("Échec push (%s) : %s", status, exc)
        return "failed"
    except Exception:
        logger.exception("Erreur inattendue lors de l'envoi push")
        return "failed"


def dispatch_payload(user_id: int, payload: dict) -> dict:
    vapid_keys = get_vapid_keys()
    with get_db() as db:
        subs = [
            dict(row)
            for row in db.execute(
                "SELECT * FROM push_subscriptions WHERE user_id = ?", (user_id,)
            ).fetchall()
        ]
    summary = {
        "configured": vapid_keys is not None,
        "simulated": vapid_keys is None,
        "subscribers": len(subs),
        "sent": 0,
        "failed": 0,
        "removed": 0,
    }
    if not subs:
        return summary
    if vapid_keys is None:
        summary["simulated_count"] = len(subs)
        logger.info(
            "Push simulée pour l'utilisateur %s (%s abonnement(s)) : %s",
            user_id,
            len(subs),
            payload.get("title"),
        )
        return summary
    gone: list[str] = []
    for sub in subs:
        result = _deliver(sub, payload, vapid_keys)
        if result == "sent":
            summary["sent"] += 1
        elif result == "gone":
            summary["removed"] += 1
            gone.append(sub["endpoint"])
        else:
            summary["failed"] += 1
    if gone:
        with get_db() as db:
            for endpoint in gone:
                db.execute(
                    "DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?",
                    (user_id, endpoint),
                )
    return summary


def dispatch_notification(user_id: int, notification: dict) -> dict:
    with get_db() as db:
        row = db.execute(
            "SELECT id, role FROM users WHERE id = ?", (user_id,)
        ).fetchone()
    payload = build_payload(dict(row) if row else None, notification)
    return dispatch_payload(user_id, payload)


def send_test(user_id: int) -> dict:
    payload = {
        "title": "Test des notifications push",
        "body": "Les notifications push Forma3D fonctionnent.",
        "url": "/compte.html",
        "type": "test",
        "order_id": None,
        "notification_id": None,
        "tag": "forma3d-test",
        "icon": "/favicon.svg",
    }
    return dispatch_payload(user_id, payload)
