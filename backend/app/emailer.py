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
PAYMENT_STATUS_LABELS = {
    "unpaid": "Non payé",
    "deposit_paid": "Acompte réglé",
    "paid": "Payé",
    "refunded": "Remboursé",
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
                f"Sous-total HT : {order.get('subtotal') or 0} MGA",
                *(
                    [f"Remise : {order.get('discount_amount') or 0} MGA"]
                    if float(order.get("discount_amount") or 0) > 0
                    else []
                ),
                f"TVA ({float(order.get('tva_rate') or 0):g} %) : {order.get('tva_amount') or 0} MGA",
                f"Total TTC : {order.get('total_price') or 0} MGA",
                "",
                f"Consulter la demande : {dashboard_url}",
                "",
                "Forma3D",
            ]
        )
    )
    return _deliver(message)


def send_password_reset(recipient: str, name: str, reset_url: str, expire_minutes: int) -> bool:
    if not _valid_recipient(recipient):
        return False
    message = EmailMessage()
    message["Subject"] = _safe_subject("Réinitialisation de votre mot de passe Forma3D")
    message["From"] = config.SMTP_FROM
    message["To"] = recipient.strip()
    message.set_content(
        "\n".join(
            [
                f"Bonjour {name or ''},".strip(),
                "",
                "Une demande de réinitialisation de votre mot de passe a été reçue.",
                f"Ce lien est valable {expire_minutes} minutes et ne peut être utilisé qu'une fois :",
                "",
                reset_url,
                "",
                "Si vous n'êtes pas à l'origine de cette demande, ignorez cet e-mail.",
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
            f"Sous-total HT : {order.get('subtotal') or 0} MGA",
        ]
    )
    if float(order.get("discount_amount") or 0) > 0:
        lines.append(f"Remise : {order.get('discount_amount') or 0} MGA")
    lines.extend(
        [
            f"TVA ({float(order.get('tva_rate') or 0):g} %) : {order.get('tva_amount') or 0} MGA",
            f"Total TTC : {order.get('total_price') or 0} MGA",
        ]
    )
    if float(order.get("deposit_amount") or 0) > 0:
        lines.append(
            f"Acompte demandé ({float(order.get('deposit_percent') or 0):g} %) : "
            f"{order.get('deposit_amount') or 0} MGA"
        )
    payment_status = order.get("payment_status") or "unpaid"
    lines.append(
        f"Statut du paiement : {PAYMENT_STATUS_LABELS.get(payment_status, payment_status)}"
    )
    if float(order.get("amount_paid") or 0) > 0:
        lines.append(f"Montant payé : {order.get('amount_paid') or 0} MGA")
    if payment_status in ("unpaid", "deposit_paid") and float(order.get("amount_due") or 0) > 0:
        lines.append(f"Reste à payer : {order.get('amount_due') or 0} MGA")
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


def send_payment_receipt(
    recipient: str,
    order: dict,
    payment: dict,
    tracking_url: str,
    pdf_url: str,
) -> bool:
    if not _valid_recipient(recipient):
        return False
    kind_label = "Acompte" if payment.get("kind") == "deposit" else "Solde"
    status_label = PAYMENT_STATUS_LABELS.get(
        payment.get("status") or order.get("payment_status"),
        payment.get("status") or order.get("payment_status") or "",
    )
    simulated = payment.get("simulated", True)
    if simulated:
        intro = [
            f"Un paiement simulé a été enregistré pour votre demande n°{order.get('id')}.",
            "Aucun débit réel n'a été effectué.",
        ]
        reference_label = "Référence simulée"
        subject = f"Paiement simulé reçu — demande n°{order.get('id')} ({kind_label})"
    else:
        intro = [
            f"Un paiement a été reçu pour votre demande n°{order.get('id')}.",
            "Merci pour votre règlement.",
        ]
        reference_label = (
            "Référence Stripe"
            if (payment.get("provider") or "stripe") == "stripe"
            else "Référence"
        )
        subject = f"Paiement reçu — demande n°{order.get('id')} ({kind_label})"
    lines = [
        "Bonjour,",
        "",
        *intro,
        "",
        f"Type : {kind_label}",
        f"Montant réglé : {payment.get('amount') or 0} MGA",
        f"{reference_label} : {payment.get('reference') or ''}",
        f"Statut du paiement : {status_label}",
        f"Total TTC : {order.get('total_price') or 0} MGA",
        f"Montant payé : {order.get('amount_paid') or 0} MGA",
    ]
    if float(order.get("amount_due") or 0) > 0:
        lines.append(f"Reste à payer : {order.get('amount_due') or 0} MGA")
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
    message["Subject"] = _safe_subject(subject)
    message["From"] = config.SMTP_FROM
    message["To"] = recipient.strip()
    message.set_content("\n".join(lines))
    return _deliver(message)
