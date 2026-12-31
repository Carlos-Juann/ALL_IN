"use strict";

let settings;
// Estado por cuenta: { items: [], nextPageToken, loaded, error }
const inboxState = {};  // recibidos
const searchState = {}; // resultados de búsqueda
let state = inboxState; // lo que se muestra ahora
let query = "";         // búsqueda activa ("" = recibidos)
const hidden = new Set(); // cuentas ocultadas con los chips
let loading = false;
const selected = new Set(); // claves "cuenta|threadId"
const keyOf = it => it.account + "|" + it.threadId;
let timer = null;

const $ = id => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

function avatar(account, cls) {
  const wrap = el("span", "avatar " + (cls || ""));
  wrap.style.setProperty("--c", account.color);
  const initial = el("span", "initial", (account.name || account.email).trim().charAt(0).toUpperCase());
  wrap.append(initial);
  if (account.picture) {
    const img = document.createElement("img");
    img.src = account.picture;
    img.alt = "";
    img.referrerPolicy = "no-referrer";
    img.onerror = () => img.remove();
    wrap.append(img);
  }
  wrap.title = account.email;
  return wrap;
}

function formatDate(ms) {
  const d = new Date(ms), now = new Date();
  if (d.toDateString() === now.toDateString())
    return d.toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });
  if (d.getFullYear() === now.getFullYear())
    return d.toLocaleDateString("es", { day: "numeric", month: "short" });
  return d.toLocaleDateString("es", { day: "numeric", month: "short", year: "numeric" });
}

function enabledAccounts() {
  return settings.accounts.filter(a => a.enabled);
}

function renderChips() {
  const nav = $("chips");
  nav.replaceChildren();
  for (const acc of enabledAccounts()) {
    const b = el("button", "chip" + (hidden.has(acc.email) ? " off" : ""));
    b.type = "button";
    b.style.setProperty("--c", acc.color);
    const unread = (inboxState[acc.email]?.items || []).filter(i => i.unread).length;
    b.append(avatar(acc, "small"), el("span", "", acc.email));
    if (unread) b.append(el("span", "badge", String(unread)));
    b.title = hidden.has(acc.email) ? "Mostrar esta cuenta" : "Ocultar esta cuenta";
    b.onclick = () => {
      hidden.has(acc.email) ? hidden.delete(acc.email) : hidden.add(acc.email);
      render();
    };
    nav.append(b);
  }
}

function renderNotices() {
  const box = $("notices");
  box.replaceChildren();
  if (!settings.clientId || !settings.accounts.length) {
    const n = el("div", "notice");
    n.append("Aún no hay cuentas configuradas. ");
    const a = el("a", "", "Abrir configuración");
    a.href = "options.html";
    a.target = "_blank";
    n.append(a);
    box.append(n);
    return;
  }
  const toReconnect = enabledAccounts().filter(a => state[a.email]?.error instanceof NeedsLoginError);
  if (toReconnect.length > 1) {
    const n = el("div", "notice");
    n.append(toReconnect.length + " cuentas necesitan volver a conectarse. En cada ventana de Google marca «Seleccionar todo» antes de continuar. ");
    const b = el("button", "", "Reconectar todas");
    b.type = "button";
    b.onclick = async () => {
      b.disabled = true;
      let ok = 0;
      for (const acc of toReconnect) if (await reconnect(acc)) ok++;
      $("status").textContent = "Reconectadas " + ok + " de " + toReconnect.length +
        (ok < toReconnect.length ? ". Las que fallaron muestran el motivo arriba." : ".");
    };
    n.append(b);
    box.append(n);
  }
  for (const acc of enabledAccounts()) {
    const err = state[acc.email]?.error;
    if (!err) continue;
    const n = el("div", "notice");
    n.style.setProperty("--c", acc.color);
    if (err instanceof NeedsLoginError) {
      n.append(avatar(acc, "small"), " " + acc.email + ": " + err.message + " ");
      const b = el("button", "", "Reconectar");
      b.type = "button";
      b.onclick = async () => { b.disabled = true; await reconnect(acc); };
      n.append(b);
    } else {
      n.append(avatar(acc, "small"), " " + acc.email + ": " + err.message);
    }
    box.append(n);
  }
}

// Abre la ventana de Google para una cuenta y recarga solo esa cuenta,
// aunque haya otra actualización en marcha.
async function reconnect(acc) {
  try {
    await forgetToken(acc.email);
    await getToken(settings, acc.email, { interactive: true });
  } catch (e) {
    const why = e instanceof MissingScopeError ? e.message
      : "No se pudo conectar (" + e.message + "). Pulsa Reconectar para intentarlo otra vez.";
    for (const st of [inboxState, searchState])
      if (st[acc.email]) st[acc.email].error = new NeedsLoginError(acc.email, why);
    render();
    return false;
  }
  await loadAccount(acc, false, inboxState, "");
  if (query) await loadAccount(acc, false, searchState, query);
  render();
  updateTitle();
  browser.runtime.sendMessage({ type: "checkUnread" }).catch(() => {});
  return true;
}

function alertNotice(text) {
  const n = el("div", "notice", text);
  $("notices").prepend(n);
}

// Mezcla las listas de todas las cuentas. Para que el orden sea correcto,
// solo se muestran correos más nuevos que el más antiguo cargado de cada
// cuenta que todavía tiene más páginas.
function mergedItems() {
  const accs = enabledAccounts().filter(a => !hidden.has(a.email) && state[a.email] && !state[a.email].error);
  let cutoff = -Infinity;
  for (const a of accs) {
    const s = state[a.email];
    if (s.nextPageToken && s.items.length) cutoff = Math.max(cutoff, s.items[s.items.length - 1].date);
  }
  const all = accs.flatMap(a => state[a.email].items).filter(i => i.date >= cutoff);
  all.sort((x, y) => y.date - x.date);
  const q = query ? "" : $("search").value.trim().toLowerCase();
  if (!q) return all;
  return all.filter(i =>
    (i.from.name + " " + i.from.address + " " + i.subject + " " + i.snippet).toLowerCase().includes(q));
}

function renderList() {
  const byEmail = Object.fromEntries(settings.accounts.map(a => [a.email, a]));
  const items = mergedItems();
  const ul = $("list");
  ul.replaceChildren();
  for (const it of items) {
    const acc = byEmail[it.account];
    const li = el("li", "row" + (it.unread ? " unread" : "") + (selected.has(keyOf(it)) ? " selected" : ""));
    li.style.setProperty("--c", acc.color);
    const box = el("label", "pick");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = selected.has(keyOf(it));
    cb.setAttribute("aria-label", "Seleccionar: " + it.subject);
    cb.onchange = () => {
      cb.checked ? selected.add(keyOf(it)) : selected.delete(keyOf(it));
      li.classList.toggle("selected", cb.checked);
      renderBulk();
    };
    box.append(cb);
    li.append(box);
    const a = el("a", "row-link");
    a.href = gmailThreadUrl(it.account, it.threadId, it.inInbox !== false);
    a.target = "_blank";
    a.rel = "noopener";
    a.title = "Abrir en " + it.account;

    const from = el("span", "from", it.from.name);
    from.title = it.from.address;
    if (it.count > 1) from.append(el("span", "count", " " + it.count));

    const text = el("span", "text");
    text.append(el("span", "subject", it.subject), el("span", "snippet", " — " + decodeEntities(it.snippet)));

    const marks = el("span", "marks", (it.starred ? "★" : "") + (it.important ? "»" : ""));
    a.append(avatar(acc), marks, from, text, el("span", "acct", it.account), el("time", "date", formatDate(it.date)));
    li.append(a);
    ul.append(li);
  }
  const empty = $("empty");
  empty.hidden = items.length > 0 || loading;
  empty.textContent = query ? "No se encontraron correos para «" + query + "»." : "No hay correos para mostrar.";
  const anyMore = enabledAccounts().some(a => !hidden.has(a.email) && state[a.email]?.nextPageToken);
  $("more").hidden = !anyMore || loading;
  renderBulk();
}

// ---------- Selección y acciones por lote ----------
let acting = false;

function visibleSelected() {
  return mergedItems().filter(it => selected.has(keyOf(it)));
}

function renderBulk() {
  const visible = mergedItems();
  // Se olvidan las selecciones que ya no están en pantalla (filtro, cuenta oculta…).
  const keys = new Set(visible.map(keyOf));
  for (const k of [...selected]) if (!keys.has(k)) selected.delete(k);
  const n = selected.size;
  const all = $("selectAll");
  all.checked = n > 0 && n === visible.length;
  all.indeterminate = n > 0 && n < visible.length;
  all.disabled = !visible.length || acting;
  $("selCount").textContent = n ? n + (n === 1 ? " seleccionado" : " seleccionados") : "Seleccionar todo";
  $("actRead").disabled = !n || acting;
  $("actArchive").disabled = !n || acting;
}

async function runAction(action) {
  const items = visibleSelected();
  if (!items.length || acting) return;
  acting = true;
  renderBulk();
  $("status").textContent = (action === "read" ? "Marcando como leído" : "Archivando") + " " + items.length + "…";
  settings = await loadSettings();
  const failed = await modifyThreads(settings, items, action);
  const failedKeys = new Set(failed.map(f => keyOf(f.item)));
  for (const it of items) {
    if (failedKeys.has(keyOf(it))) continue;
    // La selección se mantiene, para poder encadenar acciones (leído y luego archivar).
    const inb = inboxState[it.account];
    if (inb && action === "archive") inb.items = inb.items.filter(x => x.threadId !== it.threadId);
    for (const st of [inboxState, searchState]) {
      const x = st[it.account]?.items.find(x => x.threadId === it.threadId);
      if (!x) continue;
      if (action === "read") x.unread = false;
      else x.inInbox = false; // en la búsqueda sigue visible, ya archivado
    }
  }
  acting = false;
  const ok = items.length - failed.length;
  $("status").textContent = (action === "read" ? "Marcados como leídos: " : "Archivados: ") + ok +
    (failed.length ? " · fallaron " + failed.length : "");
  for (const f of failed) {
    if (f.error instanceof NeedsLoginError && state[f.item.account]) state[f.item.account].error = f.error;
  }
  render();
  if (failed.length && !failed.some(f => f.error instanceof NeedsLoginError))
    alertNotice("No se pudo " + (action === "read" ? "marcar" : "archivar") + " " + failed.length + ": " + failed[0].error.message);
  updateTitle();
  browser.runtime.sendMessage({ type: "checkUnread" }).catch(() => {});
}

function decodeEntities(s) {
  const t = document.createElement("textarea");
  t.innerHTML = s;
  return t.value;
}

function render() {
  renderChips();
  renderNotices();
  renderList();
}

async function loadAccount(acc, append, target = state, q = query) {
  const prev = target[acc.email];
  const token = append ? prev?.nextPageToken : null;
  try {
    const page = await fetchInboxPage(settings, acc, token, 20, q);
    const items = append ? prev.items.concat(page.items) : page.items;
    target[acc.email] = { items, nextPageToken: page.nextPageToken, error: null };
  } catch (e) {
    target[acc.email] = { items: prev?.items || [], nextPageToken: prev?.nextPageToken || null, error: e };
  }
  if (target === state) render(); else renderChips();
}

// ---------- Búsqueda en todas las cuentas ----------
let searchSeq = 0;
async function runSearch(text) {
  text = (text || "").trim();
  if (!text) { exitSearch(); return; }
  const seq = ++searchSeq;
  query = text;
  state = searchState;
  for (const k of Object.keys(searchState)) delete searchState[k];
  selected.clear();
  $("searchBar").hidden = false;
  $("searchLabel").textContent = "Buscando «" + text + "» en todas tus cuentas…";
  render();
  settings = await loadSettings();
  await Promise.all(enabledAccounts().map(a => loadAccount(a, false, searchState, text)));
  if (seq !== searchSeq || query !== text) return;
  const n = enabledAccounts().reduce((s, a) => s + (searchState[a.email]?.items.length || 0), 0);
  $("searchLabel").textContent = "Resultados de «" + text + "» en todas tus cuentas" +
    (n ? "" : ": ninguno");
  render();
}

function exitSearch() {
  searchSeq++;
  query = "";
  state = inboxState;
  selected.clear();
  $("search").value = "";
  $("searchBar").hidden = true;
  render();
}

async function refresh() {
  if (loading) return;
  loading = true;
  $("status").textContent = "Actualizando…";
  $("refresh").disabled = true;
  settings = await loadSettings();
  await Promise.all(enabledAccounts().map(a => loadAccount(a, false, inboxState, "")));
  loading = false;
  $("refresh").disabled = false;
  $("status").textContent = "Actualizado a las " +
    new Date().toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" }) +
    " · versión " + browser.runtime.getManifest().version;
  render();
  updateTitle();
  browser.runtime.sendMessage({ type: "checkUnread" }).catch(() => {});
}

async function loadMore() {
  if (loading) return;
  loading = true;
  $("more").disabled = true;
  const accs = enabledAccounts().filter(a => !hidden.has(a.email) && state[a.email]?.nextPageToken);
  await Promise.all(accs.map(a => loadAccount(a, true)));
  loading = false;
  $("more").disabled = false;
  render();
}

function updateTitle() {
  const n = enabledAccounts().reduce((s, a) => s + (inboxState[a.email]?.items || []).filter(i => i.unread).length, 0);
  document.title = (n ? "(" + n + ") " : "") + "ALL IN";
}

function schedule() {
  clearInterval(timer);
  const min = Math.max(1, Number(settings.refreshMinutes) || 5);
  timer = setInterval(refresh, min * 60000);
}

async function init() {
  settings = await loadSettings();
  $("refresh").onclick = refresh;
  $("more").onclick = loadMore;
  $("search").oninput = () => { if (!query) renderList(); };
  $("search").onkeydown = e => {
    if (e.key === "Enter") runSearch($("search").value);
    if (e.key === "Escape" && query) exitSearch();
  };
  $("searchAll").onclick = () => runSearch($("search").value);
  $("exitSearch").onclick = exitSearch;
  $("actRead").onclick = () => runAction("read");
  $("actArchive").onclick = () => runAction("archive");
  $("selectAll").onchange = () => {
    if ($("selectAll").checked) mergedItems().forEach(it => selected.add(keyOf(it)));
    else selected.clear();
    renderList();
  };
  render();
  await refresh();
  schedule();
  // Si cambias colores o cuentas en la configuración, se aplica al momento.
  browser.storage.onChanged.addListener(async (changes, area) => {
    if (area !== "local" || !changes.settings) return;
    const before = enabledAccounts().map(a => a.email).join();
    settings = await loadSettings();
    schedule();
    if (enabledAccounts().map(a => a.email).join() !== before) refresh();
    else render();
  });
}

init();
