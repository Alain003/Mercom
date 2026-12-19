(function () {
  const grid = document.getElementById("catalog-grid");
  const search = document.getElementById("catalog-search");
  const countLabel = document.getElementById("catalog-count");
  if (!grid) return;

  let products = [];

  function cardHtml(product) {
    const cat = product.categorie
      ? '<span class="badge badge-cat">' + Layout.escapeHtml(product.categorie) + "</span>"
      : '<span class="badge">Produit 3D</span>';
    const desc = product.description
      ? Layout.escapeHtml(product.description)
      : "Produit personnalisable en 3D.";
    const ready = product.has_model
      ? '<a class="btn btn-primary btn-sm" href="configurator.html?id=' + product.id + '">Configurer en 3D</a>'
      : '<span class="badge badge-draft">Bientôt disponible</span>';
    return (
      '<article class="product-card">' +
      '<div class="product-art" aria-hidden="true"><div class="cube">' +
      '<div class="f-front"></div><div class="f-back"></div><div class="f-right"></div>' +
      '<div class="f-left"></div><div class="f-top"></div><div class="f-bottom"></div>' +
      "</div></div>" +
      '<div class="product-card-body">' +
      '<div class="product-meta">' + cat + '<span>' + Layout.escapeHtml(product.merchant_nom || "") + "</span></div>" +
      "<h3>" + Layout.escapeHtml(product.nom) + "</h3>" +
      '<p class="product-desc">' + desc + "</p>" +
      '<div class="product-card-foot">' +
      '<div class="price"><span class="price-label">À partir de</span><strong>' +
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
