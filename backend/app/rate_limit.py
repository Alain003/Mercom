import logging
import math
import threading
import time
import uuid
from collections import deque

from fastapi import HTTPException, Request

from . import config, redis_client

logger = logging.getLogger(__name__)

_order_windows: dict[str, deque[float]] = {}
_upload_windows: dict[str, deque[float]] = {}
_configuration_windows: dict[str, deque[float]] = {}
_login_windows: dict[str, deque[float]] = {}
_register_windows: dict[str, deque[float]] = {}
_password_reset_windows: dict[str, deque[float]] = {}
_lock = threading.Lock()

_REDIS_WINDOW_SCRIPT = """
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]
redis.call('ZREMRANGEBYSCORE', key, 0, now - window)
local count = redis.call('ZCARD', key)
if count >= limit then
    local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
    local retry = window
    if oldest[2] then
        retry = math.max(1, math.ceil(window - (now - tonumber(oldest[2]))))
    end
    return {0, retry}
end
redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, math.ceil(window * 1000) + 1000)
return {1, 0}
"""


def client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def _redis_key(bucket: str, key: str) -> str:
    return f"{config.REDIS_KEY_PREFIX}rl:{bucket}:{key}"


def _redis_enforce(bucket: str, key: str, limit: int, window: int) -> tuple[bool, int]:
    client = redis_client.get_client()
    if client is None:
        raise RuntimeError("Redis non configuré")
    now = time.time()
    member = f"{now}:{uuid.uuid4().hex}"
    result = client.eval(
        _REDIS_WINDOW_SCRIPT,
        1,
        _redis_key(bucket, key),
        now,
        window,
        limit,
        member,
    )
    allowed = bool(int(result[0]))
    retry_after = max(1, int(math.ceil(float(result[1])))) if len(result) > 1 else 1
    return allowed, retry_after


def _prune(windows: dict[str, deque[float]], now: float, window: float) -> None:
    stale = [ip for ip, values in windows.items() if not values or now - values[-1] >= window]
    for ip in stale:
        del windows[ip]


def _enforce_local(
    windows: dict[str, deque[float]], key: str, limit: int, window: int, message: str
) -> None:
    now = time.monotonic()
    with _lock:
        _prune(windows, now, window)
        values = windows.setdefault(key, deque())
        while values and now - values[0] >= window:
            values.popleft()
        if len(values) >= limit:
            retry_after = max(1, math.ceil(window - (now - values[0])))
            raise HTTPException(
                status_code=429,
                detail=message,
                headers={"Retry-After": str(retry_after)},
            )
        values.append(now)


def _enforce(
    windows: dict[str, deque[float]],
    bucket: str,
    key: str,
    limit: int,
    window: int,
    message: str,
) -> None:
    limit = max(1, limit)
    window = max(1, window)
    if redis_client.is_configured():
        result: tuple[bool, int] | None = None
        try:
            result = _redis_enforce(bucket, key, limit, window)
        except Exception as exc:
            logger.warning(
                "Rate limit Redis indisponible (%s), repli mémoire",
                type(exc).__name__,
            )
        if result is not None:
            allowed, retry_after = result
            if not allowed:
                raise HTTPException(
                    status_code=429,
                    detail=message,
                    headers={"Retry-After": str(retry_after)},
                )
            return
    _enforce_local(windows, key, limit, window, message)


def enforce_order_rate_limit(ip: str) -> None:
    _enforce(
        _order_windows,
        "order",
        ip,
        config.ORDER_RATE_LIMIT,
        config.ORDER_RATE_WINDOW_SECONDS,
        "Trop de demandes de devis. Réessayez dans quelques minutes.",
    )


def enforce_upload_rate_limit(ip: str) -> None:
    _enforce(
        _upload_windows,
        "upload",
        ip,
        config.UPLOAD_RATE_LIMIT,
        config.UPLOAD_RATE_WINDOW_SECONDS,
        "Trop d'images envoyées. Réessayez dans quelques minutes.",
    )


def enforce_configuration_rate_limit(ip: str) -> None:
    _enforce(
        _configuration_windows,
        "configuration",
        ip,
        config.CONFIG_RATE_LIMIT,
        config.CONFIG_RATE_WINDOW_SECONDS,
        "Trop de configurations enregistrées. Réessayez dans quelques minutes.",
    )


def enforce_login_rate_limit(ip: str, email: str) -> None:
    key = f"{ip}|{email.strip().lower()}"
    _enforce(
        _login_windows,
        "login",
        key,
        config.LOGIN_RATE_LIMIT,
        config.LOGIN_RATE_WINDOW_SECONDS,
        "Trop de tentatives de connexion. Réessayez dans quelques minutes.",
    )


def enforce_register_rate_limit(ip: str) -> None:
    _enforce(
        _register_windows,
        "register",
        ip,
        config.REGISTER_RATE_LIMIT,
        config.REGISTER_RATE_WINDOW_SECONDS,
        "Trop de créations de comptes. Réessayez plus tard.",
    )


def enforce_password_reset_rate_limit(ip: str, email: str) -> None:
    key = f"{ip}|{email.strip().lower()}"
    _enforce(
        _password_reset_windows,
        "password_reset",
        key,
        config.PASSWORD_RESET_RATE_LIMIT,
        config.PASSWORD_RESET_RATE_WINDOW_SECONDS,
        "Trop de demandes de réinitialisation. Réessayez plus tard.",
    )


def _clear_redis_bucket(bucket: str) -> None:
    if not redis_client.is_configured():
        return
    try:
        client = redis_client.get_client()
        if client is None:
            return
        pattern = f"{config.REDIS_KEY_PREFIX}rl:{bucket}:*"
        keys = list(client.scan_iter(match=pattern, count=100))
        if keys:
            client.delete(*keys)
    except Exception as exc:
        logger.warning(
            "Nettoyage Redis des rate limits impossible (%s)",
            type(exc).__name__,
        )


def reset_order_rate_limits() -> None:
    with _lock:
        _order_windows.clear()
    _clear_redis_bucket("order")


def reset_upload_rate_limits() -> None:
    with _lock:
        _upload_windows.clear()
    _clear_redis_bucket("upload")


def reset_configuration_rate_limits() -> None:
    with _lock:
        _configuration_windows.clear()
    _clear_redis_bucket("configuration")


def reset_auth_rate_limits() -> None:
    with _lock:
        _login_windows.clear()
        _register_windows.clear()
        _password_reset_windows.clear()
    for bucket in ("login", "register", "password_reset"):
        _clear_redis_bucket(bucket)
