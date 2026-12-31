(function () {
  const host = document.getElementById("product-view");
  if (!host) return;

  const esc = Layout.escapeHtml;
  const price = Layout.formatPrice;

  const params = new URLSearchParams(window.location.search);
  const productId = Number(params.get("id")) || 0;

  let product = null;
  let media = [];
  let activeMediaId = null;
  let lightboxEl = null;
  let lightboxOpen = false;
  let lightboxMediaId = null;
  let lightboxOpener = null;

  function roundMoney(value) {
    return Math.round(Number(value || 0) * 100) / 100;
  }

  function showError(title, detail) {
    host.innerHTML =
      '<div class="panel"><div class="empty-state"><strong>' +
      esc(title) +
      "</strong>" +
      esc(detail || "") +
      '<div style="margin-top:14px"><a class="btn btn-secondary btn-sm" href="index.html">Retour au catalogue</a></div>' +
      "</div></div>";
  }

  function maxQuantity() {
    if (product.stock_quantity == null) return 1000;
    return Math.min(1000, Math.max(0, Number(product.stock_quantity)));
  }

  function stockLabel() {
    if (product.stock_quantity == null) return "Stock illimité";
    if (Number(product.stock_quantity) <= 0) return "Rupture de stock";
    return (
      product.stock_quantity +
      " unité" +
      (Number(product.stock_quantity) > 1 ? "s" : "") +
      " en stock"
    );
  }

  function totalsFor(quantity) {
    const unit = Number(product.base_price || 0);
    const subtotal = roundMoney(unit * quantity);
    const tvaRate = Number(product.tva_rate || 0);
    const tvaAmount = roundMoney((subtotal * tvaRate) / 100);
    return {
      subtotal,
      tvaRate,
      tvaAmount,
      total: roundMoney(subtotal + tvaAmount),
    };
  }

  function activeMedia() {
    return (
      media.find((item) => item.id === activeMediaId) ||
      media.find((item) => item.is_thumbnail) ||
      media[0] ||
      null
    );
  }

  function stageZoomButton(item) {
    const isVideo = item.kind === "video";
    const label = isVideo
      ? "Afficher la vidéo en plein écran"
      : "Afficher l'image en plein écran";
    return (
      '<button type="button" class="simple-stage-zoom" data-zoom aria-label="' +
      label +
      '" title="' +
      label +
      '">' +
      '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/>' +
      '<path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>' +
      "</svg></button>"
    );
  }

  function stageHtml() {
    const item = activeMedia();
    if (!item) {
      return '<div class="simple-no-media">Aucun média disponible pour ce produit.</div>';
    }
    if (item.kind === "video") {
      return (
        '<video class="simple-stage-media" src="' +
        esc(item.url) +
        '" controls playsinline preload="metadata"></video>' +
        stageZoomButton(item)
      );
    }
    return (
      '<img class="simple-stage-media" src="' +
      esc(item.url) +
      '" alt="' +
      esc(product.nom) +
      '">' +
      stageZoomButton(item)
    );
  }

  function lightboxMedia() {
    return media.find((item) => item.id === lightboxMediaId) || activeMedia();
  }

  function ensureLightbox() {
    if (lightboxEl) return lightboxEl;
    lightboxEl = document.createElement("div");
    lightboxEl.className = "lightbox hidden";
    lightboxEl.setAttribute("role", "dialog");
    lightboxEl.setAttribute("aria-modal", "true");
    lightboxEl.setAttribute("aria-label", "Aperçu du produit en plein écran");
    lightboxEl.innerHTML =
      '<button type="button" class="lightbox-close" data-lightbox-close aria-label="Fermer la visionneuse" title="Fermer (Échap)">' +
      '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>' +
      "</button>" +
      '<button type="button" class="lightbox-nav lightbox-prev" data-lightbox-prev aria-label="Média précédent" title="Précédent (←)">' +
      '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>' +
      "</button>" +
      '<button type="button" class="lightbox-nav lightbox-next" data-lightbox-next aria-label="Média suivant" title="Suivant (→)">' +
      '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>' +
      "</button>" +
      '<figure class="lightbox-figure">' +
      '<div class="lightbox-media-host"></div>' +
      '<figcaption class="lightbox-caption">' +
      '<span class="lightbox-name"></span>' +
      '<span class="lightbox-count" aria-live="polite"></span>' +
      "</figcaption></figure>";
    document.body.appendChild(lightboxEl);
    lightboxEl.addEventListener("click", (event) => {
      if (event.target === lightboxEl) {
        closeLightbox();
        return;
      }
      if (event.target.closest("[data-lightbox-close]")) {
        closeLightbox();
        return;
      }
      if (event.target.closest("[data-lightbox-prev]")) {
        stepLightbox(-1);
        return;
      }
      if (event.target.closest("[data-lightbox-next]")) {
        stepLightbox(1);
      }
    });
    return lightboxEl;
  }

  function renderLightbox() {
    if (!lightboxEl || !lightboxOpen) return;
    const item = lightboxMedia();
    if (!item) {
      closeLightbox();
      return;
    }
    const mediaHost = lightboxEl.querySelector(".lightbox-media-host");
    mediaHost.innerHTML = "";
    if (item.kind === "video") {
      const video = document.createElement("video");
      video.className = "lightbox-media";
      video.src = item.url;
      video.controls = true;
      video.playsInline = true;
      video.preload = "metadata";
      video.setAttribute("aria-label", product.nom);
      mediaHost.appendChild(video);
    } else {
      const img = document.createElement("img");
      img.className = "lightbox-media";
      img.src = item.url;
      img.alt = product.nom;
      img.decoding = "async";
      mediaHost.appendChild(img);
    }
    const nameEl = lightboxEl.querySelector(".lightbox-name");
    if (nameEl) nameEl.textContent = product.nom || "";
    const countEl = lightboxEl.querySelector(".lightbox-count");
    if (countEl) {
      const index = media.findIndex((entry) => entry.id === item.id);
      if (media.length > 1 && index >= 0) {
        countEl.textContent = index + 1 + " / " + media.length;
        countEl.classList.remove("hidden");
      } else {
        countEl.textContent = "";
        countEl.classList.add("hidden");
      }
    }
    lightboxEl.querySelectorAll(".lightbox-nav").forEach((btn) => {
      btn.classList.toggle("hidden", media.length <= 1);
    });
  }

  function onLightboxKeydown(event) {
    if (!lightboxOpen) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closeLightbox();
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      stepLightbox(-1);
      return;
    }
    if (event.key === "ArrowRight") {
      event.preventDefault();
      stepLightbox(1);
      return;
    }
    if (event.key === "Tab") {
      const focusables = Array.from(
        lightboxEl.querySelectorAll("button:not(.hidden), video")
      );
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  }

  function openLightbox(mediaId) {
    const target = media.find((item) => item.id === mediaId) || activeMedia();
    if (!target) return;
    if (lightboxOpen) {
      lightboxMediaId = target.id;
      renderLightbox();
      return;
    }
    lightboxOpener =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.querySelectorAll("#simple-stage video").forEach((video) => video.pause());
    if (target.id !== activeMediaId) {
      activeMediaId = target.id;
      updateStage();
    }
    lightboxMediaId = target.id;
    ensureLightbox();
    lightboxOpen = true;
    lightboxEl.classList.remove("hidden");
    document.body.classList.add("lightbox-open");
    renderLightbox();
    document.addEventListener("keydown", onLightboxKeydown);
    const closeBtn = lightboxEl.querySelector("[data-lightbox-close]");
    if (closeBtn) closeBtn.focus();
  }

  function closeLightbox() {
    if (!lightboxEl || !lightboxOpen) return;
    lightboxOpen = false;
    lightboxMediaId = null;
    lightboxEl.classList.add("hidden");
    document.body.classList.remove("lightbox-open");
    const mediaHost = lightboxEl.querySelector(".lightbox-media-host");
    if (mediaHost) mediaHost.innerHTML = "";
    document.removeEventListener("keydown", onLightboxKeydown);
    if (lightboxOpener && document.contains(lightboxOpener)) {
      lightboxOpener.focus();
    } else {
      const fallback = document.querySelector("#simple-stage .simple-stage-zoom");
      if (fallback) fallback.focus();
    }
    lightboxOpener = null;
  }

  function stepLightbox(delta) {
    if (!lightboxOpen || media.length <= 1) return;
    const current = lightboxMedia();
    const currentIndex = media.findIndex((item) => item.id === current?.id);
    const nextIndex = (Math.max(0, currentIndex) + delta + media.length) % media.length;
    const nextItem = media[nextIndex];
    if (!nextItem) return;
    lightboxMediaId = nextItem.id;
    activeMediaId = nextItem.id;
    updateStage();
    renderLightbox();
  }

  function thumbsHtml() {
    if (media.length <= 1) return "";
    return media
      .map((item) => {
        const active = item.id === activeMedia()?.id ? " is-active" : "";
        const inner =
          item.kind === "video"
            ? '<video src="' +
              esc(item.url) +
              '" muted playsinline preload="metadata"></video><span class="simple-thumb-kind">Vidéo</span>'
            : '<img src="' +
              esc(item.url) +
              '" alt="" loading="lazy"><span class="simple-thumb-kind">Image</span>';
        return (
          '<button type="button" class="simple-thumb' +
          active +
          '" data-media-id="' +
          item.id +
          '" aria-label="Afficher ' +
          (item.kind === "video" ? "la vidéo" : "l'image") +
          '">' +
          inner +
          "</button>"
        );
      })
      .join("");
  }

  function updateStage() {
    const stage = document.getElementById("simple-stage");
    if (stage) stage.innerHTML = stageHtml();
    document.querySelectorAll(".simple-thumb").forEach((btn) => {
      btn.classList.toggle("is-active", Number(btn.dataset.mediaId) === activeMedia()?.id);
    });
  }

  function renderProduct() {
    const user = window.API.getUser();
    const maxQty = maxQuantity();
    const outOfStock = maxQty <= 0;
    const totals = totalsFor(1);
    const category = product.categorie
      ? '<span class="badge badge-cat">' + esc(product.categorie) + "</span>"
      : "";
    const merchant = product.merchant_nom
      ? '<span class="muted small">' + esc(product.merchant_nom) + "</span>"
      : "";

    host.innerHTML =
      '<article class="simple-product">' +
      '<section class="simple-gallery" aria-label="Médias du produit">' +
      '<div class="simple-stage" id="simple-stage">' +
      stageHtml() +
      "</div>" +
      (media.length > 1
        ? '<div class="simple-thumbs" role="group" aria-label="Miniatures">' + thumbsHtml() + "</div>"
        : "") +
      "</section>" +
      '<section class="panel simple-info">' +
      '<div class="simple-meta">' +
      category +
      '<span class="badge">Produit simple</span>' +
      merchant +
      "</div>" +
      "<h1>" +
      esc(product.nom) +
      "</h1>" +
      (product.description
        ? '<p class="simple-desc">' + esc(product.description) + "</p>"
        : "") +
      '<p class="simple-stock' +
      (outOfStock ? " out" : "") +
      '">' +
      esc(stockLabel()) +
      "</p>" +
      '<div class="quote-summary simple-summary">' +
      '<div class="row"><span>Prix unitaire HT</span><b>' +
      price(product.base_price) +
      "</b></div>" +
      '<div class="row"><span>Sous-total HT (<span id="simple-qty-echo">1</span> ×)</span><b id="simple-subtotal">' +
      price(totals.subtotal) +
      "</b></div>" +
      '<div class="row"><span>TVA (' +
      Layout.formatRate(totals.tvaRate) +
      ' %)</span><b id="simple-tva">' +
      price(totals.tvaAmount) +
      "</b></div>" +
      '<div class="row total"><span>Total TTC</span><span id="simple-total">' +
      price(totals.total) +
      "</span></div>" +
      "</div>" +
      '<div id="simple-error" class="form-error hidden" role="alert"></div>' +
      '<form id="simple-order-form" class="form-grid" novalidate>' +
      '<div class="field"><label class="field-label" for="simple-qty">Quantité</label>' +
      '<input class="input" id="simple-qty" name="quantity" type="number" min="1" max="' +
      maxQty +
      '" step="1" value="1"' +
      (outOfStock ? " disabled" : "") +
      " required>" +
      (product.stock_quantity != null
        ? '<p class="field-hint">' + esc(stockLabel()) + " — maximum " + maxQty + ".</p>"
        : "") +
      "</div>" +
      '<div class="field"><label class="field-label" for="simple-name">Votre nom</label>' +
      '<input class="input" id="simple-name" name="customer_name" type="text" maxlength="120" value="' +
      esc(user ? user.nom : "") +
      '"' +
      (outOfStock ? " disabled" : "") +
      " required></div>" +
      '<div class="field field-full"><label class="field-label" for="simple-email">Votre e-mail</label>' +
      '<input class="input" id="simple-email" name="customer_email" type="email" maxlength="120" value="' +
      esc(user ? user.email : "") +
      '"' +
      (outOfStock ? " disabled" : "") +
      " required></div>" +
      '<div class="field field-full"><label class="field-label" for="simple-message">Message (optionnel)</label>' +
      '<textarea class="input" id="simple-message" name="message" maxlength="2000" placeholder="Précisions sur votre commande (délai, quantité…)"' +
      (outOfStock ? " disabled" : "") +
      "></textarea></div>" +
      '<div class="hp-field" aria-hidden="true"><label for="simple-website">Site web</label>' +
      '<input id="simple-website" name="website" type="text" tabindex="-1" autocomplete="off"></div>' +
      '<div class="form-actions simple-order-actions">' +
      '<button class="btn btn-primary btn-block" id="simple-submit" type="submit"' +
      (outOfStock ? " disabled" : "") +
      ">" +
      (outOfStock ? "Rupture de stock" : "Commander") +
      "</button>" +
      "</div>" +
      "</form>" +
      '<p class="muted small simple-note">Votre demande est transmise au commerçant. Vous pourrez suivre son avancement et le paiement depuis votre espace.</p>' +
      "</section></article>";

    bindEvents();
  }

  function renderConfirmation(order) {
    const trackingToken = order.tracking_token || "";
    const trackingHref = trackingToken
      ? "mes-demandes.html?token=" + encodeURIComponent(trackingToken)
      : "";
    const pdfHref = trackingToken
      ? "/api/orders/track/" + encodeURIComponent(trackingToken) + "/pdf"
      : "";
    host.innerHTML =
      '<div class="panel simple-confirmation">' +
      '<div class="quote-success">' +
      '<div class="ok-ring" aria-hidden="true"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg></div>' +
      "<h3>Demande envoyée</h3>" +
      "<p>Votre demande n°" +
      order.id +
      " a bien été transmise à " +
      esc(product.merchant_nom || "notre équipe") +
      ". Vous pouvez suivre son avancement et télécharger le devis.</p>" +
      '<div class="quote-summary">' +
      '<div class="row"><span>Produit</span><b>' +
      esc(product.nom) +
      "</b></div>" +
      '<div class="row"><span>Quantité</span><b>× ' +
      order.quantity +
      "</b></div>" +
      '<div class="row"><span>Prix unitaire HT</span><b>' +
      price(order.unit_price) +
      "</b></div>" +
      '<div class="row"><span>TVA (' +
      Layout.formatRate(order.tva_rate) +
      " %)</span><b>" +
      price(order.tva_amount) +
      "</b></div>" +
      '<div class="row total"><span>Total TTC</span><span>' +
      price(order.total_price) +
      "</span></div>" +
      "</div>" +
      '<div class="quote-actions">' +
      (trackingHref
        ? '<a class="btn btn-primary btn-block" href="' +
          esc(trackingHref) +
          '">Suivre ma demande</a>'
        : "") +
      (pdfHref
        ? '<a class="btn btn-ghost btn-block" href="' +
          esc(pdfHref) +
          '">Télécharger le devis PDF</a>'
        : "") +
      '<a class="btn btn-ghost btn-block" href="index.html">Retour au catalogue</a>' +
      "</div></div></div>";
  }

  function bindEvents() {
    const form = document.getElementById("simple-order-form");
    const qtyInput = document.getElementById("simple-qty");
    const errorBox = document.getElementById("simple-error");
    const submit = document.getElementById("simple-submit");

    document.querySelectorAll(".simple-thumb").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeMediaId = Number(btn.dataset.mediaId);
        updateStage();
      });
    });

    const stage = document.getElementById("simple-stage");
    if (stage) {
      stage.addEventListener("click", (event) => {
        const zoomButton = event.target.closest("[data-zoom]");
        const isStageImage = Boolean(event.target.closest("img.simple-stage-media"));
        if (!zoomButton && !isStageImage) return;
        const item = activeMedia();
        if (item) openLightbox(item.id);
      });
    }

    function refreshTotals() {
      let qty = parseInt(qtyInput.value, 10);
      if (!Number.isFinite(qty) || qty < 1) qty = 1;
      const totals = totalsFor(qty);
      const qtyEcho = document.getElementById("simple-qty-echo");
      const subtotalEl = document.getElementById("simple-subtotal");
      const tvaEl = document.getElementById("simple-tva");
      const totalEl = document.getElementById("simple-total");
      if (qtyEcho) qtyEcho.textContent = String(qty);
      if (subtotalEl) subtotalEl.textContent = price(totals.subtotal);
      if (tvaEl) tvaEl.textContent = price(totals.tvaAmount);
      if (totalEl) totalEl.textContent = price(totals.total);
    }

    if (qtyInput) qtyInput.addEventListener("input", refreshTotals);

    if (!form) return;
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (errorBox) errorBox.classList.add("hidden");
      const name = form.customer_name.value.trim();
      const email = form.customer_email.value.trim();
      const quantity = parseInt(form.quantity.value, 10);
      const message = form.message.value.trim();
      const maxQty = maxQuantity();
      const fail = (text) => {
        if (errorBox) {
          errorBox.textContent = text;
          errorBox.classList.remove("hidden");
        }
      };
      if (!name) return fail("Votre nom est requis.");
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
        return fail("Adresse e-mail invalide.");
      }
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > maxQty) {
        return fail(
          product.stock_quantity != null
            ? "Quantité invalide (1 à " + maxQty + " en stock)."
            : "Quantité invalide (1 à 1000)."
        );
      }
      const previousLabel = submit.textContent;
      submit.disabled = true;
      submit.textContent = "Envoi de la demande…";
      try {
        const order = await window.API.api("/orders/simple", {
          method: "POST",
          body: {
            product_id: product.id,
            customer_name: name,
            customer_email: email,
            quantity,
            message,
            website: form.website ? form.website.value : "",
          },
        });
        renderConfirmation(order);
        Layout.toast("Demande envoyée", "success");
      } catch (err) {
        fail(err.message || "Échec de l'envoi de la demande");
        submit.disabled = false;
        submit.textContent = previousLabel;
      }
    });
  }

  if (!productId) {
    showError("Produit introuvable", "Choisissez un produit dans le catalogue.");
    return;
  }

  window.API.api("/products/" + productId, { auth: false })
    .then((data) => {
      if (!data || data.product_type !== "simple") {
        window.location.replace("configurator.html?id=" + encodeURIComponent(productId));
        return;
      }
      product = data;
      media = Array.isArray(data.media) ? data.media : [];
      const thumbnail = media.find((item) => item.is_thumbnail) || media[0] || null;
      activeMediaId = thumbnail ? thumbnail.id : null;
      renderProduct();
    })
    .catch((err) => {
      showError("Produit indisponible", err.message || "Impossible de charger ce produit.");
    });
})();
