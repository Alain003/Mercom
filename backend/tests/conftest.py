import os
import shutil
import sys
import tempfile
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

_TMP_DIR = Path(tempfile.mkdtemp(prefix="forma3d_test_"))
os.environ["FORMA_DATA_DIR"] = str(_TMP_DIR)
os.environ["APP_ENV"] = "test"
os.environ["SECRET_KEY"] = "test-secret-key-for-pytest-0123456789"
os.environ["ALLOW_BEARER_AUTH"] = "1"
os.environ["COOKIE_SECURE"] = "0"
os.environ["CORS_ORIGINS"] = ""
os.environ["GOOGLE_CLIENT_ID"] = "test-google-client-id"
os.environ["GOOGLE_CLIENT_SECRET"] = "test-google-client-secret"
os.environ["GOOGLE_REDIRECT_URI"] = "http://testserver/api/auth/google/callback"
os.environ["FRONTEND_URL"] = "http://testserver"
os.environ["SMTP_HOST"] = ""
os.environ["SMTP_FROM"] = ""
os.environ["SMTP_USERNAME"] = ""
os.environ["SMTP_PASSWORD"] = ""
os.environ["VAPID_PUBLIC_KEY"] = ""
os.environ["VAPID_PRIVATE_KEY"] = ""
os.environ["VAPID_SUBJECT"] = "mailto:test@forma3d.local"
os.environ["MAX_PUSH_SUBSCRIPTIONS_PER_USER"] = "3"
os.environ["PAYMENT_MODE"] = "simulated"
os.environ["STRIPE_SECRET_KEY"] = ""
os.environ["STRIPE_WEBHOOK_SECRET"] = ""
os.environ["STRIPE_CURRENCY"] = "mga"
os.environ["REDIS_URL"] = ""
os.environ["REDIS_KEY_PREFIX"] = "forma3d:test:"
os.environ["MAINTENANCE_LOCK_TTL_SECONDS"] = "900"
os.environ["LOGIN_RATE_LIMIT"] = "1000"
os.environ["LOGIN_RATE_WINDOW_SECONDS"] = "900"
os.environ["REGISTER_RATE_LIMIT"] = "1000"
os.environ["REGISTER_RATE_WINDOW_SECONDS"] = "3600"
os.environ["PASSWORD_RESET_RATE_LIMIT"] = "1000"
os.environ["PASSWORD_RESET_RATE_WINDOW_SECONDS"] = "3600"
os.environ["PASSWORD_RESET_EXPIRE_MINUTES"] = "30"
os.environ["ORDER_RATE_LIMIT"] = "1000"
os.environ["ORDER_RATE_WINDOW_SECONDS"] = "600"
os.environ["UPLOAD_RATE_LIMIT"] = "1000"
os.environ["UPLOAD_RATE_WINDOW_SECONDS"] = "600"
os.environ["CONFIG_RATE_LIMIT"] = "1000"
os.environ["CONFIG_RATE_WINDOW_SECONDS"] = "600"
os.environ["CONFIG_ORPHAN_RETENTION_DAYS"] = "30"
os.environ["ALLOW_MERCHANT_SELF_REGISTER"] = "1"
os.environ["ORDER_TRACK_EXPIRE_DAYS"] = "30"
os.environ["PREVIEW_ORPHAN_GRACE_SECONDS"] = "3600"
os.environ["MAINTENANCE_INTERVAL_SECONDS"] = "21600"


def pytest_sessionfinish(session, exitstatus):
    shutil.rmtree(_TMP_DIR, ignore_errors=True)
