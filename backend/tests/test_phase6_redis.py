import asyncio
import json
import sqlite3
import sys
from pathlib import Path

import pytest
from fastapi import HTTPException

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app import config, maintenance, rate_limit, redis_client  # noqa: E402
from app.database import SCHEMA, apply_migrations  # noqa: E402
from app.events import broker  # noqa: E402


class FakePublishRedis:
    def __init__(self, receivers=1):
        self.receivers = receivers
        self.published = []

    def publish(self, channel, message):
        self.published.append((channel, message))
        return self.receivers


class FailingRedis:
    def publish(self, channel, message):
        raise ConnectionError("redis down")

    def eval(self, *args, **kwargs):
        raise ConnectionError("redis down")

    def set(self, *args, **kwargs):
        raise ConnectionError("redis down")


def test_event_broker_redis_publish_and_remote_dispatch(monkeypatch):
    fake = FakePublishRedis()
    monkeypatch.setattr(config, "REDIS_URL", "redis://fake:6379/0")
    monkeypatch.setattr(config, "REDIS_KEY_PREFIX", "forma3d:test:")
    monkeypatch.setattr(redis_client, "get_client", lambda: fake)

    async def scenario():
        loop = asyncio.get_running_loop()
        original_loop = broker._loop
        broker.bind_loop(loop)
        queue = broker.subscribe(7701)
        try:
            broker.publish(7701, "notification", {"id": 1})
            assert queue.qsize() == 0
            assert len(fake.published) == 1
            channel, raw = fake.published[0]
            assert channel == "forma3d:test:events"
            assert json.loads(raw) == {
                "user_id": 7701,
                "event": "notification",
                "data": {"id": 1},
            }
            broker.handle_redis_payload(raw)
            item = await asyncio.wait_for(queue.get(), timeout=0.5)
            assert item == {"event": "notification", "data": {"id": 1}}
            broker.handle_redis_payload("not-json")
            broker.handle_redis_payload(json.dumps({"user_id": "bad"}))
            assert queue.qsize() == 0
        finally:
            broker.unsubscribe(7701, queue)
            broker.bind_loop(original_loop)

    asyncio.run(scenario())


def test_event_broker_falls_back_local_when_redis_unavailable(monkeypatch):
    monkeypatch.setattr(config, "REDIS_URL", "redis://fake:6379/0")
    monkeypatch.setattr(redis_client, "get_client", lambda: FailingRedis())

    async def scenario():
        loop = asyncio.get_running_loop()
        original_loop = broker._loop
        broker.bind_loop(loop)
        queue = broker.subscribe(7702)
        try:
            broker.publish(7702, "notification", {"id": 2})
            item = await asyncio.wait_for(queue.get(), timeout=0.5)
            assert item == {"event": "notification", "data": {"id": 2}}
        finally:
            broker.unsubscribe(7702, queue)
            broker.bind_loop(original_loop)

    asyncio.run(scenario())


def test_event_broker_local_fallback_when_no_redis_receivers(monkeypatch):
    fake = FakePublishRedis(receivers=0)
    monkeypatch.setattr(config, "REDIS_URL", "redis://fake:6379/0")
    monkeypatch.setattr(redis_client, "get_client", lambda: fake)

    async def scenario():
        loop = asyncio.get_running_loop()
        original_loop = broker._loop
        broker.bind_loop(loop)
        queue = broker.subscribe(7703)
        try:
            broker.publish(7703, "notification", {"id": 3})
            item = await asyncio.wait_for(queue.get(), timeout=0.5)
            assert item == {"event": "notification", "data": {"id": 3}}
        finally:
            broker.unsubscribe(7703, queue)
            broker.bind_loop(original_loop)

    asyncio.run(scenario())


class FakeRateRedis:
    def __init__(self, responses):
        self.responses = list(responses)
        self.calls = []

    def eval(self, script, numkeys, key, *args):
        self.calls.append((script, numkeys, key, args))
        return self.responses.pop(0)


def test_rate_limit_uses_redis_script_and_retry_after(monkeypatch):
    fake = FakeRateRedis([[1, 0], [0, 17]])
    monkeypatch.setattr(config, "REDIS_URL", "redis://fake:6379/0")
    monkeypatch.setattr(config, "REDIS_KEY_PREFIX", "forma3d:test:")
    monkeypatch.setattr(config, "ORDER_RATE_LIMIT", 5)
    monkeypatch.setattr(config, "ORDER_RATE_WINDOW_SECONDS", 120)
    monkeypatch.setattr(rate_limit, "redis_client", type("R", (), {
        "is_configured": staticmethod(lambda: True),
        "get_client": staticmethod(lambda: fake),
    }))

    rate_limit.enforce_order_rate_limit("203.0.113.9")
    with pytest.raises(HTTPException) as exc:
        rate_limit.enforce_order_rate_limit("203.0.113.9")
    assert exc.value.status_code == 429
    assert exc.value.headers["Retry-After"] == "17"
    assert [call[2] for call in fake.calls] == [
        "forma3d:test:rl:order:203.0.113.9",
        "forma3d:test:rl:order:203.0.113.9",
    ]
    args = fake.calls[0][3]
    assert args[1] == 120
    assert args[2] == 5
    assert fake.calls[0][1] == 1


def test_rate_limit_falls_back_to_memory_when_redis_fails(monkeypatch):
    monkeypatch.setattr(config, "REDIS_URL", "redis://fake:6379/0")
    monkeypatch.setattr(config, "ORDER_RATE_LIMIT", 1)
    monkeypatch.setattr(config, "ORDER_RATE_WINDOW_SECONDS", 60)
    monkeypatch.setattr(rate_limit, "redis_client", type("R", (), {
        "is_configured": staticmethod(lambda: True),
        "get_client": staticmethod(lambda: FailingRedis()),
    }))

    ip = "198.51.100.77"
    rate_limit.enforce_order_rate_limit(ip)
    with pytest.raises(HTTPException) as exc:
        rate_limit.enforce_order_rate_limit(ip)
    assert exc.value.status_code == 429


class FakeLockRedis:
    def __init__(self):
        self.store = {}
        self.set_calls = []

    def set(self, key, value, nx=False, ex=None):
        self.set_calls.append((key, value, nx, ex))
        if nx and key in self.store:
            return False
        self.store[key] = value
        return True

    def eval(self, script, numkeys, key, token):
        if self.store.get(key) == token:
            del self.store[key]
            return 1
        return 0


def test_maintenance_lock_shared_and_released(monkeypatch):
    fake = FakeLockRedis()
    monkeypatch.setattr(config, "REDIS_URL", "redis://fake:6379/0")
    monkeypatch.setattr(config, "REDIS_KEY_PREFIX", "forma3d:test:")
    monkeypatch.setattr(config, "MAINTENANCE_LOCK_TTL_SECONDS", 120)
    monkeypatch.setattr(maintenance, "redis_client", type("R", (), {
        "is_configured": staticmethod(lambda: True),
        "get_client": staticmethod(lambda: fake),
    }))

    first = maintenance.acquire_maintenance_lock()
    assert first and len(first) == 32
    assert fake.set_calls[-1] == ("forma3d:test:maintenance:lock", first, True, 120)
    assert maintenance.acquire_maintenance_lock() is None
    maintenance.release_maintenance_lock(first)
    second = maintenance.acquire_maintenance_lock()
    assert second and second != first
    maintenance.release_maintenance_lock(second)
    assert fake.store == {}


def test_maintenance_lock_fallback_and_no_redis(monkeypatch):
    monkeypatch.setattr(config, "REDIS_URL", "")
    assert maintenance.acquire_maintenance_lock() == ""
    maintenance.release_maintenance_lock("")

    monkeypatch.setattr(config, "REDIS_URL", "redis://fake:6379/0")
    monkeypatch.setattr(maintenance, "redis_client", type("R", (), {
        "is_configured": staticmethod(lambda: True),
        "get_client": staticmethod(lambda: FailingRedis()),
    }))
    assert maintenance.acquire_maintenance_lock() == ""


def test_apply_migrations_uses_begin_immediate():
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    statements = []
    try:
        conn.set_trace_callback(statements.append)
        conn.executescript(SCHEMA)
        apply_migrations(conn)
        assert any(
            statement.strip().upper().startswith("BEGIN IMMEDIATE")
            for statement in statements
        )
        versions = [
            row["version"]
            for row in conn.execute(
                "SELECT version FROM schema_migrations ORDER BY version"
            )
        ]
        assert versions == [1, 2, 3, 4, 5, 6, 7, 8, 9]
    finally:
        conn.close()
