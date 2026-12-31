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


def _env_bool(name: str, default: bool) -> bool:
    return os.environ.get(name, "1" if default else "0").strip().lower() in (
        "1",
        "true",
        "yes",
        "on",
    )


APP_ENV = os.environ.get("APP_ENV", "development").strip().lower()
IS_PRODUCTION = APP_ENV == "production"
DATA_DIR = Path(os.environ.get("FORMA_DATA_DIR", BASE_DIR / "data"))
DB_PATH = DATA_DIR / "app.db"
MODELS_DIR = DATA_DIR / "models"
TEXTURES_DIR = DATA_DIR / "textures"
PRESETS_DIR = DATA_DIR / "presets"
PREVIEWS_DIR = DATA_DIR / "previews"
PDFS_DIR = DATA_DIR / "pdfs"
MEDIA_DIR = DATA_DIR / "media"
THUMBNAILS_DIR = DATA_DIR / "thumbnails"
FRONTEND_DIR = Path(os.environ.get("FORMA_FRONTEND_DIR", ROOT_DIR / "frontend"))

DEFAULT_SECRET_KEY = "dev-secret-a-changer-en-production-0123456789abcdef"
SECRET_KEY = os.environ.get("SECRET_KEY", DEFAULT_SECRET_KEY)
JWT_ALGORITHM = "HS256"
JWT_EXPIRE_MINUTES = int(os.environ.get("JWT_EXPIRE_MINUTES", "10080"))

AUTH_COOKIE_NAME = os.environ.get("AUTH_COOKIE_NAME", "forma3d_session")
COOKIE_SECURE = _env_bool("COOKIE_SECURE", IS_PRODUCTION)
ALLOW_BEARER_AUTH = _env_bool("ALLOW_BEARER_AUTH", False)
CORS_ORIGINS = [
    origin.strip().rstrip("/")
    for origin in os.environ.get("CORS_ORIGINS", "").split(",")
    if origin.strip()
]

LOGIN_RATE_LIMIT = int(os.environ.get("LOGIN_RATE_LIMIT", "10"))
LOGIN_RATE_WINDOW_SECONDS = int(os.environ.get("LOGIN_RATE_WINDOW_SECONDS", "900"))
REGISTER_RATE_LIMIT = int(os.environ.get("REGISTER_RATE_LIMIT", "5"))
REGISTER_RATE_WINDOW_SECONDS = int(os.environ.get("REGISTER_RATE_WINDOW_SECONDS", "3600"))
PASSWORD_RESET_RATE_LIMIT = int(os.environ.get("PASSWORD_RESET_RATE_LIMIT", "5"))
PASSWORD_RESET_RATE_WINDOW_SECONDS = int(
    os.environ.get("PASSWORD_RESET_RATE_WINDOW_SECONDS", "3600")
)
PASSWORD_RESET_EXPIRE_MINUTES = int(os.environ.get("PASSWORD_RESET_EXPIRE_MINUTES", "30"))

MAX_IMAGE_LAYERS = int(os.environ.get("MAX_IMAGE_LAYERS", "4"))
SSE_HEARTBEAT_SECONDS = float(os.environ.get("SSE_HEARTBEAT_SECONDS", "15"))
REDIS_URL = os.environ.get("REDIS_URL", "").strip()
REDIS_KEY_PREFIX = os.environ.get("REDIS_KEY_PREFIX", "forma3d:").strip() or "forma3d:"
REDIS_SOCKET_TIMEOUT_SECONDS = float(os.environ.get("REDIS_SOCKET_TIMEOUT_SECONDS", "3"))
MAINTENANCE_LOCK_TTL_SECONDS = int(os.environ.get("MAINTENANCE_LOCK_TTL_SECONDS", "900"))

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

VAPID_PUBLIC_KEY = os.environ.get("VAPID_PUBLIC_KEY", "").strip()
VAPID_PRIVATE_KEY = os.environ.get("VAPID_PRIVATE_KEY", "").strip()
VAPID_SUBJECT = os.environ.get("VAPID_SUBJECT", "mailto:contact@forma3d.local").strip()
MAX_PUSH_SUBSCRIPTIONS_PER_USER = int(os.environ.get("MAX_PUSH_SUBSCRIPTIONS_PER_USER", "10"))
PUSH_TTL_SECONDS = int(os.environ.get("PUSH_TTL_SECONDS", "3600"))
PUSH_TIMEOUT_SECONDS = float(os.environ.get("PUSH_TIMEOUT_SECONDS", "10"))
if bool(VAPID_PUBLIC_KEY) != bool(VAPID_PRIVATE_KEY):
    raise RuntimeError(
        "VAPID_PUBLIC_KEY et VAPID_PRIVATE_KEY doivent être définis ensemble."
    )

PAYMENT_MODE = os.environ.get("PAYMENT_MODE", "simulated").strip().lower()
if PAYMENT_MODE not in ("simulated", "stripe"):
    raise RuntimeError("PAYMENT_MODE doit être 'simulated' ou 'stripe'.")
STRIPE_SECRET_KEY = os.environ.get("STRIPE_SECRET_KEY", "").strip()
STRIPE_WEBHOOK_SECRET = os.environ.get("STRIPE_WEBHOOK_SECRET", "").strip()
STRIPE_API_BASE = os.environ.get("STRIPE_API_BASE", "https://api.stripe.com").strip().rstrip("/")
STRIPE_CURRENCY = os.environ.get("STRIPE_CURRENCY", "mga").strip().lower()
STRIPE_WEBHOOK_TOLERANCE_SECONDS = int(
    os.environ.get("STRIPE_WEBHOOK_TOLERANCE_SECONDS", "300")
)
STRIPE_TIMEOUT_SECONDS = float(os.environ.get("STRIPE_TIMEOUT_SECONDS", "15"))

ORDER_TRACK_EXPIRE_DAYS = int(os.environ.get("ORDER_TRACK_EXPIRE_DAYS", "30"))
ORDER_RATE_LIMIT = int(os.environ.get("ORDER_RATE_LIMIT", "10"))
ORDER_RATE_WINDOW_SECONDS = int(os.environ.get("ORDER_RATE_WINDOW_SECONDS", "600"))
UPLOAD_RATE_LIMIT = int(os.environ.get("UPLOAD_RATE_LIMIT", "30"))
UPLOAD_RATE_WINDOW_SECONDS = int(os.environ.get("UPLOAD_RATE_WINDOW_SECONDS", "600"))
CONFIG_RATE_LIMIT = int(os.environ.get("CONFIG_RATE_LIMIT", "30"))
CONFIG_RATE_WINDOW_SECONDS = int(os.environ.get("CONFIG_RATE_WINDOW_SECONDS", "600"))
CONFIG_ORPHAN_RETENTION_DAYS = int(os.environ.get("CONFIG_ORPHAN_RETENTION_DAYS", "30"))
ALLOW_MERCHANT_SELF_REGISTER = os.environ.get(
    "ALLOW_MERCHANT_SELF_REGISTER", "0"
).strip().lower() in ("1", "true", "yes", "on")
PREVIEW_ORPHAN_GRACE_SECONDS = int(os.environ.get("PREVIEW_ORPHAN_GRACE_SECONDS", "3600"))
PDF_ARCHIVE_MAX_VERSIONS = int(os.environ.get("PDF_ARCHIVE_MAX_VERSIONS", "10"))
PDF_ARCHIVE_RETENTION_DAYS = int(os.environ.get("PDF_ARCHIVE_RETENTION_DAYS", "0"))
MAINTENANCE_INTERVAL_SECONDS = int(os.environ.get("MAINTENANCE_INTERVAL_SECONDS", "21600"))

MAX_GLB_SIZE = 50 * 1024 * 1024
MAX_IMAGE_SIZE = 5 * 1024 * 1024
MAX_VIDEO_SIZE = 30 * 1024 * 1024
MAX_PRODUCT_MEDIA = 12
MAX_MODEL_SLOTS = 12
MAX_MODEL_OPTIONS = 24
MAX_MODEL_TEXT_LENGTH = 60
MAX_IMAGE_DIMENSION = 4096
MAX_ORDER_PREVIEW_SIZE = 1_500_000
MAX_ORDER_PREVIEW_DIMENSION = 1600

FINISH_PRESETS = ("mat", "satin", "brillant", "metallique", "brose")


def validate_production_config() -> None:
    if not IS_PRODUCTION:
        return
    if SECRET_KEY == DEFAULT_SECRET_KEY or len(SECRET_KEY) < 32:
        raise RuntimeError(
            "SECRET_KEY doit être défini avec une chaîne aléatoire d'au moins 32 caractères en production."
        )
    if ALLOW_BEARER_AUTH:
        raise RuntimeError("ALLOW_BEARER_AUTH est interdit en production (auth par cookie uniquement).")
    if PAYMENT_MODE == "stripe" and not (STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET):
        raise RuntimeError(
            "PAYMENT_MODE=stripe exige STRIPE_SECRET_KEY et STRIPE_WEBHOOK_SECRET en production."
        )
