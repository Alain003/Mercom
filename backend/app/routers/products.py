import re
import uuid
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile

from .. import config
from ..database import get_db
from ..glb import GLBError, list_materials
from ..schemas import CustomizationIn, ProductIn, ProductUpdate
from ..security import get_current_user_optional, require_merchant
from .uploads import validate_image_bytes, validate_video_bytes

router = APIRouter(prefix="/products", tags=["products"])

HEX_RE = re.compile(r"^#[0-9a-fA-F]{6}$")

PRODUCT_SELECT = (
    "SELECT p.*, u.nom AS merchant_nom, "
    "(SELECT pm.filename FROM product_media pm WHERE pm.product_id = p.id "
    "ORDER BY pm.is_thumbnail DESC, pm.position, pm.id LIMIT 1) AS thumbnail_filename, "
    "(SELECT pm.kind FROM product_media pm WHERE pm.product_id = p.id "
    "ORDER BY pm.is_thumbnail DESC, pm.position, pm.id LIMIT 1) AS thumbnail_kind, "
    "(SELECT COUNT(*) FROM product_media pm WHERE pm.product_id = p.id) AS media_count "
    "FROM products p JOIN users u ON u.id = p.merchant_id "
)


def _product_base(row: dict) -> dict:
    thumbnail_filename = row.get("thumbnail_filename")
    return {
        "id": row["id"],
        "merchant_id": row["merchant_id"],
        "nom": row["nom"],
        "description": row["description"],
        "categorie": row["categorie"],
        "product_type": row.get("product_type") or "customizable",
        "base_price": float(row["base_price"]),
        "tva_rate": float(row.get("tva_rate") or 0),
        "stock_quantity": (
            int(row["stock_quantity"]) if row.get("stock_quantity") is not None else None
        ),
        "is_published": bool(row["is_published"]),
        "has_model": bool(row["glb_filename"]),
        "model_url": f"/api/models/{row['glb_filename']}" if row["glb_filename"] else None,
        "has_media": bool(thumbnail_filename),
        "media_count": int(row.get("media_count") or 0),
        "thumbnail_url": (
            f"/api/uploads/media/{thumbnail_filename}" if thumbnail_filename else None
        ),
        "thumbnail_kind": row.get("thumbnail_kind") if thumbnail_filename else None,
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


@router.get("")
def list_products(q: str = "", categorie: str = ""):
    with get_db() as db:
        rows = db.execute(
            PRODUCT_SELECT
            + "WHERE p.is_published = 1 ORDER BY p.created_at DESC, p.id DESC"
        ).fetchall()
    query = q.strip().lower()
    category = categorie.strip().lower()
    items = []
    for row in rows:
        row = dict(row)
        if query and query not in f"{row['nom']} {row['description']} {row['categorie']}".lower():
            continue
        if category and row["categorie"].lower() != category:
            continue
        data = _product_base(row)
        with get_db() as db:
            count = db.execute(
                "SELECT COUNT(*) FROM customization_slots WHERE product_id = ?",
                (row["id"],),
            ).fetchone()[0]
        data["has_slots"] = bool(count)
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
            data["slots_count"] = db.execute(
                "SELECT COUNT(*) FROM customization_slots WHERE product_id = ?", (row["id"],)
            ).fetchone()[0]
            data["has_slots"] = bool(data["slots_count"])
            data["pending_orders"] = db.execute(
                "SELECT COUNT(*) FROM orders o JOIN configurations c ON c.id = o.configuration_id "
                "WHERE c.product_id = ? AND o.status = 'pending'",
                (row["id"],),
            ).fetchone()[0]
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
            for m in list_materials((config.MODELS_DIR / product["glb_filename"]).read_bytes())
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
        except GLBError as exc:
            raise HTTPException(status_code=400, detail=f"Modèle GLB invalide : {exc}")
        filename = f"{uuid.uuid4().hex}.glb"
        (config.MODELS_DIR / filename).write_bytes(data)
        db.execute("UPDATE products SET glb_filename = ? WHERE id = ?", (filename, product_id))
        old_filename = product["glb_filename"]
    if old_filename:
        try:
            (config.MODELS_DIR / old_filename).unlink(missing_ok=True)
        except OSError:
            pass
    return {"model_url": f"/api/models/{filename}", "materials": materials}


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
            materials = list_materials(path.read_bytes())
        except (OSError, GLBError):
            raise HTTPException(status_code=404, detail="Fichier modèle introuvable ou illisible")
        slots = _get_slots(db, product_id)
    return {"materials": materials, "slots": slots}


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
                m["name"] for m in list_materials((config.MODELS_DIR / product["glb_filename"]).read_bytes())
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
