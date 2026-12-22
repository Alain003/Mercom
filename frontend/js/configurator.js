import { ProductViewer } from "./viewer.js";
import {
  DEFAULT_IMAGE_TRANSFORM,
  normalizeImageTransform,
} from "./image-transform.js";

const SLOT_TYPE_LABELS = { color: "Couleur", finish: "Finition", image: "Image client" };
const MAX_IMAGE_SIZE = 5 * 1024 * 1024;
const DRAFT_PREFIX = "forma3d_draft_v1:";
let draftTimer = null;

const params = new URLSearchParams(window.location.search);
let productId = Number(params.get("id")) || 0;
const shareCode = params.get("share") || "";

let product = null;
let slots = [];
let selections = new Map();
let viewer = null;
let currentTotal = 0;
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

function activeImageOf(selection) {
  if (!selection || selection.mode !== "image") return null;
  const image = selection.image;
  return image && image.url ? image : null;
}

function rememberedImageOf(selection) {
  const image = selection && selection.image;
  return image && image.url ? image : null;
}

function imageTransformOf(selection) {
  return normalizeImageTransform(selection && selection.image ? selection.image.transform : null);
}

function fallbackColorSelection(slot) {
  if (!slot.options.length) return null;
  const option = defaultOption(slot);
  return option ? { mode: "color", option_id: option.id, image: null } : null;
}

function fitImageTransform(
  slot,
  mode = "contain",
  rotation = DEFAULT_IMAGE_TRANSFORM.rotation
) {
  const fitted =
    viewer && viewer.getFitTransform
      ? viewer.getFitTransform(slot.material_name, mode, rotation)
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

function syncTransformControls(slot) {
  const root = document.querySelector('.image-transform[data-slot-id="' + slot.id + '"]');
  if (!root) return;
  const selection = selections.get(slot.id);
  if (!activeImageOf(selection)) return;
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
    const active = btn.dataset.axis === "x" ? t.flip_x : t.flip_y;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });
  const stage = root.parentElement.querySelector(".image-stage");
  if (!stage) return;
  const layer = stage.querySelector(".image-layer");
  if (layer) layer.style.transform = previewTransform(t);
  const badge = stage.querySelector(".image-stage-badge");
  if (badge) badge.textContent = values.zoom + " %";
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

function imageStageHtml(slot, image) {
  const t = normalizeImageTransform(image.transform);
  const aspect = viewer ? viewer.getSurfaceAspect(slot.material_name) : null;
  const stageStyle = aspect
    ? ' style="aspect-ratio:' + Number(aspect).toFixed(4) + '"'
    : "";
  return (
    '<div class="image-stage" data-action="image-stage" data-slot-id="' + slot.id + '"' +
    stageStyle + ' title="Glissez pour déplacer l\'image, molette pour zoomer">' +
    '<img class="image-layer" src="' + esc(image.url) +
    '" alt="Image personnalisée importée" draggable="false" style="transform:' +
    esc(previewTransform(t)) + '">' +
    '<span class="image-stage-badge">' + Math.round(t.zoom * 100) + " %</span>" +
    "</div>"
  );
}

function imageRecallHtml(slot, image) {
  const t = normalizeImageTransform(image.transform);
  const label = image.label
    ? esc(image.label)
    : image.source === "preset"
      ? "Image proposée"
      : "Votre image importée";
  return (
    '<div class="image-recall" data-slot-id="' + slot.id + '">' +
    '<img class="image-recall-thumb" src="' + esc(image.url) + '" alt="Image conservée">' +
    '<div class="image-recall-info">' +
    '<span class="image-recall-title">Image conservée</span>' +
    '<span class="image-recall-label">' + label + "</span>" +
    '<span class="image-recall-meta">' + Math.round(t.zoom * 100) + " % · " +
    Math.round(t.rotation) + "°</span></div>" +
    '<div class="image-recall-actions">' +
    '<button type="button" class="btn btn-secondary btn-sm" data-action="image-reuse" data-slot-id="' +
    slot.id + '">Réappliquer</button>' +
    '<button type="button" class="btn btn-ghost btn-sm" data-action="image-remove" data-slot-id="' +
    slot.id + '">Retirer</button>' +
    "</div></div>"
  );
}

function presetGalleryHtml(slot, selection) {
  const presets = slot.preset_images || [];
  if (!presets.length) return "";
  const active = activeImageOf(selection);
  const activePresetId =
    active && active.source === "preset" ? active.preset_image_id : null;
  const tiles = presets
    .map((preset) => {
      const label = preset.label || "Image proposée";
      return (
        '<button type="button" class="preset-tile' +
        (activePresetId === preset.id ? " selected" : "") +
        '" data-action="image-preset" data-slot-id="' + slot.id +
        '" data-preset-id="' + preset.id + '" title="' + esc(label) +
        '" aria-pressed="' + (activePresetId === preset.id ? "true" : "false") + '">' +
        '<img src="' + esc(preset.url) + '" alt="' + esc(label) + '" loading="lazy">' +
        '<span class="preset-tile-label">' + esc(label) + "</span></button>"
      );
    })
    .join("");
  return (
    '<div class="preset-picker">' +
    '<div class="preset-picker-title">Images proposées</div>' +
    '<div class="preset-grid">' + tiles + "</div></div>"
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
    '<p class="image-hint">À l\'import, l\'image est cadrée en « Remplir » avec une rotation de -90°. ' +
    "Glissez l'aperçu pour la déplacer, molette pour zoomer ; « Ajuster » montre toute l'image, « Remplir » couvre la surface.</p>" +
    "</div>"
  );
}

function computeTotal() {
  let total = Number(product.base_price || 0);
  for (const slot of slots) {
    const selection = selections.get(slot.id);
    if (!selection) continue;
    if (slot.slot_type === "image") {
      if (activeImageOf(selection)) {
        total += Number(slot.image_price_delta || 0);
      } else {
        const option = slot.options.find((opt) => opt.id === selection.option_id);
        if (option) total += Number(option.price_delta || 0);
      }
    } else {
      const option = slot.options.find((opt) => opt.id === selection.option_id);
      if (option) total += Number(option.price_delta || 0);
    }
  }
  return Math.round(total * 100) / 100;
}

function updatePrice(flash = true) {
  currentTotal = computeTotal();
  const el = $("total-price");
  if (!el) return;
  el.textContent = price(currentTotal);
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
  const image = activeImageOf(selection);
  if (image) {
    await viewer.setImage(
      slot.material_name,
      image.url,
      slot.image_projection || "auto",
      normalizeImageTransform(image.transform)
    );
    return;
  }
  await viewer.setImage(slot.material_name, null);
  const option = slot.options.find((opt) => opt.id === selection.option_id);
  if (option) viewer.setColor(slot.material_name, option.value);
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
}

function slotHtml(slot) {
  const selection = selections.get(slot.id) || {};
  let body = "";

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
    const activeImage = activeImageOf(selection);
    const rememberedImage = rememberedImageOf(selection);
    const hasImage = Boolean(activeImage);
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
      ? '<p class="image-hint">Choisir une couleur n\'efface pas votre image : elle est conservée et réapplicable en un clic. Appliquer une image remplace la couleur active.</p>'
      : "";
    const uploadButton =
      '<label class="btn btn-secondary btn-sm file-btn">' +
      (hasImage ? "Remplacer l'image" : "Importer une image") +
      '<input type="file" accept="image/png,image/jpeg,image/webp" data-action="image-file" data-slot-id="' +
      slot.id + '"></label>';
    const imageMain = hasImage
      ? imageStageHtml(slot, activeImage) +
        '<div class="image-actions">' +
        uploadButton +
        '<button type="button" class="btn btn-ghost btn-sm" data-action="image-remove" data-slot-id="' +
        slot.id + '">Retirer</button>' +
        "</div>" +
        imageTransformHtml(slot, selection)
      : (rememberedImage ? imageRecallHtml(slot, rememberedImage) : "") +
        '<div class="image-actions">' + uploadButton + "</div>";
    body =
      colorBlock +
      exclusiveHint +
      '<div class="image-control">' +
      imageMain +
      presetGalleryHtml(slot, selection) +
      '<p class="image-hint">PNG, JPEG ou WebP — 5 Mo max. L\'image s\'applique directement sur la surface « ' +
      esc(slot.label) +
      " » du modèle. Les zones transparentes d'un PNG/WebP prennent la couleur de base de la surface.</p>" +
      (Number(slot.image_price_delta) > 0
        ? '<p class="image-hint">Supplément image personnalisée : <b>' +
          deltaTxt(slot.image_price_delta) + "</b></p>"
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

function renderControls() {
  const brief =
    '<div class="product-brief">' +
    (product.description
      ? '<p class="prod-desc">' + esc(product.description) + "</p>"
      : "") +
    '<div class="prod-base"><span>Prix de base</span><strong>' +
    price(product.base_price) + "</strong></div></div>";

  const groups = slots.length
    ? slots.map(slotHtml).join("")
    : '<div class="control-group"><div class="info-box">Ce produit n\'a pas encore de surfaces personnalisables. Vous pouvez tout de même demander un devis.</div></div>';

  $("config-controls").innerHTML = brief + groups;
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

function initDefaultSelections() {
  for (const slot of slots) {
    if (selections.has(slot.id)) continue;
    if (slot.slot_type === "color" || slot.slot_type === "finish") {
      const option = defaultOption(slot);
      if (option) selections.set(slot.id, { option_id: option.id });
    } else if (slot.slot_type === "image" && slot.options.length) {
      const option = defaultOption(slot);
      if (option) {
        selections.set(slot.id, { mode: "color", option_id: option.id, image: null });
      }
    }
  }
}

function applyConfigSelections(entries) {
  if (!Array.isArray(entries)) return;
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
          selections.set(slot.id, { mode: "color", option_id: option.id, image: null });
        } else {
          selections.delete(slot.id);
        }
      } else if (option) {
        selections.set(slot.id, { option_id: option.id });
      } else {
        selections.delete(slot.id);
      }
    } else if (entry.slot_type === "image" && entry.url) {
      const isPreset = entry.preset_image_id != null;
      selections.set(slot.id, {
        mode: "image",
        option_id: null,
        image: {
          source: isPreset ? "preset" : "upload",
          ...(isPreset
            ? { preset_image_id: entry.preset_image_id }
            : { texture_upload_id: entry.texture_upload_id }),
          url: entry.url,
          label: entry.label || "",
          transform: normalizeImageTransform(entry.transform),
        },
      });
    }
  }
}

function buildSelectionsPayload() {
  const payload = {};
  for (const slot of slots) {
    const selection = selections.get(slot.id);
    if (!selection) continue;
    if (slot.slot_type === "image") {
      const image = activeImageOf(selection);
      if (image) {
        if (image.source === "preset" && image.preset_image_id != null) {
          payload[String(slot.id)] = {
            preset_image_id: image.preset_image_id,
            transform: normalizeImageTransform(image.transform),
          };
        } else if (image.texture_upload_id != null) {
          payload[String(slot.id)] = {
            texture_upload_id: image.texture_upload_id,
            transform: normalizeImageTransform(image.transform),
          };
        } else if (selection.option_id != null) {
          payload[String(slot.id)] = { option_id: selection.option_id };
        }
      } else if (selection.option_id != null) {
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
    const entry = {
      slot_id: slot.id,
      material_name: slot.material_name,
      mode: selection.mode === "image" ? "image" : "color",
    };
    if (selection.option_id != null) entry.option_id = selection.option_id;
    const image = rememberedImageOf(selection);
    if (image) {
      entry.image = {
        source: image.source === "preset" ? "preset" : "upload",
        url: image.url,
        label: image.label || "",
        transform: normalizeImageTransform(image.transform),
      };
      if (image.texture_upload_id != null) {
        entry.image.texture_upload_id = image.texture_upload_id;
      }
      if (image.preset_image_id != null) {
        entry.image.preset_image_id = image.preset_image_id;
      }
    }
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
    window.localStorage.setItem(
      draftStorageKey(product.id),
      JSON.stringify({ v: 1, product_id: product.id, saved_at: Date.now(), selections: entries })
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
    return Array.isArray(data.selections) ? data.selections : null;
  } catch (err) {
    return null;
  }
}

function imageFromDraft(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.url !== "string" || !raw.url) return null;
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
  };
}

function applyDraftSelections(entries) {
  if (!Array.isArray(entries)) return;
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    let slot = slots.find((s) => s.id === Number(entry.slot_id));
    if (!slot) slot = slots.find((s) => s.material_name === entry.material_name);
    if (!slot) continue;
    if (slot.slot_type === "image") {
      const image = imageFromDraft(entry.image);
      const option =
        entry.option_id != null
          ? slot.options.find((opt) => opt.id === Number(entry.option_id))
          : null;
      if (entry.mode === "image" && image) {
        selections.set(slot.id, {
          mode: "image",
          option_id: option ? option.id : null,
          image,
        });
      } else if (option) {
        selections.set(slot.id, { mode: "color", option_id: option.id, image });
      } else if (image) {
        selections.set(slot.id, { mode: "color", option_id: null, image });
      }
    } else if (slot.slot_type === "color" || slot.slot_type === "finish") {
      const option = slot.options.find((opt) => opt.id === Number(entry.option_id));
      if (option) selections.set(slot.id, { option_id: option.id });
    }
  }
}

function saveConfiguration() {
  const payload = buildSelectionsPayload();
  const key = JSON.stringify(payload);
  if (
    lastSavedConfig &&
    lastSavedConfig.productId === product.id &&
    lastSavedConfig.key === key
  ) {
    return Promise.resolve({ share_code: lastSavedConfig.shareCode });
  }
  return window.API.api("/configurations", {
    method: "POST",
    body: { product_id: product.id, selections: payload },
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
        const what =
          activeImage.source === "preset" && activeImage.label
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
  const user = window.API.getUser();
  const unit = currentTotal || computeTotal();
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
    '<div class="row"><span>Prix unitaire configuré</span><b>' + price(unit) + "</b></div>" +
    '<div class="row total"><span>Total estimé</span><span id="quote-total-echo">' + price(unit) + "</span></div>" +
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
    '<input class="input" id="quote-quantity" name="quantity" type="number" min="1" max="1000" step="1" value="1" required></div>' +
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
  quantityInput.addEventListener("input", () => {
    let qty = parseInt(quantityInput.value, 10);
    if (!Number.isFinite(qty) || qty < 1) qty = 1;
    if (qty > 1000) qty = 1000;
    totalEcho.textContent = price(unit * qty);
  });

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
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 1000) {
      return showQuoteError("Quantité invalide (1 à 1000).");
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
        '<div class="row"><span>Prix unitaire</span><b>' + price(order.unit_price) + "</b></div>" +
        '<div class="row total"><span>Total estimé</span><span>' + price(order.total_price) + "</span></div>" +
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

function bindControls() {
  const controls = $("config-controls");

  controls.addEventListener("click", async (event) => {
    const btn = event.target.closest("[data-action]");
    if (!btn) return;
    const action = btn.dataset.action;
    const slotId = Number(btn.dataset.slotId);
    const slot = slots.find((s) => s.id === slotId);
    if (!slot) return;

    if (action === "color" || action === "finish") {
      const optionId = Number(btn.dataset.optionId);
      let next;
      if (slot.slot_type === "image") {
        const prev = selections.get(slot.id) || {};
        const remembered = rememberedImageOf(prev);
        next = {
          mode: "color",
          option_id: optionId,
          image: remembered ? { ...remembered } : null,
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
      updateGroup(slot);
      updatePrice();
      saveDraftSoon();
    } else if (action === "image-preset") {
      const presetId = Number(btn.dataset.presetId);
      const preset = (slot.preset_images || []).find((p) => p.id === presetId);
      if (!preset) return;
      const prev = selections.get(slot.id) || null;
      const next = {
        mode: "image",
        option_id: prev && prev.option_id != null ? prev.option_id : null,
        image: {
          source: "preset",
          preset_image_id: preset.id,
          url: preset.url,
          label: preset.label || "",
          transform: normalizeImageTransform(DEFAULT_IMAGE_TRANSFORM),
        },
      };
      if (viewer && viewer.hasMaterial(slot.material_name)) {
        try {
          await viewer.setImage(
            slot.material_name,
            next.image.url,
            slot.image_projection || "auto",
            next.image.transform
          );
          next.image.transform = fitImageTransform(slot, "cover");
          viewer.setImageTransform(slot.material_name, next.image.transform);
        } catch (err) {
          toast("Impossible d'appliquer cette image prédéfinie", "error");
          return;
        }
      } else {
        next.image.transform = fitImageTransform(slot, "cover");
      }
      selections.set(slot.id, next);
      updateGroup(slot);
      updatePrice();
      saveDraftSoon();
      toast("Image prédéfinie appliquée", "success");
    } else if (action === "image-reuse") {
      const selection = selections.get(slot.id);
      const image = rememberedImageOf(selection);
      if (!selection || !image) return;
      const previousMode = selection.mode;
      selection.mode = "image";
      selection.image = { ...image, transform: normalizeImageTransform(image.transform) };
      try {
        await applySelectionToViewer(slot, selection);
      } catch (err) {
        selection.mode = previousMode;
        toast("Impossible d'appliquer l'image conservée", "error");
        return;
      }
      updateGroup(slot);
      updatePrice();
      saveDraftSoon();
      toast("Image réappliquée", "success");
    } else if (action === "image-remove") {
      const prev = selections.get(slot.id) || null;
      if (!activeImageOf(prev) && rememberedImageOf(prev)) {
        selections.set(slot.id, {
          mode: "color",
          option_id: prev.option_id != null ? prev.option_id : null,
          image: null,
        });
        updateGroup(slot);
        updatePrice();
        saveDraftSoon();
        toast("Image retirée de la surface", "info");
        return;
      }
      if (viewer) {
        try {
          await viewer.setImage(slot.material_name, null);
        } catch (err) {
          /* ignore */
        }
      }
      const option = slot.options.length ? defaultOption(slot) : null;
      if (option) selections.set(slot.id, { mode: "color", option_id: option.id, image: null });
      else selections.delete(slot.id);
      if (option && viewer && viewer.hasMaterial(slot.material_name)) {
        viewer.setColor(slot.material_name, option.value);
      }
      updateGroup(slot);
      updatePrice();
      saveDraftSoon();
      toast("Image retirée de la surface", "info");
    } else if (
      action === "image-rotate" ||
      action === "image-flip" ||
      action === "image-fit" ||
      action === "image-reset"
    ) {
      const selection = selections.get(slot.id);
      const image = activeImageOf(selection);
      if (!image) return;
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
        const fitted = fitImageTransform(slot, mode, t.rotation);
        t.zoom = fitted.zoom;
        t.offset_x = fitted.offset_x;
        t.offset_y = fitted.offset_y;
      } else {
        Object.assign(t, fitImageTransform(slot, "cover"));
      }
      image.transform = normalizeImageTransform(t);
      if (viewer) viewer.setImageTransform(slot.material_name, image.transform);
      syncTransformControls(slot);
      saveDraftSoon();
    }
  });

  controls.addEventListener("input", (event) => {
    const input = event.target.closest('input[data-action="image-transform"]');
    if (!input) return;
    const slotId = Number(input.dataset.slotId);
    const slot = slots.find((s) => s.id === slotId);
    const selection = selections.get(slotId);
    const image = activeImageOf(selection);
    if (!slot || !image) return;
    const t = imageTransformOf(selection);
    const value = Number(input.value);
    const field = input.dataset.field;
    if (field === "zoom") t.zoom = value / 100;
    else if (field === "offset_x") t.offset_x = value / 100;
    else if (field === "offset_y") t.offset_y = value / 100;
    else if (field === "rotation") t.rotation = value;
    image.transform = normalizeImageTransform(t);
    if (viewer) viewer.setImageTransform(slot.material_name, image.transform);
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
      const t = imageTransformOf(selection);
      t.zoom *= Math.exp(-event.deltaY * 0.0015);
      image.transform = normalizeImageTransform(t);
      if (viewer) viewer.setImageTransform(slot.material_name, image.transform);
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
      const next = imageTransformOf(current);
      next.offset_x =
        start.offsetX - (ev.clientX - start.x) / (stage.clientWidth || 1);
      next.offset_y =
        start.offsetY + (ev.clientY - start.y) / (stage.clientHeight || 1);
      currentImage.transform = normalizeImageTransform(next);
      if (viewer) viewer.setImageTransform(slot.material_name, currentImage.transform);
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
      saveDraftSoon();
    };

    stage.addEventListener("pointermove", move);
    stage.addEventListener("pointerup", end);
    stage.addEventListener("pointercancel", end);
  });

  controls.addEventListener("change", async (event) => {
    const input = event.target.closest('input[data-action="image-file"]');
    if (!input) return;
    const slotId = Number(input.dataset.slotId);
    const slot = slots.find((s) => s.id === slotId);
    const file = input.files && input.files[0];
    if (!slot || !file) return;
    if (file.size > MAX_IMAGE_SIZE) {
      toast("Image trop volumineuse (5 Mo maximum)", "error");
      input.value = "";
      return;
    }
    toast("Envoi de l'image…", "info");
    try {
      const formData = new FormData();
      formData.append("product_id", String(product.id));
      formData.append("slot_id", String(slot.id));
      formData.append("file", file);
      const upload = await window.API.api("/uploads/texture", {
        method: "POST",
        formData,
        auth: false,
      });
      const prev = selections.get(slot.id) || null;
      const next = {
        mode: "image",
        option_id: prev && prev.option_id != null ? prev.option_id : null,
        image: {
          source: "upload",
          texture_upload_id: upload.id,
          url: upload.url,
          label: file.name || "Image importée",
          transform: normalizeImageTransform(DEFAULT_IMAGE_TRANSFORM),
        },
      };
      if (viewer) {
        await viewer.setImage(
          slot.material_name,
          upload.url,
          slot.image_projection || "auto",
          next.image.transform
        );
        next.image.transform = fitImageTransform(slot, "cover");
        viewer.setImageTransform(slot.material_name, next.image.transform);
      } else {
        next.image.transform = fitImageTransform(slot, "cover");
      }
      selections.set(slot.id, next);
      updateGroup(slot);
      updatePrice();
      saveDraftSoon();
      toast("Image appliquée sur le modèle 3D", "success");
    } catch (err) {
      toast(err.message || "Échec de l'import de l'image", "error");
      input.value = "";
    }
  });
}

async function init() {
  bindControls();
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
    slots = product.slots || [];
    viewer = new ProductViewer($("viewer"));

    if (sharedConfig) applyConfigSelections(sharedConfig.selections);
    else applyDraftSelections(readDraft(product.id));
    renderProductHeader();
    initDefaultSelections();
    renderControls();
    updatePrice(false);

    $("share-btn").disabled = false;
    $("quote-btn").disabled = false;

    if (product.model_url) {
      showStatus("Chargement du modèle 3D…");
      await viewer.loadModel(product.model_url);
      await applyAllToViewer();
      refreshImageStageAspects();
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
