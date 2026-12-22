(function () {
  const content = document.getElementById("my-orders-content");
  const subtitle = document.getElementById("my-orders-sub");
  const esc = Layout.escapeHtml;
  const price = Layout.formatPrice;
  const token = (new URLSearchParams(window.location.search).get("token") || "").trim();
  const publicMode = Boolean(token);
  const user = API.getUser();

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

  function loginUrl() {
    const next = encodeURIComponent(
      "mes-demandes.html" + window.location.search + window.location.hash
    );
    return "login.html?next=" + next;
  }

  if (!publicMode && !user) {
    window.location.href = loginUrl();
    return;
  }

  function loading(message) {
    content.innerHTML =
      '<div class="panel"><div class="page-loading"><div class="spinner"></div><span>' +
      esc(message) + "</span></div></div>";
  }

  function showError(message) {
    content.innerHTML =
      '<div class="panel"><div class="empty-state"><strong>Impossible de charger les demandes</strong>' +
      esc(message) +
      '<div style="margin-top:14px"><a class="btn btn-primary" href="index.html">Retour au catalogue</a></div>' +
      "</div></div>";
  }

  function selectionChipsHtml(entries) {
    if (!Array.isArray(entries) || !entries.length) return "";
    const chips = entries
      .map((entry) => {
        if (entry.slot_type === "image" && entry.url) {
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

  function renderOrder(o) {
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
    const pdfAction = publicMode
      ? '<a class="btn btn-primary btn-sm" href="' + esc(o.pdf_url) + '">Télécharger le devis PDF</a>'
      : '<button class="btn btn-primary btn-sm client-pdf-btn" type="button" data-order-id="' +
        o.id + '">Télécharger le devis PDF</button>';
    const configAction =
      o.product_id && o.share_code
        ? '<a class="btn btn-ghost btn-sm" href="configurator.html?id=' + o.product_id +
          "&share=" + encodeURIComponent(o.share_code) +
          '" target="_blank" rel="noopener">Voir la configuration</a>'
        : "";
    const reply = o.merchant_reply
      ? '<div class="order-reply"><div class="order-reply-head">Réponse du commerçant</div>' +
        '<div class="order-reply-body">' + esc(o.merchant_reply) + "</div></div>"
      : "";
    const message = o.message
      ? '<div class="order-message">' + esc(o.message) + "</div>"
      : "";
    return (
      '<article class="order-card client-order-card" id="order-' + o.id + '" data-order-id="' + o.id + '">' +
      '<div class="order-head"><div>' +
      '<div class="order-client">Demande n°' + o.id + " · " + esc(o.product_nom) + "</div>" +
      '<div class="order-sub">Envoyée le ' + Layout.formatDate(o.created_at) + updated +
      (o.merchant_nom ? " · Commerçant : <b>" + esc(o.merchant_nom) + "</b>" : "") +
      "</div></div>" +
      '<span class="badge ' + (STATUS_BADGES[o.status] || "") + '">' +
      (STATUS_LABELS[o.status] || o.status) + "</span></div>" +
      '<div class="order-body"><div>' +
      preview +
      '<div class="product-meta"><span>Quantité : <b>' + o.quantity + "</b></span><span>·</span>" +
      "<span>Prix unitaire : <b>" + price(o.unit_price) + "</b></span></div>" +
      selectionChipsHtml(o.selections) +
      message +
      "</div>" +
      '<div class="order-side">' +
      '<div class="order-total">' + price(o.total_price) + "<small>Total estimé</small></div>" +
      "</div></div>" +
      reply +
      '<div class="client-order-actions">' + pdfAction + configAction + "</div>" +
      "</article>"
    );
  }

  function scrollToOrderHash() {
    const hash = window.location.hash;
    if (!hash.startsWith("#order-")) return;
    const target = document.getElementById(hash.slice(1));
    if (target) setTimeout(() => target.scrollIntoView({ behavior: "smooth", block: "center" }), 50);
  }

  function renderList(orders) {
    if (!orders.length) {
      content.innerHTML =
        '<div class="panel"><div class="empty-state"><strong>Aucune demande de devis</strong>' +
        "Vos demandes envoyées depuis le configurateur apparaîtront ici." +
        '<div style="margin-top:14px"><a class="btn btn-primary" href="index.html">Découvrir le catalogue</a></div>' +
        "</div></div>";
      return;
    }
    content.innerHTML = '<div class="client-orders">' + orders.map(renderOrder).join("") + "</div>";
    scrollToOrderHash();
  }

  async function loadMine() {
    loading("Chargement de vos demandes…");
    try {
      const orders = await API.api("/orders/mine");
      renderList(Array.isArray(orders) ? orders : []);
    } catch (err) {
      if (err.status === 401) {
        API.clearAuth();
        window.location.href = loginUrl();
        return;
      }
      showError(err.message || "Erreur inconnue");
    }
  }

  async function loadTracked() {
    loading("Chargement de la demande…");
    try {
      const order = await API.api("/orders/track/" + encodeURIComponent(token), { auth: false });
      subtitle.textContent =
        "Lien de suivi sécurisé de la demande n°" + order.id +
        ". Conservez ce lien pour consulter les réponses du commerçant.";
      renderList([order]);
    } catch (err) {
      showError(err.message || "Lien de suivi invalide ou expiré.");
    }
  }

  content.addEventListener("click", async (event) => {
    const btn = event.target.closest(".client-pdf-btn");
    if (!btn) return;
    const previous = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Préparation du PDF…";
    try {
      await API.download(
        "/orders/" + btn.dataset.orderId + "/pdf",
        "devis-F3D-" + btn.dataset.orderId + ".pdf"
      );
    } catch (err) {
      if (err.status === 401) {
        API.clearAuth();
        window.location.href = loginUrl();
        return;
      }
      toast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = previous;
    }
  });

  window.addEventListener("hashchange", scrollToOrderHash);

  if (publicMode) {
    loadTracked();
  } else {
    loadMine();
  }
})();
