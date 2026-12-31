import sqlite3
import sys
import time
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import pytest
from fastapi.testclient import TestClient

SCRIPT_DIR = Path(__file__).resolve().parent.parent / "scripts"
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from backup_db import backup_database  # noqa: E402

from app import config, emailer, rate_limit, security  # noqa: E402
from app.database import SCHEMA, apply_migrations, get_db, init_db  # noqa: E402
from app.main import app  # noqa: E402


@pytest.fixture()
def fresh_client():
    rate_limit.reset_auth_rate_limits()
    with TestClient(app) as test_client:
        yield test_client
    rate_limit.reset_auth_rate_limits()


def _register(client, email, password="motdepasse1", role="customer", nom="Test Utilisateur"):
    return client.post(
        "/api/auth/register",
        json={"nom": nom, "email": email, "password": password, "role": role},
    )


def test_cookie_auth_logout_and_csrf(fresh_client, monkeypatch):
    monkeypatch.setattr(config, "ALLOW_BEARER_AUTH", False)
    monkeypatch.setattr(config, "COOKIE_SECURE", False)
    client = fresh_client
    res = _register(client, "cookie.user@test.fr", "motdepasse1")
    assert res.status_code == 201, res.text
    data = res.json()
    assert "access_token" not in data
    set_cookie = res.headers.get("set-cookie", "")
    assert "forma3d_session=" in set_cookie
    assert "HttpOnly" in set_cookie
    assert "SameSite=lax" in set_cookie.lower() or "samesite=lax" in set_cookie.lower()

    me = client.get("/api/auth/me")
    assert me.status_code == 200
    user = me.json()
    assert user["email"] == "cookie.user@test.fr"

    token = security.create_access_token(user)
    client.cookies.clear()
    res = client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert res.status_code == 401
    assert client.post(
        "/api/auth/login",
        json={"email": "cookie.user@test.fr", "password": "motdepasse1"},
    ).status_code == 200

    evil = client.post(
        "/api/auth/logout",
        headers={"Origin": "https://evil.example"},
    )
    assert evil.status_code == 403
    assert client.get("/api/auth/me").status_code == 200

    same_origin = client.post(
        "/api/auth/logout",
        headers={"Origin": "http://testserver"},
    )
    assert same_origin.status_code == 200
    assert client.get("/api/auth/me").status_code == 401

    login = client.post(
        "/api/auth/login",
        json={"email": "cookie.user@test.fr", "password": "motdepasse1"},
    )
    assert login.status_code == 200
    assert "access_token" not in login.json()
    assert client.get("/api/auth/me").status_code == 200

    bad = client.post(
        "/api/auth/login",
        json={"email": "cookie.user@test.fr", "password": "mauvais-pass"},
    )
    assert bad.status_code == 401


def test_password_reset_flow_and_session_invalidation(fresh_client, monkeypatch):
    client = fresh_client
    res = _register(client, "reset.user@test.fr", "ancienpass1")
    assert res.status_code == 201, res.text
    old_token = res.json().get("access_token")
    assert old_token

    sent = []

    def fake_send(recipient, name, reset_url, expire_minutes):
        sent.append((recipient, name, reset_url, expire_minutes))
        return True

    monkeypatch.setattr(emailer, "send_password_reset", fake_send)

    res = client.post(
        "/api/auth/forgot-password", json={"email": "inconnu@test.fr"}
    )
    assert res.status_code == 200
    assert "Si un compte existe" in res.json()["message"]
    assert sent == []

    res = client.post(
        "/api/auth/forgot-password", json={"email": "RESET.user@test.fr"}
    )
    assert res.status_code == 200
    assert len(sent) == 1
    recipient, name, reset_url, expire_minutes = sent[0]
    assert recipient == "reset.user@test.fr" and name == "Test Utilisateur"
    assert expire_minutes == config.PASSWORD_RESET_EXPIRE_MINUTES
    parsed = urlparse(reset_url)
    assert parsed.path == "/reinitialiser-mot-de-passe.html"
    token = parse_qs(parsed.query)["token"][0]

    res = client.post(
        "/api/auth/reset-password",
        json={"token": "invalide-token-123456", "password": "nouveaupass1"},
    )
    assert res.status_code == 400

    res = client.post(
        "/api/auth/reset-password",
        json={"token": token, "password": "nouveaupass1"},
    )
    assert res.status_code == 200, res.text
    assert client.get(
        "/api/auth/me", headers={"Authorization": f"Bearer {old_token}"}
    ).status_code == 401
    assert client.post(
        "/api/auth/reset-password",
        json={"token": token, "password": "encoreunpass1"},
    ).status_code == 400

    old_login = client.post(
        "/api/auth/login",
        json={"email": "reset.user@test.fr", "password": "ancienpass1"},
    )
    assert old_login.status_code == 401
    new_login = client.post(
        "/api/auth/login",
        json={"email": "reset.user@test.fr", "password": "nouveaupass1"},
    )
    assert new_login.status_code == 200

    sent.clear()
    res = client.post(
        "/api/auth/forgot-password", json={"email": "reset.user@test.fr"}
    )
    assert res.status_code == 200 and len(sent) == 1
    expired_token = parse_qs(urlparse(sent[0][2]).query)["token"][0]
    with get_db() as db:
        db.execute(
            "UPDATE password_reset_tokens SET expires_at = datetime('now', '-1 minute') "
            "WHERE used_at IS NULL"
        )
    res = client.post(
        "/api/auth/reset-password",
        json={"token": expired_token, "password": "encoreunpass1"},
    )
    assert res.status_code == 400


def test_change_password_rotates_session(fresh_client):
    client = fresh_client
    res = _register(client, "change.user@test.fr", "motdepasse1")
    assert res.status_code == 201, res.text
    old_token = res.json().get("access_token")

    wrong = client.post(
        "/api/auth/change-password",
        json={"current_password": "incorrect1", "new_password": "nouveaupass1"},
    )
    assert wrong.status_code == 400

    res = client.post(
        "/api/auth/change-password",
        json={"current_password": "motdepasse1", "new_password": "nouveaupass1"},
    )
    assert res.status_code == 200, res.text
    assert res.json()["user"]["email"] == "change.user@test.fr"
    assert client.get(
        "/api/auth/me", headers={"Authorization": f"Bearer {old_token}"}
    ).status_code == 401
    assert client.get("/api/auth/me").status_code == 200
    assert client.post(
        "/api/auth/login",
        json={"email": "change.user@test.fr", "password": "nouveaupass1"},
    ).status_code == 200


def test_google_only_account_cannot_change_password(fresh_client):
    client = fresh_client
    with get_db() as db:
        cur = db.execute(
            "INSERT INTO users (nom, email, password_hash, role, google_sub) "
            "VALUES (?, ?, ?, 'customer', ?)",
            ("Compte Google", "google.only@test.fr", "!google-oauth", "google-sub-test"),
        )
        user_id = cur.lastrowid
        row = dict(db.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone())
    token = security.create_access_token(row)
    res = client.post(
        "/api/auth/change-password",
        headers={"Authorization": f"Bearer {token}"},
        json={"current_password": "motdepasse1", "new_password": "nouveaupass1"},
    )
    assert res.status_code == 400
    assert "Google" in res.json()["detail"]


def test_auth_rate_limits(fresh_client, monkeypatch):
    client = fresh_client
    monkeypatch.setattr(config, "LOGIN_RATE_LIMIT", 2)
    monkeypatch.setattr(config, "LOGIN_RATE_WINDOW_SECONDS", 60)
    monkeypatch.setattr(config, "REGISTER_RATE_LIMIT", 1)
    monkeypatch.setattr(config, "REGISTER_RATE_WINDOW_SECONDS", 60)
    monkeypatch.setattr(config, "PASSWORD_RESET_RATE_LIMIT", 1)
    monkeypatch.setattr(config, "PASSWORD_RESET_RATE_WINDOW_SECONDS", 60)
    rate_limit.reset_auth_rate_limits()

    def login():
        return client.post(
            "/api/auth/login",
            json={"email": "rate.user@test.fr", "password": "mauvaispass1"},
        )

    assert login().status_code == 401
    assert login().status_code == 401
    limited = login()
    assert limited.status_code == 429
    assert limited.headers.get("Retry-After")
    assert "Trop de tentatives" in limited.json()["detail"]

    assert _register(client, "rate.register1@test.fr").status_code == 201
    rate_register = _register(client, "rate.register2@test.fr")
    assert rate_register.status_code == 429

    res = client.post(
        "/api/auth/forgot-password", json={"email": "rate.forgot@test.fr"}
    )
    assert res.status_code == 200
    res = client.post(
        "/api/auth/forgot-password", json={"email": "rate.forgot@test.fr"}
    )
    assert res.status_code == 429
    rate_limit.reset_auth_rate_limits()


def test_security_headers_and_health(fresh_client):
    client = fresh_client
    res = client.get("/api/health")
    assert res.status_code == 200 and res.json() == {"status": "ok"}
    assert res.headers["x-content-type-options"] == "nosniff"
    assert res.headers["x-frame-options"] == "DENY"
    assert res.headers["referrer-policy"] == "no-referrer"
    assert "camera=()" in res.headers["permissions-policy"]


def test_production_config_guard(monkeypatch):
    monkeypatch.setattr(config, "IS_PRODUCTION", True)
    monkeypatch.setattr(config, "SECRET_KEY", config.DEFAULT_SECRET_KEY)
    monkeypatch.setattr(config, "ALLOW_BEARER_AUTH", False)
    with pytest.raises(RuntimeError):
        config.validate_production_config()

    monkeypatch.setattr(config, "SECRET_KEY", "x" * 32)
    monkeypatch.setattr(config, "ALLOW_BEARER_AUTH", True)
    with pytest.raises(RuntimeError):
        config.validate_production_config()

    monkeypatch.setattr(config, "ALLOW_BEARER_AUTH", False)
    config.validate_production_config()


def test_migrations_are_idempotent():
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    try:
        conn.executescript(SCHEMA)
        apply_migrations(conn)
        first = [
            row["version"]
            for row in conn.execute("SELECT version FROM schema_migrations ORDER BY version")
        ]
        apply_migrations(conn)
        second = [
            row["version"]
            for row in conn.execute("SELECT version FROM schema_migrations ORDER BY version")
        ]
        assert first == second == [1, 2, 3, 4, 5, 6, 7, 8, 9]
        user_cols = {r["name"] for r in conn.execute("PRAGMA table_info(users)")}
        product_cols = {r["name"] for r in conn.execute("PRAGMA table_info(products)")}
        order_cols = {r["name"] for r in conn.execute("PRAGMA table_info(orders)")}
        assert "token_version" in user_cols
        assert {"tva_rate", "stock_quantity", "thumbnail_filename"} <= product_cols
        assert {
            "subtotal",
            "discount_amount",
            "tva_amount",
            "payment_status",
            "deposit_amount",
        } <= order_cols
        table = conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='password_reset_tokens'"
        ).fetchone()
        assert table is not None
    finally:
        conn.close()
    init_db()
    init_db()


def test_backup_script(tmp_path):
    source = tmp_path / "app.db"
    conn = sqlite3.connect(str(source))
    conn.execute("CREATE TABLE test (id INTEGER PRIMARY KEY, value TEXT)")
    conn.execute("INSERT INTO test (value) VALUES ('bonjour')")
    conn.commit()
    conn.close()

    dest_dir = tmp_path / "backups"
    first = backup_database(source, dest_dir, keep=2)
    assert first.is_file()
    copied = sqlite3.connect(str(first))
    assert copied.execute("SELECT value FROM test").fetchone()[0] == "bonjour"
    copied.close()

    for index in range(3):
        time.sleep(0.01)
        backup_database(source, dest_dir, keep=2)
    saved = list(dest_dir.glob("app-*.db"))
    assert len(saved) == 2
