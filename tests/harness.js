// Carga src/lib.js en un entorno simulado (navegador, almacenamiento, Google).
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const LIB = fs.readFileSync(path.join(__dirname, "..", "src", "lib.js"), "utf8");
const EXPORTS = [
  "loadSettings", "saveSettings", "addAccountInteractive", "getToken", "storeToken",
  "getStoredToken", "forgetToken", "fetchInboxPage", "modifyThreads", "parseFrom",
  "gmailThreadUrl", "NeedsLoginError", "MissingScopeError", "GMAIL_SCOPE", "needsLogin", "compareVersions", "latestRelease"
];

function makeArea(data) {
  return {
    data,
    async get(k) { return { [k]: data[k] }; },
    async set(o) { Object.assign(data, o); },
    async remove(k) { delete data[k]; }
  };
}

// auth(url, interactive) devuelve el fragmento de respuesta de Google (sin '#').
// api(url, options) devuelve { status, body }.
function load({ auth, api, local = {}, session = {} } = {}) {
  const calls = { auth: [], api: [] };
  const browser = {
    storage: { local: makeArea(local), session: makeArea(session) },
    identity: {
      getRedirectURL: () => "https://test.extensions.allizom.org/",
      async launchWebAuthFlow({ url, interactive }) {
        const u = new URL(url);
        calls.auth.push({ hint: u.searchParams.get("login_hint"), interactive, prompt: u.searchParams.get("prompt") });
        const frag = await auth(u, interactive);
        return "https://test.extensions.allizom.org/#" + frag + "&state=" + u.searchParams.get("state");
      }
    }
  };
  async function fetch(url, opt = {}) {
    url = String(url);
    calls.api.push({ url, method: opt.method || "GET", body: opt.body ? JSON.parse(opt.body) : null,
      token: (opt.headers && opt.headers.Authorization || "").replace("Bearer ", "") });
    const { status = 200, body = {} } = await api(url, opt);
    return { ok: status < 400, status, json: async () => body };
  }
  const ctx = vm.createContext({
    browser, fetch, console, URL, URLSearchParams, crypto: globalThis.crypto,
    navigator: {}, location: { pathname: "/test" }, setTimeout
  });
  vm.runInContext(LIB + "\nthis.__lib = {" + EXPORTS.join(",") + "};", ctx);
  return { lib: ctx.__lib, calls, local, session };
}

const grant = (token, scope) =>
  "access_token=" + token + "&expires_in=3600&scope=" + encodeURIComponent(scope);

module.exports = { load, grant };
