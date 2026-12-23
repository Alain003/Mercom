import argparse
import sqlite3
import sys
from datetime import datetime
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import config  # noqa: E402


def backup_database(source: Path, dest_dir: Path, keep: int = 7) -> Path:
    if not source.is_file():
        raise FileNotFoundError(f"Base introuvable : {source}")
    dest_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    destination = dest_dir / f"app-{stamp}.db"
    source_conn = sqlite3.connect(str(source))
    try:
        dest_conn = sqlite3.connect(str(destination))
        try:
            source_conn.backup(dest_conn)
        finally:
            dest_conn.close()
    finally:
        source_conn.close()
    saved = sorted(dest_dir.glob("app-*.db"), key=lambda path: path.stat().st_mtime, reverse=True)
    for old in saved[keep:]:
        old.unlink(missing_ok=True)
    return destination


def main() -> int:
    parser = argparse.ArgumentParser(description="Sauvegarde cohérente de la base SQLite Forma3D.")
    parser.add_argument(
        "--source",
        type=Path,
        default=config.DB_PATH,
        help="Chemin de la base source (défaut : FORMA_DATA_DIR/app.db)",
    )
    parser.add_argument(
        "--dest",
        type=Path,
        default=config.DATA_DIR / "backups",
        help="Dossier de destination (défaut : FORMA_DATA_DIR/backups)",
    )
    parser.add_argument(
        "--keep",
        type=int,
        default=7,
        help="Nombre de sauvegardes à conserver (défaut : 7)",
    )
    args = parser.parse_args()
    destination = backup_database(args.source, args.dest, max(1, args.keep))
    print(destination)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
