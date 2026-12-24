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
      await forgetToken(acc.email);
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
  $("version").textContent = "Versión " + browser.runtime.getManifest().version;
  $("clientId").value = settings.clientId;
  $("refreshMinutes").value = settings.refreshMinutes;
  renderAccounts();

  $("copyRedirect").onclick = async () => {
    await navigator.clipboard.writeText(redirectUrl());
    msg("Dirección copiada.");
  };
  $("saveClient").onclick = async () => {
    settings.clientId = $("clientId").value.trim();
    await saveSettings(settings);
    msg(settings.clientId ? "ID de cliente guardado." : "ID de cliente borrado.");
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
