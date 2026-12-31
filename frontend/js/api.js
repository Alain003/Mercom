const USER_KEY = "forma3d_user";

function getUser() {
  try {
    return JSON.parse(localStorage.getItem(USER_KEY) || "null");
  } catch (err) {
    return null;
  }
}

function setUser(user) {
  if (user) localStorage.setItem(USER_KEY, JSON.stringify(user));
  else localStorage.removeItem(USER_KEY);
}

function clearAuth() {
  localStorage.removeItem(USER_KEY);
}

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

function extractDetail(data) {
  if (!data) return null;
  if (typeof data === "string") return data;
  if (typeof data.detail === "string") return data.detail;
  if (Array.isArray(data.detail)) {
    return data.detail
      .map((item) => {
        const loc = Array.isArray(item.loc) ? item.loc[item.loc.length - 1] : "";
        return [loc, item.msg].filter(Boolean).join(" : ");
      })
      .join(" | ");
  }
  return null;
}

async function api(path, options = {}) {
  const { method = "GET", body, formData, auth = true, signal } = options;
  const headers = {};

  let payload;
  if (formData) {
    payload = formData;
  } else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }

  let response;
  let text;
  try {
    response = await fetch("/api" + path, {
      method,
      headers,
      body: payload,
      credentials: "same-origin",
      signal,
    });
    text = await response.text();
  } catch (err) {
    if (err && err.name === "AbortError") throw err;
    throw new ApiError("Impossible de joindre le serveur", 0);
  }

  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch (err) {
      data = text;
    }
  }

  if (!response.ok) {
    if (response.status === 401 && auth && getUser()) clearAuth();
    throw new ApiError(extractDetail(data) || "Erreur " + response.status, response.status);
  }
  return data;
}

function filenameFromHeader(header, fallback) {
  if (!header) return fallback;
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (utf8) {
    try {
      return decodeURIComponent(utf8[1].trim().replace(/^"|"$/g, ""));
    } catch (err) {
      return fallback;
    }
  }
  const basic = /filename="?([^";]+)"?/i.exec(header);
  return basic ? basic[1].trim() : fallback;
}

async function download(path, fallbackName = "telechargement") {
  let response;
  try {
    response = await fetch("/api" + path, { credentials: "same-origin" });
  } catch (err) {
    throw new ApiError("Impossible de joindre le serveur", 0);
  }

  if (!response.ok) {
    if (response.status === 401 && getUser()) clearAuth();
    const text = await response.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch (err) {
        data = text;
      }
    }
    throw new ApiError(extractDetail(data) || "Erreur " + response.status, response.status);
  }

  const blob = await response.blob();
  const filename = filenameFromHeader(
    response.headers.get("Content-Disposition"),
    fallbackName
  );
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return filename;
}

window.API = {
  api,
  download,
  getUser,
  setUser,
  clearAuth,
  isAuthenticated: () => Boolean(getUser()),
  ApiError,
};
