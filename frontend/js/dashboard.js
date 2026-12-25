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
    presets: [],
    activeTab: "products",
    expandedOrderIds: new Set(),
    collapsedOrderIds: new Set(),
  };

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
    renderProductList();
    workspaceEl.innerHTML =
      '<div class="panel"><div class="page-loading"><div class="spinner"></div><span>Chargement du produit…</span></div></div>';
    try {
      const product = await API.api("/products/" + id);
      if (state.selectedId !== id) return;
      state.product = product;
      let materials = [];
      if (product.has_model) {
        try {
          const res = await API.api("/products/" + id + "/materials");
          materials = res.materials || [];
        } catch (err) {
          materials = [];
        }
      }
      if (state.selectedId !== id) return;
      state.materials = materials;
      let presets = [];
      if (product.has_model) {
        try {
          const res = await API.api("/products/" + id + "/presets");
          presets = Array.isArray(res) ? res : [];
        } catch (err) {
          presets = [];
        }
      }
      if (state.selectedId !== id) return;
      state.presets = presets;
      renderWorkspace();
    } catch (err) {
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
      '<input type="file" id="media-file" accept="image/png,image/jpeg,image/webp,video/mp4,video/webm">' +
      '<button class="btn btn-secondary btn-sm" id="upload-media-btn" type="button"' +
      (media.length >= maxMedia ? " disabled" : "") +
      ">Ajouter un média</button>" +
      '<span class="muted small" id="media-upload-status"></span>' +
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
        ? '<div class="material-list">' +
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
    const colorValue = /^#[0-9a-fA-F]{6}$/.test(opt.value) ? opt.value : "#4f8cff";
    return (
      '<div class="option-row type-color">' +
      '<input class="input opt-label" type="text" value="' + esc(opt.label) + '" placeholder="Nom de la couleur" maxlength="80">' +
      '<input type="color" class="opt-value" value="' + colorValue + '" title="Couleur">' +
      '<input class="input opt-delta" type="number" min="0" step="0.01" value="' + Number(opt.price_delta || 0).toFixed(2) + '" title="Supplément de prix (MGA)">' +
      '<label class="option-default" title="Option par défaut"><input type="radio" name="default-' + uid + '" class="opt-default"' + (isDefault ? " checked" : "") + ">Défaut</label>" +
      '<button type="button" class="icon-btn remove-option-btn" title="Supprimer cette option" aria-label="Supprimer cette option">×</button>' +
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
      '<input class="input opt-label" type="text" value="' + esc(opt.label) + '" placeholder="Nom de la finition" maxlength="80">' +
      '<select class="input opt-value" title="Finition">' + options + "</select>" +
      '<input class="input opt-delta" type="number" min="0" step="0.01" value="' + Number(opt.price_delta || 0).toFixed(2) + '" title="Supplément de prix (MGA)">' +
      '<label class="option-default" title="Option par défaut"><input type="radio" name="default-' + uid + '" class="opt-default"' + (isDefault ? " checked" : "") + ">Défaut</label>" +
      '<button type="button" class="icon-btn remove-option-btn" title="Supprimer cette option" aria-label="Supprimer cette option">×</button>' +
      "</div>"
    );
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
      '<input type="file" class="preset-file" accept="image/png,image/jpeg,image/webp" aria-label="Fichier image prédéfinie">' +
      '<input class="input preset-label-input" type="text" maxlength="80" placeholder="Libellé (optionnel)" aria-label="Libellé de l\'image prédéfinie">' +
      '<button type="button" class="btn btn-secondary btn-sm preset-upload-btn">Ajouter l\'image</button>' +
      "</div></div>"
    );
  }

  function customizationPanelHtml() {
    const p = state.product;
    const slots = p.slots || [];

    if (!p.has_model) {
      return (
        '<section class="panel"><div class="panel-head"><h2 class="panel-title">Surfaces personnalisables</h2></div>' +
        '<div class="empty-state"><strong>Importez d\'abord un modèle 3D</strong>' +
        "Les surfaces personnalisables sont définies à partir des matériaux détectés dans votre fichier .glb.</div></section>"
      );
    }
    if (!state.materials.length) {
      return (
        '<section class="panel"><div class="panel-head"><h2 class="panel-title">Surfaces personnalisables</h2></div>' +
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
        const uid = "m" + index;
        const slotType = slot ? slot.slot_type : "color";
        const label = slot ? slot.label : m.name;
        const options = slot ? slot.options || [] : [];
        const hasDefault = options.some((o) => o.is_default);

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
          '<div class="editor-card" data-material="' + esc(m.name) + '" data-uid="' + uid + '">' +
          '<div class="editor-card-head">' +
          '<div class="editor-mat"><span class="label-tag">Matériau</span><code>' + esc(m.name) + "</code>" +
          (m.meshes && m.meshes.length ? '<span class="muted small">' + esc(m.meshes.join(", ")) + "</span>" : "") +
          "</div>" +
          '<label class="switch"><input type="checkbox" class="slot-enabled"' + (enabled ? " checked" : "") + ">Rendre personnalisable</label>" +
          "</div>" +
          '<div class="editor-body' + (enabled ? "" : " hidden") + '">' +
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
          '<button type="button" class="btn btn-ghost btn-sm add-option-btn">+ Ajouter une couleur</button>' +
          "</div>" +
          '<div class="type-section type-finish' + (slotType === "finish" ? "" : " hidden") + '">' +
          '<div class="options-rows">' + finishRows + "</div>" +
          '<button type="button" class="btn btn-ghost btn-sm add-option-btn">+ Ajouter une finition</button>' +
          "</div>" +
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
          '<button type="button" class="btn btn-ghost btn-sm add-option-btn">+ Ajouter une couleur</button>' +
          "</div>" +
          "</div>" +
          "</div></div>"
        );
      })
      .join("");

    return (
      '<section class="panel">' +
      '<div class="panel-head"><h2 class="panel-title">Surfaces personnalisables</h2></div>' +
      '<p class="muted small" style="margin-bottom:14px">Cochez les matériaux à rendre personnalisables, puis définissez les options proposées au client ' +
      "(couleurs, finitions ou image importée) et leurs suppléments de prix.</p>" +
      (orphans.length
        ? '<div class="notice">' + orphans.length +
          " surface(s) configurée(s) sur d'anciens matériaux seront supprimées à l'enregistrement : " +
          orphans.map((s) => "<code>" + esc(s.material_name) + "</code>").join(" ") + "</div>"
        : "") +
      '<form id="customization-form">' + cards +
      '<button class="btn btn-primary" type="submit" id="save-custom-btn">Enregistrer la personnalisation</button>' +
      "</form></section>"
    );
  }

  function renderWorkspace() {
    if (state.product && state.product.product_type === "simple") {
      workspaceEl.innerHTML = infoPanelHtml() + mediaPanelHtml();
      return;
    }
    workspaceEl.innerHTML = infoPanelHtml() + modelPanelHtml() + customizationPanelHtml();
  }

  /* ---------- Workspace events ---------- */

  workspaceEl.addEventListener("click", async (event) => {
    const target = event.target;

    if (target.closest("#publish-btn")) {
      const btn = target.closest("#publish-btn");
      const p = state.product;
      if (!p) return;
      const publish = !p.is_published;
      btn.disabled = true;
      try {
        await API.api("/products/" + p.id, { method: "PATCH", body: { is_published: publish } });
        toast(publish ? "Produit publié dans le catalogue" : "Produit dépublié", "success");
        await loadProducts(p.id);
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
        toast(
          "Modèle importé : " + (res.materials ? res.materials.length : 0) + " matériau(x) détecté(s)",
          "success"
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

    if (target.closest("#upload-media-btn")) {
      const input = document.getElementById("media-file");
      const file = input && input.files && input.files[0];
      if (!file) {
        toast("Choisissez une image ou une vidéo à ajouter", "error");
        return;
      }
      if (file.size > 30 * 1024 * 1024) {
        toast("Fichier trop volumineux (30 Mo maximum)", "error");
        return;
      }
      const btn = target.closest("#upload-media-btn");
      const statusEl = document.getElementById("media-upload-status");
      btn.disabled = true;
      if (statusEl) statusEl.textContent = "Import en cours…";
      const formData = new FormData();
      formData.append("file", file);
      try {
        await API.api("/products/" + state.product.id + "/media", { method: "POST", formData });
        toast("Média ajouté", "success");
        await loadProducts(state.product.id);
      } catch (err) {
        if (checkAuthError(err)) return;
        toast(err.message, "error");
        btn.disabled = false;
        if (statusEl) statusEl.textContent = "";
      }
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
      const labelInput = card.querySelector(".preset-label-input");
      const file = fileInput && fileInput.files && fileInput.files[0];
      if (!file) {
        toast("Choisissez une image à proposer", "error");
        return;
      }
      if (file.size > 5 * 1024 * 1024) {
        toast("Image trop volumineuse (5 Mo maximum)", "error");
        return;
      }
      const formData = new FormData();
      formData.append("material_name", card.dataset.material);
      formData.append("label", labelInput ? labelInput.value.trim() : "");
      formData.append("file", file);
      const previousLabel = btn.textContent;
      btn.disabled = true;
      btn.textContent = "Ajout…";
      try {
        const created = await API.api("/products/" + state.product.id + "/presets", {
          method: "POST",
          formData,
        });
        state.presets.push(created);
        refreshPresetGallery(card);
        if (fileInput) fileInput.value = "";
        if (labelInput) labelInput.value = "";
        toast("Image prédéfinie ajoutée", "success");
      } catch (err) {
        if (checkAuthError(err)) return;
        toast(err.message, "error");
      }
      btn.disabled = false;
      btn.textContent = previousLabel;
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
      return;
    }

    if (target.closest(".remove-option-btn")) {
      const row = target.closest(".option-row");
      const rows = row.parentElement;
      row.remove();
      if (!rows.querySelector(".opt-default:checked")) {
        const first = rows.querySelector(".opt-default");
        if (first) first.checked = true;
      }
    }
  });

  workspaceEl.addEventListener("change", (event) => {
    const target = event.target;

    if (target.matches(".slot-enabled")) {
      const card = target.closest(".editor-card");
      card.querySelector(".editor-body").classList.toggle("hidden", !target.checked);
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
    }
  });

  function collectOptionRows(rows, label, errors) {
    const options = [];
    let defaultTaken = false;
    let anyDefaultChecked = rows.some((row) => row.querySelector(".opt-default").checked);
    rows.forEach((row, index) => {
      const optLabel = row.querySelector(".opt-label").value.trim();
      const value = row.querySelector(".opt-value").value;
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
        await API.api("/products/" + p.id, {
          method: "PATCH",
          body: { nom, categorie, base_price, tva_rate, stock_quantity, description },
        });
        toast("Produit enregistré", "success");
        await loadProducts(p.id);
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
        await API.api("/products/" + p.id + "/customization", {
          method: "PUT",
          body: { slots: slotsPayload },
        });
        toast("Personnalisation enregistrée", "success");
        await loadProducts(p.id);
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
