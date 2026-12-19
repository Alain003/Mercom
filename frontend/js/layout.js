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
  }

  const merchantCta = document.getElementById("hero-merchant-btn");
  if (merchantCta) {
    if (user && user.role !== "merchant") {
      merchantCta.remove();
    } else if (!user) {
      merchantCta.href = "login.html?business=1&next=dashboard.html";
    }
  }

  let account = "";
  if (user) {
    const isMerchant = user.role === "merchant";
    const contact = isMerchant
      ? ""
      : '<a class="btn btn-ghost btn-sm" href="mailto:' + CONTACT_EMAIL +
        "?subject=Forma3D%20-%20Contact%20client\">Contact</a>";
    account =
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
    logout.addEventListener("click", () => {
      API.clearAuth();
      window.location.href = "index.html";
    });
  }
}

function requireAuth(roles) {
  const user = API.getUser();
  if (!user) {
    const next = encodeURIComponent(window.location.pathname.split("/").pop() + window.location.search);
    window.location.href = "login.html?next=" + next;
    return null;
  }
  if (Array.isArray(roles) && !roles.includes(user.role)) {
    window.location.href = "index.html";
    return null;
  }
  return user;
}

function safeNextUrl() {
  const params = new URLSearchParams(window.location.search);
  const next = params.get("next") || "";
  if (!next || next.startsWith("//") || next.includes("://") || next.startsWith("javascript:")) {
    return "";
  }
  return next;
}

if (typeof document !== "undefined") {
  document.addEventListener("DOMContentLoaded", renderHeader);
}

window.Layout = {
  escapeHtml,
  formatPrice,
  formatDelta,
  formatDate,
  toast,
  renderHeader,
  requireAuth,
  safeNextUrl,
};
