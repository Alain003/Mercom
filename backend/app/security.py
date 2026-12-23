import datetime as dt
import hashlib
import hmac
import secrets

import jwt
from fastapi import Depends, HTTPException, Request, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from . import config
from .database import get_db

_bearer = HTTPBearer(auto_error=False)
ORDER_TRACK_PURPOSE = "order-track"


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    n, r, p = 2**14, 8, 1
    derived = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=n, r=r, p=p, dklen=64)
    return f"scrypt${n}${r}${p}${salt.hex()}${derived.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        algo, n, r, p, salt_hex, hash_hex = stored.split("$")
        if algo != "scrypt":
            return False
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(hash_hex)
        derived = hashlib.scrypt(
            password.encode("utf-8"),
            salt=salt,
            n=int(n),
            r=int(r),
            p=int(p),
            dklen=len(expected),
        )
        return hmac.compare_digest(derived, expected)
    except Exception:
        return False


def create_access_token(user: dict) -> str:
    now = dt.datetime.now(dt.timezone.utc)
    payload = {
        "sub": str(user["id"]),
        "role": user["role"],
        "ver": int(user.get("token_version") or 0),
        "iat": now,
        "exp": now + dt.timedelta(minutes=config.JWT_EXPIRE_MINUTES),
    }
    return jwt.encode(payload, config.SECRET_KEY, algorithm=config.JWT_ALGORITHM)


def set_session_cookie(response: Response, user: dict) -> str:
    token = create_access_token(user)
    response.set_cookie(
        key=config.AUTH_COOKIE_NAME,
        value=token,
        max_age=max(1, config.JWT_EXPIRE_MINUTES * 60),
        httponly=True,
        secure=config.COOKIE_SECURE,
        samesite="lax",
        path="/",
    )
    return token


def clear_session_cookie(response: Response) -> None:
    response.delete_cookie(
        key=config.AUTH_COOKIE_NAME,
        httponly=True,
        secure=config.COOKIE_SECURE,
        samesite="lax",
        path="/",
    )


def create_order_track_token(order_id: int) -> str:
    now = dt.datetime.now(dt.timezone.utc)
    payload = {
        "purpose": ORDER_TRACK_PURPOSE,
        "order_id": int(order_id),
        "iat": now,
        "exp": now + dt.timedelta(days=config.ORDER_TRACK_EXPIRE_DAYS),
    }
    return jwt.encode(payload, config.SECRET_KEY, algorithm=config.JWT_ALGORITHM)


def verify_order_track_token(token: str) -> int | None:
    if not token:
        return None
    try:
        payload = jwt.decode(token, config.SECRET_KEY, algorithms=[config.JWT_ALGORITHM])
        if payload.get("purpose") != ORDER_TRACK_PURPOSE:
            return None
        order_id = int(payload.get("order_id"))
    except Exception:
        return None
    return order_id if order_id > 0 else None


def _user_from_token(token: str) -> dict | None:
    try:
        payload = jwt.decode(token, config.SECRET_KEY, algorithms=[config.JWT_ALGORITHM])
        user_id = int(payload.get("sub"))
        token_version = int(payload.get("ver") or 0)
    except Exception:
        return None
    with get_db() as db:
        row = db.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    if row is None:
        return None
    user = dict(row)
    if int(user.get("token_version") or 0) != token_version:
        return None
    return user


def get_current_user_optional(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
) -> dict | None:
    token = None
    if credentials is not None and config.ALLOW_BEARER_AUTH:
        token = credentials.credentials
    if not token:
        token = request.cookies.get(config.AUTH_COOKIE_NAME)
    if not token:
        return None
    return _user_from_token(token)


def get_current_user(user: dict | None = Depends(get_current_user_optional)) -> dict:
    if user is None:
        raise HTTPException(status_code=401, detail="Authentification requise")
    return user


def require_merchant(user: dict = Depends(get_current_user)) -> dict:
    if user["role"] != "merchant":
        raise HTTPException(status_code=403, detail="Espace réservé aux commerçants")
    return user


def public_user(user: dict) -> dict:
    return {
        "id": user["id"],
        "nom": user["nom"],
        "email": user["email"],
        "role": user["role"],
    }
