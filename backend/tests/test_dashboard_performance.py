import os
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

SCRIPT_DIR = Path(__file__).resolve().parent.parent / "scripts"
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from sample_glb import build_sample_glb  # noqa: E402

from app import glb, rate_limit  # noqa: E402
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
    rate_limit.reset_upload_rate_limits()
    rate_limit.reset_configuration_rate_limits()
    with BearerTestClient(app) as test_client:
        yield test_client
    rate_limit.reset_auth_rate_limits()
    rate_limit.reset_order_rate_limits()
    rate_limit.reset_upload_rate_limits()
    rate_limit.reset_configuration_rate_limits()


@pytest.fixture(scope="module")
def merchant_token(client):
    res = client.post(
        "/api/auth/register",
        json={
            "nom": "Commerçant Performance",
            "email": "perf.merchant@test.fr",
            "password": "motdepasse1",
            "role": "merchant",
        },
    )
    assert res.status_code == 201, res.text
    return res.json()["access_token"]


def test_list_materials_from_file_uses_cache_and_invalidates(tmp_path, monkeypatch):
    path = tmp_path / "modele.glb"
    original = build_sample_glb()
    path.write_bytes(original)

    calls = {"count": 0}
    real_list_materials = glb.list_materials

    def counting_list_materials(data):
        calls["count"] += 1
        return real_list_materials(data)

    monkeypatch.setattr(glb, "list_materials", counting_list_materials)
    glb._cached_materials.cache_clear()
    try:
        first = glb.list_materials_from_file(path)
        assert [m["name"] for m in first] == ["Corps", "Plaque", "Bouton"]
        assert calls["count"] == 1

        first[0]["name"] = "Modifié"
        first[0]["meshes"].append("Fantôme")
        second = glb.list_materials_from_file(path)
        assert calls["count"] == 1
        assert second[0]["name"] == "Corps"
        assert second[0]["meshes"] == ["Corps"]

        updated = bytearray(original.replace(b'"Corps"', b'"Autre"'))
        path.write_bytes(updated)
        stat = path.stat()
        os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns + 5_000_000_000))
        third = glb.list_materials_from_file(path)
        assert calls["count"] == 2
        assert third[0]["name"] == "Autre"
    finally:
        glb._cached_materials.cache_clear()


def test_products_mine_exposes_slots_count_and_pending_orders(client, merchant_token):
    res = client.post(
        "/api/products",
        json={
            "nom": "Produit Performance",
            "description": "Produit pour vérifier la liste commerçant",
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
                    "material_name": "Corps",
                    "label": "Couleur du corps",
                    "slot_type": "color",
                    "options": [
                        {"label": "Bleu", "value": "#4f8cff", "price_delta": 0, "is_default": True},
                        {"label": "Rouge", "value": "#ff0000", "price_delta": 500},
                    ],
                }
            ]
        },
        headers=auth(merchant_token),
    )
    assert res.status_code == 200, res.text
    assert len(res.json()["slots"]) == 1

    res = client.get("/api/products/mine", headers=auth(merchant_token))
    assert res.status_code == 200, res.text
    item = next(p for p in res.json() if p["id"] == product_id)
    assert item["slots_count"] == 1
    assert item["has_slots"] is True
    assert item["pending_orders"] == 0
    assert item["media_count"] == 0
    assert item["has_media"] is False

    detail = client.get(f"/api/products/{product_id}", headers=auth(merchant_token))
    assert detail.status_code == 200, detail.text
    assert len(detail.json()["slots"]) == 1
