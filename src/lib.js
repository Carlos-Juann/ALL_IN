// Funciones compartidas: configuración, inicio de sesión con Google y Gmail API.
"use strict";

// gmail.modify permite leer, marcar como leído y archivar. No permite borrar
// correos para siempre. La extensión no envía nada.
const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.modify";
const SCOPES = ["openid", "email", "profile", GMAIL_SCOPE].join(" ");

// Google deja desmarcar el permiso de Gmail en la ventana de acceso.
// Sin él, Gmail responde 403 a todo.
class MissingScopeError extends Error {
  constructor() {
    super();
    this.code = "missing_scope";
    this.message = ("Falta el permiso de Gmail. Pulsa Reconectar y, en la ventana de Google, marca la casilla de Gmail.");
  }
}

const DEFAULT_COLORS = ["#d93025", "#1a73e8", "#188038", "#f29900", "#9334e6", "#e52592", "#12b5cb", "#795548"];

// ---------- Configuración ----------
// settings = { clientId, refreshMinutes, accounts: [{ email, name, picture, color, enabled }] }
async function loadSettings() {
  const { settings } = await browser.storage.local.get("settings");
  return Object.assign({ clientId: "", refreshMinutes: 5, accounts: [] }, settings || {});
}

async function saveSettings(settings) {
  await browser.storage.local.set({ settings });
}

// Los tokens se guardan en storage.session (se borran al cerrar el navegador).
// Cada cuenta en su propia clave: así la lista y la revisión en segundo plano
// no se pisan el token una a la otra al guardar a la vez.
const tokenArea = () => browser.storage.session || browser.storage.local;
const tokenKey = email => "token:" + email;

async function getStoredToken(email) {
  const k = tokenKey(email);
  const t = (await tokenArea().get(k))[k];
  return t && t.expiresAt - 60000 > Date.now() ? t.accessToken : null;
}

async function storeToken(email, accessToken, expiresIn) {
  await tokenArea().set({
    [tokenKey(email)]: { accessToken, expiresAt: Date.now() + Number(expiresIn || 3600) * 1000 }
  });
}

async function forgetToken(email) {
  await tokenArea().remove(tokenKey(email));
}

// ---------- Inicio de sesión (OAuth, flujo implícito) ----------
class NeedsLoginError extends Error {
  constructor(email, why) {
    super(why || "Hay que volver a conectar " + email);
    this.email = email;
  }
}

function redirectUrl() {
  return browser.identity.getRedirectURL();
}

// Una sola ventana de Google a la vez en TODA la extensión (lista, configuración
// y revisión en segundo plano). navigator.locks se comparte entre todas sus páginas.
let authChain = Promise.resolve();
function serialAuth(fn) {
  if (navigator.locks) return navigator.locks.request("allin-auth", fn);
  const run = authChain.then(fn, fn);
  authChain = run.catch(() => {});
  return run;
}

// ---------- Cuentas que necesitan Reconectar ----------
// Si Google ya dijo que hace falta volver a dar permiso, no se reintenta en
// silencio (esas ventanas ocultas chocaban con la de Reconectar).
const needKey = email => "needLogin:" + email;
const LOGIN_ERRORS = /interaction_required|consent_required|login_required|access_denied|account_selection_required|invalid_grant|missing_scope/;

async function markNeedsLogin(email, flag) {
  if (flag) await browser.storage.local.set({ [needKey(email)]: Date.now() });
  else await browser.storage.local.remove(needKey(email));
}
async function needsLogin(email) {
  return Boolean((await browser.storage.local.get(needKey(email)))[needKey(email)]);
}

// ---------- Registro de conexiones (para diagnosticar) ----------
async function authLog(email, interactive, result) {
  try {
    const { authLog: log = [] } = await browser.storage.local.get("authLog");
    log.push({ t: Date.now(), email, interactive, result: String(result).slice(0, 160), where: location.pathname });
    await browser.storage.local.set({ authLog: log.slice(-40) });
  } catch (e) { /* el registro nunca debe romper nada */ }
}

// ---------- Conexión permanente (código + token de renovación) ----------
// Con el secreto de cliente, Google entrega un token de renovación: la
// extensión pide accesos nuevos por su cuenta, sin ventanas ocultas ni
// depender de la sesión del navegador, y sobrevive a cerrar Waterfox.
const refreshKey = email => "refresh:" + email;
const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function tokenRequest(fields) {
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString()
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok || body.error) {
    const err = new Error(body.error || ("Google respondió " + r.status));
    err.code = body.error || "";
    err.detail = body.error_description || "";
    throw err;
  }
  return body;
}

async function runCodeFlow(settings, { loginHint }) {
  const state = crypto.randomUUID();
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const params = new URLSearchParams({
    client_id: settings.clientId,
    response_type: "code",
    redirect_uri: redirectUrl(),
    scope: SCOPES,
    access_type: "offline",
    include_granted_scopes: "true",
    prompt: loginHint ? "consent" : "select_account consent",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state
  });
  if (loginHint) params.set("login_hint", loginHint);
  const result = await serialAuth(() => browser.identity.launchWebAuthFlow({
    url: "https://accounts.google.com/o/oauth2/v2/auth?" + params.toString(),
    interactive: true
  }));
  const q = new URL(result).searchParams;
  if (q.get("error")) throw new Error(q.get("error"));
  if (q.get("state") !== state || !q.get("code")) throw new Error("Respuesta de Google no válida (state).");
  const t = await tokenRequest({
    client_id: settings.clientId,
    client_secret: settings.clientSecret,
    code: q.get("code"),
    code_verifier: verifier,
    redirect_uri: redirectUrl(),
    grant_type: "authorization_code"
  });
  if (t.scope && !t.scope.split(/\s+/).includes(GMAIL_SCOPE)) throw new MissingScopeError();
  return { accessToken: t.access_token, expiresIn: t.expires_in, refreshToken: t.refresh_token };
}

async function refreshAccess(settings, email) {
  const k = refreshKey(email);
  const rt = (await browser.storage.local.get(k))[k];
  if (!rt || !settings.clientSecret) return null;
  try {
    const t = await tokenRequest({
      client_id: settings.clientId,
      client_secret: settings.clientSecret,
      refresh_token: rt,
      grant_type: "refresh_token"
    });
    return { accessToken: t.access_token, expiresIn: t.expires_in };
  } catch (e) {
    if (e.code === "invalid_grant") await browser.storage.local.remove(k); // caducó o se revocó
    throw e;
  }
}

async function saveRefreshToken(email, refreshToken) {
  if (refreshToken) await browser.storage.local.set({ [refreshKey(email)]: refreshToken });
}

// Al quitar una cuenta se borra todo lo guardado de ella.
async function forgetAccount(email) {
  await forgetToken(email);
  await browser.storage.local.remove([refreshKey(email), needKey(email)]);
}

// Interactivo: ventana de Google. Usa el flujo permanente si hay secreto.
async function interactiveAuth(settings, loginHint) {
  if (!settings.clientId) throw new Error("Falta el ID de cliente de Google. Ponlo en la configuración.");
  if (settings.clientSecret) return runCodeFlow(settings, { loginHint });
  return runAuthFlow(settings.clientId, { interactive: true, loginHint });
}

async function runAuthFlow(clientId, { interactive, loginHint }) {
  if (!clientId) throw new Error("Falta el ID de cliente de Google. Ponlo en la configuración.");
  const state = crypto.randomUUID();
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: "token",
    redirect_uri: redirectUrl(),
    scope: SCOPES,
    include_granted_scopes: "true",
    state
  });
  if (loginHint) params.set("login_hint", loginHint);
  params.set("prompt", interactive ? (loginHint ? "consent" : "select_account consent") : "none");

  // Una sola ventana de Google a la vez: varias en paralelo pueden fallar.
  const result = await serialAuth(() => browser.identity.launchWebAuthFlow({
    url: "https://accounts.google.com/o/oauth2/v2/auth?" + params.toString(),
    interactive
  }));
  const hash = new URLSearchParams(new URL(result).hash.slice(1));
  if (hash.get("error")) throw new Error(hash.get("error"));
  if (!hash.get("access_token")) throw new Error("Google no devolvió el acceso" + (interactive ? "" : " (renovación silenciosa)"));
  if (hash.get("state") !== state) throw new Error("Respuesta de Google no válida (state).");
  const scope = hash.get("scope");
  if (scope && !scope.split(/\s+/).includes(GMAIL_SCOPE)) throw new MissingScopeError();
  return { accessToken: hash.get("access_token"), expiresIn: hash.get("expires_in") };
}

async function fetchProfile(accessToken) {
  const r = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
    headers: { Authorization: "Bearer " + accessToken }
  });
  if (!r.ok) throw new Error("No se pudo leer el perfil (" + r.status + ")");
  return r.json(); // { email, name, picture, ... }
}

// Añade una cuenta nueva: Google muestra el selector de cuentas.
async function addAccountInteractive(settings) {
  const { accessToken, expiresIn, refreshToken } = await interactiveAuth(settings, null);
  const p = await fetchProfile(accessToken);
  await storeToken(p.email, accessToken, expiresIn);
  await saveRefreshToken(p.email, refreshToken);
  await markNeedsLogin(p.email, false);
  const existing = settings.accounts.find(a => a.email === p.email);
  if (existing) {
    existing.name = p.name || existing.name;
    existing.picture = p.picture || existing.picture;
  } else {
    settings.accounts.push({
      email: p.email,
      name: p.name || p.email,
      picture: p.picture || "",
      color: DEFAULT_COLORS[settings.accounts.length % DEFAULT_COLORS.length],
      enabled: true
    });
  }
  await saveSettings(settings);
  return p.email;
}

// Devuelve un token válido; intenta renovarlo en silencio si caducó.
const pendingTokens = {};
async function getToken(settings, email, { interactive = false } = {}) {
  const cached = await getStoredToken(email);
  if (cached) return cached;
  // Si ya se está pidiendo el token de esta cuenta en silencio, se espera a ese.
  if (!interactive) {
    if (!pendingTokens[email])
      pendingTokens[email] = requestToken(settings, email, false).finally(() => { delete pendingTokens[email]; });
    return pendingTokens[email];
  }
  return requestToken(settings, email, true);
}

async function requestToken(settings, email, interactive) {
  try {
    let got = null;
    // 1) Sin ventanas: con el token de renovación, si lo hay.
    if (!interactive) got = await refreshAccess(settings, email);
    if (!got && !interactive && await needsLogin(email)) throw new NeedsLoginError(email);
    // 2) Ventana de Google (Reconectar) o renovación silenciosa sin secreto.
    if (!got) got = interactive ? await interactiveAuth(settings, email)
      : await runAuthFlow(settings.clientId, { interactive: false, loginHint: email });
    const { accessToken, expiresIn, refreshToken } = got;
    const p = await fetchProfile(accessToken);
    if (p.email !== email) throw new Error("Se eligió otra cuenta (" + p.email + ")");
    await storeToken(email, accessToken, expiresIn);
    await saveRefreshToken(email, refreshToken);
    await markNeedsLogin(email, false);
    await authLog(email, interactive, "ok");
    // Refresca nombre y foto por si cambiaron.
    const acc = settings.accounts.find(a => a.email === email);
    if (acc && (acc.picture !== p.picture || acc.name !== p.name)) {
      acc.picture = p.picture || acc.picture;
      acc.name = p.name || acc.name;
      await saveSettings(settings);
    }
    return accessToken;
  } catch (e) {
    if (e instanceof NeedsLoginError) throw e;
    await authLog(email, interactive, (e.code || e.message) + (e.detail ? ": " + e.detail : ""));
    if (LOGIN_ERRORS.test(e.code || e.message)) await markNeedsLogin(email, true);
    if (!interactive) throw new NeedsLoginError(email, e instanceof MissingScopeError ? e.message : null);
    throw e;
  }
}

// ---------- Gmail API ----------
async function gmail(settings, email, path, body) {
  const call = token => fetch("https://gmail.googleapis.com/gmail/v1/users/me/" + path, body ? {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(body)
  } : { headers: { Authorization: "Bearer " + token } });
  let r = await call(await getToken(settings, email));
  if (r.status === 401) {
    await forgetToken(email);
    r = await call(await getToken(settings, email));
  }
  if (!r.ok) {
    let detail = "";
    try {
      const body = await r.json();
      const err = body.error || {};
      const reason = (err.details || []).map(d => d.reason).filter(Boolean)[0] ||
        (err.errors || []).map(e => e.reason).filter(Boolean)[0] || err.status || "";
      detail = [reason, err.message].filter(Boolean).join(": ");
    } catch (e) { /* respuesta sin JSON */ }
    if (r.status === 403 && /SCOPE_INSUFFICIENT|insufficient/i.test(detail)) {
      await forgetToken(email);
      await markNeedsLogin(email, true);
      throw new NeedsLoginError(email, new MissingScopeError().message);
    }
    throw new Error("Gmail respondió " + r.status + (detail ? " (" + detail + ")" : ""));
  }
  return r.json();
}

// Ejecuta tareas con un máximo de 'limit' a la vez (para no saturar la API).
async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  async function worker() {
    while (i < items.length) {
      const idx = i++;
      try { out[idx] = await fn(items[idx]); } catch (e) { out[idx] = { error: e }; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

function header(msg, name) {
  const h = (msg.payload && msg.payload.headers || []).find(x => x.name.toLowerCase() === name.toLowerCase());
  return h ? h.value : "";
}

function parseFrom(from) {
  const m = from.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  if (m) return { name: m[1].trim() || m[2], address: m[2] };
  return { name: from.trim(), address: from.trim() };
}

// Una página de conversaciones del recibido de una cuenta.
// Sin 'query': conversaciones del recibido. Con 'query': búsqueda en todo el
// correo de la cuenta (misma sintaxis que el buscador de Gmail).
async function fetchInboxPage(settings, account, pageToken, pageSize = 20, query = "") {
  const q = new URLSearchParams({ maxResults: String(pageSize) });
  if (query) q.set("q", query);
  else q.set("labelIds", "INBOX");
  if (pageToken) q.set("pageToken", pageToken);
  const list = await gmail(settings, account.email, "threads?" + q.toString());
  const threads = list.threads || [];
  const details = await pool(threads, 6, t =>
    gmail(settings, account.email,
      "threads/" + t.id + "?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date")
  );
  const items = [];
  details.forEach((th, i) => {
    if (!th || th.error || !th.messages || !th.messages.length) return;
    const inInbox = th.messages.filter(m => (m.labelIds || []).includes("INBOX"));
    const last = (inInbox.length ? inInbox : th.messages).slice(-1)[0];
    const from = parseFrom(header(last, "From"));
    items.push({
      account: account.email,
      threadId: th.id,
      subject: header(last, "Subject") || "(sin asunto)",
      from,
      snippet: threads[i].snippet || last.snippet || "",
      date: Number(last.internalDate),
      count: th.messages.length,
      unread: th.messages.some(m => (m.labelIds || []).includes("UNREAD")),
      starred: th.messages.some(m => (m.labelIds || []).includes("STARRED")),
      important: th.messages.some(m => (m.labelIds || []).includes("IMPORTANT")),
      inInbox: inInbox.length > 0
    });
  });
  return { items, nextPageToken: list.nextPageToken || null };
}

// Acciones por lote. items = [{ account, threadId }]. Devuelve los que fallaron.
const ACTIONS = {
  read: { removeLabelIds: ["UNREAD"] },
  archive: { removeLabelIds: ["INBOX"] }
};

async function modifyThreads(settings, items, action) {
  const body = ACTIONS[action];
  const results = await pool(items, 6, it =>
    gmail(settings, it.account, "threads/" + it.threadId + "/modify", body));
  const failed = [];
  items.forEach((it, i) => { if (results[i] && results[i].error) failed.push({ item: it, error: results[i].error }); });
  return failed;
}

function gmailThreadUrl(email, threadId, inInbox = true) {
  return "https://mail.google.com/mail/?authuser=" + encodeURIComponent(email) +
    (inInbox ? "#inbox/" : "#all/") + threadId;
}
