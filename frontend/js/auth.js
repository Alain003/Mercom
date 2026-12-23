(function () {
  const page = document.body.dataset.page;
  const GOOGLE_NEXT_KEY = "forma3d_google_next";

  function showError(node, message) {
    if (!node) return;
    node.textContent = message;
    node.classList.remove("hidden");
  }

  function redirectAfterAuth(user, nextOverride) {
    const next =
      window.Layout.sanitizeNextUrl(nextOverride || "") || window.Layout.safeNextUrl();
    if (next) {
      window.location.href = next;
      return;
    }
    window.location.href = user.role === "merchant" ? "dashboard.html" : "index.html";
  }

  function rememberGoogleNext() {
    try {
      const next = window.Layout.safeNextUrl();
      if (next) sessionStorage.setItem(GOOGLE_NEXT_KEY, next);
      else sessionStorage.removeItem(GOOGLE_NEXT_KEY);
    } catch (err) {
      /* stockage indisponible */
    }
  }

  function takeGoogleNext() {
    try {
      const next = sessionStorage.getItem(GOOGLE_NEXT_KEY) || "";
      sessionStorage.removeItem(GOOGLE_NEXT_KEY);
      return window.Layout.sanitizeNextUrl(next);
    } catch (err) {
      return "";
    }
  }

  const GOOGLE_ERROR_MESSAGES = {
    config: "La connexion Google n'est pas disponible pour le moment.",
    access_denied: "Connexion Google annulée.",
    state: "La session de connexion Google a expiré. Réessayez.",
    exchange: "Impossible de valider la connexion Google. Réessayez.",
    email: "Impossible d'utiliser cette adresse e-mail Google (absente ou non vérifiée).",
    merchant_account:
      "Cette adresse e-mail est liée à un compte commerçant. Connectez-vous avec votre mot de passe.",
    google: "La connexion Google a échoué. Réessayez.",
  };

  function showGoogleError(errorBox) {
    const params = new URLSearchParams(window.location.search);
    const code = params.get("google_error");
    if (!code) return;
    params.delete("google_error");
    const query = params.toString();
    const url = window.location.pathname + (query ? "?" + query : "") + window.location.hash;
    window.history.replaceState(null, "", url);
    showError(errorBox, GOOGLE_ERROR_MESSAGES[code] || GOOGLE_ERROR_MESSAGES.google);
  }

  async function completeGoogleLogin(errorBox) {
    const params = new URLSearchParams(window.location.search);
    if (!params.has("google")) return false;
    params.delete("google");
    const query = params.toString();
    window.history.replaceState(
      null,
      "",
      window.location.pathname + (query ? "?" + query : "") + window.location.hash
    );
    errorBox.classList.add("hidden");
    try {
      const user = await API.api("/auth/me", { auth: false });
      API.setUser(user);
      redirectAfterAuth(user, takeGoogleNext());
      return true;
    } catch (err) {
      API.clearAuth();
      showError(errorBox, "La connexion Google a échoué. Réessayez.");
      return false;
    }
  }

  async function initGoogleAuth() {
    const btn = document.getElementById("google-btn");
    const hint = document.getElementById("google-hint");
    if (!btn) return;
    btn.addEventListener("click", rememberGoogleNext);
    let enabled = false;
    try {
      const data = await API.api("/auth/providers", { auth: false });
      enabled = Boolean(data && data.google);
    } catch (err) {
      enabled = false;
    }
    if (enabled) {
      if (hint && page === "register") {
        hint.textContent = "La connexion Google crée un compte client.";
        hint.classList.remove("hidden");
      }
      return;
    }
    btn.classList.add("disabled");
    btn.removeAttribute("href");
    btn.setAttribute("aria-disabled", "true");
    btn.setAttribute("tabindex", "-1");
    if (hint) {
      hint.textContent = "Connexion Google non configurée.";
      hint.classList.remove("hidden");
    }
  }

  if (page === "login") {
    const form = document.getElementById("login-form");
    const errorBox = document.getElementById("login-error");
    const submit = document.getElementById("login-submit");
    const params = new URLSearchParams(window.location.search);
    const businessCard = document.getElementById("business-card");
    if (
      businessCard &&
      (params.get("business") === "1" || (params.get("next") || "").includes("dashboard.html"))
    ) {
      businessCard.classList.remove("hidden");
    }
    showGoogleError(errorBox);
    completeGoogleLogin(errorBox);
    initGoogleAuth();
    const successBox = document.getElementById("login-success");
    if (successBox && params.get("reset") === "1") {
      successBox.textContent = "Votre mot de passe a été mis à jour. Connectez-vous.";
      successBox.classList.remove("hidden");
    }
    if (form) {
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        errorBox.classList.add("hidden");
        const email = form.email.value.trim();
        const password = form.password.value;
        if (!email || !password) {
          showError(errorBox, "Renseignez votre e-mail et votre mot de passe.");
          return;
        }
        submit.disabled = true;
        submit.textContent = "Connexion…";
        try {
          const data = await API.api("/auth/login", {
            method: "POST",
            body: { email, password },
            auth: false,
          });
          API.setUser(data.user);
          redirectAfterAuth(data.user);
        } catch (err) {
          showError(errorBox, err.message);
          submit.disabled = false;
          submit.textContent = "Se connecter";
        }
      });
    }
  }

  if (page === "register") {
    const form = document.getElementById("register-form");
    const errorBox = document.getElementById("register-error");
    const submit = document.getElementById("register-submit");
    initGoogleAuth();
    if (form) {
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        errorBox.classList.add("hidden");
        const nom = form.nom.value.trim();
        const email = form.email.value.trim();
        const password = form.password.value;
        if (!nom || !email) {
          showError(errorBox, "Renseignez votre nom et votre e-mail.");
          return;
        }
        if (password.length < 8) {
          showError(errorBox, "Le mot de passe doit contenir au moins 8 caractères.");
          return;
        }
        submit.disabled = true;
        submit.textContent = "Création du compte…";
        try {
          const data = await API.api("/auth/register", {
            method: "POST",
            body: { nom, email, password, role: "customer" },
            auth: false,
          });
          API.setUser(data.user);
          redirectAfterAuth(data.user);
        } catch (err) {
          showError(errorBox, err.message);
          submit.disabled = false;
          submit.textContent = "Créer mon compte";
        }
      });
    }
  }
})();
