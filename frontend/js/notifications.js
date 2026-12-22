(function () {
  const state = {
    mounted: false,
    open: false,
    loading: false,
    items: [],
    unread: 0,
  };

  function esc(value) {
    return window.Layout ? Layout.escapeHtml(value) : String(value == null ? "" : value);
  }

  function linkFor(item) {
    const user = API.getUser();
    if (!item.order_id || !user) return "";
    if (user.role === "merchant") return "dashboard.html#order-" + item.order_id;
    return "mes-demandes.html#order-" + item.order_id;
  }

  function loginUrl() {
    const next = encodeURIComponent(
      window.location.pathname.split("/").pop() + window.location.search + window.location.hash
    );
    return "login.html?next=" + next;
  }

  function renderBadge() {
    const badge = document.getElementById("notif-badge");
    if (!badge) return;
    if (state.unread > 0) {
      badge.textContent = state.unread > 9 ? "9+" : String(state.unread);
      badge.classList.remove("hidden");
    } else {
      badge.textContent = "0";
      badge.classList.add("hidden");
    }
  }

  function renderPanel() {
    const panel = document.getElementById("notif-panel");
    if (!panel) return;
    let items = "";
    if (state.loading) {
      items = '<div class="notif-empty">Chargement…</div>';
    } else if (!state.items.length) {
      items = '<div class="notif-empty">Aucune notification.</div>';
    } else {
      items = state.items
        .map((item) => {
          const href = linkFor(item);
          const tag = href ? "a" : "div";
          return (
            "<" + tag + ' class="notif-item' + (item.read_at ? "" : " unread") + '"' +
            (href ? ' href="' + esc(href) + '" data-notif-id="' + item.id + '"' : "") +
            ">" +
            '<div class="notif-title">' + esc(item.title) + "</div>" +
            (item.body ? '<div class="notif-body">' + esc(item.body) + "</div>" : "") +
            '<div class="notif-date">' + esc(Layout.formatDate(item.created_at)) + "</div>" +
            "</" + tag + ">"
          );
        })
        .join("");
    }
    panel.innerHTML =
      '<div class="notif-panel-head"><b>Notifications</b>' +
      '<button class="notif-read-all" id="notif-read-all" type="button">Tout marquer lu</button></div>' +
      '<div class="notif-list">' + items + "</div>";
    const readAll = document.getElementById("notif-read-all");
    if (readAll) readAll.addEventListener("click", markAllRead);
  }

  async function refresh() {
    if (!API.getToken()) return;
    state.loading = true;
    if (state.open) renderPanel();
    try {
      const data = await API.api("/notifications");
      state.items = Array.isArray(data.items) ? data.items : [];
      state.unread = Number(data.unread_count || 0);
    } catch (err) {
      state.items = [];
      state.unread = 0;
    } finally {
      state.loading = false;
      renderBadge();
      if (state.open) renderPanel();
    }
  }

  async function markAllRead(event) {
    if (event) event.stopPropagation();
    try {
      await API.api("/notifications/read-all", { method: "POST" });
      state.unread = 0;
      state.items = state.items.map((item) => ({ ...item, read_at: item.read_at || "read" }));
      renderBadge();
      renderPanel();
    } catch (err) {
      if (err.status === 401) window.location.href = loginUrl();
    }
  }

  function setOpen(open) {
    state.open = open;
    const panel = document.getElementById("notif-panel");
    const toggle = document.getElementById("notif-toggle");
    if (panel) panel.classList.toggle("hidden", !open);
    if (toggle) toggle.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) {
      refresh();
      renderPanel();
    }
  }

  function mount() {
    const root = document.getElementById("notif-root");
    const toggle = document.getElementById("notif-toggle");
    if (!root || !toggle || root.dataset.mounted === "1") return;
    root.dataset.mounted = "1";
    state.mounted = true;

    toggle.addEventListener("click", (event) => {
      event.stopPropagation();
      setOpen(!state.open);
    });
    document.addEventListener("click", (event) => {
      if (state.open && !root.contains(event.target)) setOpen(false);
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && state.open) setOpen(false);
    });
    document.getElementById("notif-panel").addEventListener("click", async (event) => {
      const item = event.target.closest(".notif-item");
      if (!item) return;
      event.stopPropagation();
      const href = item.getAttribute("href");
      const id = Number(item.dataset.notifId);
      if (!href) return;
      event.preventDefault();
      if (id) {
        try {
          const data = await API.api("/notifications/" + id + "/read", { method: "PATCH" });
          state.unread = Number(data.unread_count || 0);
          state.items = state.items.map((entry) =>
            entry.id === id ? { ...entry, read_at: "read" } : entry
          );
          renderBadge();
        } catch (err) {
          if (err.status === 401) {
            window.location.href = loginUrl();
            return;
          }
        }
      }
      const targetUrl = new URL(href, window.location.href);
      if (targetUrl.href === window.location.href) {
        setOpen(false);
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      } else {
        window.location.href = href;
      }
    });

    refresh();
    setInterval(() => {
      if (!document.hidden) refresh();
    }, 60000);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) refresh();
    });
  }

  window.Notifications = { mount, refresh };
})();
