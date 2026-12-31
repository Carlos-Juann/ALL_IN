"use strict";

let settings;
const $ = id => document.getElementById(id);

function msg(text, isError) {
  $("msg").textContent = text;
  $("msg").className = "msg" + (isError ? " error" : "");
}

function renderAccounts() {
  const ul = $("accounts");
  ul.replaceChildren();
  settings.accounts.forEach((acc, idx) => {
    const li = document.createElement("li");
    li.style.setProperty("--c", acc.color);

    const pic = document.createElement("span");
    pic.className = "avatar";
    pic.style.setProperty("--c", acc.color);
    const ini = document.createElement("span");
    ini.className = "initial";
    ini.textContent = (acc.name || acc.email).charAt(0).toUpperCase();
    pic.append(ini);
    if (acc.picture) {
      const img = document.createElement("img");
      img.src = acc.picture; img.alt = ""; img.referrerPolicy = "no-referrer";
      img.onerror = () => img.remove();
      pic.append(img);
    }

    const info = document.createElement("span");
    info.className = "info";
    info.innerHTML = "";
    const name = document.createElement("b"); name.textContent = acc.name || acc.email;
    const mail = document.createElement("span"); mail.className = "muted"; mail.textContent = acc.email;
    info.append(name, mail);

    const color = document.createElement("input");
    color.type = "color";
    color.value = acc.color;
    color.title = "Color de esta cuenta";
    color.oninput = async () => {
      acc.color = color.value;
      li.style.setProperty("--c", acc.color);
      pic.style.setProperty("--c", acc.color);
      await saveSettings(settings);
    };

    const enabled = document.createElement("label");
    const cb = document.createElement("input");
    cb.type = "checkbox"; cb.checked = acc.enabled;
    cb.onchange = async () => { acc.enabled = cb.checked; await saveSettings(settings); };
    enabled.append(cb, " Mostrar");

    const up = button("↑", "Subir", async () => { move(idx, -1); });
    const down = button("↓", "Bajar", async () => { move(idx, 1); });
    up.disabled = idx === 0;
    down.disabled = idx === settings.accounts.length - 1;

    const del = button("Quitar", "Quitar esta cuenta", async () => {
      settings.accounts.splice(idx, 1);
      await forgetAccount(acc.email);
      await saveSettings(settings);
      renderAccounts();
    });

    li.append(pic, info, color, enabled, up, down, del);
    ul.append(li);
  });
}

function button(text, title, onclick) {
  const b = document.createElement("button");
  b.type = "button"; b.textContent = text; b.title = title; b.onclick = onclick;
  return b;
}

async function move(idx, dir) {
  const [a] = settings.accounts.splice(idx, 1);
  settings.accounts.splice(idx + dir, 0, a);
  await saveSettings(settings);
  renderAccounts();
}

async function init() {
  settings = await loadSettings();
  $("redirect").textContent = redirectUrl();
  $("version").textContent = "Tienes la versión " + browser.runtime.getManifest().version;
  $("checkUpdate").onclick = checkForUpdate;
  showAuthLog();
  $("clientId").value = settings.clientId;
  $("clientSecret").value = settings.clientSecret || "";
  $("refreshMinutes").value = settings.refreshMinutes;
  renderAccounts();

  $("copyRedirect").onclick = async () => {
    await navigator.clipboard.writeText(redirectUrl());
    msg("Dirección copiada.");
  };
  $("saveClient").onclick = async () => {
    settings.clientId = $("clientId").value.trim();
    const hadSecret = Boolean(settings.clientSecret);
    settings.clientSecret = $("clientSecret").value.trim();
    await saveSettings(settings);
    msg(settings.clientSecret && !hadSecret
      ? "Guardado. Ahora pulsa Reconectar en cada cuenta (una sola vez) para activar la conexión permanente."
      : "Guardado.");
  };
  $("refreshMinutes").onchange = async () => {
    settings.refreshMinutes = Math.max(1, Number($("refreshMinutes").value) || 5);
    await saveSettings(settings);
    msg("Guardado.");
  };
  $("add").onclick = async () => {
    settings.clientId = $("clientId").value.trim();
    if (!settings.clientId) { msg("Primero pega y guarda el ID de cliente.", true); return; }
    msg("Se abrió la ventana de Google. Elige la cuenta…");
    try {
      const email = await addAccountInteractive(settings);
      settings = await loadSettings();
      renderAccounts();
      msg("Cuenta añadida: " + email);
    } catch (e) {
      msg("No se pudo añadir la cuenta: " + e.message, true);
    }
  };
}

init();

// Pide a Waterfox que busque una versión nueva solo de ALL IN. Si la hay, la
// descarga e instala él mismo (no hace falta bajar ningún archivo) y la
// extensión se reinicia, así que esta pestaña se cerrará.
async function checkForUpdate() {
  const b = $("checkUpdate"), out = $("updateMsg");
  b.disabled = true;
  out.textContent = "Buscando…";
  try {
    const r = await browser.runtime.requestUpdateCheck();
    const status = Array.isArray(r) ? r[0] : (r && r.status);
    const version = Array.isArray(r) ? r[1] && r[1].version : r && r.version;
    if (status === "update_available") {
      out.textContent = "Instalando la versión " + version + "… Esta pestaña se cerrará sola cuando termine.";
      return;
    }
    out.textContent = status === "throttled"
      ? "Waterfox pide esperar un poco antes de volver a buscar. Inténtalo en unos minutos."
      : "Ya tienes la última versión.";
  } catch (e) {
    out.textContent = "No se pudo buscar: " + e.message;
  }
  b.disabled = false;
}

// Registro de las últimas conexiones con Google, para diagnosticar problemas.
async function showAuthLog() {
  const { authLog: log = [] } = await browser.storage.local.get("authLog");
  const pre = $("authLog");
  pre.textContent = log.length ? log.slice().reverse().map(e =>
    new Date(e.t).toLocaleString("es") + "  " + e.email + "  " +
    (e.interactive ? "Reconectar" : "automático") + "  →  " + e.result +
    (e.where ? "  (" + e.where.replace(/^\//, "") + ")" : "")).join("\n")
    : "Sin registros todavía.";
  $("copyLog").onclick = async () => {
    await navigator.clipboard.writeText(pre.textContent);
    msg("Registro copiado.");
  };
}
