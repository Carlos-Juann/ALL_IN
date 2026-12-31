"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { load, grant } = require("./harness");

const MODIFY = "https://www.googleapis.com/auth/gmail.modify";
const SCOPES = "openid email profile " + MODIFY;
const settings = (accounts = []) => ({ clientId: "cid", refreshMinutes: 5, accounts });
const profile = email => ({ body: { email, name: email, picture: "https://pic/" + email } });

test("añadir una cuenta guarda su token, foto y color", async () => {
  const { lib, session } = load({
    auth: () => grant("TA", SCOPES),
    api: url => (url.includes("userinfo") ? profile("a@gmail.com") : {})
  });
  const s = settings();
  assert.equal(await lib.addAccountInteractive(s), "a@gmail.com");
  assert.equal(s.accounts[0].picture, "https://pic/a@gmail.com");
  assert.match(s.accounts[0].color, /^#[0-9a-f]{6}$/);
  assert.equal(session["token:a@gmail.com"].accessToken, "TA");
});

test("si no se marca la casilla de Gmail, avisa con un error claro", async () => {
  const { lib } = load({ auth: () => grant("TA", "openid email profile"), api: () => profile("a@gmail.com") });
  await assert.rejects(lib.addAccountInteractive(settings()), e => e.code === "missing_scope");
});

test("la lista del recibido mezcla datos de la conversación", async () => {
  const { lib } = load({
    session: { "token:a@gmail.com": { accessToken: "TA", expiresAt: Date.now() + 3e6 } },
    auth: () => { throw new Error("no debería pedir conexión"); },
    api: url => {
      if (url.includes("/threads?")) {
        assert.match(url, /labelIds=INBOX/);
        return { body: { threads: [{ id: "t1", snippet: "hola &amp; chau" }], nextPageToken: "p2" } };
      }
      return { body: { id: "t1", messages: [
        { labelIds: ["INBOX"], internalDate: "1000", payload: { headers: [] } },
        { labelIds: ["INBOX", "UNREAD", "STARRED"], internalDate: "2000", payload: { headers: [
          { name: "From", value: '"Juan Pérez" <juan@x.com>' }, { name: "Subject", value: "Factura" }] } }
      ] } };
    }
  });
  const page = await lib.fetchInboxPage(settings([{ email: "a@gmail.com" }]), { email: "a@gmail.com" });
  assert.equal(page.nextPageToken, "p2");
  const it = page.items[0];
  assert.deepEqual([it.subject, it.from.name, it.from.address, it.date, it.count], ["Factura", "Juan Pérez", "juan@x.com", 2000, 2]);
  assert.equal(it.unread, true);
  assert.equal(it.starred, true);
  assert.equal(it.inInbox, true);
});

test("la búsqueda usa la sintaxis de Gmail en todo el correo", async () => {
  const { lib, calls } = load({
    session: { "token:a@gmail.com": { accessToken: "TA", expiresAt: Date.now() + 3e6 } },
    auth: () => { throw new Error("no"); },
    api: () => ({ body: { threads: [] } })
  });
  await lib.fetchInboxPage(settings(), { email: "a@gmail.com" }, null, 20, "from:juan factura");
  assert.match(calls.api[0].url, /q=from%3Ajuan\+factura/);
  assert.doesNotMatch(calls.api[0].url, /labelIds/);
});

test("marcar como leído y archivar envían el cambio de etiquetas correcto", async () => {
  const { lib, calls } = load({
    session: { "token:a@gmail.com": { accessToken: "TA", expiresAt: Date.now() + 3e6 } },
    auth: () => { throw new Error("no"); },
    api: () => ({ body: {} })
  });
  const items = [{ account: "a@gmail.com", threadId: "t1" }];
  assert.equal((await lib.modifyThreads(settings(), items, "read")).length, 0);
  assert.equal((await lib.modifyThreads(settings(), items, "archive")).length, 0);
  assert.deepEqual(calls.api.map(c => [c.method, c.url.split("/me/")[1], c.body]), [
    ["POST", "threads/t1/modify", { removeLabelIds: ["UNREAD"] }],
    ["POST", "threads/t1/modify", { removeLabelIds: ["INBOX"] }]
  ]);
});

test("un 403 por permiso insuficiente pide Reconectar", async () => {
  const { lib } = load({
    session: { "token:a@gmail.com": { accessToken: "TA", expiresAt: Date.now() + 3e6 } },
    auth: () => "error=interaction_required",
    api: () => ({ status: 403, body: { error: { message: "Request had insufficient authentication scopes.",
      details: [{ reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }] } } })
  });
  const failed = await lib.modifyThreads(settings(), [{ account: "a@gmail.com", threadId: "t1" }], "archive");
  assert.equal(failed.length, 1);
  assert.ok(failed[0].error instanceof lib.NeedsLoginError);
  assert.equal(await lib.needsLogin("a@gmail.com"), true);
});

test("Reconectar una vez basta: sin reintentos ocultos y la marca se borra", async () => {
  const { lib, calls } = load({
    auth: (u, interactive) => (interactive ? grant("TA", SCOPES) : "error=interaction_required"),
    api: () => profile("a@gmail.com")
  });
  const s = settings([{ email: "a@gmail.com" }]);
  for (let i = 0; i < 3; i++) await assert.rejects(lib.getToken(s, "a@gmail.com"), lib.NeedsLoginError);
  assert.equal(calls.auth.length, 1, "solo un intento silencioso con Google");
  assert.equal(await lib.getToken(s, "a@gmail.com", { interactive: true }), "TA");
  assert.equal(await lib.needsLogin("a@gmail.com"), false);
  assert.equal(await lib.getToken(s, "a@gmail.com"), "TA", "después usa el token guardado");
  assert.equal(calls.auth.length, 2);
});

test("varias peticiones a la vez abren una sola ventana de Google por cuenta", async () => {
  let active = 0, max = 0;
  const { lib, calls } = load({
    auth: async u => {
      active++; max = Math.max(max, active);
      await new Promise(r => setTimeout(r, 10));
      active--;
      return grant("T" + u.searchParams.get("login_hint"), SCOPES);
    },
    api: (url, opt) => profile(opt.headers.Authorization.replace("Bearer T", ""))
  });
  const s = settings();
  const r = await Promise.all([lib.getToken(s, "a"), lib.getToken(s, "a"), lib.getToken(s, "b")]);
  assert.deepEqual(r, ["Ta", "Ta", "Tb"]);
  assert.equal(calls.auth.length, 2);
  assert.equal(max, 1);
});

test("los tokens de cuentas distintas no se pisan al guardarse a la vez", async () => {
  const { lib } = load({ auth: () => "", api: () => ({}) });
  await Promise.all([lib.storeToken("x", "1", 3600), lib.storeToken("y", "2", 3600)]);
  assert.equal(await lib.getStoredToken("x"), "1");
  assert.equal(await lib.getStoredToken("y"), "2");
});

test("los enlaces abren el correo en su cuenta", () => {
  const { lib } = load({ auth: () => "", api: () => ({}) });
  assert.equal(lib.gmailThreadUrl("a@gmail.com", "t1"), "https://mail.google.com/mail/?authuser=a%40gmail.com#inbox/t1");
  assert.equal(lib.gmailThreadUrl("a@gmail.com", "t1", false), "https://mail.google.com/mail/?authuser=a%40gmail.com#all/t1");
  assert.deepEqual({ ...lib.parseFrom("solo@x.com") }, { name: "solo@x.com", address: "solo@x.com" });
});

test("si la casilla de Gmail queda sin marcar, Reconectar pide solo ese permiso y basta un intento", async () => {
  const { lib, calls, local } = load({
    auth: u => (u.searchParams.get("scope") === MODIFY
      ? grant("TA", "openid email profile " + MODIFY)   // segunda ventana: solo Gmail
      : grant("T0", "openid email profile")),           // primera: casilla sin marcar
    api: (url, opt) => (url.includes("labels/INBOX") ? { status: 403, body: {} } : profile("a@gmail.com"))
  });
  local["needLogin:a@gmail.com"] = 1;
  const s = settings([{ email: "a@gmail.com" }]);
  assert.equal(await lib.getToken(s, "a@gmail.com", { interactive: true }), "TA");
  assert.equal(calls.auth.length, 2);
  assert.equal(calls.auth[1].interactive, true);
  assert.equal(await lib.needsLogin("a@gmail.com"), false);
});

test("si tampoco se concede en la segunda ventana, avisa con el error claro", async () => {
  const { lib } = load({ auth: () => grant("T0", "openid email profile"),
    api: url => (url.includes("labels/INBOX") ? { status: 403, body: {} } : profile("a@gmail.com")) });
  await assert.rejects(lib.getToken(settings([{ email: "a@gmail.com" }]), "a@gmail.com", { interactive: true }),
    e => e.code === "missing_scope");
});

test("si Google lista los permisos incompletos pero el acceso funciona, se acepta sin otra ventana", async () => {
  const { lib, calls, local } = load({
    auth: () => grant("TA", "openid email profile"),
    api: url => (url.includes("labels/INBOX") ? { body: { id: "INBOX" } } : profile("a@gmail.com"))
  });
  assert.equal(await lib.getToken(settings([{ email: "a@gmail.com" }]), "a@gmail.com", { interactive: true }), "TA");
  assert.equal(calls.auth.length, 1);
  assert.match(local.authLog.at(-2).result, /Gmail responde: ok/);
  assert.doesNotMatch(JSON.stringify(local.authLog), /TA/, "el registro nunca guarda tokens");
});
