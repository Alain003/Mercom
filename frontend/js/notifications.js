(function () {
  const state = {
    mounted: false,
    open: false,
    loading: false,
    items: [],
    unread: 0,
    source: null,
    pollTimer: null,
    reconnectTimer: null,
    streamSynced: false,
    push: {
      supported: false,
      enabled: false,
      simulated: false,
      publicKey: "",
      subscription: null,
      busy: false,
      message: "",
    },
    swRegistration: null,
  };

  function pushSupported() {
    return (
      typeof navigator !== "undefined" &&
      "serviceWorker" in navigator &&
      "PushManager" in window &&
      "Notification" in window
    );
  }

  function urlBase64ToUint8Array(base64String) {
    const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
    const raw = atob(base64);
    const output = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
    return output;
  }

  async function registerServiceWorker() {
    if (state.swRegistration) return state.swRegistration;
    let lastError = null;
    for (const url of ["/sw.js", "/public/sw.js"]) {
      try {
        const reg = await navigator.serviceWorker.register(url);
        state.swRegistration = reg;
        return reg;
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError || new Error("Service worker indisponible");
  }

  async function refreshPush() {
    state.push.supported = pushSupported();
    if (!state.push.supported || !API.getUser()) {
      state.push.subscription = null;
      return;
    }
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      state.push.subscription = reg ? await reg.pushManager.getSubscription() : null;
    } catch (err) {
      state.push.subscription = null;
    }
  }

  async function enablePush() {
    const push = state.push;
    if (push.busy) return;
    push.busy = true;
    push.message = "";
    if (state.open) renderPanel();
    try {
      if (!push.supported) {
        push.message = "Notifications push non prises en charge par ce navigateur.";
        return;
      }
      const cfg = await API.api("/push/config", { auth: false });
      push.enabled = Boolean(cfg.enabled);
      push.simulated = Boolean(cfg.simulated);
      push.publicKey = cfg.public_key || "";
      if (!push.enabled || !push.publicKey) {
        push.message = "Notifications push simulées côté serveur (clés VAPID non configurées).";
        return;
      }
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        push.message = "Autorisation de notifications refusée.";
        return;
      }
      const reg = await registerServiceWorker();
      await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(push.publicKey),
        });
      }
      await API.api("/push/subscribe", { method: "POST", body: sub.toJSON() });
      push.subscription = sub;
      push.message = "Notifications push activées sur cet appareil.";
      if (window.Layout && typeof Layout.toast === "function") {
        Layout.toast("Notifications push activées", "success");
      }
    } catch (err) {
      push.message = (err && err.message) || "Impossible d'activer les notifications push.";
    } finally {
      push.busy = false;
      if (state.open) renderPanel();
    }
  }

  async function disablePush() {
    const push = state.push;
    if (push.busy) return;
    push.busy = true;
    push.message = "";
    if (state.open) renderPanel();
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = push.subscription || (reg ? await reg.pushManager.getSubscription() : null);
      if (sub) {
        const endpoint = sub.endpoint;
        try {
          await API.api("/push/subscribe", { method: "DELETE", body: { endpoint } });
        } catch (err) {
          if (err.status !== 404) throw err;
        }
        await sub.unsubscribe();
      }
      push.subscription = null;
      push.message = "Notifications push désactivées sur cet appareil.";
    } catch (err) {
      push.message = (err && err.message) || "Impossible de désactiver les notifications push.";
    } finally {
      push.busy = false;
      if (state.open) renderPanel();
    }
  }

  function renderPushControls() {
    if (!API.getUser()) return "";
    const push = state.push;
    if (!push.supported) {
      return (
        '<div class="notif-push">' +
        '<div class="notif-push-head"><b>Notifications push</b>' +
        '<span class="notif-push-state">Non prises en charge</span></div></div>'
      );
    }
    const stateText = push.busy
      ? "Traitement…"
      : push.subscription
        ? "Activées sur cet appareil"
        : "Désactivées sur cet appareil";
    const action = push.subscription
      ? '<button class="btn btn-ghost btn-sm notif-push-btn" id="push-disable-btn" type="button"' +
        (push.busy ? " disabled" : "") +
        ">Désactiver sur cet appareil</button>"
      : '<button class="btn btn-ghost btn-sm notif-push-btn" id="push-enable-btn" type="button"' +
        (push.busy ? " disabled" : "") +
        ">Activer les notifications push</button>";
    return (
      '<div class="notif-push">' +
      '<div class="notif-push-head"><b>Notifications push</b>' +
      '<span class="notif-push-state">' + esc(stateText) + "</span></div>" +
      action +
      (push.message ? '<div class="notif-push-hint">' + esc(push.message) + "</div>" : "") +
      "</div>"
    );
  }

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
      '<div class="notif-list">' + items + "</div>" +
      renderPushControls();
    const readAll = document.getElementById("notif-read-all");
    if (readAll) readAll.addEventListener("click", markAllRead);
    const enableBtn = document.getElementById("push-enable-btn");
    if (enableBtn) enableBtn.addEventListener("click", enablePush);
    const disableBtn = document.getElementById("push-disable-btn");
    if (disableBtn) disableBtn.addEventListener("click", disablePush);
  }

  async function refresh() {
    if (!API.getUser()) return;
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
      state.push.supported = pushSupported();
      refresh();
      renderPanel();
      refreshPush().then(() => {
        if (state.open) renderPanel();
      });
    }
  }

  function applySnapshot(data) {
    state.items = Array.isArray(data.items) ? data.items : [];
    state.unread = Number(data.unread_count || 0);
    renderBadge();
    if (state.open) renderPanel();
  }

  function onLiveNotification(item) {
    if (!item || !item.id) return;
    const exists = state.items.some((entry) => entry.id === item.id);
    if (!exists) {
      state.items = [item, ...state.items].slice(0, 30);
      if (!item.read_at) state.unread = Number(state.unread || 0) + 1;
    }
    renderBadge();
    if (state.open) renderPanel();
    if (!exists && window.Layout && typeof Layout.toast === "function") {
      Layout.toast(item.title || "Nouvelle notification", "info");
    }
    if (!exists) {
      window.dispatchEvent(new CustomEvent("notifications:new", { detail: item }));
    }
  }

  function startPolling() {
    if (state.pollTimer) return;
    state.pollTimer = setInterval(() => {
      if (!document.hidden) refresh();
    }, 60000);
  }

  function stopPolling() {
    if (!state.pollTimer) return;
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }

  function disconnectStream() {
    if (!state.source) return;
    const source = state.source;
    state.source = null;
    try {
      source.close();
    } catch (err) {
      /* ignore */
    }
  }

  function scheduleReconnect() {
    if (state.reconnectTimer) return;
    state.reconnectTimer = setTimeout(() => {
      state.reconnectTimer = null;
      connectStream();
    }, 15000);
  }

  function connectStream() {
    if (!API.getUser()) {
      startPolling();
      return;
    }
    if (typeof window.EventSource !== "function") {
      startPolling();
      return;
    }
    disconnectStream();
    let source;
    try {
      source = new EventSource("/api/notifications/stream");
    } catch (err) {
      startPolling();
      scheduleReconnect();
      return;
    }
    state.source = source;
    const handleSynced = (data) => {
      if (state.source !== source) return;
      state.streamSynced = true;
      stopPolling();
      applySnapshot(data);
    };
    source.addEventListener("open", () => {
      if (state.source === source) stopPolling();
    });
    source.addEventListener("sync", (event) => {
      try {
        handleSynced(JSON.parse(event.data));
      } catch (err) {
        /* snapshot invalide ignoré */
      }
    });
    source.addEventListener("notification", (event) => {
      if (state.source !== source) return;
      try {
        onLiveNotification(JSON.parse(event.data));
      } catch (err) {
        /* notification invalide ignorée */
      }
    });
    source.addEventListener("error", () => {
      if (state.source !== source) return;
      disconnectStream();
      state.streamSynced = false;
      startPolling();
      scheduleReconnect();
    });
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
    connectStream();
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) refresh();
    });
  }

  window.Notifications = { mount, refresh, enablePush, disablePush };
})();
