const TOKEN_KEY = "forma3d_token";
const USER_KEY = "forma3d_user";

function getToken() {
  return localStorage.getItem(TOKEN_KEY);
}

function getUser() {
  try {
    return JSON.parse(localStorage.getItem(USER_KEY) || "null");
  } catch (err) {
    return null;
  }
}

function setAuth(token, user) {
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(USER_KEY, JSON.stringify(user));
}

function clearAuth() {
  localStorage.removeItem(TOKEN_KEY);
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
  const { method = "GET", body, formData, auth = true } = options;
  const headers = {};
  const token = getToken();
  if (auth && token) headers.Authorization = "Bearer " + token;

  let payload;
  if (formData) {
    payload = formData;
  } else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch("/api" + path, { method, headers, body: payload });
  } catch (err) {
    throw new ApiError("Impossible de joindre le serveur", 0);
  }

  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch (err) {
      data = text;
    }
  }

  if (!response.ok) {
    if (response.status === 401 && auth && getToken()) clearAuth();
    throw new ApiError(extractDetail(data) || "Erreur " + response.status, response.status);
  }
  return data;
}

window.API = { api, getToken, getUser, setAuth, clearAuth, ApiError };
