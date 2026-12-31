import json
import math
import secrets

from fastapi import APIRouter, Depends, HTTPException, Request

from .. import config
from ..database import get_db
from ..model_slots import resolve_model_selections
from ..rate_limit import client_ip, enforce_configuration_rate_limit
from ..schemas import ConfigIn
from ..security import get_current_user_optional

router = APIRouter(prefix="/configurations", tags=["configurations"])

DEFAULT_IMAGE_TRANSFORM = {
    "zoom": 1.0,
    "offset_x": 0.0,
    "offset_y": 0.0,
    "rotation": -90.0,
    "flip_x": False,
    "flip_y": False,
}

IMAGE_BLEND_MODES = (
    "normal",
    "multiply",
    "screen",
    "overlay",
    "darken",
    "lighten",
    "soft-light",
    "difference",
)


def _as_bool(value) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value != 0
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "oui", "on", "yes"}
    return False


def _normalize_image_transform(raw) -> dict:
    source = raw if isinstance(raw, dict) else {}

    def clamp_number(key: str, minimum: float, maximum: float) -> float:
        default = DEFAULT_IMAGE_TRANSFORM[key]
        try:
            value = float(source.get(key, default))
        except (TypeError, ValueError):
            return default
        if not math.isfinite(value):
            return default
        return round(min(max(value, minimum), maximum), 4)

    return {
        "zoom": clamp_number("zoom", 0.5, 6.0),
        "offset_x": clamp_number("offset_x", -0.5, 0.5),
        "offset_y": clamp_number("offset_y", -0.5, 0.5),
        "rotation": clamp_number("rotation", -180.0, 180.0),
        "flip_x": _as_bool(source.get("flip_x", False)),
        "flip_y": _as_bool(source.get("flip_y", False)),
    }


def _resolve_option(db, slot: dict, raw: dict):
    option = None
    option_id = raw.get("option_id")
    if option_id is not None:
        try:
            option_id = int(option_id)
        except (TypeError, ValueError):
            option_id = None
        if option_id is not None:
            option = db.execute(
                "SELECT * FROM slot_options WHERE id = ? AND slot_id = ?",
                (option_id, slot["id"]),
            ).fetchone()
            if option is None:
                raise HTTPException(
                    status_code=400,
                    detail=f"Option invalide pour la surface « {slot['label']} »",
                )
    if option is None:
        option = db.execute(
            "SELECT * FROM slot_options WHERE slot_id = ? "
            "ORDER BY is_default DESC, id ASC LIMIT 1",
            (slot["id"],),
        ).fetchone()
    return dict(option) if option else None


def _resolve_upload(db, product: dict, slot: dict, raw: dict):
    upload_id = raw.get("texture_upload_id")
    if upload_id is None:
        return None
    try:
        upload_id = int(upload_id)
    except (TypeError, ValueError):
        upload_id = None
    if upload_id is None:
        return None
    upload = db.execute(
        "SELECT * FROM texture_uploads WHERE id = ? AND product_id = ? AND slot_id = ?",
        (upload_id, product["id"], slot["id"]),
    ).fetchone()
    if upload is None:
        raise HTTPException(
            status_code=400,
            detail=f"Image invalide pour la surface « {slot['label']} »",
        )
    return dict(upload)


def _resolve_preset(db, product: dict, slot: dict, raw: dict):
    preset_id = raw.get("preset_image_id")
    if preset_id is None:
        return None
    try:
        preset_id = int(preset_id)
    except (TypeError, ValueError):
        preset_id = None
    preset = None
    if preset_id is not None:
        preset = db.execute(
            "SELECT * FROM preset_images "
            "WHERE id = ? AND product_id = ? AND material_name = ? AND is_active = 1",
            (preset_id, product["id"], slot["material_name"]),
        ).fetchone()
    if preset is None:
        raise HTTPException(
            status_code=400,
            detail=f"Image prédéfinie invalide pour la surface « {slot['label']} »",
        )
    return dict(preset)


def _normalize_opacity(raw) -> float:
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return 1.0
    if not math.isfinite(value):
        return 1.0
    return round(min(max(value, 0.0), 1.0), 4)


def _normalize_blend(raw) -> str:
    if not isinstance(raw, str):
        return "normal"
    value = raw.strip().lower()
    return value if value in IMAGE_BLEND_MODES else "normal"


def _resolve_image_layer(db, product: dict, slot: dict, raw_layer, index: int) -> dict:
    if not isinstance(raw_layer, dict):
        raise HTTPException(
            status_code=400,
            detail=f"Calque d'image invalide pour la surface « {slot['label']} »",
        )
    preset = None
    upload = None
    if raw_layer.get("preset_image_id") is not None:
        preset = _resolve_preset(db, product, slot, raw_layer)
    elif raw_layer.get("texture_upload_id") is not None:
        upload = _resolve_upload(db, product, slot, raw_layer)
    if preset is None and upload is None:
        raise HTTPException(
            status_code=400,
            detail=(
                f"Le calque n°{index + 1} doit contenir une image valide "
                f"pour la surface « {slot['label']} »"
            ),
        )
    if preset is not None:
        return {
            "source": "preset",
            "texture_upload_id": None,
            "preset_image_id": preset["id"],
            "url": f"/api/uploads/presets/{preset['filename']}",
            "label": preset["label"] or preset["original_name"],
            "transform": _normalize_image_transform(raw_layer.get("transform")),
            "opacity": _normalize_opacity(raw_layer.get("opacity", 1.0)),
            "blend": _normalize_blend(raw_layer.get("blend")),
        }
    return {
        "source": "upload",
        "texture_upload_id": upload["id"],
        "preset_image_id": None,
        "url": f"/api/uploads/textures/{upload['filename']}",
        "label": upload["original_name"],
        "transform": _normalize_image_transform(raw_layer.get("transform")),
        "opacity": _normalize_opacity(raw_layer.get("opacity", 1.0)),
        "blend": _normalize_blend(raw_layer.get("blend")),
    }


def _resolve_image_layers(db, product: dict, slot: dict, raw: dict) -> list[dict]:
    if "images" in raw and raw.get("images") is not None:
        raw_layers = raw.get("images")
        if not isinstance(raw_layers, list):
            raise HTTPException(
                status_code=400,
                detail=f"Liste de calques invalide pour la surface « {slot['label']} »",
            )
    else:
        raw_layers = []
        if raw.get("preset_image_id") is not None or raw.get("texture_upload_id") is not None:
            raw_layers = [
                {
                    "preset_image_id": raw.get("preset_image_id"),
                    "texture_upload_id": raw.get("texture_upload_id"),
                    "transform": raw.get("transform"),
                    "opacity": raw.get("opacity", 1.0),
                    "blend": raw.get("blend"),
                }
            ]
    if len(raw_layers) > config.MAX_IMAGE_LAYERS:
        raise HTTPException(
            status_code=400,
            detail=(
                f"Maximum {config.MAX_IMAGE_LAYERS} calques d'images par surface "
                f"pour « {slot['label']} »"
            ),
        )
    return [
        _resolve_image_layer(db, product, slot, raw_layer, index)
        for index, raw_layer in enumerate(raw_layers)
    ]


def _normalize_selection(db, product: dict, slots: list[dict], selections: dict) -> tuple[list[dict], float]:
    entries: list[dict] = []
    total = float(product["base_price"])
    for slot in slots:
        raw = selections.get(str(slot["id"])) or selections.get(slot["id"]) or {}
        if not isinstance(raw, dict):
            raw = {}
        if slot["slot_type"] in ("color", "finish"):
            option = _resolve_option(db, slot, raw)
            if option is None:
                continue
            delta = float(option["price_delta"])
            total += delta
            entries.append(
                {
                    "slot_id": slot["id"],
                    "material_name": slot["material_name"],
                    "slot_label": slot["label"],
                    "slot_type": slot["slot_type"],
                    "option_id": option["id"],
                    "label": option["label"],
                    "value": option["value"],
                    "price_delta": delta,
                }
            )
        else:
            layers = _resolve_image_layers(db, product, slot, raw)
            if layers:
                delta = float(slot["image_price_delta"])
                total += delta
                primary = layers[0]
                entries.append(
                    {
                        "slot_id": slot["id"],
                        "material_name": slot["material_name"],
                        "slot_label": slot["label"],
                        "slot_type": "image",
                        "texture_upload_id": primary["texture_upload_id"],
                        "preset_image_id": primary["preset_image_id"],
                        "url": primary["url"],
                        "label": primary["label"],
                        "opacity": primary["opacity"],
                        "blend": primary.get("blend", "normal"),
                        "images": layers,
                        "image_projection": slot.get("image_projection") or "auto",
                        "transform": primary["transform"],
                        "price_delta": delta,
                    }
                )
                continue
            option = _resolve_option(db, slot, raw)
            if option is not None:
                delta = float(option["price_delta"])
                total += delta
                entries.append(
                    {
                        "slot_id": slot["id"],
                        "material_name": slot["material_name"],
                        "slot_label": slot["label"],
                        "slot_type": "color",
                        "option_id": option["id"],
                        "label": option["label"],
                        "value": option["value"],
                        "price_delta": delta,
                    }
                )
                continue
            entries.append(
                {
                    "slot_id": slot["id"],
                    "material_name": slot["material_name"],
                    "slot_label": slot["label"],
                    "slot_type": "image",
                    "texture_upload_id": None,
                    "preset_image_id": None,
                    "url": None,
                    "label": None,
                    "images": [],
                    "image_projection": slot.get("image_projection") or "auto",
                    "price_delta": 0.0,
                }
            )
    return entries, round(total, 2)


@router.post("", status_code=201)
def create_configuration(
    payload: ConfigIn,
    request: Request,
    user: dict | None = Depends(get_current_user_optional),
):
    enforce_configuration_rate_limit(client_ip(request))
    with get_db() as db:
        row = db.execute(
            "SELECT p.*, u.nom AS merchant_nom FROM products p "
            "JOIN users u ON u.id = p.merchant_id WHERE p.id = ?",
            (payload.product_id,),
        ).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Produit introuvable")
        product = dict(row)
        is_owner = bool(user and user["id"] == product["merchant_id"])
        if not product["is_published"] and not is_owner:
            raise HTTPException(status_code=404, detail="Produit introuvable")
        if product.get("product_type") == "simple":
            raise HTTPException(
                status_code=400,
                detail="Ce produit simple se commande directement depuis sa fiche produit",
            )

        slots = [
            dict(r)
            for r in db.execute(
                "SELECT * FROM customization_slots WHERE product_id = ? ORDER BY position, id",
                (payload.product_id,),
            ).fetchall()
        ]
        entries, total = _normalize_selection(db, product, slots, payload.selections)
        model_entries, model_total = resolve_model_selections(
            db, product, payload.model_selections
        )
        entries.extend(model_entries)
        total = round(total + model_total, 2)

        share_code = secrets.token_urlsafe(8)
        while db.execute("SELECT 1 FROM configurations WHERE share_code = ?", (share_code,)).fetchone():
            share_code = secrets.token_urlsafe(8)

        nom = payload.nom.strip()[:120]
        cur = db.execute(
            "INSERT INTO configurations (share_code, product_id, user_id, nom, selections_json, total_price) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (
                share_code,
                product["id"],
                user["id"] if user else None,
                nom,
                json.dumps(entries, ensure_ascii=False),
                total,
            ),
        )
        config_id = cur.lastrowid

    return {
        "id": config_id,
        "share_code": share_code,
        "product_id": product["id"],
        "nom": nom,
        "selections": entries,
        "total_price": total,
    }


@router.get("/{share_code}")
def get_configuration(
    share_code: str, user: dict | None = Depends(get_current_user_optional)
):
    with get_db() as db:
        row = db.execute(
            "SELECT c.*, p.nom AS product_nom, p.description AS product_description, "
            "p.categorie AS product_categorie, p.base_price AS product_base_price, "
            "p.tva_rate AS product_tva_rate, p.stock_quantity AS product_stock_quantity, "
            "p.glb_filename AS product_glb, p.is_published AS product_published, "
            "p.product_type AS product_product_type, "
            "p.merchant_id AS product_merchant_id, u.nom AS merchant_nom "
            "FROM configurations c JOIN products p ON p.id = c.product_id "
            "JOIN users u ON u.id = p.merchant_id WHERE c.share_code = ?",
            (share_code,),
        ).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Configuration introuvable")
        row = dict(row)
        is_owner = bool(user and user["id"] == row["product_merchant_id"])
        if not row["product_published"] and not is_owner:
            raise HTTPException(status_code=404, detail="Configuration introuvable")
    return {
        "id": row["id"],
        "share_code": row["share_code"],
        "product_id": row["product_id"],
        "nom": row["nom"],
        "selections": json.loads(row["selections_json"]),
        "total_price": float(row["total_price"]),
        "created_at": row["created_at"],
        "product": {
            "id": row["product_id"],
            "nom": row["product_nom"],
            "description": row["product_description"],
            "categorie": row["product_categorie"],
            "product_type": row["product_product_type"] or "customizable",
            "base_price": float(row["product_base_price"]),
            "tva_rate": float(row["product_tva_rate"] or 0),
            "stock_quantity": (
                int(row["product_stock_quantity"])
                if row["product_stock_quantity"] is not None
                else None
            ),
            "in_stock": (
                row["product_stock_quantity"] is None or row["product_stock_quantity"] > 0
            ),
            "merchant_nom": row["merchant_nom"],
            "model_url": (
                f"/api/models/{row['product_glb']}" if row["product_glb"] else None
            ),
        },
    }
