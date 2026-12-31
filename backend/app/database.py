import sqlite3
from contextlib import contextmanager
from typing import Iterator

from . import config

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nom TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('merchant', 'customer')),
    google_sub TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    merchant_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    nom TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    categorie TEXT NOT NULL DEFAULT '',
    glb_filename TEXT,
    product_type TEXT NOT NULL DEFAULT 'customizable',
    base_price REAL NOT NULL DEFAULT 0,
    is_published INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS product_media (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('image', 'video')),
    filename TEXT NOT NULL,
    original_name TEXT NOT NULL DEFAULT '',
    content_type TEXT NOT NULL,
    size INTEGER NOT NULL DEFAULT 0,
    position INTEGER NOT NULL DEFAULT 0,
    is_thumbnail INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS customization_slots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    material_name TEXT NOT NULL,
    label TEXT NOT NULL,
    slot_type TEXT NOT NULL CHECK (slot_type IN ('color', 'finish', 'image')),
    default_value TEXT,
    allow_image INTEGER NOT NULL DEFAULT 0,
    image_price_delta REAL NOT NULL DEFAULT 0,
    position INTEGER NOT NULL DEFAULT 0,
    UNIQUE (product_id, material_name)
);

CREATE TABLE IF NOT EXISTS slot_options (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slot_id INTEGER NOT NULL REFERENCES customization_slots(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    value TEXT NOT NULL,
    price_delta REAL NOT NULL DEFAULT 0,
    is_default INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS texture_uploads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    slot_id INTEGER NOT NULL,
    filename TEXT NOT NULL,
    original_name TEXT NOT NULL DEFAULT '',
    content_type TEXT NOT NULL DEFAULT 'image/png',
    size INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS preset_images (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    material_name TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    filename TEXT NOT NULL,
    original_name TEXT NOT NULL DEFAULT '',
    content_type TEXT NOT NULL DEFAULT 'image/png',
    size INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS model_slots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    slot_type TEXT NOT NULL CHECK (slot_type IN ('part', 'text')),
    label TEXT NOT NULL,
    anchor_name TEXT NOT NULL,
    replace_node_name TEXT NOT NULL DEFAULT '',
    transform_json TEXT NOT NULL DEFAULT '{"position":[0,0,0],"rotation":[0,0,0],"scale":[1,1,1]}',
    max_length INTEGER NOT NULL DEFAULT 12,
    text_size REAL NOT NULL DEFAULT 0.25,
    text_depth REAL NOT NULL DEFAULT 0.04,
    position INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS model_slot_options (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slot_id INTEGER NOT NULL REFERENCES model_slots(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    value TEXT NOT NULL DEFAULT '',
    glb_filename TEXT NOT NULL DEFAULT '',
    original_name TEXT NOT NULL DEFAULT '',
    size INTEGER NOT NULL DEFAULT 0,
    price_delta REAL NOT NULL DEFAULT 0,
    is_default INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    position INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS configurations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    share_code TEXT NOT NULL UNIQUE,
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    nom TEXT NOT NULL DEFAULT '',
    selections_json TEXT NOT NULL DEFAULT '[]',
    total_price REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    configuration_id INTEGER NOT NULL REFERENCES configurations(id) ON DELETE CASCADE,
    customer_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    customer_name TEXT NOT NULL,
    customer_email TEXT NOT NULL,
    quantity INTEGER NOT NULL DEFAULT 1,
    message TEXT NOT NULL DEFAULT '',
    unit_price REAL NOT NULL DEFAULT 0,
    total_price REAL NOT NULL DEFAULT 0,
    preview_filename TEXT,
    merchant_reply TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'refused', 'completed')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    order_id INTEGER REFERENCES orders(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    read_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS order_pdf_archives (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    filename TEXT NOT NULL UNIQUE,
    sha256 TEXT NOT NULL,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    snapshot_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (order_id, version)
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    user_agent TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS payment_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    amount REAL NOT NULL,
    currency TEXT NOT NULL DEFAULT 'mga',
    session_id TEXT NOT NULL UNIQUE,
    payment_intent TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    completed_at TEXT,
    refunded_at TEXT
);

CREATE TABLE IF NOT EXISTS payment_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider TEXT NOT NULL DEFAULT 'stripe',
    event_id TEXT NOT NULL UNIQUE,
    event_type TEXT NOT NULL,
    order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL,
    session_id TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'received',
    payload_hash TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    processed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_products_merchant ON products(merchant_id);
CREATE INDEX IF NOT EXISTS idx_product_media_product ON product_media(product_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_product_media_thumbnail
    ON product_media(product_id) WHERE is_thumbnail = 1;
CREATE INDEX IF NOT EXISTS idx_slots_product ON customization_slots(product_id);
CREATE INDEX IF NOT EXISTS idx_options_slot ON slot_options(slot_id);
CREATE INDEX IF NOT EXISTS idx_presets_product ON preset_images(product_id, material_name);
CREATE INDEX IF NOT EXISTS idx_model_slots_product ON model_slots(product_id, position);
CREATE INDEX IF NOT EXISTS idx_model_options_slot ON model_slot_options(slot_id, is_active);
CREATE INDEX IF NOT EXISTS idx_configs_product ON configurations(product_id);
CREATE INDEX IF NOT EXISTS idx_orders_config ON orders(configuration_id);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at, created_at);
CREATE INDEX IF NOT EXISTS idx_pdf_archives_order ON order_pdf_archives(order_id, version);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id);
CREATE INDEX IF NOT EXISTS idx_payment_sessions_order ON payment_sessions(order_id);
CREATE INDEX IF NOT EXISTS idx_payment_sessions_intent ON payment_sessions(payment_intent);
CREATE INDEX IF NOT EXISTS idx_payment_events_order ON payment_events(order_id);
"""


def connect() -> sqlite3.Connection:
    config.DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(config.DB_PATH), check_same_thread=False, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 5000")
    return conn


@contextmanager
def get_db() -> Iterator[sqlite3.Connection]:
    conn = connect()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def _migrate_users_google(conn: sqlite3.Connection) -> None:
    columns = {row["name"] for row in conn.execute("PRAGMA table_info(users)").fetchall()}
    if "google_sub" not in columns:
        conn.execute("ALTER TABLE users ADD COLUMN google_sub TEXT")
    conn.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub)"
    )


def _migrate_slots_projection(conn: sqlite3.Connection) -> None:
    columns = {
        row["name"] for row in conn.execute("PRAGMA table_info(customization_slots)").fetchall()
    }
    if "image_projection" not in columns:
        conn.execute(
            "ALTER TABLE customization_slots "
            "ADD COLUMN image_projection TEXT NOT NULL DEFAULT 'auto'"
        )


def _migrate_orders_preview(conn: sqlite3.Connection) -> None:
    columns = {row["name"] for row in conn.execute("PRAGMA table_info(orders)").fetchall()}
    if "preview_filename" not in columns:
        conn.execute("ALTER TABLE orders ADD COLUMN preview_filename TEXT")
    if "merchant_reply" not in columns:
        conn.execute(
            "ALTER TABLE orders ADD COLUMN merchant_reply TEXT NOT NULL DEFAULT ''"
        )
    if "updated_at" not in columns:
        conn.execute("ALTER TABLE orders ADD COLUMN updated_at TEXT")


def _table_columns(conn: sqlite3.Connection, table: str) -> set[str]:
    return {row["name"] for row in conn.execute(f"PRAGMA table_info({table})").fetchall()}


def _add_column(conn: sqlite3.Connection, table: str, column: str, definition: str) -> None:
    if column not in _table_columns(conn, table):
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")


def _migrate_auth_tokens(conn: sqlite3.Connection) -> None:
    _add_column(conn, "users", "token_version", "INTEGER NOT NULL DEFAULT 0")
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS password_reset_tokens (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            token_hash TEXT NOT NULL UNIQUE,
            expires_at TEXT NOT NULL,
            used_at TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_password_reset_user "
        "ON password_reset_tokens(user_id, used_at)"
    )


def _migrate_commerce_fields(conn: sqlite3.Connection) -> None:
    _add_column(conn, "products", "tva_rate", "REAL NOT NULL DEFAULT 0")
    _add_column(conn, "products", "stock_quantity", "INTEGER")
    _add_column(conn, "orders", "subtotal", "REAL NOT NULL DEFAULT 0")
    _add_column(conn, "orders", "discount_type", "TEXT NOT NULL DEFAULT ''")
    _add_column(conn, "orders", "discount_value", "REAL NOT NULL DEFAULT 0")
    _add_column(conn, "orders", "discount_amount", "REAL NOT NULL DEFAULT 0")
    _add_column(conn, "orders", "tva_rate", "REAL NOT NULL DEFAULT 0")
    _add_column(conn, "orders", "tva_amount", "REAL NOT NULL DEFAULT 0")
    _add_column(conn, "orders", "payment_status", "TEXT NOT NULL DEFAULT 'unpaid'")
    _add_column(conn, "orders", "deposit_percent", "REAL NOT NULL DEFAULT 0")
    _add_column(conn, "orders", "deposit_amount", "REAL NOT NULL DEFAULT 0")
    _add_column(conn, "orders", "amount_paid", "REAL NOT NULL DEFAULT 0")
    _add_column(conn, "orders", "payment_reference", "TEXT NOT NULL DEFAULT ''")
    _add_column(conn, "orders", "paid_at", "TEXT")
    conn.execute(
        "UPDATE orders SET subtotal = ROUND(unit_price * quantity, 2) "
        "WHERE subtotal = 0 AND total_price > 0"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_orders_payment ON orders(payment_status)"
    )


def _migrate_pdf_archives(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS order_pdf_archives (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
            version INTEGER NOT NULL,
            filename TEXT NOT NULL UNIQUE,
            sha256 TEXT NOT NULL,
            size_bytes INTEGER NOT NULL DEFAULT 0,
            snapshot_hash TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE (order_id, version)
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_pdf_archives_order "
        "ON order_pdf_archives(order_id, version)"
    )


def _migrate_push_subscriptions(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS push_subscriptions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            endpoint TEXT NOT NULL UNIQUE,
            p256dh TEXT NOT NULL,
            auth TEXT NOT NULL,
            user_agent TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user "
        "ON push_subscriptions(user_id)"
    )


def _migrate_simple_products(conn: sqlite3.Connection) -> None:
    _add_column(conn, "products", "product_type", "TEXT NOT NULL DEFAULT 'customizable'")
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS product_media (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
            kind TEXT NOT NULL CHECK (kind IN ('image', 'video')),
            filename TEXT NOT NULL,
            original_name TEXT NOT NULL DEFAULT '',
            content_type TEXT NOT NULL,
            size INTEGER NOT NULL DEFAULT 0,
            position INTEGER NOT NULL DEFAULT 0,
            is_thumbnail INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_product_media_product ON product_media(product_id)"
    )
    conn.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_product_media_thumbnail "
        "ON product_media(product_id) WHERE is_thumbnail = 1"
    )


def _migrate_product_thumbnail(conn: sqlite3.Connection) -> None:
    _add_column(conn, "products", "thumbnail_filename", "TEXT NOT NULL DEFAULT ''")


def _migrate_model_slots(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS model_slots (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
            slot_type TEXT NOT NULL CHECK (slot_type IN ('part', 'text')),
            label TEXT NOT NULL,
            anchor_name TEXT NOT NULL,
            replace_node_name TEXT NOT NULL DEFAULT '',
            transform_json TEXT NOT NULL DEFAULT '{"position":[0,0,0],"rotation":[0,0,0],"scale":[1,1,1]}',
            max_length INTEGER NOT NULL DEFAULT 12,
            text_size REAL NOT NULL DEFAULT 0.25,
            text_depth REAL NOT NULL DEFAULT 0.04,
            position INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS model_slot_options (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            slot_id INTEGER NOT NULL REFERENCES model_slots(id) ON DELETE CASCADE,
            label TEXT NOT NULL,
            value TEXT NOT NULL DEFAULT '',
            glb_filename TEXT NOT NULL DEFAULT '',
            original_name TEXT NOT NULL DEFAULT '',
            size INTEGER NOT NULL DEFAULT 0,
            price_delta REAL NOT NULL DEFAULT 0,
            is_default INTEGER NOT NULL DEFAULT 0,
            is_active INTEGER NOT NULL DEFAULT 1,
            position INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_model_slots_product "
        "ON model_slots(product_id, position)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_model_options_slot "
        "ON model_slot_options(slot_id, is_active)"
    )


def _migrate_payments(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS payment_sessions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
            kind TEXT NOT NULL,
            amount REAL NOT NULL,
            currency TEXT NOT NULL DEFAULT 'mga',
            session_id TEXT NOT NULL UNIQUE,
            payment_intent TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'pending',
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            completed_at TEXT,
            refunded_at TEXT
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_payment_sessions_order "
        "ON payment_sessions(order_id)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_payment_sessions_intent "
        "ON payment_sessions(payment_intent)"
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS payment_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            provider TEXT NOT NULL DEFAULT 'stripe',
            event_id TEXT NOT NULL UNIQUE,
            event_type TEXT NOT NULL,
            order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL,
            session_id TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'received',
            payload_hash TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            processed_at TEXT
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_payment_events_order "
        "ON payment_events(order_id)"
    )


MIGRATIONS: list[tuple[int, object]] = [
    (1, lambda conn: (
        _migrate_users_google(conn),
        _migrate_slots_projection(conn),
        _migrate_orders_preview(conn),
    )),
    (2, _migrate_auth_tokens),
    (3, _migrate_commerce_fields),
    (4, _migrate_pdf_archives),
    (5, _migrate_push_subscriptions),
    (6, _migrate_payments),
    (7, _migrate_simple_products),
    (8, _migrate_product_thumbnail),
    (9, _migrate_model_slots),
]


def apply_migrations(conn: sqlite3.Connection) -> None:
    if conn.in_transaction:
        conn.commit()
    conn.execute("BEGIN IMMEDIATE")
    try:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS schema_migrations (
                version INTEGER PRIMARY KEY,
                applied_at TEXT NOT NULL DEFAULT (datetime('now'))
            )
            """
        )
        applied = {
            int(row["version"])
            for row in conn.execute("SELECT version FROM schema_migrations").fetchall()
        }
        for version, migration in MIGRATIONS:
            if version in applied:
                continue
            migration(conn)
            conn.execute(
                "INSERT INTO schema_migrations (version) VALUES (?)",
                (version,),
            )
        conn.commit()
    except Exception:
        conn.rollback()
        raise


def init_db() -> None:
    config.DATA_DIR.mkdir(parents=True, exist_ok=True)
    config.MODELS_DIR.mkdir(parents=True, exist_ok=True)
    config.TEXTURES_DIR.mkdir(parents=True, exist_ok=True)
    config.PRESETS_DIR.mkdir(parents=True, exist_ok=True)
    config.PREVIEWS_DIR.mkdir(parents=True, exist_ok=True)
    config.PDFS_DIR.mkdir(parents=True, exist_ok=True)
    config.MEDIA_DIR.mkdir(parents=True, exist_ok=True)
    config.THUMBNAILS_DIR.mkdir(parents=True, exist_ok=True)
    with get_db() as conn:
        conn.execute("PRAGMA journal_mode = WAL")
        conn.executescript(SCHEMA)
        apply_migrations(conn)
