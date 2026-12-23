export const BLEND_MODES = [
  { value: "normal", label: "Normal", canvas: "source-over", css: "normal" },
  { value: "multiply", label: "Produit", canvas: "multiply", css: "multiply" },
  { value: "screen", label: "Écran", canvas: "screen", css: "screen" },
  { value: "overlay", label: "Incrustation", canvas: "overlay", css: "overlay" },
  { value: "darken", label: "Obscurcir", canvas: "darken", css: "darken" },
  { value: "lighten", label: "Éclaircir", canvas: "lighten", css: "lighten" },
  { value: "soft-light", label: "Lumière douce", canvas: "soft-light", css: "soft-light" },
  { value: "difference", label: "Différence", canvas: "difference", css: "difference" },
];

export const BLEND_MODE_VALUES = BLEND_MODES.map((mode) => mode.value);

export function normalizeBlendMode(value) {
  const candidate = String(value == null ? "" : value)
    .trim()
    .toLowerCase();
  return BLEND_MODE_VALUES.includes(candidate) ? candidate : "normal";
}

export function blendModeInfo(value) {
  const normalized = normalizeBlendMode(value);
  return BLEND_MODES.find((mode) => mode.value === normalized) || BLEND_MODES[0];
}

export function canvasBlendOperation(value) {
  return blendModeInfo(value).canvas;
}

export function cssBlendMode(value) {
  return blendModeInfo(value).css;
}

export function blendModeLabel(value) {
  return blendModeInfo(value).label;
}
