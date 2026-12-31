import io
import re
import uuid

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse
from PIL import Image

from .. import config
from ..database import get_db
from ..rate_limit import client_ip, enforce_upload_rate_limit
from ..security import get_current_user_optional

router = APIRouter(tags=["uploads"])

MODEL_NAME_RE = re.compile(r"^[0-9a-f]{32}\.glb$")
TEXTURE_NAME_RE = re.compile(r"^[0-9a-f]{32}\.(png|jpg|webp)$")
PRESET_NAME_RE = re.compile(r"^[0-9a-f]{32}\.(png|jpg|webp)$")
PREVIEW_NAME_RE = re.compile(r"^[0-9a-f]{32}\.webp$")
MEDIA_NAME_RE = re.compile(r"^[0-9a-f]{32}\.(png|jpg|webp|mp4|webm)$")
THUMBNAIL_NAME_RE = re.compile(r"^[0-9a-f]{32}\.(png|webp)$")

IMAGE_FORMATS = {
    "PNG": ("png", "image/png"),
    "JPEG": ("jpg", "image/jpeg"),
    "WEBP": ("webp", "image/webp"),
}

MEDIA_TYPES = {
    "png": "image/png",
    "jpg": "image/jpeg",
    "webp": "image/webp",
    "mp4": "video/mp4",
    "webm": "video/webm",
}


def validate_image_bytes(data: bytes) -> tuple[str, str]:
    try:
        probe = Image.open(io.BytesIO(data))
        probe.verify()
        img = Image.open(io.BytesIO(data))
        fmt = img.format
        width, height = img.size
    except Exception:
        raise HTTPException(status_code=415, detail="Fichier image invalide ou corrompu")

    if fmt not in IMAGE_FORMATS:
        raise HTTPException(
            status_code=415, detail="Format d'image non supporté (PNG, JPEG ou WebP)"
        )
    if width > config.MAX_IMAGE_DIMENSION or height > config.MAX_IMAGE_DIMENSION:
        raise HTTPException(
            status_code=400, detail="Image trop grande (4096 px maximum par côté)"
        )
    try:
        img.load()
    except Exception:
        raise HTTPException(status_code=415, detail="Fichier image invalide ou corrompu")
    return IMAGE_FORMATS[fmt]


def validate_video_bytes(data: bytes) -> tuple[str, str]:
    if len(data) >= 8 and data[4:8] == b"ftyp":
        return "mp4", "video/mp4"
    if data[:4] == b"\x1a\x45\xdf\xa3":
        return "webm", "video/webm"
    raise HTTPException(
        status_code=415, detail="Format vidéo non supporté (MP4 ou WebM attendu)"
    )


@router.get("/models/{filename}")
def get_model(filename: str):
    if not MODEL_NAME_RE.match(filename):
        raise HTTPException(status_code=404, detail="Modèle introuvable")
    path = config.MODELS_DIR / filename
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Modèle introuvable")
    return FileResponse(path, media_type="model/gltf-binary")


@router.get("/uploads/textures/{filename}")
def get_texture(filename: str):
    match = TEXTURE_NAME_RE.match(filename)
    if not match:
        raise HTTPException(status_code=404, detail="Image introuvable")
    path = config.TEXTURES_DIR / filename
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Image introuvable")
    return FileResponse(path, media_type=MEDIA_TYPES[match.group(1)])


@router.get("/uploads/presets/{filename}")
def get_preset_image(filename: str):
    match = PRESET_NAME_RE.match(filename)
    if not match:
        raise HTTPException(status_code=404, detail="Image introuvable")
    path = config.PRESETS_DIR / filename
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Image introuvable")
    return FileResponse(path, media_type=MEDIA_TYPES[match.group(1)])


@router.get("/uploads/media/{filename}")
def get_product_media(filename: str):
    match = MEDIA_NAME_RE.match(filename)
    if not match:
        raise HTTPException(status_code=404, detail="Média introuvable")
    path = config.MEDIA_DIR / filename
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Média introuvable")
    return FileResponse(path, media_type=MEDIA_TYPES[match.group(1)])


@router.get("/uploads/thumbnails/{filename}")
def get_product_thumbnail(filename: str):
    match = THUMBNAIL_NAME_RE.match(filename)
    if not match:
        raise HTTPException(status_code=404, detail="Miniature introuvable")
    path = config.THUMBNAILS_DIR / filename
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Miniature introuvable")
    return FileResponse(path, media_type=MEDIA_TYPES[match.group(1)])


@router.get("/uploads/previews/{filename}")
def get_preview(filename: str):
    if not PREVIEW_NAME_RE.match(filename):
        raise HTTPException(status_code=404, detail="Aperçu introuvable")
    path = config.PREVIEWS_DIR / filename
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Aperçu introuvable")
    return FileResponse(path, media_type="image/webp")


@router.post("/uploads/texture", status_code=201)
async def upload_texture(
    request: Request,
    product_id: int = Form(...),
    slot_id: int = Form(...),
    file: UploadFile = File(...),
    user: dict | None = Depends(get_current_user_optional),
):
    enforce_upload_rate_limit(client_ip(request))
    data = await file.read(config.MAX_IMAGE_SIZE + 1)
    if len(data) > config.MAX_IMAGE_SIZE:
        raise HTTPException(status_code=413, detail="Image trop volumineuse (5 Mo maximum)")
    if not data:
        raise HTTPException(status_code=400, detail="Fichier vide")

    with get_db() as db:
        product = db.execute(
            "SELECT id, merchant_id, is_published FROM products WHERE id = ?", (product_id,)
        ).fetchone()
        if product is None:
            raise HTTPException(status_code=404, detail="Produit introuvable")
        is_owner = bool(user and user["id"] == product["merchant_id"])
        if not product["is_published"] and not is_owner:
            raise HTTPException(status_code=404, detail="Produit introuvable")
        slot = db.execute(
            "SELECT * FROM customization_slots WHERE id = ? AND product_id = ?",
            (slot_id, product_id),
        ).fetchone()
        if slot is None:
            raise HTTPException(status_code=404, detail="Surface introuvable")
        if slot["slot_type"] != "image" or not slot["allow_image"]:
            raise HTTPException(status_code=400, detail="Cette surface n'accepte pas d'image")

        ext, content_type = validate_image_bytes(data)
        filename = f"{uuid.uuid4().hex}.{ext}"
        path = config.TEXTURES_DIR / filename
        config.TEXTURES_DIR.mkdir(parents=True, exist_ok=True)
        try:
            path.write_bytes(data)
        except OSError:
            raise HTTPException(status_code=500, detail="Impossible d'enregistrer l'image")
        try:
            cur = db.execute(
                "INSERT INTO texture_uploads (product_id, slot_id, filename, original_name, content_type, size) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (
                    product_id,
                    slot_id,
                    filename,
                    (file.filename or "image")[:120],
                    content_type,
                    len(data),
                ),
            )
            upload_id = cur.lastrowid
        except Exception:
            path.unlink(missing_ok=True)
            raise

    return {
        "id": upload_id,
        "url": f"/api/uploads/textures/{filename}",
        "filename": filename,
        "content_type": content_type,
        "size": len(data),
    }
