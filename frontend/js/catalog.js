(function () {
  const grid = document.getElementById("catalog-grid");
  const search = document.getElementById("catalog-search");
  const countLabel = document.getElementById("catalog-count");
  if (!grid) return;

  let products = [];

  const THUMB_STORAGE_PREFIX = "forma3d:thumb:";
  const thumbPromises = new Map();
  let thumbChain = Promise.resolve();
  let thumbModulePromise = null;

  function loadThumbModule() {
    if (!thumbModulePromise) thumbModulePromise = import("./thumbnail.js");
    return thumbModulePromise;
  }

  function readStoredThumb(url) {
    try {
      return window.sessionStorage.getItem(THUMB_STORAGE_PREFIX + url) || "";
    } catch (err) {
      return "";
    }
  }

  function writeStoredThumb(url, dataUrl) {
    try {
      window.sessionStorage.setItem(THUMB_STORAGE_PREFIX + url, dataUrl);
    } catch (err) {
      /* quota dépassé ou stockage désactivé : la miniature reste en mémoire */
    }
  }

  function loadThumbnail(url, productId) {
    if (thumbPromises.has(url)) return thumbPromises.get(url);
    const stored = readStoredThumb(url);
    let promise;
    if (stored) {
      promise = Promise.resolve(stored);
    } else {
      promise = new Promise((resolve) => {
        thumbChain = thumbChain.then(async () => {
          try {
            const mod = await loadThumbModule();
            let slots = [];
            if (productId != null) {
              try {
                const detail = await API.api("/products/" + productId, { auth: false });
                slots = detail && Array.isArray(detail.slots) ? detail.slots : [];
              } catch (err) {
                slots = [];
              }
            }
            const dataUrl = await mod.renderTopThumbnail(url, slots);
            writeStoredThumb(url, dataUrl);
            resolve(dataUrl);
          } catch (err) {
            console.warn("Miniature 3D indisponible pour " + url, err);
            resolve(null);
          }
        });
      });
    }
    thumbPromises.set(url, promise);
    return promise;
  }

  function applyThumb(node, dataUrl) {
    if (!dataUrl || !node.isConnected) return;
    const img = document.createElement("img");
    img.className = "product-thumb";
    img.alt = "";
    img.decoding = "async";
    img.src = dataUrl;
    img.addEventListener("load", () => node.classList.add("has-thumb"));
    node.appendChild(img);
  }

  function hydrateThumbnails() {
    grid.querySelectorAll(".product-art[data-model-url]").forEach((node) => {
      const url = node.dataset.modelUrl;
      if (!url) return;
      loadThumbnail(url, node.dataset.productId).then((dataUrl) => applyThumb(node, dataUrl));
    });
  }

  function cardHtml(product) {
    const isSimple = product.product_type === "simple";
    const cat = product.categorie
      ? '<span class="badge badge-cat">' + Layout.escapeHtml(product.categorie) + "</span>"
      : '<span class="badge">' + (isSimple ? "Produit" : "Produit 3D") + "</span>";
    const desc = product.description
      ? Layout.escapeHtml(product.description)
      : isSimple
        ? "Produit disponible à la commande."
        : "Produit personnalisable en 3D.";
    const outOfStock = product.stock_quantity === 0;
    let art;
    if (isSimple) {
      const thumb = product.thumbnail_url;
      if (!thumb) {
        art =
          '<div class="product-art is-simple no-media" aria-hidden="true">' +
          '<span class="media-placeholder">Aucun média</span></div>';
      } else if (product.thumbnail_kind === "video") {
        art =
          '<div class="product-art is-simple has-thumb" aria-hidden="true">' +
          '<video class="product-thumb product-media-thumb" src="' +
          Layout.escapeHtml(thumb) +
          '" muted autoplay loop playsinline preload="metadata"></video></div>';
      } else {
        art =
          '<div class="product-art is-simple has-thumb" aria-hidden="true">' +
          '<img class="product-thumb product-media-thumb" src="' +
          Layout.escapeHtml(thumb) +
          '" alt="" loading="lazy" decoding="async"></div>';
      }
    } else if (product.thumbnail_url) {
      art =
        '<div class="product-art has-thumb" aria-hidden="true">' +
        '<img class="product-thumb" src="' +
        Layout.escapeHtml(product.thumbnail_url) +
        '" alt="" loading="lazy" decoding="async"></div>';
    } else {
      const modelAttr =
        product.has_model && product.model_url
          ? ' data-model-url="' + Layout.escapeHtml(product.model_url) +
            '" data-product-id="' + Layout.escapeHtml(product.id) + '"'
          : "";
      art =
        '<div class="product-art" aria-hidden="true"' + modelAttr + '><div class="cube">' +
        '<div class="f-front"></div><div class="f-back"></div><div class="f-right"></div>' +
        '<div class="f-left"></div><div class="f-top"></div><div class="f-bottom"></div>' +
        "</div></div>";
    }
    let ready;
    if (isSimple) {
      ready = !product.has_media
        ? '<span class="badge badge-draft">Bientôt disponible</span>'
        : outOfStock
          ? '<span class="badge badge-refused">Rupture de stock</span>'
          : '<a class="btn btn-primary btn-sm" href="produit.html?id=' + product.id + '">Commander</a>';
    } else {
      ready = !product.has_model
        ? '<span class="badge badge-draft">Bientôt disponible</span>'
        : outOfStock
          ? '<span class="badge badge-refused">Rupture de stock</span>'
          : '<a class="btn btn-primary btn-sm" href="configurator.html?id=' + product.id + '">Personnaliser</a>';
    }
    const stockBadge =
      product.stock_quantity != null && product.stock_quantity > 0 && product.stock_quantity <= 5
        ? ' <span class="stock-note">' + product.stock_quantity + " en stock</span>"
        : "";
    const priceLabel = isSimple ? "Prix HT" : "À partir de HT";
    return (
      '<article class="product-card">' +
      art +
      '<div class="product-card-body">' +
      '<div class="product-meta">' + cat + '<span>' + Layout.escapeHtml(product.merchant_nom || "") + "</span></div>" +
      "<h3>" + Layout.escapeHtml(product.nom) + "</h3>" +
      '<p class="product-desc">' + desc + "</p>" +
      '<div class="product-card-foot">' +
      '<div class="price"><span class="price-label">' + priceLabel + stockBadge + "</span><strong>" +
      Layout.formatPrice(product.base_price) + "</strong></div>" +
      ready +
      "</div></div></article>"
    );
  }

  function render() {
    const query = (search ? search.value : "").trim().toLowerCase();
    const visible = products.filter((product) => {
      if (!query) return true;
      return (
        product.nom + " " + product.description + " " + product.categorie + " " + product.merchant_nom
      )
        .toLowerCase()
        .includes(query);
    });
    if (countLabel) {
      countLabel.textContent =
        visible.length + (visible.length > 1 ? " produits disponibles" : " produit disponible");
    }
    if (!visible.length) {
      grid.innerHTML =
        '<div class="empty-state" style="grid-column:1/-1"><strong>' +
        (products.length ? "Aucun produit ne correspond à votre recherche" : "Aucun produit publié pour le moment") +
        "</strong>" +
        (products.length
          ? "Essayez un autre mot-clé."
          : "Les commerçants peuvent publier leurs premiers produits personnalisables depuis leur espace.") +
        "</div>";
      return;
    }
    grid.innerHTML = visible.map(cardHtml).join("");
    hydrateThumbnails();
  }

  if (search) {
    search.addEventListener("input", render);
  }

  grid.innerHTML =
    '<div class="page-loading" style="grid-column:1/-1"><div class="spinner"></div><span>Chargement du catalogue…</span></div>';

  API.api("/products", { auth: false })
    .then((data) => {
      products = Array.isArray(data) ? data : [];
      render();
    })
    .catch((err) => {
      grid.innerHTML =
        '<div class="empty-state" style="grid-column:1/-1"><strong>Impossible de charger le catalogue</strong>' +
        Layout.escapeHtml(err.message) + "</div>";
    });
})();
