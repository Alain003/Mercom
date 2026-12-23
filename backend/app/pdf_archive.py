import hashlib
import json
import os
import re
import uuid

from . import config
from .database import get_db
from .order_pdf import build_order_pdf

PDF_NAME_RE = re.compile(r"^order-\d+-v\d+\.pdf$")


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _preview_digest(row: dict) -> str | None:
    filename = row.get("preview_filename")
    if not filename:
        return None
    path = config.PREVIEWS_DIR / filename
    try:
        return _sha256_bytes(path.read_bytes())
    except OSError:
        return None


def snapshot_hash(row) -> str:
    data = dict(row)
    data["_preview_sha256"] = _preview_digest(data)
    encoded = json.dumps(
        data, sort_keys=True, default=str, ensure_ascii=False
    ).encode("utf-8")
    return _sha256_bytes(encoded)


def _archive_row(db, archive_id: int) -> dict:
    row = db.execute(
        "SELECT * FROM order_pdf_archives WHERE id = ?", (archive_id,)
    ).fetchone()
    return dict(row) if row else {}


def _delete_archive_rows(db, rows) -> list[str]:
    filenames = []
    for row in rows:
        db.execute("DELETE FROM order_pdf_archives WHERE id = ?", (row["id"],))
        filenames.append(row["filename"])
    return filenames


def _unlink_pdf_files(filenames: list[str]) -> int:
    removed = 0
    for name in filenames:
        if not name or not PDF_NAME_RE.match(name):
            continue
        try:
            (config.PDFS_DIR / name).unlink(missing_ok=True)
            removed += 1
        except OSError:
            pass
    return removed


def _prune_excess_versions(db, order_id: int, max_versions: int) -> list[str]:
    if max_versions <= 0:
        return []
    rows = db.execute(
        "SELECT id, filename FROM order_pdf_archives WHERE order_id = ? "
        "ORDER BY version DESC, id DESC",
        (order_id,),
    ).fetchall()
    return _delete_archive_rows(db, rows[max_versions:])


def get_or_create_archive(db, row) -> dict:
    row = dict(row)
    order_id = int(row["id"])
    current_hash = snapshot_hash(row)

    latest = db.execute(
        "SELECT * FROM order_pdf_archives WHERE order_id = ? "
        "ORDER BY version DESC, id DESC LIMIT 1",
        (order_id,),
    ).fetchone()
    if latest is not None and latest["snapshot_hash"] == current_hash:
        path = config.PDFS_DIR / latest["filename"]
        try:
            data = path.read_bytes()
        except OSError:
            data = None
        if data is not None and _sha256_bytes(data) == latest["sha256"]:
            archive = dict(latest)
            archive["pdf"] = data
            archive["reused"] = True
            return archive

    next_row = db.execute(
        "SELECT COALESCE(MAX(version), 0) + 1 AS next_version "
        "FROM order_pdf_archives WHERE order_id = ?",
        (order_id,),
    ).fetchone()
    version = int(next_row["next_version"]) if next_row else 1
    preview_path = (
        config.PREVIEWS_DIR / row["preview_filename"]
        if row.get("preview_filename")
        else None
    )
    pdf = build_order_pdf(row, preview_path)
    digest = _sha256_bytes(pdf)
    filename = f"order-{order_id}-v{version}.pdf"
    config.PDFS_DIR.mkdir(parents=True, exist_ok=True)
    target = config.PDFS_DIR / filename
    temp = config.PDFS_DIR / f".{filename}.{uuid.uuid4().hex}.tmp"
    try:
        temp.write_bytes(pdf)
        os.replace(temp, target)
        cur = db.execute(
            "INSERT INTO order_pdf_archives "
            "(order_id, version, filename, sha256, size_bytes, snapshot_hash) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (order_id, version, filename, digest, len(pdf), current_hash),
        )
        archive_id = cur.lastrowid
    except Exception:
        temp.unlink(missing_ok=True)
        target.unlink(missing_ok=True)
        raise

    stale_files = _prune_excess_versions(
        db, order_id, int(config.PDF_ARCHIVE_MAX_VERSIONS)
    )
    if filename not in stale_files:
        _unlink_pdf_files(stale_files)

    archive = _archive_row(db, archive_id)
    archive["pdf"] = pdf
    archive["reused"] = False
    return archive


def prune_pdf_archives(
    max_versions: int | None = None, retention_days: int | None = None
) -> int:
    limit = (
        int(config.PDF_ARCHIVE_MAX_VERSIONS)
        if max_versions is None
        else int(max_versions)
    )
    retention = (
        int(config.PDF_ARCHIVE_RETENTION_DAYS)
        if retention_days is None
        else int(retention_days)
    )
    deleted_files: list[str] = []
    with get_db() as db:
        order_ids = [
            row["order_id"]
            for row in db.execute(
                "SELECT DISTINCT order_id FROM order_pdf_archives"
            ).fetchall()
        ]
        for order_id in order_ids:
            rows = db.execute(
                "SELECT id, filename, created_at FROM order_pdf_archives "
                "WHERE order_id = ? ORDER BY version DESC, id DESC",
                (order_id,),
            ).fetchall()
            kept: list = []
            expired: list = []
            for index, row in enumerate(rows):
                too_old = bool(
                    retention > 0
                    and index > 0
                    and row["created_at"]
                    and row["created_at"]
                    < db.execute(
                        "SELECT datetime('now', ?) AS cutoff",
                        (f"-{retention} days",),
                    ).fetchone()["cutoff"]
                )
                too_many = limit > 0 and len(kept) >= limit
                if too_old or too_many:
                    expired.append(row)
                else:
                    kept.append(row)
            deleted_files.extend(_delete_archive_rows(db, expired))
    _unlink_pdf_files(deleted_files)
    return len(deleted_files)
