import json
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from reportlab.platypus import Paragraph as ReportLabParagraph

SCRIPT_DIR = Path(__file__).resolve().parent.parent / "scripts"
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from sample_glb import build_sample_glb  # noqa: E402

from app import config, glb, order_pdf, rate_limit  # noqa: E402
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
def users(client):
    def register(email, role, nom):
        res = client.post(
            "/api/auth/register",
            json={"nom": nom, "email": email, "password": "motdepasse1", "role": role},
        )
        assert res.status_code == 201, res.text
        return res.json()["access_token"]

    return {
        "merchant": register("slots.merchant@test.fr", "merchant", "Commerçant Éléments"),
        "other": register("slots.autre@test.fr", "merchant", "Autre Éléments"),
        "customer": register("slots.client@test.fr", "customer", "Client Éléments"),
    }


def _create_product(client, token, *, product_type="customizable", base_price=100):
    res = client.post(
        "/api/products",
        json={
            "nom": "Produit Éléments 3D",
            "description": "Produit de test pour les éléments 3D",
            "categorie": "Test",
            "base_price": base_price,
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


def test_glb_node_listing():
    glb._cached_nodes.cache_clear()
    nodes = glb.list_nodes(build_sample_glb())
    assert [node["name"] for node in nodes] == ["Corps", "Plaque", "Bouton"]
    assert all(node["mesh_index"] is not None for node in nodes)
    assert [node["name"] for node in glb.list_nodes(build_sample_glb())] == [
        "Corps",
        "Plaque",
        "Bouton",
    ]


def test_model_slots_flow_configurations_and_cleanup(client, users):
    mt = users["merchant"]
    ot = users["other"]
    product = _create_product(client, mt)
    pid = product["id"]
    assert product["model_slots"] == []

    res = _upload_model(client, mt, pid)
    assert "nodes" in res
    assert {node["name"] for node in res["nodes"]} == {"Corps", "Plaque", "Bouton"}

    res = client.get(f"/api/products/{pid}/materials", headers=auth(mt))
    assert res.status_code == 200
    assert {node["name"] for node in res.json()["nodes"]} == {"Corps", "Plaque", "Bouton"}
    assert res.json()["model_slots"] == []

    base_part = {
        "slot_type": "part",
        "label": "Tête",
        "anchor_name": "Corps",
        "replace_node_name": "Plaque",
        "transform": {
            "position": [0, 0.1, 0.2],
            "rotation": [0, 90, 0],
            "scale": [1, 1, 1],
        },
    }
    res = client.post(
        f"/api/products/{pid}/model-slots",
        json={**base_part, "anchor_name": "Absent"},
        headers=auth(mt),
    )
    assert res.status_code == 400
    res = client.post(
        f"/api/products/{pid}/model-slots",
        json={**base_part, "replace_node_name": "Corps"},
        headers=auth(mt),
    )
    assert res.status_code == 400
    res = client.post(
        f"/api/products/{pid}/model-slots",
        json={**base_part, "transform": {"position": [1000, 0, 0]}},
        headers=auth(mt),
    )
    assert res.status_code == 400
    res = client.post(
        f"/api/products/{pid}/model-slots",
        json=base_part,
        headers=auth(ot),
    )
    assert res.status_code == 403

    res = client.post(
        f"/api/products/{pid}/model-slots", json=base_part, headers=auth(mt)
    )
    assert res.status_code == 201, res.text
    part_slot = res.json()
    part_id = part_slot["id"]
    assert part_slot["anchor_name"] == "Corps"
    assert part_slot["replace_node_name"] == "Plaque"
    assert part_slot["transform"]["position"] == [0.0, 0.1, 0.2]
    assert part_slot["transform"]["rotation"] == [0.0, 90.0, 0.0]
    assert part_slot["options"] == []

    text_payload = {
        "slot_type": "text",
        "label": "Texte personnalisé",
        "anchor_name": "Bouton",
        "replace_node_name": "",
        "transform": {
            "position": [0, 0.2, -0.4],
            "rotation": [0, 180, 0],
            "scale": [1, 1, 1],
        },
            "max_length": 7,
            "text_size": 0.3,
        "text_depth": 0.05,
    }
    res = client.post(
        f"/api/products/{pid}/model-slots", json=text_payload, headers=auth(mt)
    )
    assert res.status_code == 201, res.text
    text_id = res.json()["id"]

    res = client.post(
        f"/api/products/{pid}/model-slots/{part_id}/part-options",
        data={"label": "Variante A", "price_delta": "500", "is_default": "true"},
        files={"file": ("variante-a.glb", build_sample_glb(), "model/gltf-binary")},
        headers=auth(mt),
    )
    assert res.status_code == 201, res.text
    option_a = res.json()
    assert option_a["is_default"] is True
    assert option_a["url"].startswith("/api/models/")
    option_a_file = option_a["url"].rsplit("/", 1)[-1]
    assert (config.MODELS_DIR / option_a_file).is_file()

    res = client.post(
        f"/api/products/{pid}/model-slots/{part_id}/part-options",
        data={"label": "Variante B", "price_delta": "800", "is_default": "true"},
        files={"file": ("variante-b.glb", build_sample_glb(), "model/gltf-binary")},
        headers=auth(mt),
    )
    assert res.status_code == 201, res.text
    option_b = res.json()
    option_b_file = option_b["url"].rsplit("/", 1)[-1]
    assert option_b["is_default"] is True

    res = client.post(
        f"/api/products/{pid}/model-slots/{part_id}/part-options",
        data={"label": "Invalide", "price_delta": "0"},
        files={"file": ("bad.glb", b"pas un glb", "model/gltf-binary")},
        headers=auth(mt),
    )
    assert res.status_code == 400
    res = client.post(
        f"/api/products/{pid}/model-slots/{part_id}/part-options",
        data={"label": "Prix négatif", "price_delta": "-1"},
        files={"file": ("neg.glb", build_sample_glb(), "model/gltf-binary")},
        headers=auth(mt),
    )
    assert res.status_code == 400

    res = client.post(
        f"/api/products/{pid}/model-slots/{part_id}/text-options",
        json={"label": "Invalide", "value": "rouge", "price_delta": 0},
        headers=auth(mt),
    )
    assert res.status_code == 400
    res = client.post(
        f"/api/products/{pid}/model-slots/{part_id}/text-options",
        json={"label": "Invalide", "value": "#ff0000", "price_delta": 0},
        headers=auth(mt),
    )
    assert res.status_code == 400

    res = client.post(
        f"/api/products/{pid}/model-slots/{text_id}/text-options",
        json={"label": "Rouge", "value": "#ff0000", "price_delta": 200},
        headers=auth(mt),
    )
    assert res.status_code == 201, res.text
    red = res.json()
    assert red["is_default"] is True
    res = client.post(
        f"/api/products/{pid}/model-slots/{text_id}/text-options",
        json={"label": "Bleu", "value": "#0000ff", "price_delta": 0, "is_default": True},
        headers=auth(mt),
    )
    assert res.status_code == 201, res.text

    res = client.get(f"/api/products/{pid}", headers=auth(mt))
    slots = res.json()["model_slots"]
    assert len(slots) == 2
    part_options = next(s for s in slots if s["id"] == part_id)["options"]
    assert [opt["id"] for opt in part_options] == [option_a["id"], option_b["id"]]
    assert [opt["is_default"] for opt in part_options] == [False, True]

    res = client.delete(
        f"/api/products/{pid}/model-slots/{part_id}/options/{option_b['id']}",
        headers=auth(mt),
    )
    assert res.status_code == 200
    res = client.get(f"/api/products/{pid}/model-slots", headers=auth(mt))
    part_options = next(s for s in res.json() if s["id"] == part_id)["options"]
    assert len(part_options) == 1
    assert part_options[0]["id"] == option_a["id"]
    assert part_options[0]["is_default"] is True
    assert (config.MODELS_DIR / option_b_file).is_file()

    res = client.patch(
        f"/api/products/{pid}/model-slots/{part_id}/options/{option_a['id']}",
        json={"label": "Variante A+", "price_delta": 550},
        headers=auth(mt),
    )
    assert res.status_code == 200, res.text
    assert res.json()["label"] == "Variante A+"
    assert res.json()["price_delta"] == 550.0

    res = client.patch(
        f"/api/products/{pid}/model-slots/{part_id}",
        json={
            "label": "Tête interchangeable",
            "transform": {"position": [-1000, 0, 0]},
        },
        headers=auth(mt),
    )
    assert res.status_code == 400
    res = client.patch(
        f"/api/products/{pid}/model-slots/{part_id}",
        json={"label": "Tête interchangeable"},
        headers=auth(mt),
    )
    assert res.status_code == 200
    assert res.json()["label"] == "Tête interchangeable"

    res = client.get(f"/api/products/{pid}/model-slots", headers=auth(users["customer"]))
    assert res.status_code == 404
    res = client.get(f"/api/products/{pid}/model-slots", headers=auth(ot))
    assert res.status_code == 404

    res = client.patch(
        f"/api/products/{pid}", json={"is_published": True}, headers=auth(mt)
    )
    assert res.status_code == 200, res.text
    res = client.get(f"/api/products/{pid}", headers=auth(users["customer"]))
    assert res.status_code == 200
    assert len(res.json()["model_slots"]) == 2

    res = client.post(
        "/api/configurations",
        json={"product_id": pid, "nom": "Sans sélection 3D", "selections": {}},
    )
    assert res.status_code == 201, res.text
    default_config = res.json()
    assert default_config["total_price"] == 650.0
    assert len(default_config["selections"]) == 1
    default_entry = default_config["selections"][0]
    assert default_entry["slot_kind"] == "model"
    assert default_entry["slot_type"] == "part"
    assert default_entry["option_id"] == option_a["id"]
    assert default_entry["label"] == "Variante A+"
    assert default_entry["price_delta"] == 550.0
    assert default_entry["anchor_name"] == "Corps"
    assert default_entry["replace_node_name"] == "Plaque"
    assert default_entry["transform"]["rotation"] == [0.0, 90.0, 0.0]

    res = client.post(
        "/api/configurations",
        json={
            "product_id": pid,
            "nom": "Avec texte",
            "selections": {},
            "model_selections": {
                str(part_id): {"option_id": option_a["id"]},
                str(text_id): {"text": "  Bonjour  ", "option_id": red["id"]},
            },
        },
    )
    assert res.status_code == 201, res.text
    custom_config = res.json()
    assert custom_config["total_price"] == 850.0
    entries = custom_config["selections"]
    assert len(entries) == 2
    text_entry = next(e for e in entries if e["slot_type"] == "text")
    assert text_entry["slot_kind"] == "model"
    assert text_entry["text"] == "Bonjour"
    assert text_entry["color"] == "#ff0000"
    assert text_entry["option_id"] == red["id"]
    assert text_entry["max_length"] == 7
    assert text_entry["text_size"] == 0.3
    assert text_entry["text_depth"] == 0.05
    assert text_entry["anchor_name"] == "Bouton"
    assert text_entry["transform"]["position"] == [0.0, 0.2, -0.4]
    assert text_entry["price_delta"] == 200.0

    res = client.post(
        "/api/configurations",
        json={
            "product_id": pid,
            "model_selections": {str(text_id): {"text": "Trop long"}},
        },
    )
    assert res.status_code == 400
    res = client.post(
        "/api/configurations",
        json={
            "product_id": pid,
            "model_selections": {str(part_id): {"option_id": 999999}},
        },
    )
    assert res.status_code == 400
    res = client.post(
        "/api/configurations",
        json={
            "product_id": pid,
            "model_selections": {str(text_id): {"text": "   "}},
        },
    )
    assert res.status_code == 201
    assert all(e["slot_type"] != "text" for e in res.json()["selections"])

    res = client.get(f"/api/configurations/{custom_config['share_code']}")
    assert res.status_code == 200
    assert res.json()["total_price"] == 850.0
    assert len(res.json()["selections"]) == 2

    res = client.delete(f"/api/products/{pid}", headers=auth(mt))
    assert res.status_code == 200
    assert not (config.MODELS_DIR / option_a_file).exists()
    assert not (config.MODELS_DIR / option_b_file).exists()


def test_model_slot_requires_customizable_product(client, users):
    mt = users["merchant"]
    product = _create_product(client, mt, product_type="simple")
    res = client.post(
        f"/api/products/{product['id']}/model-slots",
        json={
            "slot_type": "part",
            "label": "Tête",
            "anchor_name": "Corps",
        },
        headers=auth(mt),
    )
    assert res.status_code == 400


def test_pdf_displays_model_selections(monkeypatch):
    seen = []

    def recording_paragraph(text, style, *args, **kwargs):
        seen.append(str(text))
        return ReportLabParagraph(text, style, *args, **kwargs)

    monkeypatch.setattr(order_pdf, "Paragraph", recording_paragraph)
    selections = [
        {
            "slot_kind": "model",
            "slot_type": "part",
            "slot_label": "Tête",
            "label": "Variante A",
            "price_delta": 550,
        },
        {
            "slot_kind": "model",
            "slot_type": "text",
            "slot_label": "Texte 3D",
            "label": "Rouge",
            "text": "Bonjour",
            "color": "#ff0000",
            "price_delta": 200,
        },
    ]
    row = {
        "id": 778,
        "created_at": "2026-01-15 10:00:00",
        "status": "pending",
        "merchant_nom": "Commerçant",
        "merchant_email": "merchant@test.fr",
        "customer_name": "Client",
        "customer_email": "client@test.fr",
        "product_nom": "Produit Éléments",
        "share_code": "PARTAGE3D",
        "selections_json": json.dumps(selections, ensure_ascii=False),
        "quantity": 1,
        "unit_price": 850,
        "subtotal": 850,
        "tva_rate": 20,
        "tva_amount": 170,
        "total_price": 1020,
        "payment_status": "unpaid",
        "message": "",
        "merchant_reply": "",
    }
    pdf = order_pdf.build_order_pdf(row, None)
    assert pdf.startswith(b"%PDF-")
    assert any("Pièce 3D : Variante A" in text for text in seen)
    assert any("Texte « Bonjour »" in text and "#ff0000" in text for text in seen)
