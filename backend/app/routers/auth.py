import re
from urllib.parse import urlencode

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import RedirectResponse

from .. import config, google_oauth
from ..database import get_db
from ..schemas import LoginIn, RegisterIn
from ..security import (
    create_access_token,
    get_current_user,
    hash_password,
    public_user,
    verify_password,
)

router = APIRouter(prefix="/auth", tags=["auth"])

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
GOOGLE_PASSWORD_MARKER = "!google-oauth"
GOOGLE_PASSWORD_MESSAGE = (
    "Ce compte utilise la connexion Google. Utilisez le bouton « Continuer avec Google »."
)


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
def register(payload: RegisterIn):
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
    user = dict(row)
    return {
        "access_token": create_access_token(user),
        "token_type": "bearer",
        "user": public_user(user),
    }


@router.post("/login")
def login(payload: LoginIn):
    email = payload.email.strip().lower()
    with get_db() as db:
        row = db.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
    user = dict(row) if row else None
    if user is not None and user["password_hash"].startswith("!"):
        raise HTTPException(status_code=401, detail=GOOGLE_PASSWORD_MESSAGE)
    if user is None or not verify_password(payload.password, user["password_hash"]):
        raise HTTPException(status_code=401, detail="E-mail ou mot de passe incorrect")
    return {
        "access_token": create_access_token(user),
        "token_type": "bearer",
        "user": public_user(user),
    }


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
    token = create_access_token(user)
    return RedirectResponse(
        f"{_base_url(request)}/login.html#google_token={token}", status_code=302
    )


@router.get("/me")
def me(user: dict = Depends(get_current_user)):
    return public_user(user)
