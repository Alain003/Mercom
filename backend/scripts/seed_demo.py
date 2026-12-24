"""Installe une démo dans la base locale (comptes + 2 produits publiés).

Usage :
    .venv/Scripts/python backend/scripts/seed_demo.py
"""

import sys
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from sample_glb import build_sample_glb

from app import config
from app.database import get_db, init_db
from app.glb import list_materials
from app.security import hash_password

MERCHANT_EMAIL = "demo@forma3d.fr"
MERCHANT_PASSWORD = "demo1234"
CUSTOMER_EMAIL = "client@forma3d.fr"
CUSTOMER_PASSWORD = "client1234"


def main() -> None:
    init_db()
    glb_bytes = build_sample_glb()
    material_names = {m["name"] for m in list_materials(glb_bytes)}

    with get_db() as db:
        if db.execute("SELECT id FROM users WHERE email = ?", (MERCHANT_EMAIL,)).fetchone():
            print("Démo déjà installée (demo@forma3d.fr existe). Rien à faire.")
            return

        merchant_id = db.execute(
            "INSERT INTO users (nom, email, password_hash, role) VALUES (?, ?, ?, 'merchant')",
            ("Atelier Démo", MERCHANT_EMAIL, hash_password(MERCHANT_PASSWORD)),
        ).lastrowid
        db.execute(
            "INSERT INTO users (nom, email, password_hash, role) VALUES (?, ?, ?, 'customer')",
            ("Client Démo", CUSTOMER_EMAIL, hash_password(CUSTOMER_PASSWORD)),
        )

        def add_product(nom, description, categorie, base_price, slots_spec):
            for spec in slots_spec:
                assert spec["material_name"] in material_names, spec["material_name"]
            filename = f"{uuid.uuid4().hex}.glb"
            (config.MODELS_DIR / filename).write_bytes(glb_bytes)
            product_id = db.execute(
                "INSERT INTO products (merchant_id, nom, description, categorie, glb_filename, "
                "base_price, is_published) VALUES (?, ?, ?, ?, ?, ?, 1)",
                (merchant_id, nom, description, categorie, filename, base_price),
            ).lastrowid
            for position, spec in enumerate(slots_spec):
                slot_type = spec["slot_type"]
                options = spec.get("options", [])
                default_value = None
                if slot_type in ("color", "finish"):
                    default_value = next(
                        opt["value"] for opt in options if opt.get("is_default")
                    )
                slot_id = db.execute(
                    "INSERT INTO customization_slots (product_id, material_name, label, slot_type, "
                    "default_value, allow_image, image_price_delta, position) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        product_id,
                        spec["material_name"],
                        spec["label"],
                        slot_type,
                        default_value,
                        1 if slot_type == "image" else 0,
                        float(spec.get("image_price_delta", 0.0)) if slot_type == "image" else 0.0,
                        position,
                    ),
                ).lastrowid
                if slot_type in ("color", "finish"):
                    for opt in options:
                        db.execute(
                            "INSERT INTO slot_options (slot_id, label, value, price_delta, is_default) "
                            "VALUES (?, ?, ?, ?, ?)",
                            (
                                slot_id,
                                opt["label"],
                                opt["value"],
                                float(opt.get("price_delta", 0.0)),
                                1 if opt.get("is_default") else 0,
                            ),
                        )
            return product_id

        add_product(
            "Console LUMEN",
            "Console de bureau personnalisable : choisissez la teinte du boîtier, la finition du bouton "
            "et imprimez votre visuel sur la plaque supérieure.",
            "Électronique",
            89.0,
            [
                {
                    "material_name": "Corps",
                    "label": "Boîtier",
                    "slot_type": "color",
                    "options": [
                        {"label": "Gris acier", "value": "#5a6672", "price_delta": 0, "is_default": True},
                        {"label": "Noir mat", "value": "#1b1d20", "price_delta": 0},
                        {"label": "Bleu nuit", "value": "#1f3a5f", "price_delta": 10},
                        {"label": "Rouge brique", "value": "#b23a2f", "price_delta": 10},
                        {"label": "Ivoire", "value": "#efe6d2", "price_delta": 5},
                    ],
                },
                {
                    "material_name": "Plaque",
                    "label": "Plaque supérieure",
                    "slot_type": "image",
                    "image_price_delta": 15.0,
                },
                {
                    "material_name": "Bouton",
                    "label": "Bouton",
                    "slot_type": "finish",
                    "options": [
                        {"label": "Mat", "value": "mat", "price_delta": 0, "is_default": True},
                        {"label": "Satin", "value": "satin", "price_delta": 5},
                        {"label": "Brillant", "value": "brillant", "price_delta": 8},
                        {"label": "Métallique", "value": "metallique", "price_delta": 12},
                    ],
                },
            ],
        )
        add_product(
            "Boîtier NOMADE",
            "Boîtier compact à personnaliser : couleur du châssis, couleur du bouton et visuel "
            "personnalisé sur la plaque signalétique.",
            "Accessoires",
            45.0,
            [
                {
                    "material_name": "Corps",
                    "label": "Châssis",
                    "slot_type": "color",
                    "options": [
                        {"label": "Gris acier", "value": "#5a6672", "price_delta": 0, "is_default": True},
                        {"label": "Vert forêt", "value": "#2f5d46", "price_delta": 6},
                        {"label": "Sable", "value": "#c9b38c", "price_delta": 6},
                    ],
                },
                {
                    "material_name": "Plaque",
                    "label": "Plaque signalétique",
                    "slot_type": "image",
                    "image_price_delta": 10.0,
                },
                {
                    "material_name": "Bouton",
                    "label": "Bouton",
                    "slot_type": "color",
                    "options": [
                        {"label": "Rouge", "value": "#c0392b", "price_delta": 0, "is_default": True},
                        {"label": "Vert", "value": "#27ae60", "price_delta": 0},
                        {"label": "Jaune", "value": "#f1c40f", "price_delta": 0},
                    ],
                },
            ],
        )

    print("Démo installée avec succès.")
    print(f"  Commerçant : {MERCHANT_EMAIL} / {MERCHANT_PASSWORD}")
    print(f"  Client     : {CUSTOMER_EMAIL} / {CUSTOMER_PASSWORD}")
    print("  Produits publiés : Console LUMEN, Boîtier NOMADE")


if __name__ == "__main__":
    main()
