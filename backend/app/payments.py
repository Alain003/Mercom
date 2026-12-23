import hashlib
import hmac
import time

import httpx

from . import config

ZERO_DECIMAL_CURRENCIES = frozenset(
    {
        "bif",
        "clp",
        "djf",
        "gnf",
        "jpy",
        "kmf",
        "krw",
        "mga",
        "pyg",
        "rwf",
        "ugx",
        "vnd",
        "vuv",
        "xaf",
        "xof",
        "xpf",
    }
)


class PaymentError(Exception):
    def __init__(self, message: str, status_code: int = 502):
        super().__init__(message)
        self.status_code = status_code


class WebhookSignatureError(Exception):
    pass


def is_stripe_mode() -> bool:
    return config.PAYMENT_MODE == "stripe"


def can_checkout() -> bool:
    return is_stripe_mode() and bool(config.STRIPE_SECRET_KEY)


def is_configured() -> bool:
    return (
        is_stripe_mode()
        and bool(config.STRIPE_SECRET_KEY)
        and bool(config.STRIPE_WEBHOOK_SECRET)
    )


def public_config() -> dict:
    stripe = is_stripe_mode()
    currency = (config.STRIPE_CURRENCY or "mga").lower()
    return {
        "mode": "stripe" if stripe else "simulated",
        "provider": "stripe" if stripe else "simulated",
        "configured": is_configured() if stripe else True,
        "checkout_available": can_checkout() if stripe else True,
        "currency": currency.upper(),
    }


def amount_to_minor(amount: float, currency: str) -> int:
    value = float(amount or 0)
    if (currency or "").lower() in ZERO_DECIMAL_CURRENCIES:
        return int(round(value))
    return int(round(value * 100))


def _stripe_request(
    method: str,
    path: str,
    data: dict | None = None,
    idempotency_key: str | None = None,
) -> dict:
    if not config.STRIPE_SECRET_KEY:
        raise PaymentError("Paiement Stripe non configuré (STRIPE_SECRET_KEY manquant).", 503)
    headers = {"Accept": "application/json"}
    if idempotency_key:
        headers["Idempotency-Key"] = idempotency_key[:255]
    payload = None
    if data is not None:
        payload = {key: str(value) for key, value in data.items() if value is not None}
    try:
        with httpx.Client(
            base_url=config.STRIPE_API_BASE,
            auth=(config.STRIPE_SECRET_KEY, ""),
            timeout=config.STRIPE_TIMEOUT_SECONDS,
        ) as client:
            response = client.request(method, path, data=payload, headers=headers)
    except httpx.HTTPError as exc:
        raise PaymentError(f"Impossible de joindre Stripe : {exc}", 502)
    try:
        body = response.json()
    except ValueError:
        body = {}
    if response.status_code >= 400:
        message = ""
        if isinstance(body, dict):
            error = body.get("error")
            if isinstance(error, dict):
                message = str(error.get("message") or "")
            elif error:
                message = str(error)
            if not message:
                message = str(body.get("message") or "")
        if not message:
            message = (response.text or "")[:200] or f"HTTP {response.status_code}"
        raise PaymentError(f"Stripe : {message}", 502)
    if not isinstance(body, dict):
        raise PaymentError("Réponse Stripe invalide", 502)
    return body


def create_checkout_session(
    order: dict,
    kind: str,
    amount: float,
    *,
    success_url: str,
    cancel_url: str,
) -> dict:
    if not can_checkout():
        raise PaymentError("Paiement Stripe non configuré (STRIPE_SECRET_KEY manquant).", 503)
    currency = (config.STRIPE_CURRENCY or "mga").lower()
    unit_amount = amount_to_minor(amount, currency)
    if unit_amount <= 0:
        raise PaymentError("Montant de paiement invalide.", 400)
    order_id = int(order["id"])
    label = "Acompte" if kind == "deposit" else "Solde"
    data = {
        "mode": "payment",
        "success_url": success_url,
        "cancel_url": cancel_url,
        "client_reference_id": f"order-{order_id}-{kind}",
        "line_items[0][quantity]": "1",
        "line_items[0][price_data][currency]": currency,
        "line_items[0][price_data][unit_amount]": str(unit_amount),
        "line_items[0][price_data][product_data][name]": f"Forma3D — Demande n°{order_id} ({label})",
        "metadata[order_id]": str(order_id),
        "metadata[kind]": kind,
    }
    customer_email = (order.get("customer_email") or "").strip()
    if customer_email:
        data["customer_email"] = customer_email
    session = _stripe_request("POST", "/v1/checkout/sessions", data=data)
    session_id = session.get("id")
    checkout_url = session.get("url")
    if not isinstance(session_id, str) or not session_id or not isinstance(checkout_url, str) or not checkout_url:
        raise PaymentError("Réponse Stripe incomplète pour la session Checkout.", 502)
    return {
        "id": session_id,
        "url": checkout_url,
        "payment_intent": session.get("payment_intent") if isinstance(session.get("payment_intent"), str) else "",
        "amount_total": session.get("amount_total"),
        "currency": (session.get("currency") or currency).lower(),
    }


def save_payment_session(
    db,
    order_id: int,
    kind: str,
    amount: float,
    currency: str,
    session_id: str,
    payment_intent: str = "",
) -> dict:
    db.execute(
        "INSERT INTO payment_sessions (order_id, kind, amount, currency, session_id, payment_intent) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        (order_id, kind, float(amount), currency.lower(), session_id, payment_intent or ""),
    )
    row = db.execute(
        "SELECT * FROM payment_sessions WHERE session_id = ?", (session_id,)
    ).fetchone()
    return dict(row)


def create_refund(session_row: dict, idempotency_key: str | None = None) -> dict:
    if not can_checkout():
        raise PaymentError("Paiement Stripe non configuré (STRIPE_SECRET_KEY manquant).", 503)
    payment_intent = (session_row.get("payment_intent") or "").strip()
    if not payment_intent:
        raise PaymentError("Référence Stripe (payment_intent) introuvable pour le remboursement.", 502)
    currency = session_row.get("currency") or config.STRIPE_CURRENCY
    amount = amount_to_minor(session_row.get("amount") or 0, currency)
    if amount <= 0:
        raise PaymentError("Montant à rembourser invalide.", 400)
    data = {"payment_intent": payment_intent, "amount": str(amount)}
    key = idempotency_key or f"refund-{session_row.get('session_id') or payment_intent}"
    refund = _stripe_request("POST", "/v1/refunds", data=data, idempotency_key=key)
    return {
        "id": refund.get("id") if isinstance(refund.get("id"), str) else "",
        "status": refund.get("status") if isinstance(refund.get("status"), str) else "",
        "amount": refund.get("amount"),
    }


def verify_webhook_signature(
    payload: bytes,
    signature_header: str | None,
    *,
    secret: str | None = None,
    tolerance: int | None = None,
    now: float | None = None,
) -> None:
    secret = config.STRIPE_WEBHOOK_SECRET if secret is None else secret
    if not secret:
        raise PaymentError("Webhook Stripe non configuré (STRIPE_WEBHOOK_SECRET manquant).", 503)
    if not signature_header:
        raise WebhookSignatureError("Signature Stripe manquante")
    timestamp = None
    signatures: list[str] = []
    for part in signature_header.split(","):
        key, _, value = part.strip().partition("=")
        if key == "t":
            timestamp = value
        elif key == "v1" and value:
            signatures.append(value)
    if not timestamp or not signatures:
        raise WebhookSignatureError("Signature Stripe invalide")
    try:
        timestamp_int = int(timestamp)
    except ValueError:
        raise WebhookSignatureError("Signature Stripe invalide")
    max_age = config.STRIPE_WEBHOOK_TOLERANCE_SECONDS if tolerance is None else tolerance
    current = time.time() if now is None else now
    if max_age and abs(current - timestamp_int) > max_age:
        raise WebhookSignatureError("Signature Stripe expirée")
    signed_payload = f"{timestamp_int}.".encode("utf-8") + payload
    expected = hmac.new(secret.encode("utf-8"), signed_payload, hashlib.sha256).hexdigest()
    if not any(hmac.compare_digest(expected, candidate) for candidate in signatures):
        raise WebhookSignatureError("Signature Stripe invalide")
