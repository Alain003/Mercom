import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

SCRIPT_DIR = Path(__file__).resolve().parent.parent / "scripts"
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from sample_glb import build_sample_glb  # noqa: E402

from app import config, push, rate_limit  # noqa: E402
from app.database import get_db  # noqa: E402
from app.main import app  # noqa: E402

P256DH = "p256dh-key-1234567890abcdef"
AUTH = "auth-secret-1234567890"


class BearerTestClient(TestClient):
    def request(self, method, url, *args, **kwargs):
        self.cookies.clear()
        return super().request(method, url, *args, **kwargs)


def auth(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture(scope="module")
def client():
    rate_limit.reset_auth_rate_limits()
    rate_limit.reset_order_rate_limits()
    with BearerTestClient(app) as test_client:
        yield test_client
    rate_limit.reset_auth_rate_limits()
    rate_limit.reset_order_rate_limits()


@pytest.fixture(scope="module")
def users(client):
    def register(email, role, nom):
        res = client.post(
            "/api/auth/register",
            json={"nom": nom, "email": email, "password": "motdepasse1", "role": role},
        )
        assert res.status_code == 201, res.text
        data = res.json()
        return data["access_token"], data["user"]

    merchant_token, merchant = register(
        "phase4.merchant@test.fr", "merchant", "Commerce Phase4"
    )
    customer_token, customer = register(
        "phase4.client@test.fr", "customer", "Client Phase4"
    )
    return {
        "merchant": merchant_token,
        "merchant_id": merchant["id"],
        "customer": customer_token,
        "customer_id": customer["id"],
    }


def _clear_subscriptions():
    with get_db() as db:
        db.execute("DELETE FROM push_subscriptions")


def _subscribe_payload(endpoint):
    return {
        "endpoint": endpoint,
        "keys": {"p256dh": P256DH, "auth": AUTH},
    }


def _create_order_product(client, merchant_token):
    res = client.post(
        "/api/products",
        json={
            "nom": "Produit Push",
            "description": "Produit Phase 4",
            "categorie": "Test",
            "base_price": 50,
        },
        headers=auth(merchant_token),
    )
    assert res.status_code == 201, res.text
    pid = res.json()["id"]
    res = client.post(
        f"/api/products/{pid}/model",
        files={"file": ("modele.glb", build_sample_glb(), "model/gltf-binary")},
        headers=auth(merchant_token),
    )
    assert res.status_code == 200, res.text
    res = client.put(
        f"/api/products/{pid}/customization",
        json={
            "slots": [
                {
                    "material_name": "Corps",
                    "label": "Boîtier",
                    "slot_type": "color",
                    "options": [
                        {
                            "label": "Standard",
                            "value": "#5a6672",
                            "price_delta": 0,
                            "is_default": True,
                        }
                    ],
                }
            ]
        },
        headers=auth(merchant_token),
    )
    assert res.status_code == 200, res.text
    slot = res.json()["slots"][0]
    res = client.patch(
        f"/api/products/{pid}", json={"is_published": True}, headers=auth(merchant_token)
    )
    assert res.status_code == 200, res.text
    res = client.post(
        "/api/configurations",
        json={"product_id": pid, "selections": {str(slot["id"]): {"option_id": slot["options"][0]["id"]}}},
    )
    assert res.status_code == 201, res.text
    return res.json()["share_code"]


def test_push_config_and_subscription_validation(client, users):
    _clear_subscriptions()
    res = client.get("/api/push/config")
    assert res.status_code == 200, res.text
    cfg = res.json()
    assert cfg["enabled"] is True
    assert cfg["simulated"] is False
    assert len(cfg["public_key"]) > 40
    assert (config.DATA_DIR / "vapid_private_key.pem").is_file()
    assert "PRIVATE KEY" in (config.DATA_DIR / "vapid_private_key.pem").read_text()

    res = client.post(
        "/api/push/subscribe", json=_subscribe_payload("https://push.example.test/a")
    )
    assert res.status_code == 401

    customer_token = users["customer"]
    bad = _subscribe_payload("http://push.example.test/a")
    assert client.post(
        "/api/push/subscribe", json=bad, headers=auth(customer_token)
    ).status_code == 400
    bad = _subscribe_payload("https://push.example.test/a")
    bad["keys"]["p256dh"] = "court"
    assert client.post(
        "/api/push/subscribe", json=bad, headers=auth(customer_token)
    ).status_code == 400

    endpoint_a = "https://push.example.test/a"
    res = client.post(
        "/api/push/subscribe",
        json=_subscribe_payload(endpoint_a),
        headers={**auth(customer_token), "User-Agent": "PytestAgent/1.0"},
    )
    assert res.status_code == 200, res.text
    assert res.json()["count"] == 1
    with get_db() as db:
        agent = db.execute(
            "SELECT user_agent FROM push_subscriptions WHERE endpoint = ?",
            (endpoint_a,),
        ).fetchone()
    assert agent["user_agent"] == "PytestAgent/1.0"
    res = client.post(
        "/api/push/subscribe",
        json=_subscribe_payload(endpoint_a),
        headers=auth(customer_token),
    )
    assert res.status_code == 200
    assert res.json()["count"] == 1

    for name in ("b", "c", "d"):
        res = client.post(
            "/api/push/subscribe",
            json=_subscribe_payload(f"https://push.example.test/{name}"),
            headers=auth(customer_token),
        )
        assert res.status_code == 200, res.text
    assert res.json()["count"] == 3
    with get_db() as db:
        endpoints = {
            row["endpoint"]
            for row in db.execute(
                "SELECT endpoint FROM push_subscriptions WHERE user_id = ?",
                (users["customer_id"],),
            ).fetchall()
        }
        agent = db.execute(
            "SELECT user_agent FROM push_subscriptions WHERE endpoint = ?",
            ("https://push.example.test/d",),
        ).fetchone()
    assert endpoints == {
        "https://push.example.test/b",
        "https://push.example.test/c",
        "https://push.example.test/d",
    }
    assert agent["user_agent"] == "testclient"

    endpoint_b = "https://push.example.test/b"
    res = client.request(
        "DELETE",
        "/api/push/subscribe",
        json={"endpoint": endpoint_b},
        headers=auth(users["merchant"]),
    )
    assert res.status_code == 200
    assert res.json()["removed"] is False
    res = client.request(
        "DELETE",
        "/api/push/subscribe",
        json={"endpoint": endpoint_b},
        headers=auth(customer_token),
    )
    assert res.status_code == 200
    assert res.json()["removed"] is True
    assert res.json()["count"] == 2
    res = client.request(
        "DELETE",
        "/api/push/subscribe",
        json={"endpoint": endpoint_b},
        headers=auth(customer_token),
    )
    assert res.status_code == 200
    assert res.json()["removed"] is False
    res = client.request("DELETE", "/api/push/subscribe", headers=auth(customer_token))
    assert res.status_code == 400
    _clear_subscriptions()


def test_push_dispatch_simulated_real_and_route(client, users, monkeypatch):
    _clear_subscriptions()
    customer_id = users["customer_id"]
    merchant_id = users["merchant_id"]
    push.save_subscription(customer_id, "https://push.example.test/sent", P256DH, AUTH)
    push.save_subscription(customer_id, "https://push.example.test/gone", P256DH, AUTH)
    push.save_subscription(merchant_id, "https://push.example.test/merchant", P256DH, AUTH)

    merchant_payload = push.build_payload(
        {"role": "merchant"},
        {"id": 9, "order_id": 42, "type": "order_status", "title": "T", "body": "B"},
    )
    assert merchant_payload["url"] == "/dashboard.html#order-42"
    assert merchant_payload["tag"] == "forma3d-9"
    customer_payload = push.build_payload(
        {"role": "customer"}, {"order_id": 42, "title": "T", "body": "B"}
    )
    assert customer_payload["url"] == "/mes-demandes.html#order-42"
    assert push.build_payload(None, {"title": "T"})["url"] == "/"

    notification = {
        "id": 11,
        "order_id": 42,
        "type": "order_status",
        "title": "Commande mise à jour",
        "body": "Votre commande est prête",
    }
    monkeypatch.setattr(push, "get_vapid_keys", lambda: None)
    simulated = push.dispatch_notification(customer_id, notification)
    assert simulated["configured"] is False
    assert simulated["simulated"] is True
    assert simulated["subscribers"] == 2
    assert simulated["simulated_count"] == 2
    assert simulated["sent"] == 0

    calls = []

    def fake_deliver(subscription, payload, vapid_keys):
        calls.append((subscription, payload, vapid_keys))
        if subscription["endpoint"].endswith("/gone"):
            return "gone"
        return "sent"

    monkeypatch.setattr(push, "get_vapid_keys", lambda: ("public-key", "private-pem"))
    monkeypatch.setattr(push, "_deliver", fake_deliver)
    delivered = push.dispatch_notification(customer_id, notification)
    assert delivered == {
        "configured": True,
        "simulated": False,
        "subscribers": 2,
        "sent": 1,
        "failed": 0,
        "removed": 1,
    }
    assert len(calls) == 2
    sent_call = next(call for call in calls if call[0]["endpoint"].endswith("/sent"))
    assert sent_call[2] == ("public-key", "private-pem")
    assert sent_call[1]["title"] == "Commande mise à jour"
    assert sent_call[1]["url"] == "/mes-demandes.html#order-42"
    with get_db() as db:
        remaining = {
            row["endpoint"]
            for row in db.execute(
                "SELECT endpoint FROM push_subscriptions WHERE user_id = ?",
                (customer_id,),
            ).fetchall()
        }
    assert remaining == {"https://push.example.test/sent"}
    assert push.count_subscriptions(merchant_id) == 1

    monkeypatch.setattr(push, "_deliver", lambda sub, payload, keys: "failed")
    failed = push.dispatch_notification(merchant_id, notification)
    assert failed["sent"] == 0
    assert failed["failed"] == 1
    assert failed["removed"] == 0

    res = client.post("/api/push/test", headers=auth(users["customer"]))
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["ok"] is True
    assert body["simulated"] is False
    assert body["subscribers"] == 1
    assert body["failed"] == 1

    monkeypatch.setattr(push, "get_vapid_keys", lambda: None)
    res = client.post("/api/push/test", headers=auth(users["customer"]))
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["simulated"] is True
    assert body["simulated_count"] == 1
    _clear_subscriptions()


def test_order_creation_schedules_push_dispatch(client, users, monkeypatch):
    _clear_subscriptions()
    merchant_token = users["merchant"]
    share_code = _create_order_product(client, merchant_token)
    push.save_subscription(
        users["merchant_id"], "https://push.example.test/merchant", P256DH, AUTH
    )
    captured = []

    def fake_dispatch(user_id, notification):
        captured.append((user_id, notification))
        return {"configured": True, "simulated": False, "subscribers": 1, "sent": 1}

    monkeypatch.setattr(push, "dispatch_notification", fake_dispatch)
    res = client.post(
        "/api/orders",
        json={
            "share_code": share_code,
            "customer_name": "Client Push",
            "customer_email": "phase4.order@test.fr",
            "quantity": 1,
            "message": "Test push",
        },
        headers=auth(users["customer"]),
    )
    assert res.status_code == 201, res.text
    order_id = res.json()["id"]
    assert len(captured) == 1
    assert captured[0][0] == users["merchant_id"]
    assert captured[0][1]["order_id"] == order_id
    assert captured[0][1]["type"] == "new_order"
    assert captured[0][1]["title"]
    _clear_subscriptions()
