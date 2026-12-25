import io
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from reportlab.platypus import Paragraph as ReportLabParagraph

SCRIPT_DIR = Path(__file__).resolve().parent.parent / "scripts"
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from sample_glb import build_sample_glb  # noqa: E402

from app import config, maintenance, order_pdf, rate_limit  # noqa: E402
from app.main import app  # noqa: E402


class BearerTestClient(TestClient):
    def request(self, method, url, *args, **kwargs):
        self.cookies.clear()
        return super().request(method, url, *args, **kwargs)


def auth(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def _png_bytes(color=(79, 140, 255)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (32, 24), color).save(buf, format="PNG")
    return buf.getvalue()


def _mp4_bytes() -> bytes:
    return b"\x00\x00\x00\x18ftypmp42" + b"\x00" * 32


def _webm_bytes() -> bytes:
    return b"\x1a\x45\xdf\xa3" + b"\x00" * 32


@pytest.fixture(scope="module")
def client():
    rate_limit.reset_auth_rate_limits()
    rate_limit.reset_order_rate_limits()
    rate_limit.reset_upload_rate_limits()
    rate_limit.reset_configuration_rate_limits()
    with BearerTestClient(app) as test_client:
        yield test_client
    rate_limit.reset_auth_rate_limits()
    rate_limit.reset_order_rate_limits()
    rate_limit.reset_upload_rate_limits()
    rate_limit.reset_configuration_rate_limits()


@pytest.fixture(scope="module")
def users(client):
    def register(email, role, nom):
        res = client.post(
            "/api/auth/register",
            json={"nom": nom, "email": email, "password": "motdepasse1", "role": role},
        )
        assert res.status_code == 201, res.text
        return res.json()["access_token"]

    return {
        "merchant": register("simple.merchant@test.fr", "merchant", "Commerçant Simple"),
        "other": register("simple.autre@test.fr", "merchant", "Autre Simple"),
        "customer": register("simple.client@test.fr", "customer", "Client Simple"),
    }


def _create_product(client, token, *, product_type="simple", **overrides):
    payload = {
        "nom": "Produit Simple Test",
        "description": "Description du produit simple",
        "categorie": "Test",
        "base_price": 100,
        "tva_rate": 20,
        "stock_quantity": None,
        "product_type": product_type,
    }
    payload.update(overrides)
    res = client.post("/api/products", json=payload, headers=auth(token))
    assert res.status_code == 201, res.text
    return res.json()


def _upload_media(client, token, product_id, data, filename="image.png", content_type="image/png"):
    return client.post(
        f"/api/products/{product_id}/media",
        files={"file": (filename, data, content_type)},
        headers=auth(token),
    )


def test_simple_product_creation_defaults_and_type_validation(client, users):
    mt = users["merchant"]

    simple = _create_product(client, mt)
    assert simple["product_type"] == "simple"
    assert simple["has_model"] is False
    assert simple["model_url"] is None
    assert simple["has_media"] is False
    assert simple["media_count"] == 0
    assert simple["thumbnail_url"] is None
    assert simple["thumbnail_kind"] is None
    assert simple["media"] == []
    assert simple["slots"] == []

    # Omitting product_type keeps the customizable default.
    res = client.post(
        "/api/products",
        json={"nom": "Produit Personnalisable", "base_price": 50},
        headers=auth(mt),
    )
    assert res.status_code == 201, res.text
    customizable = res.json()
    assert customizable["product_type"] == "customizable"
    assert customizable["has_model"] is False
    assert customizable["media"] == []

    res = client.post(
        "/api/products",
        json={"nom": "Type invalide", "base_price": 10, "product_type": "autre"},
        headers=auth(mt),
    )
    assert res.status_code == 422

    mine = client.get("/api/products/mine", headers=auth(mt))
    assert mine.status_code == 200
    simple_row = next(p for p in mine.json() if p["id"] == simple["id"])
    assert simple_row["product_type"] == "simple"
    assert simple_row["has_media"] is False
    assert simple_row["media_count"] == 0

    assert client.get(f"/api/products/{simple['id']}").status_code == 404
    owner = client.get(f"/api/products/{simple['id']}", headers=auth(mt))
    assert owner.status_code == 200
    assert owner.json()["media"] == []


def test_simple_product_media_upload_thumbnail_delete_and_guards(client, users, monkeypatch):
    mt = users["merchant"]
    ot = users["other"]
    monkeypatch.setattr(config, "MAX_PRODUCT_MEDIA", 12)

    product = _create_product(client, mt, nom="Produit Médias")
    pid = product["id"]

    # Unknown/invalid media cannot be fetched.
    assert client.get("/api/uploads/media/not-a-media.png").status_code == 404

    # Invalid files are rejected with explicit validation errors.
    res = _upload_media(client, mt, pid, b"not an image", "bad.png")
    assert res.status_code == 415
    res = _upload_media(client, mt, pid, b"\x00" * 64, "bad.mp4", "video/mp4")
    assert res.status_code == 415
    res = _upload_media(client, mt, pid, b"", "empty.png")
    assert res.status_code == 400

    # Ownership and product type guards.
    res = _upload_media(client, ot, pid, _png_bytes())
    assert res.status_code == 403

    # First media becomes the thumbnail, next ones do not.
    res = _upload_media(client, mt, pid, _mp4_bytes(), "clip.mp4", "video/mp4")
    assert res.status_code == 201, res.text
    video = res.json()
    assert video["kind"] == "video"
    assert video["content_type"] == "video/mp4"
    assert video["url"].endswith(".mp4")
    assert video["is_thumbnail"] is True

    res = _upload_media(client, mt, pid, _webm_bytes(), "clip.webm", "video/webm")
    assert res.status_code == 201, res.text
    webm = res.json()
    assert webm["kind"] == "video"
    assert webm["content_type"] == "video/webm"
    assert webm["url"].endswith(".webm")
    assert webm["is_thumbnail"] is False

    res = _upload_media(client, mt, pid, _png_bytes((255, 0, 0)), "photo.png")
    assert res.status_code == 201, res.text
    image = res.json()
    assert image["kind"] == "image"
    assert image["content_type"] == "image/png"
    assert image["is_thumbnail"] is False

    # Uploaded files are publicly served with their content type.
    served = client.get(video["url"])
    assert served.status_code == 200
    assert served.headers["content-type"] == "video/mp4"
    assert served.content == _mp4_bytes()
    served = client.get(image["url"])
    assert served.status_code == 200
    assert served.headers["content-type"] == "image/png"

    detail = client.get(f"/api/products/{pid}", headers=auth(mt))
    assert detail.status_code == 200
    data = detail.json()
    assert data["product_type"] == "simple"
    assert data["has_media"] is True
    assert data["media_count"] == 3
    assert data["thumbnail_url"] == video["url"]
    assert data["thumbnail_kind"] == "video"
    assert [m["id"] for m in data["media"]] == [video["id"], webm["id"], image["id"]]
    assert [m["is_thumbnail"] for m in data["media"]] == [True, False, False]

    # Merchant explicitly chooses the thumbnail.
    res = client.post(
        f"/api/products/{pid}/media/{image['id']}/thumbnail", headers=auth(mt)
    )
    assert res.status_code == 200, res.text
    assert res.json()["is_thumbnail"] is True
    detail = client.get(f"/api/products/{pid}", headers=auth(mt)).json()
    assert detail["thumbnail_url"] == image["url"]
    assert detail["thumbnail_kind"] == "image"
    assert [m["is_thumbnail"] for m in detail["media"]] == [False, False, True]

    res = client.post(f"/api/products/{pid}/media/999999/thumbnail", headers=auth(mt))
    assert res.status_code == 404

    # Deleting the thumbnail promotes the next media in order.
    res = client.delete(f"/api/products/{pid}/media/{image['id']}", headers=auth(mt))
    assert res.status_code == 200
    assert res.json() == {"ok": True, "unpublished": False}
    assert not (config.MEDIA_DIR / image["filename"]).exists()
    detail = client.get(f"/api/products/{pid}", headers=auth(mt)).json()
    assert detail["media_count"] == 2
    assert detail["thumbnail_url"] == video["url"]
    assert detail["thumbnail_kind"] == "video"

    # Publishing requires at least one media.
    res = client.post(
        f"/api/products/{pid}/model",
        files={"file": ("modele.glb", build_sample_glb(), "model/gltf-binary")},
        headers=auth(mt),
    )
    assert res.status_code == 400
    assert "produit simple" in res.json()["detail"]
    res = client.get(f"/api/products/{pid}/materials", headers=auth(mt))
    assert res.status_code == 400
    res = client.put(
        f"/api/products/{pid}/customization", json={"slots": []}, headers=auth(mt)
    )
    assert res.status_code == 400
    res = client.post(
        f"/api/products/{pid}/presets",
        data={"material_name": "Corps", "label": "Test"},
        files={"file": ("preset.png", _png_bytes(), "image/png")},
        headers=auth(mt),
    )
    assert res.status_code == 400

    # Publish while media remain, then delete all media: product is auto-unpublished.
    res = client.patch(f"/api/products/{pid}", json={"is_published": True}, headers=auth(mt))
    assert res.status_code == 200, res.text
    assert res.json()["is_published"] is True

    res = client.delete(f"/api/products/{pid}/media/{video['id']}", headers=auth(mt))
    assert res.status_code == 200
    assert res.json()["unpublished"] is False
    assert not (config.MEDIA_DIR / video["filename"]).exists()
    detail = client.get(f"/api/products/{pid}", headers=auth(mt)).json()
    assert detail["media_count"] == 1
    assert detail["thumbnail_url"] == webm["url"]

    res = client.delete(f"/api/products/{pid}/media/{webm['id']}", headers=auth(mt))
    assert res.status_code == 200
    assert res.json()["unpublished"] is True
    assert not (config.MEDIA_DIR / webm["filename"]).exists()
    detail = client.get(f"/api/products/{pid}", headers=auth(mt)).json()
    assert detail["is_published"] is False
    assert detail["media_count"] == 0
    assert detail["thumbnail_url"] is None
    assert detail["has_media"] is False

    res = client.patch(f"/api/products/{pid}", json={"is_published": True}, headers=auth(mt))
    assert res.status_code == 400
    assert "au moins une image ou une vidéo" in res.json()["detail"]

    # Media endpoints are reserved for simple products.
    customizable = _create_product(client, mt, product_type="customizable", nom="3D Classique")
    res = _upload_media(client, mt, customizable["id"], _png_bytes())
    assert res.status_code == 400
    assert "réservés aux produits simples" in res.json()["detail"]


def test_simple_order_totals_stock_guards_tracking_configuration_and_pdf(
    client, users, monkeypatch
):
    mt = users["merchant"]
    ct = users["customer"]
    emails = []
    monkeypatch.setattr(
        "app.emailer.send_order_created",
        lambda *args, **kwargs: emails.append((args, kwargs)),
    )

    product = _create_product(
        client,
        mt,
        nom="Affiche Simple",
        base_price=100,
        tva_rate=20,
        stock_quantity=3,
    )
    pid = product["id"]
    res = _upload_media(client, mt, pid, _png_bytes(), "affiche.png")
    assert res.status_code == 201, res.text
    res = client.patch(f"/api/products/{pid}", json={"is_published": True}, headers=auth(mt))
    assert res.status_code == 200, res.text

    # The configurator creation endpoint refuses simple products.
    res = client.post("/api/configurations", json={"product_id": pid, "selections": {}})
    assert res.status_code == 400
    assert "se commande directement" in res.json()["detail"]

    # Input validation and honeypot.
    base_payload = {
        "product_id": pid,
        "customer_name": "Client Simple",
        "customer_email": "simple.order@test.fr",
        "quantity": 2,
        "message": "Merci de préparer la commande.",
        "website": "",
    }
    res = client.post(
        "/api/orders/simple",
        json={**base_payload, "customer_name": "   "},
        headers=auth(ct),
    )
    assert res.status_code == 400
    res = client.post(
        "/api/orders/simple",
        json={**base_payload, "customer_email": "pas-un-email"},
        headers=auth(ct),
    )
    assert res.status_code == 400
    res = client.post(
        "/api/orders/simple", json={**base_payload, "website": "http://spam.test"}
    )
    assert res.status_code == 400
    res = client.post("/api/orders/simple", json={**base_payload, "quantity": 0})
    assert res.status_code == 422
    res = client.post("/api/orders/simple", json={**base_payload, "quantity": 4})
    assert res.status_code == 400
    assert "Stock insuffisant" in res.json()["detail"]

    # Order as a logged-in customer: empty configuration line, computed totals, tracking token.
    res = client.post("/api/orders/simple", json=base_payload, headers=auth(ct))
    assert res.status_code == 201, res.text
    order = res.json()
    oid = order["id"]
    assert order["product_id"] == pid
    assert order["product_type"] == "simple"
    assert order["quantity"] == 2
    assert order["unit_price"] == 100.0
    assert order["subtotal"] == 200.0
    assert order["tva_rate"] == 20.0
    assert order["tva_amount"] == 40.0
    assert order["total_price"] == 240.0
    assert order["status"] == "pending"
    assert order["payment_status"] == "unpaid"
    assert order["selections"] == []
    assert order["preview_url"] is None
    assert order["config_nom"] == ""
    assert order["share_code"]
    assert order["tracking_token"]
    assert len(emails) == 1

    # Public configuration fetch exposes the simple product type.
    res = client.get(f"/api/configurations/{order['share_code']}")
    assert res.status_code == 200, res.text
    cfg = res.json()
    assert cfg["product"]["product_type"] == "simple"

    # Merchant sees the order and its product type; customer sees it in "mine".
    res = client.get("/api/orders", headers=auth(mt))
    assert res.status_code == 200
    merchant_order = next(o for o in res.json() if o["id"] == oid)
    assert merchant_order["product_type"] == "simple"
    assert merchant_order["total_price"] == 240.0
    res = client.get("/api/orders/mine", headers=auth(ct))
    assert res.status_code == 200
    customer_order = next(o for o in res.json() if o["id"] == oid)
    assert customer_order["product_type"] == "simple"
    assert customer_order["product_id"] == pid
    assert customer_order["share_code"] == order["share_code"]

    # Tracking and PDF are available without authentication.
    res = client.get(f"/api/orders/track/{order['tracking_token']}")
    assert res.status_code == 200, res.text
    tracked = res.json()
    assert tracked["product_type"] == "simple"
    assert tracked["total_price"] == 240.0
    res = client.get(f"/api/orders/track/{order['tracking_token']}/pdf")
    assert res.status_code == 200
    assert res.headers["content-type"] == "application/pdf"
    assert res.content.startswith(b"%PDF-")
    assert len(res.content) > 2000

    # Another product type is refused.
    customizable = _create_product(client, mt, product_type="customizable", nom="Autre Produit")
    res = client.post(
        "/api/orders/simple",
        json={**base_payload, "product_id": customizable["id"]},
    )
    assert res.status_code == 400
    assert "pas un produit simple" in res.json()["detail"]

    # Unknown and unpublished simple products are refused.
    res = client.post(
        "/api/orders/simple", json={**base_payload, "product_id": 999999}
    )
    assert res.status_code == 404
    res = client.patch(f"/api/products/{pid}", json={"is_published": False}, headers=auth(mt))
    assert res.status_code == 200
    res = client.post("/api/orders/simple", json=base_payload)
    assert res.status_code == 400
    assert "plus disponible" in res.json()["detail"]


def test_pdf_omits_configuration_line_for_simple_products(monkeypatch):
    seen = []

    def recording_paragraph(text, style, *args, **kwargs):
        seen.append(str(text))
        return ReportLabParagraph(text, style, *args, **kwargs)

    monkeypatch.setattr(order_pdf, "Paragraph", recording_paragraph)
    row = {
        "id": 777,
        "created_at": "2026-01-15 10:00:00",
        "status": "pending",
        "merchant_nom": "Commerçant",
        "merchant_email": "merchant@test.fr",
        "customer_name": "Client",
        "customer_email": "client@test.fr",
        "product_nom": "Produit Test",
        "share_code": "PARTAGE123",
        "selections_json": "[]",
        "quantity": 1,
        "unit_price": 100,
        "subtotal": 100,
        "tva_rate": 20,
        "tva_amount": 20,
        "total_price": 120,
        "payment_status": "unpaid",
        "message": "",
        "merchant_reply": "",
    }

    pdf_simple = order_pdf.build_order_pdf({**row, "product_type": "simple"}, None)
    assert pdf_simple.startswith(b"%PDF-")
    assert any("Produit Test" in text for text in seen)
    assert not any("Configuration : PARTAGE123" in text for text in seen)

    seen.clear()
    pdf_custom = order_pdf.build_order_pdf({**row, "product_type": "customizable"}, None)
    assert pdf_custom.startswith(b"%PDF-")
    assert any("Configuration : PARTAGE123" in text for text in seen)


def test_maintenance_purges_orphan_media_but_keeps_referenced(client, users):
    mt = users["merchant"]
    product = _create_product(client, mt, nom="Produit Purge Média")
    res = _upload_media(client, mt, product["id"], _png_bytes(), "keep.png")
    assert res.status_code == 201, res.text
    kept = res.json()
    kept_path = config.MEDIA_DIR / kept["filename"]
    assert kept_path.is_file()

    orphan_name = "0" * 32 + ".png"
    orphan_path = config.MEDIA_DIR / orphan_name
    orphan_path.write_bytes(_png_bytes())

    removed = maintenance.purge_orphan_uploads(grace_seconds=0)
    assert removed >= 1
    assert not orphan_path.exists()
    assert kept_path.is_file()

    # Remove the test media so later tests don't see it as an orphan.
    res = client.delete(f"/api/products/{product['id']}/media/{kept['id']}", headers=auth(mt))
    assert res.status_code == 200
    assert not kept_path.exists()
