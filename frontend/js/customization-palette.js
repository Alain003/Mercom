import { FINISH_PRESETS } from "./finish-presets.js";

export const PALETTE_STORAGE_KEY = "forma3d:customization-palette";
export const PALETTE_VERSION = 1;
export const PALETTE_SLOT_TYPES = ["color", "finish"];

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function normalizeHexColor(value) {
  const raw = String(value == null ? "" : value).trim();
  if (!HEX_COLOR_RE.test(raw)) return null;
  return raw.toLowerCase();
}

export function normalizeOptionValue(slotType, value) {
  if (slotType === "color") return normalizeHexColor(value);
  if (slotType === "finish") {
    const raw = String(value == null ? "" : value).trim();
    return Object.prototype.hasOwnProperty.call(FINISH_PRESETS, raw) ? raw : null;
  }
  return null;
}

export function sanitizeOptions(options, slotType) {
  if (!Array.isArray(options) || !PALETTE_SLOT_TYPES.includes(slotType)) return [];
  const cleaned = [];
  for (const option of options) {
    if (!option || typeof option !== "object") continue;
    const label = String(option.label == null ? "" : option.label).trim();
    const value = normalizeOptionValue(slotType, option.value);
    if (!label || !value) continue;
    const delta = Number(option.price_delta);
    cleaned.push({
      label,
      value,
      price_delta: Number.isFinite(delta) && delta > 0 ? delta : 0,
      is_default: Boolean(option.is_default),
    });
  }
  return cleaned;
}

export function ensureSingleDefault(options) {
  if (!Array.isArray(options) || !options.length) return [];
  let defaultIndex = options.findIndex((option) => option && option.is_default);
  if (defaultIndex < 0) defaultIndex = 0;
  return options.map((option, index) => ({
    ...option,
    is_default: index === defaultIndex,
  }));
}

export function buildPalette(slotType, options) {
  if (!PALETTE_SLOT_TYPES.includes(slotType)) return null;
  const normalized = ensureSingleDefault(sanitizeOptions(options, slotType));
  if (!normalized.length) return null;
  return { v: PALETTE_VERSION, slot_type: slotType, options: normalized };
}

export function parsePalette(raw) {
  let data = raw;
  if (typeof raw === "string") {
    try {
      data = JSON.parse(raw);
    } catch (err) {
      return null;
    }
  }
  if (!data || typeof data !== "object" || Number(data.v) !== PALETTE_VERSION) return null;
  if (!PALETTE_SLOT_TYPES.includes(data.slot_type)) return null;
  return buildPalette(data.slot_type, data.options);
}

export function canPastePalette(palette, targetSlotType) {
  return Boolean(
    palette &&
      PALETTE_SLOT_TYPES.includes(targetSlotType) &&
      palette.slot_type === targetSlotType &&
      Array.isArray(palette.options) &&
      palette.options.length
  );
}

export function duplicateOption(option, slotType) {
  if (!option || typeof option !== "object") return null;
  const value = normalizeOptionValue(slotType, option.value);
  if (!value) return null;
  const delta = Number(option.price_delta);
  return {
    label: String(option.label == null ? "" : option.label).trim() || "Option",
    value,
    price_delta: Number.isFinite(delta) && delta > 0 ? delta : 0,
    is_default: false,
  };
}
