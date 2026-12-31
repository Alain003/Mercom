import * as THREE from "three";

export const DEFAULT_MODEL_TRANSFORM = Object.freeze({
  position: [0, 0, 0],
  rotation: [0, 0, 0],
  scale: [1, 1, 1],
});

const TRANSFORM_LIMITS = {
  position: [-100, 100],
  rotation: [-360, 360],
  scale: [0.001, 100],
};

function clampNumber(value, fallback, minimum, maximum) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(Math.max(number, minimum), maximum);
}

export function normalizeModelTransform(raw) {
  const source = raw && typeof raw === "object" ? raw : {};
  const result = {};
  for (const key of ["position", "rotation", "scale"]) {
    const fallback = DEFAULT_MODEL_TRANSFORM[key];
    const limits = TRANSFORM_LIMITS[key];
    const values = Array.isArray(source[key]) ? source[key] : fallback;
    result[key] = [0, 1, 2].map((index) =>
      clampNumber(values[index], fallback[index], limits[0], limits[1])
    );
  }
  return result;
}

export function modelTransformMatrix(raw) {
  const transform = normalizeModelTransform(raw);
  const position = new THREE.Vector3().fromArray(transform.position);
  const rotation = new THREE.Euler(
    THREE.MathUtils.degToRad(transform.rotation[0]),
    THREE.MathUtils.degToRad(transform.rotation[1]),
    THREE.MathUtils.degToRad(transform.rotation[2]),
    "XYZ"
  );
  const quaternion = new THREE.Quaternion().setFromEuler(rotation);
  const scale = new THREE.Vector3().fromArray(transform.scale);
  return new THREE.Matrix4().compose(position, quaternion, scale);
}

export function defaultModelOption(slot) {
  if (!slot || !Array.isArray(slot.options) || !slot.options.length) return null;
  return slot.options.find((option) => option && option.is_default) || slot.options[0] || null;
}

function selectionOf(selections, slotId) {
  if (!selections) return {};
  if (selections instanceof Map) return selections.get(slotId) || {};
  if (typeof selections === "object") {
    return selections[slotId] || selections[String(slotId)] || {};
  }
  return {};
}

function optionFor(slot, selection) {
  const rawId = selection && selection.option_id;
  if (rawId != null) {
    const found = (slot.options || []).find((option) => option.id === Number(rawId));
    if (found) return found;
  }
  return defaultModelOption(slot);
}

export function normalizeModelText(value, maxLength = 60) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) return "";
  const limit = Math.max(1, Number(maxLength) || 60);
  return Array.from(text).slice(0, limit).join("");
}

export function modelEntriesFromSelections(modelSlots, selections) {
  const entries = [];
  if (!Array.isArray(modelSlots)) return entries;
  for (const slot of modelSlots) {
    if (!slot || !slot.anchor_name) continue;
    const selection = selectionOf(selections, slot.id);
    const option = optionFor(slot, selection);
    const base = {
      slot_id: slot.id,
      slot_kind: "model",
      slot_type: slot.slot_type,
      slot_label: slot.label || "",
      anchor_name: slot.anchor_name,
      replace_node_name: slot.replace_node_name || "",
      transform: normalizeModelTransform(slot.transform),
    };
    if (slot.slot_type === "part") {
      if (!option || !option.url) continue;
      entries.push({
        ...base,
        option_id: option.id,
        label: option.label || "",
        url: option.url,
        price_delta: Number(option.price_delta) || 0,
      });
      continue;
    }
    if (slot.slot_type !== "text") continue;
    const text = normalizeModelText(selection.text, slot.max_length);
    if (!text || !option || !option.value) continue;
    entries.push({
      ...base,
      option_id: option.id,
      label: option.label || "",
      value: option.value,
      color: option.value,
      text,
      max_length: Number(slot.max_length) || 12,
      text_size: Number(slot.text_size) || 0.25,
      text_depth: Number(slot.text_depth) || 0.04,
      price_delta: Number(option.price_delta) || 0,
    });
  }
  return entries;
}

export function modelSelectionsPayload(modelSlots, selections) {
  const payload = {};
  if (!Array.isArray(modelSlots)) return payload;
  for (const slot of modelSlots) {
    if (!slot) continue;
    const selection = selectionOf(selections, slot.id);
    const option = optionFor(slot, selection);
    if (slot.slot_type === "part") {
      if (option) payload[String(slot.id)] = { option_id: option.id };
      continue;
    }
    if (slot.slot_type === "text") {
      payload[String(slot.id)] = {
        option_id: option ? option.id : null,
        text: typeof selection.text === "string" ? selection.text : "",
      };
    }
  }
  return payload;
}

export function modelSelectionDelta(modelSlots, selections) {
  return modelEntriesFromSelections(modelSlots, selections).reduce(
    (total, entry) => total + (Number(entry.price_delta) || 0),
    0
  );
}
