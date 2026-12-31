import {
  PALETTE_STORAGE_KEY,
  buildPalette,
  canPastePalette,
  duplicateOption,
  normalizeHexColor,
  parsePalette,
} from "./customization-palette.js";
import {
  buildUploadQueue,
  labelFromFilename,
  runUploadQueue,
  summarizeUploadResult,
} from "./upload-queue.js";

(function () {
  const user = Layout.requireAuth(["merchant"]);
  if (!user) return;

  const esc = Layout.escapeHtml;
  const price = Layout.formatPrice;
  const toast = (message, type) => window.Layout.toast(message, type);

  const FINISH_KEYS = ["mat", "satin", "brillant", "metallique", "brose"];
  const FINISH_LABELS = {
    mat: "Mat",
    satin: "Satin",
    brillant: "Brillant",
    metallique: "Métallique",
    brose: "Brossé",
  };
  const SLOT_TYPE_LABELS = {
    color: "Couleur",
    finish: "Finition",
    image: "Image client",
  };
  const MODEL_SLOT_TYPE_LABELS = { part: "Pièce 3D", text: "Texte 3D" };
  const MODEL_TRANSFORM_DEFAULT = {
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
  };
  const MODEL_TRANSFORM_LIMITS = {
    position: [-100, 100],
    rotation: [-360, 360],
    scale: [0.001, 100],
  };

  function readStoredPalette() {
    try {
      return parsePalette(window.localStorage.getItem(PALETTE_STORAGE_KEY) || "");
    } catch (err) {
      return null;
    }
  }

  function storePalette(palette) {
    state.palette = palette;
    try {
      if (palette) window.localStorage.setItem(PALETTE_STORAGE_KEY, JSON.stringify(palette));
      else window.localStorage.removeItem(PALETTE_STORAGE_KEY);
    } catch (err) {
      /* stockage local indisponible */
    }
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (err) {
      /* repli ci-dessous */
    }
    try {
      const helper = document.createElement("textarea");
      helper.value = text;
      helper.setAttribute("readonly", "");
      helper.style.position = "fixed";
      helper.style.opacity = "0";
      document.body.appendChild(helper);
      helper.select();
      const ok = document.execCommand("copy");
      helper.remove();
      return ok;
    } catch (err) {
      return false;
    }
  }
  const STATUS_LABELS = {
    pending: "En attente",
    accepted: "Acceptée",
    refused: "Refusée",
    completed: "Terminée",
  };
  const STATUS_BADGES = {
    pending: "badge-pending",
    accepted: "badge-accepted",
    refused: "badge-refused",
    completed: "badge-completed",
  };

  const productListEl = document.getElementById("product-list");
  const workspaceEl = document.getElementById("workspace");
  const ordersEl = document.getElementById("orders-list");
  const ordersSearchEl = document.getElementById("orders-search");
  const ordersStatusEl = document.getElementById("orders-status-filter");
  const ordersCountEl = document.getElementById("orders-count");
  const exportOrdersBtn = document.getElementById("export-orders-btn");
  const modalRoot = document.getElementById("modal-root");
  const productsViewEl = document.getElementById("products-view");
  const ordersViewEl = document.getElementById("orders-view");
  const tabProductsEl = document.getElementById("tab-products");
  const tabOrdersEl = document.getElementById("tab-orders");
  const ordersTabBadgeEl = document.getElementById("orders-tab-badge");
  const newProductBtn = document.getElementById("new-product-btn");

  const state = {
    products: [],
    selectedId: null,
    product: null,
    materials: [],
    nodes: [],
    presets: [],
    activeTab: "products",
    expandedOrderIds: new Set(),
    collapsedOrderIds: new Set(),
    expandedMaterials: new Set(),
    palette: readStoredPalette(),
  };
  let selectionController = null;

  function checkAuthError(err) {
    if (err && err.status === 401) {
      const next = encodeURIComponent(
        "dashboard.html" + window.location.search + window.location.hash
      );
      window.location.href = "login.html?next=" + next;
      return true;
    }
    return false;
  }

  function uploadFailureMessage(result) {
    if (!result.failed.length) return "";
    return result.failed
      .slice(0, 3)
      .map((item) => item.file.name + " : " + (item.error.message || "échec"))
      .join(" ; ");
  }

  async function uploadMediaFiles(fileList) {
    const product = state.product;
    if (!product) return;
    const media = Array.isArray(product.media) ? product.media : [];
    const queue = buildUploadQueue(fileList, {
      kind: "media",
      remaining: Math.max(0, 12 - media.length),
    });
    const statusEl = document.getElementById("media-upload-status");
    if (!queue.accepted.length) {
      toast(
        queue.rejected[0] ? queue.rejected[0].reason : "Choisissez une image ou une vidéo à ajouter",
        "error"
      );
      return;
    }
    const btn = document.getElementById("upload-media-btn");
    if (btn) btn.disabled = true;
    const result = await runUploadQueue(
      queue.accepted,
      (file) => {
        const formData = new FormData();
        formData.append("file", file);
        return API.api("/products/" + product.id + "/media", { method: "POST", formData });
      },
      {
        onProgress: ({ current, total, file }) => {
          if (statusEl) statusEl.textContent = "Import " + current + "/" + total + " : " + file.name;
        },
      }
    );
    if (result.aborted) {
      checkAuthError(result.failed[0] && result.failed[0].error);
      return;
    }
    if (result.succeeded.length) {
      await loadProducts(product.id);
      const ignored = queue.rejected.length
        ? " — " + queue.rejected.length + " fichier(s) ignoré(s) : " + queue.rejected[0].reason
        : "";
      const failed = result.failed.length
        ? " — " + result.failed.length + " échec(s) : " + uploadFailureMessage(result)
        : "";
      toast(summarizeUploadResult(result) + ignored + failed, result.failed.length ? "error" : "success");
      return;
    }
    if (btn) btn.disabled = false;
    if (statusEl) statusEl.textContent = "";
    toast(uploadFailureMessage(result), "error");
  }

  async function uploadPresetFiles(card, fileList) {
    if (!state.product || !card) return;
    const fileInput = card.querySelector(".preset-file");
    const labelInput = card.querySelector(".preset-label-input");
    const btn = card.querySelector(".preset-upload-btn");
    const files = Array.from(fileList || []);
    const single = files.length === 1;
    const explicitLabel = single && labelInput ? labelInput.value.trim() : "";
    const queue = buildUploadQueue(files, { kind: "preset" });
    if (!queue.accepted.length) {
      toast(
        queue.rejected[0] ? queue.rejected[0].reason : "Choisissez une image à proposer",
        "error"
      );
      return;
    }
    const previousLabel = btn ? btn.textContent : "";
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Ajout 1/" + queue.accepted.length;
    }
    const result = await runUploadQueue(
      queue.accepted,
      (file) => {
        const formData = new FormData();
        formData.append("material_name", card.dataset.material);
        formData.append(
          "label",
          single ? explicitLabel || labelFromFilename(file.name) : labelFromFilename(file.name)
        );
        formData.append("file", file);
        return API.api("/products/" + state.product.id + "/presets", {
          method: "POST",
          formData,
        });
      },
      {
        onProgress: ({ current, total }) => {
          if (btn) btn.textContent = "Ajout " + current + "/" + total;
        },
      }
    );
    if (result.aborted) {
      checkAuthError(result.failed[0] && result.failed[0].error);
      return;
    }
    result.succeeded.forEach((item) => state.presets.push(item.result));
    if (fileInput) fileInput.value = "";
    if (labelInput) {
      labelInput.value = "";
      labelInput.disabled = false;
      labelInput.placeholder = "Libellé (optionnel)";
    }
    if (btn) {
      btn.disabled = false;
      btn.textContent = previousLabel;
    }
    if (result.succeeded.length) refreshPresetGallery(card);
    const ignored = queue.rejected.length
      ? " — " + queue.rejected.length + " fichier(s) ignoré(s) : " + queue.rejected[0].reason
      : "";
    if (result.failed.length) {
      toast(
        summarizeUploadResult(result) +
          (result.succeeded.length ? ignored : "") +
          (result.succeeded.length ? " — " : " — ") +
          uploadFailureMessage(result),
        "error"
      );
    } else if (result.succeeded.length) {
      toast(summarizeUploadResult(result) + ignored, queue.rejected.length ? "error" : "success");
    }
  }

  /* ---------- Miniature 3D ---------- */

  let thumbnailModulePromise = null;

  function loadThumbnailModule() {
    if (!thumbnailModulePromise) thumbnailModulePromise = import("./thumbnail.js");
    return thumbnailModulePromise;
  }

  function dataUrlToBlob(dataUrl) {
    const match = /^data:([^;,]+)?(;base64)?,(.*)$/.exec(dataUrl || "");
    if (!match) throw new Error("Miniature 3D invalide");
    const mime = match[1] || "image/webp";
    let bytes;
    if (match[2]) {
      const binary = window.atob(match[3]);
      bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    } else {
      bytes = new TextEncoder().encode(decodeURIComponent(match[3]));
    }
    return new Blob([bytes], { type: mime });
  }

  async function generateAndUploadThumbnail(product) {
    const mod = await loadThumbnailModule();
    const dataUrl = await mod.renderTopThumbnail(
      product.model_url,
      Array.isArray(product.slots) ? product.slots : [],
      Array.isArray(product.model_slots) ? product.model_slots : []
    );
    const formData = new FormData();
    formData.append("file", dataUrlToBlob(dataUrl), "miniature.webp");
    const res = await API.api("/products/" + product.id + "/thumbnail", {
      method: "POST",
      formData,
    });
    return res && res.thumbnail_url ? res.thumbnail_url : null;
  }

  async function ensureProductThumbnail(product) {
    if (!product || product.product_type === "simple") return;
    if (!product.has_model || !product.model_url || product.thumbnail_url) return;
    try {
      await generateAndUploadThumbnail(product);
    } catch (err) {
      if (checkAuthError(err)) return;
      console.warn("Miniature 3D non générée pour le produit " + product.id, err);
    }
  }

  /* ---------- Product list ---------- */

  function renderProductList() {
    if (!state.products.length) {
      productListEl.innerHTML =
        '<div class="empty-state"><strong>Aucun produit</strong>Créez votre premier produit personnalisable.</div>';
      return;
    }
    productListEl.innerHTML = state.products
      .map((p) => {
        const slotCount = Number(p.slots_count || 0);
        const isSimple = p.product_type === "simple";
        const mediaCount = Number(p.media_count || 0);
        const meta = isSimple
          ? '<span class="dot ' + (p.has_media ? "ok" : "warn") + '"></span>' +
            "Produit simple" +
            "<span>·</span><span>" + mediaCount + " média" + (mediaCount > 1 ? "s" : "") + "</span>"
          : '<span class="dot ' + (p.has_model ? "ok" : "warn") + '"></span>' +
            (p.has_model ? "Modèle 3D" : "Sans modèle") +
            "<span>·</span><span>" + slotCount + " surface" + (slotCount > 1 ? "s" : "") + "</span>";
        return (
          '<button type="button" class="product-item' +
          (p.id === state.selectedId ? " selected" : "") +
          '" data-product-id="' + p.id + '">' +
          '<span class="product-item-name"><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' +
          esc(p.nom) + "</span>" +
          '<span class="badge ' + (p.is_published ? "badge-published" : "badge-draft") + '">' +
          (p.is_published ? "Publié" : "Brouillon") + "</span></span>" +
          '<span class="product-item-meta">' +
          meta +
          (p.stock_quantity === 0
            ? '<span class="badge badge-refused">Rupture</span>'
            : "") +
          (p.pending_orders && p.pending_orders > 0
            ? '<span class="badge badge-pending">' + p.pending_orders + " devis</span>"
            : "") +
          "</span></button>"
        );
      })
      .join("");
  }

  async function loadProducts(selectId) {
    const list = await API.api("/products/mine");
    state.products = Array.isArray(list) ? list : [];
    if (selectId) {
      state.selectedId = selectId;
    } else if (!state.selectedId || !state.products.some((p) => p.id === state.selectedId)) {
      state.selectedId = state.products.length ? state.products[0].id : null;
    }
    renderProductList();
    if (state.selectedId) {
      await selectProduct(state.selectedId);
    } else {
      renderEmptyWorkspace();
    }
  }

  function renderEmptyWorkspace() {
    workspaceEl.innerHTML =
      '<div class="panel"><div class="empty-state"><strong>Aucun produit sélectionné</strong>' +
      "Créez un produit avec le bouton « Nouveau produit » pour commencer.</div></div>";
  }

  async function selectProduct(id) {
    const previous = state.selectedId;
    state.selectedId = id;
    if (selectionController) selectionController.abort();
    const controller = new AbortController();
    selectionController = controller;
    const signal = controller.signal;
    let product;
    state.expandedMaterials = new Set();
    renderProductList();
    workspaceEl.innerHTML =
      '<div class="panel"><div class="page-loading"><div class="spinner"></div><span>Chargement du produit…</span></div></div>';
    try {
      product = await API.api("/products/" + id, { signal });
      if (state.selectedId !== id || signal.aborted) return;
      state.product = product;
      let materials = [];
      let nodes = [];
      let presets = [];
      if (product.has_model) {
        const [materialsRes, presetsRes] = await Promise.all([
          API.api("/products/" + id + "/materials", { signal }).catch((err) => {
            if (err && err.name === "AbortError") throw err;
            return null;
          }),
          API.api("/products/" + id + "/presets", { signal }).catch((err) => {
            if (err && err.name === "AbortError") throw err;
            return null;
          }),
        ]);
        if (state.selectedId !== id || signal.aborted) return;
        materials = materialsRes && Array.isArray(materialsRes.materials) ? materialsRes.materials : [];
        nodes = materialsRes && Array.isArray(materialsRes.nodes) ? materialsRes.nodes : [];
        if (materialsRes && Array.isArray(materialsRes.model_slots)) {
          product.model_slots = materialsRes.model_slots;
        }
        presets = Array.isArray(presetsRes) ? presetsRes : [];
      }
      if (state.selectedId !== id || signal.aborted) return;
      state.materials = materials;
      state.nodes = nodes;
      state.presets = presets;
      const initialSlot = (product.slots || [])[0];
      if (initialSlot) state.expandedMaterials.add(initialSlot.material_name);
      renderWorkspace();
    } catch (err) {
      if (err && err.name === "AbortError") return;
      if (checkAuthError(err)) return;
      if (state.selectedId !== id) return;
      state.selectedId = previous;
      renderProductList();
      workspaceEl.innerHTML =
        '<div class="panel"><div class="empty-state"><strong>Impossible de charger le produit</strong>' +
        esc(err.message) + "</div></div>";
    }
  }

  /* ---------- Workspace rendering ---------- */

  function infoPanelHtml() {
    const p = state.product;
    return (
      '<section class="panel">' +
      '<div class="panel-head"><h2 class="panel-title">Informations du produit</h2>' +
      '<div class="workspace-title">' +
      '<span class="badge">' + (p.product_type === "simple" ? "Produit simple" : "Produit 3D") + "</span>" +
      '<span class="badge ' + (p.is_published ? "badge-published" : "badge-draft") + '">' +
      (p.is_published ? "Publié" : "Brouillon") + "</span>" +
      '<button class="btn btn-secondary btn-sm" id="publish-btn" type="button">' +
      (p.is_published ? "Dépublier" : "Publier") + "</button></div></div>" +
      '<form id="product-info-form" class="form-grid" novalidate>' +
      '<div class="field"><label class="field-label" for="pf-nom">Nom du produit</label>' +
      '<input class="input" id="pf-nom" value="' + esc(p.nom) + '" maxlength="120" required></div>' +
      '<div class="field"><label class="field-label" for="pf-cat">Catégorie</label>' +
      '<input class="input" id="pf-cat" value="' + esc(p.categorie) + '" maxlength="60" placeholder="Ex : Éclairage, Mobilier…"></div>' +
      '<div class="field"><label class="field-label" for="pf-price">Prix de base HT (MGA)</label>' +
      '<input class="input" id="pf-price" type="number" min="0" step="0.01" value="' + Number(p.base_price).toFixed(2) + '"></div>' +
      '<div class="field"><label class="field-label" for="pf-tva">TVA (%)</label>' +
      '<input class="input" id="pf-tva" type="number" min="0" max="100" step="0.01" value="' +
      Number(p.tva_rate || 0) + '"></div>' +
      '<div class="field"><label class="field-label" for="pf-stock">Stock (optionnel)</label>' +
      '<input class="input" id="pf-stock" type="number" min="0" step="1" placeholder="Illimité" value="' +
      (p.stock_quantity == null ? "" : Number(p.stock_quantity)) + '">' +
      '<p class="field-hint">Laisser vide pour un stock illimité.</p></div>' +
      '<div class="field field-full"><label class="field-label" for="pf-desc">Description</label>' +
      '<textarea class="input" id="pf-desc" maxlength="2000">' + esc(p.description) + "</textarea></div>" +
      '<div class="form-actions" style="grid-column:1/-1">' +
      '<button class="btn btn-primary" type="submit" id="save-info-btn">Enregistrer</button>' +
      '<button class="btn btn-danger" type="button" id="delete-product-btn">Supprimer le produit</button>' +
      "</div></form></section>"
    );
  }

  function mediaPanelHtml() {
    const p = state.product;
    const media = Array.isArray(p.media) ? p.media : [];
    const maxMedia = 12;
    const items = media
      .map((m) => {
        const preview =
          m.kind === "video"
            ? '<video class="media-item-preview" src="' + esc(m.url) + '" controls muted playsinline preload="metadata"></video>'
            : '<img class="media-item-preview" src="' + esc(m.url) + '" alt="" loading="lazy">';
        return (
          '<div class="media-item' + (m.is_thumbnail ? " is-thumbnail" : "") + '">' +
          '<div class="media-item-art">' + preview +
          (m.is_thumbnail ? '<span class="badge badge-published media-thumb-badge">Vignette</span>' : "") +
          "</div>" +
          '<div class="media-item-meta"><span class="muted small media-item-name">' +
          esc(m.original_name || (m.kind === "video" ? "Vidéo" : "Image")) + "</span>" +
          '<span class="badge">' + (m.kind === "video" ? "Vidéo" : "Image") + "</span></div>" +
          '<div class="media-item-actions">' +
          (!m.is_thumbnail
            ? '<button class="btn btn-ghost btn-sm media-thumb-btn" type="button" data-media-id="' +
              m.id + '">Définir comme vignette</button>'
            : "") +
          '<button class="btn btn-danger btn-sm media-delete-btn" type="button" data-media-id="' +
          m.id + '">Supprimer</button>' +
          "</div></div>"
        );
      })
      .join("");

    return (
      '<section class="panel" id="media-panel">' +
      '<div class="panel-head"><h2 class="panel-title">Médias du produit</h2>' +
      '<span class="badge">' + media.length + " / " + maxMedia + "</span></div>" +
      '<div class="info-box" style="margin-bottom:14px">' +
      "Ajoutez les images (JPG, PNG, WebP — 5 Mo max) et éventuellement une vidéo (MP4 ou WebM — 30 Mo max) " +
      "qui présentent ce produit. La vignette choisie s'affiche dans le catalogue et sur la fiche produit." +
      "</div>" +
      (media.length
        ? '<div class="media-grid">' + items + "</div>"
        : '<div class="empty-state"><strong>Aucun média</strong>' +
          "Ajoutez au moins une image ou une vidéo avant de publier le produit.</div>") +
      '<div class="upload-row media-upload-row">' +
      '<input type="file" id="media-file" multiple accept="image/png,image/jpeg,image/webp,video/mp4,video/webm" aria-label="Fichiers médias à ajouter">' +
      '<button class="btn btn-secondary btn-sm" id="upload-media-btn" type="button"' +
      (media.length >= maxMedia ? " disabled" : "") +
      ">Ajouter des médias</button>" +
      '<span class="muted small" id="media-upload-status">Sélection multiple ou glisser-déposer (12 médias max).</span>' +
      "</div></section>"
    );
  }

  function modelPanelHtml() {
    const p = state.product;
    const materials = state.materials;
    const slots = p.slots || [];
    const rows = materials
      .map((m) => {
        const configured = slots.some((s) => s.material_name === m.name);
        const meshes = m.meshes && m.meshes.length ? " · maillages : " + esc(m.meshes.join(", ")) : "";
        return (
          '<div class="material-row">' +
          '<span><span class="mat-name">' + esc(m.name) + '</span> <span class="mat-mesh">' + meshes + "</span></span>" +
          (configured
            ? '<span class="badge badge-published">Surface configurée</span>'
            : '<span class="badge">Matériau détecté</span>') +
          "</div>"
        );
      })
      .join("");

    return (
      '<section class="panel" id="model-panel">' +
      '<div class="panel-head"><h2 class="panel-title">Modèle 3D (.glb)</h2>' +
      (p.has_model
        ? '<span class="badge badge-published">Modèle importé</span>'
        : '<span class="badge badge-draft">Aucun modèle</span>') +
      "</div>" +
      '<div class="info-box" style="margin-bottom:14px">' +
      "Créez votre modèle dans Blender et <b>nommez explicitement chaque matériau</b> " +
      "(ex. <code>Corps</code>, <code>Plaque</code>, <code>Bouton</code>) : ces noms servent d'identifiants pour les surfaces personnalisables. " +
      "Pour les surfaces devant recevoir une image client, dépliez leurs <b>UV</b>. " +
      "Exportez en <code>.glb</code> sans compression Draco (50 Mo max)." +
      "</div>" +
      '<div class="upload-row">' +
      '<input type="file" id="model-file" accept=".glb,model/gltf-binary">' +
      '<button class="btn btn-secondary btn-sm" id="upload-model-btn" type="button">Importer le modèle .glb</button>' +
      '<span class="muted small" id="upload-status"></span>' +
      "</div>" +
      (p.has_model
        ? '<div class="model-thumb-block">' +
          '<div class="model-thumb-preview">' +
          (p.thumbnail_url
            ? '<img id="model-thumb-img" src="' + esc(p.thumbnail_url) + '" alt="Miniature du catalogue">'
            : '<span class="muted small">Aucune miniature</span>') +
          "</div>" +
          '<div class="model-thumb-meta">' +
          "<strong>Miniature du catalogue</strong>" +
          '<p class="muted small">Image affichée dans le catalogue public, générée depuis le modèle 3D. Vous pouvez la recapturer à tout moment.</p>' +
          '<div class="upload-row">' +
          '<button class="btn btn-secondary btn-sm" id="regenerate-thumbnail-btn" type="button">Recapturer la miniature</button>' +
          '<span class="muted small" id="thumbnail-status" aria-live="polite"></span>' +
          "</div></div></div>" +
          '<div class="material-list">' +
          (materials.length
            ? rows
            : '<div class="muted small">Aucun matériau nommé détecté dans ce fichier.</div>') +
          "</div>"
        : "") +
      "</section>"
    );
  }

  function colorRowHtml(opt, uid, isDefault) {
    opt = opt || { label: "Nouvelle couleur", value: "#4f8cff", price_delta: 0 };
    const colorValue = normalizeHexColor(opt.value) || "#4f8cff";
    return (
      '<div class="option-row type-color">' +
      '<div class="option-main">' +
      '<input class="input opt-label" type="text" value="' + esc(opt.label || "") + '" placeholder="Nom de la couleur" maxlength="80">' +
      '<button type="button" class="icon-btn remove-option-btn" title="Supprimer cette option" aria-label="Supprimer cette option">×</button>' +
      "</div>" +
      '<div class="option-fields">' +
      '<input type="color" class="opt-value" value="' + colorValue + '" title="Couleur" aria-label="Couleur">' +
      '<input class="input opt-hex" type="text" value="' + colorValue + '" maxlength="7" spellcheck="false" autocomplete="off" placeholder="#RRGGBB" title="Référence couleur" aria-label="Référence couleur">' +
      '<button type="button" class="icon-btn mini-action copy-hex-btn" title="Copier la référence" aria-label="Copier la référence couleur">Copier</button>' +
      '<input class="input opt-delta" type="number" min="0" step="0.01" value="' + Number(opt.price_delta || 0).toFixed(2) + '" title="Supplément de prix (MGA)" aria-label="Supplément de prix">' +
      '<label class="option-default" title="Option par défaut"><input type="radio" name="default-' + uid + '" class="opt-default"' + (isDefault ? " checked" : "") + ">Défaut</label>" +
      '<button type="button" class="icon-btn mini-action duplicate-option-btn" title="Dupliquer cette option" aria-label="Dupliquer cette option">Dupliquer</button>' +
      "</div>" +
      "</div>"
    );
  }

  function finishRowHtml(opt, uid, isDefault) {
    opt = opt || { label: "Mat", value: "mat", price_delta: 0 };
    const currentValue = FINISH_LABELS[opt.value] ? opt.value : "mat";
    const options = FINISH_KEYS.map(
      (key) =>
        '<option value="' + key + '"' + (key === currentValue ? " selected" : "") + ">" + FINISH_LABELS[key] + "</option>"
    ).join("");
    return (
      '<div class="option-row type-finish">' +
      '<div class="option-main">' +
      '<input class="input opt-label" type="text" value="' + esc(opt.label || "") + '" placeholder="Nom de la finition" maxlength="80">' +
      '<button type="button" class="icon-btn remove-option-btn" title="Supprimer cette option" aria-label="Supprimer cette option">×</button>' +
      "</div>" +
      '<div class="option-fields">' +
      '<select class="input opt-value" title="Finition" aria-label="Finition">' + options + "</select>" +
      '<input class="input opt-delta" type="number" min="0" step="0.01" value="' + Number(opt.price_delta || 0).toFixed(2) + '" title="Supplément de prix (MGA)" aria-label="Supplément de prix">' +
      '<label class="option-default" title="Option par défaut"><input type="radio" name="default-' + uid + '" class="opt-default"' + (isDefault ? " checked" : "") + ">Défaut</label>" +
      '<button type="button" class="icon-btn mini-action duplicate-option-btn" title="Dupliquer cette option" aria-label="Dupliquer cette option">Dupliquer</button>' +
      "</div>" +
      "</div>"
    );
  }

  function paletteActionsHtml(kind) {
    const pasteEnabled = canPastePalette(state.palette, kind);
    return (
      '<div class="palette-actions">' +
      '<button type="button" class="btn btn-ghost btn-sm copy-palette-btn" data-palette-kind="' +
      kind +
      '">Copier la palette</button>' +
      '<button type="button" class="btn btn-ghost btn-sm paste-palette-btn" data-palette-kind="' +
      kind +
      '"' +
      (pasteEnabled ? "" : " disabled") +
      ' title="' +
      (pasteEnabled ? "Coller la palette copiée" : "Copiez d'abord une palette") +
      '">Coller la palette</button>' +
      "</div>"
    );
  }

  function surfaceNavHtml(materials, slots) {
    if (!materials.length) return "";
    return (
      '<div class="surface-nav" aria-label="Accès rapide aux surfaces">' +
      materials
        .map((m) => {
          const slot = slots.find((s) => s.material_name === m.name);
          const enabled = Boolean(slot);
          const label = slot ? slot.label : m.name;
          const typeLabel = slot ? SLOT_TYPE_LABELS[slot.slot_type] || slot.slot_type : "Non configurée";
          const count = slot && Array.isArray(slot.options) ? slot.options.length : 0;
          const title =
            label +
            " · " +
            typeLabel +
            (enabled ? " · " + count + " option" + (count > 1 ? "s" : "") : "");
          return (
            '<button type="button" class="surface-chip' +
            (enabled ? " is-enabled" : "") +
            '" data-surface-jump="' +
            esc(m.name) +
            '" title="' +
            esc(title) +
            '">' +
            '<span class="dot ' +
            (enabled ? "ok" : "warn") +
            '"></span>' +
            esc(label) +
            "</button>"
          );
        })
        .join("") +
      "</div>"
    );
  }

  function editorSummaryText(card) {
    const enabledInput = card.querySelector(".slot-enabled");
    if (enabledInput && !enabledInput.checked) return "Non proposée au client";
    const labelInput = card.querySelector(".slot-label");
    const typeSelect = card.querySelector(".slot-type");
    const label = labelInput && labelInput.value.trim() ? labelInput.value.trim() : "Surface";
    const type = typeSelect ? typeSelect.value : "color";
    const rows = card.querySelectorAll(".type-" + type + " .options-rows .option-row").length;
    return (
      label +
      " · " +
      (SLOT_TYPE_LABELS[type] || type) +
      (rows ? " · " + rows + " option" + (rows > 1 ? "s" : "") : "")
    );
  }

  function refreshEditorSummary(card) {
    const el = card && card.querySelector(".editor-summary-text");
    if (el) el.textContent = editorSummaryText(card);
  }

  function presetsForMaterial(materialName) {
    return state.presets.filter((p) => p.material_name === materialName);
  }

  function presetTilesHtml(materialName) {
    const presets = presetsForMaterial(materialName);
    if (!presets.length) {
      return '<div class="muted small preset-empty">Aucune image prédéfinie pour cette surface.</div>';
    }
    return presets
      .map((preset) => {
        const label = preset.label || "Image";
        return (
          '<div class="preset-editor-tile" data-preset-id="' + preset.id + '">' +
          '<a class="preset-editor-open" href="' + esc(preset.url) +
          '" target="_blank" rel="noopener" title="Ouvrir l\'image en grand">' +
          '<img src="' + esc(preset.url) + '" alt="' + esc(label) + '" loading="lazy"></a>' +
          '<span class="preset-editor-label" title="' + esc(label) + '">' + esc(label) + "</span>" +
          '<button type="button" class="icon-btn preset-delete-btn" data-preset-id="' + preset.id +
          '" title="Retirer cette image" aria-label="Retirer cette image">×</button>' +
          "</div>"
        );
      })
      .join("");
  }

  function refreshPresetGallery(card) {
    const grid = card && card.querySelector(".preset-editor-grid");
    if (!grid) return;
    grid.innerHTML = presetTilesHtml(card.dataset.material);
  }

  function presetEditorHtml(materialName) {
    return (
      '<div class="preset-editor">' +
      '<label class="field-label">Images prédéfinies proposées au client</label>' +
      '<p class="muted small" style="margin:6px 0 8px">Le client verra ces images en galerie sur cette surface et pourra aussi importer la sienne (PNG, JPEG ou WebP — 5 Mo max).</p>' +
      '<div class="preset-editor-grid">' + presetTilesHtml(materialName) + "</div>" +
      '<div class="preset-editor-upload">' +
      '<input type="file" class="preset-file" multiple accept="image/png,image/jpeg,image/webp" aria-label="Fichiers images prédéfinies">' +
      '<input class="input preset-label-input" type="text" maxlength="80" placeholder="Libellé (optionnel)" aria-label="Libellé de l\'image prédéfinie">' +
      '<button type="button" class="btn btn-secondary btn-sm preset-upload-btn">Ajouter les images</button>' +
      "</div>" +
      '<span class="muted small preset-upload-hint">Sélection multiple ou glisser-déposer : le libellé du champ ne s\'applique qu\'à un seul fichier, sinon le nom du fichier est utilisé.</span>' +
      "</div>"
    );
  }

  function customizationPanelHtml() {
    const p = state.product;
    const slots = p.slots || [];

    if (!p.has_model) {
      return (
        '<section class="panel" id="customization-panel"><div class="panel-head"><h2 class="panel-title">Surfaces personnalisables</h2></div>' +
        '<div class="empty-state"><strong>Importez d\'abord un modèle 3D</strong>' +
        "Les surfaces personnalisables sont définies à partir des matériaux détectés dans votre fichier .glb.</div></section>"
      );
    }
    if (!state.materials.length) {
      return (
        '<section class="panel" id="customization-panel"><div class="panel-head"><h2 class="panel-title">Surfaces personnalisables</h2></div>' +
        '<div class="empty-state"><strong>Aucun matériau nommé détecté</strong>' +
        "Nommez les matériaux de votre modèle dans Blender puis réimportez le fichier .glb.</div></section>"
      );
    }

    const materialNames = new Set(state.materials.map((m) => m.name));
    const orphans = slots.filter((s) => !materialNames.has(s.material_name));

    const cards = state.materials
      .map((m, index) => {
        const slot = slots.find((s) => s.material_name === m.name);
        const enabled = Boolean(slot);
        const expanded = enabled && state.expandedMaterials.has(m.name);
        const uid = "m" + index;
        const slotType = slot ? slot.slot_type : "color";
        const label = slot ? slot.label : m.name;
        const options = slot ? slot.options || [] : [];
        const hasDefault = options.some((o) => o.is_default);
        const defaultOption = options.find((o) => o.is_default) || options[0];
        const defaultColor =
          slot && slotType === "color" && defaultOption
            ? normalizeHexColor(defaultOption.value)
            : null;
        const swatch = defaultColor
          ? '<span class="swatch-dot" style="background:' + esc(defaultColor) + '"></span>'
          : "";
        const summary = enabled
          ? esc(label) +
            " · " +
            esc(SLOT_TYPE_LABELS[slotType] || slotType) +
            (options.length
              ? " · " + options.length + " option" + (options.length > 1 ? "s" : "")
              : "")
          : "Non proposée au client";

        let colorRows = "";
        let finishRows = "";
        if (slotType === "color") {
          const list = options.length
            ? options
            : [{ label: "Bleu", value: "#4f8cff", price_delta: 0, is_default: true }];
          colorRows = list
            .map((opt, i) => colorRowHtml(opt, uid, hasDefault ? opt.is_default : i === 0))
            .join("");
        }
        if (slotType === "finish") {
          const list = options.length
            ? options
            : [{ label: "Mat", value: "mat", price_delta: 0, is_default: true }];
          finishRows = list
            .map((opt, i) => finishRowHtml(opt, uid, hasDefault ? opt.is_default : i === 0))
            .join("");
        }
        const imageDelta =
          slot && slot.slot_type === "image" ? Number(slot.image_price_delta || 0) : 0;
        const imageProjection =
          slot && slot.slot_type === "image" ? slot.image_projection || "auto" : "auto";
        const imageOptions = slot && slot.slot_type === "image" ? options : [];
        const imageColorRows = imageOptions
          .map((opt, i) => colorRowHtml(opt, uid, hasDefault ? opt.is_default : i === 0))
          .join("");

        return (
          '<div class="editor-card' + (expanded ? " is-expanded" : " is-collapsed") +
          '" data-material="' + esc(m.name) + '" data-uid="' + uid + '">' +
          '<div class="editor-card-head">' +
          '<button type="button" class="editor-toggle" data-action="toggle-surface" aria-expanded="' +
          (expanded ? "true" : "false") +
          '" aria-label="' + (expanded ? "Replier" : "Déplier") + " la surface " + esc(m.name) + '"' +
          (enabled ? "" : " disabled") +
          '><span class="editor-toggle-icon">▸</span></button>' +
          '<div class="editor-mat"><span class="label-tag">Matériau</span><code>' + esc(m.name) + "</code>" +
          swatch +
          '<span class="editor-summary-text">' + summary + "</span>" +
          (m.meshes && m.meshes.length
            ? '<span class="muted small editor-mesh">' + esc(m.meshes.join(", ")) + "</span>"
            : "") +
          "</div>" +
          '<label class="switch"><input type="checkbox" class="slot-enabled"' + (enabled ? " checked" : "") + ">Rendre personnalisable</label>" +
          "</div>" +
          '<div class="editor-body' + (expanded ? "" : " hidden") + '">' +
          '<div class="editor-grid">' +
          '<div class="field" style="margin:0"><label class="field-label">Libellé affiché au client</label>' +
          '<input class="input slot-label" value="' + esc(label) + '" maxlength="80"></div>' +
          '<div class="field" style="margin:0"><label class="field-label">Type de personnalisation</label>' +
          '<select class="input slot-type">' +
          '<option value="color"' + (slotType === "color" ? " selected" : "") + ">Couleur</option>" +
          '<option value="finish"' + (slotType === "finish" ? " selected" : "") + ">Finition</option>" +
          '<option value="image"' + (slotType === "image" ? " selected" : "") + ">Image client</option>" +
          "</select></div></div>" +
          '<div class="type-section type-color' + (slotType === "color" ? "" : " hidden") + '">' +
          '<div class="options-rows">' + colorRows + "</div>" +
          '<div class="options-toolbar">' +
          '<button type="button" class="btn btn-ghost btn-sm add-option-btn">+ Ajouter une couleur</button>' +
          paletteActionsHtml("color") +
          "</div></div>" +
          '<div class="type-section type-finish' + (slotType === "finish" ? "" : " hidden") + '">' +
          '<div class="options-rows">' + finishRows + "</div>" +
          '<div class="options-toolbar">' +
          '<button type="button" class="btn btn-ghost btn-sm add-option-btn">+ Ajouter une finition</button>' +
          paletteActionsHtml("finish") +
          "</div></div>" +
          '<div class="type-section type-image' + (slotType === "image" ? "" : " hidden") + '">' +
          '<div class="info-box" style="margin-bottom:10px">Le client pourra importer sa propre image, appliquée en texture sur cette surface. ' +
          "En projection automatique, l'image est plaquée à plat selon l'orientation de la surface ; " +
          "pour un dessus bombé (souris, objet arrondi), choisissez « Dôme ». Choisissez « UV du modèle » " +
          "si le matériau possède des UV adaptées à une surface complexe. Les PNG/WebP transparents sont " +
          "acceptés : le fond reprend la couleur de base de la surface.</div>" +
          '<div class="field" style="margin:0;max-width:260px"><label class="field-label">Supplément image personnalisée (MGA)</label>' +
          '<input class="input image-delta" type="number" min="0" step="0.01" value="' + imageDelta.toFixed(2) + '"></div>' +
          '<div class="field" style="margin:14px 0 0;max-width:320px"><label class="field-label">Projection de l\'image</label>' +
          '<select class="input image-projection">' +
          '<option value="auto"' + (imageProjection === "auto" ? " selected" : "") + ">Automatique (selon la surface)</option>" +
          '<option value="uv"' + (imageProjection === "uv" ? " selected" : "") + ">UV du modèle</option>" +
          '<option value="top"' + (imageProjection === "top" ? " selected" : "") + ">Dessus (vue de haut)</option>" +
          '<option value="dome"' + (imageProjection === "dome" ? " selected" : "") + ">Dôme (dessus bombé)</option>" +
          '<option value="front"' + (imageProjection === "front" ? " selected" : "") + ">Face avant</option>" +
          '<option value="side"' + (imageProjection === "side" ? " selected" : "") + ">Côté</option>" +
          "</select>" +
          '<p class="muted small" style="margin:6px 0 0">Automatique projette l\'image à plat selon l\'orientation dominante de la surface. « Dôme » suit le dessus bombé et ses côtés ; « UV du modèle » reste recommandé pour les surfaces complexes ou les logos à positionner précisément.</p></div>' +
          presetEditorHtml(m.name) +
          '<label class="switch" style="margin-top:14px"><input type="checkbox" class="image-color-toggle"' +
          (imageOptions.length ? " checked" : "") + ">Proposer aussi des couleurs (le client choisira une couleur OU une image)</label>" +
          '<div class="image-color-body' + (imageOptions.length ? "" : " hidden") + '">' +
          '<div class="options-rows">' + imageColorRows + "</div>" +
          '<div class="options-toolbar">' +
          '<button type="button" class="btn btn-ghost btn-sm add-option-btn">+ Ajouter une couleur</button>' +
          paletteActionsHtml("color") +
          "</div></div>" +
          "</div>" +
          "</div></div>"
        );
      })
      .join("");

    return (
      '<section class="panel" id="customization-panel">' +
      '<div class="panel-head"><h2 class="panel-title">Surfaces personnalisables</h2>' +
      '<div class="surface-panel-tools">' +
      '<button type="button" class="btn btn-ghost btn-sm" data-action="expand-all">Tout déplier</button>' +
      '<button type="button" class="btn btn-ghost btn-sm" data-action="collapse-all">Tout replier</button>' +
      "</div></div>" +
      '<p class="muted small" style="margin-bottom:14px">Cochez les matériaux à rendre personnalisables, puis définissez les options proposées au client ' +
      "(couleurs, finitions ou image importée) et leurs suppléments de prix.</p>" +
      (orphans.length
        ? '<div class="notice">' + orphans.length +
          " surface(s) configurée(s) sur d'anciens matériaux seront supprimées à l'enregistrement : " +
          orphans.map((s) => "<code>" + esc(s.material_name) + "</code>").join(" ") + "</div>"
        : "") +
      surfaceNavHtml(state.materials, slots) +
      '<form id="customization-form">' + cards +
      '<div class="customization-save-bar">' +
      '<span class="muted small">Les modifications sont enregistrées pour toutes les surfaces de ce produit.</span>' +
      '<button class="btn btn-primary" type="submit" id="save-custom-btn">Enregistrer la personnalisation</button>' +
      "</div></form></section>"
    );
  }

  function renderCustomizationPanel() {
    const panel = document.getElementById("customization-panel");
    if (!panel) return;
    panel.outerHTML = customizationPanelHtml();
  }

  function modelTransformValue(transform, key, axis) {
    const values =
      transform && Array.isArray(transform[key]) ? transform[key] : MODEL_TRANSFORM_DEFAULT[key];
    const value = Number(values[axis]);
    return Number.isFinite(value) ? value : MODEL_TRANSFORM_DEFAULT[key][axis];
  }

  function modelTransformInputsHtml(prefix, transform) {
    const groups = [
      ["position", "Position", "unités du modèle"],
      ["rotation", "Rotation", "degrés"],
      ["scale", "Échelle", "facteur"],
    ];
    return (
      '<div class="model-transform-grid">' +
      groups
        .map(([key, label, hint]) => {
          const limits = MODEL_TRANSFORM_LIMITS[key];
          return (
            '<div class="model-transform-row">' +
            '<span class="model-transform-label">' + label + ' <small>(' + hint + ')</small></span>' +
            '<div class="model-transform-inputs">' +
            ["X", "Y", "Z"]
              .map((axisLabel, axis) => {
                const id = prefix + "-" + key + "-" + axis;
                return (
                  '<label class="model-axis-field" for="' + id + '"><span>' + axisLabel + "</span>" +
                  '<input class="input model-transform-input" id="' + id +
                  '" type="number" step="any" min="' + limits[0] + '" max="' + limits[1] +
                  '" data-transform="' + key + '" data-axis="' + axis + '" value="' +
                  modelTransformValue(transform, key, axis) + '"></label>'
                );
              })
              .join("") +
            "</div></div>"
          );
        })
        .join("") +
      "</div>"
    );
  }

  function selectedNodeNames() {
    const seen = new Set();
    const names = [];
    for (const node of state.nodes || []) {
      if (!node || typeof node.name !== "string" || !node.name || seen.has(node.name)) continue;
      seen.add(node.name);
      names.push(node.name);
    }
    return names;
  }

  function modelNodeOptionsHtml(selected, includeNone) {
    const names = selectedNodeNames();
    if (selected && !names.includes(selected)) names.push(selected);
    const none = includeNone
      ? '<option value=""' + (selected ? "" : " selected") + ">Aucun</option>"
      : "";
    return (
      none +
      names
        .map(
          (name) =>
            '<option value="' + esc(name) + '"' + (name === selected ? " selected" : "") +
            ">" + esc(name) + "</option>"
        )
        .join("")
    );
  }

  function modelNodeListHtml() {
    const names = selectedNodeNames();
    if (!names.length) {
      return '<p class="muted small">Aucun nœud nommé détecté : nommez les objets dans Blender puis réimportez le modèle.</p>';
    }
    const chips = (state.nodes || [])
      .filter((node) => node && node.name)
      .map((node) => {
        const details = [];
        if (node.is_root) details.push("racine");
        if (node.mesh_index != null) details.push("maillage");
        if (node.child_count) details.push(node.child_count + " enfant(s)");
        return (
          '<span class="model-node-chip" title="' + esc(details.join(" · ")) + '">' +
          esc(node.name) +
          (details.length ? '<small>' + esc(details.join(" · ")) + "</small>" : "") +
          "</span>"
        );
      })
      .join("");
    return '<div class="model-node-list">' + chips + "</div>";
  }

  function modelOptionRowHtml(slot, option) {
    const isText = slot.slot_type === "text";
    const color = normalizeHexColor(option.value) || "#ffffff";
    return (
      '<div class="model-option-row" data-model-option-id="' + option.id + '">' +
      (isText
        ? '<input type="color" class="model-opt-color" value="' + color +
          '" title="Couleur du texte" aria-label="Couleur du texte">'
        : "") +
      '<input class="input model-opt-label" type="text" maxlength="80" value="' +
      esc(option.label || "") + '" placeholder="Libellé" aria-label="Libellé de l\'option">' +
      '<input class="input model-opt-price" type="number" min="0" step="0.01" value="' +
      Number(option.price_delta || 0).toFixed(2) + '" aria-label="Supplément de prix">' +
      '<label class="option-default"><input type="checkbox" class="model-opt-default"' +
      (option.is_default ? " checked" : "") + ">Défaut</label>" +
      (!isText && option.url
        ? '<a class="model-option-link" href="' + esc(option.url) +
          '" target="_blank" rel="noopener">GLB</a>'
        : "") +
      '<button type="button" class="btn btn-secondary btn-sm model-opt-save-btn">Enregistrer</button>' +
      '<button type="button" class="btn btn-danger btn-sm model-opt-delete-btn">Supprimer</button>' +
      "</div>"
    );
  }

  function modelSlotOptionsHtml(slot) {
    const options = slot.options || [];
    const rows = options.length
      ? options.map((option) => modelOptionRowHtml(slot, option)).join("")
      : '<div class="muted small model-empty-options">Aucune option active pour cet élément.</div>';
    const add =
      slot.slot_type === "part"
        ? '<div class="model-option-add">' +
          '<input type="file" class="model-part-file" accept=".glb,model/gltf-binary" aria-label="Fichier GLB de la variante">' +
          '<input class="input model-part-label" type="text" maxlength="80" placeholder="Libellé de la variante" aria-label="Libellé de la variante">' +
          '<input class="input model-part-price" type="number" min="0" step="0.01" value="0.00" placeholder="Supplément" aria-label="Supplément de prix">' +
          '<label class="option-default"><input type="checkbox" class="model-opt-default">Défaut</label>' +
          '<button type="button" class="btn btn-secondary btn-sm model-part-upload-btn">Ajouter la variante GLB</button>' +
          "</div>"
        : '<div class="model-option-add">' +
          '<input type="color" class="model-text-color" value="#4f8cff" title="Couleur du texte" aria-label="Couleur du texte">' +
          '<input class="input model-text-label" type="text" maxlength="80" placeholder="Nom de la couleur" aria-label="Nom de la couleur">' +
          '<input class="input model-text-price" type="number" min="0" step="0.01" value="0.00" placeholder="Supplément" aria-label="Supplément de prix">' +
          '<label class="option-default"><input type="checkbox" class="model-opt-default">Défaut</label>' +
          '<button type="button" class="btn btn-secondary btn-sm model-text-add-btn">Ajouter la couleur</button>' +
          "</div>";
    return (
      '<div class="model-slot-options">' +
      '<div class="model-subtitle">Options proposées au client</div>' +
      '<div class="model-option-list">' + rows + "</div>" +
      add +
      "</div>"
    );
  }

  function modelSlotCardHtml(slot) {
    const isText = slot.slot_type === "text";
    const options = slot.options || [];
    return (
      '<details class="model-slot-card" data-model-slot-id="' + slot.id +
      '" data-model-slot-type="' + slot.slot_type + '">' +
      '<summary class="model-slot-summary">' +
      '<span><b>' + esc(slot.label) + "</b>" +
      '<span class="badge">' + (MODEL_SLOT_TYPE_LABELS[slot.slot_type] || slot.slot_type) + "</span>" +
      '<span class="muted small">Ancre : <code>' + esc(slot.anchor_name) + "</code>" +
      (slot.replace_node_name
        ? " · Remplace : <code>" + esc(slot.replace_node_name) + "</code>"
        : "") +
      " · " + options.length + " option" + (options.length > 1 ? "s" : "") +
      "</span></span>" +
      '<span class="muted small">Déplier</span>' +
      "</summary>" +
      '<div class="model-slot-body">' +
      '<div class="model-slot-settings">' +
      '<div class="editor-grid">' +
      '<div class="field" style="margin:0"><label class="field-label" for="msl-' + slot.id +
      '">Libellé affiché au client</label>' +
      '<input class="input model-slot-label" id="msl-' + slot.id + '" maxlength="80" value="' +
      esc(slot.label) + '"></div>' +
      '<div class="field" style="margin:0"><label class="field-label" for="msa-' + slot.id +
      '">Nœud d\'ancrage</label>' +
      '<select class="input model-slot-anchor" id="msa-' + slot.id + '">' +
      modelNodeOptionsHtml(slot.anchor_name, false) + "</select></div>" +
      '<div class="field" style="margin:0"><label class="field-label" for="msr-' + slot.id +
      '">Nœud à remplacer (optionnel)</label>' +
      '<select class="input model-slot-replace" id="msr-' + slot.id + '">' +
      modelNodeOptionsHtml(slot.replace_node_name || "", true) + "</select></div>" +
      (isText
        ? '<div class="field" style="margin:0"><label class="field-label" for="msml-' + slot.id +
          '">Longueur max. du texte</label>' +
          '<input class="input model-max-length" id="msml-' + slot.id +
          '" type="number" min="1" max="60" step="1" value="' +
          Number(slot.max_length || 12) + '"></div>' +
          '<div class="field" style="margin:0"><label class="field-label" for="mss-' + slot.id +
          '">Taille du texte</label>' +
          '<input class="input model-text-size" id="mss-' + slot.id +
          '" type="number" min="0.05" max="2" step="0.01" value="' +
          Number(slot.text_size || 0.25) + '"></div>' +
          '<div class="field" style="margin:0"><label class="field-label" for="msd-' + slot.id +
          '">Épaisseur du texte</label>' +
          '<input class="input model-text-depth" id="msd-' + slot.id +
          '" type="number" min="0.005" max="0.5" step="0.005" value="' +
          Number(slot.text_depth || 0.04) + '"></div>'
        : "") +
      "</div>" +
      '<div class="model-transform-title">Transformation relative à l\'ancre</div>' +
      modelTransformInputsHtml("ms-" + slot.id, slot.transform) +
      '<div class="model-slot-actions">' +
      '<button type="button" class="btn btn-primary btn-sm model-slot-save-btn" data-slot-id="' +
      slot.id + '">Enregistrer les réglages</button>' +
      '<button type="button" class="btn btn-danger btn-sm model-slot-delete-btn" data-slot-id="' +
      slot.id + '">Supprimer l\'élément</button>' +
      "</div>" +
      "</div>" +
      modelSlotOptionsHtml(slot) +
      "</div></details>"
    );
  }

  function modelCreateFormHtml() {
    return (
      '<details class="model-create">' +
      "<summary>Ajouter un élément 3D</summary>" +
      '<div class="model-create-body">' +
      '<div class="editor-grid">' +
      '<div class="field" style="margin:0"><label class="field-label" for="model-new-type">Type d\'élément</label>' +
      '<select class="input model-new-type" id="model-new-type">' +
      '<option value="part">Pièce 3D (variantes GLB)</option>' +
      '<option value="text">Texte 3D saisi par le client</option></select></div>' +
      '<div class="field" style="margin:0"><label class="field-label" for="model-new-label">Libellé affiché au client</label>' +
      '<input class="input model-new-label" id="model-new-label" maxlength="80" placeholder="Ex : Logo, Couvercle, Texte gravé"></div>' +
      '<div class="field" style="margin:0"><label class="field-label" for="model-new-anchor">Nœud d\'ancrage</label>' +
      '<select class="input model-new-anchor" id="model-new-anchor">' +
      modelNodeOptionsHtml("", false) + "</select></div>" +
      '<div class="field" style="margin:0"><label class="field-label" for="model-new-replace">Nœud à remplacer (optionnel)</label>' +
      '<select class="input model-new-replace" id="model-new-replace">' +
      modelNodeOptionsHtml("", true) + "</select></div>" +
      '<div class="field new-text-fields hidden" style="margin:0"><label class="field-label" for="model-new-max-length">Longueur max. du texte</label>' +
      '<input class="input model-new-max-length" id="model-new-max-length" type="number" min="1" max="60" step="1" value="12"></div>' +
      '<div class="field new-text-fields hidden" style="margin:0"><label class="field-label" for="model-new-text-size">Taille du texte</label>' +
      '<input class="input model-new-text-size" id="model-new-text-size" type="number" min="0.05" max="2" step="0.01" value="0.25"></div>' +
      '<div class="field new-text-fields hidden" style="margin:0"><label class="field-label" for="model-new-text-depth">Épaisseur du texte</label>' +
      '<input class="input model-new-text-depth" id="model-new-text-depth" type="number" min="0.005" max="0.5" step="0.005" value="0.04"></div>' +
      "</div>" +
      '<div class="model-transform-title">Transformation relative à l\'ancre</div>' +
      modelTransformInputsHtml("new-model", MODEL_TRANSFORM_DEFAULT) +
      '<div class="new-part-fields">' +
      '<div class="model-subtitle">Première variante GLB (optionnelle)</div>' +
      '<div class="model-option-add">' +
      '<input type="file" class="model-new-file" accept=".glb,model/gltf-binary" aria-label="Première variante GLB">' +
      '<input class="input model-new-option-label" type="text" maxlength="80" placeholder="Libellé de la première variante" aria-label="Libellé de la première variante">' +
      '<input class="input model-new-option-price" type="number" min="0" step="0.01" value="0.00" aria-label="Supplément de la première variante">' +
      "</div>" +
      "</div>" +
      '<div class="new-text-fields hidden">' +
      '<div class="model-subtitle">Première couleur de texte</div>' +
      '<div class="model-option-add">' +
      '<input type="color" class="model-new-text-color" value="#ffffff" title="Couleur" aria-label="Couleur">' +
      '<input class="input model-new-text-label" type="text" maxlength="80" value="Blanc" placeholder="Nom de la couleur" aria-label="Nom de la couleur">' +
      '<input class="input model-new-text-price" type="number" min="0" step="0.01" value="0.00" aria-label="Supplément de la couleur">' +
      '<label class="option-default"><input type="checkbox" class="model-new-text-default" checked>Défaut</label>' +
      "</div>" +
      "</div>" +
      '<div class="model-slot-actions">' +
      '<button type="button" class="btn btn-primary btn-sm" id="create-model-slot-btn">Créer l\'élément 3D</button>' +
      "</div>" +
      '<p class="muted small">L\'ancre et le nœud à remplacer doivent être nommés dans le modèle GLB. Les rotations sont exprimées en degrés et s\'appliquent dans l\'ordre X, Y, Z.</p>' +
      "</div></details>"
    );
  }

  function modelElementsPanelHtml() {
    const p = state.product;
    if (!p || !p.has_model) return "";
    const slots = Array.isArray(p.model_slots) ? p.model_slots : [];
    return (
      '<section class="panel" id="model-elements-panel">' +
      '<div class="panel-head"><h2 class="panel-title">Éléments 3D (pièces et texte)</h2>' +
      '<span class="badge">' + slots.length + " / 12</span></div>" +
      '<div class="info-box" style="margin-bottom:14px">' +
      "Ajoutez des pièces interchangeables ou des zones de texte 3D à partir des nœuds nommés du modèle. " +
      "Chaque élément est positionné par une ancre ; une pièce peut remplacer un nœud existant. " +
      "Le client choisit ensuite la variante ou saisit son texte dans le configurateur.</div>" +
      '<div class="model-node-block"><div class="model-subtitle">Nœuds nommés disponibles</div>' +
      modelNodeListHtml() + "</div>" +
      modelCreateFormHtml() +
      (slots.length
        ? '<div class="model-slot-list">' + slots.map(modelSlotCardHtml).join("") + "</div>"
        : '<div class="empty-state"><strong>Aucun élément 3D</strong>Ajoutez une pièce ou un texte 3D pour enrichir la personnalisation.</div>') +
      "</section>"
    );
  }

  async function refreshCurrentProductWorkspace() {
    if (!state.product) return;
    const id = state.product.id;
    const scrollY = window.scrollY;
    await loadProducts(id);
    window.scrollTo(0, scrollY);
  }

  function readModelTransform(scope) {
    const transform = {
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
    };
    scope.querySelectorAll(".model-transform-input").forEach((input) => {
      const key = input.dataset.transform;
      const axis = Number(input.dataset.axis);
      if (!Object.prototype.hasOwnProperty.call(transform, key) || !Number.isInteger(axis)) return;
      const value = Number(input.value);
      transform[key][axis] = Number.isFinite(value) ? value : NaN;
    });
    for (const key of Object.keys(transform)) {
      const limits = MODEL_TRANSFORM_LIMITS[key];
      for (const value of transform[key]) {
        if (!Number.isFinite(value) || value < limits[0] || value > limits[1]) {
          return { error: "Transformation 3D invalide (" + key + ")" };
        }
      }
    }
    return { value: transform };
  }

  function readModelPrice(input, label) {
    const value = parseFloat(input ? input.value : "0");
    if (!Number.isFinite(value) || value < 0) {
      return { error: "Supplément de prix invalide pour " + label };
    }
    return { value: Math.round(value * 100) / 100 };
  }

  function syncModelCreateFields(panel) {
    const typeSelect = panel && panel.querySelector(".model-new-type");
    if (!typeSelect) return;
    const isText = typeSelect.value === "text";
    panel.querySelectorAll(".new-text-fields").forEach((field) => {
      field.classList.toggle("hidden", !isText);
    });
    panel.querySelectorAll(".new-part-fields").forEach((field) => {
      field.classList.toggle("hidden", isText);
    });
  }

  async function handleModelClick(btn) {
    const product = state.product;
    if (!product) return;
    const card = btn.closest(".model-slot-card");
    const slotId = Number(btn.dataset.slotId || (card && card.dataset.modelSlotId));

    if (btn.classList.contains("model-slot-delete-btn")) {
      if (!slotId) return;
      if (!window.confirm("Supprimer cet élément 3D et ses options ?")) return;
      btn.disabled = true;
      try {
        await API.api("/products/" + product.id + "/model-slots/" + slotId, { method: "DELETE" });
        toast("Élément 3D supprimé", "success");
        await refreshCurrentProductWorkspace();
      } catch (err) {
        if (checkAuthError(err)) return;
        toast(err.message, "error");
        btn.disabled = false;
      }
      return;
    }

    if (btn.classList.contains("model-slot-save-btn")) {
      if (!card || !slotId) return;
      const label = card.querySelector(".model-slot-label").value.trim();
      const anchor = card.querySelector(".model-slot-anchor").value;
      const replace = card.querySelector(".model-slot-replace").value;
      if (!label) {
        toast("Le libellé est requis", "error");
        return;
      }
      if (!anchor) {
        toast("Choisissez une ancre", "error");
        return;
      }
      const transform = readModelTransform(card);
      if (transform.error) {
        toast(transform.error, "error");
        return;
      }
      const body = {
        label,
        anchor_name: anchor,
        replace_node_name: replace,
        transform: transform.value,
      };
      if (card.dataset.modelSlotType === "text") {
        const maxLength = parseInt(card.querySelector(".model-max-length").value, 10);
        const textSize = parseFloat(card.querySelector(".model-text-size").value);
        const textDepth = parseFloat(card.querySelector(".model-text-depth").value);
        if (!Number.isInteger(maxLength) || maxLength < 1 || maxLength > 60) {
          toast("Longueur maximale invalide (1 à 60)", "error");
          return;
        }
        if (!Number.isFinite(textSize) || textSize < 0.05 || textSize > 2) {
          toast("Taille de texte invalide (0.05 à 2)", "error");
          return;
        }
        if (!Number.isFinite(textDepth) || textDepth < 0.005 || textDepth > 0.5) {
          toast("Épaisseur de texte invalide (0.005 à 0.5)", "error");
          return;
        }
        body.max_length = maxLength;
        body.text_size = textSize;
        body.text_depth = textDepth;
      }
      btn.disabled = true;
      try {
        await API.api("/products/" + product.id + "/model-slots/" + slotId, {
          method: "PATCH",
          body,
        });
        toast("Réglages de l'élément 3D enregistrés", "success");
        await refreshCurrentProductWorkspace();
      } catch (err) {
        if (checkAuthError(err)) return;
        toast(err.message, "error");
        btn.disabled = false;
      }
      return;
    }

    if (btn.classList.contains("model-opt-save-btn")) {
      const row = btn.closest(".model-option-row");
      if (!card || !row) return;
      const optionId = Number(row.dataset.modelOptionId);
      const isText = card.dataset.modelSlotType === "text";
      const label = row.querySelector(".model-opt-label").value.trim();
      const price = readModelPrice(row.querySelector(".model-opt-price"), "cette option");
      if (!label) {
        toast("Le libellé de l'option est requis", "error");
        return;
      }
      if (price.error) {
        toast(price.error, "error");
        return;
      }
      const body = {
        label,
        price_delta: price.value,
        is_default: row.querySelector(".model-opt-default").checked,
      };
      if (isText) {
        const color = normalizeHexColor(row.querySelector(".model-opt-color").value);
        if (!color) {
          toast("Couleur invalide", "error");
          return;
        }
        body.value = color;
      }
      btn.disabled = true;
      try {
        await API.api(
          "/products/" + product.id + "/model-slots/" + slotId + "/options/" + optionId,
          { method: "PATCH", body }
        );
        toast("Option 3D mise à jour", "success");
        await refreshCurrentProductWorkspace();
      } catch (err) {
        if (checkAuthError(err)) return;
        toast(err.message, "error");
        btn.disabled = false;
      }
      return;
    }

    if (btn.classList.contains("model-opt-delete-btn")) {
      const row = btn.closest(".model-option-row");
      if (!card || !row) return;
      const optionId = Number(row.dataset.modelOptionId);
      if (!window.confirm("Retirer cette option 3D ?")) return;
      btn.disabled = true;
      try {
        await API.api(
          "/products/" + product.id + "/model-slots/" + slotId + "/options/" + optionId,
          { method: "DELETE" }
        );
        toast("Option 3D retirée", "success");
        await refreshCurrentProductWorkspace();
      } catch (err) {
        if (checkAuthError(err)) return;
        toast(err.message, "error");
        btn.disabled = false;
      }
      return;
    }

    if (btn.classList.contains("model-part-upload-btn")) {
      if (!card) return;
      const fileInput = card.querySelector(".model-part-file");
      const file = fileInput && fileInput.files && fileInput.files[0];
      if (!file) {
        toast("Choisissez un fichier .glb pour la variante", "error");
        return;
      }
      if (!file.name.toLowerCase().endsWith(".glb")) {
        toast("La variante doit être un fichier .glb", "error");
        return;
      }
      const price = readModelPrice(card.querySelector(".model-part-price"), "cette variante");
      if (price.error) {
        toast(price.error, "error");
        return;
      }
      const formData = new FormData();
      formData.append("label", card.querySelector(".model-part-label").value.trim());
      formData.append("price_delta", String(price.value));
      const defaultInput = card.querySelector(".model-part-upload-btn")
        .closest(".model-option-add")
        .querySelector(".option-default input");
      if (defaultInput && defaultInput.checked) formData.append("is_default", "true");
      formData.append("file", file);
      btn.disabled = true;
      try {
        await API.api("/products/" + product.id + "/model-slots/" + slotId + "/part-options", {
          method: "POST",
          formData,
        });
        toast("Variante GLB ajoutée", "success");
        await refreshCurrentProductWorkspace();
      } catch (err) {
        if (checkAuthError(err)) return;
        toast(err.message, "error");
        btn.disabled = false;
      }
      return;
    }

    if (btn.classList.contains("model-text-add-btn")) {
      if (!card) return;
      const add = btn.closest(".model-option-add");
      const color = normalizeHexColor(add.querySelector(".model-text-color").value);
      const label = add.querySelector(".model-text-label").value.trim();
      const price = readModelPrice(add.querySelector(".model-text-price"), "cette couleur");
      if (!color) {
        toast("Couleur invalide", "error");
        return;
      }
      if (!label) {
        toast("Le nom de la couleur est requis", "error");
        return;
      }
      if (price.error) {
        toast(price.error, "error");
        return;
      }
      btn.disabled = true;
      try {
        await API.api("/products/" + product.id + "/model-slots/" + slotId + "/text-options", {
          method: "POST",
          body: {
            label,
            value: color,
            price_delta: price.value,
            is_default: add.querySelector(".model-opt-default").checked,
          },
        });
        toast("Couleur de texte ajoutée", "success");
        await refreshCurrentProductWorkspace();
      } catch (err) {
        if (checkAuthError(err)) return;
        toast(err.message, "error");
        btn.disabled = false;
      }
      return;
    }

    if (btn.id === "create-model-slot-btn") {
      const panel = document.getElementById("model-elements-panel");
      const createForm = panel && panel.querySelector(".model-create");
      if (!panel || !createForm) return;
      const type = panel.querySelector(".model-new-type").value === "text" ? "text" : "part";
      const label = panel.querySelector(".model-new-label").value.trim();
      const anchor = panel.querySelector(".model-new-anchor").value;
      const replace = panel.querySelector(".model-new-replace").value;
      if (!label) {
        toast("Le libellé de l'élément 3D est requis", "error");
        return;
      }
      if (!anchor) {
        toast("Choisissez un nœud d'ancrage", "error");
        return;
      }
      const transform = readModelTransform(createForm);
      if (transform.error) {
        toast(transform.error, "error");
        return;
      }
      const body = {
        slot_type: type,
        label,
        anchor_name: anchor,
        replace_node_name: replace,
        transform: transform.value,
      };
      if (type === "text") {
        const maxLength = parseInt(panel.querySelector(".model-new-max-length").value, 10);
        const textSize = parseFloat(panel.querySelector(".model-new-text-size").value);
        const textDepth = parseFloat(panel.querySelector(".model-new-text-depth").value);
        if (!Number.isInteger(maxLength) || maxLength < 1 || maxLength > 60) {
          toast("Longueur maximale invalide (1 à 60)", "error");
          return;
        }
        if (!Number.isFinite(textSize) || textSize < 0.05 || textSize > 2) {
          toast("Taille de texte invalide (0.05 à 2)", "error");
          return;
        }
        if (!Number.isFinite(textDepth) || textDepth < 0.005 || textDepth > 0.5) {
          toast("Épaisseur de texte invalide (0.005 à 0.5)", "error");
          return;
        }
        body.max_length = maxLength;
        body.text_size = textSize;
        body.text_depth = textDepth;
      }
      const fileInput = panel.querySelector(".model-new-file");
      const file = fileInput && fileInput.files && fileInput.files[0];
      if (type === "part" && file && !file.name.toLowerCase().endsWith(".glb")) {
        toast("La variante doit être un fichier .glb", "error");
        return;
      }
      const price = readModelPrice(panel.querySelector(".model-new-option-price"), "la première variante");
      if (type === "part" && price.error) {
        toast(price.error, "error");
        return;
      }
      const textPrice = readModelPrice(panel.querySelector(".model-new-text-price"), "la première couleur");
      if (type === "text" && textPrice.error) {
        toast(textPrice.error, "error");
        return;
      }
      btn.disabled = true;
      let created = null;
      try {
        created = await API.api("/products/" + product.id + "/model-slots", {
          method: "POST",
          body,
        });
        if (type === "part" && file) {
          const formData = new FormData();
          formData.append(
            "label",
            panel.querySelector(".model-new-option-label").value.trim()
          );
          formData.append("price_delta", String(price.value));
          formData.append("file", file);
          await API.api(
            "/products/" + product.id + "/model-slots/" + created.id + "/part-options",
            { method: "POST", formData }
          );
        } else if (type === "text") {
          const color = normalizeHexColor(panel.querySelector(".model-new-text-color").value);
          const optionLabel = panel.querySelector(".model-new-text-label").value.trim();
          if (!color) throw new Error("Couleur de texte invalide");
          if (!optionLabel) throw new Error("Le nom de la première couleur est requis");
          await API.api(
            "/products/" + product.id + "/model-slots/" + created.id + "/text-options",
            {
              method: "POST",
              body: {
                label: optionLabel,
                value: color,
                price_delta: textPrice.value,
                is_default: panel.querySelector(".model-new-text-default").checked,
              },
            }
          );
        }
        toast(
          type === "part" && !file
            ? "Élément 3D créé — ajoutez maintenant une variante GLB"
            : "Élément 3D créé",
          "success"
        );
        await refreshCurrentProductWorkspace();
      } catch (err) {
        if (checkAuthError(err)) return;
        toast(
          created
            ? "Élément 3D créé, mais l'option initiale n'a pas pu être ajoutée : " + err.message
            : err.message,
          "error"
        );
        btn.disabled = false;
        if (created) await refreshCurrentProductWorkspace();
      }
    }
  }

  function renderWorkspace() {
    if (state.product && state.product.product_type === "simple") {
      workspaceEl.innerHTML = infoPanelHtml() + mediaPanelHtml();
      return;
    }
    workspaceEl.innerHTML =
      infoPanelHtml() + modelPanelHtml() + customizationPanelHtml() + modelElementsPanelHtml();
  }

  /* ---------- Workspace events ---------- */

  function syncProductInList(updated) {
    const index = state.products.findIndex((p) => p.id === updated.id);
    if (index < 0) return;
    const previous = state.products[index];
    const merged = Object.assign({}, previous, updated, {
      slots_count: Array.isArray(updated.slots) ? updated.slots.length : previous.slots_count,
      media_count: Array.isArray(updated.media) ? updated.media.length : previous.media_count,
      has_media: Array.isArray(updated.media) ? updated.media.length > 0 : previous.has_media,
      pending_orders: previous.pending_orders,
    });
    delete merged.slots;
    delete merged.media;
    state.products[index] = merged;
  }

  function setEditorExpanded(card, expanded) {
    const material = card.dataset.material;
    const body = card.querySelector(".editor-body");
    const toggle = card.querySelector(".editor-toggle");
    if (!body) return;
    body.classList.toggle("hidden", !expanded);
    card.classList.toggle("is-expanded", expanded);
    card.classList.toggle("is-collapsed", !expanded);
    if (expanded) state.expandedMaterials.add(material);
    else state.expandedMaterials.delete(material);
    if (toggle) {
      toggle.setAttribute("aria-expanded", String(expanded));
      toggle.setAttribute("aria-label", (expanded ? "Replier" : "Déplier") + " la surface " + material);
    }
  }

  function updatePasteButtonsState() {
    workspaceEl.querySelectorAll(".paste-palette-btn").forEach((btn) => {
      const enabled = canPastePalette(state.palette, btn.dataset.paletteKind);
      btn.disabled = !enabled;
      btn.title = enabled ? "Coller la palette copiée" : "Copiez d'abord une palette";
    });
  }

  function colorHexFromRow(row) {
    const hexInput = row.querySelector(".opt-hex");
    if (hexInput) return normalizeHexColor(hexInput.value);
    const colorInput = row.querySelector('input[type="color"].opt-value');
    return colorInput ? normalizeHexColor(colorInput.value) : null;
  }

  workspaceEl.addEventListener("click", async (event) => {
    const target = event.target;

    const modelButton = target.closest(
      ".model-slot-delete-btn, .model-slot-save-btn, .model-opt-save-btn, .model-opt-delete-btn, .model-part-upload-btn, .model-text-add-btn, #create-model-slot-btn"
    );
    if (modelButton) {
      if (modelButton.disabled) return;
      await handleModelClick(modelButton);
      return;
    }

    if (target.closest(".editor-toggle")) {
      const btn = target.closest(".editor-toggle");
      if (btn.disabled) return;
      const card = btn.closest(".editor-card");
      const body = card.querySelector(".editor-body");
      if (!body) return;
      setEditorExpanded(card, body.classList.contains("hidden"));
      return;
    }

    if (target.closest("[data-surface-jump]")) {
      const btn = target.closest("[data-surface-jump]");
      const material = btn.dataset.surfaceJump;
      const card = Array.from(workspaceEl.querySelectorAll(".editor-card")).find(
        (el) => el.dataset.material === material
      );
      if (!card) return;
      const enabled = Boolean(card.querySelector(".slot-enabled").checked);
      if (enabled) {
        setEditorExpanded(card, true);
        const toggle = card.querySelector(".editor-toggle");
        if (toggle) toggle.disabled = false;
      }
      card.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }

    if (target.closest('[data-action="expand-all"]')) {
      workspaceEl.querySelectorAll(".editor-card").forEach((card) => {
        if (card.querySelector(".slot-enabled").checked) setEditorExpanded(card, true);
      });
      return;
    }

    if (target.closest('[data-action="collapse-all"]')) {
      workspaceEl.querySelectorAll(".editor-card").forEach((card) => {
        setEditorExpanded(card, false);
      });
      return;
    }

    if (target.closest(".copy-hex-btn")) {
      const btn = target.closest(".copy-hex-btn");
      const row = btn.closest(".option-row");
      const hexInput = row.querySelector(".opt-hex");
      const value = colorHexFromRow(row);
      if (!value) {
        toast("Couleur invalide : format #RRGGBB attendu", "error");
        return;
      }
      if (hexInput) hexInput.value = value;
      const copied = await copyText(value);
      toast(copied ? "Couleur " + value + " copiée" : "Copie impossible", copied ? "success" : "error");
      return;
    }

    if (target.closest(".duplicate-option-btn")) {
      const btn = target.closest(".duplicate-option-btn");
      const row = btn.closest(".option-row");
      const rows = row.parentElement;
      const card = row.closest(".editor-card");
      const isFinish = row.classList.contains("type-finish");
      const labelInput = row.querySelector(".opt-label");
      const deltaInput = row.querySelector(".opt-delta");
      const option = {
        label: labelInput ? labelInput.value : "",
        price_delta: parseFloat(deltaInput ? deltaInput.value : "0"),
        value: isFinish
          ? row.querySelector("select.opt-value").value
          : colorHexFromRow(row),
      };
      const duplicated = duplicateOption(option, isFinish ? "finish" : "color");
      if (!duplicated) {
        toast("Option invalide : vérifiez son libellé et sa valeur", "error");
        return;
      }
      rows.insertAdjacentHTML(
        "beforeend",
        isFinish
          ? finishRowHtml(duplicated, card.dataset.uid, false)
          : colorRowHtml(duplicated, card.dataset.uid, false)
      );
      refreshEditorSummary(card);
      return;
    }

    if (target.closest(".copy-palette-btn")) {
      const btn = target.closest(".copy-palette-btn");
      const card = btn.closest(".editor-card");
      const section = btn.closest(".type-section");
      const kind = btn.dataset.paletteKind;
      const container = btn.closest(".image-color-body") || section;
      const rows = Array.from(container.querySelectorAll(".option-row"));
      const errors = [];
      const options = collectOptionRows(rows, "cette palette", errors);
      if (errors.length) {
        toast(errors[0], "error");
        return;
      }
      const palette = buildPalette(kind, options);
      if (!palette) {
        toast("Ajoutez au moins une option valide avant de copier la palette", "error");
        return;
      }
      storePalette(palette);
      updatePasteButtonsState();
      refreshEditorSummary(card);
      toast(
        "Palette copiée (" + palette.options.length + " option" + (palette.options.length > 1 ? "s" : "") + ")",
        "success"
      );
      return;
    }

    if (target.closest(".paste-palette-btn")) {
      const btn = target.closest(".paste-palette-btn");
      const kind = btn.dataset.paletteKind;
      const palette = state.palette;
      if (!canPastePalette(palette, kind)) {
        toast("Copiez d'abord une palette compatible (" + (SLOT_TYPE_LABELS[kind] || kind) + ")", "error");
        return;
      }
      const card = btn.closest(".editor-card");
      const section = btn.closest(".type-section");
      const container = btn.closest(".image-color-body") || section;
      const rowsEl = container.querySelector(".options-rows");
      if (!rowsEl) return;
      if (rowsEl.children.length && !window.confirm("Remplacer les options actuelles par la palette copiée ?")) {
        return;
      }
      const uid = card.dataset.uid;
      rowsEl.innerHTML = palette.options
        .map((opt) =>
          kind === "finish"
            ? finishRowHtml(opt, uid, Boolean(opt.is_default))
            : colorRowHtml(opt, uid, Boolean(opt.is_default))
        )
        .join("");
      if (section && section.classList.contains("type-image")) {
        const toggle = card.querySelector(".image-color-toggle");
        if (toggle) toggle.checked = true;
        const body = card.querySelector(".image-color-body");
        if (body) body.classList.remove("hidden");
      }
      refreshEditorSummary(card);
      toast("Palette collée", "success");
      return;
    }

    if (target.closest("#publish-btn")) {
      const btn = target.closest("#publish-btn");
      const p = state.product;
      if (!p) return;
      const publish = !p.is_published;
      btn.disabled = true;
      try {
        if (publish) await ensureProductThumbnail(p);
        const updated = await API.api("/products/" + p.id, {
          method: "PATCH",
          body: { is_published: publish },
        });
        if (state.product && state.product.id === p.id && updated) {
          state.product = updated;
          syncProductInList(updated);
          renderProductList();
          const infoPanel = workspaceEl.querySelector("section.panel");
          if (infoPanel) infoPanel.outerHTML = infoPanelHtml();
        }
        toast(publish ? "Produit publié dans le catalogue" : "Produit dépublié", "success");
      } catch (err) {
        if (checkAuthError(err)) return;
        toast(err.message, "error");
        btn.disabled = false;
      }
      return;
    }

    if (target.closest("#delete-product-btn")) {
      const p = state.product;
      if (!p) return;
      if (!window.confirm("Supprimer définitivement « " + p.nom + " » ? Les configurations et devis liés seront aussi supprimés.")) {
        return;
      }
      try {
        await API.api("/products/" + p.id, { method: "DELETE" });
        toast("Produit supprimé", "success");
        state.selectedId = null;
        await loadProducts();
        await loadOrders();
      } catch (err) {
        if (checkAuthError(err)) return;
        toast(err.message, "error");
      }
      return;
    }

    if (target.closest("#upload-model-btn")) {
      const input = document.getElementById("model-file");
      const file = input && input.files && input.files[0];
      if (!file) {
        toast("Choisissez un fichier .glb à importer", "error");
        return;
      }
      if (!file.name.toLowerCase().endsWith(".glb")) {
        toast("Le fichier doit avoir l'extension .glb", "error");
        return;
      }
      const btn = target.closest("#upload-model-btn");
      const statusEl = document.getElementById("upload-status");
      btn.disabled = true;
      if (statusEl) statusEl.textContent = "Import en cours…";
      const formData = new FormData();
      formData.append("file", file);
      try {
        const res = await API.api("/products/" + state.product.id + "/model", {
          method: "POST",
          formData,
        });
        let thumbOk = true;
        try {
          await generateAndUploadThumbnail({
            id: state.product.id,
            product_type: "customizable",
            has_model: true,
            model_url: res.model_url,
            slots: Array.isArray(state.product.slots) ? state.product.slots : [],
            model_slots: Array.isArray(state.product.model_slots) ? state.product.model_slots : [],
          });
        } catch (err) {
          if (checkAuthError(err)) return;
          thumbOk = false;
          console.warn("Miniature 3D non générée pour le produit " + state.product.id, err);
        }
        toast(
          "Modèle importé : " +
            (res.materials ? res.materials.length : 0) +
            " matériau(x) détecté(s)" +
            (thumbOk ? "" : " — miniature non générée"),
          thumbOk ? "success" : "error"
        );
        await loadProducts(state.product.id);
      } catch (err) {
        if (checkAuthError(err)) return;
        toast(err.message, "error");
        btn.disabled = false;
        if (statusEl) statusEl.textContent = "";
      }
      return;
    }

    if (target.closest("#regenerate-thumbnail-btn")) {
      const p = state.product;
      if (!p || p.product_type === "simple" || !p.has_model || !p.model_url) {
        toast("Importez d'abord un modèle 3D", "error");
        return;
      }
      const btn = target.closest("#regenerate-thumbnail-btn");
      const statusEl = document.getElementById("thumbnail-status");
      btn.disabled = true;
      btn.textContent = "Capture en cours…";
      if (statusEl) statusEl.textContent = "Génération de la miniature…";
      try {
        await generateAndUploadThumbnail(p);
        toast("Miniature du catalogue recapturée", "success");
        await loadProducts(p.id);
      } catch (err) {
        if (checkAuthError(err)) return;
        toast(err.message || "Impossible de recapturer la miniature", "error");
        btn.disabled = false;
        btn.textContent = "Recapturer la miniature";
        if (statusEl) statusEl.textContent = "";
      }
      return;
    }

    if (target.closest("#upload-media-btn")) {
      const input = document.getElementById("media-file");
      const files = input && input.files ? input.files : [];
      if (!files.length) {
        toast("Choisissez une ou plusieurs images ou vidéos à ajouter", "error");
        return;
      }
      await uploadMediaFiles(files);
      return;
    }

    if (target.closest(".media-thumb-btn")) {
      const btn = target.closest(".media-thumb-btn");
      const mediaId = Number(btn.dataset.mediaId);
      if (!mediaId) return;
      btn.disabled = true;
      try {
        await API.api("/products/" + state.product.id + "/media/" + mediaId + "/thumbnail", {
          method: "POST",
        });
        toast("Vignette mise à jour", "success");
        await loadProducts(state.product.id);
      } catch (err) {
        if (checkAuthError(err)) return;
        toast(err.message, "error");
        btn.disabled = false;
      }
      return;
    }

    if (target.closest(".media-delete-btn")) {
      const btn = target.closest(".media-delete-btn");
      const mediaId = Number(btn.dataset.mediaId);
      if (!mediaId) return;
      if (!window.confirm("Supprimer définitivement ce média ?")) return;
      btn.disabled = true;
      try {
        const res = await API.api("/products/" + state.product.id + "/media/" + mediaId, {
          method: "DELETE",
        });
        toast(
          res && res.unpublished
            ? "Média supprimé — le produit a été dépublié car il n'a plus de média"
            : "Média supprimé",
          "success"
        );
        await loadProducts(state.product.id);
      } catch (err) {
        if (checkAuthError(err)) return;
        toast(err.message, "error");
        btn.disabled = false;
      }
      return;
    }

    if (target.closest(".preset-upload-btn")) {
      const btn = target.closest(".preset-upload-btn");
      const card = btn.closest(".editor-card");
      const fileInput = card.querySelector(".preset-file");
      const files = fileInput && fileInput.files ? fileInput.files : [];
      if (!files.length) {
        toast("Choisissez une ou plusieurs images à proposer", "error");
        return;
      }
      await uploadPresetFiles(card, files);
      return;
    }

    if (target.closest(".preset-delete-btn")) {
      const btn = target.closest(".preset-delete-btn");
      const card = btn.closest(".editor-card");
      const presetId = Number(btn.dataset.presetId);
      if (!card || !presetId) return;
      if (!window.confirm("Retirer cette image prédéfinie de la surface ?")) return;
      btn.disabled = true;
      try {
        await API.api("/products/" + state.product.id + "/presets/" + presetId, {
          method: "DELETE",
        });
        state.presets = state.presets.filter((p) => p.id !== presetId);
        refreshPresetGallery(card);
        toast("Image prédéfinie retirée", "success");
      } catch (err) {
        if (checkAuthError(err)) return;
        toast(err.message, "error");
        btn.disabled = false;
      }
      return;
    }

    if (target.closest(".add-option-btn")) {
      const btn = target.closest(".add-option-btn");
      const card = btn.closest(".editor-card");
      const section = btn.closest(".type-section");
      const rows = section.querySelector(".options-rows");
      const uid = card.dataset.uid;
      const isColor =
        section.classList.contains("type-color") || section.classList.contains("type-image");
      rows.insertAdjacentHTML(
        "beforeend",
        isColor
          ? colorRowHtml({ label: "Nouvelle couleur", value: "#22c55e", price_delta: 0 }, uid, false)
          : finishRowHtml({ label: "Satin", value: "satin", price_delta: 0 }, uid, false)
      );
      refreshEditorSummary(card);
      return;
    }

    if (target.closest(".remove-option-btn")) {
      const row = target.closest(".option-row");
      const rows = row.parentElement;
      const card = row.closest(".editor-card");
      row.remove();
      if (!rows.querySelector(".opt-default:checked")) {
        const first = rows.querySelector(".opt-default");
        if (first) first.checked = true;
      }
      refreshEditorSummary(card);
    }
  });

  workspaceEl.addEventListener("change", (event) => {
    const target = event.target;

    if (target.matches(".model-new-type")) {
      syncModelCreateFields(document.getElementById("model-elements-panel"));
      return;
    }

    if (target.matches(".preset-file")) {
      const upload = target.closest(".preset-editor-upload");
      const labelInput = upload && upload.querySelector(".preset-label-input");
      const multiple = !!(target.files && target.files.length > 1);
      if (labelInput) {
        labelInput.disabled = multiple;
        labelInput.placeholder = multiple ? "Nom du fichier utilisé" : "Libellé (optionnel)";
        if (multiple) labelInput.value = "";
      }
      return;
    }

    if (target.matches(".slot-enabled")) {
      const card = target.closest(".editor-card");
      const toggle = card.querySelector(".editor-toggle");
      if (toggle) toggle.disabled = !target.checked;
      setEditorExpanded(card, target.checked);
      refreshEditorSummary(card);
      return;
    }

    if (target.matches(".image-color-toggle")) {
      const card = target.closest(".editor-card");
      const body = card.querySelector(".image-color-body");
      body.classList.toggle("hidden", !target.checked);
      const rows = body.querySelector(".options-rows");
      if (target.checked && rows && !rows.children.length) {
        rows.insertAdjacentHTML(
          "beforeend",
          colorRowHtml({ label: "Bleu", value: "#4f8cff", price_delta: 0 }, card.dataset.uid, true)
        );
      }
      refreshEditorSummary(card);
      return;
    }

    if (target.matches(".slot-type")) {
      const card = target.closest(".editor-card");
      const type = target.value;
      card.querySelectorAll(".type-section").forEach((section) => {
        section.classList.toggle("hidden", !section.classList.contains("type-" + type));
      });
      if (type === "color" || type === "finish") {
        const rows = card.querySelector(".type-" + type + " .options-rows");
        if (rows && !rows.children.length) {
          const uid = card.dataset.uid;
          rows.innerHTML =
            type === "color"
              ? colorRowHtml({ label: "Bleu", value: "#4f8cff", price_delta: 0 }, uid, true)
              : finishRowHtml({ label: "Mat", value: "mat", price_delta: 0 }, uid, true);
        }
      }
      refreshEditorSummary(card);
      return;
    }

    if (target.matches("select.opt-value")) {
      const row = target.closest(".option-row");
      const labelInput = row.querySelector(".opt-label");
      if (labelInput) {
        const current = labelInput.value.trim();
        if (!current || Object.values(FINISH_LABELS).includes(current)) {
          labelInput.value = FINISH_LABELS[target.value] || "";
        }
      }
      return;
    }

    if (target.matches(".opt-hex")) {
      const row = target.closest(".option-row");
      const normalized = normalizeHexColor(target.value);
      const colorInput = row.querySelector('input[type="color"].opt-value');
      if (!normalized) {
        target.classList.add("is-invalid");
        return;
      }
      target.classList.remove("is-invalid");
      target.value = normalized;
      if (colorInput) colorInput.value = normalized;
      return;
    }

    if (target.matches('input[type="color"].opt-value')) {
      const row = target.closest(".option-row");
      const hexInput = row.querySelector(".opt-hex");
      if (hexInput) {
        hexInput.value = target.value;
        hexInput.classList.remove("is-invalid");
      }
    }
  });

  function dropZoneFromEvent(event) {
    const target = event.target && event.target.closest ? event.target : null;
    if (!target) return null;
    const mediaZone = target.closest(".media-upload-row");
    if (mediaZone) return { zone: mediaZone, kind: "media" };
    const presetZone = target.closest(".preset-editor-upload");
    if (presetZone) return { zone: presetZone, kind: "preset" };
    return null;
  }

  document.addEventListener("dragover", (event) => {
    if (!event.dataTransfer || !Array.from(event.dataTransfer.types || []).includes("Files")) {
      return;
    }
    const found = dropZoneFromEvent(event);
    if (!found) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    found.zone.classList.add("drag-over");
  });

  document.addEventListener("dragleave", (event) => {
    const found = dropZoneFromEvent(event);
    if (!found) return;
    if (event.relatedTarget && found.zone.contains(event.relatedTarget)) return;
    found.zone.classList.remove("drag-over");
  });

  document.addEventListener("drop", async (event) => {
    const found = dropZoneFromEvent(event);
    if (!found) return;
    event.preventDefault();
    found.zone.classList.remove("drag-over");
    const files = event.dataTransfer ? Array.from(event.dataTransfer.files || []) : [];
    if (!files.length) return;
    if (found.kind === "media") {
      await uploadMediaFiles(files);
    } else {
      const card = found.zone.closest(".editor-card");
      await uploadPresetFiles(card, files);
    }
  });

  workspaceEl.addEventListener("input", (event) => {
    const target = event.target;

    if (target.matches(".opt-hex")) {
      const row = target.closest(".option-row");
      const colorInput = row.querySelector('input[type="color"].opt-value');
      const normalized = normalizeHexColor(target.value);
      if (normalized) {
        target.classList.remove("is-invalid");
        if (colorInput) colorInput.value = normalized;
      }
      return;
    }

    if (target.matches(".slot-label") || target.matches(".opt-label")) {
      const card = target.closest(".editor-card");
      refreshEditorSummary(card);
    }
  });

  function collectOptionRows(rows, label, errors) {
    const options = [];
    let defaultTaken = false;
    let anyDefaultChecked = rows.some((row) => row.querySelector(".opt-default").checked);
    rows.forEach((row, index) => {
      const optLabel = row.querySelector(".opt-label").value.trim();
      const delta = parseFloat(row.querySelector(".opt-delta").value);
      let isDefault = row.querySelector(".opt-default").checked;
      if (!anyDefaultChecked && index === 0) {
        isDefault = true;
        row.querySelector(".opt-default").checked = true;
        anyDefaultChecked = true;
      }
      if (isDefault && defaultTaken) isDefault = false;
      if (isDefault) defaultTaken = true;
      if (!optLabel) {
        errors.push("Nom d'option requis pour « " + label + " »");
        return;
      }
      const hexInput = row.querySelector(".opt-hex");
      let value;
      if (hexInput) {
        const normalized = normalizeHexColor(hexInput.value);
        if (!normalized) {
          hexInput.classList.add("is-invalid");
          errors.push(
            "Couleur invalide pour « " + optLabel + " » (format #RRGGBB attendu)"
          );
          return;
        }
        hexInput.classList.remove("is-invalid");
        hexInput.value = normalized;
        const colorInput = row.querySelector('input[type="color"].opt-value');
        if (colorInput) colorInput.value = normalized;
        value = normalized;
      } else {
        const valueInput = row.querySelector(".opt-value");
        value = valueInput ? valueInput.value : "";
        if (row.querySelector("select.opt-value") && !FINISH_KEYS.includes(value)) {
          errors.push("Finition invalide pour « " + optLabel + " »");
          return;
        }
      }
      options.push({
        label: optLabel,
        value,
        price_delta: Number.isFinite(delta) && delta > 0 ? delta : 0,
        is_default: isDefault,
      });
    });
    return options;
  }

  workspaceEl.addEventListener("submit", async (event) => {
    const form = event.target;

    if (form.id === "product-info-form") {
      event.preventDefault();
      const p = state.product;
      const nom = form.querySelector("#pf-nom").value.trim();
      const categorie = form.querySelector("#pf-cat").value.trim();
      const basePriceRaw = parseFloat(form.querySelector("#pf-price").value);
      const tvaRaw = parseFloat(form.querySelector("#pf-tva").value);
      const stockRaw = form.querySelector("#pf-stock").value.trim();
      const description = form.querySelector("#pf-desc").value.trim();
      if (!nom) {
        toast("Le nom du produit est requis", "error");
        return;
      }
      if (!Number.isFinite(tvaRaw) || tvaRaw < 0 || tvaRaw > 100) {
        toast("TVA invalide (0 à 100 %)", "error");
        return;
      }
      let stock_quantity = null;
      if (stockRaw !== "") {
        stock_quantity = Number(stockRaw);
        if (!Number.isInteger(stock_quantity) || stock_quantity < 0) {
          toast("Stock invalide (entier positif ou vide pour illimité)", "error");
          return;
        }
      }
      const base_price = Number.isFinite(basePriceRaw) && basePriceRaw >= 0 ? basePriceRaw : 0;
      const tva_rate = tvaRaw;
      const btn = form.querySelector("#save-info-btn");
      btn.disabled = true;
      btn.textContent = "Enregistrement…";
      try {
        const updated = await API.api("/products/" + p.id, {
          method: "PATCH",
          body: { nom, categorie, base_price, tva_rate, stock_quantity, description },
        });
        if (state.product && state.product.id === p.id && updated) {
          state.product = updated;
          syncProductInList(updated);
          renderProductList();
        }
        btn.disabled = false;
        btn.textContent = "Enregistrer";
        toast("Produit enregistré", "success");
      } catch (err) {
        if (checkAuthError(err)) return;
        toast(err.message, "error");
        btn.disabled = false;
        btn.textContent = "Enregistrer";
      }
      return;
    }

    if (form.id === "customization-form") {
      event.preventDefault();
      const p = state.product;
      const cards = Array.from(form.querySelectorAll(".editor-card"));
      const slotsPayload = [];
      const errors = [];

      for (const card of cards) {
        if (!card.querySelector(".slot-enabled").checked) continue;
        const materialName = card.dataset.material;
        const label = card.querySelector(".slot-label").value.trim();
        const slotType = card.querySelector(".slot-type").value;
        if (!label) {
          errors.push("Libellé requis pour le matériau « " + materialName + " »");
          continue;
        }
        if (slotType === "image") {
          const delta = parseFloat(card.querySelector(".image-delta").value);
          const colorToggle = card.querySelector(".image-color-toggle");
          let options = [];
          if (colorToggle && colorToggle.checked) {
            const colorRows = Array.from(card.querySelectorAll(".image-color-body .option-row"));
            options = collectOptionRows(colorRows, label, errors);
          }
          slotsPayload.push({
            material_name: materialName,
            label,
            slot_type: "image",
            allow_image: true,
            image_price_delta: Number.isFinite(delta) && delta > 0 ? delta : 0,
            image_projection: card.querySelector(".image-projection").value,
            options,
          });
          continue;
        }
        const rows = Array.from(card.querySelectorAll(".type-" + slotType + " .option-row"));
        if (!rows.length) {
          errors.push("Ajoutez au moins une option pour « " + label + " »");
          continue;
        }
        const options = collectOptionRows(rows, label, errors);
        slotsPayload.push({
          material_name: materialName,
          label,
          slot_type: slotType,
          allow_image: false,
          image_price_delta: 0,
          options,
        });
      }

      if (errors.length) {
        toast(errors[0], "error");
        return;
      }

      const btn = form.querySelector("#save-custom-btn");
      btn.disabled = true;
      btn.textContent = "Enregistrement…";
      try {
        const res = await API.api("/products/" + p.id + "/customization", {
          method: "PUT",
          body: { slots: slotsPayload },
        });
        if (state.product && state.product.id === p.id) {
          state.product.slots =
            res && Array.isArray(res.slots) ? res.slots : slotsPayload;
          state.expandedMaterials = new Set();
          cards.forEach((card) => {
            if (
              card.querySelector(".slot-enabled").checked &&
              card.classList.contains("is-expanded")
            ) {
              state.expandedMaterials.add(card.dataset.material);
            }
          });
          syncProductInList(state.product);
          renderProductList();
          const scrollY = window.scrollY;
          const rootStyle = document.documentElement.style;
          const previousAnchor = rootStyle.overflowAnchor;
          rootStyle.overflowAnchor = "none";
          const modelPanel = document.getElementById("model-panel");
          if (modelPanel) modelPanel.outerHTML = modelPanelHtml();
          renderCustomizationPanel();
          window.scrollTo({ top: scrollY, behavior: "instant" });
          rootStyle.overflowAnchor = previousAnchor;
        }
        toast("Personnalisation enregistrée", "success");
      } catch (err) {
        if (checkAuthError(err)) return;
        toast(err.message, "error");
        btn.disabled = false;
        btn.textContent = "Enregistrer la personnalisation";
      }
    }
  });

  /* ---------- Tabs ---------- */

  async function refreshOrdersBadge() {
    if (!ordersTabBadgeEl) return;
    try {
      const data = await API.api("/orders/pending-count");
      const pending = Number(data && data.pending) || 0;
      ordersTabBadgeEl.textContent = pending > 99 ? "99+" : String(pending);
      ordersTabBadgeEl.classList.toggle("hidden", pending === 0);
    } catch (err) {
      if (checkAuthError(err)) return;
      ordersTabBadgeEl.classList.add("hidden");
    }
  }

  function setActiveTab(tab, options) {
    const opts = options || {};
    const next = tab === "orders" ? "orders" : "products";
    state.activeTab = next;
    const isOrders = next === "orders";
    if (productsViewEl) productsViewEl.classList.toggle("hidden", isOrders);
    if (ordersViewEl) ordersViewEl.classList.toggle("hidden", !isOrders);
    if (tabProductsEl) {
      tabProductsEl.classList.toggle("active", !isOrders);
      tabProductsEl.setAttribute("aria-selected", String(!isOrders));
    }
    if (tabOrdersEl) {
      tabOrdersEl.classList.toggle("active", isOrders);
      tabOrdersEl.setAttribute("aria-selected", String(isOrders));
    }
    if (newProductBtn) newProductBtn.classList.toggle("hidden", isOrders);
    if (opts.scroll !== false) window.scrollTo({ top: 0, behavior: "auto" });
    if (isOrders && opts.load !== false) loadOrders();
  }

  /* ---------- Orders ---------- */

  function selectionChipsHtml(selections) {
    if (!Array.isArray(selections) || !selections.length) return "";
    const chips = selections
      .map((entry) => {
        if (entry.slot_kind === "model") {
          const delta = Number(entry.price_delta)
            ? ' <span class="delta">' + Layout.formatDelta(entry.price_delta) + "</span>"
            : "";
          if (entry.slot_type === "part") {
            return (
              '<span class="sel-chip sel-chip-model"><b>' + esc(entry.slot_label) +
              "</b> Pièce 3D · " + esc(entry.label || "variante") + delta + "</span>"
            );
          }
          return (
            '<span class="sel-chip sel-chip-model">' +
            '<span class="swatch-dot" style="background:' +
            esc(entry.color || entry.value || "#ffffff") + '"></span>' +
            "<b>" + esc(entry.slot_label) + "</b> Texte 3D « " +
            esc(entry.text || "") + " » — " + esc(entry.label || entry.color || "") +
            delta + "</span>"
          );
        }
        if (entry.slot_type === "image") {
          if (!entry.url) {
            return '<span class="sel-chip"><b>' + esc(entry.slot_label) + "</b> sans image</span>";
          }
          return (
            '<span class="sel-chip">' +
            '<a href="' + esc(entry.url) + '" target="_blank" rel="noopener" title="Ouvrir l\'image en grand">' +
            '<img class="sel-thumb" src="' + esc(entry.url) + '" alt="Image importée par le client"></a>' +
            "<b>" + esc(entry.slot_label) + "</b> " + esc(entry.label || "image") +
            (Number(entry.price_delta)
              ? ' <span class="delta">' + Layout.formatDelta(entry.price_delta) + "</span>"
              : "") +
            "</span>"
          );
        }
        const dot =
          entry.slot_type === "color"
            ? '<span class="swatch-dot" style="background:' + esc(entry.value) + '"></span>'
            : "";
        return (
          '<span class="sel-chip">' + dot + "<b>" + esc(entry.slot_label) + "</b> " +
          esc(entry.label) +
          (Number(entry.price_delta)
            ? ' <span class="delta">' + Layout.formatDelta(entry.price_delta) + "</span>"
            : "") +
          "</span>"
        );
      })
      .join("");
    return '<div class="sel-list">' + chips + "</div>";
  }

  function financialBreakdownHtml(o, compact) {
    const rows = [];
    rows.push(["Sous-total HT", price(o.subtotal != null ? o.subtotal : o.total_price)]);
    if (Number(o.discount_amount || 0) > 0) {
      const label =
        o.discount_type === "percent"
          ? "Remise (" + Layout.formatRate(o.discount_value) + " %)"
          : "Remise";
      rows.push([label, "− " + price(o.discount_amount)]);
    }
    rows.push(["TVA (" + Layout.formatRate(o.tva_rate) + " %)", price(o.tva_amount || 0)]);
    if (Number(o.deposit_amount || 0) > 0) {
      rows.push([
        "Acompte demandé (" + Layout.formatRate(o.deposit_percent) + " %)",
        price(o.deposit_amount),
      ]);
    }
    if (Number(o.amount_paid || 0) > 0) rows.push(["Montant payé", price(o.amount_paid)]);
    if (Number(o.amount_due || 0) > 0) rows.push(["Reste à payer", price(o.amount_due)]);
    const html =
      '<div class="order-breakdown' + (compact ? " compact" : "") + '">' +
      rows
        .map(
          (row) =>
            '<div class="order-breakdown-row"><span>' + esc(row[0]) + "</span><span>" +
            esc(row[1]) + "</span></div>"
        )
        .join("") +
      "</div>";
    let meta = "";
    if (o.payment_reference) {
      meta +=
        '<div class="payment-meta"><span>Référence : <b>' + esc(o.payment_reference) + "</b></span>" +
        (o.paid_at ? "<span>Payé le " + Layout.formatDate(o.paid_at) + "</span>" : "") +
        "</div>";
    }
    return html + meta;
  }

  function quoteEditorHtml(o) {
    if (!["pending", "accepted"].includes(o.status) || (o.payment_status || "unpaid") !== "unpaid") {
      return "";
    }
    const type = o.discount_type || "";
    const option = (value, label) =>
      '<option value="' + value + '"' + (value === type ? " selected" : "") + ">" + label + "</option>";
    return (
      '<div class="quote-editor">' +
      '<div class="quote-editor-title">Devis, remise et acompte</div>' +
      '<div class="quote-editor-grid">' +
      '<div class="field"><label class="field-label" for="order-discount-type-' + o.id +
      '">Remise</label><select class="input order-discount-type" id="order-discount-type-' + o.id + '">' +
      option("", "Aucune") + option("percent", "Pourcentage (%)") + option("amount", "Montant (MGA)") +
      "</select></div>" +
      '<div class="field"><label class="field-label" for="order-discount-value-' + o.id +
      '">Valeur de la remise</label><input class="input order-discount-value" id="order-discount-value-' +
      o.id + '" type="number" min="0" step="0.01" value="' +
      Number(o.discount_value || 0) + '"></div>' +
      '<div class="field"><label class="field-label" for="order-deposit-percent-' + o.id +
      '">Acompte (%)</label><input class="input order-deposit-percent" id="order-deposit-percent-' +
      o.id + '" type="number" min="0" max="100" step="0.01" value="' +
      Number(o.deposit_percent || 0) + '"></div>' +
      "</div>" +
      '<div class="order-action-row"><button class="btn btn-secondary btn-sm order-quote-btn" type="button" data-order-id="' +
      o.id + '">Mettre à jour le devis</button></div>' +
      '<p class="field-hint">La remise s\'applique au sous-total HT (plafonnée au sous-total). L\'acompte est calculé sur le total TTC.</p>' +
      "</div>"
    );
  }

  function hashOrderTargetId() {
    const hash = window.location.hash;
    return hash.startsWith("#order-") ? hash.slice("#order-".length) : "";
  }

  function isOrderOpen(o) {
    const id = String(o.id);
    if (state.expandedOrderIds.has(id)) return true;
    if (state.collapsedOrderIds.has(id)) return false;
    return o.status === "pending" || hashOrderTargetId() === id;
  }

  function setOrderOpen(card, toggle, id, open) {
    if (open) {
      state.collapsedOrderIds.delete(id);
      state.expandedOrderIds.add(id);
    } else {
      state.expandedOrderIds.delete(id);
      state.collapsedOrderIds.add(id);
    }
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
    card.classList.toggle("is-open", open);
    const details = card.querySelector(".order-details");
    if (details) details.hidden = !open;
  }

  let scrolledOrderHash = "";
  let openHashOnNextRender = false;

  function scrollToOrderHash(forceOpen = false) {
    const hash = window.location.hash;
    if (!hash.startsWith("#order-")) return;
    const target = document.getElementById(hash.slice(1));
    if (!target) return;
    const toggle = target.querySelector("[data-order-toggle]");
    if (forceOpen && toggle && toggle.getAttribute("aria-expanded") !== "true") {
      setOrderOpen(target, toggle, toggle.dataset.orderToggle, true);
    }
    if (forceOpen || scrolledOrderHash !== hash) {
      scrolledOrderHash = hash;
      setTimeout(() => target.scrollIntoView({ behavior: "smooth", block: "center" }), 50);
    }
  }

  function renderOrders(orders) {
    ordersCountEl.textContent = orders.length
      ? orders.length + " demande" + (orders.length > 1 ? "s" : "")
      : "Aucune demande";
    if (!orders.length) {
      ordersEl.innerHTML =
        '<div class="empty-state"><strong>Aucune demande de devis</strong>' +
        "Les demandes envoyées depuis le configurateur apparaîtront ici.</div>";
      return;
    }
    ordersEl.innerHTML = orders
      .map((o) => {
        const open = isOrderOpen(o);
        const statusOptions = Object.keys(STATUS_LABELS)
          .map(
            (st) =>
              '<option value="' + st + '"' + (st === o.status ? " selected" : "") + ">" +
              STATUS_LABELS[st] + "</option>"
          )
          .join("");
        const preview = o.preview_url
          ? '<a class="order-preview" href="' + esc(o.preview_url) +
            '" target="_blank" rel="noopener" title="Ouvrir l\'aperçu 3D">' +
            '<img src="' + esc(o.preview_url) +
            '" alt="Aperçu 3D de la configuration" loading="lazy"></a>'
          : "";
        const updated =
          o.updated_at && o.updated_at !== o.created_at
            ? " · Mis à jour " + Layout.formatDate(o.updated_at)
            : "";
        return (
          '<article class="order-card merchant-order-card' + (open ? " is-open" : "") +
          '" id="order-' + o.id + '" data-order-id="' + o.id + '">' +
          '<button class="order-summary" type="button" data-order-toggle="' + o.id +
          '" aria-expanded="' + (open ? "true" : "false") + '" aria-controls="order-details-' +
          o.id + '">' +
          '<span class="order-summary-main">' +
          '<span class="order-client">' + esc(o.customer_name) + " · " + esc(o.customer_email) + "</span>" +
          '<span class="order-sub">Demande n°' + o.id + " · " + Layout.formatDate(o.created_at) +
          updated + " · Produit : <b>" + esc(o.product_nom) + "</b></span></span>" +
          '<span class="order-badges">' +
          '<span class="badge ' + (STATUS_BADGES[o.status] || "") + '">' +
          (STATUS_LABELS[o.status] || o.status) + "</span>" +
          '<span class="badge ' + (Layout.PAYMENT_STATUS_BADGES[o.payment_status] || "") + '">' +
          esc(Layout.paymentStatusLabel(o.payment_status)) + "</span></span>" +
          '<span class="order-summary-total">' + price(o.total_price) + "<small>Total TTC</small></span>" +
          '<span class="order-chevron" aria-hidden="true">▾</span>' +
          "</button>" +
          '<div class="order-details" id="order-details-' + o.id + '"' + (open ? "" : " hidden") + ">" +
          '<div class="order-body"><div>' +
          preview +
          '<div class="product-meta"><span>Quantité : <b>' + o.quantity + "</b></span><span>·</span>" +
          "<span>Prix unitaire HT : <b>" + price(o.unit_price) + "</b></span></div>" +
          selectionChipsHtml(o.selections) +
          (o.message ? '<div class="order-message">' + esc(o.message) + "</div>" : "") +
          "</div>" +
          '<div class="order-side">' +
          '<div class="order-total">' + price(o.total_price) + "<small>Total TTC</small></div>" +
          financialBreakdownHtml(o, true) +
          '<a class="btn btn-ghost btn-sm" href="mailto:' + esc(o.customer_email) +
          '">Contacter le client</a>' +
          (o.product_type === "simple"
            ? '<a class="btn btn-ghost btn-sm" href="produit.html?id=' + o.product_id +
              '" target="_blank" rel="noopener">Voir le produit</a>'
            : '<a class="btn btn-ghost btn-sm" href="configurator.html?id=' + o.product_id +
              "&share=" + encodeURIComponent(o.share_code) + '" target="_blank" rel="noopener">Voir la configuration</a>') +
          "</div></div>" +
          '<div class="order-actions">' +
          quoteEditorHtml(o) +
          '<div class="field order-status-field"><label class="field-label" for="order-status-' + o.id +
          '">Statut de la demande</label><select class="input order-status-select" id="order-status-' +
          o.id + '" data-order-id="' + o.id + '">' + statusOptions + "</select></div>" +
          '<div class="field order-reply-field"><label class="field-label" for="order-reply-' + o.id +
          '">Réponse au client</label><textarea class="input order-reply-input" id="order-reply-' + o.id +
          '" maxlength="2000" rows="3" placeholder="Réponse visible par le client…">' +
          esc(o.merchant_reply || "") + "</textarea></div>" +
          '<div class="order-action-row">' +
          '<button class="btn btn-ghost btn-sm order-pdf-btn" type="button" data-order-id="' + o.id +
          '">Télécharger le PDF</button>' +
          '<button class="btn btn-primary btn-sm order-save-btn" type="button" data-order-id="' + o.id +
          '">Mettre à jour</button>' +
          "</div></div></div></article>"
        );
      })
      .join("");
    if (state.activeTab === "orders") {
      const forceOpen = openHashOnNextRender;
      openHashOnNextRender = false;
      scrollToOrderHash(forceOpen);
    }
  }

  function ordersQueryString() {
    const params = new URLSearchParams();
    const status = ordersStatusEl.value;
    const q = ordersSearchEl.value.trim();
    if (status) params.set("status", status);
    if (q) params.set("q", q);
    return params.toString() ? "?" + params.toString() : "";
  }

  async function loadOrders() {
    refreshOrdersBadge();
    ordersEl.innerHTML =
      '<div class="page-loading"><div class="spinner"></div><span>Chargement des demandes…</span></div>';
    ordersCountEl.textContent = "Chargement…";
    try {
      const orders = await API.api("/orders" + ordersQueryString());
      renderOrders(Array.isArray(orders) ? orders : []);
    } catch (err) {
      if (checkAuthError(err)) return;
      ordersCountEl.textContent = "";
      ordersEl.innerHTML =
        '<div class="empty-state"><strong>Impossible de charger les demandes</strong>' +
        esc(err.message) + "</div>";
    }
  }

  ordersEl.addEventListener("click", async (event) => {
    const toggle = event.target.closest("[data-order-toggle]");
    if (toggle) {
      const card = toggle.closest(".merchant-order-card");
      if (card) {
        const open = toggle.getAttribute("aria-expanded") !== "true";
        setOrderOpen(card, toggle, toggle.dataset.orderToggle, open);
      }
      return;
    }
    const pdfBtn = event.target.closest(".order-pdf-btn");
    if (pdfBtn) {
      pdfBtn.disabled = true;
      try {
        await API.download("/orders/" + pdfBtn.dataset.orderId + "/pdf", "devis.pdf");
      } catch (err) {
        if (checkAuthError(err)) return;
        toast(err.message, "error");
      } finally {
        pdfBtn.disabled = false;
      }
      return;
    }
    const quoteBtn = event.target.closest(".order-quote-btn");
    if (quoteBtn) {
      const card = quoteBtn.closest(".order-card");
      if (!card) return;
      const type = card.querySelector(".order-discount-type").value;
      const valueRaw = parseFloat(card.querySelector(".order-discount-value").value);
      const depositRaw = parseFloat(card.querySelector(".order-deposit-percent").value);
      const discountValue = type === "" ? 0 : valueRaw;
      if (type !== "" && (!Number.isFinite(discountValue) || discountValue < 0)) {
        toast("Valeur de remise invalide", "error");
        return;
      }
      if (type === "percent" && discountValue > 100) {
        toast("La remise en pourcentage ne peut pas dépasser 100 %", "error");
        return;
      }
      if (!Number.isFinite(depositRaw) || depositRaw < 0 || depositRaw > 100) {
        toast("Acompte invalide (0 à 100 %)", "error");
        return;
      }
      quoteBtn.disabled = true;
      quoteBtn.textContent = "Mise à jour…";
      try {
        await API.api("/orders/" + quoteBtn.dataset.orderId + "/quote", {
          method: "PATCH",
          body: {
            discount_type: type,
            discount_value: discountValue,
            deposit_percent: depositRaw,
          },
        });
        const orderId = String(quoteBtn.dataset.orderId);
        state.collapsedOrderIds.delete(orderId);
        state.expandedOrderIds.add(orderId);
        toast("Devis mis à jour", "success");
        await loadOrders();
      } catch (err) {
        if (checkAuthError(err)) return;
        toast(err.message, "error");
        quoteBtn.disabled = false;
        quoteBtn.textContent = "Mettre à jour le devis";
      }
      return;
    }
    const saveBtn = event.target.closest(".order-save-btn");
    if (!saveBtn) return;
    const card = saveBtn.closest(".order-card");
    if (!card) return;
    const select = card.querySelector(".order-status-select");
    const reply = card.querySelector(".order-reply-input");
    saveBtn.disabled = true;
    saveBtn.textContent = "Enregistrement…";
    try {
      const updated = await API.api("/orders/" + saveBtn.dataset.orderId + "/status", {
        method: "PATCH",
        body: {
          status: select.value,
          merchant_reply: reply.value.trim(),
        },
      });
      const orderId = String(saveBtn.dataset.orderId);
      state.collapsedOrderIds.delete(orderId);
      state.expandedOrderIds.add(orderId);
      toast("Demande mise à jour : " + STATUS_LABELS[updated.status], "success");
      await loadOrders();
      try {
        const list = await API.api("/products/mine");
        state.products = Array.isArray(list) ? list : [];
        renderProductList();
      } catch (err) {
        /* silencieux */
      }
    } catch (err) {
      if (checkAuthError(err)) return;
      toast(err.message, "error");
      saveBtn.disabled = false;
      saveBtn.textContent = "Mettre à jour";
    }
  });

  let ordersSearchTimer = null;
  ordersSearchEl.addEventListener("input", () => {
    clearTimeout(ordersSearchTimer);
    ordersSearchTimer = setTimeout(loadOrders, 280);
  });
  ordersStatusEl.addEventListener("change", loadOrders);

  exportOrdersBtn.addEventListener("click", async () => {
    const previous = exportOrdersBtn.textContent;
    exportOrdersBtn.disabled = true;
    exportOrdersBtn.textContent = "Export…";
    try {
      await API.download(
        "/orders/export.csv" + ordersQueryString(),
        "demandes-devis.csv"
      );
    } catch (err) {
      if (checkAuthError(err)) return;
      toast(err.message, "error");
    } finally {
      exportOrdersBtn.disabled = false;
      exportOrdersBtn.textContent = previous;
    }
  });

  document.getElementById("refresh-orders-btn").addEventListener("click", loadOrders);

  tabProductsEl.addEventListener("click", () => setActiveTab("products"));
  tabOrdersEl.addEventListener("click", () => setActiveTab("orders"));

  window.addEventListener("hashchange", () => {
    if (!window.location.hash.startsWith("#order-")) return;
    if (state.activeTab !== "orders") setActiveTab("orders", { scroll: false, load: false });
    const target = document.getElementById(window.location.hash.slice(1));
    if (target) {
      scrollToOrderHash(true);
    } else {
      openHashOnNextRender = true;
      loadOrders();
    }
  });

  /* ---------- Product list & modal events ---------- */

  productListEl.addEventListener("click", (event) => {
    const item = event.target.closest(".product-item");
    if (!item) return;
    const id = Number(item.dataset.productId);
    if (id && id !== state.selectedId) selectProduct(id);
  });

  function openNewProductModal() {
    modalRoot.innerHTML =
      '<div class="modal-backdrop" id="new-product-backdrop">' +
      '<div class="modal" role="dialog" aria-modal="true" aria-labelledby="np-title">' +
      '<div class="modal-head"><h2 id="np-title">Nouveau produit</h2>' +
      '<button class="modal-close" type="button" data-close-modal aria-label="Fermer">×</button></div>' +
      '<div id="np-error" class="form-error hidden" role="alert"></div>' +
      '<form id="new-product-form" novalidate>' +
      '<div class="form-grid">' +
      '<div class="field field-full"><label class="field-label" for="np-type">Type de produit</label>' +
      '<select class="input" id="np-type" name="product_type">' +
      '<option value="customizable">Produit personnalisable 3D (modèle .glb et surfaces)</option>' +
      '<option value="simple">Produit simple (fixe, avec images / vidéo)</option>' +
      "</select>" +
      '<p class="field-hint">Le type ne pourra plus être modifié après la création.</p></div>' +
      '<div class="field"><label class="field-label" for="np-nom">Nom du produit</label>' +
      '<input class="input" id="np-nom" name="nom" maxlength="120" placeholder="Ex : Lampe d\'atelier" required></div>' +
      '<div class="field"><label class="field-label" for="np-cat">Catégorie</label>' +
      '<input class="input" id="np-cat" name="categorie" maxlength="60" placeholder="Ex : Éclairage"></div>' +
      '<div class="field"><label class="field-label" for="np-price">Prix de base HT (MGA)</label>' +
      '<input class="input" id="np-price" name="base_price" type="number" min="0" step="0.01" value="0"></div>' +
      '<div class="field"><label class="field-label" for="np-tva">TVA (%)</label>' +
      '<input class="input" id="np-tva" name="tva_rate" type="number" min="0" max="100" step="0.01" value="0"></div>' +
      '<div class="field"><label class="field-label" for="np-stock">Stock (optionnel)</label>' +
      '<input class="input" id="np-stock" name="stock_quantity" type="number" min="0" step="1" placeholder="Illimité">' +
      '<p class="field-hint">Laisser vide pour un stock illimité.</p></div>' +
      '<div class="field field-full"><label class="field-label" for="np-desc">Description</label>' +
      '<textarea class="input" id="np-desc" name="description" maxlength="2000" placeholder="Décrivez votre produit…"></textarea></div>' +
      "</div>" +
      '<button class="btn btn-primary btn-block" id="np-submit" type="submit">Créer le produit</button>' +
      "</form></div></div>";

    const close = () => {
      modalRoot.innerHTML = "";
    };
    const backdrop = document.getElementById("new-product-backdrop");
    backdrop.addEventListener("click", (event) => {
      if (event.target === backdrop) close();
    });
    backdrop.querySelectorAll("[data-close-modal]").forEach((b) => b.addEventListener("click", close));

    const form = document.getElementById("new-product-form");
    const errorBox = document.getElementById("np-error");
    document.getElementById("np-nom").focus();
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      errorBox.classList.add("hidden");
      const nom = form.nom.value.trim();
      const categorie = form.categorie.value.trim();
      const priceRaw = parseFloat(form.base_price.value);
      const tvaRaw = parseFloat(form.tva_rate.value);
      const stockRaw = form.stock_quantity.value.trim();
      const description = form.description.value.trim();
      const product_type = form.product_type.value === "simple" ? "simple" : "customizable";
      const fail = (message) => {
        errorBox.textContent = message;
        errorBox.classList.remove("hidden");
      };
      if (!nom) return fail("Le nom du produit est requis.");
      if (!Number.isFinite(tvaRaw) || tvaRaw < 0 || tvaRaw > 100) {
        return fail("La TVA doit être comprise entre 0 et 100 %.");
      }
      let stock_quantity = null;
      if (stockRaw !== "") {
        stock_quantity = Number(stockRaw);
        if (!Number.isInteger(stock_quantity) || stock_quantity < 0) {
          return fail("Le stock doit être un entier positif ou vide (illimité).");
        }
      }
      const base_price = Number.isFinite(priceRaw) && priceRaw >= 0 ? priceRaw : 0;
      const tva_rate = tvaRaw;
      const btn = document.getElementById("np-submit");
      btn.disabled = true;
      btn.textContent = "Création…";
      try {
        const created = await API.api("/products", {
          method: "POST",
          body: { nom, categorie, base_price, tva_rate, stock_quantity, description, product_type },
        });
        close();
        setActiveTab("products");
        toast(
          product_type === "simple"
            ? "Produit simple créé — ajoutez maintenant ses images ou sa vidéo"
            : "Produit créé — importez maintenant votre modèle .glb",
          "success"
        );
        await loadProducts(created.id);
      } catch (err) {
        if (checkAuthError(err)) return;
        errorBox.textContent = err.message;
        errorBox.classList.remove("hidden");
        btn.disabled = false;
        btn.textContent = "Créer le produit";
      }
    });
  }

  newProductBtn.addEventListener("click", openNewProductModal);

  /* ---------- Boot ---------- */

  (async function boot() {
    const openOrders = window.location.hash.startsWith("#order-");
    setActiveTab(openOrders ? "orders" : "products", { scroll: false, load: false });
    try {
      await loadProducts();
    } catch (err) {
      if (checkAuthError(err)) return;
      workspaceEl.innerHTML =
        '<div class="panel"><div class="empty-state"><strong>Impossible de charger vos produits</strong>' +
        esc(err.message) + "</div></div>";
    }
    loadOrders();
  })();
})();
