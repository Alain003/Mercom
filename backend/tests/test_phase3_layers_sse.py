import asyncio
import io
import json
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

SCRIPT_DIR = Path(__file__).resolve().parent.parent / "scripts"
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from sample_glb import build_sample_glb  # noqa: E402

from app import config, rate_limit  # noqa: E402
from app.database import get_db  # noqa: E402
from app.events import broker  # noqa: E402
from app.main import app  # noqa: E402
from app.routers.notifications import create_notification, stream_notifications  # noqa: E402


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

    merchant_token, _ = register("phase3.merchant@test.fr", "merchant", "Commerce Phase3")
    customer_token, customer = register("phase3.client@test.fr", "customer", "Client Phase3")
    return {
        "merchant": merchant_token,
        "customer": customer_token,
        "customer_id": customer["id"],
    }


def _png(color):
    image = Image.new("RGB", (32, 32), color)
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def _image_fixture(client, merchant_token):
    res = client.post(
        "/api/products",
        json={
            "nom": "Produit Calques",
            "description": "Produit Phase 3",
            "categorie": "Test",
            "base_price": 100,
        },
        headers=auth(merchant_token),
    )
    assert res.status_code == 201, res.text
    product_id = res.json()["id"]
    res = client.post(
        f"/api/products/{product_id}/model",
        files={"file": ("modele.glb", build_sample_glb(), "model/gltf-binary")},
        headers=auth(merchant_token),
    )
    assert res.status_code == 200, res.text
    res = client.put(
        f"/api/products/{product_id}/customization",
        json={
            "slots": [
                {
                    "material_name": "Plaque",
                    "label": "Plaque",
                    "slot_type": "image",
                    "image_price_delta": 15,
                    "options": [
                        {"label": "Blanc", "value": "#ffffff", "price_delta": 0, "is_default": True}
                    ],
                }
            ]
        },
        headers=auth(merchant_token),
    )
    assert res.status_code == 200, res.text
    slot = res.json()["slots"][0]
    res = client.patch(
        f"/api/products/{product_id}",
        json={"is_published": True},
        headers=auth(merchant_token),
    )
    assert res.status_code == 200, res.text

    presets = []
    for index, color in enumerate(((10, 200, 30), (200, 30, 10))):
        res = client.post(
            f"/api/products/{product_id}/presets",
            data={"material_name": "Plaque", "label": f"Motif {index + 1}"},
            files={"file": (f"motif{index + 1}.png", _png(color), "image/png")},
            headers=auth(merchant_token),
        )
        assert res.status_code == 201, res.text
        presets.append(res.json())

    res = client.post(
        "/api/uploads/texture",
        data={"product_id": str(product_id), "slot_id": str(slot["id"])},
        files={"file": ("client.png", _png((20, 30, 220)), "image/png")},
    )
    assert res.status_code == 201, res.text
    upload = res.json()
    return {"product_id": product_id, "slot": slot, "presets": presets, "upload": upload}


def test_image_layers_validation_max_and_single_price(client, users):
    fixture = _image_fixture(client, users["merchant"])
    product_id = fixture["product_id"]
    slot = fixture["slot"]
    preset1, preset2 = fixture["presets"]
    upload = fixture["upload"]
    slot_key = str(slot["id"])

    def post_selection(selection):
        return client.post(
            "/api/configurations",
            json={"product_id": product_id, "selections": {slot_key: selection}},
        )

    res = post_selection({"images": "invalide"})
    assert res.status_code == 400
    assert "Liste de calques invalide" in res.json()["detail"]

    res = post_selection({"images": ["invalide"]})
    assert res.status_code == 400
    assert "Calque d'image invalide" in res.json()["detail"]

    res = post_selection({"images": [{}]})
    assert res.status_code == 400
    assert "image valide" in res.json()["detail"]

    res = post_selection({"images": [{"preset_image_id": 999999}]})
    assert res.status_code == 400

    res = post_selection({"images": [{"texture_upload_id": 999999}]})
    assert res.status_code == 400

    too_many = [
        {"preset_image_id": preset1["id"]},
        {"preset_image_id": preset2["id"]},
        {"texture_upload_id": upload["id"]},
        {"preset_image_id": preset1["id"]},
        {"preset_image_id": preset2["id"]},
    ]
    res = post_selection({"images": too_many})
    assert res.status_code == 400
    assert "Maximum 4 calques" in res.json()["detail"]

    empty = post_selection({"images": []})
    assert empty.status_code == 201, empty.text
    empty_cfg = empty.json()
    assert empty_cfg["total_price"] == 100.0
    assert empty_cfg["selections"][0]["slot_type"] == "color"
    assert empty_cfg["selections"][0]["value"] == "#ffffff"

    transform1 = {
        "zoom": 2.5,
        "offset_x": 0.25,
        "offset_y": -0.2,
        "rotation": 45,
        "flip_x": True,
        "flip_y": False,
    }
    layers = [
        {
            "preset_image_id": preset1["id"],
            "transform": transform1,
            "opacity": 0.4,
        },
        {
            "preset_image_id": preset2["id"],
            "opacity": "invalide",
        },
        {
            "texture_upload_id": upload["id"],
            "transform": {
                "zoom": 99,
                "offset_x": -9,
                "offset_y": "abc",
                "rotation": 720,
                "flip_x": "true",
                "flip_y": 1,
            },
            "opacity": 2.5,
        },
        {
            "preset_image_id": preset1["id"],
            "opacity": -3,
        },
    ]
    res = post_selection({"images": layers})
    assert res.status_code == 201, res.text
    cfg = res.json()
    assert cfg["total_price"] == 115.0
    assert len(cfg["selections"]) == 1
    entry = cfg["selections"][0]
    assert entry["slot_type"] == "image"
    assert entry["price_delta"] == 15.0
    assert len(entry["images"]) == 4
    assert entry["preset_image_id"] == preset1["id"]
    assert entry["texture_upload_id"] is None
    assert entry["url"] == preset1["url"]
    assert entry["label"] == "Motif 1"
    assert entry["opacity"] == 0.4
    assert entry["transform"] == transform1

    first, second, third, fourth = entry["images"]
    assert first["source"] == "preset"
    assert first["preset_image_id"] == preset1["id"]
    assert first["texture_upload_id"] is None
    assert first["url"] == preset1["url"]
    assert first["label"] == "Motif 1"
    assert first["transform"] == transform1
    assert first["opacity"] == 0.4

    assert second["source"] == "preset"
    assert second["preset_image_id"] == preset2["id"]
    assert second["url"] == preset2["url"]
    assert second["transform"] == {
        "zoom": 1.0,
        "offset_x": 0.0,
        "offset_y": 0.0,
        "rotation": -90.0,
        "flip_x": False,
        "flip_y": False,
    }
    assert second["opacity"] == 1.0

    assert third["source"] == "upload"
    assert third["texture_upload_id"] == upload["id"]
    assert third["preset_image_id"] is None
    assert third["url"] == upload["url"]
    assert third["label"] == "client.png"
    assert third["transform"] == {
        "zoom": 6.0,
        "offset_x": -0.5,
        "offset_y": 0.0,
        "rotation": 180.0,
        "flip_x": True,
        "flip_y": True,
    }
    assert third["opacity"] == 1.0

    assert fourth["source"] == "preset"
    assert fourth["preset_image_id"] == preset1["id"]
    assert fourth["opacity"] == 0.0

    shared = client.get(f"/api/configurations/{cfg['share_code']}")
    assert shared.status_code == 200
    shared_entry = shared.json()["selections"][0]
    assert shared_entry["images"] == entry["images"]
    assert shared.json()["total_price"] == 115.0

    legacy = post_selection(
        {
            "texture_upload_id": upload["id"],
            "transform": transform1,
            "opacity": 0.75,
        }
    )
    assert legacy.status_code == 201, legacy.text
    legacy_entry = legacy.json()["selections"][0]
    assert legacy.json()["total_price"] == 115.0
    assert len(legacy_entry["images"]) == 1
    assert legacy_entry["images"][0]["texture_upload_id"] == upload["id"]
    assert legacy_entry["images"][0]["opacity"] == 0.75
    assert legacy_entry["texture_upload_id"] == upload["id"]


def test_image_layer_blend_modes_whitelist(client, users):
    fixture = _image_fixture(client, users["merchant"])
    product_id = fixture["product_id"]
    slot = fixture["slot"]
    preset1, preset2 = fixture["presets"]
    upload = fixture["upload"]
    slot_key = str(slot["id"])

    def post_selection(selection):
        return client.post(
            "/api/configurations",
            json={"product_id": product_id, "selections": {slot_key: selection}},
        )

    layers = [
        {"preset_image_id": preset1["id"], "blend": " Multiply "},
        {"preset_image_id": preset2["id"], "blend": "burn"},
        {"texture_upload_id": upload["id"], "blend": 123},
        {"preset_image_id": preset1["id"], "blend": "soft-light"},
    ]
    res = post_selection({"images": layers})
    assert res.status_code == 201, res.text
    cfg = res.json()
    entry = cfg["selections"][0]
    assert [layer["blend"] for layer in entry["images"]] == [
        "multiply",
        "normal",
        "normal",
        "soft-light",
    ]
    assert entry["blend"] == "multiply"
    assert entry["images"][0]["blend"] == "multiply"
    assert entry["images"][3]["blend"] == "soft-light"

    shared = client.get(f"/api/configurations/{cfg['share_code']}")
    assert shared.status_code == 200
    assert shared.json()["selections"][0]["images"] == entry["images"]

    legacy = post_selection(
        {"texture_upload_id": upload["id"], "opacity": 0.5, "blend": "screen"}
    )
    assert legacy.status_code == 201, legacy.text
    legacy_entry = legacy.json()["selections"][0]
    assert legacy_entry["blend"] == "screen"
    assert legacy_entry["images"][0]["blend"] == "screen"
    assert legacy_entry["images"][0]["opacity"] == 0.5


def test_event_broker_queue_limit_and_unsubscribe():
    async def scenario():
        loop = asyncio.get_running_loop()
        original_loop = broker._loop
        broker.bind_loop(loop)
        try:
            queue = broker.subscribe(424242)
            try:
                for index in range(55):
                    broker.publish(424242, "notification", {"n": index})
                assert queue.qsize() == 50
                drained = [queue.get_nowait() for _ in range(50)]
                assert all(item["event"] == "notification" for item in drained)
                assert [item["data"]["n"] for item in drained] == list(range(5, 55))
            finally:
                broker.unsubscribe(424242, queue)
            broker.publish(424242, "notification", {"n": 99})
            assert queue.qsize() == 0
        finally:
            broker.bind_loop(original_loop)

    asyncio.run(scenario())


def test_sse_stream_sync_live_and_heartbeat(client, users, monkeypatch):
    user_id = users["customer_id"]
    assert client.get("/api/notifications/stream").status_code == 401

    with get_db() as db:
        notification = create_notification(
            db,
            user_id,
            None,
            "status_changed",
            "Demande acceptée",
            "Votre demande a été acceptée.",
        )

    monkeypatch.setattr(config, "SSE_HEARTBEAT_SECONDS", 0.05)

    async def scenario():
        loop = asyncio.get_running_loop()
        original_loop = broker._loop
        broker.bind_loop(loop)
        state = {"disconnected": False}

        class FakeRequest:
            async def is_disconnected(self):
                return state["disconnected"]

        try:
            response = await stream_notifications(
                FakeRequest(), user={"id": user_id}
            )
            assert response.media_type == "text/event-stream"
            assert response.headers["cache-control"] == "no-cache, no-transform"
            assert response.headers["x-accel-buffering"] == "no"

            iterator = response.body_iterator
            assert await iterator.__anext__() == "retry: 5000\n\n"

            sync_chunk = await iterator.__anext__()
            assert sync_chunk.startswith("event: sync\ndata: ")
            sync_data = json.loads(sync_chunk.split("data: ", 1)[1].strip())
            assert sync_data["unread_count"] >= 1
            assert any(item["id"] == notification["id"] for item in sync_data["items"])

            live_payload = {
                "id": 987654,
                "order_id": None,
                "type": "new_order",
                "title": "Nouvelle demande",
                "body": "Temps réel",
                "read_at": None,
                "created_at": "2026-01-01 00:00:00",
            }
            broker.publish(user_id, "notification", live_payload)
            broker.publish(999999, "notification", {"id": 1})
            live_chunk = await iterator.__anext__()
            assert live_chunk.startswith("event: notification\ndata: ")
            assert json.loads(live_chunk.split("data: ", 1)[1].strip()) == live_payload

            assert await iterator.__anext__() == ": ping\n\n"
            state["disconnected"] = True
            with pytest.raises(StopAsyncIteration):
                await iterator.__anext__()
        finally:
            broker.bind_loop(original_loop)

    asyncio.run(scenario())
