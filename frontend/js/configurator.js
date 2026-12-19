import { ProductViewer } from "./viewer.js";

const SLOT_TYPE_LABELS = { color: "Couleur", finish: "Finition", image: "Image client" };
const MAX_IMAGE_SIZE = 5 * 1024 * 1024;

const params = new URLSearchParams(window.location.search);
let productId = Number(params.get("id")) || 0;
const shareCode = params.get("share") || "";

let product = null;
let slots = [];
let selections = new Map();
let viewer = null;
let currentTotal = 0;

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

function computeTotal() {
  let total = Number(product.base_price || 0);
  for (const slot of slots) {
    const selection = selections.get(slot.id);
    if (!selection) continue;
    if (slot.slot_type === "image") {
      if (selection.url) total += Number(slot.image_price_delta || 0);
      const option = slot.options.find((opt) => opt.id === selection.option_id);
      if (option) total += Number(option.price_delta || 0);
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

function applySlotToViewer(slot, selection) {
  if (!viewer || !selection) return;
  if (!viewer.hasMaterial(slot.material_name)) return;
  const option = slot.options.find((opt) => opt.id === selection.option_id);
  if (!option) return;
  if (slot.slot_type === "color") viewer.setColor(slot.material_name, option.value);
  if (slot.slot_type === "finish") viewer.setFinish(slot.material_name, option.value);
  if (slot.slot_type === "image" && !selection.url) {
    viewer.setColor(slot.material_name, option.value);
  }
}

async function applyAllToViewer() {
  if (!viewer) return;
  for (const slot of slots) {
    const selection = selections.get(slot.id);
    if (!selection) continue;
    if (slot.slot_type === "image") {
      if (selection.url) {
        try {
          await viewer.setImage(slot.material_name, selection.url);
        } catch (err) {
          toast("Impossible d'afficher une image de la configuration partagée", "error");
        }
      } else {
        applySlotToViewer(slot, selection);
      }
    } else {
      applySlotToViewer(slot, selection);
    }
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
    const hasImage = Boolean(selection.url);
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
    body =
      colorBlock +
      '<div class="image-control">' +
      (hasImage
        ? '<div class="image-preview"><img src="' + esc(selection.url) + '" alt="Image personnalisée importée"></div>'
        : "") +
      '<div class="image-actions">' +
      '<label class="btn btn-secondary btn-sm file-btn">' +
      (hasImage ? "Remplacer l'image" : "Importer une image") +
      '<input type="file" accept="image/png,image/jpeg,image/webp" data-action="image-file" data-slot-id="' +
      slot.id + '"></label>' +
      (hasImage
        ? '<button type="button" class="btn btn-ghost btn-sm" data-action="image-remove" data-slot-id="' +
          slot.id + '">Retirer</button>'
        : "") +
      "</div>" +
      '<p class="image-hint">PNG, JPEG ou WebP — 5 Mo max. L\'image s\'applique directement sur la surface « ' +
      esc(slot.label) + ' » du modèle.</p>' +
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
    if (
      slot.slot_type === "color" ||
      slot.slot_type === "finish" ||
      (slot.slot_type === "image" && slot.options.length)
    ) {
      const option = defaultOption(slot);
      if (option) selections.set(slot.id, { option_id: option.id });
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
    const current = selections.get(slot.id) || {};
    if (entry.slot_type === "color" || entry.slot_type === "finish") {
      const option =
        slot.options.find((opt) => opt.value === entry.value) ||
        slot.options.find((opt) => opt.id === entry.option_id) ||
        defaultOption(slot);
      if (option) selections.set(slot.id, { ...current, option_id: option.id });
    } else if (entry.slot_type === "image" && entry.url) {
      selections.set(slot.id, {
        ...current,
        texture_upload_id: entry.texture_upload_id,
        url: entry.url,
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
      const entry = {};
      if (selection.texture_upload_id) entry.texture_upload_id = selection.texture_upload_id;
      if (selection.option_id != null) entry.option_id = selection.option_id;
      if (Object.keys(entry).length) payload[String(slot.id)] = entry;
    } else if (selection.option_id != null) {
      payload[String(slot.id)] = { option_id: selection.option_id };
    }
  }
  return payload;
}

function saveConfiguration() {
  return window.API.api("/configurations", {
    method: "POST",
    body: { product_id: product.id, selections: buildSelectionsPayload() },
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
      if (selection.url) {
        chips.push(
          '<span class="sel-chip"><b>' + esc(slot.label) + "</b> image personnalisée</span>"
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
      const order = await window.API.api("/orders", {
        method: "POST",
        body: {
          share_code: cfg.share_code,
          customer_name: customerName,
          customer_email: customerEmail,
          quantity,
          message,
        },
      });
      const url = shareUrlFor(cfg.share_code);
      window.history.replaceState(null, "", "?id=" + product.id + "&share=" + encodeURIComponent(cfg.share_code));
      showShareBox(url);
      $("quote-body").innerHTML =
        '<div class="quote-success">' +
        '<div class="ok-ring" aria-hidden="true"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg></div>' +
        "<h3>Demande de devis envoyée</h3>" +
        "<p>Votre demande n°" + order.id + " a bien été transmise à " +
        esc(product.merchant_nom || "notre équipe") + ". Une réponse vous sera adressée à " +
        esc(customerEmail) + ".</p>" +
        '<div class="quote-summary">' +
        '<div class="row"><span>Quantité</span><b>× ' + quantity + "</b></div>" +
        '<div class="row"><span>Prix unitaire</span><b>' + price(order.unit_price) + "</b></div>" +
        '<div class="row total"><span>Total estimé</span><span>' + price(order.total_price) + "</span></div>" +
        "</div>" +
        selectionSummaryHtml() +
        '<div style="margin-top:16px"><button class="btn btn-primary btn-block" type="button" data-close-modal>Fermer</button></div>' +
        "</div>";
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
      selections.set(slot.id, { option_id: optionId });
      applySlotToViewer(slot, selections.get(slot.id));
      updateGroup(slot);
      updatePrice();
    } else if (action === "image-remove") {
      const selection = selections.get(slot.id);
      if (selection) {
        delete selection.texture_upload_id;
        delete selection.url;
        if (selection.option_id == null) selections.delete(slot.id);
      }
      if (viewer) {
        try {
          await viewer.setImage(slot.material_name, null);
        } catch (err) {
          /* ignore */
        }
      }
      applySlotToViewer(slot, selections.get(slot.id));
      updateGroup(slot);
      updatePrice();
      toast("Image retirée de la surface", "info");
    }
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
      const current = selections.get(slot.id) || {};
      selections.set(slot.id, {
        ...current,
        texture_upload_id: upload.id,
        url: upload.url,
      });
      if (viewer) await viewer.setImage(slot.material_name, upload.url);
      updateGroup(slot);
      updatePrice();
      toast("Image appliquée sur le modèle 3D", "success");
    } catch (err) {
      toast(err.message || "Échec de l'import de l'image", "error");
      input.value = "";
    }
  });
}

async function init() {
  bindControls();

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
