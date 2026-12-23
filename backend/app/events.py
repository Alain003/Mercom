import asyncio
import inspect
import json
import logging
from collections import defaultdict
from contextlib import suppress
from typing import Any

from . import config, redis_client

logger = logging.getLogger(__name__)


class EventBroker:
    """Pub/sub broker SSE : mémoire locale ou Redis pub/sub en multi-instances."""

    def __init__(self) -> None:
        self._subscribers: dict[int, set[asyncio.Queue]] = defaultdict(set)
        self._loop: asyncio.AbstractEventLoop | None = None
        self._redis_task: asyncio.Task | None = None
        self._redis_pubsub = None
        self._redis_async_client = None
        self._redis_ready = asyncio.Event()

    def bind_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    def subscribe(self, user_id: int) -> asyncio.Queue:
        queue: asyncio.Queue = asyncio.Queue(maxsize=50)
        self._subscribers[user_id].add(queue)
        return queue

    def unsubscribe(self, user_id: int, queue: asyncio.Queue) -> None:
        queues = self._subscribers.get(user_id)
        if not queues:
            return
        queues.discard(queue)
        if not queues:
            self._subscribers.pop(user_id, None)

    def _put(self, queue: asyncio.Queue, payload: dict) -> None:
        if queue.full():
            try:
                queue.get_nowait()
            except asyncio.QueueEmpty:
                pass
        try:
            queue.put_nowait(payload)
        except asyncio.QueueFull:
            pass

    def _dispatch_local(self, user_id: int, event: str, data: dict[str, Any]) -> None:
        queues = list(self._subscribers.get(user_id, ()))
        if not queues:
            return
        payload = {"event": event, "data": data}
        target_loop = self._loop
        try:
            running_loop = asyncio.get_running_loop()
        except RuntimeError:
            running_loop = None
        for queue in queues:
            if target_loop is not None and target_loop.is_running():
                if running_loop is target_loop:
                    self._put(queue, payload)
                else:
                    target_loop.call_soon_threadsafe(self._put, queue, payload)
            elif running_loop is not None:
                self._put(queue, payload)

    def _channel(self) -> str:
        return f"{config.REDIS_KEY_PREFIX}events"

    def publish(self, user_id: int, event: str, data: dict[str, Any]) -> None:
        if redis_client.is_configured():
            try:
                client = redis_client.get_client()
                if client is not None:
                    encoded = json.dumps(
                        {"user_id": user_id, "event": event, "data": data},
                        ensure_ascii=False,
                        default=str,
                    )
                    receivers = client.publish(self._channel(), encoded)
                    if receivers:
                        return
            except Exception as exc:
                logger.warning(
                    "Publication Redis indisponible (%s), repli local",
                    type(exc).__name__,
                )
        self._dispatch_local(user_id, event, data)

    def handle_redis_payload(self, raw: Any) -> None:
        if isinstance(raw, bytes):
            raw = raw.decode("utf-8", errors="replace")
        try:
            message = json.loads(raw)
        except (TypeError, ValueError, json.JSONDecodeError):
            return
        if not isinstance(message, dict):
            return
        try:
            user_id = int(message["user_id"])
        except (TypeError, ValueError, KeyError):
            return
        event = message.get("event") or "notification"
        data = message.get("data")
        if not isinstance(data, dict):
            data = {}
        self._dispatch_local(user_id, event, data)

    async def start(self) -> None:
        if not redis_client.is_configured() or self._redis_task is not None:
            return
        self._redis_ready.clear()
        self._redis_task = asyncio.create_task(self._listen_redis())
        timeout = min(2.0, max(0.1, config.REDIS_SOCKET_TIMEOUT_SECONDS))
        with suppress(asyncio.TimeoutError):
            await asyncio.wait_for(self._redis_ready.wait(), timeout=timeout)

    async def stop(self) -> None:
        task = self._redis_task
        self._redis_task = None
        self._redis_ready.clear()
        if task is not None:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task

    @staticmethod
    async def _close_async(resource) -> None:
        if resource is None:
            return
        closer = getattr(resource, "aclose", None) or getattr(resource, "close", None)
        if closer is None:
            return
        try:
            result = closer()
            if inspect.isawaitable(result):
                await result
        except (Exception, asyncio.CancelledError):
            pass

    async def _listen_redis(self) -> None:
        import redis.asyncio as aioredis

        while True:
            client = None
            pubsub = None
            self._redis_ready.clear()
            try:
                client = aioredis.from_url(
                    config.REDIS_URL,
                    decode_responses=True,
                    socket_connect_timeout=config.REDIS_SOCKET_TIMEOUT_SECONDS,
                    socket_timeout=config.REDIS_SOCKET_TIMEOUT_SECONDS,
                )
                pubsub = client.pubsub()
                self._redis_pubsub = pubsub
                self._redis_async_client = client
                await pubsub.subscribe(self._channel())
                self._redis_ready.set()
                while True:
                    message = await pubsub.get_message(
                        ignore_subscribe_messages=True, timeout=1.0
                    )
                    if message and message.get("type") == "message":
                        self.handle_redis_payload(message.get("data"))
                    await asyncio.sleep(0)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.warning(
                    "Écoute Redis interrompue (%s), reconnexion dans 2 s",
                    type(exc).__name__,
                )
                await asyncio.sleep(2)
            finally:
                if self._redis_pubsub is pubsub:
                    self._redis_pubsub = None
                if self._redis_async_client is client:
                    self._redis_async_client = None
                await self._close_async(pubsub)
                await self._close_async(client)


broker = EventBroker()
