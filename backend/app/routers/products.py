import math
import re
import uuid
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile

from .. import config
from ..database import get_db
from ..glb import (
    GLBError,
    list_materials,
    list_materials_from_file,
    list_nodes,
    list_nodes_from_file,
)
from ..model_slots import (
    get_model_slots,
    serialize_option,
    transform_to_json,
)
from ..schemas import (
    CustomizationIn,
    ModelOptionUpdate,
    ModelSlotIn,
    ModelSlotUpdate,
    ProductIn,
    ProductUpdate,
    TextOptionIn,
)
from ..security import get_current_user_optional, require_merchant
from .uploads import validate_image_bytes, validate_video_bytes

router = APIRouter(prefix="/products", tags=["products"])

HEX_RE = re.compile(r"^#[0-9a-fA-F]{6}$")

PRODUCT_SELECT = (
    "SELECT p.*, u.nom AS merchant_nom, "
    "(SELECT pm.filename FROM product_media pm WHERE pm.product_id = p.id "
    "ORDER BY pm.is_thumbnail DESC, pm.position, pm.id LIMIT 1) AS media_thumbnail_filename, "
    "(SELECT pm.kind FROM product_media pm WHERE pm.product_id = p.id "
    "ORDER BY pm.is_thumbnail DESC, pm.position, pm.id LIMIT 1) AS media_thumbnail_kind, "
    "(SELECT COUNT(*) FROM product_media pm WHERE pm.product_id = p.id) AS media_count, "
    "(SELECT COUNT(*) FROM customization_slots cs WHERE cs.product_id = p.id) AS slots_count, "
    "(SELECT COUNT(*) FROM orders o JOIN configurations c ON c.id = o.configuration_id "
    "WHERE c.product_id = p.id AND o.status = 'pending') AS pending_orders "
    "FROM products p JOIN users u ON u.id = p.merchant_id "
)


def _product_base(row: dict) -> dict:
    product_type = row.get("product_type") or "customizable"
    media_thumbnail_filename = row.get("media_thumbnail_filename")
    own_thumbnail_filename = (row.get("thumbnail_filename") or "").strip()
    if product_type == "simple":
        thumbnail_url = (
            f"/api/uploads/media/{media_thumbnail_filename}"
            if media_thumbnail_filename
            else None
        )
        thumbnail_kind = row.get("media_thumbnail_kind") if media_thumbnail_filename else None
    else:
        thumbnail_url = (
            f"/api/uploads/thumbnails/{own_thumbnail_filename}"
            if own_thumbnail_filename
            else None
        )
        thumbnail_kind = "image" if own_thumbnail_filename else None
    return {
        "id": row["id"],
        "merchant_id": row["merchant_id"],
        "nom": row["nom"],
        "description": row["description"],
        "categorie": row["categorie"],
        "product_type": product_type,
        "base_price": float(row["base_price"]),
        "tva_rate": float(row.get("tva_rate") or 0),
        "stock_quantity": (
            int(row["stock_quantity"]) if row.get("stock_quantity") is not None else None
        ),
        "is_published": bool(row["is_published"]),
        "has_model": bool(row["glb_filename"]),
        "model_url": f"/api/models/{row['glb_filename']}" if row["glb_filename"] else None,
        "has_media": bool(media_thumbnail_filename),
        "media_count": int(row.get("media_count") or 0),
        "thumbnail_url": thumbnail_url,
        "thumbnail_kind": thumbnail_kind,
        "merchant_nom": row.get("merchant_nom", ""),
        "created_at": row["created_at"],
    }


def _serialize_media(row) -> dict:
    row = dict(row)
    return {
        "id": row["id"],
        "product_id": row["product_id"],
        "kind": row["kind"],
        "url": f"/api/uploads/media/{row['filename']}",
        "filename": row["filename"],
        "original_name": row["original_name"],
        "content_type": row["content_type"],
        "size": row["size"],
        "position": row["position"],
        "is_thumbnail": bool(row["is_thumbnail"]),
        "created_at": row["created_at"],
    }


def _get_media(db, product_id: int) -> list[dict]:
    rows = db.execute(
        "SELECT * FROM product_media WHERE product_id = ? ORDER BY position, id",
        (product_id,),
    ).fetchall()
    return [_serialize_media(r) for r in rows]


def _require_simple(product: dict) -> None:
    if product.get("product_type") != "simple":
        raise HTTPException(
            status_code=400,
            detail="Les médias sont réservés aux produits simples",
        )


def _require_customizable(product: dict) -> None:
    if product.get("product_type") == "simple":
        raise HTTPException(
            status_code=400,
            detail="Ce produit est un produit simple, non personnalisable",
        )


def _serialize_preset(row) -> dict:
    row = dict(row)
    return {
        "id": row["id"],
        "product_id": row["product_id"],
        "material_name": row["material_name"],
        "label": row["label"],
        "url": f"/api/uploads/presets/{row['filename']}",
        "filename": row["filename"],
        "content_type": row["content_type"],
        "size": row["size"],
        "created_at": row["created_at"],
    }


def _get_presets(db, product_id: int, material_name: str | None = None) -> list[dict]:
    query = "SELECT * FROM preset_images WHERE product_id = ? AND is_active = 1"
    params: list = [product_id]
    if material_name is not None:
        query += " AND material_name = ?"
        params.append(material_name)
    query += " ORDER BY id"
    return [_serialize_preset(r) for r in db.execute(query, params).fetchall()]


def _get_slots(db, product_id: int) -> list[dict]:
    slots = [
        dict(r)
        for r in db.execute(
            "SELECT * FROM customization_slots WHERE product_id = ? ORDER BY position, id",
            (product_id,),
        ).fetchall()
    ]
    if not slots:
        return []
    ids = [s["id"] for s in slots]
    placeholders = ",".join("?" * len(ids))
    options = db.execute(
        f"SELECT * FROM slot_options WHERE slot_id IN ({placeholders}) ORDER BY id", ids
    ).fetchall()
    by_slot: dict[int, list[dict]] = {}
    for opt in options:
        opt = dict(opt)
        opt["price_delta"] = float(opt["price_delta"])
        opt["is_default"] = bool(opt["is_default"])
        by_slot.setdefault(opt["slot_id"], []).append(opt)
    presets_by_material: dict[str, list[dict]] = {}
    for preset in _get_presets(db, product_id):
        presets_by_material.setdefault(preset["material_name"], []).append(preset)
    for slot in slots:
        slot["options"] = by_slot.get(slot["id"], [])
        slot["allow_image"] = bool(slot["allow_image"])
        slot["image_price_delta"] = float(slot["image_price_delta"])
        slot["preset_images"] = presets_by_material.get(slot["material_name"], [])
    return slots


def _get_owned_product(db, product_id: int, merchant_id: int) -> dict:
    row = db.execute("SELECT * FROM products WHERE id = ?", (product_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Produit introuvable")
    product = dict(row)
    if product["merchant_id"] != merchant_id:
        raise HTTPException(status_code=403, detail="Ce produit ne vous appartient pas")
    return product


def _get_owned_model_slot(db, product_id: int, slot_id: int) -> dict:
    row = db.execute(
        "SELECT * FROM model_slots WHERE id = ? AND product_id = ?",
        (slot_id, product_id),
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Emplacement 3D introuvable")
    return dict(row)


def _validate_model_slot_nodes(
    product: dict, anchor_name: str, replace_node_name: str
) -> tuple[str, str]:
    if not product.get("glb_filename"):
        raise HTTPException(status_code=400, detail="Importez d'abord un modèle .glb")
    path = config.MODELS_DIR / product["glb_filename"]
    try:
        nodes = list_nodes_from_file(path)
    except (OSError, GLBError):
        raise HTTPException(status_code=400, detail="Impossible de lire le modèle 3D importé")
    names = {node["name"] for node in nodes}
    anchor = anchor_name.strip()
    if not anchor:
        raise HTTPException(status_code=400, detail="Le nom de l'ancre est requis")
    if anchor not in names:
        raise HTTPException(
            status_code=400,
            detail=f"L'ancre « {anchor} » n'existe pas dans le modèle 3D",
        )
    replace = replace_node_name.strip()
    if replace:
        if replace == anchor:
            raise HTTPException(
                status_code=400,
                detail="Le nœud à remplacer doit être différent de l'ancre",
            )
        if replace not in names:
            raise HTTPException(
                status_code=400,
                detail=f"Le nœud à remplacer « {replace} » n'existe pas dans le modèle 3D",
            )
    return anchor, replace


def _require_model_label(value: str, fallback: str = "") -> str:
    label = value.strip()
    if not label:
        label = fallback.strip()
    if not label:
        raise HTTPException(status_code=400, detail="Le libellé est requis")
    if len(label) > 80:
        raise HTTPException(
            status_code=400, detail="Libellé trop long (80 caractères maximum)"
        )
    return label


def _validate_text_settings(max_length: int) -> int:
    if max_length > config.MAX_MODEL_TEXT_LENGTH:
        raise HTTPException(
            status_code=400,
            detail=(
                "Longueur de texte trop élevée "
                f"({config.MAX_MODEL_TEXT_LENGTH} caractères maximum)"
            ),
        )
    return max_length


def _promote_default_model_option(db, slot_id: int) -> None:
    row = db.execute(
        "SELECT id FROM model_slot_options WHERE slot_id = ? AND is_active = 1 "
        "ORDER BY position, id LIMIT 1",
        (slot_id,),
    ).fetchone()
    if row is not None:
        db.execute(
            "UPDATE model_slot_options SET is_default = 1 WHERE id = ?", (row["id"],)
        )


def _model_slot_by_id(db, product_id: int, slot_id: int) -> dict:
    slots = get_model_slots(db, product_id)
    for slot in slots:
        if slot["id"] == slot_id:
            return slot
    raise HTTPException(status_code=404, detail="Emplacement 3D introuvable")


@router.get("")
def list_products(q: str = "", categorie: str = ""):
    query = q.strip().lower()
    category = categorie.strip().lower()
    items = []
    with get_db() as db:
        rows = db.execute(
            PRODUCT_SELECT
            + "WHERE p.is_published = 1 ORDER BY p.created_at DESC, p.id DESC"
        ).fetchall()
        for row in rows:
            row = dict(row)
            if query and query not in f"{row['nom']} {row['description']} {row['categorie']}".lower():
                continue
            if category and row["categorie"].lower() != category:
                continue
            data = _product_base(row)
            data["has_slots"] = bool(row["slots_count"])
            items.append(data)
    return items


@router.get("/mine")
def list_my_products(user: dict = Depends(require_merchant)):
    with get_db() as db:
        rows = db.execute(
            PRODUCT_SELECT + "WHERE p.merchant_id = ? ORDER BY p.created_at DESC, p.id DESC",
            (user["id"],),
        ).fetchall()
        items = []
        for row in rows:
            row = dict(row)
            data = _product_base(row)
            data["slots_count"] = row["slots_count"]
            data["has_slots"] = bool(row["slots_count"])
            data["pending_orders"] = row["pending_orders"]
            items.append(data)
    return items


@router.post("", status_code=201)
def create_product(payload: ProductIn, user: dict = Depends(require_merchant)):
    nom = payload.nom.strip()
    if not nom:
        raise HTTPException(status_code=400, detail="Le nom du produit est requis")
    with get_db() as db:
        cur = db.execute(
            "INSERT INTO products "
            "(merchant_id, nom, description, categorie, base_price, tva_rate, stock_quantity, "
            "product_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (
                user["id"],
                nom,
                payload.description.strip(),
                payload.categorie.strip(),
                payload.base_price,
                payload.tva_rate,
                payload.stock_quantity,
                payload.product_type,
            ),
        )
        row = db.execute(PRODUCT_SELECT + "WHERE p.id = ?", (cur.lastrowid,)).fetchone()
    data = _product_base(dict(row))
    data["slots"] = []
    data["media"] = []
    data["model_slots"] = []
    return data


@router.get("/{product_id}")
def get_product(product_id: int, user: dict | None = Depends(get_current_user_optional)):
    with get_db() as db:
        row = db.execute(PRODUCT_SELECT + "WHERE p.id = ?", (product_id,)).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Produit introuvable")
        row = dict(row)
        is_owner = bool(user and user["id"] == row["merchant_id"])
        if not row["is_published"] and not is_owner:
            raise HTTPException(status_code=404, detail="Produit introuvable")
        data = _product_base(row)
        data["slots"] = _get_slots(db, product_id)
        data["media"] = _get_media(db, product_id)
        data["model_slots"] = get_model_slots(db, product_id)
    return data


@router.get("/{product_id}/presets")
def list_product_presets(
    product_id: int, user: dict | None = Depends(get_current_user_optional)
):
    with get_db() as db:
        row = db.execute(
            "SELECT id, merchant_id, is_published FROM products WHERE id = ?", (product_id,)
        ).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Produit introuvable")
        is_owner = bool(user and user["id"] == row["merchant_id"])
        if not row["is_published"] and not is_owner:
            raise HTTPException(status_code=404, detail="Produit introuvable")
        presets = _get_presets(db, product_id)
    return presets


@router.post("/{product_id}/presets", status_code=201)
async def upload_product_preset(
    product_id: int,
    material_name: str = Form(...),
    label: str = Form(""),
    file: UploadFile = File(...),
    user: dict = Depends(require_merchant),
):
    with get_db() as db:
        product = _get_owned_product(db, product_id, user["id"])
    _require_customizable(product)
    material = material_name.strip()
    if not material:
        raise HTTPException(status_code=400, detail="Matériau requis")
    if not product["glb_filename"]:
        raise HTTPException(status_code=400, detail="Importez d'abord un modèle .glb")
    try:
        materials = {
            m["name"]
            for m in list_materials_from_file(config.MODELS_DIR / product["glb_filename"])
        }
    except (OSError, GLBError):
        raise HTTPException(status_code=400, detail="Impossible de lire le modèle 3D importé")
    if material not in materials:
        raise HTTPException(
            status_code=400,
            detail=f"Le matériau « {material} » n'existe pas dans le modèle",
        )
    with get_db() as db:
        slot = db.execute(
            "SELECT slot_type FROM customization_slots WHERE product_id = ? AND material_name = ?",
            (product_id, material),
        ).fetchone()
    if slot is None or slot["slot_type"] != "image":
        raise HTTPException(
            status_code=400,
            detail=(
                f"La surface « {material} » doit être de type « Image client » "
                "pour proposer des images prédéfinies"
            ),
        )

    data = await file.read(config.MAX_IMAGE_SIZE + 1)
    if len(data) > config.MAX_IMAGE_SIZE:
        raise HTTPException(status_code=413, detail="Image trop volumineuse (5 Mo maximum)")
    if not data:
        raise HTTPException(status_code=400, detail="Fichier vide")
    ext, content_type = validate_image_bytes(data)

    original_name = (file.filename or "image")[:120]
    explicit_label = label.strip()
    if explicit_label:
        text_label = explicit_label
        if len(text_label) > 80:
            raise HTTPException(
                status_code=400, detail="Libellé trop long (80 caractères maximum)"
            )
    else:
        text_label = (Path(original_name).stem.strip() or "Image prédéfinie")[:80]

    filename = f"{uuid.uuid4().hex}.{ext}"
    config.PRESETS_DIR.mkdir(parents=True, exist_ok=True)
    path = config.PRESETS_DIR / filename
    path.write_bytes(data)
    try:
        with get_db() as db:
            cur = db.execute(
                "INSERT INTO preset_images "
                "(product_id, material_name, label, filename, original_name, content_type, size) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (product_id, material, text_label, filename, original_name, content_type, len(data)),
            )
            row = db.execute(
                "SELECT * FROM preset_images WHERE id = ?", (cur.lastrowid,)
            ).fetchone()
    except Exception:
        path.unlink(missing_ok=True)
        raise
    return _serialize_preset(row)


@router.delete("/{product_id}/presets/{preset_id}")
def delete_product_preset(
    product_id: int, preset_id: int, user: dict = Depends(require_merchant)
):
    with get_db() as db:
        _get_owned_product(db, product_id, user["id"])
        row = db.execute(
            "SELECT id FROM preset_images WHERE id = ? AND product_id = ?",
            (preset_id, product_id),
        ).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Image prédéfinie introuvable")
        db.execute("UPDATE preset_images SET is_active = 0 WHERE id = ?", (preset_id,))
    return {"ok": True}


@router.post("/{product_id}/media", status_code=201)
async def upload_product_media(
    product_id: int,
    file: UploadFile = File(...),
    user: dict = Depends(require_merchant),
):
    with get_db() as db:
        product = _get_owned_product(db, product_id, user["id"])
        _require_simple(product)
        count = db.execute(
            "SELECT COUNT(*) FROM product_media WHERE product_id = ?", (product_id,)
        ).fetchone()[0]
        if count >= config.MAX_PRODUCT_MEDIA:
            raise HTTPException(
                status_code=400,
                detail=f"Nombre maximum de médias atteint ({config.MAX_PRODUCT_MEDIA})",
            )

    max_size = max(config.MAX_IMAGE_SIZE, config.MAX_VIDEO_SIZE)
    data = await file.read(max_size + 1)
    if len(data) > max_size:
        raise HTTPException(status_code=413, detail="Fichier trop volumineux")
    if not data:
        raise HTTPException(status_code=400, detail="Fichier vide")

    is_video = (len(data) >= 8 and data[4:8] == b"ftyp") or data[:4] == b"\x1a\x45\xdf\xa3"
    if is_video:
        if len(data) > config.MAX_VIDEO_SIZE:
            raise HTTPException(
                status_code=413, detail="Vidéo trop volumineuse (30 Mo maximum)"
            )
        ext, content_type = validate_video_bytes(data)
        kind = "video"
    else:
        if len(data) > config.MAX_IMAGE_SIZE:
            raise HTTPException(
                status_code=413, detail="Image trop volumineuse (5 Mo maximum)"
            )
        ext, content_type = validate_image_bytes(data)
        kind = "image"

    original_name = (file.filename or kind)[:120]
    filename = f"{uuid.uuid4().hex}.{ext}"
    config.MEDIA_DIR.mkdir(parents=True, exist_ok=True)
    path = config.MEDIA_DIR / filename
    path.write_bytes(data)
    try:
        with get_db() as db:
            product = _get_owned_product(db, product_id, user["id"])
            _require_simple(product)
            existing = db.execute(
                "SELECT COUNT(*) FROM product_media WHERE product_id = ?", (product_id,)
            ).fetchone()[0]
            if existing >= config.MAX_PRODUCT_MEDIA:
                raise HTTPException(
                    status_code=400,
                    detail=f"Nombre maximum de médias atteint ({config.MAX_PRODUCT_MEDIA})",
                )
            has_thumbnail = db.execute(
                "SELECT 1 FROM product_media WHERE product_id = ? AND is_thumbnail = 1",
                (product_id,),
            ).fetchone()
            position = db.execute(
                "SELECT COALESCE(MAX(position), -1) + 1 FROM product_media WHERE product_id = ?",
                (product_id,),
            ).fetchone()[0]
            cur = db.execute(
                "INSERT INTO product_media "
                "(product_id, kind, filename, original_name, content_type, size, position, "
                "is_thumbnail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    product_id,
                    kind,
                    filename,
                    original_name,
                    content_type,
                    len(data),
                    position,
                    0 if has_thumbnail else 1,
                ),
            )
            row = db.execute(
                "SELECT * FROM product_media WHERE id = ?", (cur.lastrowid,)
            ).fetchone()
    except Exception:
        path.unlink(missing_ok=True)
        raise
    return _serialize_media(row)


@router.post("/{product_id}/media/{media_id}/thumbnail")
def set_product_media_thumbnail(
    product_id: int, media_id: int, user: dict = Depends(require_merchant)
):
    with get_db() as db:
        product = _get_owned_product(db, product_id, user["id"])
        _require_simple(product)
        row = db.execute(
            "SELECT * FROM product_media WHERE id = ? AND product_id = ?",
            (media_id, product_id),
        ).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Média introuvable")
        db.execute(
            "UPDATE product_media SET is_thumbnail = 0 WHERE product_id = ?", (product_id,)
        )
        db.execute(
            "UPDATE product_media SET is_thumbnail = 1 WHERE id = ?", (media_id,)
        )
        row = db.execute(
            "SELECT * FROM product_media WHERE id = ?", (media_id,)
        ).fetchone()
    return _serialize_media(row)


@router.post("/{product_id}/thumbnail")
async def upload_product_thumbnail(
    product_id: int,
    file: UploadFile = File(...),
    user: dict = Depends(require_merchant),
):
    with get_db() as db:
        product = _get_owned_product(db, product_id, user["id"])
        _require_customizable(product)

    data = await file.read(config.MAX_IMAGE_SIZE + 1)
    if len(data) > config.MAX_IMAGE_SIZE:
        raise HTTPException(status_code=413, detail="Image trop volumineuse (5 Mo maximum)")
    if not data:
        raise HTTPException(status_code=400, detail="Fichier vide")
    ext, _content_type = validate_image_bytes(data)
    if ext not in ("png", "webp"):
        raise HTTPException(
            status_code=415, detail="Format d'image non supporté (PNG ou WebP)"
        )

    filename = f"{uuid.uuid4().hex}.{ext}"
    config.THUMBNAILS_DIR.mkdir(parents=True, exist_ok=True)
    path = config.THUMBNAILS_DIR / filename
    try:
        path.write_bytes(data)
    except OSError:
        raise HTTPException(status_code=500, detail="Impossible d'enregistrer la miniature")

    old_filename = ""
    try:
        with get_db() as db:
            product = _get_owned_product(db, product_id, user["id"])
            _require_customizable(product)
            old_filename = (product.get("thumbnail_filename") or "").strip()
            db.execute(
                "UPDATE products SET thumbnail_filename = ? WHERE id = ?",
                (filename, product_id),
            )
    except Exception:
        path.unlink(missing_ok=True)
        raise

    if old_filename and old_filename != filename:
        try:
            (config.THUMBNAILS_DIR / old_filename).unlink(missing_ok=True)
        except OSError:
            pass
    return {
        "thumbnail_url": f"/api/uploads/thumbnails/{filename}",
        "thumbnail_kind": "image",
    }


@router.delete("/{product_id}/media/{media_id}")
def delete_product_media(
    product_id: int, media_id: int, user: dict = Depends(require_merchant)
):
    filename = None
    unpublished = False
    with get_db() as db:
        product = _get_owned_product(db, product_id, user["id"])
        _require_simple(product)
        row = db.execute(
            "SELECT * FROM product_media WHERE id = ? AND product_id = ?",
            (media_id, product_id),
        ).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Média introuvable")
        filename = row["filename"]
        was_thumbnail = bool(row["is_thumbnail"])
        db.execute("DELETE FROM product_media WHERE id = ?", (media_id,))
        remaining = db.execute(
            "SELECT id FROM product_media WHERE product_id = ? ORDER BY position, id",
            (product_id,),
        ).fetchall()
        if was_thumbnail and remaining:
            db.execute(
                "UPDATE product_media SET is_thumbnail = 1 WHERE id = ?",
                (remaining[0]["id"],),
            )
        if not remaining and product["is_published"]:
            db.execute("UPDATE products SET is_published = 0 WHERE id = ?", (product_id,))
            unpublished = True
    if filename:
        try:
            (config.MEDIA_DIR / filename).unlink(missing_ok=True)
        except OSError:
            pass
    return {"ok": True, "unpublished": unpublished}


@router.patch("/{product_id}")
def update_product(
    product_id: int, payload: ProductUpdate, user: dict = Depends(require_merchant)
):
    with get_db() as db:
        product = _get_owned_product(db, product_id, user["id"])
        fields = payload.model_dump(exclude_unset=True)
        updates: list[str] = []
        values: list = []
        for key in ("nom", "description", "categorie", "base_price", "tva_rate"):
            if key in fields and fields[key] is not None:
                value = fields[key]
                if key == "nom":
                    value = value.strip()
                    if not value:
                        raise HTTPException(status_code=400, detail="Le nom ne peut pas être vide")
                if key in ("description", "categorie"):
                    value = value.strip()
                updates.append(f"{key} = ?")
                values.append(value)
        if "stock_quantity" in fields:
            updates.append("stock_quantity = ?")
            values.append(fields["stock_quantity"])
        if "is_published" in fields and fields["is_published"] is not None:
            if fields["is_published"]:
                if product["product_type"] == "simple":
                    media_count = db.execute(
                        "SELECT COUNT(*) FROM product_media WHERE product_id = ?",
                        (product_id,),
                    ).fetchone()[0]
                    if not media_count:
                        raise HTTPException(
                            status_code=400,
                            detail=(
                                "Ajoutez au moins une image ou une vidéo avant de publier "
                                "ce produit"
                            ),
                        )
                elif not product["glb_filename"]:
                    raise HTTPException(
                        status_code=400,
                        detail="Importez d'abord un modèle .glb avant de publier le produit",
                    )
            updates.append("is_published = ?")
            values.append(1 if fields["is_published"] else 0)
        if updates:
            values.append(product_id)
            db.execute(f"UPDATE products SET {', '.join(updates)} WHERE id = ?", values)
        row = db.execute(PRODUCT_SELECT + "WHERE p.id = ?", (product_id,)).fetchone()
        data = _product_base(dict(row))
        data["slots"] = _get_slots(db, product_id)
        data["media"] = _get_media(db, product_id)
        data["model_slots"] = get_model_slots(db, product_id)
    return data


@router.delete("/{product_id}")
def delete_product(product_id: int, user: dict = Depends(require_merchant)):
    with get_db() as db:
        product = _get_owned_product(db, product_id, user["id"])
        textures = [
            r["filename"]
            for r in db.execute(
                "SELECT filename FROM texture_uploads WHERE product_id = ?", (product_id,)
            ).fetchall()
        ]
        previews = [
            r["preview_filename"]
            for r in db.execute(
                "SELECT o.preview_filename FROM orders o "
                "JOIN configurations c ON c.id = o.configuration_id "
                "WHERE c.product_id = ? AND o.preview_filename IS NOT NULL",
                (product_id,),
            ).fetchall()
        ]
        presets = [
            r["filename"]
            for r in db.execute(
                "SELECT filename FROM preset_images WHERE product_id = ?", (product_id,)
            ).fetchall()
        ]
        media = [
            r["filename"]
            for r in db.execute(
                "SELECT filename FROM product_media WHERE product_id = ?", (product_id,)
            ).fetchall()
        ]
        model_part_files = [
            r["glb_filename"]
            for r in db.execute(
                "SELECT o.glb_filename FROM model_slot_options o "
                "JOIN model_slots s ON s.id = o.slot_id "
                "WHERE s.product_id = ? AND o.glb_filename != ''",
                (product_id,),
            ).fetchall()
        ]
        db.execute("DELETE FROM products WHERE id = ?", (product_id,))
    for name in media:
        try:
            (config.MEDIA_DIR / name).unlink(missing_ok=True)
        except OSError:
            pass
    for name in textures:
        try:
            (config.TEXTURES_DIR / name).unlink(missing_ok=True)
        except OSError:
            pass
    for name in presets:
        try:
            (config.PRESETS_DIR / name).unlink(missing_ok=True)
        except OSError:
            pass
    for name in previews:
        try:
            (config.PREVIEWS_DIR / name).unlink(missing_ok=True)
        except OSError:
            pass
    if product["glb_filename"]:
        try:
            (config.MODELS_DIR / product["glb_filename"]).unlink(missing_ok=True)
        except OSError:
            pass
    own_thumbnail = (product.get("thumbnail_filename") or "").strip()
    if own_thumbnail:
        try:
            (config.THUMBNAILS_DIR / own_thumbnail).unlink(missing_ok=True)
        except OSError:
            pass
    for name in model_part_files:
        try:
            (config.MODELS_DIR / name).unlink(missing_ok=True)
        except OSError:
            pass
    return {"ok": True}


@router.post("/{product_id}/model")
async def upload_model(
    product_id: int, file: UploadFile = File(...), user: dict = Depends(require_merchant)
):
    with get_db() as db:
        product = _get_owned_product(db, product_id, user["id"])
        _require_customizable(product)
        if not file.filename or not file.filename.lower().endswith(".glb"):
            raise HTTPException(status_code=400, detail="Un fichier .glb est requis")
        data = await file.read(config.MAX_GLB_SIZE + 1)
        if len(data) > config.MAX_GLB_SIZE:
            raise HTTPException(status_code=413, detail="Fichier trop volumineux (50 Mo maximum)")
        if not data:
            raise HTTPException(status_code=400, detail="Fichier vide")
        try:
            materials = list_materials(data)
            nodes = list_nodes(data)
        except GLBError as exc:
            raise HTTPException(status_code=400, detail=f"Modèle GLB invalide : {exc}")
        filename = f"{uuid.uuid4().hex}.glb"
        (config.MODELS_DIR / filename).write_bytes(data)
        db.execute(
            "UPDATE products SET glb_filename = ?, thumbnail_filename = '' WHERE id = ?",
            (filename, product_id),
        )
        old_filename = product["glb_filename"]
        old_thumbnail = (product.get("thumbnail_filename") or "").strip()
    if old_filename:
        try:
            (config.MODELS_DIR / old_filename).unlink(missing_ok=True)
        except OSError:
            pass
    if old_thumbnail:
        try:
            (config.THUMBNAILS_DIR / old_thumbnail).unlink(missing_ok=True)
        except OSError:
            pass
    return {
        "model_url": f"/api/models/{filename}",
        "materials": materials,
        "nodes": nodes,
    }


@router.get("/{product_id}/materials")
def get_product_materials(product_id: int, user: dict = Depends(require_merchant)):
    with get_db() as db:
        product = _get_owned_product(db, product_id, user["id"])
        _require_customizable(product)
        filename = product["glb_filename"]
        if not filename:
            raise HTTPException(status_code=404, detail="Aucun modèle importé pour ce produit")
        path = config.MODELS_DIR / filename
        try:
            materials = list_materials_from_file(path)
            nodes = list_nodes_from_file(path)
        except (OSError, GLBError):
            raise HTTPException(status_code=404, detail="Fichier modèle introuvable ou illisible")
        slots = _get_slots(db, product_id)
        model_slots = get_model_slots(db, product_id)
    return {
        "materials": materials,
        "nodes": nodes,
        "slots": slots,
        "model_slots": model_slots,
    }


@router.get("/{product_id}/model-slots")
def list_model_slots(
    product_id: int, user: dict | None = Depends(get_current_user_optional)
):
    with get_db() as db:
        row = db.execute(
            "SELECT id, merchant_id, is_published FROM products WHERE id = ?",
            (product_id,),
        ).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Produit introuvable")
        is_owner = bool(user and user["id"] == row["merchant_id"])
        if not row["is_published"] and not is_owner:
            raise HTTPException(status_code=404, detail="Produit introuvable")
        return get_model_slots(db, product_id)


@router.post("/{product_id}/model-slots", status_code=201)
def create_model_slot(
    product_id: int, payload: ModelSlotIn, user: dict = Depends(require_merchant)
):
    with get_db() as db:
        product = _get_owned_product(db, product_id, user["id"])
        _require_customizable(product)
        count = db.execute(
            "SELECT COUNT(*) FROM model_slots WHERE product_id = ?", (product_id,)
        ).fetchone()[0]
        if count >= config.MAX_MODEL_SLOTS:
            raise HTTPException(
                status_code=400,
                detail=f"Nombre maximum d'éléments 3D atteint ({config.MAX_MODEL_SLOTS})",
            )
        label = _require_model_label(payload.label)
        anchor, replace = _validate_model_slot_nodes(
            product, payload.anchor_name, payload.replace_node_name
        )
        max_length = _validate_text_settings(payload.max_length)
        transform_json = transform_to_json(payload.transform)
        cur = db.execute(
            "INSERT INTO model_slots "
            "(product_id, slot_type, label, anchor_name, replace_node_name, "
            "transform_json, max_length, text_size, text_depth, position) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                product_id,
                payload.slot_type,
                label,
                anchor,
                replace,
                transform_json,
                max_length,
                payload.text_size,
                payload.text_depth,
                payload.position,
            ),
        )
        return _model_slot_by_id(db, product_id, cur.lastrowid)


@router.patch("/{product_id}/model-slots/{slot_id}")
def update_model_slot(
    product_id: int,
    slot_id: int,
    payload: ModelSlotUpdate,
    user: dict = Depends(require_merchant),
):
    with get_db() as db:
        product = _get_owned_product(db, product_id, user["id"])
        _require_customizable(product)
        slot = _get_owned_model_slot(db, product_id, slot_id)
        fields = payload.model_dump(exclude_unset=True)
        if not fields:
            return _model_slot_by_id(db, product_id, slot_id)
        anchor_input = fields.get("anchor_name")
        if anchor_input is None:
            anchor_input = slot["anchor_name"]
        replace_input = fields.get("replace_node_name")
        if replace_input is None:
            replace_input = slot.get("replace_node_name") or ""
        anchor, replace = _validate_model_slot_nodes(product, anchor_input, replace_input)
        updates = ["anchor_name = ?", "replace_node_name = ?"]
        values: list = [anchor, replace]
        if fields.get("label") is not None:
            updates.append("label = ?")
            values.append(_require_model_label(fields["label"]))
        if fields.get("transform") is not None:
            updates.append("transform_json = ?")
            values.append(transform_to_json(fields["transform"]))
        if fields.get("max_length") is not None:
            updates.append("max_length = ?")
            values.append(_validate_text_settings(fields["max_length"]))
        if fields.get("text_size") is not None:
            updates.append("text_size = ?")
            values.append(fields["text_size"])
        if fields.get("text_depth") is not None:
            updates.append("text_depth = ?")
            values.append(fields["text_depth"])
        if fields.get("position") is not None:
            updates.append("position = ?")
            values.append(fields["position"])
        updates.append("updated_at = datetime('now')")
        values.append(slot_id)
        db.execute(
            f"UPDATE model_slots SET {', '.join(updates)} WHERE id = ?", values
        )
        return _model_slot_by_id(db, product_id, slot_id)


@router.delete("/{product_id}/model-slots/{slot_id}")
def delete_model_slot(
    product_id: int, slot_id: int, user: dict = Depends(require_merchant)
):
    with get_db() as db:
        _get_owned_product(db, product_id, user["id"])
        _get_owned_model_slot(db, product_id, slot_id)
        files = [
            row["glb_filename"]
            for row in db.execute(
                "SELECT glb_filename FROM model_slot_options "
                "WHERE slot_id = ? AND glb_filename != ''",
                (slot_id,),
            ).fetchall()
        ]
        db.execute("DELETE FROM model_slots WHERE id = ?", (slot_id,))
    for name in files:
        try:
            (config.MODELS_DIR / name).unlink(missing_ok=True)
        except OSError:
            pass
    return {"ok": True}


@router.post("/{product_id}/model-slots/{slot_id}/part-options", status_code=201)
async def upload_model_part_option(
    product_id: int,
    slot_id: int,
    label: str = Form(""),
    price_delta: float = Form(0),
    is_default: bool = Form(False),
    file: UploadFile = File(...),
    user: dict = Depends(require_merchant),
):
    if not math.isfinite(price_delta) or price_delta < 0:
        raise HTTPException(status_code=400, detail="Supplément invalide")
    with get_db() as db:
        _get_owned_product(db, product_id, user["id"])
        slot = _get_owned_model_slot(db, product_id, slot_id)
        if slot["slot_type"] != "part":
            raise HTTPException(
                status_code=400,
                detail="Cet emplacement 3D n'accepte pas de variante GLB",
            )
    if not file.filename or not file.filename.lower().endswith(".glb"):
        raise HTTPException(status_code=400, detail="Un fichier .glb est requis")
    data = await file.read(config.MAX_GLB_SIZE + 1)
    if len(data) > config.MAX_GLB_SIZE:
        raise HTTPException(status_code=413, detail="Fichier trop volumineux (50 Mo maximum)")
    if not data:
        raise HTTPException(status_code=400, detail="Fichier vide")
    try:
        list_materials(data)
    except GLBError as exc:
        raise HTTPException(status_code=400, detail=f"Variante GLB invalide : {exc}")

    original_name = (file.filename or "variante.glb")[:120]
    fallback_label = (Path(original_name).stem.strip() or "Variante")[:80]
    option_label = _require_model_label(label, fallback_label)
    filename = f"{uuid.uuid4().hex}.glb"
    config.MODELS_DIR.mkdir(parents=True, exist_ok=True)
    path = config.MODELS_DIR / filename
    path.write_bytes(data)
    try:
        with get_db() as db:
            _get_owned_product(db, product_id, user["id"])
            slot = _get_owned_model_slot(db, product_id, slot_id)
            if slot["slot_type"] != "part":
                raise HTTPException(
                    status_code=400,
                    detail="Cet emplacement 3D n'accepte pas de variante GLB",
                )
            count = db.execute(
                "SELECT COUNT(*) FROM model_slot_options WHERE slot_id = ? AND is_active = 1",
                (slot_id,),
            ).fetchone()[0]
            if count >= config.MAX_MODEL_OPTIONS:
                raise HTTPException(
                    status_code=400,
                    detail=(
                        "Nombre maximum de variantes atteint "
                        f"({config.MAX_MODEL_OPTIONS})"
                    ),
                )
            has_default = db.execute(
                "SELECT 1 FROM model_slot_options "
                "WHERE slot_id = ? AND is_active = 1 AND is_default = 1",
                (slot_id,),
            ).fetchone()
            make_default = bool(is_default) or not has_default
            if make_default:
                db.execute(
                    "UPDATE model_slot_options SET is_default = 0 WHERE slot_id = ?",
                    (slot_id,),
                )
            position = db.execute(
                "SELECT COALESCE(MAX(position), -1) + 1 FROM model_slot_options "
                "WHERE slot_id = ?",
                (slot_id,),
            ).fetchone()[0]
            cur = db.execute(
                "INSERT INTO model_slot_options "
                "(slot_id, label, value, glb_filename, original_name, size, "
                "price_delta, is_default, is_active, position) "
                "VALUES (?, ?, '', ?, ?, ?, ?, ?, 1, ?)",
                (
                    slot_id,
                    option_label,
                    filename,
                    original_name,
                    len(data),
                    round(price_delta, 2),
                    1 if make_default else 0,
                    position,
                ),
            )
            row = db.execute(
                "SELECT * FROM model_slot_options WHERE id = ?", (cur.lastrowid,)
            ).fetchone()
    except Exception:
        path.unlink(missing_ok=True)
        raise
    return serialize_option(row)


@router.post("/{product_id}/model-slots/{slot_id}/text-options", status_code=201)
def add_model_text_option(
    product_id: int,
    slot_id: int,
    payload: TextOptionIn,
    user: dict = Depends(require_merchant),
):
    color = payload.value.strip()
    if not HEX_RE.match(color):
        raise HTTPException(
            status_code=400,
            detail="Couleur invalide (format #RRGGBB attendu)",
        )
    with get_db() as db:
        _get_owned_product(db, product_id, user["id"])
        slot = _get_owned_model_slot(db, product_id, slot_id)
        if slot["slot_type"] != "text":
            raise HTTPException(
                status_code=400,
                detail="Cet emplacement 3D n'accepte pas de couleur de texte",
            )
        label = _require_model_label(payload.label)
        count = db.execute(
            "SELECT COUNT(*) FROM model_slot_options WHERE slot_id = ? AND is_active = 1",
            (slot_id,),
        ).fetchone()[0]
        if count >= config.MAX_MODEL_OPTIONS:
            raise HTTPException(
                status_code=400,
                detail=(
                    "Nombre maximum de couleurs atteint "
                    f"({config.MAX_MODEL_OPTIONS})"
                ),
            )
        has_default = db.execute(
            "SELECT 1 FROM model_slot_options "
            "WHERE slot_id = ? AND is_active = 1 AND is_default = 1",
            (slot_id,),
        ).fetchone()
        make_default = bool(payload.is_default) or not has_default
        if make_default:
            db.execute(
                "UPDATE model_slot_options SET is_default = 0 WHERE slot_id = ?",
                (slot_id,),
            )
        position = db.execute(
            "SELECT COALESCE(MAX(position), -1) + 1 FROM model_slot_options "
            "WHERE slot_id = ?",
            (slot_id,),
        ).fetchone()[0]
        cur = db.execute(
            "INSERT INTO model_slot_options "
            "(slot_id, label, value, glb_filename, original_name, size, "
            "price_delta, is_default, is_active, position) "
            "VALUES (?, ?, ?, '', '', 0, ?, ?, 1, ?)",
            (
                slot_id,
                label,
                color,
                round(payload.price_delta, 2),
                1 if make_default else 0,
                position,
            ),
        )
        row = db.execute(
            "SELECT * FROM model_slot_options WHERE id = ?", (cur.lastrowid,)
        ).fetchone()
    return serialize_option(row)


@router.patch("/{product_id}/model-slots/{slot_id}/options/{option_id}")
def update_model_slot_option(
    product_id: int,
    slot_id: int,
    option_id: int,
    payload: ModelOptionUpdate,
    user: dict = Depends(require_merchant),
):
    with get_db() as db:
        _get_owned_product(db, product_id, user["id"])
        slot = _get_owned_model_slot(db, product_id, slot_id)
        row = db.execute(
            "SELECT * FROM model_slot_options "
            "WHERE id = ? AND slot_id = ? AND is_active = 1",
            (option_id, slot_id),
        ).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Variante 3D introuvable")
        fields = payload.model_dump(exclude_unset=True)
        updates: list[str] = []
        values: list = []
        if fields.get("label") is not None:
            updates.append("label = ?")
            values.append(_require_model_label(fields["label"]))
        if fields.get("value") is not None:
            if slot["slot_type"] != "text":
                raise HTTPException(
                    status_code=400,
                    detail="Seules les options de texte ont une couleur",
                )
            color = fields["value"].strip()
            if not HEX_RE.match(color):
                raise HTTPException(
                    status_code=400,
                    detail="Couleur invalide (format #RRGGBB attendu)",
                )
            updates.append("value = ?")
            values.append(color)
        if fields.get("price_delta") is not None:
            updates.append("price_delta = ?")
            values.append(round(fields["price_delta"], 2))
        if fields.get("is_default") is not None:
            if fields["is_default"]:
                db.execute(
                    "UPDATE model_slot_options SET is_default = 0 WHERE slot_id = ?",
                    (slot_id,),
                )
            updates.append("is_default = ?")
            values.append(1 if fields["is_default"] else 0)
        if updates:
            values.append(option_id)
            db.execute(
                f"UPDATE model_slot_options SET {', '.join(updates)} WHERE id = ?",
                values,
            )
        updated = db.execute(
            "SELECT * FROM model_slot_options WHERE id = ?", (option_id,)
        ).fetchone()
    return serialize_option(updated)


@router.delete("/{product_id}/model-slots/{slot_id}/options/{option_id}")
def delete_model_slot_option(
    product_id: int,
    slot_id: int,
    option_id: int,
    user: dict = Depends(require_merchant),
):
    with get_db() as db:
        _get_owned_product(db, product_id, user["id"])
        _get_owned_model_slot(db, product_id, slot_id)
        row = db.execute(
            "SELECT * FROM model_slot_options "
            "WHERE id = ? AND slot_id = ? AND is_active = 1",
            (option_id, slot_id),
        ).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Variante 3D introuvable")
        was_default = bool(row["is_default"])
        db.execute(
            "UPDATE model_slot_options SET is_active = 0, is_default = 0 WHERE id = ?",
            (option_id,),
        )
        if was_default:
            _promote_default_model_option(db, slot_id)
    return {"ok": True}


@router.put("/{product_id}/customization")
def update_customization(
    product_id: int, payload: CustomizationIn, user: dict = Depends(require_merchant)
):
    with get_db() as db:
        product = _get_owned_product(db, product_id, user["id"])
        _require_customizable(product)
        if not product["glb_filename"]:
            raise HTTPException(status_code=400, detail="Importez d'abord un modèle .glb")
        try:
            materials = {
                m["name"]
                for m in list_materials_from_file(config.MODELS_DIR / product["glb_filename"])
            }
        except (OSError, GLBError):
            raise HTTPException(status_code=400, detail="Impossible de lire le modèle 3D importé")

        seen: set[str] = set()
        for slot in payload.slots:
            label = slot.label.strip()
            if not label:
                raise HTTPException(status_code=400, detail="Chaque surface doit avoir un libellé")
            if slot.material_name in seen:
                raise HTTPException(
                    status_code=400, detail=f"Surface en double : {slot.material_name}"
                )
            seen.add(slot.material_name)
            if slot.material_name not in materials:
                raise HTTPException(
                    status_code=400,
                    detail=f"Le matériau « {slot.material_name} » n'existe pas dans le modèle",
                )
            if slot.slot_type in ("color", "finish"):
                if not slot.options:
                    raise HTTPException(
                        status_code=400,
                        detail=f"Ajoutez au moins une option pour « {label} »",
                    )
                for option in slot.options:
                    if not option.label.strip():
                        raise HTTPException(status_code=400, detail="Libellé d'option requis")
                    if slot.slot_type == "color":
                        if not HEX_RE.match(option.value):
                            raise HTTPException(
                                status_code=400,
                                detail=f"Couleur invalide pour « {option.label} » (format #RRGGBB attendu)",
                            )
                    elif option.value not in config.FINISH_PRESETS:
                        raise HTTPException(
                            status_code=400,
                            detail=f"Finition invalide pour « {option.label} »",
                        )
            elif slot.slot_type == "image":
                for option in slot.options:
                    if not option.label.strip():
                        raise HTTPException(status_code=400, detail="Libellé d'option requis")
                    if not HEX_RE.match(option.value):
                        raise HTTPException(
                            status_code=400,
                            detail=f"Couleur invalide pour « {option.label} » (format #RRGGBB attendu)",
                        )

        preset_materials = {
            r["material_name"]
            for r in db.execute(
                "SELECT DISTINCT material_name FROM preset_images "
                "WHERE product_id = ? AND is_active = 1",
                (product_id,),
            ).fetchall()
        }
        incoming_types = {slot.material_name: slot.slot_type for slot in payload.slots}
        for material in sorted(preset_materials):
            if incoming_types.get(material) != "image":
                raise HTTPException(
                    status_code=400,
                    detail=(
                        f"La surface « {material} » a des images prédéfinies : gardez-la de type "
                        "« Image client » ou supprimez d'abord ses images prédéfinies"
                    ),
                )

        existing = {
            r["material_name"]: dict(r)
            for r in db.execute(
                "SELECT * FROM customization_slots WHERE product_id = ?", (product_id,)
            ).fetchall()
        }
        for material, current in existing.items():
            if material not in seen:
                db.execute("DELETE FROM customization_slots WHERE id = ?", (current["id"],))

        for position, slot in enumerate(payload.slots):
            label = slot.label.strip()
            options = [opt.model_copy() for opt in slot.options]
            default_value = None
            if options:
                if not any(opt.is_default for opt in options):
                    options[0].is_default = True
                default_value = next(opt.value for opt in options if opt.is_default)
            current = existing.get(slot.material_name)
            if current is not None:
                slot_id = current["id"]
                db.execute(
                    "UPDATE customization_slots SET label = ?, slot_type = ?, default_value = ?, "
                    "allow_image = ?, image_price_delta = ?, image_projection = ?, position = ? "
                    "WHERE id = ?",
                    (
                        label,
                        slot.slot_type,
                        default_value,
                        1 if slot.slot_type == "image" else 0,
                        slot.image_price_delta if slot.slot_type == "image" else 0.0,
                        slot.image_projection if slot.slot_type == "image" else "auto",
                        position,
                        slot_id,
                    ),
                )
                db.execute("DELETE FROM slot_options WHERE slot_id = ?", (slot_id,))
            else:
                cur = db.execute(
                    "INSERT INTO customization_slots "
                    "(product_id, material_name, label, slot_type, default_value, allow_image, "
                    "image_price_delta, image_projection, position) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        product_id,
                        slot.material_name,
                        label,
                        slot.slot_type,
                        default_value,
                        1 if slot.slot_type == "image" else 0,
                        slot.image_price_delta if slot.slot_type == "image" else 0.0,
                        slot.image_projection if slot.slot_type == "image" else "auto",
                        position,
                    ),
                )
                slot_id = cur.lastrowid
            if options:
                default_taken = False
                for option in options:
                    is_default = 1 if (option.is_default and not default_taken) else 0
                    if is_default:
                        default_taken = True
                    db.execute(
                        "INSERT INTO slot_options (slot_id, label, value, price_delta, is_default) "
                        "VALUES (?, ?, ?, ?, ?)",
                        (slot_id, option.label.strip(), option.value, option.price_delta, is_default),
                    )
        slots = _get_slots(db, product_id)
    return {"slots": slots}
