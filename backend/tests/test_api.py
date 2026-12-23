import base64
import csv
import io
import os
import re
import sys
import time
from email.message import EmailMessage
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from PIL import Image

SCRIPT_DIR = Path(__file__).resolve().parent.parent / "scripts"
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from sample_glb import build_sample_glb  # noqa: E402

from app import config, emailer, google_oauth, maintenance, rate_limit, security  # noqa: E402
from app.main import app  # noqa: E402


def auth(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


class BearerTestClient(TestClient):
    def request(self, method, url, *args, **kwargs):
        self.cookies.clear()
        return super().request(method, url, *args, **kwargs)


@pytest.fixture(scope="module")
def client():
    with BearerTestClient(app) as test_client:
        yield test_client


@pytest.fixture(scope="module")
def cookie_client():
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture(scope="module")
def ctx(client):
    res = client.post(
        "/api/auth/register",
        json={
            "nom": "Commerçant Test",
            "email": "merchant@test.fr",
            "password": "secret123",
            "role": "merchant",
        },
    )
    assert res.status_code == 201, res.text
    merchant = res.json()

    res = client.post(
        "/api/auth/register",
        json={
            "nom": "Client Test",
            "email": "client@test.fr",
            "password": "secret123",
            "role": "customer",
        },
    )
    assert res.status_code == 201, res.text
    customer = res.json()

    res = client.post(
        "/api/auth/register",
        json={
            "nom": "Autre Commerçant",
            "email": "other@test.fr",
            "password": "secret123",
            "role": "merchant",
        },
    )
    assert res.status_code == 201, res.text
    return {
        "merchant_token": merchant["access_token"],
        "customer_token": customer["access_token"],
        "other_token": res.json()["access_token"],
    }


def test_auth(client, ctx):
    res = client.post(
        "/api/auth/register",
        json={"nom": "Doublon", "email": "merchant@test.fr", "password": "secret123", "role": "merchant"},
    )
    assert res.status_code == 409

    res = client.post(
        "/api/auth/register",
        json={"nom": "Bad", "email": "pas-un-email", "password": "secret123", "role": "customer"},
    )
    assert res.status_code == 400

    res = client.post(
        "/api/auth/login", json={"email": "merchant@test.fr", "password": "mauvais"}
    )
    assert res.status_code == 401

    res = client.post(
        "/api/auth/login", json={"email": "MERCHANT@test.fr", "password": "secret123"}
    )
    assert res.status_code == 200
    data = res.json()
    assert data["user"]["role"] == "merchant"
    assert "password_hash" not in data["user"]

    res = client.get("/api/auth/me", headers=auth(ctx["merchant_token"]))
    assert res.status_code == 200
    assert res.json()["email"] == "merchant@test.fr"

    res = client.get("/api/auth/me")
    assert res.status_code == 401

    res = client.post(
        "/api/products",
        json={"nom": "Interdit", "base_price": 10},
        headers=auth(ctx["customer_token"]),
    )
    assert res.status_code == 403


def test_static_frontend_and_health(client):
    res = client.get("/api/health")
    assert res.status_code == 200 and res.json()["status"] == "ok"

    res = client.get("/")
    assert res.status_code == 200
    assert "Forma3D" in res.text

    res = client.get("/configurator.html")
    assert res.status_code == 200
    assert "three.module.js" in res.text
    assert "js/notifications.js" in res.text

    res = client.get("/mes-demandes.html")
    assert res.status_code == 200
    assert 'name="referrer" content="no-referrer"' in res.text
    assert "js/notifications.js" in res.text and "js/my-orders.js" in res.text

    res = client.get("/dashboard.html")
    assert res.status_code == 200
    assert "orders-search" in res.text and "export-orders-btn" in res.text
    assert 'id="tab-products"' in res.text and 'id="tab-orders"' in res.text
    assert 'id="products-view"' in res.text and 'id="orders-view"' in res.text
    assert "js/notifications.js" in res.text
    assert client.get("/js/notifications.js").status_code == 200
    assert client.get("/js/my-orders.js").status_code == 200


def test_product_onboarding_and_customization(client, ctx):
    mt = ctx["merchant_token"]
    ot = ctx["other_token"]

    res = client.post(
        "/api/products",
        json={
            "nom": "Produit Test",
            "description": "Produit de test",
            "categorie": "Test",
            "base_price": 100,
        },
        headers=auth(mt),
    )
    assert res.status_code == 201, res.text
    product = res.json()
    pid = product["id"]
    assert product["has_model"] is False and product["is_published"] is False

    res = client.patch(f"/api/products/{pid}", json={"is_published": True}, headers=auth(mt))
    assert res.status_code == 400

    glb = build_sample_glb()
    res = client.post(
        f"/api/products/{pid}/model",
        files={"file": ("bad.glb", b"ceci n'est pas un glb", "model/gltf-binary")},
        headers=auth(mt),
    )
    assert res.status_code == 400

    res = client.post(
        f"/api/products/{pid}/model",
        files={"file": ("modele.glb", glb, "model/gltf-binary")},
        headers=auth(ot),
    )
    assert res.status_code == 403

    res = client.post(
        f"/api/products/{pid}/model",
        files={"file": ("modele.glb", glb, "model/gltf-binary")},
        headers=auth(mt),
    )
    assert res.status_code == 200, res.text
    materials = [m["name"] for m in res.json()["materials"]]
    assert set(materials) == {"Corps", "Plaque", "Bouton"}

    res = client.patch(f"/api/products/{pid}", json={"nom": "Piratage"}, headers=auth(ot))
    assert res.status_code == 403

    res = client.get(f"/api/products/{pid}/materials", headers=auth(mt))
    assert res.status_code == 200
    assert len(res.json()["materials"]) == 3

    bad_color = {
        "slots": [
            {
                "material_name": "Corps",
                "label": "Boîtier",
                "slot_type": "color",
                "options": [
                    {"label": "Invalide", "value": "rouge", "price_delta": 0, "is_default": True}
                ],
            }
        ]
    }
    res = client.put(f"/api/products/{pid}/customization", json=bad_color, headers=auth(mt))
    assert res.status_code == 400

    bad_material = {
        "slots": [{"material_name": "Inexistant", "label": "X", "slot_type": "image"}]
    }
    res = client.put(f"/api/products/{pid}/customization", json=bad_material, headers=auth(mt))
    assert res.status_code == 400

    bad_finish = {
        "slots": [
            {
                "material_name": "Bouton",
                "label": "Bouton",
                "slot_type": "finish",
                "options": [
                    {"label": "Bizarre", "value": "liquide", "price_delta": 0, "is_default": True}
                ],
            }
        ]
    }
    res = client.put(f"/api/products/{pid}/customization", json=bad_finish, headers=auth(mt))
    assert res.status_code == 400

    payload = {
        "slots": [
            {
                "material_name": "Corps",
                "label": "Boîtier",
                "slot_type": "color",
                "options": [
                    {"label": "Gris", "value": "#5a6672", "price_delta": 0, "is_default": True},
                    {"label": "Rouge", "value": "#b23a2f", "price_delta": 10},
                ],
            },
            {
                "material_name": "Plaque",
                "label": "Plaque",
                "slot_type": "image",
                "image_price_delta": 15,
            },
            {
                "material_name": "Bouton",
                "label": "Bouton",
                "slot_type": "finish",
                "options": [
                    {"label": "Mat", "value": "mat", "price_delta": 0, "is_default": True},
                    {"label": "Métal", "value": "metallique", "price_delta": 12},
                ],
            },
        ]
    }
    res = client.put(f"/api/products/{pid}/customization", json=payload, headers=auth(mt))
    assert res.status_code == 200, res.text
    slots = res.json()["slots"]
    assert len(slots) == 3
    by_name = {s["material_name"]: s for s in slots}
    assert by_name["Corps"]["default_value"] == "#5a6672"
    assert by_name["Plaque"]["allow_image"] is True
    assert by_name["Bouton"]["slot_type"] == "finish"

    res = client.get(f"/api/products/{pid}")
    assert res.status_code == 404

    res = client.patch(f"/api/products/{pid}", json={"is_published": True}, headers=auth(mt))
    assert res.status_code == 200
    assert res.json()["is_published"] is True

    res = client.get("/api/products")
    assert any(p["id"] == pid for p in res.json())

    res = client.get(f"/api/products/{pid}")
    assert res.status_code == 200
    data = res.json()
    assert len(data["slots"]) == 3
    assert data["model_url"].startswith("/api/models/")

    res = client.get(data["model_url"])
    assert res.status_code == 200
    assert res.headers["content-type"].startswith("model/gltf-binary")


def test_configurations_uploads_and_orders(client, ctx):
    mt = ctx["merchant_token"]
    ct = ctx["customer_token"]
    ot = ctx["other_token"]

    product = client.post(
        "/api/products",
        json={"nom": "Config Test", "description": "", "categorie": "Test", "base_price": 100},
        headers=auth(mt),
    ).json()
    pid = product["id"]
    glb = build_sample_glb()
    assert client.post(
        f"/api/products/{pid}/model",
        files={"file": ("m.glb", glb, "model/gltf-binary")},
        headers=auth(mt),
    ).status_code == 200
    payload = {
        "slots": [
            {
                "material_name": "Corps",
                "label": "Boîtier",
                "slot_type": "color",
                "options": [
                    {"label": "Gris", "value": "#5a6672", "price_delta": 0, "is_default": True},
                    {"label": "Rouge", "value": "#b23a2f", "price_delta": 10},
                ],
            },
            {
                "material_name": "Plaque",
                "label": "Plaque",
                "slot_type": "image",
                "image_price_delta": 15,
            },
            {
                "material_name": "Bouton",
                "label": "Bouton",
                "slot_type": "finish",
                "options": [
                    {"label": "Mat", "value": "mat", "price_delta": 0, "is_default": True},
                    {"label": "Métal", "value": "metallique", "price_delta": 12},
                ],
            },
        ]
    }
    slots = client.put(f"/api/products/{pid}/customization", json=payload, headers=auth(mt)).json()["slots"]
    by_name = {s["material_name"]: s for s in slots}
    color_slot = by_name["Corps"]
    image_slot = by_name["Plaque"]
    finish_slot = by_name["Bouton"]
    red_opt = next(o for o in color_slot["options"] if o["label"] == "Rouge")
    metal_opt = next(o for o in finish_slot["options"] if o["label"] == "Métal")
    assert client.patch(
        f"/api/products/{pid}", json={"is_published": True}, headers=auth(mt)
    ).status_code == 200

    img = Image.new("RGB", (64, 64), (200, 30, 30))
    buffer = io.BytesIO()
    img.save(buffer, format="PNG")
    png = buffer.getvalue()

    res = client.post(
        "/api/uploads/texture",
        data={"product_id": str(pid), "slot_id": str(color_slot["id"])},
        files={"file": ("logo.png", png, "image/png")},
    )
    assert res.status_code == 400

    res = client.post(
        "/api/uploads/texture",
        data={"product_id": str(pid), "slot_id": str(image_slot["id"])},
        files={"file": ("faux.png", b"pas une image", "image/png")},
    )
    assert res.status_code == 415

    res = client.post(
        "/api/uploads/texture",
        data={"product_id": str(pid), "slot_id": str(image_slot["id"])},
        files={"file": ("logo.png", png, "image/png")},
    )
    assert res.status_code == 201, res.text
    upload = res.json()
    assert upload["url"].startswith("/api/uploads/textures/")
    res = client.get(upload["url"])
    assert res.status_code == 200
    assert res.headers["content-type"].startswith("image/png")

    rgba = Image.new("RGBA", (16, 16), (0, 0, 0, 0))
    rgba_buffer = io.BytesIO()
    rgba.save(rgba_buffer, format="PNG")
    res = client.post(
        "/api/uploads/texture",
        data={"product_id": str(pid), "slot_id": str(image_slot["id"])},
        files={"file": ("logo-transparent.png", rgba_buffer.getvalue(), "image/png")},
    )
    assert res.status_code == 201, res.text
    res = client.get(res.json()["url"])
    with Image.open(io.BytesIO(res.content)) as fetched:
        assert fetched.mode == "RGBA"
        assert fetched.getpixel((0, 0))[3] == 0

    res = client.post(
        "/api/configurations",
        json={"product_id": pid, "selections": {str(color_slot["id"]): {"option_id": 999999}}},
    )
    assert res.status_code == 400

    res = client.post(
        "/api/configurations",
        json={"product_id": pid, "selections": {str(finish_slot["id"]): {"option_id": 999999}}},
    )
    assert res.status_code == 400

    res = client.post(
        "/api/configurations",
        json={
            "product_id": pid,
            "selections": {str(image_slot["id"]): {"texture_upload_id": 999999}},
        },
    )
    assert res.status_code == 400

    image_transform = {
        "zoom": 2.5,
        "offset_x": 0.25,
        "offset_y": -0.2,
        "rotation": 90,
        "flip_x": True,
        "flip_y": False,
    }
    res = client.post(
        "/api/configurations",
        json={
            "product_id": pid,
            "selections": {
                str(color_slot["id"]): {"option_id": red_opt["id"]},
                str(image_slot["id"]): {
                    "texture_upload_id": upload["id"],
                    "transform": image_transform,
                },
                str(finish_slot["id"]): {"option_id": metal_opt["id"]},
            },
        },
        headers=auth(ct),
    )
    assert res.status_code == 201, res.text
    cfg = res.json()
    assert cfg["total_price"] == 137.0
    share_code = cfg["share_code"]
    cfg_image = next(s for s in cfg["selections"] if s["slot_type"] == "image")
    assert cfg_image["transform"] == image_transform

    res = client.post("/api/configurations", json={"product_id": pid, "selections": {}})
    assert res.status_code == 201
    assert res.json()["total_price"] == 100.0

    res = client.get(f"/api/configurations/{share_code}")
    assert res.status_code == 200
    shared = res.json()
    assert shared["total_price"] == 137.0
    assert shared["product_id"] == pid
    assert len(shared["selections"]) == 3
    image_entry = next(s for s in shared["selections"] if s["slot_type"] == "image")
    assert image_entry["url"] == upload["url"]
    assert image_entry["price_delta"] == 15.0
    assert image_entry["transform"] == image_transform

    res = client.post(
        "/api/orders",
        json={
            "share_code": share_code,
            "customer_name": "Aperçu Invalide",
            "customer_email": "apercu@test.fr",
            "quantity": 1,
            "preview_image": "%%%",
        },
        headers=auth(ct),
    )
    assert res.status_code == 400

    preview_b64 = base64.b64encode(png).decode("ascii")
    res = client.post(
        "/api/orders",
        json={
            "share_code": share_code,
            "customer_name": "Jean Test",
            "customer_email": "jean@test.fr",
            "quantity": 3,
            "message": "Merci",
            "preview_image": preview_b64,
        },
        headers=auth(ct),
    )
    assert res.status_code == 201, res.text
    order = res.json()
    assert order["unit_price"] == 137.0
    assert order["total_price"] == 411.0
    assert order["status"] == "pending"
    assert order["preview_url"].startswith("/api/uploads/previews/")
    preview_path = config.PREVIEWS_DIR / order["preview_url"].rsplit("/", 1)[-1]
    assert preview_path.is_file()
    res = client.get(order["preview_url"])
    assert res.status_code == 200
    assert res.headers["content-type"].startswith("image/webp")
    assert res.content[:4] == b"RIFF" and res.content[8:12] == b"WEBP"
    order_id = order["id"]

    res = client.post(
        "/api/orders",
        json={
            "share_code": share_code,
            "customer_name": "Sans Email",
            "customer_email": "pas-un-email",
            "quantity": 1,
        },
    )
    assert res.status_code == 400

    res = client.post(
        "/api/orders",
        json={
            "share_code": share_code,
            "customer_name": "Sans Aperçu",
            "customer_email": "sans-apercu@test.fr",
            "quantity": 1,
        },
    )
    assert res.status_code == 201
    assert res.json()["preview_url"] is None

    res = client.get("/api/orders", headers=auth(mt))
    assert res.status_code == 200
    merchant_orders = res.json()
    assert any(o["id"] == order_id for o in merchant_orders)
    mine = next(o for o in merchant_orders if o["id"] == order_id)
    assert mine["share_code"] == share_code
    assert mine["preview_url"] == order["preview_url"]
    assert any(s["slot_type"] == "image" and s["url"] == upload["url"] for s in mine["selections"])

    res = client.get("/api/orders", headers=auth(ot))
    assert res.status_code == 200
    assert all(o["id"] != order_id for o in res.json())

    res = client.patch(
        f"/api/orders/{order_id}/status", json={"status": "accepted"}, headers=auth(ot)
    )
    assert res.status_code == 404

    res = client.patch(
        f"/api/orders/{order_id}/status", json={"status": "accepted"}, headers=auth(mt)
    )
    assert res.status_code == 200
    assert res.json()["status"] == "accepted"

    res = client.patch(
        f"/api/orders/{order_id}/status", json={"status": "invalide"}, headers=auth(mt)
    )
    assert res.status_code == 422

    res = client.get("/api/orders/mine", headers=auth(ct))
    assert res.status_code == 200
    assert any(o["id"] == order_id for o in res.json())

    res = client.get("/api/orders", headers=auth(ct))
    assert res.status_code == 403

    res = client.delete(f"/api/products/{pid}", headers=auth(mt))
    assert res.status_code == 200
    assert not preview_path.exists()
    assert client.get(order["preview_url"]).status_code == 404

    res = client.get("/api/orders", headers=auth(mt))
    assert all(o["id"] != order_id for o in res.json())
    res = client.get(f"/api/configurations/{share_code}")
    assert res.status_code == 404


def test_image_surface_with_colors(client, ctx):
    mt = ctx["merchant_token"]
    product = client.post(
        "/api/products",
        json={"nom": "Image Couleur", "description": "", "categorie": "Test", "base_price": 100},
        headers=auth(mt),
    ).json()
    pid = product["id"]
    glb = build_sample_glb()
    assert client.post(
        f"/api/products/{pid}/model",
        files={"file": ("m.glb", glb, "model/gltf-binary")},
        headers=auth(mt),
    ).status_code == 200

    bad = {
        "slots": [
            {
                "material_name": "Plaque",
                "label": "Plaque",
                "slot_type": "image",
                "options": [
                    {"label": "Invalide", "value": "bleu", "price_delta": 0, "is_default": True}
                ],
            }
        ]
    }
    res = client.put(f"/api/products/{pid}/customization", json=bad, headers=auth(mt))
    assert res.status_code == 400

    payload = {
        "slots": [
            {
                "material_name": "Plaque",
                "label": "Plaque",
                "slot_type": "image",
                "image_price_delta": 15,
                "image_projection": "top",
                "options": [
                    {"label": "Blanc", "value": "#ffffff", "price_delta": 0, "is_default": True},
                    {"label": "Noir", "value": "#111111", "price_delta": 20},
                ],
            }
        ]
    }
    res = client.put(f"/api/products/{pid}/customization", json=payload, headers=auth(mt))
    assert res.status_code == 200, res.text
    slot = res.json()["slots"][0]
    assert slot["slot_type"] == "image" and slot["allow_image"] is True
    assert slot["image_projection"] == "top"
    assert len(slot["options"]) == 2

    bad_projection = {
        "slots": [
            {
                "material_name": "Plaque",
                "label": "Plaque",
                "slot_type": "image",
                "image_projection": "diagonale",
            }
        ]
    }
    res = client.put(
        f"/api/products/{pid}/customization", json=bad_projection, headers=auth(mt)
    )
    assert res.status_code == 422
    noir = next(o for o in slot["options"] if o["label"] == "Noir")
    assert client.patch(
        f"/api/products/{pid}", json={"is_published": True}, headers=auth(mt)
    ).status_code == 200

    img = Image.new("RGB", (32, 32), (10, 20, 30))
    buffer = io.BytesIO()
    img.save(buffer, format="PNG")
    res = client.post(
        "/api/uploads/texture",
        data={"product_id": str(pid), "slot_id": str(slot["id"])},
        files={"file": ("logo.png", buffer.getvalue(), "image/png")},
    )
    assert res.status_code == 201, res.text
    upload = res.json()

    res = client.post(
        "/api/configurations",
        json={
            "product_id": pid,
            "selections": {
                str(slot["id"]): {"option_id": noir["id"], "texture_upload_id": upload["id"]}
            },
        },
    )
    assert res.status_code == 201, res.text
    cfg = res.json()
    assert cfg["total_price"] == 115.0
    assert len(cfg["selections"]) == 1
    image_entry = cfg["selections"][0]
    assert image_entry["slot_type"] == "image"
    assert image_entry["url"] == upload["url"] and image_entry["price_delta"] == 15.0
    assert image_entry["image_projection"] == "top"
    assert image_entry["transform"] == {
        "zoom": 1.0,
        "offset_x": 0.0,
        "offset_y": 0.0,
        "rotation": -90.0,
        "flip_x": False,
        "flip_y": False,
    }

    res = client.post(
        "/api/configurations",
        json={
            "product_id": pid,
            "selections": {
                str(slot["id"]): {
                    "texture_upload_id": upload["id"],
                    "transform": {
                        "zoom": 99,
                        "offset_x": -9,
                        "offset_y": "abc",
                        "rotation": 720,
                        "flip_x": "true",
                        "flip_y": 1,
                    },
                }
            },
        },
    )
    assert res.status_code == 201, res.text
    clamped = res.json()["selections"][0]["transform"]
    assert clamped == {
        "zoom": 6.0,
        "offset_x": -0.5,
        "offset_y": 0.0,
        "rotation": 180.0,
        "flip_x": True,
        "flip_y": True,
    }

    res = client.post(
        "/api/configurations",
        json={
            "product_id": pid,
            "selections": {
                str(slot["id"]): {
                    "texture_upload_id": upload["id"],
                    "transform": "invalide",
                }
            },
        },
    )
    assert res.status_code == 201, res.text
    assert res.json()["selections"][0]["transform"]["zoom"] == 1.0
    assert res.json()["selections"][0]["transform"]["rotation"] == -90.0
    assert res.json()["selections"][0]["transform"]["flip_x"] is False

    res = client.post(
        "/api/configurations",
        json={
            "product_id": pid,
            "selections": {str(slot["id"]): {"option_id": noir["id"]}},
        },
    )
    assert res.status_code == 201, res.text
    cfg = res.json()
    assert cfg["total_price"] == 120.0
    assert len(cfg["selections"]) == 1
    color_entry = cfg["selections"][0]
    assert color_entry["slot_type"] == "color"
    assert color_entry["value"] == "#111111" and color_entry["price_delta"] == 20.0

    res = client.post(
        "/api/configurations",
        json={"product_id": pid, "selections": {}},
    )
    assert res.status_code == 201, res.text
    cfg = res.json()
    assert cfg["total_price"] == 100.0
    assert len(cfg["selections"]) == 1
    assert cfg["selections"][0]["slot_type"] == "color"
    assert cfg["selections"][0]["value"] == "#ffffff"


def test_dome_image_projection(client, ctx):
    mt = ctx["merchant_token"]
    product = client.post(
        "/api/products",
        json={"nom": "Image Dôme", "description": "", "categorie": "Test", "base_price": 100},
        headers=auth(mt),
    ).json()
    pid = product["id"]
    assert client.post(
        f"/api/products/{pid}/model",
        files={"file": ("m.glb", build_sample_glb(), "model/gltf-binary")},
        headers=auth(mt),
    ).status_code == 200

    payload = {
        "slots": [
            {
                "material_name": "Plaque",
                "label": "Plaque",
                "slot_type": "image",
                "image_price_delta": 15,
                "image_projection": "dome",
            }
        ]
    }
    res = client.put(f"/api/products/{pid}/customization", json=payload, headers=auth(mt))
    assert res.status_code == 200, res.text
    slot = res.json()["slots"][0]
    assert slot["image_projection"] == "dome"
    assert client.patch(
        f"/api/products/{pid}", json={"is_published": True}, headers=auth(mt)
    ).status_code == 200

    img = Image.new("RGB", (32, 32), (10, 20, 30))
    buffer = io.BytesIO()
    img.save(buffer, format="PNG")
    res = client.post(
        "/api/uploads/texture",
        data={"product_id": str(pid), "slot_id": str(slot["id"])},
        files={"file": ("logo.png", buffer.getvalue(), "image/png")},
    )
    assert res.status_code == 201, res.text
    upload = res.json()

    res = client.post(
        "/api/configurations",
        json={
            "product_id": pid,
            "selections": {str(slot["id"]): {"texture_upload_id": upload["id"]}},
        },
    )
    assert res.status_code == 201, res.text
    assert res.json()["selections"][0]["image_projection"] == "dome"


def _google_state(client) -> str:
    res = client.get("/api/auth/google/login", follow_redirects=False)
    assert res.status_code == 302
    parsed = urlparse(res.headers["location"])
    assert parsed.scheme == "https" and parsed.netloc == "accounts.google.com"
    query = parse_qs(parsed.query)
    assert query["client_id"] == ["test-google-client-id"]
    assert query["response_type"] == ["code"]
    assert query["redirect_uri"] == ["http://testserver/api/auth/google/callback"]
    assert query["scope"] == ["openid email profile"]
    assert query["state"][0]
    return query["state"][0]


def _google_callback(client, state, code="good-code"):
    return client.get(
        "/api/auth/google/callback",
        params={"code": code, "state": state},
        follow_redirects=False,
    )


def _token_from_redirect(res) -> str:
    assert res.status_code == 302, res.text
    location = res.headers["location"]
    prefix = "http://testserver/login.html#google_token="
    assert location.startswith(prefix), location
    return location[len(prefix):]


def _error_from_redirect(res) -> str:
    assert res.status_code == 302, res.text
    parsed = urlparse(res.headers["location"])
    assert parsed.path == "/login.html", res.headers["location"]
    return parse_qs(parsed.query).get("google_error", [""])[0]


def test_google_oauth(client, ctx, monkeypatch):
    assert client.get("/api/auth/providers").json() == {"google": True}
    state = _google_state(client)
    assert google_oauth.verify_state(state)

    res = client.get(
        "/api/auth/google/callback",
        params={"code": "x", "state": "invalide"},
        follow_redirects=False,
    )
    assert _error_from_redirect(res) == "state"

    res = client.get(
        "/api/auth/google/callback", params={"error": "access_denied"}, follow_redirects=False
    )
    assert _error_from_redirect(res) == "access_denied"

    res = client.get(
        "/api/auth/google/callback", params={"state": state}, follow_redirects=False
    )
    assert _error_from_redirect(res) == "google"

    profile = {
        "sub": "google-sub-1",
        "email": "Google.User@Example.com",
        "email_verified": True,
        "name": "Utilisateur Google",
    }
    seen = {"code": None, "redirect_uri": None, "token": None}

    async def fake_exchange(code, redirect_uri):
        seen["code"] = code
        seen["redirect_uri"] = redirect_uri
        if code != "good-code":
            raise RuntimeError("échange refusé")
        return {"access_token": "fake-access-token"}

    async def fake_userinfo(access_token):
        seen["token"] = access_token
        if access_token != "fake-access-token":
            raise RuntimeError("jeton refusé")
        return dict(profile)

    monkeypatch.setattr(google_oauth, "exchange_code", fake_exchange)
    monkeypatch.setattr(google_oauth, "fetch_userinfo", fake_userinfo)

    res = _google_callback(client, _google_state(client))
    token = _token_from_redirect(res)
    assert seen == {
        "code": "good-code",
        "redirect_uri": "http://testserver/api/auth/google/callback",
        "token": "fake-access-token",
    }
    me = client.get("/api/auth/me", headers=auth(token))
    assert me.status_code == 200
    google_user = me.json()
    assert google_user["email"] == "google.user@example.com"
    assert google_user["nom"] == "Utilisateur Google"
    assert google_user["role"] == "customer"

    res = client.post(
        "/api/auth/login", json={"email": "google.user@example.com", "password": "secret123"}
    )
    assert res.status_code == 401
    assert "Google" in res.json()["detail"]

    res = client.post(
        "/api/auth/register",
        json={
            "nom": "Doublon",
            "email": "google.user@example.com",
            "password": "secret123",
            "role": "customer",
        },
    )
    assert res.status_code == 409

    profile["email"] = "autre.adresse@example.com"
    token2 = _token_from_redirect(_google_callback(client, _google_state(client)))
    assert client.get("/api/auth/me", headers=auth(token2)).json()["id"] == google_user["id"]

    res = _google_callback(client, _google_state(client), code="bad-code")
    assert _error_from_redirect(res) == "exchange"

    customer = client.get("/api/auth/me", headers=auth(ctx["customer_token"])).json()
    profile.update(
        {
            "sub": "google-sub-2",
            "email": "CLIENT@test.fr",
            "email_verified": True,
            "name": "Client Test",
        }
    )
    linked_token = _token_from_redirect(_google_callback(client, _google_state(client)))
    linked = client.get("/api/auth/me", headers=auth(linked_token)).json()
    assert linked["id"] == customer["id"] and linked["email"] == "client@test.fr"
    res = client.post(
        "/api/auth/login", json={"email": "client@test.fr", "password": "secret123"}
    )
    assert res.status_code == 200

    profile.update(
        {"sub": "google-sub-3", "email": "nonverifie@example.com", "email_verified": False}
    )
    assert _error_from_redirect(_google_callback(client, _google_state(client))) == "email"

    profile.update({"sub": "google-sub-4", "email": "merchant@test.fr", "email_verified": True})
    assert (
        _error_from_redirect(_google_callback(client, _google_state(client)))
        == "merchant_account"
    )

    monkeypatch.setattr(config, "GOOGLE_CLIENT_ID", "")
    assert client.get("/api/auth/providers").json() == {"google": False}
    res = client.get("/api/auth/google/login", follow_redirects=False)
    assert _error_from_redirect(res) == "config"


def _png_b64() -> str:
    img = Image.new("RGB", (80, 60), (20, 120, 200))
    buffer = io.BytesIO()
    img.save(buffer, format="PNG")
    return base64.b64encode(buffer.getvalue()).decode("ascii")


@pytest.fixture(scope="module")
def feature_product(client, ctx):
    mt = ctx["merchant_token"]
    res = client.post(
        "/api/products",
        json={
            "nom": "Produit Fonctionnalités",
            "description": "Support des tests PDF, CSV et suivi",
            "categorie": "Test",
            "base_price": 100,
        },
        headers=auth(mt),
    )
    assert res.status_code == 201, res.text
    pid = res.json()["id"]
    res = client.post(
        f"/api/products/{pid}/model",
        files={"file": ("modele.glb", build_sample_glb(), "model/gltf-binary")},
        headers=auth(mt),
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
                        {"label": "Premium", "value": "#b23a2f", "price_delta": 35},
                    ],
                }
            ]
        },
        headers=auth(mt),
    )
    assert res.status_code == 200, res.text
    slot = res.json()["slots"][0]
    premium = next(option for option in slot["options"] if option["label"] == "Premium")
    assert client.patch(
        f"/api/products/{pid}", json={"is_published": True}, headers=auth(mt)
    ).status_code == 200
    res = client.post(
        "/api/configurations",
        json={
            "product_id": pid,
            "selections": {str(slot["id"]): {"option_id": premium["id"]}},
        },
    )
    assert res.status_code == 201, res.text
    cfg = res.json()
    assert cfg["total_price"] == 135.0
    return {"pid": pid, "share_code": cfg["share_code"], "total_price": 135.0}


def _create_order(
    client,
    feature_product,
    *,
    token=None,
    name="Client Fonctionnalités",
    email="client.fonctionnalites@test.fr",
    quantity=1,
    message="",
    preview_image=None,
    website="",
):
    payload = {
        "share_code": feature_product["share_code"],
        "customer_name": name,
        "customer_email": email,
        "quantity": quantity,
        "message": message,
        "website": website,
    }
    if preview_image is not None:
        payload["preview_image"] = preview_image
    headers = auth(token) if token else {}
    return client.post("/api/orders", json=payload, headers=headers)


def test_order_tracking_reply_pdf_and_notifications(client, ctx, feature_product, monkeypatch):
    mt = ctx["merchant_token"]
    ct = ctx["customer_token"]
    ot = ctx["other_token"]

    assert client.get("/api/notifications").status_code == 401
    assert client.post("/api/notifications/read-all", headers=auth(mt)).status_code == 200
    assert client.post("/api/notifications/read-all", headers=auth(ct)).status_code == 200

    res = _create_order(
        client,
        feature_product,
        token=ct,
        name="Client Privé",
        email="client.prive@test.fr",
        quantity=2,
        message="Message privé client",
        preview_image=_png_b64(),
    )
    assert res.status_code == 201, res.text
    order = res.json()
    oid = order["id"]
    track_token = order["tracking_token"]
    assert order["status"] == "pending"
    assert order["merchant_reply"] == ""
    assert order["total_price"] == 270.0
    assert order["pdf_url"] == f"/api/orders/{oid}/pdf"
    assert order["preview_url"] and order["preview_url"].endswith(".webp")
    preview_path = config.PREVIEWS_DIR / order["preview_url"].rsplit("/", 1)[-1]
    assert preview_path.is_file()

    notifs = client.get("/api/notifications", headers=auth(mt)).json()
    assert notifs["unread_count"] == 1
    merchant_item = next(item for item in notifs["items"] if item["order_id"] == oid)
    assert merchant_item["type"] == "new_order" and merchant_item["read_at"] is None
    assert client.get("/api/notifications", headers=auth(ct)).json()["unread_count"] == 0
    other_notifs = client.get("/api/notifications", headers=auth(ot)).json()
    assert all(item["order_id"] != oid for item in other_notifs["items"])

    res = client.get(f"/api/orders/track/{track_token}")
    assert res.status_code == 200, res.text
    tracked = res.json()
    for hidden in ("customer_name", "customer_email", "message", "customer_id", "merchant_email"):
        assert hidden not in tracked
    for secret in ("Client Privé", "client.prive@test.fr", "Message privé client"):
        assert secret not in res.text
    assert tracked["product_nom"] == "Produit Fonctionnalités"
    assert tracked["preview_url"] == order["preview_url"]
    assert tracked["pdf_url"] == f"/api/orders/track/{track_token}/pdf"
    assert tracked["merchant_reply"] == ""

    assert client.get(f"/api/orders/track/{ct}").status_code == 404
    assert client.get("/api/orders/track/jeton-invalide").status_code == 404
    with monkeypatch.context() as m:
        m.setattr(config, "ORDER_TRACK_EXPIRE_DAYS", -1)
        expired_token = security.create_order_track_token(oid)
    assert client.get(f"/api/orders/track/{expired_token}").status_code == 404

    assert (
        client.patch(
            f"/api/notifications/{merchant_item['id']}/read", headers=auth(ot)
        ).status_code
        == 404
    )
    res = client.patch(
        f"/api/notifications/{merchant_item['id']}/read", headers=auth(mt)
    )
    assert res.status_code == 200
    assert res.json()["item"]["read_at"] and res.json()["unread_count"] == 0

    reply = "Bonjour, voici votre devis.\nCordialement."
    assert (
        client.patch(
            f"/api/orders/{oid}/status",
            json={"status": "accepted", "merchant_reply": reply},
            headers=auth(ot),
        ).status_code
        == 404
    )
    res = client.patch(
        f"/api/orders/{oid}/status",
        json={"status": "accepted", "merchant_reply": f"  {reply}  "},
        headers=auth(mt),
    )
    assert res.status_code == 200, res.text
    updated = res.json()
    assert updated["status"] == "accepted"
    assert updated["merchant_reply"] == reply

    tracked = client.get(f"/api/orders/track/{track_token}").json()
    assert tracked["status"] == "accepted"
    assert tracked["merchant_reply"] == reply
    assert tracked["updated_at"]

    notifs = client.get("/api/notifications", headers=auth(ct)).json()
    assert notifs["unread_count"] == 1
    customer_item = next(item for item in notifs["items"] if item["order_id"] == oid)
    assert customer_item["type"] == "status_changed"
    assert reply in customer_item["body"]
    assert "Acceptée" in customer_item["title"]

    res = client.get("/api/orders/mine", headers=auth(ct))
    assert res.status_code == 200
    mine = next(item for item in res.json() if item["id"] == oid)
    assert mine["status"] == "accepted" and mine["merchant_reply"] == reply
    assert mine["pdf_url"] == f"/api/orders/{oid}/pdf"

    res = client.patch(
        f"/api/notifications/{customer_item['id']}/read", headers=auth(ct)
    )
    assert res.status_code == 200
    assert res.json()["unread_count"] == 0 and res.json()["item"]["read_at"]

    res = client.patch(
        f"/api/orders/{oid}/status",
        json={"status": "accepted", "merchant_reply": reply},
        headers=auth(mt),
    )
    assert res.status_code == 200
    assert client.get("/api/notifications", headers=auth(ct)).json()["unread_count"] == 0
    customer_items = client.get("/api/notifications", headers=auth(ct)).json()["items"]
    assert sum(1 for item in customer_items if item["order_id"] == oid) == 1

    assert client.get(f"/api/orders/{oid}/pdf").status_code == 401
    assert client.get(f"/api/orders/{oid}/pdf", headers=auth(ot)).status_code == 404
    for token in (mt, ct):
        res = client.get(f"/api/orders/{oid}/pdf", headers=auth(token))
        assert res.status_code == 200, res.text
        assert res.headers["content-type"] == "application/pdf"
        assert f'filename="devis-F3D-{oid}.pdf"' in res.headers["content-disposition"]
        assert res.headers["cache-control"] == "private, no-store"
        assert res.content.startswith(b"%PDF-") and res.content.rstrip().endswith(b"%%EOF")
        assert len(res.content) > 2000
    res = client.get(f"/api/orders/track/{track_token}/pdf")
    assert res.status_code == 200
    assert res.headers["content-type"] == "application/pdf"
    assert f'filename="devis-F3D-{oid}.pdf"' in res.headers["content-disposition"]
    assert res.content.startswith(b"%PDF-")


def test_order_csv_filters_and_sanitization(client, ctx, feature_product):
    mt = ctx["merchant_token"]
    ct = ctx["customer_token"]
    ot = ctx["other_token"]

    res = _create_order(
        client,
        feature_product,
        token=ct,
        name="=CSV Formule",
        email="csv.formule@test.fr",
        message="+bonjour",
        preview_image=_png_b64(),
    )
    assert res.status_code == 201, res.text
    first = res.json()
    res = _create_order(
        client,
        feature_product,
        token=ct,
        name="CSV Filtre",
        email="csv.filtre@test.fr",
        quantity=2,
        message="Merci",
    )
    assert res.status_code == 201, res.text
    second = res.json()
    res = client.patch(
        f"/api/orders/{second['id']}/status",
        json={"status": "accepted", "merchant_reply": "=reponse"},
        headers=auth(mt),
    )
    assert res.status_code == 200, res.text

    res = client.get("/api/orders?q=csv.formule", headers=auth(mt))
    assert res.status_code == 200
    assert [item["id"] for item in res.json()] == [first["id"]]
    res = client.get("/api/orders?status=accepted&q=csv.filtre", headers=auth(mt))
    assert [item["id"] for item in res.json()] == [second["id"]]
    assert client.get("/api/orders?status=refused&q=csv.filtre", headers=auth(mt)).json() == []
    assert client.get("/api/orders?status=invalide", headers=auth(mt)).status_code == 400
    assert client.get("/api/orders?q=" + "a" * 101, headers=auth(mt)).status_code == 422
    assert client.get("/api/orders?q=csv.formule", headers=auth(ot)).json() == []
    assert client.get("/api/orders", headers=auth(ct)).status_code == 403

    res = client.get("/api/orders/export.csv?q=csv.formule", headers=auth(mt))
    assert res.status_code == 200, res.text
    assert res.headers["content-type"].startswith("text/csv")
    assert res.headers["x-content-type-options"] == "nosniff"
    assert re.search(
        r'attachment; filename="demandes-devis-\d{4}-\d{2}-\d{2}\.csv"',
        res.headers["content-disposition"],
    )
    assert res.content.startswith(b"\xef\xbb\xbf")
    rows = list(csv.reader(io.StringIO(res.content.decode("utf-8-sig")), delimiter=";"))
    assert rows[0][0] == "Numéro" and "Réponse commerçant" in rows[0] and len(rows) == 2
    row = rows[1]
    assert row[0] == str(first["id"])
    assert row[2] == "En attente"
    assert row[3] == "'=CSV Formule"
    assert row[4] == "csv.formule@test.fr"
    assert row[5] == "Produit Fonctionnalités"
    assert row[7] == "135,00" and row[8] == "135,00"
    assert row[9] == "'+bonjour"
    assert row[12].startswith("http://testserver/api/uploads/previews/")

    res = client.get(
        "/api/orders/export.csv?q=csv.filtre&status=accepted", headers=auth(mt)
    )
    assert res.status_code == 200
    rows = list(csv.reader(io.StringIO(res.content.decode("utf-8-sig")), delimiter=";"))
    assert len(rows) == 2
    row = rows[1]
    assert row[0] == str(second["id"])
    assert row[2] == "Acceptée"
    assert row[7] == "135,00" and row[8] == "270,00"
    assert row[10] == "'=reponse"

    res = client.get(
        "/api/orders/export.csv?q=csv.filtre&status=refused", headers=auth(mt)
    )
    assert res.status_code == 200
    assert len(list(csv.reader(io.StringIO(res.content.decode("utf-8-sig")), delimiter=";"))) == 1
    res = client.get("/api/orders/export.csv?q=csv.filtre", headers=auth(ot))
    assert res.status_code == 200
    assert len(list(csv.reader(io.StringIO(res.content.decode("utf-8-sig")), delimiter=";"))) == 1
    assert client.get("/api/orders/export.csv").status_code == 401
    assert client.get("/api/orders/export.csv", headers=auth(ct)).status_code == 403


def test_honeypot_and_order_rate_limit(client, ctx, feature_product, monkeypatch):
    mt = ctx["merchant_token"]
    ct = ctx["customer_token"]

    res = _create_order(
        client,
        feature_product,
        token=ct,
        name="Bot",
        email="honeypot@test.fr",
        website="https://spam.example",
    )
    assert res.status_code == 400
    assert res.json()["detail"] == "Demande invalide"
    assert client.get("/api/orders?q=honeypot@test.fr", headers=auth(mt)).json() == []

    monkeypatch.setattr(config, "ORDER_RATE_LIMIT", 2)
    monkeypatch.setattr(config, "ORDER_RATE_WINDOW_SECONDS", 30)
    rate_limit.reset_order_rate_limits()
    clock = [1000.0]
    try:
        with monkeypatch.context() as m:
            m.setattr(rate_limit.time, "monotonic", lambda: clock[0])
            rate_limit.enforce_order_rate_limit("203.0.113.10")
            rate_limit.enforce_order_rate_limit("203.0.113.10")
            with pytest.raises(HTTPException) as exc:
                rate_limit.enforce_order_rate_limit("203.0.113.10")
            assert exc.value.status_code == 429
            assert 1 <= int(exc.value.headers["Retry-After"]) <= 30
            rate_limit.enforce_order_rate_limit("203.0.113.11")
            clock[0] += 31.0
            rate_limit.enforce_order_rate_limit("203.0.113.10")
        rate_limit.reset_order_rate_limits()

        for index in range(2):
            res = _create_order(
                client,
                feature_product,
                token=ct,
                name="Bot",
                email=f"rate{index}@test.fr",
                website="bot",
            )
            assert res.status_code == 400
        res = _create_order(
            client,
            feature_product,
            token=ct,
            name="Bot",
            email="rate2@test.fr",
            website="bot",
        )
        assert res.status_code == 429
        assert res.headers.get("Retry-After")
        assert "Trop de demandes" in res.json()["detail"]
    finally:
        rate_limit.reset_order_rate_limits()


def test_purge_orphan_previews(client, ctx, feature_product):
    ct = ctx["customer_token"]
    res = _create_order(
        client,
        feature_product,
        token=ct,
        name="Purge Aperçu",
        email="purge.preview@test.fr",
        preview_image=_png_b64(),
    )
    assert res.status_code == 201, res.text
    order = res.json()
    referenced = config.PREVIEWS_DIR / order["preview_url"].rsplit("/", 1)[-1]
    assert referenced.is_file()

    now = time.time()
    old_time = now - 7200
    os.utime(referenced, (old_time, old_time))
    old_orphan = config.PREVIEWS_DIR / ("a" * 32 + ".webp")
    fresh_orphan = config.PREVIEWS_DIR / ("b" * 32 + ".webp")
    unrelated = config.PREVIEWS_DIR / "notes.webp"
    old_orphan.write_bytes(b"ancien orphelin")
    fresh_orphan.write_bytes(b"orphelin recent")
    unrelated.write_bytes(b"fichier non gere")
    os.utime(old_orphan, (old_time, old_time))
    os.utime(unrelated, (old_time, old_time))
    try:
        removed = maintenance.purge_orphan_previews(grace_seconds=60, now=now)
        assert removed == 1
        assert referenced.is_file()
        assert not old_orphan.exists()
        assert fresh_orphan.is_file()
        assert unrelated.is_file()
    finally:
        for path in (old_orphan, fresh_orphan, unrelated):
            path.unlink(missing_ok=True)


def test_emails_for_created_and_updated_orders(client, ctx, feature_product, monkeypatch):
    mt = ctx["merchant_token"]
    ct = ctx["customer_token"]
    sent = []

    def fake_deliver(message):
        sent.append(message)
        return True

    monkeypatch.setattr(emailer, "_deliver", fake_deliver)
    monkeypatch.setattr(config, "SMTP_HOST", "smtp.test")
    monkeypatch.setattr(config, "SMTP_FROM", "devis@forma3d.test")

    res = _create_order(
        client,
        feature_product,
        token=ct,
        name="Client Email",
        email="client.email@test.fr",
        quantity=2,
    )
    assert res.status_code == 201, res.text
    order = res.json()
    oid = order["id"]
    assert len(sent) == 1
    message = sent[0]
    assert message["To"] == "merchant@test.fr"
    assert message["From"] == "devis@forma3d.test"
    assert f"Nouvelle demande de devis n°{oid}" in message["Subject"]
    content = message.get_content()
    assert "Client Email" in content and "client.email@test.fr" in content
    assert f"http://testserver/dashboard.html#order-{oid}" in content
    assert "270" in content

    sent.clear()
    reply = "Votre devis est prêt."
    res = client.patch(
        f"/api/orders/{oid}/status",
        json={"status": "accepted", "merchant_reply": reply},
        headers=auth(mt),
    )
    assert res.status_code == 200
    assert len(sent) == 1
    message = sent[0]
    assert message["To"] == "client.email@test.fr"
    assert "Acceptée" in message["Subject"]
    content = message.get_content()
    assert reply in content
    assert "http://testserver/mes-demandes.html?token=" in content
    assert f"/api/orders/track/" in content and "/pdf" in content

    sent.clear()
    res = client.patch(
        f"/api/orders/{oid}/status",
        json={"status": "accepted", "merchant_reply": reply},
        headers=auth(mt),
    )
    assert res.status_code == 200
    assert sent == []


def test_emailer_smtp_delivery(monkeypatch):
    events = []

    class FakeSMTP:
        def __init__(self, host, port, timeout=None):
            events.append(("init", host, port, timeout))

        def __enter__(self):
            return self

        def __exit__(self, *args):
            events.append(("exit",))
            return False

        def ehlo(self):
            events.append(("ehlo",))

        def starttls(self, context=None):
            events.append(("starttls", context is not None))

        def login(self, username, password):
            events.append(("login", username, password))

        def send_message(self, message):
            events.append(("send", message["To"], message["Subject"]))

    monkeypatch.setattr(emailer.smtplib, "SMTP", FakeSMTP)
    monkeypatch.setattr(config, "SMTP_HOST", "smtp.example.test")
    monkeypatch.setattr(config, "SMTP_PORT", 2525)
    monkeypatch.setattr(config, "SMTP_FROM", "devis@forma3d.test")
    monkeypatch.setattr(config, "SMTP_USERNAME", "smtp-user")
    monkeypatch.setattr(config, "SMTP_PASSWORD", "smtp-secret")
    monkeypatch.setattr(config, "SMTP_STARTTLS", True)
    monkeypatch.setattr(config, "SMTP_SSL", False)

    message = EmailMessage()
    message["From"] = config.SMTP_FROM
    message["To"] = "client@example.test"
    message["Subject"] = "Test SMTP"
    message.set_content("Bonjour")
    assert emailer._deliver(message) is True
    assert ("init", "smtp.example.test", 2525, 10) in events
    assert events.count(("ehlo",)) == 2
    assert ("starttls", True) in events
    assert ("login", "smtp-user", "smtp-secret") in events
    assert ("send", "client@example.test", "Test SMTP") in events
    assert events[-1] == ("exit",)

    class FailingSMTP:
        def __init__(self, *args, **kwargs):
            raise OSError("SMTP indisponible")

    monkeypatch.setattr(emailer.smtplib, "SMTP", FailingSMTP)
    assert emailer._deliver(message) is False

    monkeypatch.setattr(config, "SMTP_HOST", "")
    assert emailer._deliver(message) is False


def test_merchant_preset_images_and_configurations(client, ctx):
    mt = ctx["merchant_token"]
    ct = ctx["customer_token"]
    ot = ctx["other_token"]

    product = client.post(
        "/api/products",
        json={"nom": "Produit Presets", "description": "", "categorie": "Test", "base_price": 100},
        headers=auth(mt),
    ).json()
    pid = product["id"]
    glb = build_sample_glb()
    assert client.post(
        f"/api/products/{pid}/model",
        files={"file": ("m.glb", glb, "model/gltf-binary")},
        headers=auth(mt),
    ).status_code == 200

    payload = {
        "slots": [
            {
                "material_name": "Corps",
                "label": "Boîtier",
                "slot_type": "color",
                "options": [
                    {"label": "Gris", "value": "#5a6672", "price_delta": 0, "is_default": True}
                ],
            },
            {
                "material_name": "Plaque",
                "label": "Plaque",
                "slot_type": "image",
                "image_price_delta": 15,
                "image_projection": "top",
                "options": [
                    {"label": "Noir", "value": "#111111", "price_delta": 7, "is_default": True}
                ],
            },
            {
                "material_name": "Bouton",
                "label": "Bouton",
                "slot_type": "image",
                "image_price_delta": 5,
            },
        ]
    }
    res = client.put(f"/api/products/{pid}/customization", json=payload, headers=auth(mt))
    assert res.status_code == 200, res.text
    slots = {s["material_name"]: s for s in res.json()["slots"]}
    image_slot = slots["Plaque"]
    button_slot = slots["Bouton"]
    noir = image_slot["options"][0]
    assert image_slot["preset_images"] == []

    def make_png(color):
        img = Image.new("RGB", (40, 40), color)
        buf = io.BytesIO()
        img.save(buf, format="PNG")
        return buf.getvalue()

    png1 = make_png((10, 200, 30))
    png2 = make_png((200, 30, 10))

    res = client.post(
        f"/api/products/{pid}/presets",
        data={"material_name": "Plaque", "label": "Logo"},
        files={"file": ("logo.png", png1, "image/png")},
    )
    assert res.status_code == 401
    res = client.post(
        f"/api/products/{pid}/presets",
        data={"material_name": "Plaque", "label": "Logo"},
        files={"file": ("logo.png", png1, "image/png")},
        headers=auth(ct),
    )
    assert res.status_code == 403
    res = client.post(
        f"/api/products/{pid}/presets",
        data={"material_name": "Plaque", "label": "Logo"},
        files={"file": ("logo.png", png1, "image/png")},
        headers=auth(ot),
    )
    assert res.status_code == 403

    res = client.post(
        f"/api/products/{pid}/presets",
        data={"material_name": "Inexistant", "label": "X"},
        files={"file": ("x.png", png1, "image/png")},
        headers=auth(mt),
    )
    assert res.status_code == 400
    res = client.post(
        f"/api/products/{pid}/presets",
        data={"material_name": "Plaque"},
        files={"file": ("bad.png", b"pas une image", "image/png")},
        headers=auth(mt),
    )
    assert res.status_code == 415
    res = client.post(
        f"/api/products/{pid}/presets",
        data={"material_name": "Plaque", "label": "x" * 81},
        files={"file": ("logo.png", png1, "image/png")},
        headers=auth(mt),
    )
    assert res.status_code == 400

    res = client.post(
        f"/api/products/{pid}/presets",
        data={"material_name": "Plaque", "label": "Logo étoile"},
        files={"file": ("logo.png", png1, "image/png")},
        headers=auth(mt),
    )
    assert res.status_code == 201, res.text
    preset = res.json()
    assert preset["url"].startswith("/api/uploads/presets/")
    assert preset["material_name"] == "Plaque" and preset["label"] == "Logo étoile"
    served = client.get(preset["url"])
    assert served.status_code == 200
    assert served.headers["content-type"].startswith("image/png")
    assert served.content == png1

    res = client.post(
        f"/api/products/{pid}/presets",
        data={"material_name": "Plaque"},
        files={"file": ("Mon motif.png", png2, "image/png")},
        headers=auth(mt),
    )
    assert res.status_code == 201, res.text
    preset2 = res.json()
    assert preset2["label"] == "Mon motif"

    assert client.get(f"/api/products/{pid}/presets").status_code == 404
    res = client.get(f"/api/products/{pid}/presets", headers=auth(mt))
    assert res.status_code == 200
    assert [p["id"] for p in res.json()] == [preset["id"], preset2["id"]]

    assert client.patch(
        f"/api/products/{pid}", json={"is_published": True}, headers=auth(mt)
    ).status_code == 200
    res = client.get(f"/api/products/{pid}/presets")
    assert res.status_code == 200 and len(res.json()) == 2
    detail = client.get(f"/api/products/{pid}").json()
    image_slot = next(s for s in detail["slots"] if s["slot_type"] == "image")
    assert [p["id"] for p in image_slot["preset_images"]] == [preset["id"], preset2["id"]]

    res = client.post(
        f"/api/products/{pid}/presets",
        data={"material_name": "Corps", "label": "Interdit"},
        files={"file": ("x.png", png1, "image/png")},
        headers=auth(mt),
    )
    assert res.status_code == 400

    res = client.post(
        "/api/uploads/texture",
        data={"product_id": str(pid), "slot_id": str(image_slot["id"])},
        files={"file": ("client.png", png1, "image/png")},
    )
    assert res.status_code == 201, res.text
    client_upload = res.json()

    transform = {
        "zoom": 1.5,
        "offset_x": 0.1,
        "offset_y": -0.1,
        "rotation": 45,
        "flip_x": True,
        "flip_y": False,
    }
    res = client.post(
        "/api/configurations",
        json={
            "product_id": pid,
            "selections": {
                str(image_slot["id"]): {
                    "preset_image_id": preset["id"],
                    "transform": transform,
                }
            },
        },
    )
    assert res.status_code == 201, res.text
    cfg = res.json()
    assert cfg["total_price"] == 115.0
    entry = next(e for e in cfg["selections"] if e["slot_id"] == image_slot["id"])
    assert entry["slot_type"] == "image"
    assert entry["preset_image_id"] == preset["id"]
    assert entry["url"] == preset["url"] and entry["label"] == "Logo étoile"
    assert entry["price_delta"] == 15.0
    assert entry["image_projection"] == "top"
    assert entry["transform"] == transform

    shared = client.get(f"/api/configurations/{cfg['share_code']}").json()
    shared_image = next(s for s in shared["selections"] if s["slot_id"] == image_slot["id"])
    assert shared_image["preset_image_id"] == preset["id"]
    assert shared_image["url"] == preset["url"] and shared_image["transform"] == transform

    res = client.post(
        "/api/configurations",
        json={
            "product_id": pid,
            "selections": {
                str(image_slot["id"]): {"texture_upload_id": client_upload["id"]}
            },
        },
    )
    assert res.status_code == 201, res.text
    upload_cfg = res.json()
    assert upload_cfg["total_price"] == 115.0
    upload_entry = next(e for e in upload_cfg["selections"] if e["slot_id"] == image_slot["id"])
    assert upload_entry["preset_image_id"] is None
    assert upload_entry["texture_upload_id"] == client_upload["id"]
    assert upload_entry["url"] == client_upload["url"]
    assert upload_entry["label"] == "client.png"

    res = client.post(
        "/api/orders",
        json={
            "share_code": cfg["share_code"],
            "customer_name": "Client Preset",
            "customer_email": "preset@test.fr",
            "quantity": 2,
        },
    )
    assert res.status_code == 201, res.text
    assert res.json()["unit_price"] == 115.0 and res.json()["total_price"] == 230.0

    res = client.post(
        "/api/configurations",
        json={"product_id": pid, "selections": {str(image_slot["id"]): {"preset_image_id": 999999}}},
    )
    assert res.status_code == 400
    res = client.post(
        "/api/configurations",
        json={
            "product_id": pid,
            "selections": {str(button_slot["id"]): {"preset_image_id": preset["id"]}},
        },
    )
    assert res.status_code == 400

    res = client.post(
        "/api/configurations",
        json={"product_id": pid, "selections": {str(image_slot["id"]): {"option_id": noir["id"]}}},
    )
    assert res.status_code == 201, res.text
    color_cfg = res.json()
    assert color_cfg["total_price"] == 107.0
    color_entry = next(e for e in color_cfg["selections"] if e["slot_id"] == image_slot["id"])
    assert color_entry["slot_type"] == "color" and color_entry["option_id"] == noir["id"]

    other = client.post(
        "/api/products", json={"nom": "Autre Presets", "base_price": 50}, headers=auth(mt)
    ).json()
    other_pid = other["id"]
    assert client.post(
        f"/api/products/{other_pid}/model",
        files={"file": ("m.glb", glb, "model/gltf-binary")},
        headers=auth(mt),
    ).status_code == 200
    assert client.put(
        f"/api/products/{other_pid}/customization",
        json={"slots": [{"material_name": "Plaque", "label": "Plaque", "slot_type": "image"}]},
        headers=auth(mt),
    ).status_code == 200
    res = client.post(
        f"/api/products/{other_pid}/presets",
        data={"material_name": "Plaque", "label": "Autre"},
        files={"file": ("autre.png", png1, "image/png")},
        headers=auth(mt),
    )
    assert res.status_code == 201
    other_preset = res.json()
    assert client.patch(
        f"/api/products/{other_pid}", json={"is_published": True}, headers=auth(mt)
    ).status_code == 200
    res = client.post(
        "/api/configurations",
        json={"product_id": pid, "selections": {str(image_slot["id"]): {"preset_image_id": other_preset["id"]}}},
    )
    assert res.status_code == 400

    bad_resave = {
        "slots": [
            {
                "material_name": "Plaque",
                "label": "Plaque",
                "slot_type": "color",
                "options": [
                    {"label": "Noir", "value": "#111111", "price_delta": 0, "is_default": True}
                ],
            }
        ]
    }
    res = client.put(f"/api/products/{pid}/customization", json=bad_resave, headers=auth(mt))
    assert res.status_code == 400

    res = client.put(f"/api/products/{pid}/customization", json=payload, headers=auth(mt))
    assert res.status_code == 200, res.text
    new_image_slot = next(s for s in res.json()["slots"] if s["slot_type"] == "image")
    assert new_image_slot["id"] == image_slot["id"]
    assert [p["id"] for p in new_image_slot["preset_images"]] == [preset["id"], preset2["id"]]
    res = client.post(
        "/api/configurations",
        json={
            "product_id": pid,
            "selections": {str(new_image_slot["id"]): {"preset_image_id": preset["id"]}},
        },
    )
    assert res.status_code == 201, res.text
    resaved_entry = next(e for e in res.json()["selections"] if e["slot_id"] == new_image_slot["id"])
    assert resaved_entry["preset_image_id"] == preset["id"]
    res = client.post(
        "/api/configurations",
        json={
            "product_id": pid,
            "selections": {str(new_image_slot["id"]): {"texture_upload_id": client_upload["id"]}},
        },
    )
    assert res.status_code == 201, res.text
    resaved_upload = next(
        e for e in res.json()["selections"] if e["slot_id"] == new_image_slot["id"]
    )
    assert resaved_upload["url"] == client_upload["url"]
    assert resaved_upload["preset_image_id"] is None

    res = client.delete(f"/api/products/{pid}/presets/{preset['id']}", headers=auth(ct))
    assert res.status_code == 403
    res = client.delete(f"/api/products/{pid}/presets/{preset['id']}", headers=auth(ot))
    assert res.status_code == 403
    res = client.delete(f"/api/products/{pid}/presets/{preset['id']}", headers=auth(mt))
    assert res.status_code == 200
    assert [p["id"] for p in client.get(f"/api/products/{pid}/presets").json()] == [preset2["id"]]
    res = client.post(
        "/api/configurations",
        json={
            "product_id": pid,
            "selections": {str(new_image_slot["id"]): {"preset_image_id": preset["id"]}},
        },
    )
    assert res.status_code == 400
    assert client.get(preset["url"]).status_code == 200
    res = client.delete(f"/api/products/{pid}/presets/999999", headers=auth(mt))
    assert res.status_code == 404

    active_file = config.PRESETS_DIR / preset2["filename"]
    inactive_file = config.PRESETS_DIR / preset["filename"]
    assert active_file.is_file() and inactive_file.is_file()
    assert client.delete(f"/api/products/{pid}", headers=auth(mt)).status_code == 200
    assert not active_file.exists() and not inactive_file.exists()
    assert client.get(preset2["url"]).status_code == 404


def test_register_merchant_requires_flag(client, monkeypatch):
    monkeypatch.setattr(config, "ALLOW_MERCHANT_SELF_REGISTER", False)
    res = client.post(
        "/api/auth/register",
        json={
            "nom": "Nouveau Marchand",
            "email": "new.merchant@test.fr",
            "password": "secret123",
            "role": "merchant",
        },
    )
    assert res.status_code == 403
    res = client.post(
        "/api/auth/register",
        json={
            "nom": "Nouveau Client",
            "email": "new.client@test.fr",
            "password": "secret123",
            "role": "customer",
        },
    )
    assert res.status_code == 201, res.text


def test_pending_count_and_unpublished_share(client, ctx):
    mt = ctx["merchant_token"]
    ct = ctx["customer_token"]
    ot = ctx["other_token"]
    baseline = client.get("/api/orders/pending-count", headers=auth(mt)).json()["pending"]
    baseline_other = client.get("/api/orders/pending-count", headers=auth(ot)).json()["pending"]
    product = client.post(
        "/api/products",
        json={"nom": "Produit Badge", "base_price": 50},
        headers=auth(mt),
    ).json()
    pid = product["id"]
    assert client.post(
        f"/api/products/{pid}/model",
        files={"file": ("m.glb", build_sample_glb(), "model/gltf-binary")},
        headers=auth(mt),
    ).status_code == 200
    res = client.put(
        f"/api/products/{pid}/customization",
        json={
            "slots": [
                {
                    "material_name": "Corps",
                    "label": "Boîtier",
                    "slot_type": "color",
                    "options": [
                        {"label": "Standard", "value": "#5a6672", "price_delta": 0, "is_default": True}
                    ],
                }
            ]
        },
        headers=auth(mt),
    )
    assert res.status_code == 200, res.text
    slot = res.json()["slots"][0]
    assert client.patch(
        f"/api/products/{pid}", json={"is_published": True}, headers=auth(mt)
    ).status_code == 200
    cfg = client.post(
        "/api/configurations",
        json={"product_id": pid, "selections": {str(slot["id"]): {"option_id": slot["options"][0]["id"]}}},
    ).json()

    def place(name):
        res = client.post(
            "/api/orders",
            json={
                "share_code": cfg["share_code"],
                "customer_name": name,
                "customer_email": "badge@test.fr",
                "quantity": 1,
            },
        )
        assert res.status_code == 201, res.text
        return res.json()

    pending_order = place("Badge Un")
    accepted_order = place("Badge Deux")
    assert pending_order["status"] == "pending"
    assert client.patch(
        f"/api/orders/{accepted_order['id']}/status",
        json={"status": "accepted"},
        headers=auth(mt),
    ).status_code == 200

    res = client.get("/api/orders/pending-count", headers=auth(mt))
    assert res.status_code == 200 and res.json() == {"pending": baseline + 1}
    assert client.get("/api/orders/pending-count", headers=auth(ct)).status_code == 403
    assert client.get("/api/orders/pending-count", headers=auth(ot)).json() == {
        "pending": baseline_other
    }

    assert client.patch(
        f"/api/products/{pid}", json={"is_published": False}, headers=auth(mt)
    ).status_code == 200
    assert client.get(f"/api/configurations/{cfg['share_code']}").status_code == 404
    assert client.get(f"/api/configurations/{cfg['share_code']}", headers=auth(ct)).status_code == 404
    assert client.get(f"/api/configurations/{cfg['share_code']}", headers=auth(ot)).status_code == 404
    assert client.get(f"/api/configurations/{cfg['share_code']}", headers=auth(mt)).status_code == 200


def test_preset_default_label_truncated(client, ctx):
    mt = ctx["merchant_token"]
    buffer = io.BytesIO()
    Image.new("RGB", (40, 30), (10, 20, 30)).save(buffer, format="PNG")
    data = buffer.getvalue()
    product = client.post(
        "/api/products", json={"nom": "Produit Label", "base_price": 20}, headers=auth(mt)
    ).json()
    pid = product["id"]
    assert client.post(
        f"/api/products/{pid}/model",
        files={"file": ("m.glb", build_sample_glb(), "model/gltf-binary")},
        headers=auth(mt),
    ).status_code == 200
    assert client.put(
        f"/api/products/{pid}/customization",
        json={"slots": [{"material_name": "Plaque", "label": "Plaque", "slot_type": "image"}]},
        headers=auth(mt),
    ).status_code == 200
    long_stem = "motif-" + "x" * 100
    res = client.post(
        f"/api/products/{pid}/presets",
        data={"material_name": "Plaque"},
        files={"file": (long_stem + ".png", data, "image/png")},
        headers=auth(mt),
    )
    assert res.status_code == 201, res.text
    assert res.json()["label"] == long_stem[:80]
    res = client.post(
        f"/api/products/{pid}/presets",
        data={"material_name": "Plaque", "label": "L" * 81},
        files={"file": ("court.png", data, "image/png")},
        headers=auth(mt),
    )
    assert res.status_code == 400


def test_upload_texture_permissions_rate_limit_and_orphan_purge(client, ctx, monkeypatch):
    mt = ctx["merchant_token"]
    buffer = io.BytesIO()
    Image.new("RGB", (48, 36), (90, 40, 200)).save(buffer, format="PNG")
    png = buffer.getvalue()
    product = client.post(
        "/api/products", json={"nom": "Produit Upload", "base_price": 30}, headers=auth(mt)
    ).json()
    pid = product["id"]
    assert client.post(
        f"/api/products/{pid}/model",
        files={"file": ("m.glb", build_sample_glb(), "model/gltf-binary")},
        headers=auth(mt),
    ).status_code == 200
    res = client.put(
        f"/api/products/{pid}/customization",
        json={"slots": [{"material_name": "Plaque", "label": "Plaque", "slot_type": "image"}]},
        headers=auth(mt),
    )
    assert res.status_code == 200, res.text
    slot = res.json()["slots"][0]
    upload_data = {"product_id": str(pid), "slot_id": str(slot["id"])}

    res = client.post(
        "/api/uploads/texture",
        data=upload_data,
        files={"file": ("motif.png", png, "image/png")},
    )
    assert res.status_code == 404
    res = client.post(
        "/api/uploads/texture",
        data=upload_data,
        files={"file": ("motif.png", png, "image/png")},
        headers=auth(mt),
    )
    assert res.status_code == 201, res.text
    uploaded = res.json()

    res = client.post(
        "/api/uploads/texture",
        data=upload_data,
        files={"file": ("tronque.png", png[: len(png) // 2], "image/png")},
        headers=auth(mt),
    )
    assert res.status_code == 415

    assert client.patch(
        f"/api/products/{pid}", json={"is_published": True}, headers=auth(mt)
    ).status_code == 200
    res = client.post(
        "/api/uploads/texture",
        data=upload_data,
        files={"file": ("public.png", png, "image/png")},
    )
    assert res.status_code == 201, res.text
    uploaded_public = res.json()

    monkeypatch.setattr(config, "UPLOAD_RATE_LIMIT", 1)
    monkeypatch.setattr(config, "UPLOAD_RATE_WINDOW_SECONDS", 60)
    rate_limit.reset_upload_rate_limits()
    try:
        first = client.post(
            "/api/uploads/texture",
            data=upload_data,
            files={"file": ("a.png", png, "image/png")},
        )
        assert first.status_code == 201, first.text
        second = client.post(
            "/api/uploads/texture",
            data=upload_data,
            files={"file": ("b.png", png, "image/png")},
        )
        assert second.status_code == 429
    finally:
        rate_limit.reset_upload_rate_limits()

    now = time.time()
    old_time = now - 7200
    old_orphan = config.TEXTURES_DIR / ("c" * 32 + ".png")
    fresh_orphan = config.TEXTURES_DIR / ("d" * 32 + ".png")
    old_preset_orphan = config.PRESETS_DIR / ("e" * 32 + ".png")
    old_orphan.write_bytes(b"x")
    fresh_orphan.write_bytes(b"x")
    old_preset_orphan.write_bytes(b"x")
    os.utime(old_orphan, (old_time, old_time))
    os.utime(old_preset_orphan, (old_time, old_time))
    try:
        removed = maintenance.purge_orphan_uploads(grace_seconds=60, now=now)
        assert removed == 2
        assert not old_orphan.exists() and not old_preset_orphan.exists()
        assert fresh_orphan.is_file()
        assert (config.TEXTURES_DIR / uploaded["filename"]).is_file()
        assert (config.TEXTURES_DIR / uploaded_public["filename"]).is_file()
    finally:
        for path in (old_orphan, fresh_orphan, old_preset_orphan):
            path.unlink(missing_ok=True)


def test_pdf_format_date_converts_utc():
    from datetime import datetime, timezone

    from app.order_pdf import _format_date

    raw = "2026-01-15 09:30:00"
    expected = (
        datetime(2026, 1, 15, 9, 30, tzinfo=timezone.utc)
        .astimezone()
        .strftime("%d/%m/%Y %H:%M")
    )
    assert _format_date(raw) == expected
    explicit = "2026-01-15T09:30:00+02:00"
    expected_explicit = (
        datetime(2026, 1, 15, 7, 30, tzinfo=timezone.utc)
        .astimezone()
        .strftime("%d/%m/%Y %H:%M")
    )
    assert _format_date(explicit) == expected_explicit
    assert _format_date("") == "—"


def test_rate_limit_prunes_stale_ips(monkeypatch):
    monkeypatch.setattr(config, "ORDER_RATE_LIMIT", 5)
    monkeypatch.setattr(config, "ORDER_RATE_WINDOW_SECONDS", 10)
    rate_limit.reset_order_rate_limits()
    fake_now = [1000.0]
    monkeypatch.setattr(rate_limit.time, "monotonic", lambda: fake_now[0])
    try:
        rate_limit.enforce_order_rate_limit("10.0.0.1")
        assert "10.0.0.1" in rate_limit._order_windows
        fake_now[0] += 11.0
        rate_limit.enforce_order_rate_limit("10.0.0.2")
        assert "10.0.0.1" not in rate_limit._order_windows
        assert set(rate_limit._order_windows) == {"10.0.0.2"}
    finally:
        rate_limit.reset_order_rate_limits()
