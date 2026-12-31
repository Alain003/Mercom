import { ProductViewer } from "./viewer.js";
import {
  BLEND_MODES,
  cssBlendMode,
  normalizeBlendMode,
} from "./blend-modes.js";
import {
  DEFAULT_IMAGE_TRANSFORM,
  normalizeImageTransform,
} from "./image-transform.js";
import {
  defaultModelOption,
  modelEntriesFromSelections,
  modelSelectionsPayload,
  modelSelectionDelta,
  normalizeModelText,
} from "./model-elements.js";

const SLOT_TYPE_LABELS = { color: "Couleur", finish: "Finition", image: "Image client" };
const MODEL_SLOT_LABELS = { part: "Pièce 3D", text: "Texte 3D" };
const MAX_IMAGE_SIZE = 5 * 1024 * 1024;
const MAX_IMAGE_LAYERS = 4;
const DRAFT_PREFIX = "forma3d_draft_v1:";
let draftTimer = null;
const presetFilters = new Map();
const history = { undo: [], redo: [], lastKey: null, lastAt: 0 };

const params = new URLSearchParams(window.location.search);
let productId = Number(params.get("id")) || 0;
const shareCode = params.get("share") || "";

let product = null;
let slots = [];
let modelSlots = [];
let selections = new Map();
let modelSelections = new Map();
let viewer = null;
let modelTextTimer = null;
let currentTotals = { subtotal: 0, tvaRate: 0, tvaAmount: 0, total: 0 };
let lastSavedConfig = null;

const $ = (id) => document.getElementById(id);
const esc = (value) => window.Layout.escapeHtml(value);
const price = (value) => window.Layout.formatPrice(value);
const deltaTxt = (value) => window.Layout.formatDelta(value);
const toast = (message, type) => window.Layout.toast(message, type);

function showStatus(text, spinner = true) {
  const status = $("viewer-status");
  status.classList.remove("hidden");
  status.innerHTML =
    '<div class="status-card">' +
    (spinner ? '<div class="spinner"></div>' : "") +
    "<span>" + esc(text) + "</span></div>";
}

function hideStatus() {
  $("viewer-status").classList.add("hidden");
}

function defaultOption(slot) {
  return slot.options.find((opt) => opt.is_default) || slot.options[0] || null;
}

function selectedOption(slot) {
  const selection = selections.get(slot.id);
  if (!selection || selection.option_id == null) return null;
  return slot.options.find((opt) => opt.id === selection.option_id) || null;
}

function modelSelectionOf(slot) {
  return modelSelections.get(slot.id) || {};
}

function selectedModelOption(slot) {
  const selection = modelSelectionOf(slot);
  if (selection.option_id != null) {
    const option = (slot.options || []).find((opt) => opt.id === selection.option_id);
    if (option) return option;
  }
  return defaultModelOption(slot);
}

function modelTextValue(slot) {
  const selection = modelSelections.get(slot.id);
  return selection && typeof selection.text === "string" ? selection.text : "";
}

function cloneModelSelection(selection) {
  return {
    option_id: selection && selection.option_id != null ? selection.option_id : null,
    text: selection && typeof selection.text === "string" ? selection.text : "",
  };
}

function cloneModelSelections() {
  const snapshot = {};
  for (const [slotId, selection] of modelSelections.entries()) {
    snapshot[slotId] = cloneModelSelection(selection);
  }
  return snapshot;
}

function normalizeOpacity(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 1;
  return Math.min(Math.max(number, 0), 1);
}

function normalizeLayer(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.url !== "string" || !raw.url) {
    return null;
  }
  const isPreset = raw.source === "preset" || raw.preset_image_id != null;
  if (isPreset && raw.preset_image_id == null) return null;
  if (!isPreset && raw.texture_upload_id == null) return null;
  return {
    source: isPreset ? "preset" : "upload",
    ...(isPreset
      ? { preset_image_id: Number(raw.preset_image_id) }
      : { texture_upload_id: Number(raw.texture_upload_id) }),
    url: raw.url,
    label: typeof raw.label === "string" ? raw.label : "",
    transform: normalizeImageTransform(raw.transform),
    opacity: normalizeOpacity(raw.opacity),
    blend: normalizeBlendMode(raw.blend),
  };
}

function cloneLayer(layer) {
  return {
    ...layer,
    transform: normalizeImageTransform(layer.transform),
    opacity: normalizeOpacity(layer.opacity),
    blend: normalizeBlendMode(layer.blend),
  };
}

function layersOf(selection) {
  if (!selection) return [];
  if (Array.isArray(selection.images)) {
    return selection.images.filter((layer) => layer && layer.url);
  }
  if (selection.image && selection.image.url) return [selection.image];
  return [];
}

function activeLayerIndex(selection) {
  const count = layersOf(selection).length;
  if (!count) return 0;
  const raw = Number(selection && selection.activeLayer);
  const index = Number.isFinite(raw) ? Math.trunc(raw) : 0;
  return Math.min(Math.max(index, 0), count - 1);
}

function activeLayerOf(selection) {
  const layers = layersOf(selection);
  if (!layers.length) return null;
  return layers[activeLayerIndex(selection)] || null;
}

function activeImageOf(selection) {
  if (!selection || selection.mode !== "image") return null;
  const layer = activeLayerOf(selection);
  return layer && layer.url ? layer : null;
}

function rememberedImageOf(selection) {
  return activeLayerOf(selection);
}

function imageTransformOf(selection, layerIndex = null) {
  const layers = layersOf(selection);
  const index = layerIndex == null ? activeLayerIndex(selection) : layerIndex;
  const layer = layers[index];
  return normalizeImageTransform(layer ? layer.transform : null);
}

function fallbackColorSelection(slot) {
  if (!slot.options.length) return null;
  const option = defaultOption(slot);
  return option ? { mode: "color", option_id: option.id, images: [], activeLayer: 0 } : null;
}

function fitImageTransform(
  slot,
  mode = "contain",
  rotation = DEFAULT_IMAGE_TRANSFORM.rotation,
  layerIndex = 0
) {
  const fitted =
    viewer && viewer.getFitTransform
      ? viewer.getFitTransform(slot.material_name, mode, rotation, layerIndex)
      : null;
  return normalizeImageTransform(
    fitted || {
      ...DEFAULT_IMAGE_TRANSFORM,
      zoom: mode === "cover" ? 2 : 1,
      rotation,
    }
  );
}

function previewTransform(t) {
  const x = (-t.offset_x * 100).toFixed(2);
  const y = (t.offset_y * 100).toFixed(2);
  const sx = (t.zoom * (t.flip_x ? -1 : 1)).toFixed(3);
  const sy = (t.zoom * (t.flip_y ? -1 : 1)).toFixed(3);
  return (
    "translate(" + x + "%, " + y + "%) rotate(" + -t.rotation +
    "deg) scale(" + sx + ", " + sy + ")"
  );
}

function updateStageLayers(slot) {
  const stage = document.querySelector('.image-stage[data-slot-id="' + slot.id + '"]');
  const selection = selections.get(slot.id);
  if (!stage || !selection) return;
  const layers = layersOf(selection);
  const activeIndex = activeLayerIndex(selection);
  stage.querySelectorAll(".image-layer").forEach((el) => {
    const index = Number(el.dataset.layerIndex);
    const layer = layers[index];
    if (!layer) return;
    el.style.transform = previewTransform(normalizeImageTransform(layer.transform));
    el.style.opacity = String(normalizeOpacity(layer.opacity));
    el.style.mixBlendMode = cssBlendMode(layer.blend);
    el.classList.toggle("active", index === activeIndex);
  });
  const activeLayer = layers[activeIndex];
  const badge = stage.querySelector(".image-stage-badge");
  if (badge && activeLayer) {
    badge.textContent =
      Math.round(normalizeImageTransform(activeLayer.transform).zoom * 100) + " %";
  }
}

function updateOpacityControls(slot) {
  const selection = selections.get(slot.id);
  const layer = activeLayerOf(selection);
  const input = document.querySelector(
    'input[data-action="image-opacity"][data-slot-id="' + slot.id + '"]'
  );
  if (!input || !layer) return;
  const value = Math.round(normalizeOpacity(layer.opacity) * 100);
  input.value = String(value);
  const wrapper = input.closest(".image-layer-opacity");
  const output = wrapper ? wrapper.querySelector("output") : null;
  if (output) output.textContent = value + " %";
  const blendSelect = document.querySelector(
    'select[data-action="image-blend"][data-slot-id="' + slot.id + '"]'
  );
  if (blendSelect) blendSelect.value = normalizeBlendMode(layer.blend);
}

function syncTransformControls(slot) {
  const root = document.querySelector('.image-transform[data-slot-id="' + slot.id + '"]');
  const selection = selections.get(slot.id);
  const active = activeImageOf(selection);
  if (root && active) {
    const t = imageTransformOf(selection);
    const values = {
      zoom: Math.round(t.zoom * 100),
      offset_x: Math.round(t.offset_x * 100),
      offset_y: Math.round(t.offset_y * 100),
      rotation: Math.round(t.rotation),
    };
    root.querySelectorAll("input[data-field]").forEach((input) => {
      input.value = String(values[input.dataset.field]);
    });
    root.querySelectorAll("output[data-for]").forEach((output) => {
      const field = output.dataset.for;
      output.textContent = values[field] + (field === "rotation" ? "°" : " %");
    });
    root.querySelectorAll('[data-action="image-flip"]').forEach((btn) => {
      const isActive = btn.dataset.axis === "x" ? t.flip_x : t.flip_y;
      btn.classList.toggle("active", isActive);
      btn.setAttribute("aria-pressed", isActive ? "true" : "false");
    });
  }
  updateStageLayers(slot);
  updateOpacityControls(slot);
}

function refreshImageStageAspects() {
  if (!viewer) return;
  for (const slot of slots) {
    if (slot.slot_type !== "image") continue;
    const stage = document.querySelector(
      '.image-stage[data-slot-id="' + slot.id + '"]'
    );
    if (!stage) continue;
    const aspect = viewer.getSurfaceAspect(slot.material_name);
    if (aspect) stage.style.aspectRatio = String(aspect);
  }
}

function imageStageHtml(slot, selection) {
  const layers = layersOf(selection);
  const activeIndex = activeLayerIndex(selection);
  const aspect = viewer ? viewer.getSurfaceAspect(slot.material_name) : null;
  const stageStyle = aspect
    ? ' style="aspect-ratio:' + Number(aspect).toFixed(4) + '"'
    : "";
  const images = layers
    .map((layer, index) => {
      const t = normalizeImageTransform(layer.transform);
      return (
        '<img class="image-layer' + (index === activeIndex ? " active" : "") +
        '" data-layer-index="' + index + '" src="' + esc(layer.url) +
        '" alt="Calque image ' + (index + 1) + '" draggable="false" style="transform:' +
        esc(previewTransform(t)) + ";opacity:" + normalizeOpacity(layer.opacity) +
        ";mix-blend-mode:" + cssBlendMode(layer.blend) + '">'
      );
    })
    .join("");
  const activeLayer = layers[activeIndex];
  const zoom = activeLayer
    ? Math.round(normalizeImageTransform(activeLayer.transform).zoom * 100)
    : 100;
  return (
    '<div class="image-stage" data-action="image-stage" data-slot-id="' + slot.id + '"' +
    stageStyle + ' title="Glissez pour déplacer le calque actif, molette pour zoomer">' +
    images +
    '<span class="image-stage-badge">' + zoom + " %</span>" +
    "</div>"
  );
}

function imageLayersHtml(slot, selection) {
  const layers = layersOf(selection);
  if (!layers.length) return "";
  const activeIndex = activeLayerIndex(selection);
  const ordered = layers
    .map((layer, index) => ({ layer, index }))
    .reverse();
  const items = ordered
    .map(({ layer, index }) => {
      const label =
        layer.label || (layer.source === "preset" ? "Image proposée" : "Image importée");
      const isActive = index === activeIndex;
      const upDisabled = index >= layers.length - 1;
      const downDisabled = index <= 0;
      return (
        '<div class="image-layer-item' + (isActive ? " active" : "") +
        '" data-layer-index="' + index + '">' +
        '<button type="button" class="image-layer-select" data-action="layer-select" data-slot-id="' +
        slot.id + '" data-layer-index="' + index + '" title="Sélectionner le calque ' +
        (index + 1) + '">' +
        '<img src="' + esc(layer.url) + '" alt="">' +
        '<span class="image-layer-text"><b>Calque ' + (index + 1) + "</b><span>" +
        esc(label) + "</span></span></button>" +
        '<div class="image-layer-tools">' +
        '<button type="button" class="layer-tool" data-action="layer-move" data-slot-id="' +
        slot.id + '" data-layer-index="' + index + '" data-direction="1" title="Placer au-dessus"' +
        ' aria-label="Placer le calque ' + (index + 1) + ' au-dessus"' +
        (upDisabled ? " disabled" : "") + ">↑</button>" +
        '<button type="button" class="layer-tool" data-action="layer-move" data-slot-id="' +
        slot.id + '" data-layer-index="' + index + '" data-direction="-1" title="Placer en dessous"' +
        ' aria-label="Placer le calque ' + (index + 1) + ' en dessous"' +
        (downDisabled ? " disabled" : "") + ">↓</button>" +
        '<button type="button" class="layer-tool danger" data-action="layer-remove" data-slot-id="' +
        slot.id + '" data-layer-index="' + index + '" title="Retirer ce calque"' +
        ' aria-label="Retirer le calque ' + (index + 1) + '">×</button>' +
        "</div></div>"
      );
    })
    .join("");
  const activeLayer = layers[activeIndex];
  const opacity = Math.round(normalizeOpacity(activeLayer.opacity) * 100);
  const blend = normalizeBlendMode(activeLayer.blend);
  const blendOptions = BLEND_MODES.map(
    (mode) =>
      '<option value="' + mode.value + '"' + (mode.value === blend ? " selected" : "") +
      ">" + esc(mode.label) + "</option>"
  ).join("");
  return (
    '<div class="image-layers">' +
    '<div class="image-layers-head"><span>Calques (' + layers.length + "/" +
    MAX_IMAGE_LAYERS + ')</span><span class="image-layers-order">Du dessus vers le fond</span></div>' +
    '<div class="image-layer-list">' + items + "</div>" +
    '<div class="image-layer-opacity">' +
    '<label for="lo-' + slot.id + '">Opacité du calque actif</label>' +
    '<input type="range" id="lo-' + slot.id + '" data-action="image-opacity" data-slot-id="' +
    slot.id + '" min="0" max="100" step="1" value="' + opacity + '">' +
    "<output>" + opacity + " %</output>" +
    "</div>" +
    '<div class="image-layer-blend">' +
    '<label for="lb-' + slot.id + '">Mode de fusion du calque actif</label>' +
    '<select class="input" id="lb-' + slot.id + '" data-action="image-blend" data-slot-id="' +
    slot.id + '">' + blendOptions + "</select>" +
    "</div></div>"
  );
}

function imageRecallHtml(slot, selection) {
  const layers = layersOf(selection);
  const image = rememberedImageOf(selection);
  if (!image) return "";
  const t = normalizeImageTransform(image.transform);
  const label = image.label
    ? esc(image.label)
    : image.source === "preset"
      ? "Image proposée"
      : "Votre image importée";
  const count = layers.length;
  const title = count > 1 ? count + " calques conservés" : "Image conservée";
  const meta =
    (count > 1 ? count + " calques · " : "") +
    Math.round(t.zoom * 100) + " % · " + Math.round(t.rotation) + "°";
  return (
    '<div class="image-recall" data-slot-id="' + slot.id + '">' +
    '<img class="image-recall-thumb" src="' + esc(image.url) + '" alt="Image conservée">' +
    '<div class="image-recall-info">' +
    '<span class="image-recall-title">' + title + "</span>" +
    '<span class="image-recall-label">' + label + "</span>" +
    '<span class="image-recall-meta">' + meta + "</span></div>" +
    '<div class="image-recall-actions">' +
    '<button type="button" class="btn btn-secondary btn-sm" data-action="image-reuse" data-slot-id="' +
    slot.id + '">Réappliquer</button>' +
    '<button type="button" class="btn btn-ghost btn-sm" data-action="image-remove" data-slot-id="' +
    slot.id + '">Retirer</button>' +
    "</div></div>"
  );
}

function presetFilterFor(slotId) {
  if (!presetFilters.has(slotId)) {
    presetFilters.set(slotId, { query: "", sort: "default" });
  }
  return presetFilters.get(slotId);
}

function normalizeSearchText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function displayedPresets(slot) {
  const presets = slot.preset_images || [];
  const filter = presetFilterFor(slot.id);
  let list = presets.slice();
  const query = normalizeSearchText(filter.query);
  if (query) {
    list = list.filter((preset) => {
      const haystack = normalizeSearchText(
        (preset.label || "Image proposée") + " " + (preset.filename || "")
      );
      return haystack.includes(query);
    });
  }
  if (filter.sort === "label_asc") {
    list.sort((a, b) =>
      (a.label || "").localeCompare(b.label || "", "fr", { sensitivity: "base" })
    );
  } else if (filter.sort === "label_desc") {
    list.sort((a, b) =>
      (b.label || "").localeCompare(a.label || "", "fr", { sensitivity: "base" })
    );
  }
  return list;
}

function presetTileHtml(slot, preset, selection, canAdd) {
  const active = activeImageOf(selection);
  const activePresetId =
    active && active.source === "preset" ? active.preset_image_id : null;
  const label = preset.label || "Image proposée";
  const isActive = activePresetId === preset.id;
  return (
    '<div class="preset-tile-wrap">' +
    '<button type="button" class="preset-tile' + (isActive ? " selected" : "") +
    '" data-action="image-preset" data-slot-id="' + slot.id +
    '" data-preset-id="' + preset.id + '" title="' + esc(label) +
    '" aria-pressed="' + (isActive ? "true" : "false") + '">' +
    '<img src="' + esc(preset.url) + '" alt="' + esc(label) + '" loading="lazy">' +
    '<span class="preset-tile-label">' + esc(label) + "</span></button>" +
    '<button type="button" class="preset-add" data-action="image-preset-add" data-slot-id="' +
    slot.id + '" data-preset-id="' + preset.id + '" title="Ajouter comme calque"' +
    ' aria-label="Ajouter ' + esc(label) + ' comme calque"' +
    (canAdd ? "" : " disabled") + ">+</button>" +
    "</div>"
  );
}

function presetGridHtml(slot, selection) {
  const visible = displayedPresets(slot);
  const canAdd = layersOf(selection).length < MAX_IMAGE_LAYERS;
  if (!visible.length) {
    const filter = presetFilterFor(slot.id);
    return (
      '<p class="preset-empty">Aucune image proposée ne correspond à « ' +
      esc(filter.query) + " ».</p>"
    );
  }
  return visible
    .map((preset) => presetTileHtml(slot, preset, selection, canAdd))
    .join("");
}

function updatePresetGrid(slot) {
  const grid = document.querySelector('.preset-grid[data-slot-id="' + slot.id + '"]');
  if (!grid) return;
  grid.innerHTML = presetGridHtml(slot, selections.get(slot.id) || {});
}

function presetGalleryHtml(slot, selection) {
  const presets = slot.preset_images || [];
  if (!presets.length) return "";
  const filter = presetFilterFor(slot.id);
  const layersCount = layersOf(selection).length;
  const sortOption = (value, label) =>
    '<option value="' + value + '"' + (filter.sort === value ? " selected" : "") +
    ">" + label + "</option>";
  const controls =
    presets.length > 1
      ? '<div class="preset-controls">' +
        '<input type="search" class="input" data-action="preset-search" data-slot-id="' +
        slot.id + '" placeholder="Rechercher une image…" aria-label="Rechercher parmi les images proposées" value="' +
        esc(filter.query) + '">' +
        '<select class="input" data-action="preset-sort" data-slot-id="' + slot.id +
        '" aria-label="Trier les images proposées">' +
        sortOption("default", "Ordre proposé") +
        sortOption("label_asc", "Libellé A → Z") +
        sortOption("label_desc", "Libellé Z → A") +
        "</select></div>"
      : "";
  return (
    '<div class="preset-picker">' +
    '<div class="preset-picker-title">Ou choisissez une image proposée' +
    (layersCount
      ? " — cliquez pour remplacer le calque actif, « + » pour le superposer"
      : "") +
    "</div>" +
    controls +
    '<div class="preset-grid" data-slot-id="' + slot.id + '">' +
    presetGridHtml(slot, selection) +
    "</div></div>"
  );
}

function transformRowHtml(slot, field, label, min, max, value, suffix) {
  const id = "tf-" + slot.id + "-" + field;
  return (
    '<div class="transform-row">' +
    '<label for="' + id + '">' + label + "</label>" +
    '<input type="range" id="' + id + '" min="' + min + '" max="' + max +
    '" step="1" value="' + value + '" data-action="image-transform" data-field="' +
    field + '" data-slot-id="' + slot.id + '">' +
    '<output data-for="' + field + '">' + value + suffix + "</output>" +
    "</div>"
  );
}

function imageTransformHtml(slot, selection) {
  const t = imageTransformOf(selection);
  const flipBtn = (axis, label, active) =>
    '<button type="button" class="btn btn-ghost btn-sm' + (active ? " active" : "") +
    '" data-action="image-flip" data-axis="' + axis + '" data-slot-id="' + slot.id +
    '" aria-pressed="' + (active ? "true" : "false") + '">' + label + "</button>";
  return (
    '<div class="image-transform" data-slot-id="' + slot.id + '">' +
    transformRowHtml(slot, "zoom", "Zoom", 50, 600, Math.round(t.zoom * 100), " %") +
    transformRowHtml(slot, "offset_x", "Position X", -50, 50, Math.round(t.offset_x * 100), " %") +
    transformRowHtml(slot, "offset_y", "Position Y", -50, 50, Math.round(t.offset_y * 100), " %") +
    transformRowHtml(slot, "rotation", "Rotation", -180, 180, Math.round(t.rotation), "°") +
    '<div class="transform-actions">' +
    '<button type="button" class="btn btn-ghost btn-sm" data-action="image-rotate" data-delta="-90" data-slot-id="' +
    slot.id + '" title="Tourner de -90°">-90°</button>' +
    '<button type="button" class="btn btn-ghost btn-sm" data-action="image-rotate" data-delta="90" data-slot-id="' +
    slot.id + '" title="Tourner de +90°">+90°</button>' +
    flipBtn("x", "Miroir H", t.flip_x) +
    flipBtn("y", "Miroir V", t.flip_y) +
    '<button type="button" class="btn btn-ghost btn-sm" data-action="image-fit" data-mode="contain" data-slot-id="' +
    slot.id + '">Ajuster</button>' +
    '<button type="button" class="btn btn-ghost btn-sm" data-action="image-fit" data-mode="cover" data-slot-id="' +
    slot.id + '">Remplir</button>' +
    '<button type="button" class="btn btn-ghost btn-sm" data-action="image-reset" data-slot-id="' +
    slot.id + '">Réinitialiser</button>' +
    "</div>" +
    '<p class="image-hint">Les réglages s\'appliquent au calque actif. À l\'import, l\'image est cadrée en « Remplir » avec une rotation de -90°. ' +
    "Glissez l'aperçu pour la déplacer, molette pour zoomer ; « Ajuster » montre toute l'image, « Remplir » couvre la surface.</p>" +
    "</div>"
  );
}

function roundMoney(value) {
  return Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;
}

function computeSubtotal() {
  let subtotal = Number(product.base_price || 0);
  for (const slot of slots) {
    const selection = selections.get(slot.id);
    if (!selection) continue;
    if (slot.slot_type === "image") {
      if (activeImageOf(selection)) {
        subtotal += Number(slot.image_price_delta || 0);
      } else {
        const option = slot.options.find((opt) => opt.id === selection.option_id);
        if (option) subtotal += Number(option.price_delta || 0);
      }
    } else {
      const option = slot.options.find((opt) => opt.id === selection.option_id);
      if (option) subtotal += Number(option.price_delta || 0);
    }
  }
  subtotal += Number(modelSelectionDelta(modelSlots, modelSelections) || 0);
  return roundMoney(subtotal);
}

function computeLineTotals(subtotal, tvaRate) {
  const subtotalValue = roundMoney(subtotal);
  const rate = Number(tvaRate || 0);
  const tvaAmount = roundMoney((subtotalValue * rate) / 100);
  return {
    subtotal: subtotalValue,
    tvaRate: rate,
    tvaAmount,
    total: roundMoney(subtotalValue + tvaAmount),
  };
}

function computeTotals() {
  return computeLineTotals(computeSubtotal(), product ? product.tva_rate : 0);
}

function breakdownRowsHtml(totals) {
  return (
    '<div class="total-line"><span>Sous-total HT</span><span>' + price(totals.subtotal) + "</span></div>" +
    '<div class="total-line"><span>TVA (' + window.Layout.formatRate(totals.tvaRate) + " %)</span><span>" +
    price(totals.tvaAmount) + "</span></div>"
  );
}

function updatePrice(flash = true) {
  currentTotals = computeTotals();
  const el = $("total-price");
  const breakdown = $("total-breakdown");
  if (breakdown) breakdown.innerHTML = breakdownRowsHtml(currentTotals);
  if (!el) return;
  el.textContent = price(currentTotals.total);
  if (flash) {
    el.classList.add("flash");
    setTimeout(() => el.classList.remove("flash"), 340);
  }
}

async function applySelectionToViewer(slot, selection) {
  if (!viewer || !selection || !viewer.hasMaterial(slot.material_name)) return;
  if (slot.slot_type === "color" || slot.slot_type === "finish") {
    const option = slot.options.find((opt) => opt.id === selection.option_id);
    if (!option) return;
    if (slot.slot_type === "color") viewer.setColor(slot.material_name, option.value);
    else viewer.setFinish(slot.material_name, option.value);
    return;
  }
  const layers = layersOf(selection);
  if (selection.mode === "image" && layers.length) {
    await viewer.setImageLayers(
      slot.material_name,
      layers.map((layer) => ({
        url: layer.url,
        transform: normalizeImageTransform(layer.transform),
        opacity: normalizeOpacity(layer.opacity),
        blend: normalizeBlendMode(layer.blend),
      })),
      slot.image_projection || "auto"
    );
    return;
  }
  await viewer.setImageLayers(slot.material_name, []);
  const option = slot.options.find((opt) => opt.id === selection.option_id);
  if (option) viewer.setColor(slot.material_name, option.value);
}

async function applyImageLayersWithFit(slot, selection, fitIndices = []) {
  const layers = layersOf(selection);
  if (!layers.length) return;
  const canRender = Boolean(viewer && viewer.hasMaterial(slot.material_name));
  if (canRender) {
    await viewer.setImageLayers(
      slot.material_name,
      layers.map((layer) => ({
        url: layer.url,
        transform: normalizeImageTransform(layer.transform),
        opacity: normalizeOpacity(layer.opacity),
        blend: normalizeBlendMode(layer.blend),
      })),
      slot.image_projection || "auto"
    );
  }
  for (const rawIndex of fitIndices) {
    const index = Number(rawIndex);
    const layer = layers[index];
    if (!layer) continue;
    layer.transform = fitImageTransform(
      slot,
      "cover",
      DEFAULT_IMAGE_TRANSFORM.rotation,
      index
    );
    if (canRender) {
      viewer.setImageLayerTransform(slot.material_name, index, layer.transform);
    }
  }
}

async function clearImagesFromSlot(slot, selection) {
  const before = snapshotSelections();
  const prev = selection || selections.get(slot.id) || {};
  const option =
    slot.options.find((opt) => opt.id === prev.option_id) ||
    (slot.options.length ? defaultOption(slot) : null);
  const next = {
    mode: "color",
    option_id: option ? option.id : null,
    images: [],
    activeLayer: 0,
  };
  if (option) selections.set(slot.id, next);
  else selections.delete(slot.id);
  if (viewer) {
    try {
      await viewer.setImageLayers(slot.material_name, []);
      if (option && viewer.hasMaterial(slot.material_name)) {
        viewer.setColor(slot.material_name, option.value);
      }
    } catch (err) {
      /* ignore */
    }
  }
  recordHistory(before);
  updateGroup(slot);
  updatePrice();
  saveDraftSoon();
  toast("Images retirées de la surface", "info");
}

function cloneSelection(selection) {
  if (!selection) return null;
  if (
    selection.mode !== undefined &&
    (Array.isArray(selection.images) || selection.image)
  ) {
    return {
      mode: selection.mode,
      option_id: selection.option_id != null ? selection.option_id : null,
      images: layersOf(selection).map(cloneLayer),
      activeLayer: activeLayerIndex(selection),
    };
  }
  return { ...selection };
}

function snapshotSelections() {
  const snapshot = {};
  for (const [slotId, selection] of selections.entries()) {
    snapshot[slotId] = cloneSelection(selection);
  }
  return { slots: snapshot, model: cloneModelSelections() };
}

function updateHistoryButtons() {
  const undoBtn = $("undo-btn");
  const redoBtn = $("redo-btn");
  if (undoBtn) undoBtn.disabled = history.undo.length === 0;
  if (redoBtn) redoBtn.disabled = history.redo.length === 0;
}

function recordHistory(before, coalesceKey = null) {
  if (!before) return;
  const now = Date.now();
  const coalesce =
    Boolean(coalesceKey) &&
    history.lastKey === coalesceKey &&
    now - history.lastAt < 700;
  history.lastAt = now;
  history.lastKey = coalesceKey;
  if (coalesce) return;
  history.undo.push(before);
  if (history.undo.length > 60) history.undo.shift();
  history.redo.length = 0;
  updateHistoryButtons();
}

async function restoreHistorySnapshot(snapshot) {
  const slotSnapshot = snapshot && snapshot.slots ? snapshot.slots : snapshot || {};
  selections.clear();
  for (const key of Object.keys(slotSnapshot)) {
    const selection = cloneSelection(slotSnapshot[key]);
    if (selection) selections.set(Number(key), selection);
  }
  modelSelections.clear();
  const modelSnapshot = snapshot && snapshot.model ? snapshot.model : {};
  for (const key of Object.keys(modelSnapshot)) {
    modelSelections.set(Number(key), cloneModelSelection(modelSnapshot[key]));
  }
  if (viewer) {
    try {
      await applyAllToViewer();
    } catch (err) {
      /* ignore */
    }
  }
  renderControls();
  updatePrice(false);
  refreshImageStageAspects();
  updateHistoryButtons();
  saveDraftSoon();
}

async function undoHistory() {
  if (!history.undo.length) return;
  const current = snapshotSelections();
  const snapshot = history.undo.pop();
  history.redo.push(current);
  history.lastKey = null;
  history.lastAt = 0;
  await restoreHistorySnapshot(snapshot);
}

async function redoHistory() {
  if (!history.redo.length) return;
  const current = snapshotSelections();
  const snapshot = history.redo.pop();
  history.undo.push(current);
  history.lastKey = null;
  history.lastAt = 0;
  await restoreHistorySnapshot(snapshot);
}

async function applyModelSelectionsToViewer() {
  if (!viewer || typeof viewer.applyModelSelections !== "function") return;
  const entries = modelEntriesFromSelections(modelSlots, modelSelections);
  await viewer.applyModelSelections(entries);
}

function scheduleModelViewerUpdate() {
  if (modelTextTimer) clearTimeout(modelTextTimer);
  modelTextTimer = setTimeout(async () => {
    modelTextTimer = null;
    try {
      await applyModelSelectionsToViewer();
    } catch (err) {
      toast("Impossible d'afficher l'élément 3D", "error");
    }
  }, 140);
}

async function applyAllToViewer() {
  if (!viewer) return;
  let changed = false;
  for (const slot of slots) {
    const selection = selections.get(slot.id);
    if (!selection) continue;
    try {
      await applySelectionToViewer(slot, selection);
    } catch (err) {
      if (slot.slot_type === "image" && activeImageOf(selection)) {
        const fallback = fallbackColorSelection(slot);
        if (fallback) selections.set(slot.id, fallback);
        else selections.delete(slot.id);
        changed = true;
        try {
          if (fallback) await applySelectionToViewer(slot, fallback);
          else await viewer.setImage(slot.material_name, null);
        } catch (e) {
          /* ignore */
        }
        toast("Une image n'a pas pu être affichée sur « " + slot.label + " »", "error");
      }
    }
  }
  if (changed) {
    renderControls();
    updatePrice(false);
  }
  try {
    await applyModelSelectionsToViewer();
  } catch (err) {
    toast("Impossible d'afficher les éléments 3D", "error");
  }
}

function slotHtml(slot) {
  const selection = selections.get(slot.id) || {};
  let body;

  if (slot.slot_type === "color") {
    const current = selectedOption(slot);
    const swatches = slot.options
      .map((opt) => {
        const delta = Number(opt.price_delta)
          ? " (" + deltaTxt(opt.price_delta) + ")"
          : "";
        return (
          '<button type="button" class="swatch' +
          (current && current.id === opt.id ? " selected" : "") +
          '" style="--sw:' + esc(opt.value) + '" data-action="color" data-slot-id="' + slot.id +
          '" data-option-id="' + opt.id + '" title="' + esc(opt.label + delta) +
          '" aria-label="' + esc(opt.label + delta) + '"></button>'
        );
      })
      .join("");
    body =
      '<div class="swatches">' + swatches + "</div>" +
      '<div class="control-selected">Sélection : <b>' +
      (current ? esc(current.label) : "—") +
      "</b>" +
      (current && Number(current.price_delta)
        ? '<span class="delta">(' + deltaTxt(current.price_delta) + ")</span>"
        : "") +
      "</div>";
  } else if (slot.slot_type === "finish") {
    const current = selectedOption(slot);
    const pills = slot.options
      .map((opt) => {
        const delta = Number(opt.price_delta)
          ? '<span class="delta">' + deltaTxt(opt.price_delta) + "</span>"
          : "";
        return (
          '<button type="button" class="pill' +
          (current && current.id === opt.id ? " selected" : "") +
          '" data-action="finish" data-slot-id="' + slot.id +
          '" data-option-id="' + opt.id + '">' +
          esc(opt.label) + delta + "</button>"
        );
      })
      .join("");
    body = '<div class="pills">' + pills + "</div>";
  } else {
    const layers = layersOf(selection);
    const rememberedImage = rememberedImageOf(selection);
    const hasImage = Boolean(activeImageOf(selection));
    const current = selection.mode === "color" ? selectedOption(slot) : null;
    const swatches = slot.options
      .map((opt) => {
        const delta = Number(opt.price_delta)
          ? " (" + deltaTxt(opt.price_delta) + ")"
          : "";
        return (
          '<button type="button" class="swatch' +
          (current && current.id === opt.id ? " selected" : "") +
          '" style="--sw:' + esc(opt.value) + '" data-action="color" data-slot-id="' + slot.id +
          '" data-option-id="' + opt.id + '" title="' + esc(opt.label + delta) +
          '" aria-label="' + esc(opt.label + delta) + '"></button>'
        );
      })
      .join("");
    const colorBlock = slot.options.length
      ? '<div class="swatches">' + swatches + "</div>" +
        '<div class="control-selected">Couleur : <b>' +
        (current ? esc(current.label) : "—") +
        "</b>" +
        (current && Number(current.price_delta)
          ? '<span class="delta">(' + deltaTxt(current.price_delta) + ")</span>"
          : "") +
        "</div>"
      : "";
    const exclusiveHint = slot.options.length
      ? '<p class="image-hint">Choisir une couleur n\'efface pas vos calques d\'images : ils sont conservés et réapplicables en un clic. Appliquer une image remplace la couleur active.</p>'
      : "";
    const presets = slot.preset_images || [];
    const atMax = layers.length >= MAX_IMAGE_LAYERS;
    const uploadButton =
      '<label class="btn btn-secondary btn-sm file-btn' + (atMax ? " disabled" : "") + '">' +
      (layers.length ? "Ajouter un calque" : "Importer votre image") +
      '<input type="file" accept="image/png,image/jpeg,image/webp" data-action="image-file" data-slot-id="' +
      slot.id + '"' + (atMax ? " disabled" : "") + "></label>";
    const imageMain = hasImage
      ? imageStageHtml(slot, selection) +
        imageLayersHtml(slot, selection) +
        '<div class="image-actions">' +
        uploadButton +
        '<button type="button" class="btn btn-ghost btn-sm" data-action="image-remove" data-slot-id="' +
        slot.id + '">Tout retirer</button>' +
        "</div>" +
        imageTransformHtml(slot, selection)
      : (rememberedImage ? imageRecallHtml(slot, selection) : "") +
        '<div class="image-actions">' + uploadButton + "</div>";
    body =
      colorBlock +
      exclusiveHint +
      '<div class="image-control">' +
      '<div class="image-import-block" data-dropzone-slot-id="' + slot.id + '">' +
      (presets.length ? '<div class="image-block-title">Votre image</div>' : "") +
      imageMain +
      (atMax
        ? '<p class="image-hint">Maximum de ' + MAX_IMAGE_LAYERS +
          " calques atteint pour cette surface.</p>"
        : "") +
      "</div>" +
      presetGalleryHtml(slot, selection) +
      '<p class="image-hint">Vous pouvez superposer jusqu\'à ' + MAX_IMAGE_LAYERS +
      " calques d'images, prédéfinies ou les vôtres, et glisser-déposer un fichier sur la zone d'import. " +
      "PNG, JPEG ou WebP — 5 Mo max par image. L'image s'applique directement sur la surface « " +
      esc(slot.label) +
      " » du modèle ; les zones transparentes laissent apparaître la couleur ou le calque du dessous.</p>" +
      (Number(slot.image_price_delta) > 0
        ? '<p class="image-hint">Supplément image personnalisée : <b>' +
          deltaTxt(slot.image_price_delta) +
          "</b> (facturé une seule fois par surface, quel que soit le nombre de calques).</p>"
        : "") +
      "</div>";
  }

  return (
    '<section class="control-group" data-group="' + slot.id + '">' +
    '<div class="control-head"><h3>' + esc(slot.label) + "</h3>" +
    '<span class="control-type">' + (SLOT_TYPE_LABELS[slot.slot_type] || slot.slot_type) + "</span></div>" +
    body +
    "</section>"
  );
}

function stockText() {
  if (product.stock_quantity == null) return "Stock illimité";
  if (Number(product.stock_quantity) <= 0) return "Rupture de stock";
  return product.stock_quantity + " unité" + (product.stock_quantity > 1 ? "s" : "") + " en stock";
}

function modelSlotHtml(slot) {
  const type = slot.slot_type === "text" ? "text" : "part";
  const current = selectedModelOption(slot);
  const options = slot.options || [];
  let body;
  if (type === "part") {
    if (!options.length) {
      body = '<p class="field-hint">Aucune variante 3D disponible pour cet emplacement.</p>';
    } else {
      body =
        '<div class="model-part-options">' +
        options
          .map((opt) => {
            const selected = current && current.id === opt.id;
            const delta = Number(opt.price_delta)
              ? '<span class="delta">' + deltaTxt(opt.price_delta) + "</span>"
              : "";
            return (
              '<button type="button" class="model-part-option' +
              (selected ? " selected" : "") +
              '" data-action="model-option" data-slot-id="' + slot.id +
              '" data-option-id="' + opt.id +
              '" aria-pressed="' + (selected ? "true" : "false") + '">' +
              "<span>" + esc(opt.label) + "</span>" + delta + "</button>"
            );
          })
          .join("") +
        "</div>";
    }
  } else {
    const max = Math.max(1, Number(slot.max_length) || 12);
    const text = modelTextValue(slot);
    const length = Array.from(text).length;
    const swatches = options
      .map((opt) => {
        const selected = current && current.id === opt.id;
        const label = opt.label + deltaTxt(opt.price_delta);
        return (
          '<button type="button" class="swatch' + (selected ? " selected" : "") +
          '" style="--sw:' + esc(opt.value) + '" data-action="model-text-color" data-slot-id="' +
          slot.id + '" data-option-id="' + opt.id + '" title="' + esc(label) +
          '" aria-label="' + esc(label) + '"></button>'
        );
      })
      .join("");
    body =
      '<label class="field-label" for="model-text-' + slot.id + '">Texte à afficher</label>' +
      '<input class="input model-text-input" id="model-text-' + slot.id +
      '" type="text" data-action="model-text" data-slot-id="' + slot.id +
      '" maxlength="' + max + '" value="' + esc(text) +
      '" placeholder="Votre texte…" autocomplete="off">' +
      '<div class="model-text-meta"><span class="field-hint model-text-count" data-model-count="' +
      slot.id + '">' + length + " / " + max + "</span>" +
      (current
        ? '<span class="control-selected">Couleur : <b>' + esc(current.label) + "</b>" +
          (Number(current.price_delta)
            ? " (" + deltaTxt(current.price_delta) + ")"
            : "") + "</span>"
        : "") +
      "</div>" +
      (options.length
        ? '<div class="swatches model-text-colors">' + swatches + "</div>"
        : '<p class="field-hint">Aucune couleur de texte disponible.</p>');
  }
  return (
    '<div class="control-group model-control" data-model-group="' + slot.id + '">' +
    '<div class="control-head"><span class="control-label">' +
    esc(slot.label || MODEL_SLOT_LABELS[type]) +
    '</span><span class="model-badge">' + MODEL_SLOT_LABELS[type] + "</span></div>" +
    body +
    "</div>"
  );
}

function updateModelGroup(slot) {
  const controls = $("config-controls");
  const node = controls.querySelector('[data-model-group="' + slot.id + '"]');
  if (node) node.outerHTML = modelSlotHtml(slot);
}

function renderControls() {
  const outOfStock = product.stock_quantity === 0;
  const brief =
    '<div class="product-brief">' +
    (product.description
      ? '<p class="prod-desc">' + esc(product.description) + "</p>"
      : "") +
    '<div class="prod-base"><span>Prix de base HT</span><strong>' +
    price(product.base_price) + "</strong></div>" +
    '<div class="prod-taxes"><span>TVA : <b>' + window.Layout.formatRate(product.tva_rate || 0) +
    " %</b></span><span class=\"prod-stock" + (outOfStock ? " out" : "") + '">' +
    esc(stockText()) + "</span></div></div>";

  const groups = slots.length
    ? slots.map(slotHtml).join("")
    : modelSlots.length
      ? ""
      : '<div class="control-group"><div class="info-box">Ce produit n\'a pas encore de surfaces personnalisables. Vous pouvez tout de mǦme demander un devis.</div></div>';
  const modelGroups = modelSlots.length
    ? '<div class="model-controls">' + modelSlots.map(modelSlotHtml).join("") + "</div>"
    : "";

  $("config-controls").innerHTML = brief + groups + modelGroups;
}

function updateGroup(slot) {
  const controls = $("config-controls");
  const node = controls.querySelector('[data-group="' + slot.id + '"]');
  if (node) node.outerHTML = slotHtml(slot);
}

function renderProductHeader() {
  document.title = product.nom + " — Forma3D";
  $("product-name").textContent = product.nom;
  $("product-merchant").textContent = product.merchant_nom
    ? "Proposé par " + product.merchant_nom
    : "";
  const cat = $("product-cat");
  if (product.categorie) {
    cat.textContent = product.categorie;
    cat.hidden = false;
  }
}

function initDefaultModelSelections() {
  for (const slot of modelSlots) {
    if (modelSelections.has(slot.id)) continue;
    const option = defaultModelOption(slot);
    modelSelections.set(slot.id, {
      option_id: option ? option.id : null,
      text: "",
    });
  }
}

function initDefaultSelections() {
  initDefaultModelSelections();
  for (const slot of slots) {
    if (selections.has(slot.id)) continue;
    if (slot.slot_type === "color" || slot.slot_type === "finish") {
      const option = defaultOption(slot);
      if (option) selections.set(slot.id, { option_id: option.id });
    } else if (slot.slot_type === "image" && slot.options.length) {
      const option = defaultOption(slot);
      if (option) {
        selections.set(slot.id, {
          mode: "color",
          option_id: option.id,
          images: [],
          activeLayer: 0,
        });
      }
    }
  }
}

function applyConfigModelSelections(entries) {
  for (const entry of entries) {
    if (!entry || entry.slot_kind !== "model") continue;
    const slot = modelSlots.find((s) => s.id === Number(entry.slot_id));
    if (!slot) continue;
    const options = slot.options || [];
    let option = null;
    if (entry.option_id != null) {
      option = options.find((opt) => opt.id === Number(entry.option_id)) || null;
    }
    if (!option && slot.slot_type === "text" && entry.color) {
      option = options.find((opt) => opt.value === entry.color) || null;
    }
    if (!option) option = defaultModelOption(slot);
    const max = Math.max(1, Number(slot.max_length) || 60);
    const rawText = typeof entry.text === "string" ? entry.text : "";
    const text = Array.from(rawText.trim()).slice(0, max).join("");
    modelSelections.set(slot.id, {
      option_id: option ? option.id : null,
      text,
    });
  }
}

function applyConfigSelections(entries) {
  if (!Array.isArray(entries)) return;
  applyConfigModelSelections(entries);
  for (const entry of entries) {
    let slot = slots.find((s) => s.id === entry.slot_id);
    if (!slot) {
      slot = slots.find((s) => s.material_name === entry.material_name);
    }
    if (!slot) continue;
    if (entry.slot_type === "color" || entry.slot_type === "finish") {
      const option =
        slot.options.find((opt) => opt.value === entry.value) ||
        slot.options.find((opt) => opt.id === entry.option_id) ||
        defaultOption(slot);
      if (slot.slot_type === "image") {
        if (option) {
          selections.set(slot.id, {
            mode: "color",
            option_id: option.id,
            images: [],
            activeLayer: 0,
          });
        } else {
          selections.delete(slot.id);
        }
      } else if (option) {
        selections.set(slot.id, { option_id: option.id });
      } else {
        selections.delete(slot.id);
      }
    } else if (entry.slot_type === "image") {
      let rawLayers = [];
      if (Array.isArray(entry.images)) rawLayers = entry.images;
      else if (entry.url) rawLayers = [entry];
      const layers = rawLayers
        .map(normalizeLayer)
        .filter(Boolean)
        .slice(0, MAX_IMAGE_LAYERS);
      if (layers.length) {
        selections.set(slot.id, {
          mode: "image",
          option_id: null,
          images: layers,
          activeLayer: 0,
        });
      } else if (entry.option_id != null) {
        const option = slot.options.find((opt) => opt.id === Number(entry.option_id));
        if (option) {
          selections.set(slot.id, {
            mode: "color",
            option_id: option.id,
            images: [],
            activeLayer: 0,
          });
        }
      }
    }
  }
}

function payloadLayer(layer) {
  const entry = {
    transform: normalizeImageTransform(layer.transform),
    opacity: normalizeOpacity(layer.opacity),
    blend: normalizeBlendMode(layer.blend),
  };
  if (layer.source === "preset" && layer.preset_image_id != null) {
    entry.preset_image_id = layer.preset_image_id;
  } else if (layer.texture_upload_id != null) {
    entry.texture_upload_id = layer.texture_upload_id;
  } else {
    return null;
  }
  return entry;
}

function buildSelectionsPayload() {
  const payload = {};
  for (const slot of slots) {
    const selection = selections.get(slot.id);
    if (!selection) continue;
    if (slot.slot_type === "image") {
      const layers = layersOf(selection);
      if (selection.mode === "image" && layers.length) {
        const images = layers.map(payloadLayer).filter(Boolean);
        if (images.length) {
          payload[String(slot.id)] = { images };
          continue;
        }
      }
      if (selection.option_id != null) {
        payload[String(slot.id)] = { option_id: selection.option_id };
      }
    } else if (selection.option_id != null) {
      payload[String(slot.id)] = { option_id: selection.option_id };
    }
  }
  return payload;
}

function draftStorageKey(productId) {
  return DRAFT_PREFIX + productId;
}

function serializeSelectionForDraft(slot, selection) {
  if (!selection) return null;
  if (slot.slot_type === "image") {
    const layers = layersOf(selection).map((layer) => {
      const entry = {
        source: layer.source === "preset" ? "preset" : "upload",
        url: layer.url,
        label: layer.label || "",
        transform: normalizeImageTransform(layer.transform),
        opacity: normalizeOpacity(layer.opacity),
        blend: normalizeBlendMode(layer.blend),
      };
      if (layer.texture_upload_id != null) entry.texture_upload_id = layer.texture_upload_id;
      if (layer.preset_image_id != null) entry.preset_image_id = layer.preset_image_id;
      return entry;
    });
    const entry = {
      slot_id: slot.id,
      material_name: slot.material_name,
      mode: selection.mode === "image" && layers.length ? "image" : "color",
    };
    if (selection.option_id != null) entry.option_id = selection.option_id;
    if (layers.length) entry.images = layers;
    entry.activeLayer = activeLayerIndex(selection);
    return entry;
  }
  if (selection.option_id != null) {
    return {
      slot_id: slot.id,
      material_name: slot.material_name,
      option_id: selection.option_id,
    };
  }
  return null;
}

function saveDraftNow() {
  if (!product) return;
  try {
    const entries = [];
    for (const slot of slots) {
      const serialized = serializeSelectionForDraft(slot, selections.get(slot.id));
      if (serialized) entries.push(serialized);
    }
    const modelEntries = [];
    for (const slot of modelSlots) {
      const selection = modelSelections.get(slot.id);
      if (!selection) continue;
      modelEntries.push({
        slot_id: slot.id,
        option_id: selection.option_id != null ? selection.option_id : null,
        text: typeof selection.text === "string" ? selection.text : "",
      });
    }
    window.localStorage.setItem(
      draftStorageKey(product.id),
      JSON.stringify({
        v: 1,
        product_id: product.id,
        saved_at: Date.now(),
        selections: entries,
        model_selections: modelEntries,
      })
    );
  } catch (err) {
    /* stockage local indisponible */
  }
}

function saveDraftSoon() {
  if (draftTimer) clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    draftTimer = null;
    saveDraftNow();
  }, 200);
}

function flushDraft() {
  if (!draftTimer) return;
  clearTimeout(draftTimer);
  draftTimer = null;
  saveDraftNow();
}

function readDraft(productId) {
  try {
    const raw = window.localStorage.getItem(draftStorageKey(productId));
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data || data.v !== 1 || Number(data.product_id) !== Number(productId)) return null;
    if (!Array.isArray(data.selections)) return null;
    return {
      selections: data.selections,
      model_selections: Array.isArray(data.model_selections) ? data.model_selections : [],
    };
  } catch (err) {
    return null;
  }
}

function applyDraftModelSelections(entries) {
  if (!Array.isArray(entries)) return;
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const slot = modelSlots.find((s) => s.id === Number(entry.slot_id));
    if (!slot) continue;
    const options = slot.options || [];
    let option =
      entry.option_id != null
        ? options.find((opt) => opt.id === Number(entry.option_id)) || null
        : null;
    if (!option) option = defaultModelOption(slot);
    const max = Math.max(1, Number(slot.max_length) || 60);
    const rawText = typeof entry.text === "string" ? entry.text : "";
    const text = Array.from(rawText.trim()).slice(0, max).join("");
    modelSelections.set(slot.id, { option_id: option ? option.id : null, text });
  }
}

function applyDraftSelections(draft) {
  const entries = Array.isArray(draft) ? draft : draft && Array.isArray(draft.selections) ? draft.selections : [];
  const modelEntries = Array.isArray(draft) ? [] : draft && Array.isArray(draft.model_selections) ? draft.model_selections : [];
  applyDraftModelSelections(modelEntries);
  if (!Array.isArray(entries)) return;
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    let slot = slots.find((s) => s.id === Number(entry.slot_id));
    if (!slot) slot = slots.find((s) => s.material_name === entry.material_name);
    if (!slot) continue;
    if (slot.slot_type === "image") {
      let rawLayers = [];
      if (Array.isArray(entry.images)) rawLayers = entry.images;
      else if (entry.image) rawLayers = [entry.image];
      const layers = rawLayers
        .map(normalizeLayer)
        .filter(Boolean)
        .slice(0, MAX_IMAGE_LAYERS);
      const option =
        entry.option_id != null
          ? slot.options.find((opt) => opt.id === Number(entry.option_id))
          : null;
      const parsedActive = Number(entry.activeLayer);
      const activeLayer = layers.length
        ? Math.min(
            Math.max(Number.isFinite(parsedActive) ? Math.trunc(parsedActive) : 0, 0),
            layers.length - 1
          )
        : 0;
      if (entry.mode === "image" && layers.length) {
        selections.set(slot.id, {
          mode: "image",
          option_id: option ? option.id : null,
          images: layers,
          activeLayer,
        });
      } else if (option) {
        selections.set(slot.id, {
          mode: "color",
          option_id: option.id,
          images: layers,
          activeLayer,
        });
      } else if (layers.length) {
        selections.set(slot.id, {
          mode: "color",
          option_id: null,
          images: layers,
          activeLayer,
        });
      }
    } else if (slot.slot_type === "color" || slot.slot_type === "finish") {
      const option = slot.options.find((opt) => opt.id === Number(entry.option_id));
      if (option) selections.set(slot.id, { option_id: option.id });
    }
  }
}

function saveConfiguration() {
  const payload = buildSelectionsPayload();
  const modelPayload = modelSelectionsPayload(modelSlots, modelSelections);
  const key = JSON.stringify({ selections: payload, model_selections: modelPayload });
  if (
    lastSavedConfig &&
    lastSavedConfig.productId === product.id &&
    lastSavedConfig.key === key
  ) {
    return Promise.resolve({ share_code: lastSavedConfig.shareCode });
  }
  return window.API.api("/configurations", {
    method: "POST",
    body: { product_id: product.id, selections: payload, model_selections: modelPayload },
  }).then((cfg) => {
    lastSavedConfig = { productId: product.id, key, shareCode: cfg.share_code };
    return cfg;
  });
}

function shareUrlFor(code) {
  return (
    window.location.origin +
    window.location.pathname +
    "?id=" +
    product.id +
    "&share=" +
    encodeURIComponent(code)
  );
}

function showShareBox(url) {
  const box = $("share-box");
  box.classList.remove("hidden");
  box.innerHTML =
    '<label for="share-url">Lien de partage de la configuration</label>' +
    '<div class="share-row"><input class="input" id="share-url" type="text" readonly value="' +
    esc(url) +
    '"><button class="btn btn-secondary btn-sm" id="copy-share-btn" type="button">Copier</button></div>';
  const input = $("share-url");
  const copyBtn = $("copy-share-btn");
  copyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast("Lien copié dans le presse-papiers", "success");
    } catch (err) {
      input.focus();
      input.select();
      try {
        document.execCommand("copy");
        toast("Lien copié dans le presse-papiers", "success");
      } catch (e) {
        toast("Copiez le lien manuellement", "info");
      }
    }
  });
}

function selectionSummaryHtml() {
  const chips = [];
  for (const slot of slots) {
    const selection = selections.get(slot.id);
    if (!selection) continue;
    if (slot.slot_type === "image") {
      const activeImage = activeImageOf(selection);
      if (activeImage) {
        const imageDelta = Number(slot.image_price_delta)
          ? '<span class="delta">' + deltaTxt(slot.image_price_delta) + "</span>"
          : "";
        const layers = layersOf(selection);
        const what =
          layers.length > 1
            ? layers.length + " calques d'images"
            : activeImage.source === "preset" && activeImage.label
              ? "image prédéfinie « " + esc(activeImage.label) + " »"
              : "image personnalisée";
        chips.push(
          '<span class="sel-chip"><b>' + esc(slot.label) + "</b> " + what +
            imageDelta + "</span>"
        );
        continue;
      }
      const colorOption = slot.options.find((opt) => opt.id === selection.option_id);
      if (colorOption) {
        const delta = Number(colorOption.price_delta)
          ? '<span class="delta">' + deltaTxt(colorOption.price_delta) + "</span>"
          : "";
        chips.push(
          '<span class="sel-chip"><span class="swatch-dot" style="background:' +
            esc(colorOption.value) + '"></span><b>' + esc(slot.label) + "</b> " +
            esc(colorOption.label) + delta + "</span>"
        );
      }
      continue;
    }
    const option = slot.options.find((opt) => opt.id === selection.option_id);
    if (!option) continue;
    const dot =
      slot.slot_type === "color"
        ? '<span class="swatch-dot" style="background:' + esc(option.value) + '"></span>'
        : "";
    const delta = Number(option.price_delta)
      ? '<span class="delta">' + deltaTxt(option.price_delta) + "</span>"
      : "";
    chips.push(
      '<span class="sel-chip">' + dot + "<b>" + esc(slot.label) + "</b> " +
      esc(option.label) + delta + "</span>"
    );
  }
  for (const slot of modelSlots) {
    const option = selectedModelOption(slot);
    if (slot.slot_type === "part") {
      if (!option) continue;
      const delta = Number(option.price_delta)
        ? '<span class="delta">' + deltaTxt(option.price_delta) + "</span>"
        : "";
      chips.push(
        '<span class="sel-chip sel-chip-model"><b>' + esc(slot.label) +
        "</b> Pièce 3D · " + esc(option.label) + delta + "</span>"
      );
      continue;
    }
    if (slot.slot_type !== "text") continue;
    const text = normalizeModelText(modelTextValue(slot), slot.max_length);
    if (!text || !option) continue;
    const delta = Number(option.price_delta)
      ? '<span class="delta">' + deltaTxt(option.price_delta) + "</span>"
      : "";
    chips.push(
      '<span class="sel-chip sel-chip-model"><span class="swatch-dot" style="background:' +
      esc(option.value) + '"></span><b>' + esc(slot.label) + "</b> Texte 3D « " +
      esc(text) + " » — " + esc(option.label) + delta + "</span>"
    );
  }
  return chips.length ? '<div class="sel-list">' + chips.join("") + "</div>" : "";
}

let modalKeyHandler = null;

function closeQuoteModal() {
  $("modal-root").innerHTML = "";
  if (modalKeyHandler) {
    document.removeEventListener("keydown", modalKeyHandler);
    modalKeyHandler = null;
  }
}

function openQuoteModal() {
  if (!product) return;
  if (product.stock_quantity === 0) {
    toast("Produit en rupture de stock", "error");
    return;
  }
  const user = window.API.getUser();
  const totals = computeTotals();
  currentTotals = totals;
  const unit = totals.subtotal;
  const maxQty =
    product.stock_quantity == null ? 1000 : Math.min(1000, Math.max(0, Number(product.stock_quantity)));
  const previewUrl =
    viewer && typeof viewer.captureImage === "function"
      ? viewer.captureImage() || ""
      : "";

  $("modal-root").innerHTML =
    '<div class="modal-backdrop" id="quote-backdrop">' +
    '<div class="modal" role="dialog" aria-modal="true" aria-labelledby="quote-title">' +
    '<div class="modal-head"><h2 id="quote-title">Demander un devis</h2>' +
    '<button class="modal-close" type="button" data-close-modal aria-label="Fermer">×</button></div>' +
    '<div id="quote-body">' +
    '<div class="quote-summary">' +
    '<div class="row"><span>Produit</span><b>' + esc(product.nom) + "</b></div>" +
    '<div class="row"><span>Prix unitaire HT</span><b>' + price(unit) + "</b></div>" +
    '<div class="row"><span>TVA (' + window.Layout.formatRate(totals.tvaRate) + ' %)</span><b id="quote-tva-echo">' +
    price(totals.tvaAmount) + "</b></div>" +
    '<div class="row total"><span>Total TTC</span><span id="quote-total-echo">' + price(totals.total) + "</span></div>" +
    "</div>" +
    (previewUrl
      ? '<figure class="quote-preview">' +
        '<img src="' + esc(previewUrl) + '" alt="Aperçu 3D de la configuration">' +
        "<figcaption>Aperçu du rendu 3D joint à votre demande</figcaption></figure>"
      : "") +
    '<div id="quote-error" class="form-error hidden" role="alert"></div>' +
    '<form id="quote-form" novalidate>' +
    '<div class="form-grid">' +
    '<div class="field"><label class="field-label" for="quote-name">Votre nom</label>' +
    '<input class="input" id="quote-name" name="customer_name" type="text" value="' +
    esc(user ? user.nom : "") + '" required></div>' +
    '<div class="field"><label class="field-label" for="quote-email">Votre e-mail</label>' +
    '<input class="input" id="quote-email" name="customer_email" type="email" value="' +
    esc(user ? user.email : "") + '" required></div>' +
    '<div class="field"><label class="field-label" for="quote-quantity">Quantité</label>' +
    '<input class="input" id="quote-quantity" name="quantity" type="number" min="1" max="' + maxQty +
    '" step="1" value="1" required>' +
    (product.stock_quantity != null
      ? '<p class="field-hint">' + esc(stockText()) + " — maximum " + maxQty + " pour cette demande.</p>"
      : "") +
    "</div>" +
    '<div class="field field-full"><label class="field-label" for="quote-message">Message (optionnel)</label>' +
    '<textarea class="input" id="quote-message" name="message" placeholder="Précisions sur votre demande (délai, logo, quantité…)" maxlength="2000"></textarea></div>' +
    "</div>" +
    '<div class="hp-field" aria-hidden="true"><label for="quote-website">Site web</label>' +
    '<input id="quote-website" name="website" type="text" tabindex="-1" autocomplete="off"></div>' +
    '<button class="btn btn-primary btn-block" id="quote-submit" type="submit">Envoyer la demande de devis</button>' +
    "</form></div></div></div>";

  modalKeyHandler = (event) => {
    if (event.key === "Escape") closeQuoteModal();
  };
  document.addEventListener("keydown", modalKeyHandler);

  const backdrop = $("quote-backdrop");
  backdrop.addEventListener("click", (event) => {
    if (event.target === backdrop) closeQuoteModal();
  });
  backdrop.querySelectorAll("[data-close-modal]").forEach((btn) => {
    btn.addEventListener("click", closeQuoteModal);
  });

  const quantityInput = $("quote-quantity");
  const totalEcho = $("quote-total-echo");
  const tvaEcho = $("quote-tva-echo");
  function refreshQuoteEcho() {
    let qty = parseInt(quantityInput.value, 10);
    if (!Number.isFinite(qty) || qty < 1) qty = 1;
    if (qty > maxQty) qty = maxQty;
    const lineTotals = computeLineTotals(unit * qty, totals.tvaRate);
    tvaEcho.textContent = price(lineTotals.tvaAmount);
    totalEcho.textContent = price(lineTotals.total);
  }
  quantityInput.addEventListener("input", refreshQuoteEcho);

  const form = $("quote-form");
  const errorBox = $("quote-error");
  const submit = $("quote-submit");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    errorBox.classList.add("hidden");
    const customerName = form.customer_name.value.trim();
    const customerEmail = form.customer_email.value.trim();
    const quantity = parseInt(form.quantity.value, 10);
    const message = form.message.value.trim();
    if (!customerName) return showQuoteError("Votre nom est requis.");
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(customerEmail)) {
      return showQuoteError("Adresse e-mail invalide.");
    }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > maxQty) {
      return showQuoteError(
        product.stock_quantity != null
          ? "Quantité invalide (1 à " + maxQty + " en stock)."
          : "Quantité invalide (1 à 1000)."
      );
    }
    submit.disabled = true;
    submit.textContent = "Envoi de la demande…";
    try {
      const cfg = await saveConfiguration();
      const previewImage = previewUrl.includes(",")
        ? previewUrl.slice(previewUrl.indexOf(",") + 1)
        : "";
      const order = await window.API.api("/orders", {
        method: "POST",
        body: {
          share_code: cfg.share_code,
          customer_name: customerName,
          customer_email: customerEmail,
          quantity,
          message,
          preview_image: previewImage || null,
          website: form.website ? form.website.value : "",
        },
      });
      const url = shareUrlFor(cfg.share_code);
      const trackingToken = order.tracking_token || "";
      const trackingHref = trackingToken
        ? "mes-demandes.html?token=" + encodeURIComponent(trackingToken)
        : "";
      const pdfHref = trackingToken
        ? "/api/orders/track/" + encodeURIComponent(trackingToken) + "/pdf"
        : "";
      window.history.replaceState(null, "", "?id=" + product.id + "&share=" + encodeURIComponent(cfg.share_code));
      showShareBox(url);
      $("quote-body").innerHTML =
        '<div class="quote-success">' +
        '<div class="ok-ring" aria-hidden="true"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg></div>' +
        "<h3>Demande de devis envoyée</h3>" +
        "<p>Votre demande n°" + order.id + " a bien été transmise à " +
        esc(product.merchant_nom || "notre équipe") +
        ". Vous pouvez suivre son avancement et télécharger le devis.</p>" +
        '<div class="quote-summary">' +
        '<div class="row"><span>Quantité</span><b>× ' + quantity + "</b></div>" +
        '<div class="row"><span>Prix unitaire HT</span><b>' + price(order.unit_price) + "</b></div>" +
        '<div class="row"><span>TVA (' + window.Layout.formatRate(order.tva_rate) + " %)</span><b>" +
        price(order.tva_amount) + "</b></div>" +
        '<div class="row total"><span>Total TTC</span><span>' + price(order.total_price) + "</span></div>" +
        "</div>" +
        selectionSummaryHtml() +
        '<div class="quote-actions">' +
        (trackingHref
          ? '<a class="btn btn-ghost btn-block" href="' + esc(trackingHref) + '">Suivre ma demande</a>'
          : "") +
        (pdfHref
          ? '<a class="btn btn-ghost btn-block" href="' + esc(pdfHref) + '">Télécharger le devis PDF</a>'
          : "") +
        '<button class="btn btn-primary btn-block" type="button" data-close-modal>Fermer</button>' +
        "</div></div>";
      $("quote-body").querySelectorAll("[data-close-modal]").forEach((btn) => {
        btn.addEventListener("click", closeQuoteModal);
      });
      toast("Demande de devis envoyée", "success");
    } catch (err) {
      showQuoteError(err.message || "Échec de l'envoi de la demande");
      submit.disabled = false;
      submit.textContent = "Envoyer la demande de devis";
    }
  });

  function showQuoteError(message) {
    errorBox.textContent = message;
    errorBox.classList.remove("hidden");
  }
}

async function uploadImageLayer(slot, file) {
  const allowedTypes = ["image/png", "image/jpeg", "image/webp"];
  const type = String(file.type || "").toLowerCase();
  const nameLooksValid = /\.(png|jpe?g|webp)$/i.test(file.name || "");
  if ((type && !allowedTypes.includes(type)) || (!type && !nameLooksValid)) {
    toast("Format d'image non pris en charge (PNG, JPEG ou WebP)", "error");
    return false;
  }
  if (file.size > MAX_IMAGE_SIZE) {
    toast("Image trop volumineuse (5 Mo maximum)", "error");
    return false;
  }
  const prev = selections.get(slot.id) || null;
  const prevSnapshot = prev
    ? {
        ...prev,
        images: layersOf(prev).map(cloneLayer),
        activeLayer: activeLayerIndex(prev),
      }
    : null;
  const layers = prevSnapshot ? prevSnapshot.images.map(cloneLayer) : [];
  if (layers.length >= MAX_IMAGE_LAYERS) {
    toast("Maximum " + MAX_IMAGE_LAYERS + " calques par surface", "error");
    return false;
  }
  toast("Envoi de l'image…", "info");
  let upload;
  try {
    const formData = new FormData();
    formData.append("product_id", String(product.id));
    formData.append("slot_id", String(slot.id));
    formData.append("file", file);
    upload = await window.API.api("/uploads/texture", {
      method: "POST",
      formData,
      auth: false,
    });
  } catch (err) {
    toast(err.message || "Échec de l'import de l'image", "error");
    return false;
  }
  const newLayer = {
    source: "upload",
    texture_upload_id: upload.id,
    url: upload.url,
    label: file.name || "Image importée",
    transform: normalizeImageTransform(DEFAULT_IMAGE_TRANSFORM),
    opacity: 1,
    blend: "normal",
  };
  layers.push(newLayer);
  const newIndex = layers.length - 1;
  const next = {
    mode: "image",
    option_id: prev && prev.option_id != null ? prev.option_id : null,
    images: layers,
    activeLayer: newIndex,
  };
  try {
    await applyImageLayersWithFit(slot, next, [newIndex]);
  } catch (err) {
    if (prevSnapshot) {
      selections.set(slot.id, prevSnapshot);
      try {
        await applySelectionToViewer(slot, prevSnapshot);
      } catch (e) {
        /* ignore */
      }
    } else {
      selections.delete(slot.id);
      try {
        if (viewer) await viewer.setImageLayers(slot.material_name, []);
      } catch (e) {
        /* ignore */
      }
    }
    toast(err.message || "Échec de l'import de l'image", "error");
    return false;
  }
  const before = snapshotSelections();
  selections.set(slot.id, next);
  recordHistory(before);
  updateGroup(slot);
  updatePrice();
  saveDraftSoon();
  toast(
    layers.length > 1 ? "Nouveau calque ajouté sur le modèle 3D" : "Image appliquée sur le modèle 3D",
    "success"
  );
  return true;
}

function handleModelSelectionClick(action, slot, optionId) {
  const option = (slot.options || []).find((opt) => opt.id === optionId);
  if (!option) return;
  const before = snapshotSelections();
  const previous = modelSelectionOf(slot);
  modelSelections.set(slot.id, {
    option_id: option.id,
    text: typeof previous.text === "string" ? previous.text : "",
  });
  recordHistory(before);
  updateModelGroup(slot);
  updatePrice();
  saveDraftSoon();
  scheduleModelViewerUpdate();
}

function bindControls() {
  const controls = $("config-controls");

  controls.addEventListener("click", async (event) => {
    const btn = event.target.closest("[data-action]");
    if (!btn || btn.disabled) return;
    const action = btn.dataset.action;
    if (action === "model-option" || action === "model-text-color") {
      const modelSlot = modelSlots.find((s) => s.id === Number(btn.dataset.slotId));
      if (modelSlot) handleModelSelectionClick(action, modelSlot, Number(btn.dataset.optionId));
      return;
    }
    const slotId = Number(btn.dataset.slotId);
    const slot = slots.find((s) => s.id === slotId);
    if (!slot) return;

    if (action === "color" || action === "finish") {
      const optionId = Number(btn.dataset.optionId);
      const before = snapshotSelections();
      let next;
      if (slot.slot_type === "image") {
        const prev = selections.get(slot.id) || {};
        next = {
          mode: "color",
          option_id: optionId,
          images: layersOf(prev).map(cloneLayer),
          activeLayer: activeLayerIndex(prev),
        };
      } else {
        next = { option_id: optionId };
      }
      selections.set(slot.id, next);
      try {
        await applySelectionToViewer(slot, next);
      } catch (err) {
        /* ignore */
      }
      recordHistory(before);
      updateGroup(slot);
      updatePrice();
      saveDraftSoon();
    } else if (action === "image-preset" || action === "image-preset-add") {
      const presetId = Number(btn.dataset.presetId);
      const preset = (slot.preset_images || []).find((p) => p.id === presetId);
      if (!preset) return;
      const before = snapshotSelections();
      const addLayer = action === "image-preset-add";
      const prev = selections.get(slot.id) || null;
      const prevSnapshot = prev
        ? {
            ...prev,
            images: layersOf(prev).map(cloneLayer),
            activeLayer: activeLayerIndex(prev),
          }
        : null;
      const layers = prevSnapshot ? prevSnapshot.images.map(cloneLayer) : [];
      if (addLayer && layers.length >= MAX_IMAGE_LAYERS) {
        toast("Maximum " + MAX_IMAGE_LAYERS + " calques par surface", "error");
        return;
      }
      const newLayer = {
        source: "preset",
        preset_image_id: preset.id,
        url: preset.url,
        label: preset.label || "",
        transform: normalizeImageTransform(DEFAULT_IMAGE_TRANSFORM),
        opacity: 1,
        blend: "normal",
      };
      let targetIndex;
      if (addLayer) {
        layers.push(newLayer);
        targetIndex = layers.length - 1;
      } else if (prev && prev.mode === "image" && layers.length) {
        targetIndex = activeLayerIndex(prev);
        layers[targetIndex] = newLayer;
      } else {
        layers.length = 0;
        layers.push(newLayer);
        targetIndex = 0;
      }
      const next = {
        mode: "image",
        option_id: prev && prev.option_id != null ? prev.option_id : null,
        images: layers,
        activeLayer: targetIndex,
      };
      try {
        await applyImageLayersWithFit(slot, next, [targetIndex]);
      } catch (err) {
        if (viewer && viewer.hasMaterial(slot.material_name)) {
          try {
            if (prevSnapshot) await applySelectionToViewer(slot, prevSnapshot);
            else await viewer.setImageLayers(slot.material_name, []);
          } catch (e) {
            /* ignore */
          }
        }
        toast("Impossible d'appliquer cette image prédéfinie", "error");
        return;
      }
      selections.set(slot.id, next);
      recordHistory(before);
      updateGroup(slot);
      updatePrice();
      saveDraftSoon();
      toast(addLayer ? "Calque ajouté" : "Image prédéfinie appliquée", "success");
    } else if (action === "image-reuse") {
      const selection = selections.get(slot.id);
      const layers = layersOf(selection);
      if (!selection || !layers.length) return;
      const before = snapshotSelections();
      const next = {
        ...selection,
        mode: "image",
        images: layers.map(cloneLayer),
        activeLayer: activeLayerIndex(selection),
      };
      try {
        await applySelectionToViewer(slot, next);
      } catch (err) {
        toast("Impossible d'appliquer les images conservées", "error");
        return;
      }
      selections.set(slot.id, next);
      recordHistory(before);
      updateGroup(slot);
      updatePrice();
      saveDraftSoon();
      toast(layers.length > 1 ? "Calques réappliqués" : "Image réappliquée", "success");
    } else if (action === "layer-select") {
      const selection = selections.get(slot.id);
      if (!selection) return;
      const layers = layersOf(selection);
      if (!layers.length) return;
      const index = Number(btn.dataset.layerIndex);
      selection.activeLayer = Math.min(
        Math.max(Number.isFinite(index) ? Math.trunc(index) : 0, 0),
        layers.length - 1
      );
      updateGroup(slot);
      saveDraftSoon();
    } else if (action === "layer-move") {
      const selection = selections.get(slot.id);
      const layers = layersOf(selection);
      if (!selection || !layers.length) return;
      const index = Number(btn.dataset.layerIndex);
      const target = index + (Number(btn.dataset.direction) >= 0 ? 1 : -1);
      if (!Number.isInteger(index) || target < 0 || target >= layers.length) return;
      const before = snapshotSelections();
      const activeBefore = activeLayerIndex(selection);
      const previous = {
        ...selection,
        images: layers.map(cloneLayer),
        activeLayer: activeBefore,
      };
      const nextLayers = previous.images.map(cloneLayer);
      const moved = nextLayers[index];
      nextLayers[index] = nextLayers[target];
      nextLayers[target] = moved;
      let activeAfter = activeBefore;
      if (activeBefore === index) activeAfter = target;
      else if (activeBefore === target) activeAfter = index;
      const next = { ...previous, images: nextLayers, activeLayer: activeAfter };
      try {
        await applySelectionToViewer(slot, next);
      } catch (err) {
        selections.set(slot.id, previous);
        toast("Impossible de réorganiser les calques", "error");
        return;
      }
      selections.set(slot.id, next);
      recordHistory(before);
      updateGroup(slot);
      updatePrice();
      saveDraftSoon();
    } else if (action === "layer-remove") {
      const selection = selections.get(slot.id);
      const layers = layersOf(selection);
      if (!selection || !layers.length) return;
      const index = Number(btn.dataset.layerIndex);
      if (!Number.isInteger(index) || index < 0 || index >= layers.length) return;
      const before = snapshotSelections();
      const previous = {
        ...selection,
        images: layers.map(cloneLayer),
        activeLayer: activeLayerIndex(selection),
      };
      const nextLayers = previous.images.map(cloneLayer);
      nextLayers.splice(index, 1);
      if (!nextLayers.length) {
        await clearImagesFromSlot(slot, selection);
        return;
      }
      let activeLayer = previous.activeLayer;
      if (index < previous.activeLayer) activeLayer = previous.activeLayer - 1;
      else if (index === previous.activeLayer) {
        activeLayer = Math.min(previous.activeLayer, nextLayers.length - 1);
      }
      activeLayer = Math.max(0, Math.min(activeLayer, nextLayers.length - 1));
      const next = { ...previous, images: nextLayers, activeLayer };
      try {
        await applySelectionToViewer(slot, next);
      } catch (err) {
        selections.set(slot.id, previous);
        toast("Impossible de retirer ce calque", "error");
        return;
      }
      selections.set(slot.id, next);
      recordHistory(before);
      updateGroup(slot);
      updatePrice();
      saveDraftSoon();
      toast("Calque retiré", "info");
    } else if (action === "image-remove") {
      const selection = selections.get(slot.id);
      await clearImagesFromSlot(slot, selection);
    } else if (
      action === "image-rotate" ||
      action === "image-flip" ||
      action === "image-fit" ||
      action === "image-reset"
    ) {
      const selection = selections.get(slot.id);
      const image = activeImageOf(selection);
      if (!image) return;
      const before = snapshotSelections();
      const index = activeLayerIndex(selection);
      const t = imageTransformOf(selection);
      if (action === "image-rotate") {
        let rotation = t.rotation + Number(btn.dataset.delta || 0);
        while (rotation > 180) rotation -= 360;
        while (rotation < -180) rotation += 360;
        t.rotation = rotation;
      } else if (action === "image-flip") {
        if (btn.dataset.axis === "x") t.flip_x = !t.flip_x;
        else t.flip_y = !t.flip_y;
      } else if (action === "image-fit") {
        const mode = btn.dataset.mode === "cover" ? "cover" : "contain";
        const fitted = fitImageTransform(slot, mode, t.rotation, index);
        t.zoom = fitted.zoom;
        t.offset_x = fitted.offset_x;
        t.offset_y = fitted.offset_y;
      } else {
        Object.assign(
          t,
          fitImageTransform(slot, "cover", DEFAULT_IMAGE_TRANSFORM.rotation, index)
        );
      }
      image.transform = normalizeImageTransform(t);
      if (viewer) {
        viewer.setImageLayerTransform(slot.material_name, index, image.transform);
      }
      recordHistory(before);
      syncTransformControls(slot);
      saveDraftSoon();
    }
  });

  controls.addEventListener("input", (event) => {
    const modelText = event.target.closest('input[data-action="model-text"]');
    if (modelText) {
      const slot = modelSlots.find((s) => s.id === Number(modelText.dataset.slotId));
      if (!slot) return;
      const max = Math.max(1, Number(slot.max_length) || 12);
      const chars = Array.from(modelText.value || "");
      if (chars.length > max) modelText.value = chars.slice(0, max).join("");
      const value = modelText.value;
      const before = snapshotSelections();
      const previous = modelSelectionOf(slot);
      modelSelections.set(slot.id, {
        option_id: previous.option_id != null ? previous.option_id : (selectedModelOption(slot) || {}).id ?? null,
        text: value,
      });
      recordHistory(before, "model-text:" + slot.id);
      const control = modelText.closest(".model-control");
      const count = control ? control.querySelector(".model-text-count") : null;
      if (count) count.textContent = Array.from(value).length + " / " + max;
      updatePrice(false);
      saveDraftSoon();
      scheduleModelViewerUpdate();
      return;
    }
    const searchInput = event.target.closest('input[data-action="preset-search"]');
    if (searchInput) {
      const slotId = Number(searchInput.dataset.slotId);
      const slot = slots.find((s) => s.id === slotId);
      if (!slot) return;
      presetFilterFor(slotId).query = searchInput.value;
      updatePresetGrid(slot);
      return;
    }
    const opacityInput = event.target.closest('input[data-action="image-opacity"]');
    if (opacityInput) {
      const slotId = Number(opacityInput.dataset.slotId);
      const slot = slots.find((s) => s.id === slotId);
      const selection = selections.get(slotId);
      const layers = layersOf(selection);
      const index = activeLayerIndex(selection);
      if (!slot || !layers[index]) return;
      const before = snapshotSelections();
      layers[index].opacity = normalizeOpacity(Number(opacityInput.value) / 100);
      if (viewer) {
        viewer.setImageLayerOpacity(slot.material_name, index, layers[index].opacity);
      }
      recordHistory(before, "opacity:" + slotId + ":" + index);
      const wrapper = opacityInput.closest(".image-layer-opacity");
      const output = wrapper ? wrapper.querySelector("output") : null;
      if (output) output.textContent = Math.round(layers[index].opacity * 100) + " %";
      updateStageLayers(slot);
      saveDraftSoon();
      return;
    }
    const input = event.target.closest('input[data-action="image-transform"]');
    if (!input) return;
    const slotId = Number(input.dataset.slotId);
    const slot = slots.find((s) => s.id === slotId);
    const selection = selections.get(slotId);
    const image = activeImageOf(selection);
    if (!slot || !image) return;
    const before = snapshotSelections();
    const index = activeLayerIndex(selection);
    const t = imageTransformOf(selection);
    const value = Number(input.value);
    const field = input.dataset.field;
    if (field === "zoom") t.zoom = value / 100;
    else if (field === "offset_x") t.offset_x = value / 100;
    else if (field === "offset_y") t.offset_y = value / 100;
    else if (field === "rotation") t.rotation = value;
    image.transform = normalizeImageTransform(t);
    if (viewer) {
      viewer.setImageLayerTransform(slot.material_name, index, image.transform);
    }
    recordHistory(before, "transform:" + slotId + ":" + index + ":" + field);
    syncTransformControls(slot);
    saveDraftSoon();
  });

  controls.addEventListener(
    "wheel",
    (event) => {
      const stage = event.target.closest(".image-stage");
      if (!stage) return;
      const slotId = Number(stage.dataset.slotId);
      const slot = slots.find((s) => s.id === slotId);
      const selection = selections.get(slotId);
      const image = activeImageOf(selection);
      if (!slot || !image) return;
      event.preventDefault();
      const before = snapshotSelections();
      const index = activeLayerIndex(selection);
      const t = imageTransformOf(selection);
      t.zoom *= Math.exp(-event.deltaY * 0.0015);
      image.transform = normalizeImageTransform(t);
      if (viewer) {
        viewer.setImageLayerTransform(slot.material_name, index, image.transform);
      }
      recordHistory(before, "wheel:" + slotId + ":" + index);
      syncTransformControls(slot);
      saveDraftSoon();
    },
    { passive: false }
  );

  controls.addEventListener("pointerdown", (event) => {
    const stage = event.target.closest(".image-stage");
    if (!stage || event.button !== 0) return;
    const slotId = Number(stage.dataset.slotId);
    const slot = slots.find((s) => s.id === slotId);
    const selection = selections.get(slotId);
    if (!slot || !activeImageOf(selection)) return;
    event.preventDefault();
    const before = snapshotSelections();
    let moved = false;
    const t = imageTransformOf(selection);
    const start = {
      x: event.clientX,
      y: event.clientY,
      offsetX: t.offset_x,
      offsetY: t.offset_y,
    };
    stage.setPointerCapture(event.pointerId);
    stage.classList.add("dragging");

    const move = (ev) => {
      if (ev.pointerId !== event.pointerId) return;
      const current = selections.get(slotId);
      const currentImage = activeImageOf(current);
      if (!currentImage) return;
      const index = activeLayerIndex(current);
      const next = imageTransformOf(current);
      next.offset_x =
        start.offsetX - (ev.clientX - start.x) / (stage.clientWidth || 1);
      next.offset_y =
        start.offsetY + (ev.clientY - start.y) / (stage.clientHeight || 1);
      currentImage.transform = normalizeImageTransform(next);
      moved = true;
      if (viewer) {
        viewer.setImageLayerTransform(slot.material_name, index, currentImage.transform);
      }
      syncTransformControls(slot);
    };

    const end = (ev) => {
      if (ev.pointerId !== event.pointerId) return;
      stage.classList.remove("dragging");
      stage.removeEventListener("pointermove", move);
      stage.removeEventListener("pointerup", end);
      stage.removeEventListener("pointercancel", end);
      try {
        stage.releasePointerCapture(event.pointerId);
      } catch (err) {
        /* ignore */
      }
      if (moved) {
        recordHistory(before);
      }
      saveDraftSoon();
    };

    stage.addEventListener("pointermove", move);
    stage.addEventListener("pointerup", end);
    stage.addEventListener("pointercancel", end);
  });

  controls.addEventListener("change", async (event) => {
    const blendSelect = event.target.closest('select[data-action="image-blend"]');
    if (blendSelect) {
      const slotId = Number(blendSelect.dataset.slotId);
      const slot = slots.find((s) => s.id === slotId);
      const selection = selections.get(slotId);
      const layers = layersOf(selection);
      const index = activeLayerIndex(selection);
      if (!slot || !layers[index]) return;
      const before = snapshotSelections();
      layers[index].blend = normalizeBlendMode(blendSelect.value);
      blendSelect.value = layers[index].blend;
      if (viewer) {
        viewer.setImageLayerBlend(slot.material_name, index, layers[index].blend);
      }
      recordHistory(before);
      updateStageLayers(slot);
      saveDraftSoon();
      return;
    }
    const sortSelect = event.target.closest('select[data-action="preset-sort"]');
    if (sortSelect) {
      const slotId = Number(sortSelect.dataset.slotId);
      const slot = slots.find((s) => s.id === slotId);
      if (!slot) return;
      presetFilterFor(slotId).sort = sortSelect.value;
      updatePresetGrid(slot);
      return;
    }
    const input = event.target.closest('input[data-action="image-file"]');
    if (!input) return;
    const slotId = Number(input.dataset.slotId);
    const slot = slots.find((s) => s.id === slotId);
    const file = input.files && input.files[0];
    if (!slot || !file) {
      input.value = "";
      return;
    }
    try {
      await uploadImageLayer(slot, file);
    } finally {
      input.value = "";
    }
  });

  controls.addEventListener("dragover", (event) => {
    const block = event.target.closest(".image-import-block[data-dropzone-slot-id]");
    if (!block) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    block.classList.add("drag-over");
  });

  controls.addEventListener("dragleave", (event) => {
    const block = event.target.closest(".image-import-block[data-dropzone-slot-id]");
    if (!block) return;
    if (!block.contains(event.relatedTarget)) block.classList.remove("drag-over");
  });

  controls.addEventListener("drop", async (event) => {
    const block = event.target.closest(".image-import-block[data-dropzone-slot-id]");
    if (!block) return;
    event.preventDefault();
    block.classList.remove("drag-over");
    const slotId = Number(block.dataset.dropzoneSlotId);
    const slot = slots.find((s) => s.id === slotId);
    const files = event.dataTransfer && event.dataTransfer.files;
    const file = files && files[0];
    if (!slot || !file) return;
    await uploadImageLayer(slot, file);
  });
}

function exportFilename() {
  const base = String((product && product.nom) || "modele")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return (base || "modele") + "-forma3d.glb";
}

async function exportModel() {
  const btn = $("export-btn");
  if (!btn || !viewer || !product) return;
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Préparation de l'export…";
  try {
    if (modelTextTimer) {
      clearTimeout(modelTextTimer);
      modelTextTimer = null;
    }
    await applyModelSelectionsToViewer();
    const blob = await viewer.exportGLB();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = exportFilename();
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast("Modèle 3D exporté au format GLB", "success");
  } catch (err) {
    toast(err.message || "Échec de l'export 3D", "error");
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

function viewerErrorMessage(err) {
  const raw = String(err && err.message ? err.message : "");
  if (/webgl/i.test(raw)) {
    return "WebGL n'est pas pris en charge par votre navigateur.";
  }
  if (/404|not found|introuvable/i.test(raw)) {
    return "le fichier 3D du produit est introuvable (404).";
  }
  if (/fetch|network|failed to load|load failed|réseau/i.test(raw)) {
    return "le fichier 3D n'a pas pu être téléchargé (réseau ou URL inaccessible).";
  }
  if (/invalid|unexpected|parse|json|gltf|glb|corrupt|illisible/i.test(raw)) {
    return "le fichier 3D du produit est illisible ou corrompu.";
  }
  return raw ? "erreur 3D : " + raw : "erreur inconnue lors du chargement du modèle 3D.";
}

async function init() {
  bindControls();
  updateHistoryButtons();
  $("undo-btn").addEventListener("click", undoHistory);
  $("redo-btn").addEventListener("click", redoHistory);
  document.addEventListener("keydown", (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.repeat) return;
    const key = event.key.toLowerCase();
    if (key !== "z" && key !== "y") return;
    if ($("modal-root").children.length) return;
    const target = event.target;
    const tag = target && target.tagName ? target.tagName.toLowerCase() : "";
    if (
      target &&
      (target.isContentEditable ||
        tag === "textarea" ||
        tag === "select" ||
        (tag === "input" && target.type !== "range"))
    ) {
      return;
    }
    event.preventDefault();
    if (key === "y" || event.shiftKey) redoHistory();
    else undoHistory();
  });
  window.addEventListener("pagehide", flushDraft);
  window.addEventListener("beforeunload", flushDraft);

  $("share-btn").addEventListener("click", async () => {
    if (!product) return;
    const btn = $("share-btn");
    btn.disabled = true;
    try {
      const cfg = await saveConfiguration();
      const url = shareUrlFor(cfg.share_code);
      showShareBox(url);
      window.history.replaceState(
        null,
        "",
        "?id=" + product.id + "&share=" + encodeURIComponent(cfg.share_code)
      );
      toast("Lien de configuration prêt à être partagé", "success");
    } catch (err) {
      toast(err.message || "Impossible de partager la configuration", "error");
    } finally {
      btn.disabled = false;
    }
  });

  $("quote-btn").addEventListener("click", openQuoteModal);
  $("export-btn").addEventListener("click", exportModel);

  try {
    let sharedConfig = null;
    if (shareCode) {
      showStatus("Chargement de la configuration partagée…");
      sharedConfig = await window.API.api(
        "/configurations/" + encodeURIComponent(shareCode),
        { auth: false }
      );
      productId = sharedConfig.product_id;
    }
    if (!productId) {
      showStatus("Produit introuvable. Retournez au catalogue.", false);
      $("config-controls").innerHTML =
        '<div class="empty-state"><strong>Produit introuvable</strong>Choisissez un produit dans le catalogue.</div>';
      return;
    }

    product = await window.API.api("/products/" + productId);
    if (product.product_type === "simple") {
      window.location.replace("produit.html?id=" + encodeURIComponent(product.id));
      return;
    }
    slots = product.slots || [];
    modelSlots = product.model_slots || [];
    let viewerError = "";
    try {
      viewer = new ProductViewer($("viewer"));
    } catch (err) {
      viewer = null;
      viewerError = viewerErrorMessage(err);
    }

    if (sharedConfig) applyConfigSelections(sharedConfig.selections);
    else applyDraftSelections(readDraft(product.id));
    renderProductHeader();
    initDefaultSelections();
    history.undo.length = 0;
    history.redo.length = 0;
    history.lastKey = null;
    history.lastAt = 0;
    updateHistoryButtons();
    renderControls();
    updatePrice(false);

    $("share-btn").disabled = false;
    $("quote-btn").disabled = product.stock_quantity === 0;
    $("quote-btn").title = product.stock_quantity === 0 ? "Produit en rupture de stock" : "";

    if (!viewer) {
      showStatus(
        "Aperçu 3D indisponible : " + viewerError +
          " Vous pouvez tout de même configurer le produit et demander un devis.",
        false
      );
    } else if (product.model_url) {
      showStatus("Chargement du modèle 3D…");
      try {
        await viewer.loadModel(product.model_url);
      } catch (err) {
        showStatus(
          "Modèle 3D indisponible : " + viewerErrorMessage(err) +
            " Vous pouvez tout de même configurer le produit et demander un devis.",
          false
        );
        return;
      }
      await applyAllToViewer();
      refreshImageStageAspects();
      $("export-btn").disabled = false;
      hideStatus();
    } else {
      showStatus("Aucun modèle 3D n'a été importé pour ce produit.", false);
    }
  } catch (err) {
    showStatus(err.message || "Impossible de charger ce produit.", false);
    $("config-controls").innerHTML =
      '<div class="empty-state"><strong>Produit indisponible</strong>' +
      esc(err.message || "") + "</div>";
  }
}

init();
