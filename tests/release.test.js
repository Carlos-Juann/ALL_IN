"use strict";
// Comprueba que la versión publicada es coherente: manifest, updates.json y el .xpi.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const root = path.join(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "src", "manifest.json"), "utf8"));
const updates = JSON.parse(fs.readFileSync(path.join(root, "updates.json"), "utf8"));
const ID = "todos-los-recibidos@carlonchis.local";

test("el id de la extensión no cambia (la conexión con Google depende de él)", () => {
  assert.equal(manifest.browser_specific_settings.gecko.id, ID);
});

test("la versión sigue el formato 0.aammdd[.N]", () => {
  assert.match(manifest.version, /^0\.\d{6}(\.\d+)?$/);
});

test("updates.json apunta a la versión del manifest y su .xpi existe con el mismo hash", () => {
  const u = updates.addons[ID].updates.at(-1);
  assert.equal(u.version, manifest.version);
  const file = path.join(root, "dist", "all-in-" + manifest.version + ".xpi");
  assert.ok(fs.existsSync(file), "falta " + file);
  const sha = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  assert.equal(u.update_hash, "sha256:" + sha);
  assert.ok(u.update_link.endsWith("/dist/all-in-" + manifest.version + ".xpi"));
});
