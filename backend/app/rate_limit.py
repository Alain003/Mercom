import math
import threading
import time
from collections import deque

from fastapi import HTTPException, Request

from . import config

_order_windows: dict[str, deque[float]] = {}
_upload_windows: dict[str, deque[float]] = {}
_lock = threading.Lock()


def client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def _prune(windows: dict[str, deque[float]], now: float, window: float) -> None:
    stale = [ip for ip, values in windows.items() if not values or now - values[-1] >= window]
    for ip in stale:
        del windows[ip]


def _enforce(
    windows: dict[str, deque[float]], ip: str, limit: int, window: int, message: str
) -> None:
    limit = max(1, limit)
    window = max(1, window)
    now = time.monotonic()
    with _lock:
        _prune(windows, now, window)
        values = windows.setdefault(ip, deque())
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


def enforce_order_rate_limit(ip: str) -> None:
    _enforce(
        _order_windows,
        ip,
        config.ORDER_RATE_LIMIT,
        config.ORDER_RATE_WINDOW_SECONDS,
        "Trop de demandes de devis. Réessayez dans quelques minutes.",
    )


def enforce_upload_rate_limit(ip: str) -> None:
    _enforce(
        _upload_windows,
        ip,
        config.UPLOAD_RATE_LIMIT,
        config.UPLOAD_RATE_WINDOW_SECONDS,
        "Trop d'images envoyées. Réessayez dans quelques minutes.",
    )


def reset_order_rate_limits() -> None:
    with _lock:
        _order_windows.clear()


def reset_upload_rate_limits() -> None:
    with _lock:
        _upload_windows.clear()
