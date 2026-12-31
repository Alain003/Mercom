from typing import Any, Literal

from pydantic import BaseModel, Field


class RegisterIn(BaseModel):
    nom: str = Field(min_length=1, max_length=80)
    email: str = Field(min_length=3, max_length=120)
    password: str = Field(min_length=8, max_length=128)
    role: Literal["merchant", "customer"] = "customer"


class LoginIn(BaseModel):
    email: str = Field(min_length=3, max_length=120)
    password: str = Field(min_length=1, max_length=128)


class ForgotPasswordIn(BaseModel):
    email: str = Field(min_length=3, max_length=120)


class ResetPasswordIn(BaseModel):
    token: str = Field(min_length=10, max_length=256)
    password: str = Field(min_length=8, max_length=128)


class ChangePasswordIn(BaseModel):
    current_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=8, max_length=128)


class ProductIn(BaseModel):
    nom: str = Field(min_length=1, max_length=120)
    description: str = Field(default="", max_length=2000)
    categorie: str = Field(default="", max_length=60)
    base_price: float = Field(default=0, ge=0)
    tva_rate: float = Field(default=0, ge=0, le=100)
    stock_quantity: int | None = Field(default=None, ge=0, le=1_000_000)
    product_type: Literal["customizable", "simple"] = "customizable"


class ProductUpdate(BaseModel):
    nom: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=2000)
    categorie: str | None = Field(default=None, max_length=60)
    base_price: float | None = Field(default=None, ge=0)
    tva_rate: float | None = Field(default=None, ge=0, le=100)
    stock_quantity: int | None = Field(default=None, ge=0, le=1_000_000)
    is_published: bool | None = None


class OptionIn(BaseModel):
    label: str = Field(min_length=1, max_length=80)
    value: str = Field(min_length=1, max_length=80)
    price_delta: float = Field(default=0, ge=0)
    is_default: bool = False


class SlotIn(BaseModel):
    material_name: str = Field(min_length=1, max_length=120)
    label: str = Field(min_length=1, max_length=80)
    slot_type: Literal["color", "finish", "image"]
    allow_image: bool = False
    image_price_delta: float = Field(default=0, ge=0)
    image_projection: Literal["auto", "uv", "top", "dome", "front", "side"] = "auto"
    default_value: str | None = None
    position: int = 0
    options: list[OptionIn] = []


class CustomizationIn(BaseModel):
    slots: list[SlotIn] = []


class ModelTransformIn(BaseModel):
    position: tuple[float, float, float] = (0.0, 0.0, 0.0)
    rotation: tuple[float, float, float] = (0.0, 0.0, 0.0)
    scale: tuple[float, float, float] = (1.0, 1.0, 1.0)


class ModelSlotIn(BaseModel):
    slot_type: Literal["part", "text"]
    label: str = Field(min_length=1, max_length=80)
    anchor_name: str = Field(min_length=1, max_length=120)
    replace_node_name: str = Field(default="", max_length=120)
    transform: ModelTransformIn = Field(default_factory=ModelTransformIn)
    max_length: int = Field(default=12, ge=1, le=60)
    text_size: float = Field(default=0.25, ge=0.05, le=2)
    text_depth: float = Field(default=0.04, ge=0.005, le=0.5)
    position: int = Field(default=0, ge=0, le=1000)


class ModelSlotUpdate(BaseModel):
    label: str | None = Field(default=None, min_length=1, max_length=80)
    anchor_name: str | None = Field(default=None, min_length=1, max_length=120)
    replace_node_name: str | None = Field(default=None, max_length=120)
    transform: ModelTransformIn | None = None
    max_length: int | None = Field(default=None, ge=1, le=60)
    text_size: float | None = Field(default=None, ge=0.05, le=2)
    text_depth: float | None = Field(default=None, ge=0.005, le=0.5)
    position: int | None = Field(default=None, ge=0, le=1000)


class TextOptionIn(BaseModel):
    label: str = Field(min_length=1, max_length=80)
    value: str = Field(min_length=1, max_length=16)
    price_delta: float = Field(default=0, ge=0)
    is_default: bool = False


class ModelOptionUpdate(BaseModel):
    label: str | None = Field(default=None, min_length=1, max_length=80)
    value: str | None = Field(default=None, min_length=1, max_length=16)
    price_delta: float | None = Field(default=None, ge=0)
    is_default: bool | None = None


class ConfigIn(BaseModel):
    product_id: int
    nom: str = Field(default="", max_length=120)
    selections: dict[str, dict[str, Any]] = {}
    model_selections: dict[str, dict[str, Any]] = {}


class OrderIn(BaseModel):
    share_code: str = Field(min_length=1, max_length=64)
    customer_name: str = Field(min_length=1, max_length=120)
    customer_email: str = Field(min_length=3, max_length=120)
    quantity: int = Field(default=1, ge=1, le=1000)
    message: str = Field(default="", max_length=2000)
    preview_image: str | None = Field(default=None, max_length=2_200_000)
    website: str = Field(default="", max_length=200)


class SimpleOrderIn(BaseModel):
    product_id: int = Field(ge=1)
    customer_name: str = Field(min_length=1, max_length=120)
    customer_email: str = Field(min_length=3, max_length=120)
    quantity: int = Field(default=1, ge=1, le=1000)
    message: str = Field(default="", max_length=2000)
    website: str = Field(default="", max_length=200)


class OrderStatusIn(BaseModel):
    status: Literal["pending", "accepted", "refused", "completed"] | None = None
    merchant_reply: str | None = Field(default=None, max_length=2000)


class OrderQuoteIn(BaseModel):
    discount_type: Literal["", "percent", "amount"] = ""
    discount_value: float = Field(default=0, ge=0, le=1_000_000_000)
    deposit_percent: float = Field(default=0, ge=0, le=100)


class PaymentIn(BaseModel):
    kind: Literal["deposit", "balance"] = "deposit"


class PushSubscriptionIn(BaseModel):
    endpoint: str = Field(min_length=10, max_length=2048)
    keys: dict[str, str] = {}


class PushUnsubscribeIn(BaseModel):
    endpoint: str = Field(min_length=10, max_length=2048)
