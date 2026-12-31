// Abre (o enfoca) la pestaña "ALL IN" al pulsar el botón de la barra.
const PAGE = browser.runtime.getURL("inbox.html");

browser.action.onClicked.addListener(async () => {
  const tabs = await browser.tabs.query({ url: PAGE });
  if (tabs.length) {
    await browser.tabs.update(tabs[0].id, { active: true });
    await browser.windows.update(tabs[0].windowId, { focused: true });
  } else {
    await browser.tabs.create({ url: PAGE });
  }
});

// Al instalar por primera vez, abre la configuración.
browser.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === "install") browser.runtime.openOptionsPage();
  setupAlarm();
  checkUnread();
});
// Al abrir el navegador se comprueba solo, sin abrir ventanas de Google.
// onStartup solo se dispara cuando Waterfox arranca: abrir otra ventana
// con el navegador ya abierto no lo repite.
browser.runtime.onStartup.addListener(() => {
  setupAlarm();
  // Se espera un poco a que haya conexión; si falla por red, se reintenta una vez.
  setTimeout(async () => {
    const r = await checkUnread();
    if (r && r.networkErrors) setTimeout(checkUnread, 60000);
  }, 8000);
});

// ---------- Borde de color en el icono ----------
// Se revisan las cuentas en el orden de la configuración. El borde toma el
// color de la última cuenta revisada que tiene correos sin leer en el recibido.
// Sin correos sin leer, el icono queda sin borde.

async function setupAlarm() {
  const s = await loadSettings();
  const minutes = Math.max(1, Number(s.refreshMinutes) || 5);
  const old = await browser.alarms.get("check");
  if (!old || old.periodInMinutes !== minutes)
    browser.alarms.create("check", { periodInMinutes: minutes, delayInMinutes: minutes });
}

browser.alarms.onAlarm.addListener(a => { if (a.name === "check") checkUnread(); });

// Solo se vuelve a revisar si cambian las cuentas, sus colores o el intervalo.
// (Antes cualquier cambio, como una foto nueva tras Reconectar, lanzaba una
// revisión que abría ventanas ocultas de Google justo mientras reconectabas.)
const essentials = st => JSON.stringify(st ? [st.refreshMinutes, st.clientId,
  (st.accounts || []).map(a => [a.email, a.enabled, a.color])] : null);
browser.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.settings && essentials(changes.settings.oldValue) !== essentials(changes.settings.newValue)) {
    setupAlarm();
    checkUnread();
  }
  // Al reconectar una cuenta, actualiza el icono (quita el "!").
  if (Object.keys(changes).some(k => k.startsWith("needLogin:") && !("newValue" in changes[k]))) checkUnread();
});

// La pestaña de la lista avisa cuando se actualiza.
browser.runtime.onMessage.addListener(msg => {
  if (msg && msg.type === "checkUnread") checkUnread();
});

let checking = null;
function checkUnread() {
  if (!checking) checking = doCheck().finally(() => { checking = null; });
  return checking;
}

async function doCheck() {
  const s = await loadSettings();
  let color = null, networkErrors = 0;
  const lines = [], needLogin = [];
  for (const acc of s.accounts.filter(a => a.enabled)) {
    try {
      const inbox = await gmail(s, acc.email, "labels/INBOX");
      if (inbox.threadsUnread > 0) {
        color = acc.color;
        lines.push(acc.email + ": " + inbox.threadsUnread + " sin leer");
      }
    } catch (e) {
      if (e instanceof NeedsLoginError) needLogin.push(acc.email);
      else networkErrors++;
    }
  }
  await paintIcon(color);
  // "!" en el icono si alguna cuenta necesita Reconectar (se hace desde la lista).
  await browser.action.setBadgeText({ text: needLogin.length ? "!" : "" });
  if (needLogin.length) await browser.action.setBadgeBackgroundColor({ color: "#d93025" });
  const title = ["ALL IN"]
    .concat(lines.length ? lines : ["Sin correos sin leer"])
    .concat(needLogin.map(e => e + ": hay que Reconectar"));
  await browser.action.setTitle({ title: title.join("\n") });
  return { networkErrors };
}

let baseImages = null;
async function loadBase() {
  if (baseImages) return baseImages;
  const load = src => new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = rej;
    img.src = browser.runtime.getURL(src);
  });
  baseImages = { 16: await load("icons/icon48.png"), 32: await load("icons/icon96.png") };
  return baseImages;
}

async function paintIcon(color) {
  if (!color) {
    await browser.action.setIcon({ path: { 48: "icons/icon48.png", 96: "icons/icon96.png" } });
    return;
  }
  const base = await loadBase();
  const imageData = {};
  for (const size of [16, 32, 48]) {
    const c = document.createElement("canvas");
    c.width = c.height = size;
    const ctx = c.getContext("2d");
    const ring = Math.max(2, Math.round(size / 8));
    const img = size <= 16 ? base[16] : base[32];
    ctx.drawImage(img, ring, ring, size - 2 * ring, size - 2 * ring);
    ctx.lineWidth = ring;
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, (size - ring) / 2, 0, Math.PI * 2);
    ctx.stroke();
    imageData[size] = ctx.getImageData(0, 0, size, size);
  }
  await browser.action.setIcon({ imageData });
}

// Cuando Waterfox ha descargado una versión nueva (actualización automática
// o «Buscar actualizaciones» en Complementos), se aplica al momento.
browser.runtime.onUpdateAvailable.addListener(() => browser.runtime.reload());
