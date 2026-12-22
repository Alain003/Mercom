import logging
import re
import smtplib
import ssl
from email.message import EmailMessage

from . import config

logger = logging.getLogger(__name__)
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
STATUS_LABELS = {
    "pending": "En attente",
    "accepted": "Acceptée",
    "refused": "Refusée",
    "completed": "Terminée",
}


def is_configured() -> bool:
    return bool(config.SMTP_HOST and config.SMTP_FROM)


def _safe_subject(value: str) -> str:
    return " ".join(str(value or "").split())[:180]


def _valid_recipient(value: str) -> bool:
    return bool(value and EMAIL_RE.match(value.strip()))


def _deliver(message: EmailMessage) -> bool:
    if not is_configured():
        return False
    try:
        context = ssl.create_default_context()
        if config.SMTP_SSL:
            smtp = smtplib.SMTP_SSL(
                config.SMTP_HOST, config.SMTP_PORT, timeout=10, context=context
            )
        else:
            smtp = smtplib.SMTP(config.SMTP_HOST, config.SMTP_PORT, timeout=10)
        with smtp:
            smtp.ehlo()
            if config.SMTP_STARTTLS and not config.SMTP_SSL:
                smtp.starttls(context=context)
                smtp.ehlo()
            if config.SMTP_USERNAME:
                smtp.login(config.SMTP_USERNAME, config.SMTP_PASSWORD)
            smtp.send_message(message)
        return True
    except Exception as exc:
        logger.warning(
            "Envoi e-mail impossible vers %s via %s (%s)",
            message.get("To", "?"),
            config.SMTP_HOST,
            type(exc).__name__,
        )
        return False


def send_order_created(recipient: str, order: dict, dashboard_url: str) -> bool:
    if not _valid_recipient(recipient):
        return False
    message = EmailMessage()
    message["Subject"] = _safe_subject(
        f"Nouvelle demande de devis n°{order.get('id')} — {order.get('product_nom') or 'Produit'}"
    )
    message["From"] = config.SMTP_FROM
    message["To"] = recipient.strip()
    message.set_content(
        "\n".join(
            [
                f"Bonjour {order.get('merchant_nom') or ''},".strip(),
                "",
                f"Une nouvelle demande de devis n°{order.get('id')} a été reçue.",
                "",
                f"Produit : {order.get('product_nom') or ''}",
                f"Client : {order.get('customer_name') or ''} <{order.get('customer_email') or ''}>",
                f"Quantité : {order.get('quantity') or 0}",
                f"Total estimé : {order.get('total_price') or 0} MGA",
                "",
                f"Consulter la demande : {dashboard_url}",
                "",
                "Forma3D",
            ]
        )
    )
    return _deliver(message)


def send_order_updated(
    recipient: str,
    order: dict,
    tracking_url: str,
    pdf_url: str,
) -> bool:
    if not _valid_recipient(recipient):
        return False
    status = STATUS_LABELS.get(order.get("status"), order.get("status") or "")
    lines = [
        "Bonjour,",
        "",
        f"Votre demande de devis n°{order.get('id')} a été mise à jour.",
        "",
        f"Nouveau statut : {status}",
    ]
    reply = str(order.get("merchant_reply") or "").strip()
    if reply:
        lines.extend(["", "Réponse du commerçant :", reply])
    lines.extend(
        [
            "",
            f"Suivre la demande : {tracking_url}",
            f"Télécharger le devis PDF : {pdf_url}",
            "",
            "Forma3D",
        ]
    )
    message = EmailMessage()
    message["Subject"] = _safe_subject(f"Votre demande de devis n°{order.get('id')} — {status}")
    message["From"] = config.SMTP_FROM
    message["To"] = recipient.strip()
    message.set_content("\n".join(lines))
    return _deliver(message)
