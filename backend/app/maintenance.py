import asyncio
import logging
import re
import time
import uuid
from pathlib import Path

from . import config, redis_client
from .database import get_db
from .pdf_archive import PDF_NAME_RE, prune_pdf_archives

logger = logging.getLogger(__name__)
PREVIEW_NAME_RE = re.compile(r"^[0-9a-f]{32}\.webp$")
IMAGE_NAME_RE = re.compile(r"^[0-9a-f]{32}\.(png|jpg|webp)$")
MEDIA_NAME_RE = re.compile(r"^[0-9a-f]{32}\.(png|jpg|webp|mp4|webm)$")
THUMBNAIL_NAME_RE = re.compile(r"^[0-9a-f]{32}\.(png|webp)$")
_RELEASE_LOCK_SCRIPT = """
if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('DEL', KEYS[1])
end
return 0
"""


def _purge_orphan_files(
    directory: Path,
    name_re: re.Pattern,
    referenced: set[str],
    grace: int,
    current: float,
) -> int:
    if not directory.is_dir():
        return 0
    removed = 0
    for path in directory.iterdir():
        if not path.is_file() or not name_re.match(path.name):
            continue
        if path.name in referenced:
            continue
        try:
            if path.stat().st_mtime > current - max(0, grace):
                continue
            path.unlink()
            removed += 1
        except OSError as exc:
            logger.warning("Purge impossible pour %s (%s)", path.name, type(exc).__name__)
    return removed


def purge_orphan_previews(
    grace_seconds: int | None = None, now: float | None = None
) -> int:
    if not config.PREVIEWS_DIR.is_dir():
        return 0
    with get_db() as db:
        referenced = {
            row["preview_filename"]
            for row in db.execute(
                "SELECT preview_filename FROM orders WHERE preview_filename IS NOT NULL"
            ).fetchall()
        }
    grace = config.PREVIEW_ORPHAN_GRACE_SECONDS if grace_seconds is None else grace_seconds
    current = time.time() if now is None else now
    return _purge_orphan_files(
        config.PREVIEWS_DIR, PREVIEW_NAME_RE, referenced, grace, current
    )


def purge_orphan_uploads(
    grace_seconds: int | None = None, now: float | None = None
) -> int:
    grace = config.PREVIEW_ORPHAN_GRACE_SECONDS if grace_seconds is None else grace_seconds
    current = time.time() if now is None else now
    with get_db() as db:
        textures = {
            row["filename"]
            for row in db.execute("SELECT filename FROM texture_uploads").fetchall()
        }
        presets = {
            row["filename"]
            for row in db.execute("SELECT filename FROM preset_images").fetchall()
        }
        media = {
            row["filename"]
            for row in db.execute("SELECT filename FROM product_media").fetchall()
        }
    removed = _purge_orphan_files(
        config.TEXTURES_DIR, IMAGE_NAME_RE, textures, grace, current
    )
    removed += _purge_orphan_files(
        config.PRESETS_DIR, IMAGE_NAME_RE, presets, grace, current
    )
    removed += _purge_orphan_files(
        config.MEDIA_DIR, MEDIA_NAME_RE, media, grace, current
    )
    return removed


def purge_orphan_thumbnails(
    grace_seconds: int | None = None, now: float | None = None
) -> int:
    if not config.THUMBNAILS_DIR.is_dir():
        return 0
    with get_db() as db:
        referenced = {
            row["thumbnail_filename"]
            for row in db.execute(
                "SELECT thumbnail_filename FROM products WHERE thumbnail_filename != ''"
            ).fetchall()
        }
    grace = config.PREVIEW_ORPHAN_GRACE_SECONDS if grace_seconds is None else grace_seconds
    current = time.time() if now is None else now
    return _purge_orphan_files(
        config.THUMBNAILS_DIR, THUMBNAIL_NAME_RE, referenced, grace, current
    )


def purge_orphan_pdfs(
    grace_seconds: int | None = None, now: float | None = None
) -> int:
    if not config.PDFS_DIR.is_dir():
        return 0
    with get_db() as db:
        referenced = {
            row["filename"]
            for row in db.execute("SELECT filename FROM order_pdf_archives").fetchall()
        }
    grace = config.PREVIEW_ORPHAN_GRACE_SECONDS if grace_seconds is None else grace_seconds
    current = time.time() if now is None else now
    return _purge_orphan_files(
        config.PDFS_DIR, PDF_NAME_RE, referenced, grace, current
    )


def purge_orphan_configurations(retention_days: int | None = None) -> int:
    days = config.CONFIG_ORPHAN_RETENTION_DAYS if retention_days is None else retention_days
    if days <= 0:
        return 0
    with get_db() as db:
        cur = db.execute(
            "DELETE FROM configurations WHERE user_id IS NULL "
            "AND NOT EXISTS ("
            "SELECT 1 FROM orders WHERE orders.configuration_id = configurations.id"
            ") AND created_at < datetime('now', ?)",
            (f"-{int(days)} days",),
        )
        return max(0, cur.rowcount)


def _lock_key() -> str:
    return f"{config.REDIS_KEY_PREFIX}maintenance:lock"


def acquire_maintenance_lock() -> str | None:
    if not redis_client.is_configured():
        return ""
    token = uuid.uuid4().hex
    try:
        client = redis_client.get_client()
        if client is None:
            return ""
        ttl = max(1, int(config.MAINTENANCE_LOCK_TTL_SECONDS))
        acquired = client.set(_lock_key(), token, nx=True, ex=ttl)
        return token if acquired else None
    except Exception as exc:
        logger.warning(
            "Verrou de maintenance Redis indisponible (%s), poursuite sans verrou",
            type(exc).__name__,
        )
        return ""


def release_maintenance_lock(token: str) -> None:
    if not token or not redis_client.is_configured():
        return
    try:
        client = redis_client.get_client()
        if client is not None:
            client.eval(_RELEASE_LOCK_SCRIPT, 1, _lock_key(), token)
    except Exception as exc:
        logger.warning(
            "Libération du verrou de maintenance impossible (%s)",
            type(exc).__name__,
        )


def run_maintenance_once() -> None:
    purge_orphan_previews()
    purge_orphan_uploads()
    purge_orphan_thumbnails()
    purge_orphan_pdfs()
    prune_pdf_archives()
    purge_orphan_configurations()


async def maintenance_loop() -> None:
    while True:
        try:
            token = acquire_maintenance_lock()
            if token is not None:
                try:
                    await asyncio.to_thread(run_maintenance_once)
                finally:
                    await asyncio.to_thread(release_maintenance_lock, token)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("Échec de la purge des fichiers orphelins")
        await asyncio.sleep(max(60, config.MAINTENANCE_INTERVAL_SECONDS))
