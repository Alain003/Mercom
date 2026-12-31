import io
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

SCRIPT_DIR = Path(__file__).resolve().parent.parent / "scripts"
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from sample_glb import build_sample_glb  # noqa: E402

from app import config, maintenance, rate_limit  # noqa: E402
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


def _webp_bytes(color=(255, 140, 79)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (32, 24), color).save(buf, format="WEBP")
    return buf.getvalue()


def _jpeg_bytes(color=(140, 255, 79)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (32, 24), color).save(buf, format="JPEG")
    return buf.getvalue()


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
        "merchant": register("thumb.merchant@test.fr", "merchant", "Commerçant Miniature"),
        "other": register("thumb.autre@test.fr", "merchant", "Autre Miniature"),
        "customer": register("thumb.client@test.fr", "customer", "Client Miniature"),
    }


def _create_product(client, token, *, product_type="customizable", nom="Produit Miniature"):
    res = client.post(
        "/api/products",
        json={
            "nom": nom,
            "description": "Description du produit miniature",
            "categorie": "Test",
            "base_price": 100,
            "product_type": product_type,
        },
        headers=auth(token),
    )
    assert res.status_code == 201, res.text
    return res.json()


def _upload_model(client, token, product_id):
    res = client.post(
        f"/api/products/{product_id}/model",
        files={"file": ("modele.glb", build_sample_glb(), "model/gltf-binary")},
        headers=auth(token),
    )
    assert res.status_code == 200, res.text
    return res.json()


def _upload_thumbnail(client, token, product_id, data=None, filename="miniature.png",
                      content_type="image/png"):
    return client.post(
        f"/api/products/{product_id}/thumbnail",
        files={"file": (filename, _png_bytes() if data is None else data, content_type)},
        headers=auth(token),
    )


def test_thumbnail_upload_guards_and_validation(client, users, monkeypatch):
    mt = users["merchant"]
    ot = users["other"]

    product = _create_product(client, mt, nom="Produit Gardes Miniature")
    pid = product["id"]
    simple = _create_product(client, mt, product_type="simple", nom="Produit Simple Miniature")

    assert client.get(f"/api/products/{pid}", headers=auth(mt)).json()["thumbnail_url"] is None

    # Auth, ownership and product type guards.
    assert _upload_thumbnail(client, None, pid).status_code == 401
    assert _upload_thumbnail(client, ot, pid).status_code == 403
    assert _upload_thumbnail(client, mt, 999999).status_code == 404
    res = _upload_thumbnail(client, mt, simple["id"])
    assert res.status_code == 400

    # Invalid payloads and unsupported formats.
    res = _upload_thumbnail(client, mt, pid, b"not an image", "bad.png")
    assert res.status_code == 415
    res = _upload_thumbnail(client, mt, pid, _jpeg_bytes(), "bad.jpg", "image/jpeg")
    assert res.status_code == 415
    res = _upload_thumbnail(client, mt, pid, b"", "empty.png")
    assert res.status_code == 400

    monkeypatch.setattr(config, "MAX_IMAGE_DIMENSION", 16)
    res = _upload_thumbnail(client, mt, pid)
    assert res.status_code == 400
    monkeypatch.undo()

    monkeypatch.setattr(config, "MAX_IMAGE_SIZE", 32)
    res = _upload_thumbnail(client, mt, pid)
    assert res.status_code == 413
    monkeypatch.undo()

    # Invalid or missing thumbnail names cannot be fetched publicly.
    assert client.get("/api/uploads/thumbnails/not-a-thumbnail.png").status_code == 404
    assert client.get("/api/uploads/thumbnails/" + "0" * 32 + ".jpg").status_code == 404
    assert client.get("/api/uploads/thumbnails/" + "a" * 32 + ".png").status_code == 404

    res = client.delete(f"/api/products/{simple['id']}", headers=auth(mt))
    assert res.status_code == 200
    res = client.delete(f"/api/products/{pid}", headers=auth(mt))
    assert res.status_code == 200


def test_thumbnail_upload_replacement_public_access_and_products(client, users):
    mt = users["merchant"]
    product = _create_product(client, mt, nom="Produit Miniature Stockée")
    pid = product["id"]
    _upload_model(client, mt, pid)

    png = _png_bytes()
    res = _upload_thumbnail(client, mt, pid, png, "miniature.png")
    assert res.status_code == 200, res.text
    first = res.json()
    assert first["thumbnail_kind"] == "image"
    assert first["thumbnail_url"].startswith("/api/uploads/thumbnails/")
    first_name = first["thumbnail_url"].rsplit("/", 1)[-1]
    first_path = config.THUMBNAILS_DIR / first_name
    assert first_path.is_file()

    # Public thumbnail endpoint serves the stored bytes with the right type.
    fetched = client.get(first["thumbnail_url"])
    assert fetched.status_code == 200
    assert fetched.headers["content-type"] == "image/png"
    assert fetched.content == png

    # Detail and list expose the same persisted thumbnail.
    res = client.get(f"/api/products/{pid}", headers=auth(mt))
    assert res.status_code == 200
    detail = res.json()
    assert detail["thumbnail_url"] == first["thumbnail_url"]
    assert detail["thumbnail_kind"] == "image"

    res = client.patch(f"/api/products/{pid}", json={"is_published": True}, headers=auth(mt))
    assert res.status_code == 200, res.text
    listed = next(p for p in client.get("/api/products").json() if p["id"] == pid)
    assert listed["thumbnail_url"] == first["thumbnail_url"]
    assert listed["thumbnail_kind"] == "image"
    mine = next(
        p for p in client.get("/api/products/mine", headers=auth(mt)).json() if p["id"] == pid
    )
    assert mine["thumbnail_url"] == first["thumbnail_url"]

    # A new upload replaces the file and removes the previous one.
    webp = _webp_bytes()
    res = _upload_thumbnail(client, mt, pid, webp, "miniature.webp", "image/webp")
    assert res.status_code == 200, res.text
    second = res.json()
    second_name = second["thumbnail_url"].rsplit("/", 1)[-1]
    assert second["thumbnail_url"] != first["thumbnail_url"]
    assert not first_path.exists()
    assert (config.THUMBNAILS_DIR / second_name).is_file()
    fetched = client.get(second["thumbnail_url"])
    assert fetched.status_code == 200
    assert fetched.headers["content-type"] == "image/webp"
    assert fetched.content == webp
    res = client.get(f"/api/products/{pid}", headers=auth(mt))
    assert res.json()["thumbnail_url"] == second["thumbnail_url"]

    res = client.delete(f"/api/products/{pid}", headers=auth(mt))
    assert res.status_code == 200
    assert not (config.THUMBNAILS_DIR / second_name).exists()


def test_model_replacement_and_product_deletion_clear_thumbnail(client, users):
    mt = users["merchant"]
    product = _create_product(client, mt, nom="Produit Miniature Modele")
    pid = product["id"]
    _upload_model(client, mt, pid)

    res = _upload_thumbnail(client, mt, pid)
    assert res.status_code == 200, res.text
    name = res.json()["thumbnail_url"].rsplit("/", 1)[-1]
    path = config.THUMBNAILS_DIR / name
    assert path.is_file()

    _upload_model(client, mt, pid)
    assert not path.exists()
    detail = client.get(f"/api/products/{pid}", headers=auth(mt)).json()
    assert detail["thumbnail_url"] is None
    assert detail["thumbnail_kind"] is None

    res = _upload_thumbnail(client, mt, pid)
    assert res.status_code == 200, res.text
    new_name = res.json()["thumbnail_url"].rsplit("/", 1)[-1]
    new_path = config.THUMBNAILS_DIR / new_name
    assert new_path.is_file()

    res = client.delete(f"/api/products/{pid}", headers=auth(mt))
    assert res.status_code == 200
    assert not new_path.exists()


def test_maintenance_purges_orphan_thumbnails_but_keeps_referenced(client, users):
    mt = users["merchant"]
    product = _create_product(client, mt, nom="Produit Miniature Purge")
    res = _upload_thumbnail(client, mt, product["id"])
    assert res.status_code == 200, res.text
    kept_name = res.json()["thumbnail_url"].rsplit("/", 1)[-1]
    kept_path = config.THUMBNAILS_DIR / kept_name
    assert kept_path.is_file()

    orphan_name = "0" * 32 + ".webp"
    orphan_path = config.THUMBNAILS_DIR / orphan_name
    orphan_path.write_bytes(_webp_bytes())

    removed = maintenance.purge_orphan_thumbnails(grace_seconds=0)
    assert removed >= 1
    assert not orphan_path.exists()
    assert kept_path.is_file()

    res = client.delete(f"/api/products/{product['id']}", headers=auth(mt))
    assert res.status_code == 200
    assert not kept_path.exists()
