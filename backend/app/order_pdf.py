import io
import json
from datetime import datetime, timezone
from pathlib import Path
from xml.sax.saxutils import escape

from PIL import Image as PILImage
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import (
    Image as ReportLabImage,
)
from reportlab.platypus import (
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)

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


def _format_date(value) -> str:
    raw = str(value or "").strip()
    if not raw:
        return "—"
    try:
        normalized = raw if "T" in raw else raw.replace(" ", "T", 1)
        parsed = datetime.fromisoformat(normalized.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        parsed = parsed.astimezone()
        return parsed.strftime("%d/%m/%Y %H:%M")
    except (TypeError, ValueError):
        return raw


def _money(value) -> str:
    try:
        amount = float(value)
    except (TypeError, ValueError):
        amount = 0.0
    return f"{amount:,.2f}".replace(",", " ").replace(".", ",") + " MGA"


def _text(value) -> str:
    return escape(str(value or "")).replace("\n", "<br/>")


def _preview_flowable(path: Path | None):
    if path is None or not path.is_file():
        return None
    try:
        with PILImage.open(path) as source:
            source.load()
            if source.mode in ("RGBA", "LA") or "transparency" in source.info:
                rgba = source.convert("RGBA")
                background = PILImage.new("RGB", rgba.size, (13, 21, 31))
                background.paste(rgba, mask=rgba.getchannel("A"))
                image = background
            else:
                image = source.convert("RGB")
            image.thumbnail((1600, 1600), PILImage.Resampling.LANCZOS)
            buffer = io.BytesIO()
            image.save(buffer, "PNG", optimize=True)
            buffer.seek(0)
            width_px, height_px = image.size
    except Exception:
        return None
    max_width = 170 * mm
    max_height = 88 * mm
    width = max_width
    height = width * height_px / max(1, width_px)
    if height > max_height:
        height = max_height
        width = height * width_px / max(1, height_px)
    flowable = ReportLabImage(buffer, width=width, height=height)
    flowable.hAlign = "CENTER"
    return flowable


def build_order_pdf(row: dict, preview_path: Path | None) -> bytes:
    styles = getSampleStyleSheet()
    normal = styles["Normal"]
    small = ParagraphStyle(
        "Small",
        parent=normal,
        fontSize=8,
        leading=11,
        textColor=colors.HexColor("#64748b"),
    )
    heading = ParagraphStyle(
        "Heading",
        parent=normal,
        fontSize=13,
        leading=17,
        textColor=colors.HexColor("#0f172a"),
        spaceAfter=4,
    )
    body = ParagraphStyle(
        "Body",
        parent=normal,
        fontSize=9,
        leading=13,
        textColor=colors.HexColor("#1e293b"),
    )
    cell_style = ParagraphStyle(
        "Cell",
        parent=normal,
        fontSize=8.5,
        leading=11,
        textColor=colors.HexColor("#1e293b"),
    )

    def cell(value, bold=False, align=None):
        content = _text(value)
        if bold:
            content = "<b>" + content + "</b>"
        if align:
            content = f'<para alignment="{align}">{content}</para>'
        return Paragraph(content, cell_style)

    order_id = row["id"]
    story = []
    header = Table(
        [
            [
                Paragraph(
                    '<font color="#4f8cff" size="20"><b>Forma3D</b></font>'
                    '<br/><font color="#64748b" size="8">Configurateur 3D</font>',
                    normal,
                ),
                Paragraph(
                    '<para alignment="right"><font size="16" color="#0f172a"><b>DEVIS</b></font>'
                    f'<br/><font size="9" color="#64748b">F3D-{order_id}</font></para>',
                    normal,
                ),
            ]
        ],
        colWidths=[95 * mm, 85 * mm],
    )
    header.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP")]))
    story.extend([header, Spacer(1, 8 * mm)])

    merchant = row.get("merchant_nom") or "Commerçant"
    merchant_email = row.get("merchant_email") or ""
    customer = row.get("customer_name") or ""
    customer_email = row.get("customer_email") or ""
    status = STATUS_LABELS.get(row.get("status"), row.get("status") or "")
    meta = Table(
        [
            [
                cell("Date", bold=True),
                cell(_format_date(row.get("created_at"))),
                cell("Statut", bold=True),
                cell(status),
            ],
            [
                cell("Commerçant", bold=True),
                cell(merchant + (f"\n{merchant_email}" if merchant_email else "")),
                cell("Client", bold=True),
                cell(customer + (f"\n{customer_email}" if customer_email else "")),
            ],
        ],
        colWidths=[25 * mm, 63 * mm, 22 * mm, 70 * mm],
    )
    meta.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#f8fafc")),
                ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#e2e8f0")),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 6),
                ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
            ]
        )
    )
    story.extend([meta, Spacer(1, 7 * mm)])

    story.append(Paragraph(_text(row.get("product_nom") or "Produit"), heading))
    share_code = row.get("share_code") or ""
    if share_code and (row.get("product_type") or "customizable") != "simple":
        story.append(Paragraph("Configuration : " + _text(share_code), small))
    story.append(Spacer(1, 4 * mm))

    preview = _preview_flowable(preview_path)
    if preview is not None:
        story.extend([preview, Spacer(1, 5 * mm)])

    try:
        selections = json.loads(row.get("selections_json") or "[]")
    except (TypeError, ValueError):
        selections = []
    if not isinstance(selections, list):
        selections = []
    deltas = 0.0
    rows = [[cell("Surface", bold=True), cell("Choix", bold=True), cell("Supplément", bold=True, align="RIGHT")]]
    unit_price = float(row.get("unit_price") or 0)
    for entry in selections:
        if not isinstance(entry, dict):
            continue
        try:
            delta = float(entry.get("price_delta") or 0)
        except (TypeError, ValueError):
            delta = 0.0
        deltas += delta
        label = entry.get("label") or ("Image client" if entry.get("slot_type") == "image" else "—")
        if entry.get("slot_kind") == "model":
            if entry.get("slot_type") == "text":
                label = (
                    f'Texte « {entry.get("text") or ""} » — '
                    f'{entry.get("label") or ""} ({entry.get("color") or ""})'
                )
            else:
                label = f'Pièce 3D : {entry.get("label") or "variante"}'
        rows.append(
            [
                cell(entry.get("slot_label") or entry.get("material_name") or "Surface"),
                cell(label),
                cell(_money(delta) if delta else "Inclus", align="RIGHT"),
            ]
        )
    rows.append(
        [
            cell("Prix de base", bold=True),
            cell(row.get("product_nom") or "Produit"),
            cell(_money(unit_price - deltas), align="RIGHT"),
        ]
    )
    rows.append(
        [
            cell("Prix unitaire configuré", bold=True),
            cell(""),
            cell(_money(unit_price), bold=True, align="RIGHT"),
        ]
    )
    table = Table(rows, colWidths=[55 * mm, 90 * mm, 35 * mm], repeatRows=1)
    table.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#e8eef6")),
                ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#e2e8f0")),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 6),
                ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
            ]
        )
    )
    story.extend([table, Spacer(1, 6 * mm)])

    def num(key, default=0.0):
        try:
            value = row.get(key)
            return float(value) if value is not None else float(default)
        except (TypeError, ValueError):
            return float(default)

    quantity = int(row.get("quantity") or 0)
    unit_price_value = num("unit_price")
    subtotal_value = num("subtotal", round(unit_price_value * quantity, 2))
    discount_type = row.get("discount_type") or ""
    discount_value = num("discount_value")
    discount_amount = num("discount_amount")
    tva_rate = num("tva_rate")
    tva_amount = num("tva_amount", round((subtotal_value - discount_amount) * tva_rate / 100, 2))
    total_ttc = num("total_price")
    deposit_percent = num("deposit_percent")
    deposit_amount = num("deposit_amount")
    amount_paid = num("amount_paid")
    payment_status = row.get("payment_status") or "unpaid"
    if payment_status in ("paid", "refunded"):
        amount_due = 0.0
    elif payment_status == "deposit_paid":
        amount_due = max(0.0, round(total_ttc - amount_paid, 2))
    elif deposit_amount > 0:
        amount_due = max(0.0, round(deposit_amount - amount_paid, 2))
    else:
        amount_due = max(0.0, round(total_ttc - amount_paid, 2))

    total_rows = [
        [cell("Quantité", bold=True), cell(str(quantity), align="RIGHT")],
        [cell("Prix unitaire HT", bold=True), cell(_money(unit_price_value), align="RIGHT")],
        [cell("Sous-total HT", bold=True), cell(_money(subtotal_value), align="RIGHT")],
    ]
    total_index = len(total_rows)
    if discount_amount > 0:
        if discount_type == "percent":
            discount_label = f"Remise ({discount_value:g} %)"
        else:
            discount_label = "Remise"
        total_rows.append(
            [cell(discount_label, bold=True), cell("- " + _money(discount_amount), align="RIGHT")]
        )
    total_rows.append(
        [
            cell(f"TVA ({tva_rate:g} %)", bold=True),
            cell(_money(tva_amount), align="RIGHT"),
        ]
    )
    total_rows.append(
        [cell("Total TTC", bold=True), cell(_money(total_ttc), bold=True, align="RIGHT")]
    )
    grand_total_index = len(total_rows) - 1
    if deposit_amount > 0:
        total_rows.append(
            [
                cell(f"Acompte demandé ({deposit_percent:g} %)", bold=True),
                cell(_money(deposit_amount), align="RIGHT"),
            ]
        )
    if amount_paid > 0 or payment_status != "unpaid":
        total_rows.append(
            [cell("Montant payé", bold=True), cell(_money(amount_paid), align="RIGHT")]
        )
        if payment_status not in ("paid", "refunded"):
            total_rows.append(
                [cell("Reste à payer", bold=True), cell(_money(amount_due), align="RIGHT")]
            )
        total_rows.append(
            [
                cell("Statut du paiement", bold=True),
                cell(
                    PAYMENT_STATUS_LABELS.get(payment_status, payment_status),
                    align="RIGHT",
                ),
            ]
        )
        if row.get("payment_reference"):
            total_rows.append(
                [
                    cell("Référence", bold=True),
                    cell(str(row.get("payment_reference")), align="RIGHT"),
                ]
            )
    totals = Table(total_rows, colWidths=[55 * mm, 45 * mm], hAlign="RIGHT")
    totals.setStyle(
        TableStyle(
            [
                ("LINEABOVE", (0, total_index), (-1, total_index), 0.6, colors.HexColor("#cbd5e1")),
                (
                    "LINEABOVE",
                    (0, grand_total_index),
                    (-1, grand_total_index),
                    0.8,
                    colors.HexColor("#94a3b8"),
                ),
                ("LEFTPADDING", (0, 0), (-1, -1), 6),
                ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                ("TOPPADDING", (0, 0), (-1, -1), 4),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
            ]
        )
    )
    story.extend([totals, Spacer(1, 7 * mm)])

    message = str(row.get("message") or "").strip()
    reply = str(row.get("merchant_reply") or "").strip()
    if message:
        story.extend(
            [
                Paragraph("<b>Message du client</b>", body),
                Paragraph(_text(message), body),
                Spacer(1, 4 * mm),
            ]
        )
    if reply:
        story.extend(
            [
                Paragraph("<b>Réponse du commerçant</b>", body),
                Paragraph(_text(reply), body),
                Spacer(1, 4 * mm),
            ]
        )

    story.append(Paragraph("Document généré automatiquement par Forma3D.", small))
    output = io.BytesIO()
    document = SimpleDocTemplate(
        output,
        pagesize=A4,
        leftMargin=15 * mm,
        rightMargin=15 * mm,
        topMargin=15 * mm,
        bottomMargin=15 * mm,
        title=f"Devis F3D-{order_id}",
        author="Forma3D",
    )
    document.build(story)
    return output.getvalue()
