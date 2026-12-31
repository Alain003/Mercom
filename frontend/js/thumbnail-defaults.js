const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function defaultSlotOption(slot) {
  if (!slot || !Array.isArray(slot.options) || !slot.options.length) return null;
  return slot.options.find((option) => option && option.is_default) || slot.options[0] || null;
}

export function resolveThumbnailDefaults(slots) {
  const defaults = new Map();
  if (!Array.isArray(slots)) return defaults;
  for (const slot of slots) {
    if (!slot || typeof slot.material_name !== "string" || !slot.material_name) continue;
    const option = defaultSlotOption(slot);
    if (!option) continue;
    if (slot.slot_type === "color" || slot.slot_type === "image") {
      if (typeof option.value === "string" && COLOR_RE.test(option.value)) {
        defaults.set(slot.material_name, { color: option.value });
      }
    } else if (slot.slot_type === "finish") {
      if (typeof option.value === "string" && option.value) {
        defaults.set(slot.material_name, { finish: option.value });
      }
    }
  }
  return defaults;
}
