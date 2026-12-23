from typing import Any

from . import config

_clients: dict[str, Any] = {}


def is_configured() -> bool:
    return bool(config.REDIS_URL)


def get_client() -> Any | None:
    url = config.REDIS_URL
    if not url:
        return None
    client = _clients.get(url)
    if client is None:
        import redis

        client = redis.Redis.from_url(
            url,
            decode_responses=True,
            socket_connect_timeout=config.REDIS_SOCKET_TIMEOUT_SECONDS,
            socket_timeout=config.REDIS_SOCKET_TIMEOUT_SECONDS,
        )
        _clients[url] = client
    return client


def reset_clients() -> None:
    for client in _clients.values():
        close = getattr(client, "close", None)
        if close is None:
            continue
        try:
            close()
        except Exception:
            pass
    _clients.clear()
