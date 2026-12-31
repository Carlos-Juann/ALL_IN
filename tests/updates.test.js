"use strict";
// Botón «Buscar actualización de ALL IN»: Waterfox no tiene
// runtime.requestUpdateCheck, así que se compara con updates.json.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { load } = require("./harness");

test("compara versiones 0.aammdd[.N] correctamente", () => {
  const { lib } = load({ auth: () => "", api: () => ({}) });
  assert.equal(lib.compareVersions("0.261231", "0.261230"), 1);
  assert.equal(lib.compareVersions("0.261231.2", "0.261231"), 1);
  assert.equal(lib.compareVersions("0.261231", "0.261231.2"), -1);
  assert.equal(lib.compareVersions("0.270101", "0.261231.9"), 1);
  assert.equal(lib.compareVersions("0.261224.4", "0.261224.4"), 0);
});

test("lee la versión más nueva de updates.json", async () => {
  const { lib, calls } = load({
    auth: () => "",
    api: () => ({ body: { addons: { "id@x": { updates: [
      { version: "0.261230", update_link: "a" }, { version: "0.261231.2", update_link: "b" }] } } } })
  });
  const u = await lib.latestRelease("id@x");
  assert.equal(u.version, "0.261231.2");
  assert.match(calls.api[0].url, /raw\.githubusercontent\.com\/Carlos-Juann\/ALL_IN\/main\/updates\.json/);
});

test("ningún script usa runtime.requestUpdateCheck (Waterfox no lo tiene)", () => {
  const dir = path.join(__dirname, "..", "src");
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith(".js"))) {
    const code = fs.readFileSync(path.join(dir, f), "utf8").replace(/\/\/.*$/gm, "");
    assert.doesNotMatch(code, /requestUpdateCheck/, f);
  }
});
