import asyncio
from contextlib import asynccontextmanager, suppress

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from . import config
from .database import get_db, init_db
from .events import broker
from .maintenance import maintenance_loop
from .routers import (
    auth,
    configurations,
    notifications,
    orders,
    payments,
    products,
    push,
    uploads,
)

UNSAFE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}


@asynccontextmanager
async def lifespan(app: FastAPI):
    config.validate_production_config()
    init_db()
    broker.bind_loop(asyncio.get_running_loop())
    await broker.start()
    maintenance_task = asyncio.create_task(maintenance_loop())
    try:
        yield
    finally:
        maintenance_task.cancel()
        with suppress(asyncio.CancelledError):
            await maintenance_task
        await broker.stop()


app = FastAPI(
    title="Forma3D API",
    description="API du configurateur 3D pour commerçants : produits, surfaces personnalisables, configurations partagées et demandes de devis.",
    version="1.0.0",
    docs_url="/api/docs",
    redoc_url=None,
    openapi_url="/api/openapi.json",
    lifespan=lifespan,
)

if config.CORS_ORIGINS:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=config.CORS_ORIGINS,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Content-Type", "Authorization"],
    )


def _allowed_origins(request) -> set[str]:
    origins = set(config.CORS_ORIGINS)
    host = request.headers.get("host")
    if host:
        origins.add(f"{request.url.scheme}://{host}")
    if config.FRONTEND_URL:
        origins.add(config.FRONTEND_URL.rstrip("/"))
    return origins


@app.middleware("http")
async def security_middleware(request, call_next):
    if (
        request.method in UNSAFE_METHODS
        and config.AUTH_COOKIE_NAME in request.cookies
    ):
        origin = (request.headers.get("origin") or "").strip().rstrip("/")
        fetch_site = (request.headers.get("sec-fetch-site") or "").strip().lower()
        if origin and origin not in _allowed_origins(request):
            return JSONResponse(
                status_code=403,
                content={"detail": "Origine de la requête non autorisée"},
            )
        if fetch_site == "cross-site":
            return JSONResponse(
                status_code=403,
                content={"detail": "Origine de la requête non autorisée"},
            )
    response = await call_next(request)
    response.headers.setdefault("Cache-Control", "no-cache")
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    response.headers.setdefault(
        "Permissions-Policy", "camera=(), microphone=(), geolocation=()"
    )
    return response


app.include_router(auth.router, prefix="/api")
app.include_router(products.router, prefix="/api")
app.include_router(uploads.router, prefix="/api")
app.include_router(configurations.router, prefix="/api")
app.include_router(orders.router, prefix="/api")
app.include_router(notifications.router, prefix="/api")
app.include_router(push.router, prefix="/api")
app.include_router(payments.router, prefix="/api")


@app.get("/api/health")
def health():
    with get_db() as db:
        db.execute("SELECT 1").fetchone()
    return {"status": "ok"}


if config.FRONTEND_DIR.is_dir():
    app.mount("/", StaticFiles(directory=str(config.FRONTEND_DIR), html=True), name="frontend")
