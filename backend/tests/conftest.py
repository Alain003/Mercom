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
os.environ["SECRET_KEY"] = "test-secret-key-for-pytest-0123456789"
os.environ["GOOGLE_CLIENT_ID"] = "test-google-client-id"
os.environ["GOOGLE_CLIENT_SECRET"] = "test-google-client-secret"
os.environ["GOOGLE_REDIRECT_URI"] = "http://testserver/api/auth/google/callback"
os.environ["FRONTEND_URL"] = "http://testserver"
os.environ["SMTP_HOST"] = ""
os.environ["SMTP_FROM"] = ""
os.environ["SMTP_USERNAME"] = ""
os.environ["SMTP_PASSWORD"] = ""
os.environ["ORDER_RATE_LIMIT"] = "1000"
os.environ["ORDER_RATE_WINDOW_SECONDS"] = "600"
os.environ["UPLOAD_RATE_LIMIT"] = "1000"
os.environ["UPLOAD_RATE_WINDOW_SECONDS"] = "600"
os.environ["ALLOW_MERCHANT_SELF_REGISTER"] = "1"
os.environ["ORDER_TRACK_EXPIRE_DAYS"] = "30"
os.environ["PREVIEW_ORPHAN_GRACE_SECONDS"] = "3600"
os.environ["MAINTENANCE_INTERVAL_SECONDS"] = "21600"


def pytest_sessionfinish(session, exitstatus):
    shutil.rmtree(_TMP_DIR, ignore_errors=True)
