(function () {
  const user = Layout.requireAuth(["merchant"]);
  if (!user) return;

  const esc = Layout.escapeHtml;
  const price = Layout.formatPrice;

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
  const modalRoot = document.getElementById("modal-root");

  const state = {
    products: [],
    selectedId: null,
    product: null,
    materials: [],
  };

  function checkAuthError(err) {
    if (err && err.status === 401) {
      window.location.href = "login.html?next=dashboard.html";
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
        return (
          '<button type="button" class="product-item' +
          (p.id === state.selectedId ? " selected" : "") +
          '" data-product-id="' + p.id + '">' +
          '<span class="product-item-name"><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' +
          esc(p.nom) + "</span>" +
          '<span class="badge ' + (p.is_published ? "badge-published" : "badge-draft") + '">' +
          (p.is_published ? "Publié" : "Brouillon") + "</span></span>" +
          '<span class="product-item-meta">' +
          '<span class="dot ' + (p.has_model ? "ok" : "warn") + '"></span>' +
          (p.has_model ? "Modèle 3D" : "Sans modèle") +
          "<span>·</span><span>" + slotCount + " surface" + (slotCount > 1 ? "s" : "") + "</span>" +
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
      state.materials = materials;
      renderWorkspace();
    } catch (err) {
      if (checkAuthError(err)) return;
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
      '<span class="badge ' + (p.is_published ? "badge-published" : "badge-draft") + '">' +
      (p.is_published ? "Publié" : "Brouillon") + "</span>" +
      '<button class="btn btn-secondary btn-sm" id="publish-btn" type="button">' +
      (p.is_published ? "Dépublier" : "Publier") + "</button></div></div>" +
      '<form id="product-info-form" class="form-grid" novalidate>' +
      '<div class="field"><label class="field-label" for="pf-nom">Nom du produit</label>' +
      '<input class="input" id="pf-nom" value="' + esc(p.nom) + '" maxlength="120" required></div>' +
      '<div class="field"><label class="field-label" for="pf-cat">Catégorie</label>' +
      '<input class="input" id="pf-cat" value="' + esc(p.categorie) + '" maxlength="60" placeholder="Ex : Éclairage, Mobilier…"></div>' +
      '<div class="field"><label class="field-label" for="pf-price">Prix de base (MGA)</label>' +
      '<input class="input" id="pf-price" type="number" min="0" step="0.01" value="' + Number(p.base_price).toFixed(2) + '"></div>' +
      '<div class="field field-full"><label class="field-label" for="pf-desc">Description</label>' +
      '<textarea class="input" id="pf-desc" maxlength="2000">' + esc(p.description) + "</textarea></div>" +
      '<div class="form-actions" style="grid-column:1/-1">' +
      '<button class="btn btn-primary" type="submit" id="save-info-btn">Enregistrer</button>' +
      '<button class="btn btn-danger" type="button" id="delete-product-btn">Supprimer le produit</button>' +
      "</div></form></section>"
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
          "Le modèle doit avoir des coordonnées UV correctes sur ce matériau.</div>" +
          '<div class="field" style="margin:0;max-width:260px"><label class="field-label">Supplément image personnalisée (MGA)</label>' +
          '<input class="input image-delta" type="number" min="0" step="0.01" value="' + imageDelta.toFixed(2) + '"></div>' +
          '<label class="switch" style="margin-top:14px"><input type="checkbox" class="image-color-toggle"' +
          (imageOptions.length ? " checked" : "") + ">Proposer aussi des couleurs</label>" +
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
      const description = form.querySelector("#pf-desc").value.trim();
      if (!nom) {
        toast("Le nom du produit est requis", "error");
        return;
      }
      const base_price = Number.isFinite(basePriceRaw) && basePriceRaw >= 0 ? basePriceRaw : 0;
      const btn = form.querySelector("#save-info-btn");
      btn.disabled = true;
      btn.textContent = "Enregistrement…";
      try {
        await API.api("/products/" + p.id, {
          method: "PATCH",
          body: { nom, categorie, base_price, description },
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

  function renderOrders(orders) {
    if (!orders.length) {
      ordersEl.innerHTML =
        '<div class="empty-state"><strong>Aucune demande de devis</strong>' +
        "Les demandes envoyées depuis le configurateur apparaîtront ici.</div>";
      return;
    }
    ordersEl.innerHTML = orders
      .map((o) => {
        const statusOptions = Object.keys(STATUS_LABELS)
          .map(
            (st) =>
              '<option value="' + st + '"' + (st === o.status ? " selected" : "") + ">" +
              STATUS_LABELS[st] + "</option>"
          )
          .join("");
        return (
          '<article class="order-card" data-order-id="' + o.id + '">' +
          '<div class="order-head"><div>' +
          '<div class="order-client">' + esc(o.customer_name) +
          ' · <a href="mailto:' + esc(o.customer_email) + '">' + esc(o.customer_email) + "</a></div>" +
          '<div class="order-sub">Demande n°' + o.id + " · " + Layout.formatDate(o.created_at) +
          " · Produit : <b>" + esc(o.product_nom) + "</b></div>" +
          "</div>" +
          '<span class="badge ' + (STATUS_BADGES[o.status] || "") + '">' +
          (STATUS_LABELS[o.status] || o.status) + "</span></div>" +
          '<div class="order-body"><div>' +
          '<div class="product-meta"><span>Quantité : <b>' + o.quantity + "</b></span><span>·</span>" +
          "<span>Prix unitaire : <b>" + price(o.unit_price) + "</b></span></div>" +
          selectionChipsHtml(o.selections) +
          (o.message ? '<div class="order-message">' + esc(o.message) + "</div>" : "") +
          "</div>" +
          '<div class="order-side">' +
          '<div class="order-total">' + price(o.total_price) + "<small>Total estimé</small></div>" +
          '<select class="input order-status-select" data-order-id="' + o.id +
          '" style="min-width:150px;padding:7px 30px 7px 10px;font-size:.84rem" aria-label="Statut de la demande">' +
          statusOptions + "</select>" +
          '<a class="btn btn-ghost btn-sm" href="configurator.html?id=' + o.product_id +
          "&share=" + encodeURIComponent(o.share_code) + '" target="_blank" rel="noopener">Voir la configuration</a>' +
          "</div></div></article>"
        );
      })
      .join("");
  }

  async function loadOrders() {
    ordersEl.innerHTML =
      '<div class="page-loading"><div class="spinner"></div><span>Chargement des demandes…</span></div>';
    try {
      const orders = await API.api("/orders");
      renderOrders(Array.isArray(orders) ? orders : []);
    } catch (err) {
      if (checkAuthError(err)) return;
      ordersEl.innerHTML =
        '<div class="empty-state"><strong>Impossible de charger les demandes</strong>' +
        esc(err.message) + "</div>";
    }
  }

  ordersEl.addEventListener("change", async (event) => {
    const select = event.target.closest(".order-status-select");
    if (!select) return;
    select.disabled = true;
    try {
      const updated = await API.api("/orders/" + select.dataset.orderId + "/status", {
        method: "PATCH",
        body: { status: select.value },
      });
      toast("Statut mis à jour : " + STATUS_LABELS[updated.status], "success");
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
      select.disabled = false;
    }
  });

  document.getElementById("refresh-orders-btn").addEventListener("click", loadOrders);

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
      '<div class="field"><label class="field-label" for="np-nom">Nom du produit</label>' +
      '<input class="input" id="np-nom" name="nom" maxlength="120" placeholder="Ex : Lampe d\'atelier" required></div>' +
      '<div class="field"><label class="field-label" for="np-cat">Catégorie</label>' +
      '<input class="input" id="np-cat" name="categorie" maxlength="60" placeholder="Ex : Éclairage"></div>' +
      '<div class="field"><label class="field-label" for="np-price">Prix de base (MGA)</label>' +
      '<input class="input" id="np-price" name="base_price" type="number" min="0" step="0.01" value="0"></div>' +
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
      const description = form.description.value.trim();
      if (!nom) {
        errorBox.textContent = "Le nom du produit est requis.";
        errorBox.classList.remove("hidden");
        return;
      }
      const base_price = Number.isFinite(priceRaw) && priceRaw >= 0 ? priceRaw : 0;
      const btn = document.getElementById("np-submit");
      btn.disabled = true;
      btn.textContent = "Création…";
      try {
        const created = await API.api("/products", {
          method: "POST",
          body: { nom, categorie, base_price, description },
        });
        close();
        toast("Produit créé — importez maintenant votre modèle .glb", "success");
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

  document.getElementById("new-product-btn").addEventListener("click", openNewProductModal);

  /* ---------- Boot ---------- */

  (async function boot() {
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
