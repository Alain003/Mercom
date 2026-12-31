(function () {
  const content = document.getElementById("my-orders-content");
  const subtitle = document.getElementById("my-orders-sub");
  const esc = Layout.escapeHtml;
  const price = Layout.formatPrice;
  const toast = (message, type) => window.Layout.toast(message, type);
  const token = (new URLSearchParams(window.location.search).get("token") || "").trim();
  const publicMode = Boolean(token);
  const user = API.getUser();
  const state = {
    paymentMode: "simulated",
    paymentConfigured: true,
    currency: "MGA",
    expandedIds: new Set(),
    collapsedIds: new Set(),
  };

  async function loadPaymentConfig() {
    try {
      const cfg = await API.api("/payments/config", { auth: false });
      if (cfg && (cfg.mode === "stripe" || cfg.mode === "simulated")) {
        state.paymentMode = cfg.mode;
        state.paymentConfigured = cfg.checkout_available !== false;
        state.currency = cfg.currency || "MGA";
      }
    } catch (err) {
      /* mode simulé par défaut */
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

  function financialBreakdownHtml(o) {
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
      '<div class="order-breakdown">' +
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

  function paymentInfo(o) {
    const paymentStatus = o.payment_status || "unpaid";
    if (!["accepted", "completed"].includes(o.status)) return null;
    if (!["unpaid", "deposit_paid"].includes(paymentStatus)) return null;
    const due = Number(o.amount_due || 0);
    if (due <= 0) return null;
    const hasDeposit = Number(o.deposit_amount || 0) > 0;
    let kind = "balance";
    let label;
    if (hasDeposit && paymentStatus === "unpaid") {
      kind = "deposit";
      label = "Payer l'acompte (" + price(due) + ")";
    } else if (hasDeposit) {
      label = "Payer le solde (" + price(due) + ")";
    } else {
      label = "Payer le total (" + price(due) + ")";
    }
    return { kind, label, due };
  }

  function paymentActionHtml(o) {
    const info = paymentInfo(o);
    if (!info) return "";
    return (
      '<button class="btn btn-primary btn-sm pay-order-btn" type="button" data-order-id="' + o.id +
      '" data-payment-kind="' + info.kind + '" data-payment-amount="' + info.due + '">' +
      esc(info.label) + "</button>"
    );
  }

  function paymentNoteHtml(o) {
    if (!paymentInfo(o)) return "";
    const isStripe = state.paymentMode === "stripe";
    const note = !isStripe
      ? "Paiement simulé — aucun débit réel ne sera effectué."
      : state.paymentConfigured
        ? "Paiement sécurisé par Stripe — vous serez redirigé vers la page de paiement."
        : "Paiement Stripe non configuré côté serveur.";
    return '<p class="simulated-payment-note">' + esc(note) + "</p>";
  }

  function hashTargetId() {
    const hash = window.location.hash;
    return hash.startsWith("#order-") ? hash.slice("#order-".length) : "";
  }

  function isOrderOpen(o) {
    const id = String(o.id);
    if (state.expandedIds.has(id)) return true;
    if (state.collapsedIds.has(id)) return false;
    return publicMode || Boolean(paymentInfo(o)) || hashTargetId() === id;
  }

  function setOrderOpen(card, toggle, id, open) {
    if (open) {
      state.collapsedIds.delete(id);
      state.expandedIds.add(id);
    } else {
      state.expandedIds.delete(id);
      state.collapsedIds.add(id);
    }
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
    card.classList.toggle("is-open", open);
    const details = card.querySelector(".order-details");
    if (details) details.hidden = !open;
  }

  function renderOrder(o) {
    const open = isOrderOpen(o);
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
      o.product_id && o.product_type === "simple"
        ? '<a class="btn btn-ghost btn-sm" href="produit.html?id=' + o.product_id +
          '" target="_blank" rel="noopener">Voir le produit</a>'
        : o.product_id && o.share_code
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
      '<article class="order-card client-order-card' + (open ? " is-open" : "") +
      '" id="order-' + o.id + '" data-order-id="' + o.id + '">' +
      '<button class="order-summary" type="button" data-order-toggle="' + o.id +
      '" aria-expanded="' + (open ? "true" : "false") + '" aria-controls="order-details-' +
      o.id + '">' +
      '<span class="order-summary-main">' +
      '<span class="order-client">Demande n°' + o.id + " · " + esc(o.product_nom) + "</span>" +
      '<span class="order-sub">Envoyée le ' + Layout.formatDate(o.created_at) + updated +
      (o.merchant_nom ? " · Commerçant : <b>" + esc(o.merchant_nom) + "</b>" : "") +
      "</span></span>" +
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
      message +
      "</div>" +
      '<div class="order-side">' +
      '<div class="order-total">' + price(o.total_price) + "<small>Total TTC</small></div>" +
      financialBreakdownHtml(o) +
      "</div></div>" +
      reply +
      '<div class="client-order-actions">' +
      '<div class="client-order-buttons">' + paymentActionHtml(o) + pdfAction + configAction + "</div>" +
      paymentNoteHtml(o) +
      "</div></div>" +
      "</article>"
    );
  }

  let scrolledOrderHash = "";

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
    const toggle = event.target.closest("[data-order-toggle]");
    if (toggle) {
      const card = toggle.closest(".client-order-card");
      if (card) {
        const open = toggle.getAttribute("aria-expanded") !== "true";
        setOrderOpen(card, toggle, toggle.dataset.orderToggle, open);
      }
      return;
    }
    const payBtn = event.target.closest(".pay-order-btn");
    if (payBtn) {
      const orderId = payBtn.dataset.orderId;
      const kind = payBtn.dataset.paymentKind;
      const amount = Number(payBtn.dataset.paymentAmount || 0);
      const kindLabel = kind === "deposit" ? "l'acompte" : "le solde";
      const isStripe = state.paymentMode === "stripe";
      const ok = window.confirm(
        isStripe
          ? "Vous allez être redirigé vers Stripe pour payer " + kindLabel + " : " +
            price(amount) + ".\n\nConfirmer ?"
          : "Paiement simulé — aucun débit réel ne sera effectué.\n\nConfirmer le paiement de " +
            kindLabel + " : " + price(amount) + " ?"
      );
      if (!ok) return;
      const previous = payBtn.textContent;
      payBtn.disabled = true;
      payBtn.textContent = isStripe ? "Redirection vers Stripe…" : "Paiement en cours…";
      try {
        const result = publicMode
          ? await API.api("/orders/track/" + encodeURIComponent(token) + "/pay", {
              method: "POST",
              auth: false,
              body: { kind },
            })
          : await API.api("/orders/" + orderId + "/pay", {
              method: "POST",
              body: { kind },
            });
        if (result.payment && result.payment.checkout_url) {
          window.location.href = result.payment.checkout_url;
          return;
        }
        if (isStripe) {
          toast("Réponse de paiement Stripe incomplète.", "error");
          payBtn.disabled = false;
          payBtn.textContent = previous;
          return;
        }
        const reference =
          (result.payment && result.payment.reference) || result.payment_reference || "";
        toast(
          "Paiement simulé enregistré" + (reference ? " (" + reference + ")" : ""),
          "success"
        );
        if (publicMode) await loadTracked();
        else await loadMine();
      } catch (err) {
        if (err.status === 401 && !publicMode) {
          API.clearAuth();
          window.location.href = loginUrl();
          return;
        }
        toast(
          err.message || (isStripe ? "Échec du paiement Stripe" : "Échec du paiement simulé"),
          "error"
        );
        payBtn.disabled = false;
        payBtn.textContent = previous;
      }
      return;
    }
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

  function handlePaymentReturn() {
    const params = new URLSearchParams(window.location.search);
    const payment = params.get("payment");
    if (!payment) return;
    if (payment === "success") {
      toast(
        "Paiement confirmé. La commande sera mise à jour dès la validation par Stripe.",
        "success"
      );
      setTimeout(() => {
        if (publicMode) loadTracked();
        else loadMine();
      }, 2000);
    } else if (payment === "cancel") {
      toast("Paiement annulé.", "info");
    }
    params.delete("payment");
    params.delete("session_id");
    const query = params.toString();
    window.history.replaceState(
      {},
      "",
      window.location.pathname + (query ? "?" + query : "") + window.location.hash
    );
  }

  window.addEventListener("hashchange", () => scrollToOrderHash(true));

  loadPaymentConfig().then(() => {
    handlePaymentReturn();
    if (publicMode) loadTracked();
    else loadMine();
  });
})();
