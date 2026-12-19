"""Connexion Google (OAuth 2.0 — flux « Authorization Code ») pour les clients.

Le flux est entièrement côté serveur :
1. /api/auth/google/login redirige le navigateur vers Google avec un paramètre
   `state` signé (JWT court, anti-CSRF) ;
2. Google redirige vers /api/auth/google/callback avec un code ;
3. le backend échange le code contre un jeton d'accès, lit le profil via
   l'endpoint userinfo, puis crée (ou relie) un compte client et renvoie
   l'utilisateur vers le frontend avec un jeton applicatif.
"""

import datetime as dt
import secrets
from urllib.parse import urlencode

import httpx
import jwt

from . import config

GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_USERINFO_URL = "https://www.googleapis.com/oauth2/v3/userinfo"
GOOGLE_SCOPE = "openid email profile"
GOOGLE_STATE_PURPOSE = "google_oauth"
GOOGLE_STATE_TTL_MINUTES = 10


def is_configured() -> bool:
    return bool(config.GOOGLE_CLIENT_ID and config.GOOGLE_CLIENT_SECRET)


def create_state() -> str:
    now = dt.datetime.now(dt.timezone.utc)
    payload = {
        "purpose": GOOGLE_STATE_PURPOSE,
        "nonce": secrets.token_urlsafe(16),
        "iat": now,
        "exp": now + dt.timedelta(minutes=GOOGLE_STATE_TTL_MINUTES),
    }
    return jwt.encode(payload, config.SECRET_KEY, algorithm=config.JWT_ALGORITHM)


def verify_state(state: str) -> bool:
    if not state:
        return False
    try:
        payload = jwt.decode(state, config.SECRET_KEY, algorithms=[config.JWT_ALGORITHM])
    except Exception:
        return False
    return payload.get("purpose") == GOOGLE_STATE_PURPOSE


def build_auth_url(state: str, redirect_uri: str) -> str:
    params = {
        "client_id": config.GOOGLE_CLIENT_ID,
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": GOOGLE_SCOPE,
        "state": state,
        "access_type": "online",
        "prompt": "select_account",
    }
    return f"{GOOGLE_AUTH_URL}?{urlencode(params)}"


async def exchange_code(code: str, redirect_uri: str) -> dict:
    data = {
        "code": code,
        "client_id": config.GOOGLE_CLIENT_ID,
        "client_secret": config.GOOGLE_CLIENT_SECRET,
        "redirect_uri": redirect_uri,
        "grant_type": "authorization_code",
    }
    async with httpx.AsyncClient(timeout=10.0) as client:
        response = await client.post(
            GOOGLE_TOKEN_URL, data=data, headers={"Accept": "application/json"}
        )
        response.raise_for_status()
        payload = response.json()
    if not payload.get("access_token"):
        raise ValueError("Réponse Google invalide : jeton d'accès absent")
    return payload


async def fetch_userinfo(access_token: str) -> dict:
    async with httpx.AsyncClient(timeout=10.0) as client:
        response = await client.get(
            GOOGLE_USERINFO_URL,
            headers={
                "Authorization": f"Bearer {access_token}",
                "Accept": "application/json",
            },
        )
        response.raise_for_status()
        return response.json()
