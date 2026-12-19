import re
import uuid

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile

from .. import config
from ..database import get_db
from ..glb import GLBError, list_materials
from ..schemas import CustomizationIn, ProductIn, ProductUpdate
from ..security import get_current_user_optional, require_merchant

router = APIRouter(prefix="/products", tags=["products"])

HEX_RE = re.compile(r"^#[0-9a-fA-F]{6}$")

PRODUCT_SELECT = (
    "SELECT p.*, u.nom AS merchant_nom FROM products p "
    "JOIN users u ON u.id = p.merchant_id "
)


def _product_base(row: dict) -> dict:
    return {
        "id": row["id"],
        "merchant_id": row["merchant_id"],
        "nom": row["nom"],
        "description": row["description"],
        "categorie": row["categorie"],
        "base_price": float(row["base_price"]),
        "is_published": bool(row["is_published"]),
        "has_model": bool(row["glb_filename"]),
        "model_url": f"/api/models/{row['glb_filename']}" if row["glb_filename"] else None,
        "merchant_nom": row.get("merchant_nom", ""),
        "created_at": row["created_at"],
    }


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
    for slot in slots:
        slot["options"] = by_slot.get(slot["id"], [])
        slot["allow_image"] = bool(slot["allow_image"])
        slot["image_price_delta"] = float(slot["image_price_delta"])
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
            "INSERT INTO products (merchant_id, nom, description, categorie, base_price) "
            "VALUES (?, ?, ?, ?, ?)",
            (
                user["id"],
                nom,
                payload.description.strip(),
                payload.categorie.strip(),
                payload.base_price,
            ),
        )
        row = db.execute(PRODUCT_SELECT + "WHERE p.id = ?", (cur.lastrowid,)).fetchone()
    data = _product_base(dict(row))
    data["slots"] = []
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
    return data


@router.patch("/{product_id}")
def update_product(
    product_id: int, payload: ProductUpdate, user: dict = Depends(require_merchant)
):
    with get_db() as db:
        product = _get_owned_product(db, product_id, user["id"])
        fields = payload.model_dump(exclude_unset=True)
        updates: list[str] = []
        values: list = []
        for key in ("nom", "description", "categorie", "base_price"):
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
        if "is_published" in fields and fields["is_published"] is not None:
            if fields["is_published"] and not product["glb_filename"]:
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
        db.execute("DELETE FROM products WHERE id = ?", (product_id,))
    for name in textures:
        try:
            (config.TEXTURES_DIR / name).unlink(missing_ok=True)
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

        db.execute("DELETE FROM customization_slots WHERE product_id = ?", (product_id,))
        for position, slot in enumerate(payload.slots):
            label = slot.label.strip()
            options = [opt.model_copy() for opt in slot.options]
            default_value = None
            if options:
                if not any(opt.is_default for opt in options):
                    options[0].is_default = True
                default_value = next(opt.value for opt in options if opt.is_default)
            cur = db.execute(
                "INSERT INTO customization_slots "
                "(product_id, material_name, label, slot_type, default_value, allow_image, image_price_delta, position) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    product_id,
                    slot.material_name,
                    label,
                    slot.slot_type,
                    default_value,
                    1 if slot.slot_type == "image" else 0,
                    slot.image_price_delta if slot.slot_type == "image" else 0.0,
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
