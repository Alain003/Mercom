import json
import math

from fastapi import HTTPException

DEFAULT_TRANSFORM = {
    "position": [0.0, 0.0, 0.0],
    "rotation": [0.0, 0.0, 0.0],
    "scale": [1.0, 1.0, 1.0],
}

TRANSFORM_LIMITS = {
    "position": (-100.0, 100.0),
    "rotation": (-360.0, 360.0),
    "scale": (0.001, 100.0),
}


def normalize_transform(raw) -> dict:
    if hasattr(raw, "model_dump"):
        raw = raw.model_dump()
    source = raw if isinstance(raw, dict) else {}
    result = {}
    for key, limits in TRANSFORM_LIMITS.items():
        minimum, maximum = limits
        value = source.get(key, DEFAULT_TRANSFORM[key])
        if not isinstance(value, (list, tuple)) or len(value) != 3:
            raise HTTPException(
                status_code=400,
                detail=f"Transformation 3D invalide pour « {key} » (3 valeurs attendues)",
            )
        numbers = []
        for item in value:
            if isinstance(item, bool):
                raise HTTPException(
                    status_code=400,
                    detail=f"Transformation 3D invalide pour « {key} »",
                )
            try:
                number = float(item)
            except (TypeError, ValueError):
                raise HTTPException(
                    status_code=400,
                    detail=f"Transformation 3D invalide pour « {key} »",
                )
            if not math.isfinite(number) or number < minimum or number > maximum:
                raise HTTPException(
                    status_code=400,
                    detail=(
                        f"Transformation 3D hors limites pour « {key} » "
                        f"({minimum:g} à {maximum:g})"
                    ),
                )
            numbers.append(round(number, 4))
        result[key] = numbers
    return result


def load_transform(raw) -> dict:
    data = raw
    if isinstance(raw, str):
        try:
            data = json.loads(raw)
        except (TypeError, ValueError):
            data = {}
    try:
        return normalize_transform(data)
    except HTTPException:
        return {
            key: list(value) for key, value in DEFAULT_TRANSFORM.items()
        }


def transform_to_json(raw) -> str:
    return json.dumps(normalize_transform(raw), separators=(",", ":"))


def serialize_option(row) -> dict:
    row = dict(row)
    return {
        "id": row["id"],
        "slot_id": row["slot_id"],
        "label": row["label"],
        "value": row["value"],
        "url": (
            f"/api/models/{row['glb_filename']}" if row.get("glb_filename") else None
        ),
        "original_name": row.get("original_name") or "",
        "size": int(row.get("size") or 0),
        "price_delta": float(row.get("price_delta") or 0),
        "is_default": bool(row.get("is_default")),
        "is_active": bool(row.get("is_active", 1)),
        "position": int(row.get("position") or 0),
        "created_at": row.get("created_at") or "",
    }


def get_model_slots(db, product_id: int, include_inactive: bool = False) -> list[dict]:
    slots = [
        dict(row)
        for row in db.execute(
            "SELECT * FROM model_slots WHERE product_id = ? ORDER BY position, id",
            (product_id,),
        ).fetchall()
    ]
    if not slots:
        return []
    ids = [slot["id"] for slot in slots]
    placeholders = ",".join("?" * len(ids))
    query = f"SELECT * FROM model_slot_options WHERE slot_id IN ({placeholders})"
    if not include_inactive:
        query += " AND is_active = 1"
    query += " ORDER BY position, id"
    options = db.execute(query, ids).fetchall()
    by_slot: dict[int, list[dict]] = {}
    for option in options:
        by_slot.setdefault(option["slot_id"], []).append(serialize_option(option))
    for slot in slots:
        slot["transform"] = load_transform(slot.pop("transform_json", None))
        slot["position"] = int(slot["position"])
        slot["max_length"] = int(slot["max_length"])
        slot["text_size"] = float(slot["text_size"])
        slot["text_depth"] = float(slot["text_depth"])
        slot["options"] = by_slot.get(slot["id"], [])
    return slots


def _resolve_option(slot: dict, raw: dict, kind_label: str) -> dict:
    options = slot.get("options") or []
    if not options:
        raise HTTPException(
            status_code=400,
            detail=f"Aucune option disponible pour « {slot['label']} »",
        )
    raw_id = raw.get("option_id")
    if raw_id is None or raw_id == "":
        return next((opt for opt in options if opt["is_default"]), options[0])
    option_id = None
    if not isinstance(raw_id, bool):
        try:
            option_id = int(raw_id)
        except (TypeError, ValueError):
            option_id = None
    chosen = next((opt for opt in options if opt["id"] == option_id), None)
    if chosen is None:
        raise HTTPException(
            status_code=400,
            detail=f"{kind_label} invalide pour « {slot['label']} »",
        )
    return chosen


def resolve_model_selections(db, product: dict, raw_selections) -> tuple[list[dict], float]:
    selections = raw_selections if isinstance(raw_selections, dict) else {}
    entries: list[dict] = []
    total = 0.0
    for slot in get_model_slots(db, product["id"]):
        raw = selections.get(str(slot["id"]))
        if raw is None:
            raw = selections.get(slot["id"])
        if not isinstance(raw, dict):
            raw = {}
        base_entry = {
            "slot_id": slot["id"],
            "slot_kind": "model",
            "slot_type": slot["slot_type"],
            "slot_label": slot["label"],
            "anchor_name": slot["anchor_name"],
            "replace_node_name": slot.get("replace_node_name") or "",
            "transform": slot["transform"],
        }
        if slot["slot_type"] == "part":
            if not slot["options"]:
                continue
            option = _resolve_option(slot, raw, "Pièce 3D")
            delta = float(option["price_delta"])
            total += delta
            entries.append(
                {
                    **base_entry,
                    "option_id": option["id"],
                    "label": option["label"],
                    "url": option["url"],
                    "price_delta": delta,
                }
            )
            continue
        raw_text = raw.get("text", "")
        if raw_text is None:
            raw_text = ""
        if not isinstance(raw_text, str):
            raise HTTPException(
                status_code=400,
                detail=f"Texte 3D invalide pour « {slot['label']} »",
            )
        text = raw_text.strip()
        if not text:
            continue
        max_length = int(slot["max_length"])
        if len(text) > max_length:
            raise HTTPException(
                status_code=400,
                detail=(
                    f"Texte 3D trop long pour « {slot['label']} » "
                    f"({max_length} caractères maximum)"
                ),
            )
        if not slot["options"]:
            raise HTTPException(
                status_code=400,
                detail=f"Aucune couleur de texte disponible pour « {slot['label']} »",
            )
        option = _resolve_option(slot, raw, "Couleur de texte")
        delta = float(option["price_delta"])
        total += delta
        entries.append(
            {
                **base_entry,
                "option_id": option["id"],
                "label": option["label"],
                "value": option["value"],
                "color": option["value"],
                "text": text,
                "max_length": max_length,
                "text_size": float(slot["text_size"]),
                "text_depth": float(slot["text_depth"]),
                "price_delta": delta,
            }
        )
    return entries, round(total, 2)
