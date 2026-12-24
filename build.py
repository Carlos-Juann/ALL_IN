#!/usr/bin/env python3
"""Empaqueta src/ en dist/all-in-<versión>.xpi y actualiza updates.json.

Uso: python3 build.py 0.aammdd[.N]
Waterfox lee updates.json desde GitHub para instalar las versiones nuevas solo.
"""
import hashlib, json, pathlib, sys, zipfile

ROOT = pathlib.Path(__file__).resolve().parent
RAW = "https://raw.githubusercontent.com/Carlos-Juann/ALL_IN/main/"

version = sys.argv[1]
manifest_path = ROOT / "src" / "manifest.json"
manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
manifest["version"] = version
gecko = manifest["browser_specific_settings"]["gecko"]
gecko["update_url"] = RAW + "updates.json"
manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

xpi = ROOT / "dist" / f"all-in-{version}.xpi"
xpi.parent.mkdir(exist_ok=True)
with zipfile.ZipFile(xpi, "w", zipfile.ZIP_DEFLATED) as z:
    for f in sorted((ROOT / "src").rglob("*")):
        if f.is_file():
            z.write(f, f.relative_to(ROOT / "src").as_posix())

sha = hashlib.sha256(xpi.read_bytes()).hexdigest()
updates_path = ROOT / "updates.json"
updates = {"addons": {gecko["id"]: {"updates": [{
    "version": version,
    "update_link": RAW + "dist/" + xpi.name,
    "update_hash": "sha256:" + sha,
}]}}}
updates_path.write_text(json.dumps(updates, indent=2) + "\n", encoding="utf-8")
print(xpi.name, sha)
