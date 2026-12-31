"use strict";
// Conexión permanente: con el secreto de cliente, un solo Reconectar basta
// y sobrevive a cerrar el navegador (el token de renovación queda guardado).
const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./harness");

const MODIFY = "https://www.googleapis.com/auth/gmail.modify";
const S = () => ({ clientId: "cid", clientSecret: "sec", refreshMinutes: 5, accounts: [{ email: "a@gmail.com" }] });

function google({ refreshFails = false, scope = "openid email profile " + MODIFY } = {}) {
  const tokenCalls = [];
  return {
    tokenCalls,
    auth: (u, interactive) => {
      assert.equal(interactive, true, "con secreto nunca se abren ventanas ocultas");
      assert.equal(u.searchParams.get("response_type"), "code");
      assert.equal(u.searchParams.get("access_type"), "offline");
      assert.equal(u.searchParams.get("code_challenge_method"), "S256");
      return "?code=C1";
    },
    api: (url, opt) => {
      if (url.includes("oauth2.googleapis.com/token")) {
        const f = new URLSearchParams(opt.body);
        tokenCalls.push(f.get("grant_type"));
        assert.equal(f.get("client_secret"), "sec");
        if (f.get("grant_type") === "authorization_code") {
          assert.ok(f.get("code_verifier"));
          return { body: { access_token: "A1", expires_in: 3600, refresh_token: "R1", scope } };
        }
        if (refreshFails) return { status: 400, body: { error: "invalid_grant", error_description: "Token has been expired or revoked." } };
        assert.equal(f.get("refresh_token"), "R1");
        return { body: { access_token: "A2", expires_in: 3600 } };
      }
      if (url.includes("userinfo")) return { body: { email: "a@gmail.com" } };
      return { body: {} };
    }
  };
}

test("Reconectar guarda el token de renovación y luego no hace falta otra ventana", async () => {
  const g = google();
  const { lib, calls, local, session } = load(g);
  const s = S();
  assert.equal(await lib.getToken(s, "a@gmail.com", { interactive: true }), "A1");
  assert.equal(local["refresh:a@gmail.com"], "R1");
  // Simula cerrar Waterfox: se borran los accesos de la sesión.
  for (const k of Object.keys(session)) delete session[k];
  assert.equal(await lib.getToken(s, "a@gmail.com"), "A2");
  assert.equal(calls.auth.length, 1, "una sola ventana de Google en total");
  assert.deepEqual([...g.tokenCalls], ["authorization_code", "refresh_token"]);
});

test("si Google revoca la renovación, pide Reconectar y lo anota en el registro", async () => {
  const g = google({ refreshFails: true });
  const { lib, local } = load(g);
  local["refresh:a@gmail.com"] = "R1";
  await assert.rejects(lib.getToken(S(), "a@gmail.com"), lib.NeedsLoginError);
  assert.equal(local["refresh:a@gmail.com"], undefined);
  assert.equal(await lib.needsLogin("a@gmail.com"), true);
  assert.match(local.authLog.at(-1).result, /invalid_grant/);
});

test("sin la casilla de Gmail el flujo permanente también avisa", async () => {
  const { lib } = load(google({ scope: "openid email profile" }));
  await assert.rejects(lib.getToken(S(), "a@gmail.com", { interactive: true }), e => e.code === "missing_scope");
});

test("quitar una cuenta borra su token de renovación", async () => {
  const { lib, local } = load(google());
  local["refresh:a@gmail.com"] = "R1";
  local["needLogin:a@gmail.com"] = 1;
  await lib.forgetAccount("a@gmail.com");
  assert.equal(local["refresh:a@gmail.com"], undefined);
  assert.equal(local["needLogin:a@gmail.com"], undefined);
});
