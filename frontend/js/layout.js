const CONTACT_EMAIL = "alainwii4755@gmail.com";

function escapeHtml(value) {
  return String(value == null ? "" : value).replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[ch]);
}

function formatPrice(value) {
  const num = Number(value || 0);
  return new Intl.NumberFormat("fr-FR", {
    style: "currency",
    currency: "MGA",
  }).format(num);
}

function formatDelta(value) {
  const num = Number(value || 0);
  if (!num) return "Inclus";
  return "+" + formatPrice(num);
}

const PAYMENT_STATUS_LABELS = {
  unpaid: "Non payé",
  deposit_paid: "Acompte réglé",
  paid: "Payé",
  refunded: "Remboursé",
};

const PAYMENT_STATUS_BADGES = {
  unpaid: "badge-payment-unpaid",
  deposit_paid: "badge-payment-deposit",
  paid: "badge-payment-paid",
  refunded: "badge-payment-refunded",
};

function paymentStatusLabel(status) {
  return PAYMENT_STATUS_LABELS[status] || status || "Non payé";
}

function formatRate(value) {
  const num = Number(value || 0);
  return Number.isInteger(num) ? String(num) : String(Math.round(num * 100) / 100);
}

function formatDate(value) {
  if (!value) return "";
  const iso = String(value).includes("T") ? value : String(value).replace(" ", "T") + "Z";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat("fr-FR", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function toast(message, type = "info") {
  let root = document.getElementById("toast-root");
  if (!root) {
    root = document.createElement("div");
    root.id = "toast-root";
    document.body.appendChild(root);
  }
  const node = document.createElement("div");
  node.className = "toast " + type;
  node.textContent = message;
  root.appendChild(node);
  setTimeout(() => {
    node.classList.add("out");
    setTimeout(() => node.remove(), 220);
  }, 3600);
}

function renderHeader() {
  const host = document.getElementById("app-header");
  if (!host) return;
  const user = API.getUser();
  const page = document.body.dataset.page || "";

  const link = (href, label, key) =>
    '<a class="nav-link' + (page === key ? " active" : "") + '" href="' + href + '">' + label + "</a>";

  let nav = link("index.html", "Catalogue", "catalog");
  if (user && user.role === "merchant") {
    nav += link("dashboard.html", "Espace commerçant", "dashboard");
  } else if (user && user.role === "customer") {
    nav += link("mes-demandes.html", "Mes demandes", "my-orders");
  }

  const merchantCta = document.getElementById("hero-merchant-btn");
  if (merchantCta) {
    if (user && user.role !== "merchant") {
      merchantCta.remove();
    } else if (!user) {
      merchantCta.href = "login.html?business=1&next=dashboard.html";
    }
  }

  let account;
  if (user) {
    const isMerchant = user.role === "merchant";
    const contact = isMerchant
      ? ""
      : '<a class="btn btn-ghost btn-sm" href="mailto:' + CONTACT_EMAIL +
        "?subject=Forma3D%20-%20Contact%20client\">Contact</a>";
    const notifications =
      '<div class="notif" id="notif-root">' +
      '<button class="notif-toggle" id="notif-toggle" type="button" aria-label="Notifications" aria-expanded="false">' +
      '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg>' +
      '<span class="notif-badge hidden" id="notif-badge">0</span></button>' +
      '<div class="notif-panel hidden" id="notif-panel"></div></div>';
    account =
      notifications +
      '<a class="btn btn-ghost btn-sm" href="compte.html">Mon compte</a>' +
      '<span class="user-chip"><span class="user-name">' + escapeHtml(user.nom) + "</span>" +
      '<span class="role-badge role-' + escapeHtml(user.role) + '">' +
      (isMerchant ? "Commerçant" : "Client") +
      "</span></span>" +
      contact +
      '<button class="btn btn-ghost btn-sm" id="logout-btn" type="button">Déconnexion</button>';
  } else {
    account =
      '<a class="btn btn-ghost btn-sm" href="login.html">Connexion</a>' +
      '<a class="btn btn-primary btn-sm" href="register.html">Inscription</a>';
  }

  host.innerHTML =
    '<header class="topbar"><div class="topbar-inner">' +
    '<a class="brand" href="index.html"><span class="brand-mark">F3</span><span class="brand-text">Forma<b>3D</b></span></a>' +
    '<nav class="nav">' + nav + "</nav>" +
    '<div class="topbar-account">' + account + "</div>" +
    "</div></header>";

  const logout = document.getElementById("logout-btn");
  if (logout) {
    logout.addEventListener("click", async () => {
      logout.disabled = true;
      try {
        await API.api("/auth/logout", { method: "POST", auth: false });
      } catch (err) {
        /* la session locale est tout de même effacée */
      }
      API.clearAuth();
      window.location.href = "index.html";
    });
  }

  if (user && window.Notifications && typeof window.Notifications.mount === "function") {
    window.Notifications.mount();
  }
}

function requireAuth(roles) {
  const user = API.getUser();
  if (!user) {
    const next = encodeURIComponent(
      window.location.pathname.split("/").pop() + window.location.search + window.location.hash
    );
    window.location.href = "login.html?next=" + next;
    return null;
  }
  if (Array.isArray(roles) && !roles.includes(user.role)) {
    window.location.href = "index.html";
    return null;
  }
  return user;
}

function sanitizeNextUrl(value) {
  const raw = String(value || "").trim();
  if (!raw || raw.length > 512) return "";
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(raw)) return "";
  if (raw.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(raw)) return "";
  try {
    const url = new URL(raw, window.location.href);
    if (url.origin !== window.location.origin) return "";
    return raw;
  } catch (err) {
    return "";
  }
}

function safeNextUrl() {
  const params = new URLSearchParams(window.location.search);
  return sanitizeNextUrl(params.get("next") || "");
}

if (typeof document !== "undefined") {
  document.addEventListener("DOMContentLoaded", renderHeader);
}

window.Layout = {
  escapeHtml,
  formatPrice,
  formatDelta,
  formatDate,
  formatRate,
  PAYMENT_STATUS_LABELS,
  PAYMENT_STATUS_BADGES,
  paymentStatusLabel,
  toast,
  renderHeader,
  requireAuth,
  sanitizeNextUrl,
  safeNextUrl,
};
