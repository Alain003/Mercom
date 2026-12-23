import hashlib
import hmac
import json
import sys
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

SCRIPT_DIR = Path(__file__).resolve().parent.parent / "scripts"
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from sample_glb import build_sample_glb  # noqa: E402

from app import config, emailer, payments, rate_limit  # noqa: E402
from app.database import get_db  # noqa: E402
from app.main import app  # noqa: E402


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
        return res.json()["access_token"], res.json()["user"]

    merchant_token, merchant = register(
        "phase5.merchant@test.fr", "merchant", "Commerce Phase5"
    )
    customer_token, customer = register(
        "phase5.client@test.fr", "customer", "Client Phase5"
    )
    return {
        "merchant": merchant_token,
        "merchant_id": merchant["id"],
        "customer": customer_token,
        "customer_id": customer["id"],
    }


def _create_product(client, merchant_token):
    res = client.post(
        "/api/products",
        json={
            "nom": "Produit Stripe",
            "description": "Produit Phase 5",
            "categorie": "Test",
            "base_price": 200,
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
        json={
            "product_id": pid,
            "selections": {str(slot["id"]): {"option_id": slot["options"][0]["id"]}},
        },
    )
    assert res.status_code == 201, res.text
    return res.json()["share_code"]


def _create_order(client, users, share_code, *, email="phase5.order@test.fr"):
    res = client.post(
        "/api/orders",
        json={
            "share_code": share_code,
            "customer_name": "Client Stripe",
            "customer_email": email,
            "quantity": 1,
            "message": "Test Stripe",
        },
        headers=auth(users["customer"]),
    )
    assert res.status_code == 201, res.text
    return res.json()


def _prepare_order(client, users, share_code, *, deposit_percent=50):
    order = _create_order(client, users, share_code)
    res = client.patch(
        f"/api/orders/{order['id']}/quote",
        json={
            "discount_type": "",
            "discount_value": 0,
            "deposit_percent": deposit_percent,
        },
        headers=auth(users["merchant"]),
    )
    assert res.status_code == 200, res.text
    res = client.patch(
        f"/api/orders/{order['id']}/status",
        json={"status": "accepted"},
        headers=auth(users["merchant"]),
    )
    assert res.status_code == 200, res.text
    return res.json()


def _sign(payload: bytes, secret: str = "whsec_test", timestamp: int | None = None) -> str:
    ts = int(time.time()) if timestamp is None else timestamp
    expected = hmac.new(
        secret.encode("utf-8"),
        f"{ts}.".encode("utf-8") + payload,
        hashlib.sha256,
    ).hexdigest()
    return f"t={ts},v1={expected}"


def _post_webhook(client, event: dict, *, secret: str = "whsec_test", signature: str | None = None):
    payload = json.dumps(event).encode("utf-8")
    headers = {"Content-Type": "application/json"}
    headers["Stripe-Signature"] = signature if signature is not None else _sign(payload, secret)
    return client.post(
        "/api/payments/stripe/webhook", content=payload, headers=headers
    )


def _paid_event(event_id, session_id, order_id, kind, *, amount_total, currency="mga", intent="pi_test"):
    return {
        "id": event_id,
        "type": "checkout.session.completed",
        "data": {
            "object": {
                "id": session_id,
                "payment_status": "paid",
                "amount_total": amount_total,
                "currency": currency,
                "payment_intent": intent,
                "metadata": {"order_id": str(order_id), "kind": kind},
            }
        },
    }


@pytest.fixture
def stripe_env(monkeypatch):
    monkeypatch.setattr(config, "PAYMENT_MODE", "stripe")
    monkeypatch.setattr(config, "STRIPE_SECRET_KEY", "sk_test_phase5")
    monkeypatch.setattr(config, "STRIPE_WEBHOOK_SECRET", "whsec_test")
    monkeypatch.setattr(config, "STRIPE_CURRENCY", "mga")


def test_payment_config_modes(client, monkeypatch):
    res = client.get("/api/payments/config")
    assert res.status_code == 200, res.text
    assert res.json() == {
        "mode": "simulated",
        "provider": "simulated",
        "configured": True,
        "checkout_available": True,
        "currency": "MGA",
    }
    monkeypatch.setattr(config, "PAYMENT_MODE", "stripe")
    res = client.get("/api/payments/config")
    assert res.json()["mode"] == "stripe"
    assert res.json()["configured"] is False
    assert res.json()["checkout_available"] is False
    monkeypatch.setattr(config, "STRIPE_SECRET_KEY", "sk_test")
    monkeypatch.setattr(config, "STRIPE_WEBHOOK_SECRET", "whsec_test")
    res = client.get("/api/payments/config")
    assert res.json()["configured"] is True
    assert res.json()["checkout_available"] is True


def test_stripe_checkout_webhook_idempotence_refund(client, users, stripe_env, monkeypatch):
    stripe_calls = []
    counter = {"n": 0}

    def fake_stripe(method, path, data=None, idempotency_key=None):
        stripe_calls.append(
            {
                "method": method,
                "path": path,
                "data": dict(data or {}),
                "idempotency_key": idempotency_key,
            }
        )
        if path == "/v1/checkout/sessions":
            counter["n"] += 1
            n = counter["n"]
            amount_minor = int(data["line_items[0][price_data][unit_amount]"])
            return {
                "id": f"cs_test_{n}",
                "url": f"https://checkout.stripe.test/cs_test_{n}",
                "payment_intent": f"pi_test_{n}",
                "amount_total": amount_minor,
                "currency": data["line_items[0][price_data][currency]"],
            }
        if path == "/v1/refunds":
            return {"id": f"re_test_{len(stripe_calls)}", "status": "succeeded", "amount": int(data["amount"])}
        raise AssertionError(f"Chemin Stripe inattendu : {path}")

    monkeypatch.setattr(payments, "_stripe_request", fake_stripe)
    sent_emails = []
    monkeypatch.setattr(emailer, "_deliver", lambda message: sent_emails.append(message) or True)
    monkeypatch.setattr(config, "SMTP_HOST", "smtp.test")
    monkeypatch.setattr(config, "SMTP_FROM", "devis@forma3d.test")

    share_code = _create_product(client, users["merchant"])
    order = _prepare_order(client, users, share_code, deposit_percent=50)
    order_id = order["id"]
    assert order["total_price"] == 200.0
    assert order["deposit_amount"] == 100.0

    # Aucun débit réel : création de session Checkout Stripe
    res = client.post(
        f"/api/orders/{order_id}/pay", json={"kind": "deposit"}, headers=auth(users["customer"])
    )
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["payment_status"] == "unpaid"
    assert data["amount_paid"] == 0.0
    checkout = data["payment"]
    assert checkout["simulated"] is False
    assert checkout["provider"] == "stripe"
    assert checkout["checkout_url"] == "https://checkout.stripe.test/cs_test_1"
    assert checkout["session_id"] == "cs_test_1"
    assert checkout["amount"] == 100.0
    session_call = stripe_calls[-1]
    assert session_call["method"] == "POST"
    assert session_call["path"] == "/v1/checkout/sessions"
    form = session_call["data"]
    assert form["mode"] == "payment"
    assert form["line_items[0][price_data][currency]"] == "mga"
    assert form["line_items[0][price_data][unit_amount]"] == "100"
    assert form["metadata[order_id]"] == str(order_id)
    assert form["metadata[kind]"] == "deposit"
    assert form["customer_email"] == "phase5.order@test.fr"
    assert "payment=success&session_id={CHECKOUT_SESSION_ID}" in form["success_url"]
    assert "payment=cancel" in form["cancel_url"]
    with get_db() as db:
        row = db.execute(
            "SELECT * FROM payment_sessions WHERE session_id = 'cs_test_1'"
        ).fetchone()
        assert row["status"] == "pending"
        assert row["order_id"] == order_id
        assert row["amount"] == 100.0
        events = db.execute("SELECT COUNT(*) FROM payment_events").fetchone()[0]
        assert events == 0
    merchant_notifs = client.get("/api/notifications", headers=auth(users["merchant"])).json()["items"]
    assert not any(
        item["order_id"] == order_id and item["type"] == "payment_received"
        for item in merchant_notifs
    )

    # Webhook réel : signature invalide refusée, puis paiement encaissé
    event = _paid_event(
        "evt_test_paid_1", "cs_test_1", order_id, "deposit", amount_total=100, intent="pi_test_1"
    )
    payload = json.dumps(event).encode("utf-8")
    bad = _post_webhook(client, event, signature="t=1,v1=deadbeef")
    assert bad.status_code == 400
    wrong_secret = _post_webhook(client, event, secret="whsec_autre")
    assert wrong_secret.status_code == 400
    with get_db() as db:
        assert db.execute("SELECT COUNT(*) FROM payment_events").fetchone()[0] == 0

    sent_emails.clear()
    res = _post_webhook(client, event)
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["duplicate"] is False
    assert body["result"] == "processed"
    assert body["payment"]["simulated"] is False
    assert body["payment"]["reference"] == "pi_test_1"
    with get_db() as db:
        row = db.execute(
            "SELECT * FROM payment_sessions WHERE session_id = 'cs_test_1'"
        ).fetchone()
        assert row["status"] == "paid"
        assert row["payment_intent"] == "pi_test_1"
        ev = db.execute(
            "SELECT * FROM payment_events WHERE event_id = 'evt_test_paid_1'"
        ).fetchone()
        assert ev["status"] == "processed"
        assert ev["order_id"] == order_id
        assert ev["session_id"] == "cs_test_1"

    mine = client.get("/api/orders/mine", headers=auth(users["customer"])).json()
    paid_order = next(item for item in mine if item["id"] == order_id)
    assert paid_order["payment_status"] == "deposit_paid"
    assert paid_order["amount_paid"] == 100.0
    assert paid_order["payment_reference"] == "pi_test_1"
    notifs = client.get("/api/notifications", headers=auth(users["merchant"])).json()["items"]
    payment_notifs = [
        item for item in notifs
        if item["order_id"] == order_id and item["type"] == "payment_received"
    ]
    assert len(payment_notifs) == 1
    assert "Paiement reçu" in payment_notifs[0]["title"]
    assert "simulé" not in payment_notifs[0]["title"]
    assert "100.00" in payment_notifs[0]["body"]
    assert len(sent_emails) == 1
    assert "pi_test_1" in sent_emails[0].get_content() or "pi_test_1" in (
        sent_emails[0].as_string() if hasattr(sent_emails[0], "as_string") else str(sent_emails[0])
    )

    # Rejeu du même événement : idempotence
    res = _post_webhook(client, event)
    assert res.status_code == 200
    assert res.json()["duplicate"] is True
    assert res.json()["status"] == "processed"
    mine = client.get("/api/orders/mine", headers=auth(users["customer"])).json()
    paid_order = next(item for item in mine if item["id"] == order_id)
    assert paid_order["payment_status"] == "deposit_paid"
    assert paid_order["amount_paid"] == 100.0
    with get_db() as db:
        assert db.execute("SELECT COUNT(*) FROM payment_events").fetchone()[0] == 1
    notifs = client.get("/api/notifications", headers=auth(users["merchant"])).json()["items"]
    assert len(
        [
            item for item in notifs
            if item["order_id"] == order_id and item["type"] == "payment_received"
        ]
    ) == 1
    assert len(sent_emails) == 1

    # Autre événement pour la même session déjà réglée : ignoré, pas de double crédit
    second_event = _paid_event(
        "evt_test_paid_1bis", "cs_test_1", order_id, "deposit", amount_total=100, intent="pi_test_1"
    )
    res = _post_webhook(client, second_event)
    assert res.status_code == 200, res.text
    assert res.json()["result"] == "ignored"
    assert res.json()["reason"] == "session_deja_traitee"
    mine = client.get("/api/orders/mine", headers=auth(users["customer"])).json()
    paid_order = next(item for item in mine if item["id"] == order_id)
    assert paid_order["payment_status"] == "deposit_paid"
    assert paid_order["amount_paid"] == 100.0

    # Solde : montant incohérent refusé puis paiement valide
    res = client.post(
        f"/api/orders/{order_id}/pay", json={"kind": "balance"}, headers=auth(users["customer"])
    )
    assert res.status_code == 200, res.text
    balance_session = res.json()["payment"]["session_id"]
    assert res.json()["payment"]["amount"] == 100.0
    bad_amount_event = _paid_event(
        "evt_test_balance_bad",
        balance_session,
        order_id,
        "balance",
        amount_total=50,
        intent="pi_test_balance_bad",
    )
    res = _post_webhook(client, bad_amount_event)
    assert res.status_code == 200, res.text
    assert res.json()["result"] == "error"
    assert res.json()["reason"] == "montant_invalide"
    mine = client.get("/api/orders/mine", headers=auth(users["customer"])).json()
    paid_order = next(item for item in mine if item["id"] == order_id)
    assert paid_order["payment_status"] == "deposit_paid"
    assert paid_order["amount_paid"] == 100.0

    balance_event = _paid_event(
        "evt_test_balance_ok",
        balance_session,
        order_id,
        "balance",
        amount_total=100,
        intent="pi_test_balance",
    )
    res = _post_webhook(client, balance_event)
    assert res.status_code == 200, res.text
    assert res.json()["result"] == "processed"
    mine = client.get("/api/orders/mine", headers=auth(users["customer"])).json()
    paid_order = next(item for item in mine if item["id"] == order_id)
    assert paid_order["payment_status"] == "paid"
    assert paid_order["amount_paid"] == 200.0
    assert paid_order["payment_reference"] == "pi_test_balance"
    assert len(sent_emails) == 2

    # Refus commerçant : remboursement Stripe des deux paiements encaissés
    res = client.patch(
        f"/api/orders/{order_id}/status",
        json={"status": "refused", "merchant_reply": "Indisponible"},
        headers=auth(users["merchant"]),
    )
    assert res.status_code == 200, res.text
    refused = res.json()
    assert refused["status"] == "refused"
    assert refused["payment_status"] == "refunded"
    refund_calls = [call for call in stripe_calls if call["path"] == "/v1/refunds"]
    assert len(refund_calls) == 2
    assert {call["data"]["payment_intent"] for call in refund_calls} == {
        "pi_test_1",
        "pi_test_balance",
    }
    assert all(call["data"]["amount"] == "100" for call in refund_calls)
    assert refund_calls[0]["idempotency_key"] != refund_calls[1]["idempotency_key"]
    with get_db() as db:
        statuses = [
            row["status"]
            for row in db.execute(
                "SELECT status FROM payment_sessions WHERE order_id = ?", (order_id,)
            ).fetchall()
        ]
        assert statuses == ["refunded", "refunded"]
    client_notifs = client.get("/api/notifications", headers=auth(users["customer"])).json()["items"]
    refund_notif = next(
        item for item in client_notifs
        if item["order_id"] == order_id and "remboursé" in item["body"]
    )
    assert "Stripe" in refund_notif["body"]


def test_stripe_webhook_reconciles_external_refund_and_tracked_checkout(
    client, users, stripe_env, monkeypatch
):
    counter = {"n": 0}

    def fake_stripe(method, path, data=None, idempotency_key=None):
        if path == "/v1/checkout/sessions":
            counter["n"] += 1
            n = counter["n"]
            return {
                "id": f"cs_ext_{n}",
                "url": f"https://checkout.stripe.test/cs_ext_{n}",
                "payment_intent": f"pi_ext_{n}",
                "amount_total": int(data["line_items[0][price_data][unit_amount]"]),
                "currency": data["line_items[0][price_data][currency]"],
            }
        raise AssertionError(f"Chemin Stripe inattendu : {path}")

    monkeypatch.setattr(payments, "_stripe_request", fake_stripe)
    share_code = _create_product(client, users["merchant"])
    order = _prepare_order(client, users, share_code, deposit_percent=0)
    order_id = order["id"]
    res = client.post(
        "/api/orders",
        json={
            "share_code": share_code,
            "customer_name": "Client Public",
            "customer_email": "phase5.public@test.fr",
            "quantity": 1,
            "message": "Suivi public",
        },
        headers=auth(users["customer"]),
    )
    assert res.status_code == 201, res.text
    tracked_order = res.json()
    token = tracked_order["tracking_token"]
    res = client.patch(
        f"/api/orders/{tracked_order['id']}/status",
        json={"status": "accepted"},
        headers=auth(users["merchant"]),
    )
    assert res.status_code == 200, res.text
    res = client.post(
        f"/api/orders/track/{token}/pay", json={"kind": "balance"}
    )
    assert res.status_code == 200, res.text
    checkout = res.json()["payment"]
    assert checkout["simulated"] is False
    assert checkout["checkout_url"].startswith("https://checkout.stripe.test/")
    session_id = checkout["session_id"]
    with get_db() as db:
        row = db.execute(
            "SELECT * FROM payment_sessions WHERE session_id = ?", (session_id,)
        ).fetchone()
        assert row["order_id"] == tracked_order["id"]
        assert row["amount"] == 200.0
        assert row["status"] == "pending"
    paid_event = _paid_event(
        "evt_ext_paid",
        session_id,
        tracked_order["id"],
        "balance",
        amount_total=200,
        intent="pi_ext_paid",
    )
    res = _post_webhook(client, paid_event)
    assert res.status_code == 200, res.text
    assert res.json()["result"] == "processed"
    tracked = client.get(f"/api/orders/track/{token}").json()
    assert tracked["payment_status"] == "paid"
    assert tracked["amount_paid"] == 200.0

    # Remboursement initié côté Stripe (Dashboard) : réconciliation idempotente
    refund_event = {
        "id": "evt_ext_refund",
        "type": "charge.refunded",
        "data": {
            "object": {
                "id": "ch_ext_paid",
                "payment_intent": "pi_ext_paid",
                "refunded": True,
                "amount_refunded": 200,
                "currency": "mga",
            }
        },
    }
    res = _post_webhook(client, refund_event)
    assert res.status_code == 200, res.text
    assert res.json()["result"] == "processed"
    assert res.json()["reason"] == "remboursement_enregistre"
    tracked = client.get(f"/api/orders/track/{token}").json()
    assert tracked["payment_status"] == "refunded"
    with get_db() as db:
        row = db.execute(
            "SELECT * FROM payment_sessions WHERE session_id = ?", (session_id,)
        ).fetchone()
        assert row["status"] == "refunded"
    res = _post_webhook(client, refund_event)
    assert res.status_code == 200
    assert res.json()["duplicate"] is True
    notifs = client.get("/api/notifications", headers=auth(users["customer"])).json()["items"]
    assert any(
        item["order_id"] == tracked_order["id"] and item["type"] == "payment_refunded"
        for item in notifs
    )

    # Session expirée : simple mise à jour du statut de session
    res = client.post(
        f"/api/orders/{order_id}/pay", json={"kind": "balance"}, headers=auth(users["customer"])
    )
    assert res.status_code == 200, res.text
    expiring_session = res.json()["payment"]["session_id"]
    expired_event = {
        "id": "evt_ext_expired",
        "type": "checkout.session.expired",
        "data": {"object": {"id": expiring_session}},
    }
    res = _post_webhook(client, expired_event)
    assert res.status_code == 200, res.text
    assert res.json()["reason"] == "session_expiree"
    with get_db() as db:
        row = db.execute(
            "SELECT status FROM payment_sessions WHERE session_id = ?", (expiring_session,)
        ).fetchone()
        assert row["status"] == "expired"
