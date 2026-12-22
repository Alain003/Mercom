import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
ROOT_DIR = BASE_DIR.parent


def _load_dotenv(path: Path) -> None:
    if not path.exists():
        return
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


_load_dotenv(ROOT_DIR / ".env")

DATA_DIR = Path(os.environ.get("FORMA_DATA_DIR", BASE_DIR / "data"))
DB_PATH = DATA_DIR / "app.db"
MODELS_DIR = DATA_DIR / "models"
TEXTURES_DIR = DATA_DIR / "textures"
PRESETS_DIR = DATA_DIR / "presets"
PREVIEWS_DIR = DATA_DIR / "previews"
FRONTEND_DIR = ROOT_DIR / "frontend"

SECRET_KEY = os.environ.get(
    "SECRET_KEY", "dev-secret-a-changer-en-production-0123456789abcdef"
)
JWT_ALGORITHM = "HS256"
JWT_EXPIRE_MINUTES = int(os.environ.get("JWT_EXPIRE_MINUTES", "10080"))

GOOGLE_CLIENT_ID = os.environ.get("GOOGLE_CLIENT_ID", "").strip()
GOOGLE_CLIENT_SECRET = os.environ.get("GOOGLE_CLIENT_SECRET", "").strip()
GOOGLE_REDIRECT_URI = os.environ.get("GOOGLE_REDIRECT_URI", "").strip()
FRONTEND_URL = os.environ.get("FRONTEND_URL", "").strip().rstrip("/")

SMTP_HOST = os.environ.get("SMTP_HOST", "").strip()
SMTP_PORT = int(os.environ.get("SMTP_PORT", "587"))
SMTP_USERNAME = os.environ.get("SMTP_USERNAME", "").strip()
SMTP_PASSWORD = os.environ.get("SMTP_PASSWORD", "")
SMTP_FROM = os.environ.get("SMTP_FROM", "").strip()
SMTP_STARTTLS = os.environ.get("SMTP_STARTTLS", "true").strip().lower() not in (
    "0",
    "false",
    "no",
    "off",
)
SMTP_SSL = os.environ.get("SMTP_SSL", "false").strip().lower() in ("1", "true", "yes", "on")

ORDER_TRACK_EXPIRE_DAYS = int(os.environ.get("ORDER_TRACK_EXPIRE_DAYS", "30"))
ORDER_RATE_LIMIT = int(os.environ.get("ORDER_RATE_LIMIT", "10"))
ORDER_RATE_WINDOW_SECONDS = int(os.environ.get("ORDER_RATE_WINDOW_SECONDS", "600"))
UPLOAD_RATE_LIMIT = int(os.environ.get("UPLOAD_RATE_LIMIT", "30"))
UPLOAD_RATE_WINDOW_SECONDS = int(os.environ.get("UPLOAD_RATE_WINDOW_SECONDS", "600"))
ALLOW_MERCHANT_SELF_REGISTER = os.environ.get(
    "ALLOW_MERCHANT_SELF_REGISTER", "0"
).strip().lower() in ("1", "true", "yes", "on")
PREVIEW_ORPHAN_GRACE_SECONDS = int(os.environ.get("PREVIEW_ORPHAN_GRACE_SECONDS", "3600"))
MAINTENANCE_INTERVAL_SECONDS = int(os.environ.get("MAINTENANCE_INTERVAL_SECONDS", "21600"))

MAX_GLB_SIZE = 50 * 1024 * 1024
MAX_IMAGE_SIZE = 5 * 1024 * 1024
MAX_IMAGE_DIMENSION = 4096
MAX_ORDER_PREVIEW_SIZE = 1_500_000
MAX_ORDER_PREVIEW_DIMENSION = 1600

FINISH_PRESETS = ("mat", "satin", "brillant", "metallique", "brose")
