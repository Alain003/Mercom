import csv
import hashlib
import io
import os
import sys
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

SCRIPT_DIR = Path(__file__).resolve().parent.parent / "scripts"
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from sample_glb import build_sample_glb  # noqa: E402

from app import config, emailer, maintenance, pdf_archive, rate_limit  # noqa: E402
from app.database import get_db  # noqa: E402
from app.main import app  # noqa: E402
from app.routers import orders as orders_router  # noqa: E402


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

    merchant_token, _ = register("phase2.merchant@test.fr", "merchant", "Commerce Phase2")
    customer_token, customer = register("phase2.client@test.fr", "customer", "Client Phase2")
    other_token, _ = register("phase2.autre@test.fr", "merchant", "Autre Phase2")
    return {
        "merchant": merchant_token,
        "customer": customer_token,
        "customer_id": customer["id"],
        "other": other_token,
    }


def _create_product(client, merchant_token, *, nom, base_price=100, tva_rate=0, stock_quantity=None):
    res = client.post(
        "/api/products",
        json={
            "nom": nom,
            "description": "Produit Phase 2",
            "categorie": "Test",
            "base_price": base_price,
            "tva_rate": tva_rate,
            "stock_quantity": stock_quantity,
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
                        {"label": "Standard", "value": "#5a6672", "price_delta": 0, "is_default": True},
                        {"label": "Premium", "value": "#b23a2f", "price_delta": 25},
                    ],
                }
            ]
        },
        headers=auth(merchant_token),
    )
    assert res.status_code == 200, res.text
    slot = res.json()["slots"][0]
    premium = next(opt for opt in slot["options"] if opt["label"] == "Premium")
    res = client.patch(
        f"/api/products/{pid}", json={"is_published": True}, headers=auth(merchant_token)
    )
    assert res.status_code == 200, res.text
    res = client.post(
        "/api/configurations",
        json={"product_id": pid, "selections": {str(slot["id"]): {"option_id": premium["id"]}}},
    )
    assert res.status_code == 201, res.text
    cfg = res.json()
    return {
        "pid": pid,
        "slot": slot,
        "premium": premium,
        "share_code": cfg["share_code"],
        "config_total": cfg["total_price"],
    }


def _create_order(client, product, token=None, *, quantity=1, email="phase2.order@test.fr", name="Client Commande"):
    payload = {
        "share_code": product["share_code"],
        "customer_name": name,
        "customer_email": email,
        "quantity": quantity,
        "message": "Test Phase 2",
    }
    headers = auth(token) if token else {}
    return client.post("/api/orders", json=payload, headers=headers)


def test_product_tva_and_stock_fields(client, users):
    mt = users["merchant"]
    res = client.post(
        "/api/products",
        json={
            "nom": "Produit Champs Commerce",
            "base_price": 50,
            "tva_rate": 20,
            "stock_quantity": 3,
        },
        headers=auth(mt),
    )
    assert res.status_code == 201, res.text
    product = res.json()
    pid = product["id"]
    assert product["tva_rate"] == 20.0
    assert product["stock_quantity"] == 3

    res = client.patch(f"/api/products/{pid}", json={"stock_quantity": None}, headers=auth(mt))
    assert res.status_code == 200, res.text
    assert res.json()["stock_quantity"] is None
    assert res.json()["tva_rate"] == 20.0

    res = client.patch(
        f"/api/products/{pid}",
        json={"tva_rate": 10, "stock_quantity": 0},
        headers=auth(mt),
    )
    assert res.status_code == 200, res.text
    assert res.json()["tva_rate"] == 10.0
    assert res.json()["stock_quantity"] == 0

    assert (
        client.patch(f"/api/products/{pid}", json={"tva_rate": 101}, headers=auth(mt)).status_code
        == 422
    )
    assert (
        client.patch(f"/api/products/{pid}", json={"stock_quantity": -1}, headers=auth(mt)).status_code
        == 422
    )

    other = client.get(f"/api/products/{pid}", headers=auth(users["other"]))
    assert other.status_code == 404
    owner = client.get(f"/api/products/{pid}", headers=auth(mt))
    assert owner.status_code == 200
    assert owner.json()["tva_rate"] == 10.0
    assert owner.json()["stock_quantity"] == 0


def test_tva_quote_discount_payments_pdf_csv_and_emails(client, users, monkeypatch):
    mt = users["merchant"]
    ct = users["customer"]
    product = _create_product(
        client, mt, nom="Produit TVA Paiement", base_price=100, tva_rate=20, stock_quantity=10
    )
    assert product["config_total"] == 125.0

    res = _create_order(client, product, ct, quantity=2)
    assert res.status_code == 201, res.text
    order = res.json()
    oid = order["id"]
    track_token = order["tracking_token"]
    assert order["unit_price"] == 125.0
    assert order["subtotal"] == 250.0
    assert order["tva_rate"] == 20.0
    assert order["tva_amount"] == 50.0
    assert order["total_price"] == 300.0
    assert order["discount_amount"] == 0.0
    assert order["payment_status"] == "unpaid"
    assert order["payment_status_label"] == "Non payé"
    assert order["deposit_amount"] == 0.0
    assert order["amount_paid"] == 0.0
    assert order["amount_due"] == 300.0
    assert order["paid_at"] is None

    res = client.post(f"/api/orders/{oid}/pay", json={"kind": "balance"}, headers=auth(ct))
    assert res.status_code == 400
    assert "acceptée" in res.json()["detail"]

    res = client.patch(
        f"/api/orders/{oid}/quote",
        json={"discount_type": "percent", "discount_value": 10, "deposit_percent": 30},
        headers=auth(users["other"]),
    )
    assert res.status_code == 404

    res = client.patch(
        f"/api/orders/{oid}/quote",
        json={"discount_type": "percent", "discount_value": 10, "deposit_percent": 30},
        headers=auth(mt),
    )
    assert res.status_code == 200, res.text
    quoted = res.json()
    assert quoted["discount_type"] == "percent"
    assert quoted["discount_value"] == 10.0
    assert quoted["discount_amount"] == 25.0
    assert quoted["tva_amount"] == 45.0
    assert quoted["total_price"] == 270.0
    assert quoted["deposit_percent"] == 30.0
    assert quoted["deposit_amount"] == 81.0
    assert quoted["amount_due"] == 81.0

    notifs = client.get("/api/notifications", headers=auth(ct)).json()
    quote_notif = next(
        item for item in notifs["items"] if item["order_id"] == oid and item["type"] == "quote_updated"
    )
    assert "270.00" in quote_notif["body"]

    res = client.patch(
        f"/api/orders/{oid}/status", json={"status": "accepted"}, headers=auth(mt)
    )
    assert res.status_code == 200, res.text

    res = client.post(f"/api/orders/{oid}/pay", json={"kind": "balance"}, headers=auth(ct))
    assert res.status_code == 400
    assert "acompte" in res.json()["detail"].lower()

    sent = []
    monkeypatch.setattr(emailer, "_deliver", lambda message: sent.append(message) or True)
    monkeypatch.setattr(config, "SMTP_HOST", "smtp.test")
    monkeypatch.setattr(config, "SMTP_FROM", "devis@forma3d.test")

    res = client.post(f"/api/orders/{oid}/pay", json={"kind": "deposit"}, headers=auth(ct))
    assert res.status_code == 200, res.text
    paid = res.json()
    assert paid["payment_status"] == "deposit_paid"
    assert paid["amount_paid"] == 81.0
    assert paid["amount_due"] == 189.0
    assert paid["payment_reference"].startswith(f"SIM-{oid}-")
    assert paid["paid_at"]
    assert paid["payment"]["simulated"] is True
    assert paid["payment"]["kind"] == "deposit"
    assert paid["payment"]["amount"] == 81.0
    assert paid["payment"]["reference"] == paid["payment_reference"]
    assert paid["payment"]["status"] == "deposit_paid"
    assert len(sent) == 1
    receipt = sent[0]
    assert "Paiement simulé" in receipt["Subject"]
    receipt_text = receipt.get_content()
    assert "Aucun débit réel" in receipt_text
    assert paid["payment_reference"] in receipt_text
    assert "81.0" in receipt_text

    res = client.post(f"/api/orders/{oid}/pay", json={"kind": "deposit"}, headers=auth(ct))
    assert res.status_code == 400
    assert "déjà" in res.json()["detail"]

    res = client.patch(
        f"/api/orders/{oid}/quote",
        json={"discount_type": "percent", "discount_value": 20, "deposit_percent": 50},
        headers=auth(mt),
    )
    assert res.status_code == 400
    assert "paiement" in res.json()["detail"].lower()

    merchant_notifs = client.get("/api/notifications", headers=auth(mt)).json()
    payment_notif = next(
        item
        for item in merchant_notifs["items"]
        if item["order_id"] == oid and item["type"] == "payment_received"
    )
    assert "Acompte" in payment_notif["title"] or "Paiement simulé" in payment_notif["title"]
    assert "81.00" in payment_notif["body"]

    res = client.post(f"/api/orders/{oid}/pay", json={"kind": "balance"}, headers=auth(ct))
    assert res.status_code == 200, res.text
    settled = res.json()
    assert settled["payment_status"] == "paid"
    assert settled["amount_paid"] == 270.0
    assert settled["amount_due"] == 0.0
    assert settled["payment"]["amount"] == 189.0
    assert settled["payment"]["status"] == "paid"

    res = client.post(f"/api/orders/{oid}/pay", json={"kind": "balance"}, headers=auth(ct))
    assert res.status_code == 400
    assert "déjà payée" in res.json()["detail"]

    res = client.get(f"/api/orders/track/{track_token}")
    assert res.status_code == 200
    tracked = res.json()
    assert tracked["payment_status"] == "paid"
    assert tracked["amount_paid"] == 270.0
    assert "customer_email" not in tracked

    for token in (mt, ct):
        res = client.get(f"/api/orders/{oid}/pdf", headers=auth(token))
        assert res.status_code == 200
        assert res.content.startswith(b"%PDF-") and len(res.content) > 2000
    res = client.get(f"/api/orders/track/{track_token}/pdf")
    assert res.status_code == 200 and res.content.startswith(b"%PDF-")

    res = client.get("/api/orders/export.csv?q=phase2.order@test.fr", headers=auth(mt))
    assert res.status_code == 200
    rows = list(csv.reader(io.StringIO(res.content.decode("utf-8-sig")), delimiter=";"))
    header = rows[0]
    row = rows[1]
    assert header[13:] == [
        "Sous-total HT",
        "Type de remise",
        "Valeur remise",
        "Remise",
        "TVA (%)",
        "Montant TVA",
        "Total TTC",
        "Acompte (%)",
        "Acompte demandé",
        "Montant payé",
        "Reste à payer",
        "Statut paiement",
    ]
    assert row[7] == "125,00"
    assert row[8] == "270,00"
    assert row[13] == "250,00"
    assert row[14] == "percent"
    assert row[15] == "10,00"
    assert row[16] == "25,00"
    assert row[17] == "20,00"
    assert row[18] == "45,00"
    assert row[19] == "270,00"
    assert row[20] == "30,00"
    assert row[21] == "81,00"
    assert row[22] == "270,00"
    assert row[23] == "0,00"
    assert row[24] == "Payé"


def test_quote_amount_discount_cap_and_public_payment(client, users):
    mt = users["merchant"]
    product = _create_product(
        client, mt, nom="Produit Remise Forfait", base_price=100, tva_rate=10, stock_quantity=None
    )
    res = _create_order(client, product, None, quantity=1, email="guest.phase2@test.fr", name="Invité")
    assert res.status_code == 201, res.text
    order = res.json()
    oid = order["id"]
    assert order["subtotal"] == 125.0
    assert order["tva_amount"] == 12.5
    assert order["total_price"] == 137.5

    res = client.patch(
        f"/api/orders/{oid}/quote",
        json={"discount_type": "", "discount_value": 5},
        headers=auth(mt),
    )
    assert res.status_code == 400
    res = client.patch(
        f"/api/orders/{oid}/quote",
        json={"discount_type": "percent", "discount_value": 120},
        headers=auth(mt),
    )
    assert res.status_code == 400
    res = client.patch(
        f"/api/orders/{oid}/quote",
        json={"discount_type": "amount", "discount_value": 9999, "deposit_percent": 50},
        headers=auth(mt),
    )
    assert res.status_code == 200, res.text
    quoted = res.json()
    assert quoted["discount_amount"] == 125.0
    assert quoted["tva_amount"] == 0.0
    assert quoted["total_price"] == 0.0
    assert quoted["deposit_amount"] == 0.0

    res = client.patch(
        f"/api/orders/{oid}/quote",
        json={"discount_type": "", "discount_value": 0, "deposit_percent": 40},
        headers=auth(mt),
    )
    assert res.status_code == 200, res.text
    quoted = res.json()
    assert quoted["discount_amount"] == 0.0
    assert quoted["total_price"] == 137.5
    assert quoted["deposit_amount"] == 55.0


    res = client.patch(
        f"/api/orders/{oid}/status", json={"status": "accepted"}, headers=auth(mt)
    )
    assert res.status_code == 200
    res = client.patch(
        f"/api/orders/{oid}/status", json={"status": "refused"}, headers=auth(mt)
    )
    assert res.status_code == 200
    res = client.patch(
        f"/api/orders/{oid}/quote",
        json={"discount_type": "", "discount_value": 0, "deposit_percent": 10},
        headers=auth(mt),
    )
    assert res.status_code == 400
    assert "clôturée" in res.json()["detail"]

    res = _create_order(client, product, None, quantity=1, email="guest2.phase2@test.fr")
    second = res.json()
    oid2 = second["id"]
    token2 = second["tracking_token"]
    assert (
        client.patch(
            f"/api/orders/{oid2}/quote",
            json={"discount_type": "amount", "discount_value": 10, "deposit_percent": 50},
            headers=auth(mt),
        ).status_code
        == 200
    )
    assert (
        client.patch(
            f"/api/orders/{oid2}/status", json={"status": "accepted"}, headers=auth(mt)
        ).status_code
        == 200
    )

    res = client.post(f"/api/orders/track/{token2}/pay", json={"kind": "deposit"})
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["payment_status"] == "deposit_paid"
    assert data["amount_paid"] == 63.25
    assert data["amount_due"] == 63.25
    assert data["payment"]["simulated"] is True
    assert data["payment"]["amount"] == 63.25
    assert "customer_email" not in data

    res = client.post(f"/api/orders/track/{token2}/pay", json={"kind": "balance"})
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["payment_status"] == "paid"
    assert data["amount_paid"] == 126.5
    assert data["amount_due"] == 0.0
    assert data["payment"]["reference"].startswith(f"SIM-{oid2}-")
    assert client.post("/api/orders/track/jeton-invalide/pay", json={"kind": "deposit"}).status_code == 404


def test_stock_lifecycle_and_refund_on_refusal(client, users, monkeypatch):
    mt = users["merchant"]
    ct = users["customer"]
    product = _create_product(
        client, mt, nom="Produit Stock", base_price=100, tva_rate=0, stock_quantity=3
    )
    pid = product["pid"]

    res = _create_order(client, product, ct, quantity=4, email="stock.refus@test.fr")
    assert res.status_code == 400
    assert "Stock insuffisant" in res.json()["detail"]

    first = _create_order(client, product, ct, quantity=2, email="stock.one@test.fr")
    assert first.status_code == 201, first.text
    first = first.json()
    second = _create_order(client, product, ct, quantity=2, email="stock.two@test.fr")
    assert second.status_code == 201, second.text
    second = second.json()

    db_product = client.get(f"/api/products/{pid}").json()
    assert db_product["stock_quantity"] == 3

    res = client.patch(
        f"/api/orders/{first['id']}/status", json={"status": "accepted"}, headers=auth(mt)
    )
    assert res.status_code == 200, res.text
    assert client.get(f"/api/products/{pid}").json()["stock_quantity"] == 1

    res = client.patch(
        f"/api/orders/{second['id']}/status", json={"status": "accepted"}, headers=auth(mt)
    )
    assert res.status_code == 400
    assert "Stock insuffisant" in res.json()["detail"]
    assert client.get(f"/api/products/{pid}").json()["stock_quantity"] == 1

    res = client.patch(
        f"/api/orders/{first['id']}/status", json={"status": "pending"}, headers=auth(mt)
    )
    assert res.status_code == 200
    assert client.get(f"/api/products/{pid}").json()["stock_quantity"] == 3

    assert (
        client.patch(
            f"/api/orders/{first['id']}/status", json={"status": "accepted"}, headers=auth(mt)
        ).status_code
        == 200
    )
    assert client.get(f"/api/products/{pid}").json()["stock_quantity"] == 1
    assert (
        client.patch(
            f"/api/orders/{first['id']}/status", json={"status": "completed"}, headers=auth(mt)
        ).status_code
        == 200
    )
    assert client.get(f"/api/products/{pid}").json()["stock_quantity"] == 1
    assert (
        client.patch(
            f"/api/orders/{first['id']}/status", json={"status": "pending"}, headers=auth(mt)
        ).status_code
        == 200
    )
    assert client.get(f"/api/products/{pid}").json()["stock_quantity"] == 3

    res = client.patch(f"/api/products/{pid}", json={"stock_quantity": 5}, headers=auth(mt))
    assert res.status_code == 200
    assert (
        client.patch(
            f"/api/orders/{second['id']}/status", json={"status": "accepted"}, headers=auth(mt)
        ).status_code
        == 200
    )
    assert client.get(f"/api/products/{pid}").json()["stock_quantity"] == 3

    res = client.patch(
        f"/api/orders/{second['id']}/quote",
        json={"discount_type": "", "discount_value": 0, "deposit_percent": 50},
        headers=auth(mt),
    )
    assert res.status_code == 200
    res = client.post(f"/api/orders/{second['id']}/pay", json={"kind": "deposit"}, headers=auth(ct))
    assert res.status_code == 200, res.text
    assert res.json()["payment_status"] == "deposit_paid"

    res = client.patch(
        f"/api/orders/{second['id']}/status", json={"status": "refused"}, headers=auth(mt)
    )
    assert res.status_code == 200, res.text
    refused = res.json()
    assert refused["payment_status"] == "refunded"
    assert refused["payment_status_label"] == "Remboursé"
    assert refused["amount_due"] == 0.0
    assert client.get(f"/api/products/{pid}").json()["stock_quantity"] == 5

    res = client.post(f"/api/orders/{second['id']}/pay", json={"kind": "balance"}, headers=auth(ct))
    assert res.status_code == 400
    assert "remboursée" in res.json()["detail"]

    notifs = client.get("/api/notifications", headers=auth(ct)).json()
    refund_notif = next(
        item for item in notifs["items"] if item["order_id"] == second["id"] and "remboursé" in item["body"]
    )
    assert refund_notif["type"] == "status_changed"
    assert "Refusée" in refund_notif["title"]

    res = client.patch(f"/api/products/{pid}", json={"stock_quantity": 1}, headers=auth(mt))
    assert res.status_code == 200
    res = client.patch(
        f"/api/orders/{second['id']}/status", json={"status": "accepted"}, headers=auth(mt)
    )
    assert res.status_code == 400
    assert "Stock insuffisant" in res.json()["detail"]
    tracked = client.get(f"/api/orders/track/{second['tracking_token']}").json()
    assert tracked["status"] == "refused"
    assert tracked["payment_status"] == "refunded"

    res = client.patch(f"/api/products/{pid}", json={"stock_quantity": 5}, headers=auth(mt))
    assert res.status_code == 200
    res = client.patch(
        f"/api/orders/{second['id']}/status", json={"status": "accepted"}, headers=auth(mt)
    )
    assert res.status_code == 200, res.text
    reactivated = res.json()
    assert reactivated["status"] == "accepted"
    assert reactivated["payment_status"] == "unpaid"
    assert reactivated["amount_paid"] == 0.0
    assert reactivated["amount_due"] == 125.0
    assert reactivated["payment_reference"] == ""
    assert reactivated["paid_at"] is None
    assert client.get(f"/api/products/{pid}").json()["stock_quantity"] == 3

    res = client.post(f"/api/orders/{second['id']}/pay", json={"kind": "deposit"}, headers=auth(ct))
    assert res.status_code == 200, res.text
    assert res.json()["payment_status"] == "deposit_paid"
    assert res.json()["amount_paid"] == 125.0
    res = client.post(f"/api/orders/{second['id']}/pay", json={"kind": "balance"}, headers=auth(ct))
    assert res.status_code == 200, res.text
    paid_again = res.json()
    assert paid_again["payment_status"] == "paid"
    assert paid_again["amount_paid"] == 250.0
    assert paid_again["amount_due"] == 0.0


def test_stock_decrement_guard_is_atomic(client, users):
    mt = users["merchant"]
    ct = users["customer"]
    product = _create_product(client, mt, nom="Produit Stock Atomique", stock_quantity=2)
    pid = product["pid"]
    with get_db() as db:
        assert orders_router._decrement_stock(db, pid, 3) is False
        row = db.execute(
            "SELECT stock_quantity FROM products WHERE id = ?", (pid,)
        ).fetchone()
        assert row["stock_quantity"] == 2
        assert orders_router._decrement_stock(db, pid, 2) is True
        assert orders_router._decrement_stock(db, pid, 1) is False
        row = db.execute(
            "SELECT stock_quantity FROM products WHERE id = ?", (pid,)
        ).fetchone()
        assert row["stock_quantity"] == 0

    contested = _create_product(
        client, mt, nom="Produit Stock Contesté", stock_quantity=2
    )
    first = _create_order(
        client, contested, ct, quantity=2, email="atomic.one@test.fr"
    ).json()
    second = _create_order(
        client, contested, ct, quantity=2, email="atomic.two@test.fr"
    ).json()
    res = client.patch(
        f"/api/orders/{first['id']}/status",
        json={"status": "accepted"},
        headers=auth(mt),
    )
    assert res.status_code == 200, res.text
    res = client.patch(
        f"/api/orders/{second['id']}/status",
        json={"status": "accepted"},
        headers=auth(mt),
    )
    assert res.status_code == 400
    assert "Stock insuffisant" in res.json()["detail"]
    assert client.get(f"/api/products/{contested['pid']}").json()["stock_quantity"] == 0


def test_configuration_rate_limit(client, users, monkeypatch):
    product = _create_product(
        client, users["merchant"], nom="Produit Rate Config", stock_quantity=None
    )
    monkeypatch.setattr(config, "CONFIG_RATE_LIMIT", 1)
    monkeypatch.setattr(config, "CONFIG_RATE_WINDOW_SECONDS", 60)
    rate_limit.reset_configuration_rate_limits()
    try:
        first = client.post(
            "/api/configurations",
            json={"product_id": product["pid"], "selections": {}},
        )
        assert first.status_code == 201, first.text
        second = client.post(
            "/api/configurations",
            json={"product_id": product["pid"], "selections": {}},
        )
        assert second.status_code == 429
        assert second.headers.get("Retry-After")
    finally:
        rate_limit.reset_configuration_rate_limits()


def test_purge_orphan_configurations(client, users):
    mt = users["merchant"]
    ct = users["customer"]
    product = _create_product(
        client, mt, nom="Produit Purge Configs", stock_quantity=None
    )
    pid = product["pid"]

    def new_config(headers=None):
        res = client.post(
            "/api/configurations",
            json={"product_id": pid, "selections": {}},
            headers=headers or {},
        )
        assert res.status_code == 201, res.text
        return res.json()

    old_orphan = new_config()
    recent_orphan = new_config()
    old_ordered = new_config()
    old_user = new_config(auth(ct))

    order_res = _create_order(
        client, {"share_code": old_ordered["share_code"]}, ct, email="purge.config@test.fr"
    )
    assert order_res.status_code == 201, order_res.text

    with get_db() as db:
        for share_code in (
            old_orphan["share_code"],
            old_ordered["share_code"],
            old_user["share_code"],
        ):
            db.execute(
                "UPDATE configurations SET created_at = datetime('now', '-40 days') "
                "WHERE share_code = ?",
                (share_code,),
            )

    assert maintenance.purge_orphan_configurations(retention_days=0) == 0
    assert client.get(f"/api/configurations/{old_orphan['share_code']}").status_code == 200

    removed = maintenance.purge_orphan_configurations(retention_days=30)
    assert removed == 1
    assert client.get(f"/api/configurations/{old_orphan['share_code']}").status_code == 404
    assert client.get(f"/api/configurations/{recent_orphan['share_code']}").status_code == 200
    assert client.get(f"/api/configurations/{old_ordered['share_code']}").status_code == 200
    assert client.get(f"/api/configurations/{old_user['share_code']}").status_code == 200


def test_money_totals_rounding_stability():
    totals = orders_router._compute_totals(199.99, 20, "percent", 15)
    assert totals["subtotal"] == 199.99
    assert totals["discount_amount"] == 30.0
    assert totals["tva_amount"] == 34.0
    assert totals["total_price"] == 203.99

    totals = orders_router._compute_totals(33.33, 20)
    assert totals["tva_amount"] == 6.67
    assert totals["total_price"] == 40.0

    totals = orders_router._compute_totals(100, 20, "amount", 500)
    assert totals["discount_amount"] == 100.0
    assert totals["tva_amount"] == 0.0
    assert totals["total_price"] == 0.0

    totals = orders_router._compute_totals(100, 0, "percent", -50)
    assert totals["discount_amount"] == 0.0
    assert totals["total_price"] == 100.0


def test_quote_update_email_contains_breakdown(client, users, monkeypatch):
    mt = users["merchant"]
    ct = users["customer"]
    product = _create_product(
        client, mt, nom="Produit Email Devis", base_price=100, tva_rate=5, stock_quantity=None
    )
    res = _create_order(client, product, ct, quantity=1, email="quote.email@test.fr")
    assert res.status_code == 201, res.text
    oid = res.json()["id"]

    sent = []
    monkeypatch.setattr(emailer, "_deliver", lambda message: sent.append(message) or True)
    monkeypatch.setattr(config, "SMTP_HOST", "smtp.test")
    monkeypatch.setattr(config, "SMTP_FROM", "devis@forma3d.test")

    res = client.patch(
        f"/api/orders/{oid}/quote",
        json={"discount_type": "percent", "discount_value": 20, "deposit_percent": 25},
        headers=auth(mt),
    )
    assert res.status_code == 200, res.text
    updated = res.json()
    assert updated["total_price"] == 105.0
    assert updated["deposit_amount"] == 26.25
    assert len(sent) == 1
    message = sent[0]
    assert message["To"] == "quote.email@test.fr"
    content = message.get_content()
    assert "Sous-total HT" in content
    assert "Remise" in content
    assert "TVA (5 %)" in content
    assert "Total TTC : 105.0 MGA" in content
    assert "Acompte demandé (25 %) : 26.25 MGA" in content
    assert "Statut du paiement : Non payé" in content

    res = client.patch(
        f"/api/orders/{oid}/quote",
        json={"discount_type": "percent", "discount_value": 20, "deposit_percent": 25},
        headers=auth(mt),
    )
    assert res.status_code == 200
    assert len(sent) == 1


def test_pdf_archive_versions_hash_and_purge(client, users, monkeypatch):
    mt = users["merchant"]
    ct = users["customer"]
    monkeypatch.setattr(config, "PDF_ARCHIVE_MAX_VERSIONS", 10)
    product = _create_product(
        client, mt, nom="Produit Archive PDF", base_price=80, tva_rate=20
    )
    res = _create_order(
        client, product, ct, quantity=1, email="archive.pdf@test.fr"
    )
    assert res.status_code == 201, res.text
    order = res.json()
    oid = order["id"]
    track_token = order["tracking_token"]
    track_url = f"/api/orders/track/{track_token}/pdf"
    v1_path = config.PDFS_DIR / f"order-{oid}-v1.pdf"
    v2_path = config.PDFS_DIR / f"order-{oid}-v2.pdf"
    v3_path = config.PDFS_DIR / f"order-{oid}-v3.pdf"

    res1 = client.get(track_url)
    assert res1.status_code == 200, res1.text
    assert res1.content.startswith(b"%PDF-")
    assert res1.headers["x-pdf-version"] == "1"
    assert res1.headers["x-pdf-archived"] == "new"
    sha1 = hashlib.sha256(res1.content).hexdigest()
    assert res1.headers["x-pdf-sha256"] == sha1
    assert v1_path.is_file() and v1_path.read_bytes() == res1.content

    res2 = client.get(track_url)
    assert res2.status_code == 200
    assert res2.headers["x-pdf-version"] == "1"
    assert res2.headers["x-pdf-archived"] == "reuse"
    assert res2.headers["x-pdf-sha256"] == sha1
    assert res2.content == res1.content

    res = client.patch(
        f"/api/orders/{oid}/status",
        json={"status": "accepted", "merchant_reply": "Offre valide jusqu'à vendredi."},
        headers=auth(mt),
    )
    assert res.status_code == 200, res.text

    res3 = client.get(track_url)
    assert res3.status_code == 200
    assert res3.headers["x-pdf-version"] == "2"
    assert res3.headers["x-pdf-archived"] == "new"
    sha2 = hashlib.sha256(res3.content).hexdigest()
    assert sha2 != sha1
    assert res3.headers["x-pdf-sha256"] == sha2
    assert v2_path.is_file() and v2_path.read_bytes() == res3.content
    assert v1_path.read_bytes() == res1.content

    merchant_res = client.get(f"/api/orders/{oid}/pdf", headers=auth(mt))
    assert merchant_res.status_code == 200
    assert merchant_res.headers["x-pdf-version"] == "2"
    assert merchant_res.headers["x-pdf-archived"] == "reuse"
    assert merchant_res.content == res3.content

    monkeypatch.setattr(config, "PDF_ARCHIVE_MAX_VERSIONS", 2)
    v2_path.write_bytes(b"archive corrompue")
    res4 = client.get(track_url)
    assert res4.status_code == 200
    assert res4.headers["x-pdf-version"] == "3"
    assert res4.headers["x-pdf-archived"] == "new"
    assert res4.content.startswith(b"%PDF-")
    assert v3_path.is_file() and v3_path.read_bytes() == res4.content
    assert not v1_path.exists()
    with get_db() as db:
        versions = [
            row["version"]
            for row in db.execute(
                "SELECT version FROM order_pdf_archives WHERE order_id = ? "
                "ORDER BY version",
                (oid,),
            ).fetchall()
        ]
    assert versions == [2, 3]

    removed = pdf_archive.prune_pdf_archives(max_versions=1)
    assert removed == 1
    assert not v2_path.exists()
    assert v3_path.is_file()

    now = time.time()
    old_time = now - 7200
    old_orphan = config.PDFS_DIR / "order-99999-v1.pdf"
    fresh_orphan = config.PDFS_DIR / "order-99998-v1.pdf"
    unrelated = config.PDFS_DIR / "notes.pdf"
    old_orphan.write_bytes(b"orphelin ancien")
    fresh_orphan.write_bytes(b"orphelin recent")
    unrelated.write_bytes(b"fichier non gere")
    os.utime(old_orphan, (old_time, old_time))
    try:
        removed = maintenance.purge_orphan_pdfs(grace_seconds=60, now=now)
        assert removed == 1
        assert v3_path.is_file()
        assert not old_orphan.exists()
        assert fresh_orphan.is_file()
        assert unrelated.is_file()
    finally:
        for path in (old_orphan, fresh_orphan, unrelated, v1_path, v2_path, v3_path):
            path.unlink(missing_ok=True)
