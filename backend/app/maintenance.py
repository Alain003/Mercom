import asyncio
import logging
import re
import time
from pathlib import Path

from . import config
from .database import get_db

logger = logging.getLogger(__name__)
PREVIEW_NAME_RE = re.compile(r"^[0-9a-f]{32}\.webp$")
IMAGE_NAME_RE = re.compile(r"^[0-9a-f]{32}\.(png|jpg|webp)$")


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
    removed = _purge_orphan_files(
        config.TEXTURES_DIR, IMAGE_NAME_RE, textures, grace, current
    )
    removed += _purge_orphan_files(
        config.PRESETS_DIR, IMAGE_NAME_RE, presets, grace, current
    )
    return removed


async def maintenance_loop() -> None:
    while True:
        try:
            await asyncio.to_thread(purge_orphan_previews)
            await asyncio.to_thread(purge_orphan_uploads)
        except Exception:
            logger.exception("Échec de la purge des fichiers orphelins")
        await asyncio.sleep(max(60, config.MAINTENANCE_INTERVAL_SECONDS))
