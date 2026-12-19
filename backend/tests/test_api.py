import io
import sys
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import pytest
from fastapi.testclient import TestClient
from PIL import Image

SCRIPT_DIR = Path(__file__).resolve().parent.parent / "scripts"
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from sample_glb import build_sample_glb  # noqa: E402

from app import config, google_oauth  # noqa: E402
from app.main import app  # noqa: E402


def auth(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture(scope="module")
def client():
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

    res = client.post(
        "/api/configurations",
        json={
            "product_id": pid,
            "selections": {
                str(color_slot["id"]): {"option_id": red_opt["id"]},
                str(image_slot["id"]): {"texture_upload_id": upload["id"]},
                str(finish_slot["id"]): {"option_id": metal_opt["id"]},
            },
        },
        headers=auth(ct),
    )
    assert res.status_code == 201, res.text
    cfg = res.json()
    assert cfg["total_price"] == 137.0
    share_code = cfg["share_code"]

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

    res = client.post(
        "/api/orders",
        json={
            "share_code": share_code,
            "customer_name": "Jean Test",
            "customer_email": "jean@test.fr",
            "quantity": 3,
            "message": "Merci",
        },
        headers=auth(ct),
    )
    assert res.status_code == 201, res.text
    order = res.json()
    assert order["unit_price"] == 137.0
    assert order["total_price"] == 411.0
    assert order["status"] == "pending"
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

    res = client.get("/api/orders", headers=auth(mt))
    assert res.status_code == 200
    merchant_orders = res.json()
    assert any(o["id"] == order_id for o in merchant_orders)
    mine = next(o for o in merchant_orders if o["id"] == order_id)
    assert mine["share_code"] == share_code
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
    assert len(slot["options"]) == 2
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
    assert cfg["total_price"] == 135.0
    kinds = {entry["slot_type"]: entry for entry in cfg["selections"]}
    assert kinds["color"]["value"] == "#111111" and kinds["color"]["price_delta"] == 20.0
    assert kinds["image"]["url"] == upload["url"] and kinds["image"]["price_delta"] == 15.0

    res = client.post(
        "/api/configurations",
        json={
            "product_id": pid,
            "selections": {str(slot["id"]): {"texture_upload_id": upload["id"]}},
        },
    )
    assert res.status_code == 201, res.text
    assert res.json()["total_price"] == 115.0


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
