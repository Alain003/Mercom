import datetime as dt
import hashlib
import logging
import re
import secrets
from urllib.parse import quote, urlencode

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, Response
from fastapi.responses import RedirectResponse

from .. import config, emailer, google_oauth
from ..database import get_db
from ..rate_limit import (
    client_ip,
    enforce_login_rate_limit,
    enforce_password_reset_rate_limit,
    enforce_register_rate_limit,
)
from ..schemas import (
    ChangePasswordIn,
    ForgotPasswordIn,
    LoginIn,
    RegisterIn,
    ResetPasswordIn,
)
from ..security import (
    clear_session_cookie,
    get_current_user,
    hash_password,
    public_user,
    set_session_cookie,
    verify_password,
)

router = APIRouter(prefix="/auth", tags=["auth"])
logger = logging.getLogger(__name__)

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
GOOGLE_PASSWORD_MARKER = "!google-oauth"
GOOGLE_PASSWORD_MESSAGE = (
    "Ce compte utilise la connexion Google. Utilisez le bouton « Continuer avec Google »."
)
_DUMMY_PASSWORD_HASH = hash_password("forma3d-dummy-password-for-timing")


def _base_url(request: Request) -> str:
    if config.FRONTEND_URL:
        return config.FRONTEND_URL
    return str(request.base_url).rstrip("/")


def _google_redirect_uri(request: Request) -> str:
    if config.GOOGLE_REDIRECT_URI:
        return config.GOOGLE_REDIRECT_URI
    return f"{str(request.base_url).rstrip('/')}/api/auth/google/callback"


def _frontend_redirect(request: Request, path: str, **params: str) -> RedirectResponse:
    url = f"{_base_url(request)}{path}"
    if params:
        url = f"{url}?{urlencode(params)}"
    return RedirectResponse(url, status_code=302)


def _google_error(request: Request, code: str) -> RedirectResponse:
    return _frontend_redirect(request, "/login.html", google_error=code)


def _auth_response(response: Response, user: dict) -> dict:
    token = set_session_cookie(response, user)
    payload = {"user": public_user(user)}
    if config.ALLOW_BEARER_AUTH:
        payload["access_token"] = token
        payload["token_type"] = "bearer"
    return payload


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _find_or_create_google_user(userinfo: dict) -> tuple[dict | None, str | None]:
    sub = str(userinfo.get("sub") or "").strip()
    email = str(userinfo.get("email") or "").strip().lower()
    name = str(userinfo.get("name") or "").strip()
    email_verified = userinfo.get("email_verified")
    if not sub or not email or not EMAIL_RE.match(email):
        return None, "email"
    if email_verified not in (True, "true"):
        return None, "email"
    with get_db() as db:
        row = db.execute("SELECT * FROM users WHERE google_sub = ?", (sub,)).fetchone()
        if row is None:
            row = db.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
        if row is not None:
            user = dict(row)
            if user["role"] != "customer":
                return None, "merchant_account"
            existing_sub = user.get("google_sub")
            if existing_sub and existing_sub != sub:
                return None, "email"
            if existing_sub != sub:
                db.execute("UPDATE users SET google_sub = ? WHERE id = ?", (sub, user["id"]))
                user["google_sub"] = sub
            if name and (not user.get("nom") or user["nom"] == email.split("@", 1)[0]):
                db.execute("UPDATE users SET nom = ? WHERE id = ?", (name, user["id"]))
                user["nom"] = name
            return user, None
        nom = name or email.split("@", 1)[0]
        cur = db.execute(
            "INSERT INTO users (nom, email, password_hash, role, google_sub) VALUES (?, ?, ?, 'customer', ?)",
            (nom, email, GOOGLE_PASSWORD_MARKER, sub),
        )
        row = db.execute("SELECT * FROM users WHERE id = ?", (cur.lastrowid,)).fetchone()
    return dict(row) if row else None, None


@router.post("/register", status_code=201)
def register(payload: RegisterIn, request: Request, response: Response):
    enforce_register_rate_limit(client_ip(request))
    if payload.role == "merchant" and not config.ALLOW_MERCHANT_SELF_REGISTER:
        raise HTTPException(
            status_code=403,
            detail="Les comptes commerçants sont créés sur demande. Contactez l'administrateur.",
        )
    email = payload.email.strip().lower()
    nom = payload.nom.strip()
    if not nom:
        raise HTTPException(status_code=400, detail="Le nom est requis")
    if not EMAIL_RE.match(email):
        raise HTTPException(status_code=400, detail="Adresse e-mail invalide")
    with get_db() as db:
        exists = db.execute("SELECT id FROM users WHERE email = ?", (email,)).fetchone()
        if exists:
            raise HTTPException(status_code=409, detail="Un compte existe déjà avec cet e-mail")
        cur = db.execute(
            "INSERT INTO users (nom, email, password_hash, role) VALUES (?, ?, ?, ?)",
            (nom, email, hash_password(payload.password), payload.role),
        )
        row = db.execute("SELECT * FROM users WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _auth_response(response, dict(row))


@router.post("/login")
def login(payload: LoginIn, request: Request, response: Response):
    email = payload.email.strip().lower()
    enforce_login_rate_limit(client_ip(request), email)
    with get_db() as db:
        row = db.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
    user = dict(row) if row else None
    if user is not None and user["password_hash"].startswith("!"):
        raise HTTPException(status_code=401, detail=GOOGLE_PASSWORD_MESSAGE)
    if user is None:
        verify_password(payload.password, _DUMMY_PASSWORD_HASH)
        raise HTTPException(status_code=401, detail="E-mail ou mot de passe incorrect")
    if not verify_password(payload.password, user["password_hash"]):
        raise HTTPException(status_code=401, detail="E-mail ou mot de passe incorrect")
    return _auth_response(response, user)


@router.post("/logout")
def logout(response: Response):
    clear_session_cookie(response)
    return {"ok": True}


@router.post("/forgot-password")
def forgot_password(
    payload: ForgotPasswordIn,
    request: Request,
    background: BackgroundTasks,
):
    email = payload.email.strip().lower()
    enforce_password_reset_rate_limit(client_ip(request), email)
    if not EMAIL_RE.match(email):
        raise HTTPException(status_code=400, detail="Adresse e-mail invalide")
    reset_url = ""
    expire_minutes = config.PASSWORD_RESET_EXPIRE_MINUTES
    with get_db() as db:
        row = db.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
        if row is not None and not row["password_hash"].startswith("!"):
            user = dict(row)
            raw_token = secrets.token_urlsafe(32)
            expires_at = (
                dt.datetime.now(dt.timezone.utc) + dt.timedelta(minutes=expire_minutes)
            ).strftime("%Y-%m-%d %H:%M:%S")
            db.execute(
                "UPDATE password_reset_tokens SET used_at = datetime('now') "
                "WHERE user_id = ? AND used_at IS NULL",
                (user["id"],),
            )
            db.execute(
                "INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) "
                "VALUES (?, ?, ?)",
                (user["id"], _token_hash(raw_token), expires_at),
            )
            reset_url = (
                f"{_base_url(request)}/reinitialiser-mot-de-passe.html"
                f"?token={quote(raw_token, safe='')}"
            )
            background.add_task(
                emailer.send_password_reset,
                user["email"],
                user["nom"],
                reset_url,
                expire_minutes,
            )
            if not config.IS_PRODUCTION and not emailer.is_configured():
                logger.info("Lien de réinitialisation (dev) pour %s : %s", email, reset_url)
    return {
        "ok": True,
        "message": "Si un compte existe avec cette adresse, un e-mail de réinitialisation a été envoyé.",
    }


@router.post("/reset-password")
def reset_password(payload: ResetPasswordIn, request: Request):
    enforce_password_reset_rate_limit(client_ip(request), "reset")
    token_hash = _token_hash(payload.token.strip())
    with get_db() as db:
        row = db.execute(
            "SELECT u.* FROM password_reset_tokens t "
            "JOIN users u ON u.id = t.user_id "
            "WHERE t.token_hash = ? AND t.used_at IS NULL "
            "AND t.expires_at > datetime('now')",
            (token_hash,),
        ).fetchone()
        if row is None:
            raise HTTPException(
                status_code=400, detail="Lien de réinitialisation invalide ou expiré"
            )
        user = dict(row)
        db.execute(
            "UPDATE users SET password_hash = ?, token_version = token_version + 1 "
            "WHERE id = ?",
            (hash_password(payload.password), user["id"]),
        )
        db.execute(
            "UPDATE password_reset_tokens SET used_at = datetime('now') "
            "WHERE user_id = ? AND used_at IS NULL",
            (user["id"],),
        )
    return {"ok": True, "message": "Mot de passe mis à jour. Vous pouvez vous connecter."}


@router.post("/change-password")
def change_password(
    payload: ChangePasswordIn,
    request: Request,
    response: Response,
    user: dict = Depends(get_current_user),
):
    if user["password_hash"].startswith("!"):
        raise HTTPException(status_code=400, detail=GOOGLE_PASSWORD_MESSAGE)
    enforce_password_reset_rate_limit(client_ip(request), f"change:{user['id']}")
    if not verify_password(payload.current_password, user["password_hash"]):
        raise HTTPException(status_code=400, detail="Mot de passe actuel incorrect")
    with get_db() as db:
        db.execute(
            "UPDATE users SET password_hash = ?, token_version = token_version + 1 "
            "WHERE id = ?",
            (hash_password(payload.new_password), user["id"]),
        )
        row = db.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
    fresh_user = dict(row)
    token = set_session_cookie(response, fresh_user)
    result = {"ok": True, "user": public_user(fresh_user)}
    if config.ALLOW_BEARER_AUTH:
        result["access_token"] = token
        result["token_type"] = "bearer"
    return result


@router.get("/providers")
def auth_providers():
    return {"google": google_oauth.is_configured()}


@router.get("/google/login")
def google_login(request: Request):
    if not google_oauth.is_configured():
        return _google_error(request, "config")
    state = google_oauth.create_state()
    redirect_uri = _google_redirect_uri(request)
    return RedirectResponse(google_oauth.build_auth_url(state, redirect_uri), status_code=302)


@router.get("/google/callback")
async def google_callback(
    request: Request,
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
):
    if error:
        return _google_error(request, "access_denied" if error == "access_denied" else "google")
    if not google_oauth.is_configured():
        return _google_error(request, "config")
    if not code:
        return _google_error(request, "google")
    if not google_oauth.verify_state(state or ""):
        return _google_error(request, "state")
    try:
        token_payload = await google_oauth.exchange_code(code, _google_redirect_uri(request))
        userinfo = await google_oauth.fetch_userinfo(token_payload["access_token"])
    except Exception:
        return _google_error(request, "exchange")
    if not isinstance(userinfo, dict):
        return _google_error(request, "google")
    user, error_code = _find_or_create_google_user(userinfo)
    if error_code or user is None:
        return _google_error(request, error_code or "google")
    if config.ALLOW_BEARER_AUTH:
        target = f"{_base_url(request)}/login.html#google_token="
        response = RedirectResponse(target, status_code=302)
        token = set_session_cookie(response, user)
        response.headers["location"] = target + quote(token, safe="")
        return response
    response = RedirectResponse(f"{_base_url(request)}/login.html?google=1", status_code=302)
    set_session_cookie(response, user)
    return response


@router.get("/me")
def me(user: dict = Depends(get_current_user)):
    return public_user(user)
