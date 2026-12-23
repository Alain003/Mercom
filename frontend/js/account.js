(function () {
  const page = document.body.dataset.page;
  const esc = Layout.escapeHtml;

  function showBox(node, message, visible = true) {
    if (!node) return;
    if (message) node.textContent = message;
    node.classList.toggle("hidden", !visible);
  }

  async function logout() {
    try {
      await API.api("/auth/logout", { method: "POST", auth: false });
    } catch (err) {
      /* session locale effacée dans tous les cas */
    }
    API.clearAuth();
    window.location.href = "index.html";
  }

  if (page === "forgot") {
    const form = document.getElementById("forgot-form");
    const errorBox = document.getElementById("forgot-error");
    const successBox = document.getElementById("forgot-success");
    const submit = document.getElementById("forgot-submit");
    if (form) {
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        showBox(errorBox, "", false);
        showBox(successBox, "", false);
        const email = form.email.value.trim();
        if (!email) {
          showBox(errorBox, "Renseignez votre adresse e-mail.");
          return;
        }
        submit.disabled = true;
        const label = submit.textContent;
        submit.textContent = "Envoi…";
        try {
          const data = await API.api("/auth/forgot-password", {
            method: "POST",
            body: { email },
            auth: false,
          });
          showBox(
            successBox,
            data.message ||
              "Si un compte existe avec cette adresse, un e-mail de réinitialisation a été envoyé."
          );
          form.reset();
        } catch (err) {
          showBox(errorBox, err.message);
        } finally {
          submit.disabled = false;
          submit.textContent = label;
        }
      });
    }
    return;
  }

  if (page === "reset") {
    const form = document.getElementById("reset-form");
    const errorBox = document.getElementById("reset-error");
    const successBox = document.getElementById("reset-success");
    const submit = document.getElementById("reset-submit");
    const token = (new URLSearchParams(window.location.search).get("token") || "").trim();
    if (!token) {
      showBox(errorBox, "Lien de réinitialisation invalide ou incomplet.");
      if (submit) submit.disabled = true;
    }
    if (form) {
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        showBox(errorBox, "", false);
        showBox(successBox, "", false);
        const password = form.password.value;
        const confirm = form.confirm.value;
        if (password.length < 8) {
          showBox(errorBox, "Le mot de passe doit contenir au moins 8 caractères.");
          return;
        }
        if (password !== confirm) {
          showBox(errorBox, "Les deux mots de passe ne correspondent pas.");
          return;
        }
        submit.disabled = true;
        const label = submit.textContent;
        submit.textContent = "Réinitialisation…";
        try {
          await API.api("/auth/reset-password", {
            method: "POST",
            body: { token, password },
            auth: false,
          });
          showBox(successBox, "Mot de passe mis à jour. Redirection vers la connexion…");
          form.reset();
          setTimeout(() => {
            window.location.href = "login.html?reset=1";
          }, 1200);
        } catch (err) {
          showBox(errorBox, err.message);
          submit.disabled = false;
          submit.textContent = label;
        }
      });
    }
    return;
  }

  if (page === "account") {
    const user = API.getUser();
    if (!user) {
      window.location.href = "login.html?next=compte.html";
      return;
    }
    const info = document.getElementById("account-info");
    if (info) {
      info.innerHTML =
        '<div class="account-row"><span>Nom</span><b>' + esc(user.nom) + "</b></div>" +
        '<div class="account-row"><span>E-mail</span><b>' + esc(user.email) + "</b></div>" +
        '<div class="account-row"><span>Type de compte</span><b>' +
        (user.role === "merchant" ? "Commerçant" : "Client") +
        "</b></div>";
    }
    const ordersLink = document.getElementById("account-orders-link");
    if (ordersLink && user.role === "merchant") {
      ordersLink.href = "dashboard.html";
      ordersLink.textContent = "Espace commerçant";
    }
    const logoutBtn = document.getElementById("account-logout-btn");
    if (logoutBtn) logoutBtn.addEventListener("click", logout);

    const form = document.getElementById("account-password-form");
    const errorBox = document.getElementById("account-error");
    const successBox = document.getElementById("account-success");
    const submit = document.getElementById("account-submit");
    if (form) {
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        showBox(errorBox, "", false);
        showBox(successBox, "", false);
        const currentPassword = form.current_password.value;
        const newPassword = form.new_password.value;
        const confirm = form.confirm.value;
        if (!currentPassword) {
          showBox(errorBox, "Renseignez votre mot de passe actuel.");
          return;
        }
        if (newPassword.length < 8) {
          showBox(errorBox, "Le nouveau mot de passe doit contenir au moins 8 caractères.");
          return;
        }
        if (newPassword !== confirm) {
          showBox(errorBox, "Les deux mots de passe ne correspondent pas.");
          return;
        }
        submit.disabled = true;
        const label = submit.textContent;
        submit.textContent = "Mise à jour…";
        try {
          const data = await API.api("/auth/change-password", {
            method: "POST",
            body: { current_password: currentPassword, new_password: newPassword },
          });
          if (data.user) API.setUser(data.user);
          form.reset();
          showBox(successBox, "Mot de passe mis à jour.");
        } catch (err) {
          if (err.status === 401) {
            API.clearAuth();
            window.location.href = "login.html?next=compte.html";
            return;
          }
          showBox(errorBox, err.message);
        } finally {
          submit.disabled = false;
          submit.textContent = label;
        }
      });
    }
  }
})();
