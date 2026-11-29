// Panneau VPS Orion — bureau façon ordinateur : fenêtres, barre des tâches, menu Démarrer, notifications.
// Aucune dépendance. Toutes les actions passent par l'API du panneau.

// ================================================================ Outils
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const mb = (b) => (b == null ? '—' : b >= 1073741824 ? `${(b / 1073741824).toFixed(1).replace('.', ',')} Go` : `${Math.round(b / 1048576)} Mo`);
const size = (b) => (b < 1024 ? `${b} o` : b < 1048576 ? `${(b / 1024).toFixed(0)} Ko` : mb(b));
const dur = (ms) => { const s = Math.floor(ms / 1000); if (s < 60) return `${s} s`; if (s < 3600) return `${Math.floor(s / 60)} min`; if (s < 86400) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`; return `${Math.floor(s / 86400)} j ${Math.floor((s % 86400) / 3600)} h`; };
const date = (t) => (t ? new Date(t).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '—');
const ago = (t) => (t ? `il y a ${dur(Date.now() - t)}` : '—');
const nf = (n) => Number(n || 0).toLocaleString('fr-FR');
const pctCls = (p) => (p > 90 ? 'bad' : p > 75 ? 'warn' : '');
const STATUS = { online: 'En ligne', stopped: 'Arrêtée', errored: 'En erreur', launching: 'Démarrage…', stopping: 'Arrêt…', 'waiting restart': 'Redémarre…' };
const COLORS = ['#ff7a2f', '#6eaaff', '#4ade80', '#c084fc', '#f5a524', '#f472b6', '#2dd4bf', '#a3e635'];
const touch = matchMedia('(pointer:coarse)').matches;
const mobile = () => innerWidth <= 760;
const store = { get: (k, d) => { try { return JSON.parse(localStorage.getItem(`op:${k}`)) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(`op:${k}`, JSON.stringify(v)); } catch { /* navigation privée */ } } };

function toast(text, kind = '') {
  const t = document.createElement('div');
  t.className = `toast ${kind}`;
  t.textContent = text;
  $('#toasts').append(t);
  setTimeout(() => t.remove(), kind === 'bad' ? 7000 : 4500);
}

async function api(path, { method = 'GET', body, raw } = {}) {
  const res = await fetch(path, {
    method, credentials: 'same-origin',
    headers: { ...(method !== 'GET' ? { 'X-Panel': '1' } : {}), ...(body !== undefined && !raw ? { 'Content-Type': 'application/json' } : {}), ...(raw ? { 'Content-Type': 'application/octet-stream' } : {}) },
    body: raw || (body !== undefined ? JSON.stringify(body) : undefined),
  });
  if (res.status === 401 && !path.startsWith('/api/login')) { renderLogin(); throw new Error('Session expirée'); }
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || `Erreur ${res.status}`);
  return j;
}
const post = (p, body = {}) => api(p, { method: 'POST', body });
const put = (p, body = {}) => api(p, { method: 'PUT', body });
const del = (p) => api(p, { method: 'DELETE' });
const tryDo = async (fn, okMsg) => { try { const r = await fn(); if (okMsg) toast(okMsg, 'ok'); return r; } catch (e) { toast(e.message, 'bad'); return null; } };

// Boîte de dialogue (remplace confirm/prompt) ; fields : [{ name, label, type, value, placeholder, options, full }]
function dialog({ title, text = '', fields = null, ok = 'Valider', cancel = 'Annuler', danger = false, html = '' }) {
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'dlg-back';
    back.innerHTML = `<form class="dlg"><h3>${esc(title)}</h3>${text ? `<p>${esc(text)}</p>` : ''}${html}
      ${fields ? `<div class="form">${fields.map((f) => f.type === 'checkbox'
        ? `<label class="chk full"><input type="checkbox" name="${f.name}" ${f.value ? 'checked' : ''}/> ${esc(f.label)}</label>`
        : f.type === 'select' ? `<label class="${f.full !== false ? 'full' : ''}">${esc(f.label)}<select class="field" name="${f.name}" style="width:100%">${f.options.map((o) => `<option value="${esc(o[0])}" ${o[0] === f.value ? 'selected' : ''}>${esc(o[1])}</option>`).join('')}</select></label>`
        : f.type === 'textarea' ? `<label class="full">${esc(f.label)}<textarea class="field ${f.mono ? 'mono' : ''}" name="${f.name}" placeholder="${esc(f.placeholder || '')}">${esc(f.value || '')}</textarea></label>`
        : `<label class="${f.full !== false ? 'full' : ''}">${esc(f.label)}<input class="field ${f.mono ? 'mono' : ''}" name="${f.name}" type="${f.type || 'text'}" value="${esc(f.value ?? '')}" placeholder="${esc(f.placeholder || '')}" ${f.required ? 'required' : ''} autocomplete="off" /></label>`).join('')}</div>` : ''}
      <div class="btns">${cancel ? `<button type="button" class="btn" data-c>${esc(cancel)}</button>` : ''}<button class="btn ${danger ? 'bad' : 'pri'}">${esc(ok)}</button></div></form>`;
    document.body.append(back);
    const form = $('form', back);
    const done = (v) => { back.remove(); resolve(v); };
    $('[data-c]', back)?.addEventListener('click', () => done(null));
    back.addEventListener('mousedown', (e) => { if (e.target === back) done(null); });
    form.addEventListener('keydown', (e) => { if (e.key === 'Escape') done(null); });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!fields) return done(true);
      const out = {};
      for (const f of fields) { const el = form.elements[f.name]; out[f.name] = f.type === 'checkbox' ? el.checked : el.value; }
      done(out);
    });
    setTimeout(() => (form.querySelector('input:not([type=checkbox]),textarea,select') || form.querySelector('.btn.pri,.btn.bad'))?.focus(), 30);
  });
}
const confirmBox = (title, text, ok = 'Confirmer', danger = true) => dialog({ title, text, ok, danger });

// ================================================================ Données partagées (rafraîchies toutes les 5 s)
let OV = null;
const ovSubs = new Set();
const onOverview = (fn) => { ovSubs.add(fn); if (OV) fn(OV); return () => ovSubs.delete(fn); };
async function pollOverview() {
  try { OV = await api('/api/overview'); } catch { return; }
  for (const fn of ovSubs) { try { fn(OV); } catch (e) { console.error(e); } }
}

// ================================================================ Gestionnaire de fenêtres
const wins = new Map();
let zTop = 100;
let focused = null;

function openWin(id, { title, icon = '🗔', w = 860, h = 560, flush = false, render, sub = '' }) {
  if (wins.has(id)) { const win = wins.get(id); win.restore(); win.focus(); return win; }
  const kind = id.split(':')[0];
  const el = document.createElement('div');
  el.className = 'win';
  el.innerHTML = `<div class="tbar"><span class="ic">${icon}</span><div class="t">${esc(title)}<small>${esc(sub)}</small></div>
    <button class="wbtn mn" title="Réduire" aria-label="Réduire">—</button><button class="wbtn mx" title="Agrandir" aria-label="Agrandir">▢</button><button class="wbtn x" title="Fermer" aria-label="Fermer">✕</button></div>
    <div class="wbody ${flush ? 'flush' : ''}"></div><div class="grip"></div>`;
  const desk = $('#desk');
  // Position : dernière taille connue pour ce type de fenêtre, en cascade
  const g = store.get(`g:${kind}`, null);
  const n = wins.size;
  const W = Math.min(g?.w || w, desk.clientWidth - 20), H = Math.min(g?.h || h, desk.clientHeight - 20);
  const L = Math.max(10, Math.min((g?.x ?? (desk.clientWidth - W) / 2 + (n % 6) * 26 - 60), desk.clientWidth - W - 10));
  const T = Math.max(10, Math.min((g?.y ?? (desk.clientHeight - H) / 2 + (n % 6) * 26 - 40), desk.clientHeight - H - 10));
  Object.assign(el.style, { left: `${L}px`, top: `${T}px`, width: `${W}px`, height: `${H}px` });
  if (g?.max) el.classList.add('max');
  desk.append(el);

  const win = {
    id, el, title, icon, body: $('.wbody', el), timers: [], cleanups: [],
    every(ms, fn) { fn(); this.timers.push(setInterval(fn, ms)); },
    later(fn) { this.cleanups.push(fn); },
    setTitle(t, s = '') { this.title = t; $('.t', el).innerHTML = `${esc(t)}<small>${esc(s)}</small>`; renderTasks(); },
    focus() { el.style.zIndex = ++zTop; focused = win; $$('.win').forEach((x) => x.classList.toggle('blur', x !== el)); renderTasks(); },
    minimize() { el.classList.add('min'); if (focused === win) focused = null; renderTasks(); },
    restore() { el.classList.remove('min'); },
    toggleMax() { el.classList.toggle('max'); save(); },
    async close() {
      if (win.beforeClose && !(await win.beforeClose())) return;
      win.timers.forEach(clearInterval); win.cleanups.forEach((f) => { try { f(); } catch { /* rien */ } });
      el.classList.add('closing'); setTimeout(() => el.remove(), 140);
      wins.delete(id); if (focused === win) focused = null; renderTasks();
    },
    rerender() { win.timers.forEach(clearInterval); win.timers = []; win.cleanups.forEach((f) => f()); win.cleanups = []; render(win.body, win); },
  };
  const save = () => { if (mobile()) return; store.set(`g:${kind}`, { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight, max: el.classList.contains('max') }); };
  $('.mn', el).onclick = () => win.minimize();
  $('.mx', el).onclick = () => win.toggleMax();
  $('.x', el).onclick = () => win.close();
  $('.tbar', el).addEventListener('dblclick', (e) => { if (!e.target.closest('.wbtn')) win.toggleMax(); });
  el.addEventListener('pointerdown', () => { if (focused !== win) win.focus(); }, true);

  // Déplacer
  $('.tbar', el).addEventListener('pointerdown', (e) => {
    if (e.target.closest('.wbtn') || mobile() || e.button !== 0) return;
    const sx = e.clientX, sy = e.clientY, ox = el.offsetLeft, oy = el.offsetTop;
    let moved = false;
    const mv = (ev) => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (!moved && Math.abs(dx) + Math.abs(dy) < 4) return;
      if (!moved && el.classList.contains('max')) { el.classList.remove('max'); }
      moved = true;
      el.style.left = `${Math.max(-el.offsetWidth + 80, Math.min(ox + dx, desk.clientWidth - 80))}px`;
      el.style.top = `${Math.max(0, Math.min(oy + dy, desk.clientHeight - 40))}px`;
    };
    const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); if (moved) save(); };
    addEventListener('pointermove', mv); addEventListener('pointerup', up);
  });
  // Redimensionner
  $('.grip', el).addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const sx = e.clientX, sy = e.clientY, ow = el.offsetWidth, oh = el.offsetHeight;
    const mv = (ev) => { el.style.width = `${Math.max(320, ow + ev.clientX - sx)}px`; el.style.height = `${Math.max(200, oh + ev.clientY - sy)}px`; };
    const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); save(); };
    addEventListener('pointermove', mv); addEventListener('pointerup', up);
  });

  wins.set(id, win);
  win.focus();
  try { render(win.body, win); } catch (e) { win.body.innerHTML = `<p class="bad-t">${esc(e.message)}</p>`; }
  return win;
}

function renderTasks() {
  const bar = $('#tasks');
  if (!bar) return;
  bar.innerHTML = [...wins.values()].map((w) => `<button class="task ${focused === w && !w.el.classList.contains('min') ? 'on' : ''}" data-w="${esc(w.id)}" title="${esc(w.title)}"><b>${w.icon}</b><span>${esc(w.title)}</span></button>`).join('');
  $$('.task', bar).forEach((b) => { b.onclick = () => { const w = wins.get(b.dataset.w); if (!w) return; if (focused === w && !w.el.classList.contains('min')) w.minimize(); else { w.restore(); w.focus(); } }; });
}

// ================================================================ Applications du bureau
const APPS = [
  { id: 'moniteur', icon: '📊', title: 'Moniteur', open: winMonitor },
  { id: 'apps', icon: '🧩', title: 'Applications', open: winApps },
  { id: 'memoire', icon: '🧠', title: 'Mémoire', open: winMemory },
  { id: 'fichiers', icon: '📁', title: 'Fichiers', open: () => winFiles() },
  { id: 'env', icon: '🔐', title: 'Variables .env', open: winEnv },
  { id: 'github', icon: '🐙', title: 'GitHub', open: winGithub },
  { id: 'nginx', icon: '🌐', title: 'Nginx', open: winNginx },
  { id: 'ports', icon: '🔌', title: 'Ports', open: winPorts },
  { id: 'stats', icon: '📈', title: 'Statistiques', open: winStats },
  { id: 'alertes', icon: '🔔', title: 'Alertes', open: winAlerts },
  { id: 'journal', icon: '📜', title: 'Journal', open: winJournal },
  { id: 'reglages', icon: '⚙️', title: 'Réglages', open: winSettings },
];
const launch = (id) => { closeMenus(); APPS.find((a) => a.id === id)?.open(); };

// ================================================================ Connexion
async function renderLogin() {
  stopAll();
  let codeOnly = false;
  try { codeOnly = !!(await (await fetch('/api/login-mode')).json()).codeOnly; } catch { /* ancien serveur */ }
  if (codeOnly) {
    document.body.innerHTML = `<div class="wall"></div><div class="login"><form class="card" id="lf">
    <div class="brand"><img src="/assets/icon.svg" alt="" /><div>PANNEAU VPS<small>Orion</small></div></div>
    <label class="lbl">Code à 6 chiffres de ton appli<input class="field mono" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required autofocus /></label>
    <button class="btn pri" style="justify-content:center">Ouvrir la session</button>
    <p class="muted small" id="lerr" style="margin:0"></p></form></div><div id="toasts"></div>`;
    $('#lf').onsubmit = async (e) => {
      e.preventDefault();
      try { await post('/api/login', Object.fromEntries(new FormData(e.target))); boot(); }
      catch (err) { $('#lerr').textContent = err.message; }
    };
    return;
  }
  document.body.innerHTML = `<div class="wall"></div><div class="login"><form class="card" id="lf">
    <div class="brand"><img src="/assets/icon.svg" alt="" /><div>PANNEAU VPS<small>Orion</small></div></div>
    <label class="lbl">Identifiant<input class="field" name="user" autocomplete="username" required /></label>
    <label class="lbl">Mot de passe<input class="field" name="password" type="password" autocomplete="current-password" required /></label>
    <label class="lbl">Code à 6 chiffres<input class="field mono" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" /></label>
    <button class="btn pri" style="justify-content:center">Ouvrir la session</button>
    <p class="muted small" id="lerr" style="margin:0"></p></form></div><div id="toasts"></div>`;
  $('#lf').onsubmit = async (e) => {
    e.preventDefault();
    try { await post('/api/login', Object.fromEntries(new FormData(e.target))); boot(); }
    catch (err) { $('#lerr').textContent = err.message; }
  };
}

// ================================================================ Bureau
let globalTimers = [];
function stopAll() { globalTimers.forEach(clearInterval); globalTimers = []; for (const w of wins.values()) { w.timers.forEach(clearInterval); w.cleanups.forEach((f) => { try { f(); } catch { /* rien */ } }); } wins.clear(); ovSubs.clear(); }

let ME = {};
async function boot() {
  try { ME = await api('/api/me'); } catch { return renderLogin(); }
  stopAll();
  document.body.classList.toggle('open-mode', !!ME.open);
  document.body.innerHTML = `
    <div class="desk" id="desk"><div class="wall"><div class="mark"><b>ORION</b>${esc(ME.host || '')}</div></div>
      <div class="widget" id="widget"></div>
      <div class="icons" id="icons">${APPS.map((a) => `<button class="dicon" data-app="${a.id}"><div class="g">${a.icon}</div><span>${esc(a.title)}</span></button>`).join('')}</div>
    </div>
    <div class="taskbar">
      <button class="start" id="startBtn"><img src="/assets/icon.svg" alt="" /><b>ORION</b></button>
      <div class="tasks" id="tasks"></div>
      <div class="tray">
        <button id="trayMeters" class="hide-m" title="Processeur / mémoire"><div class="meter"><i><b id="mCpu"></b></i><i><b id="mMem"></b></i></div></button>
        <button class="bell" id="bellBtn" title="Notifications">🔔<em id="bellN" hidden></em></button>
        <button id="clockBtn"><div class="tclock" id="tclock"></div></button>
      </div>
    </div>
    ${ME.open ? '<div class="banner">🔓 Mode test sans mot de passe : quiconque a l’adresse a accès à tout</div>' : ''}
    <div id="toasts" aria-live="polite"></div>`;
  $$('#icons .dicon').forEach((b) => {
    if (touch) b.onclick = () => launch(b.dataset.app);
    else {
      b.onclick = () => { $$('#icons .dicon').forEach((x) => x.classList.toggle('sel', x === b)); };
      b.ondblclick = () => launch(b.dataset.app);
      b.onkeydown = (e) => { if (e.key === 'Enter') launch(b.dataset.app); };
    }
  });
  $('#desk').addEventListener('pointerdown', (e) => { if (e.target.closest('.wall') || e.target.id === 'icons') $$('#icons .dicon').forEach((x) => x.classList.remove('sel')); closeMenus(); });
  $('#startBtn').onclick = (e) => { e.stopPropagation(); toggleStart(); };
  $('#bellBtn').onclick = (e) => { e.stopPropagation(); toggleNotifs(); };
  $('#clockBtn').onclick = () => launch('stats');
  $('#trayMeters').onclick = () => launch('moniteur');
  document.addEventListener('keydown', onKeys);

  const tick = () => {
    const d = new Date();
    $('#tclock').innerHTML = `${d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}<br><span class="muted" style="font-size:11px">${d.toLocaleDateString('fr-FR')}</span>`;
    const wc = $('#widget .clock'); if (wc) wc.textContent = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  };
  tick(); globalTimers.push(setInterval(tick, 10e3));
  onOverview(paintTray);
  pollOverview(); globalTimers.push(setInterval(pollOverview, 5000));
  pollNotifs(true); globalTimers.push(setInterval(() => pollNotifs(false), 15000));

  // Réouvrir les fenêtres de la dernière session
  for (const id of store.get('open', ['moniteur'])) if (APPS.find((a) => a.id === id) && !mobile()) launch(id);
  addEventListener('beforeunload', () => store.set('open', [...wins.keys()].filter((k) => APPS.find((a) => a.id === k))));
}

function paintTray(d) {
  const s = d.system;
  const memP = (s.mem.used / s.mem.total) * 100;
  const set = (id, p) => { const b = $(id); if (b) { b.style.width = `${p}%`; b.style.background = p > 90 ? 'var(--bad)' : p > 75 ? 'var(--warn)' : 'var(--ok)'; } };
  set('#mCpu', s.cpu); set('#mMem', memP);
  const tm = $('#trayMeters'); if (tm) tm.title = `Processeur ${s.cpu} % · Mémoire ${Math.round(memP)} %`;
  const w = $('#widget');
  if (!w) return;
  const now = new Date();
  w.innerHTML = `<div class="clock">${now.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</div>
    <div class="date">${now.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })} · ${esc(s.hostname)}</div>
    <div class="row"><span>Processeur</span><span>${s.cpu} %</span></div><div class="bar"><i class="${pctCls(s.cpu)}" style="width:${s.cpu}%"></i></div>
    <div class="row"><span>Mémoire</span><span>${mb(s.mem.used)} / ${mb(s.mem.total)}</span></div><div class="bar"><i class="${pctCls(memP)}" style="width:${memP}%"></i></div>
    ${s.disk ? `<div class="row"><span>Disque</span><span>${mb(s.disk.free)} libres</span></div><div class="bar"><i class="${pctCls((s.disk.used / s.disk.total) * 100)}" style="width:${(s.disk.used / s.disk.total) * 100}%"></i></div>` : ''}
    <div class="apps">${d.apps.map((a) => `<div><span class="dot ${esc(a.status.split(' ')[0])}"></span><b>${esc(a.label)}</b><span class="muted">${a.status === 'online' ? mb(a.memory) : esc(STATUS[a.status] || a.status)}</span></div>`).join('')}</div>`;
}

function onKeys(e) {
  if (e.key === 'Escape') closeMenus();
  if ((e.ctrlKey || e.metaKey) && e.key === ' ') { e.preventDefault(); toggleStart(); }
}

// ----- Menu Démarrer -----
function closeMenus() { $('.startmenu')?.remove(); $('.notifs')?.remove(); $('#startBtn')?.classList.remove('on'); }
function toggleStart() {
  if ($('.startmenu')) return closeMenus();
  closeMenus();
  const m = document.createElement('div');
  m.className = 'startmenu';
  m.innerHTML = `<input class="field" placeholder="Rechercher une application…" id="smq" />
    <div class="grid" id="smg"></div>
    <div class="foot"><img src="/assets/icon.svg" alt="" style="width:30px" /><div class="grow"><b>${esc(ME.user || 'admin')}</b><div class="muted small">${esc(ME.host || '')}${ME.open ? ' · sans mot de passe' : ''}</div></div>
      ${ME.open ? '' : '<button class="btn sm" id="smout">⏻ Fermer la session</button>'}</div>`;
  document.body.append(m);
  $('#startBtn').classList.add('on');
  m.addEventListener('pointerdown', (e) => e.stopPropagation());
  const paint = (q = '') => {
    $('#smg', m).innerHTML = APPS.filter((a) => a.title.toLowerCase().includes(q.toLowerCase())).map((a) => `<button class="dicon" data-app="${a.id}"><div class="g">${a.icon}</div><span>${esc(a.title)}</span></button>`).join('');
    $$('#smg .dicon', m).forEach((b) => { b.onclick = () => launch(b.dataset.app); });
  };
  paint();
  $('#smq', m).oninput = (e) => paint(e.target.value);
  $('#smq', m).onkeydown = (e) => { if (e.key === 'Enter') $('#smg .dicon', m)?.click(); };
  if (!touch) $('#smq', m).focus();
  $('#smout', m)?.addEventListener('click', async () => { await post('/api/logout').catch(() => {}); renderLogin(); });
}

// ----- Notifications -----
const LV = { danger: '🔴', warn: '🟠', ok: '🟢', info: '🔵' };
let lastEvents = [];
async function pollNotifs(first) {
  let d;
  try { d = await api('/api/alerts'); } catch { return; }
  const seen = store.get('seen', 0);
  const prevTop = lastEvents[0]?.at || (first ? Infinity : 0);
  lastEvents = d.events;
  if (!first) for (const e of d.events.filter((x) => x.at > prevTop).slice(0, 3).reverse()) toast(`${LV[e.level] || ''} ${e.title}`, e.level === 'danger' ? 'bad' : e.level === 'warn' ? 'warn' : e.level === 'ok' ? 'ok' : '');
  const unread = d.events.filter((e) => e.at > seen).length;
  const n = $('#bellN');
  if (n) { n.hidden = !unread; n.textContent = unread > 99 ? '99+' : unread; }
  if ($('.notifs')) paintNotifs();
}
function paintNotifs() {
  const m = $('.notifs');
  if (!m) return;
  m.innerHTML = `<div style="display:flex;align-items:center;justify-content:space-between;margin:0 4px 6px"><b>Notifications</b><button class="btn sm" id="nAll">Tout voir</button></div>
    ${lastEvents.slice(0, 30).map((e) => `<div class="ev"><div>${LV[e.level] || '•'}</div><div style="flex:1;min-width:0"><b>${esc(e.title)}</b><div class="muted small" style="white-space:pre-wrap;max-height:60px;overflow:hidden">${esc(String(e.text).replace(/```/g, '').slice(0, 220))}</div></div><div class="t">${new Date(e.at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</div></div>`).join('') || '<div class="empty">Rien à signaler 🎉</div>'}`;
  $('#nAll', m).onclick = () => launch('alertes');
}
function toggleNotifs() {
  if ($('.notifs')) return closeMenus();
  closeMenus();
  const m = document.createElement('div');
  m.className = 'notifs';
  m.addEventListener('pointerdown', (e) => e.stopPropagation());
  document.body.append(m);
  paintNotifs();
  store.set('seen', lastEvents[0]?.at || Date.now());
  const n = $('#bellN'); if (n) n.hidden = true;
}

// ================================================================ Actions communes
async function appAction(a, act) {
  const verbs = { stop: 'Arrêter', restart: 'Redémarrer', start: 'Démarrer', reload: 'Recharger' };
  if (act !== 'start' && !(await confirmBox(`${verbs[act]} « ${a.label || a.name} » ?`, act === 'stop' ? 'L’application s’arrête complètement (le site ne répond plus / le bot passe hors ligne) jusqu’à ce que tu la redémarres.' : '', verbs[act], act === 'stop'))) return;
  const r = await tryDo(() => post(`/api/apps/${encodeURIComponent(a.name)}/${act}`));
  if (r) toast(`${a.label || a.name} : ${act === 'stop' ? 'arrêtée' : act === 'start' ? 'démarrée' : 'redémarrée'}${r.killed ? ` (${r.killed} processus restant(s) arrêté(s) de force)` : ''}.`, 'ok');
  if (r?.still) {
    const go = await dialog({ title: `Le port ${r.still.port} répond encore`, text: `pm2 a bien arrêté « ${a.label || a.name} », mais un autre programme (${r.still.process}, pid ${r.still.pid}) garde le port ${r.still.port} ouvert : c’est lui qui fait encore marcher le site. Souvent une ancienne copie lancée à la main.`, ok: 'Arrêter ce programme', danger: true });
    if (go) await tryDo(() => post('/api/ports/kill', { pid: r.still.pid }), `Programme ${r.still.pid} arrêté.`);
  }
  pollOverview();
}
function bindAppBtns(root, list) {
  $$('[data-act]', root).forEach((b) => { b.onclick = (e) => { e.stopPropagation(); const a = list.find((x) => x.name === b.dataset.n); if (a) appAction(a, b.dataset.act); }; });
  $$('[data-open-app]', root).forEach((b) => { b.onclick = (e) => { e.stopPropagation(); winApp(b.dataset.openApp); }; });
}
const actBtns = (a, cls = 'sm') => a.status === 'online'
  ? `<button class="btn ${cls}" data-act="restart" data-n="${esc(a.name)}">🔄 Redémarrer</button>${a.self ? '' : `<button class="btn ${cls}" data-act="stop" data-n="${esc(a.name)}">⏹ Arrêter</button>`}`
  : `<button class="btn ${cls} pri" data-act="start" data-n="${esc(a.name)}">▶ Démarrer</button>`;

// Fenêtre de suivi d'une tâche longue (mise à jour, clonage, certificat…)
function winJob(id, title = 'Tâche') {
  openWin(`job:${id}`, { title, icon: '⏳', w: 760, h: 480, render(body, win) {
    body.innerHTML = '<div class="log" id="jo" style="height:100%"></div>';
    const t = setInterval(async () => {
      let j;
      try { j = await api(`/api/jobs/${encodeURIComponent(id)}`); } catch { clearInterval(t); return; }
      const o = $('#jo', body); const bottom = o.scrollTop + o.clientHeight >= o.scrollHeight - 30;
      o.textContent = j.out || '…'; if (bottom) o.scrollTop = o.scrollHeight;
      if (j.status !== 'running') {
        clearInterval(t);
        win.setTitle(j.status === 'ok' ? `✅ ${title}` : `❌ ${title}`, j.status === 'ok' ? 'terminé' : `échec (code ${j.code})`);
        toast(`${title} : ${j.status === 'ok' ? 'terminé' : 'échec'}`, j.status === 'ok' ? 'ok' : 'bad');
        pollOverview();
      }
    }, 1200);
    win.timers.push(t);
  } });
}

// ================================================================ Moniteur
function spark(hist, key, color) {
  if (hist.length < 2) return '<p class="muted small">Les courbes apparaissent après quelques minutes.</p>';
  const w = 300, h = 56, t0 = hist[0].t, t1 = hist.at(-1).t;
  const pts = hist.map((p) => `${(((p.t - t0) / (t1 - t0 || 1)) * w).toFixed(1)},${(h - (p[key] / 100) * h).toFixed(1)}`).join(' ');
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><polyline points="0,${h} ${pts} ${w},${h}" fill="${color}22" stroke="none"/><polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>`;
}
function winMonitor() {
  openWin('moniteur', { title: 'Moniteur', icon: '📊', w: 1000, h: 660, render(body, win) {
    body.innerHTML = '<p class="muted">Chargement…</p>';
    win.later(onOverview((d) => {
      const s = d.system;
      const memP = (s.mem.used / s.mem.total) * 100;
      const diskP = s.disk ? (s.disk.used / s.disk.total) * 100 : 0;
      const swapP = s.swap.total ? (s.swap.used / s.swap.total) * 100 : 0;
      win.setTitle('Moniteur', `${s.hostname} · allumé depuis ${dur(s.uptime * 1000)}`);
      const loans = Object.entries(d.loans || {});
      body.innerHTML = `
        ${d.jobs.length ? `<div class="notice">⏳ En cours : ${d.jobs.map((j) => `<a href="#" data-job="${esc(j.id)}">${esc(j.name)}</a>`).join(', ')}</div>` : ''}
        ${loans.length ? `<div class="notice info">🧠 RAM prêtée en ce moment : ${loans.map(([k, l]) => `<b>${esc(d.apps.find((a) => a.name === k)?.label || k)}</b> +${l.mb} Mo`).join(' · ')}</div>` : ''}
        <div class="grid g4">
          <div class="card tile"><div class="k">Processeur</div><div class="v">${s.cpu} %<small> · charge ${s.load[0].toFixed(2)} · ${s.cpus} cœurs</small></div><div class="bar"><i class="${pctCls(s.cpu)}" style="width:${s.cpu}%"></i></div></div>
          <div class="card tile"><div class="k">Mémoire</div><div class="v">${mb(s.mem.used)}<small> / ${mb(s.mem.total)}</small></div><div class="bar"><i class="${pctCls(memP)}" style="width:${memP}%"></i></div></div>
          <div class="card tile"><div class="k">Disque</div><div class="v">${s.disk ? mb(s.disk.free) : '—'}<small> libres</small></div><div class="bar"><i class="${pctCls(diskP)}" style="width:${diskP}%"></i></div></div>
          <div class="card tile"><div class="k">Swap</div><div class="v">${s.swap.total ? mb(s.swap.used) : 'Aucun'}<small>${s.swap.total ? ` / ${mb(s.swap.total)}` : ''}</small></div><div class="bar"><i class="${pctCls(swapP)}" style="width:${swapP}%"></i></div></div>
        </div>
        <div class="grid g2" style="margin-top:12px">
          <div class="card"><h3>Processeur · 24 h</h3>${spark(d.history, 'cpu', '#ff7a2f')}</div>
          <div class="card"><h3>Mémoire · 24 h</h3>${spark(d.history, 'mem', '#6eaaff')}</div>
        </div>
        <h2 style="margin:18px 0 10px">Applications</h2>
        <div class="grid g3">${d.apps.map((a) => {
          const lim = a.limit || a.maxMemory;
          const p = lim ? Math.min(100, (a.memory / lim) * 100) : 0;
          return `<div class="card" style="display:grid;gap:10px">
            <div style="display:flex;align-items:center;gap:9px"><span class="dot ${esc(a.status.split(' ')[0])}"></span><b style="flex:1">${esc(a.label)}</b><span class="muted small">${esc(STATUS[a.status] || a.status)}</span></div>
            <div><div class="muted small" style="display:flex;justify-content:space-between"><span>RAM</span><span>${mb(a.memory)}${lim ? ` / ${mb(lim)}` : ' · sans limite'}</span></div><div class="bar"><i class="${pctCls(p)}" style="width:${p}%"></i></div></div>
            <div class="muted small">${a.cpu} % CPU · ${a.status === 'online' ? `depuis ${dur(a.uptime)}` : '—'} · ${a.restarts} redémarrage(s)</div>
            <div class="btns">${actBtns(a)}<button class="btn sm" data-open-app="${esc(a.name)}">Ouvrir</button></div></div>`;
        }).join('') || '<p class="muted">Aucune application dans pm2.</p>'}</div>
        <p class="muted small" style="margin-top:14px">💾 ${s.backup ? `Dernière sauvegarde : ${esc(s.backup.name)} (${date(s.backup.at)}, ${size(s.backup.size)}) · ${s.backup.count} conservées` : 'Aucune sauvegarde trouvée.'}</p>`;
      bindAppBtns(body, d.apps);
      $$('[data-job]', body).forEach((l) => { l.onclick = (e) => { e.preventDefault(); winJob(l.dataset.job, 'Mise à jour'); }; });
    }));
  } });
}

// ================================================================ Applications
function winApps() {
  openWin('apps', { title: 'Applications', icon: '🧩', w: 900, h: 520, flush: true, render(body, win) {
    win.later(onOverview((d) => {
      body.innerHTML = `<div class="scroll"><table class="tbl"><thead><tr><th></th><th>Application</th><th>État</th><th>RAM</th><th class="hide-m">CPU</th><th class="hide-m">Depuis</th><th class="hide-m">Redém.</th><th></th></tr></thead><tbody>
        ${d.apps.map((a) => `<tr class="click" data-open-app="${esc(a.name)}"><td><span class="dot ${esc(a.status.split(' ')[0])}"></span></td>
          <td><b>${esc(a.label)}</b><div class="muted mono small">${esc(a.name)}${a.port ? ` · port ${esc(a.port)}` : ''}</div></td>
          <td>${esc(STATUS[a.status] || a.status)}</td><td>${mb(a.memory)}${a.limit || a.maxMemory ? ` <span class="muted">/ ${mb(a.limit || a.maxMemory)}</span>` : ''}</td>
          <td class="hide-m">${a.cpu} %</td><td class="hide-m">${a.status === 'online' ? dur(a.uptime) : '—'}</td><td class="hide-m">${a.restarts}</td>
          <td style="text-align:right;white-space:nowrap">${actBtns(a)}</td></tr>`).join('') || '<tr><td colspan="8" class="empty">Aucune application dans pm2.</td></tr>'}
        </tbody></table></div>`;
      bindAppBtns(body, d.apps);
    }));
  } });
}

function winApp(name) {
  openWin(`app:${name}`, { title: name, icon: '🧩', w: 960, h: 640, flush: true, render(body, win) {
    let a = OV?.apps.find((x) => x.name === name);
    const st = { type: 'out', offset: null, live: true, filter: '', errorsOnly: false, buf: '' };
    body.innerHTML = `<div class="wtool" id="ah"></div>
      <div style="padding:12px 14px;display:flex;flex-direction:column;gap:10px;flex:1;min-height:0;height:calc(100% - 56px)">
        <div class="kv small" id="ainfo"></div>
        <div class="tabs" style="margin:0"><button data-t="out" class="on">📜 Sortie</button><button data-t="err">🐞 Erreurs</button>
          <span style="flex:1"></span><input class="field" id="lf" placeholder="Filtrer…" style="width:150px;min-height:30px;padding:3px 10px;margin:3px 0" /></div>
        <div class="btns small"><label class="chk"><input type="checkbox" id="lerr" /> Lignes d’erreur seulement</label><label class="chk"><input type="checkbox" id="llive" checked /> En direct</label>
          <span style="flex:1"></span><a class="btn sm" id="ldl" href="#">⬇ Télécharger</a><button class="btn sm bad" id="lflush">Vider</button></div>
        <div class="log" id="log" style="flex:1"></div>
      </div>`;
    const head = () => {
      if (!a) { $('#ah', body).innerHTML = '<b>Application introuvable dans pm2.</b>'; return; }
      win.setTitle(a.label, STATUS[a.status] || a.status);
      $('#ah', body).innerHTML = `<span class="dot ${esc(a.status.split(' ')[0])}"></span><b>${esc(a.label)}</b><span class="muted small">${mb(a.memory)}${a.limit || a.maxMemory ? ` / ${mb(a.limit || a.maxMemory)}` : ''} · ${a.cpu} % CPU · ${a.status === 'online' ? `depuis ${dur(a.uptime)}` : '—'}</span><span class="grow"></span>
        ${actBtns(a)}${a.deploy ? '<button class="btn sm pri" id="deploy">⬆️ Mettre à jour</button>' : ''}<button class="btn sm" id="amem">🧠 RAM</button>`;
      bindAppBtns($('#ah', body), [a]);
      $('#amem', body).onclick = () => winMemory();
      $('#deploy', body)?.addEventListener('click', async () => {
        if (!(await confirmBox(`Mettre à jour « ${a.label} » ?`, `Commande : ${a.deploy}`, 'Lancer', false))) return;
        const r = await tryDo(() => post(`/api/apps/${encodeURIComponent(name)}/deploy`));
        if (r) winJob(r.id, `Mise à jour de ${a.label}`);
      });
    };
    const info = async () => {
      const git = await api(`/api/apps/${encodeURIComponent(name)}/git`).then((r) => r.git).catch(() => null);
      if (!a) return;
      $('#ainfo', body).innerHTML = `<span>Dossier</span><span class="mono"><a href="#" id="acwd">${esc(a.cwd)}</a></span>
        <span>Script</span><span class="mono">${esc(a.script)}</span>
        <span>Version</span><span>${git ? `<span class="mono">${esc(git.hash)}</span> ${esc(git.subject)} <span class="muted">(${esc(git.when)})</span>${git.dirty ? ` · <span class="warn-t">${git.dirty} fichier(s) modifié(s) sur le VPS</span>` : ''}` : '<span class="muted">pas un dépôt git</span>'}</span>
        <span>Surveillé</span><span class="mono">${a.url ? esc(a.url) : '<span class="muted">aucune adresse (Réglages)</span>'}</span>`;
      $('#acwd', body).onclick = (e) => { e.preventDefault(); winFiles(a.cwd); };
    };
    head(); info();
    win.later(onOverview((d) => { a = d.apps.find((x) => x.name === name); head(); }));

    const logEl = $('#log', body);
    const paint = () => {
      const lines = st.buf.split('\n').filter((l) => (!st.errorsOnly || /error|erreur|fail|exception|warn|\[err/i.test(l)) && (!st.filter || l.toLowerCase().includes(st.filter.toLowerCase())));
      const atBottom = logEl.scrollTop + logEl.clientHeight >= logEl.scrollHeight - 30;
      logEl.innerHTML = lines.slice(-2000).map((l) => {
        let h = esc(l);
        if (st.filter) h = h.replace(new RegExp(esc(st.filter).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), (m) => `<mark>${m}</mark>`);
        return /error|erreur|exception|fail/i.test(l) ? `<span class="e">${h}</span>` : /warn|attention/i.test(l) ? `<span class="w">${h}</span>` : h;
      }).join('\n') || '<span class="muted">Rien pour le moment.</span>';
      if (atBottom) logEl.scrollTop = logEl.scrollHeight;
    };
    const pull = async () => {
      if (!st.live && st.offset != null) return;
      try {
        const j = await api(`/api/apps/${encodeURIComponent(name)}/logs?type=${st.type}${st.offset != null ? `&offset=${st.offset}` : ''}`);
        if (st.offset != null && j.offset < st.offset) st.buf = '';
        const changed = !!j.content || st.offset == null;
        st.buf = (st.buf + j.content).slice(-400000); st.offset = j.offset;
        if (changed) paint();
      } catch { /* rien */ }
    };
    const setType = (t) => { st.type = t; st.offset = null; st.buf = ''; $$('.tabs button', body).forEach((b) => b.classList.toggle('on', b.dataset.t === t)); $('#ldl', body).href = `/api/apps/${encodeURIComponent(name)}/logs/download?type=${t}`; pull(); };
    $$('.tabs button', body).forEach((b) => { b.onclick = () => setType(b.dataset.t); });
    $('#lf', body).oninput = (e) => { st.filter = e.target.value; paint(); };
    $('#lerr', body).onchange = (e) => { st.errorsOnly = e.target.checked; paint(); };
    $('#llive', body).onchange = (e) => { st.live = e.target.checked; };
    $('#lflush', body).onclick = async () => {
      if (!(await confirmBox('Vider les journaux ?', 'Les fichiers de sortie et d’erreurs de cette application seront remis à zéro.', 'Vider'))) return;
      if (await tryDo(() => post(`/api/apps/${encodeURIComponent(name)}/logs/flush`), 'Journaux vidés.')) { st.buf = ''; st.offset = null; pull(); }
    };
    setType('out');
    win.timers.push(setInterval(pull, 2000));
  } });
}

// ================================================================ Mémoire
function winMemory() {
  openWin('memoire', { title: 'Mémoire', icon: '🧠', w: 900, h: 640, render(body, win) {
    let editing = false;
    win.later(onOverview((d) => {
      if (editing) return; // ne pas effacer ce que tu es en train de régler
      const s = d.system;
      const totalMb = Math.round(s.mem.total / 1048576);
      const allocated = d.apps.reduce((t, a) => t + (a.alloc || 0), 0);
      const pool = d.pool;
      body.innerHTML = `<p class="sub">Choisis la part de RAM de chaque site ou bot. Si l’un arrive au bout de sa part pendant qu’un autre en utilise peu, le panneau lui en <b>prête</b> temporairement (et le reprend dès que le prêteur en a besoin). Au-delà, l’application est redémarrée proprement — elle ne peut pas faire tomber tout le VPS.</p>
        <div class="card"><h3>RAM du VPS · ${mb(s.mem.total)}</h3>
          <div class="alloc">${d.apps.filter((a) => a.alloc).map((a, i) => `<span style="width:${(a.alloc / s.mem.total) * 100}%;background:${COLORS[i % COLORS.length]}" title="${esc(a.label)} : ${mb(a.alloc)}">${a.alloc / s.mem.total > 0.08 ? esc(a.label.split(' ')[0]) : ''}</span>`).join('')}</div>
          <div class="legend">${d.apps.filter((a) => a.alloc).map((a, i) => `<span><i style="background:${COLORS[i % COLORS.length]}"></i>${esc(a.label)} · ${mb(a.alloc)}</span>`).join('') || '<span>Aucune part attribuée pour l’instant.</span>'}</div>
          <p class="muted small" style="margin:8px 0 0">${mb(allocated)} attribués · ${mb(s.mem.total - s.mem.used)} libres en ce moment${allocated > s.mem.total ? ' · ⚠ plus que la RAM du VPS' : ''}.</p></div>
        <div class="grid" style="margin-top:12px">${d.apps.filter((a) => !a.self).map((a) => {
          const loan = d.loans?.[a.name];
          const allocMb = Math.round((a.alloc || a.maxMemory || 512 * 1048576) / 1048576);
          const lim = a.limit || a.alloc;
          return `<div class="card" data-mem="${esc(a.name)}">
            <div style="display:flex;align-items:center;gap:9px;margin-bottom:8px"><span class="dot ${esc(a.status.split(' ')[0])}"></span><b style="flex:1">${esc(a.label)}</b>
              <span class="small">${mb(a.memory)} utilisés${lim ? ` / ${mb(lim)}` : ''}</span>${loan ? `<span class="tag blue">+${loan.mb} Mo prêtés</span>` : ''}</div>
            <div class="bar" style="height:8px;margin-bottom:10px">${lim ? `<i class="${pctCls((a.memory / lim) * 100)}" style="width:${Math.min(100, (a.memory / lim) * 100)}%"></i>` : ''}</div>
            <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
              <input type="range" min="64" max="${Math.max(512, totalMb)}" step="16" value="${allocMb}" style="flex:1;min-width:150px" />
              <input class="field mono" style="width:90px" value="${allocMb}" inputmode="numeric" /><span class="muted">Mo</span>
              <label class="chk small"><input type="checkbox" ${a.lend !== false ? 'checked' : ''} /> Prêter / emprunter</label>
              <button class="btn sm pri">Appliquer</button></div>
            <p class="muted small" style="margin:6px 0 0">${a.alloc ? `Part actuelle : ${mb(a.alloc)}.` : a.maxMemory ? `Pas de part : seulement la limite pm2 (${mb(a.maxMemory)}).` : 'Aucune limite pour l’instant.'}</p></div>`;
        }).join('')}</div>
        <div class="card form" style="margin-top:12px"><h3 class="full" style="margin:0">Partage automatique</h3>
          <label class="chk full"><input type="checkbox" id="pen" ${pool.enabled ? 'checked' : ''} /> Prêter de la RAM entre applications quand l’une en manque</label>
          <label>Prêt maximum (% de la part de l’emprunteur)<input class="field" id="ppct" type="number" min="5" max="100" value="${pool.maxLoanPct}" /></label>
          <label>Durée d’un prêt (minutes, renouvelable)<input class="field" id="pmin" type="number" min="5" max="720" value="${pool.minutes}" /></label>
          <div class="full"><button class="btn pri" id="psave">Enregistrer</button></div></div>`;
      $$('[data-mem]', body).forEach((card) => {
        const [r, v] = $$('input:not([type=checkbox])', card);
        const lend = $('input[type=checkbox]', card);
        const hold = () => { editing = true; };
        r.oninput = () => { v.value = r.value; hold(); }; v.oninput = () => { r.value = v.value; hold(); }; lend.onchange = hold;
        $('.btn', card).onclick = async () => {
          const res = await tryDo(() => post(`/api/apps/${encodeURIComponent(card.dataset.mem)}/memory`, { mb: Number(v.value), lend: lend.checked }));
          editing = false;
          if (res) toast(res.restarted ? `Part enregistrée. L’application a redémarré une fois pour régler le plafond de sécurité (${res.ceiling} Mo).` : 'Part enregistrée, sans redémarrage.', 'ok');
          pollOverview();
        };
      });
      $$('#pen,#ppct,#pmin', body).forEach((x) => { x.addEventListener('input', () => { editing = true; }); });
      $('#psave', body).onclick = async () => { await tryDo(() => put('/api/pool', { enabled: $('#pen', body).checked, maxLoanPct: Number($('#ppct', body).value), minutes: Number($('#pmin', body).value) }), 'Partage enregistré.'); editing = false; pollOverview(); };
    }));
  } });
}

// ================================================================ Fichiers
function winFiles(start) {
  const existing = wins.get('fichiers');
  if (existing) { existing.restore(); existing.focus(); if (start) existing.go(start); return; }
  openWin('fichiers', { title: 'Fichiers', icon: '📁', w: 900, h: 600, flush: true, render(body, w) { w.go = (dir) => filesGo(w, dir); w.go(start); } });
}
async function filesGo(win, dir) {
  {
    const body = win.body;
    let roots;
    try { roots = (await api('/api/files/roots')).roots; } catch (e) { body.innerHTML = `<p class="empty">${esc(e.message)}</p>`; return; }
    let d;
    try { d = await api(`/api/files?path=${encodeURIComponent(dir || roots[0]?.path || '')}`); } catch (e) { body.innerHTML = `<div class="empty">${esc(e.message)}<br><br>Les dossiers visibles se règlent dans Réglages → Fichiers.</div>`; return; }
    const root = roots.find((r) => d.path === r.path || d.path.startsWith(`${r.path}/`))?.path || '';
    const parts = d.path.split('/').filter(Boolean);
    const crumbs = parts.map((p, i) => `/${parts.slice(0, i + 1).join('/')}`).filter((p) => p.length >= root.length);
    win.setTitle('Fichiers', d.path);
    body.innerHTML = `<div class="wtool"><select class="field" id="root">${roots.map((r) => `<option ${r.path === root ? 'selected' : ''}>${esc(r.path)}</option>`).join('')}</select>
        <div class="crumbs">${crumbs.map((p) => `<a href="#" data-dir="${esc(p)}">${esc(p === root ? p : p.split('/').pop())}</a>`).join('<span class="muted">/</span>')}</div><span class="grow"></span>
        <button class="btn sm" id="nd">📁 Dossier</button><button class="btn sm" id="nf">📄 Fichier</button><label class="btn sm">⬆ Envoyer<input type="file" id="up" multiple hidden /></label><button class="btn sm" id="tr">🗑 Corbeille</button></div>
      <table class="tbl"><thead><tr><th>Nom</th><th class="hide-m">Taille</th><th class="hide-m">Modifié</th><th></th></tr></thead><tbody>
        ${d.parent ? `<tr class="click" data-dir="${esc(d.parent)}"><td>⬆️ ..</td><td class="hide-m"></td><td class="hide-m"></td><td></td></tr>` : ''}
        ${d.items.map((f) => `<tr class="click" data-${f.dir ? 'dir' : 'file'}="${esc(f.path)}"><td>${f.dir ? '📁' : /\.env/.test(f.name) ? '🔐' : '📄'} ${esc(f.name)}${f.link ? ' <span class="muted">↪</span>' : ''}</td>
          <td class="hide-m muted">${f.dir ? '' : size(f.size)}</td><td class="hide-m muted">${date(f.mtime)}</td>
          <td style="white-space:nowrap;text-align:right" data-stop>${f.dir ? '' : `<a class="btn sm ic" href="/api/files/download?path=${encodeURIComponent(f.path)}" title="Télécharger">⬇</a>`}
            <button class="btn sm ic" data-ren="${esc(f.path)}" title="Renommer">✏️</button><button class="btn sm ic bad" data-del="${esc(f.path)}" title="Supprimer">🗑</button></td></tr>`).join('')}
        ${!d.items.length ? '<tr><td colspan="4" class="empty">Dossier vide.</td></tr>' : ''}</tbody></table>`;
    $('#root', body).onchange = (e) => win.go(e.target.value);
    $$('[data-dir]', body).forEach((r) => { r.onclick = (e) => { e.preventDefault(); win.go(r.dataset.dir); }; });
    $$('[data-file]', body).forEach((r) => { r.onclick = (e) => { if (!e.target.closest('[data-stop]')) winEditor(r.dataset.file); }; });
    $$('[data-ren]', body).forEach((b) => { b.onclick = async (e) => { e.stopPropagation(); const r = await dialog({ title: 'Renommer', fields: [{ name: 'n', label: 'Nouveau nom', value: b.dataset.ren.split('/').pop() }] }); if (r?.n && await tryDo(() => post('/api/files/rename', { path: b.dataset.ren, name: r.n }))) win.go(d.path); }; });
    $$('[data-del]', body).forEach((b) => { b.onclick = async (e) => { e.stopPropagation(); if (await confirmBox(`Supprimer « ${b.dataset.del.split('/').pop()} » ?`, 'Récupérable 30 jours dans la corbeille.', 'Supprimer') && await tryDo(() => del(`/api/file?path=${encodeURIComponent(b.dataset.del)}`), 'Déplacé dans la corbeille.')) win.go(d.path); }; });
    $('#nd', body).onclick = async () => { const r = await dialog({ title: 'Nouveau dossier', fields: [{ name: 'n', label: 'Nom' }] }); if (r?.n && await tryDo(() => post('/api/files/mkdir', { path: `${d.path}/${r.n}` }))) win.go(d.path); };
    $('#nf', body).onclick = async () => { const r = await dialog({ title: 'Nouveau fichier', fields: [{ name: 'n', label: 'Nom' }] }); if (r?.n && await tryDo(() => put('/api/file', { path: `${d.path}/${r.n}`, content: '' }))) { win.go(d.path); winEditor(`${d.path}/${r.n}`); } };
    $('#tr', body).onclick = () => winTrash();
    $('#up', body).onchange = async (e) => {
      for (const f of e.target.files) await tryDo(() => api(`/api/files/upload?dir=${encodeURIComponent(d.path)}&name=${encodeURIComponent(f.name)}`, { method: 'POST', raw: f }), `« ${f.name} » envoyé.`);
      win.go(d.path);
    };
  }
}

function winEditor(file) {
  openWin(`edit:${file}`, { title: file.split('/').pop(), sub: file, icon: '📝', w: 900, h: 620, flush: true, async render(body, win) {
    let f;
    try { f = await api(`/api/file?path=${encodeURIComponent(file)}`); } catch (e) { body.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    if (f.tooBig || f.binary) { body.innerHTML = `<div class="empty">${f.binary ? 'Fichier binaire : pas d’aperçu.' : `Trop gros pour l’éditeur (${size(f.size)}).`}<br><br><a class="btn pri" href="/api/files/download?path=${encodeURIComponent(file)}">⬇ Télécharger</a></div>`; return; }
    let mtime = f.mtime, dirty = false;
    body.style.display = 'flex'; body.style.flexDirection = 'column';
    body.innerHTML = `<div class="wtool"><span class="muted small mono">${esc(file)} · ${size(f.size)}</span><span class="grow"></span><span class="small muted" id="est"></span><button class="btn sm pri" id="save">💾 Enregistrer</button></div>
      ${f.sensitive ? '<div class="notice" style="margin:10px 14px 0">🔐 Ce fichier contient des secrets. Pour modifier une variable sans tout afficher, utilise plutôt la fenêtre « Variables .env ».</div>' : ''}
      <textarea class="editor" id="ed" spellcheck="false" style="flex:1"></textarea>`;
    const ed = $('#ed', body);
    ed.value = f.content;
    const mark = (v) => { dirty = v; $('#est', body).textContent = v ? '● modifié' : ''; win.setTitle(`${v ? '● ' : ''}${file.split('/').pop()}`, file); };
    ed.oninput = () => mark(true);
    const save = async () => { const r = await tryDo(() => put('/api/file', { path: file, content: ed.value, mtime }), 'Enregistré.'); if (r) { mtime = r.mtime; mark(false); } };
    ed.onkeydown = (e) => {
      if (e.key === 'Tab') { e.preventDefault(); ed.setRangeText('  ', ed.selectionStart, ed.selectionEnd, 'end'); mark(true); }
      if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); save(); }
    };
    $('#save', body).onclick = save;
    win.beforeClose = async () => !dirty || !!(await confirmBox('Fermer sans enregistrer ?', 'Tes modifications seront perdues.', 'Fermer'));
  } });
}

function winTrash() {
  openWin('corbeille', { title: 'Corbeille', icon: '🗑', w: 760, h: 460, flush: true, async render(body, win) {
    const { items } = await api('/api/trash');
    body.innerHTML = `<table class="tbl"><thead><tr><th>Emplacement d’origine</th><th>Date</th><th></th></tr></thead><tbody>
      ${items.map((i) => `<tr><td class="mono small">${esc(i.original)}</td><td class="muted">${date(i.at)}</td><td><button class="btn sm" data-r="${esc(i.name)}">↩ Restaurer</button></td></tr>`).join('') || '<tr><td colspan="3" class="empty">La corbeille est vide.</td></tr>'}
      </tbody></table><p class="muted small" style="padding:0 14px">Les éléments sont gardés 30 jours.</p>`;
    $$('[data-r]', body).forEach((b) => { b.onclick = async () => { const r = await tryDo(() => post('/api/trash/restore', { name: b.dataset.r })); if (r) { toast(`Restauré : ${r.path}`, 'ok'); win.rerender(); } }; });
  } });
}

// ================================================================ Variables .env
function winEnv() {
  openWin('env', { title: 'Variables .env', icon: '🔐', w: 980, h: 620, flush: true, async render(body, win) {
    body.innerHTML = '<div class="split"><aside id="el"><p class="muted small" style="padding:8px">Recherche des fichiers .env…</p></aside><section id="ev"><div class="empty">Choisis un fichier à gauche.</div></section></div>';
    let files = [];
    let current = null;
    let pending = { set: {}, remove: new Set() };
    const reset = () => { pending = { set: {}, remove: new Set() }; };
    const count = () => Object.keys(pending.set).length + pending.remove.size;
    const list = async () => {
      try { files = (await api('/api/envs')).files; } catch (e) { $('#el', body).innerHTML = `<p class="bad-t small">${esc(e.message)}</p>`; return; }
      $('#el', body).innerHTML = files.map((f) => `<button class="side-item ${current === f.path ? 'on' : ''}" data-f="${esc(f.path)}">🔐<span class="grow">${esc(f.name)}<small>${esc(f.dir)}</small></span><span class="tag">${f.keys}</span></button>`).join('') || '<p class="muted small" style="padding:8px">Aucun fichier .env trouvé dans les dossiers des applications et des projets.</p>';
      $$('[data-f]', body).forEach((b) => { b.onclick = async () => { if (count() && !(await confirmBox('Abandonner les changements ?', `${count()} changement(s) non enregistré(s).`, 'Abandonner'))) return; reset(); open(b.dataset.f); }; });
    };
    const open = async (p) => {
      current = p;
      $$('[data-f]', body).forEach((b) => b.classList.toggle('on', b.dataset.f === p));
      let d;
      try { d = await api(`/api/env?path=${encodeURIComponent(p)}`); } catch (e) { $('#ev', body).innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
      const meta = files.find((f) => f.path === p) || {};
      const rows = d.entries.filter((e) => !pending.remove.has(e.key));
      const added = Object.keys(pending.set).filter((k) => !d.entries.some((e) => e.key === k));
      $('#ev', body).innerHTML = `<div class="wtool"><b class="mono small">${esc(p)}</b>${meta.example ? '<span class="tag">exemple</span>' : ''}<span class="grow"></span>
          <input class="field" id="eq" placeholder="Chercher une variable…" style="width:180px;min-height:30px;padding:3px 10px" /><button class="btn sm pri" id="eadd">＋ Ajouter</button></div>
        <table class="tbl"><thead><tr><th>Variable</th><th>Valeur</th><th></th></tr></thead><tbody>
        ${rows.map((e) => { const ch = e.key in pending.set; return `<tr data-k="${esc(e.key)}" class="${ch ? 'sel' : ''}"><td class="mono small"><b>${esc(e.key)}</b>${e.comment ? `<div class="muted" style="font-family:inherit">${esc(e.comment)}</div>` : ''}</td>
          <td class="secret">${ch ? `<span class="acc">${esc(pending.set[e.key]) || '<span class="muted">(vide)</span>'}</span> <span class="tag acc">modifié</span>` : e.empty ? '<span class="muted">(vide)</span>' : esc(e.shown)}</td>
          <td style="white-space:nowrap;text-align:right">${e.secret && !ch && !e.empty ? '<button class="btn sm ic" data-eye title="Afficher">👁</button>' : ''}<button class="btn sm ic" data-ed title="Modifier">✏️</button><button class="btn sm ic bad" data-rm title="Supprimer">🗑</button></td></tr>`; }).join('')}
        ${added.map((k) => `<tr class="sel" data-k="${esc(k)}"><td class="mono small"><b>${esc(k)}</b></td><td class="secret">${esc(pending.set[k])} <span class="tag ok">nouveau</span></td><td style="text-align:right"><button class="btn sm ic" data-ed>✏️</button><button class="btn sm ic bad" data-rm>🗑</button></td></tr>`).join('')}
        ${[...pending.remove].map((k) => `<tr><td class="mono small" style="text-decoration:line-through">${esc(k)}</td><td><span class="tag bad">sera supprimée</span></td><td style="text-align:right"><button class="btn sm" data-undo="${esc(k)}">Annuler</button></td></tr>`).join('')}
        ${!rows.length && !added.length ? '<tr><td colspan="3" class="empty">Fichier vide.</td></tr>' : ''}</tbody></table>
        ${count() ? `<div class="wtool" style="position:sticky;bottom:0;top:auto;border-top:1px solid var(--line);border-bottom:0"><b>${count()} changement(s)</b><span class="grow"></span>
          ${(meta.apps || []).map((n) => `<label class="chk small"><input type="checkbox" data-rs="${esc(n)}" checked /> Redémarrer ${esc(n)}</label>`).join('')}
          <button class="btn sm" id="ecancel">Annuler</button><button class="btn sm pri" id="esave">💾 Enregistrer</button></div>` : `<p class="muted small" style="padding:4px 14px">Les valeurs secrètes (clés, jetons, mots de passe) sont masquées. Une copie de l’ancien fichier est gardée à chaque enregistrement.${meta.apps?.length ? ` Utilisé par : ${meta.apps.map(esc).join(', ')}.` : ''}</p>`}`;
      $('#eq', body).oninput = (e) => { const q = e.target.value.toLowerCase(); $$('tr[data-k]', body).forEach((r) => { r.hidden = q && !r.dataset.k.toLowerCase().includes(q); }); };
      $('#eadd', body).onclick = async () => {
        const r = await dialog({ title: 'Nouvelle variable', fields: [{ name: 'k', label: 'Nom (ex. DISCORD_TOKEN)', mono: true, required: true }, { name: 'v', label: 'Valeur', mono: true }] });
        if (!r?.k) return;
        const k = r.k.trim().toUpperCase().replace(/\s+/g, '_');
        if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(k)) return toast('Nom invalide : lettres, chiffres et _ seulement.', 'bad');
        pending.set[k] = r.v; pending.remove.delete(k); open(p);
      };
      $$('tr[data-k]', body).forEach((tr) => {
        const k = tr.dataset.k;
        $('[data-eye]', tr)?.addEventListener('click', async (e) => {
          const v = await tryDo(() => post('/api/env/reveal', { path: p, key: k }));
          if (v) { e.target.closest('tr').children[1].innerHTML = `${esc(v.value)}`; setTimeout(() => current === p && open(p), 20000); }
        });
        $('[data-ed]', tr)?.addEventListener('click', async () => {
          let value = pending.set[k];
          if (value === undefined && d.entries.some((x) => x.key === k)) value = (await tryDo(() => post('/api/env/reveal', { path: p, key: k })))?.value ?? '';
          const r = await dialog({ title: `Modifier ${k}`, fields: [{ name: 'v', label: 'Valeur', value, mono: true }] });
          if (r) { pending.set[k] = r.v; open(p); }
        });
        $('[data-rm]', tr)?.addEventListener('click', () => { if (k in pending.set && !d.entries.some((x) => x.key === k)) delete pending.set[k]; else { delete pending.set[k]; pending.remove.add(k); } open(p); });
      });
      $$('[data-undo]', body).forEach((b) => { b.onclick = () => { pending.remove.delete(b.dataset.undo); open(p); }; });
      $('#ecancel', body)?.addEventListener('click', () => { reset(); open(p); });
      $('#esave', body)?.addEventListener('click', async () => {
        const restart = $$('[data-rs]', body).filter((x) => x.checked).map((x) => x.dataset.rs);
        const r = await tryDo(() => put('/api/env', { path: p, set: pending.set, remove: [...pending.remove], restart }), `Enregistré${restart.length ? ` · ${restart.join(', ')} redémarré(s)` : ''}.`);
        if (r) { reset(); open(p); list(); }
      });
    };
    win.beforeClose = async () => !count() || !!(await confirmBox('Fermer sans enregistrer ?', `${count()} changement(s) seront perdus.`, 'Fermer'));
    await list();
    if (files[0]) open(files.find((f) => !f.example)?.path || files[0].path);
  } });
}

// ================================================================ GitHub
function winGithub() {
  openWin('github', { title: 'GitHub', icon: '🐙', w: 940, h: 640, flush: true, async render(body, win) {
    let g;
    try { g = await api('/api/github'); } catch (e) { body.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    if (!g.linked) {
      body.innerHTML = `<div style="padding:22px;max-width:620px">
        <h1>Lier ton compte GitHub</h1><p class="sub">Pour cloner et mettre à jour tes projets (même privés) en un clic. Le jeton reste sur le VPS et n’est jamais écrit dans les projets.</p>
        <ol style="line-height:1.9;padding-left:20px;margin:0 0 14px">
          <li>Ouvre <a href="https://github.com/settings/tokens/new?scopes=repo&description=Panneau%20VPS%20Orion" target="_blank" rel="noopener">GitHub → nouveau jeton</a> (connecté à ton compte).</li>
          <li>Durée : <b>90 jours</b> ou plus, case <b>repo</b> cochée (déjà fait par le lien).</li>
          <li>« Generate token », copie-le (ghp_…) et colle-le ici.</li></ol>
        <form id="gl" class="btns"><input class="field mono" name="t" placeholder="ghp_… ou github_pat_…" style="flex:1;min-width:240px" autocomplete="off" required /><button class="btn pri">Lier le compte</button></form></div>`;
      $('#gl', body).onsubmit = async (e) => { e.preventDefault(); const r = await tryDo(() => post('/api/github/link', { token: e.target.t.value })); if (r) { toast(`Compte ${r.login} lié.`, 'ok'); win.rerender(); } };
      return;
    }
    body.innerHTML = `<div class="wtool"><b>🐙 ${esc(g.login)}</b><span class="muted small">Projets clonés dans <a href="#" id="gdir" class="mono">${esc(g.dir)}</a></span><span class="grow"></span>
        <label class="chk small"><input type="checkbox" id="gdep" /> Relancer les mises à jour des applis</label>
        <button class="btn sm pri" id="gall">⬇ Tout mettre à jour</button><button class="btn sm" id="gun">Délier</button></div>
      <div style="padding:14px">
        <h2>Sur le VPS <span class="muted small">(${g.local.length})</span></h2>
        <div class="card" style="padding:0;overflow:auto"><table class="tbl"><thead><tr><th></th><th>Projet</th><th class="hide-m">Version</th><th></th></tr></thead><tbody>
        ${g.local.map((l) => `<tr><td><input type="checkbox" data-sel="${esc(l.dir)}" /></td><td><b>${esc(l.full || l.dir.split('/').pop())}</b><div class="muted mono small">${esc(l.dir)} · ${esc(l.branch)}${l.apps.length ? ` · 🧩 ${esc(l.apps.join(', '))}` : ''}</div></td>
          <td class="hide-m small"><span class="mono">${esc(l.hash || '')}</span> ${esc(l.subject || '')} <span class="muted">${esc(l.when || '')}</span>${l.dirty ? ` <span class="tag warn">${l.dirty} modif. locale(s)</span>` : ''}</td>
          <td style="text-align:right"><button class="btn sm" data-pull="${esc(l.dir)}">⬇ Mettre à jour</button></td></tr>`).join('') || '<tr><td colspan="4" class="empty">Aucun dépôt git sur le VPS pour l’instant : clone un projet ci-dessous.</td></tr>'}
        </tbody></table></div>
        <div class="btns" style="margin-top:8px"><button class="btn sm" id="gsel" disabled>⬇ Mettre à jour la sélection</button></div>
        <h2 style="margin-top:20px">Sur GitHub</h2><div id="grepos" class="muted">Chargement de tes dépôts…</div></div>`;
    const deploy = () => $('#gdep', body).checked;
    const runPull = async (payload, label) => { const r = await tryDo(() => post('/api/github/pull', { ...payload, deploy: deploy() })); if (r) winJob(r.id, label); };
    $('#gall', body).onclick = () => runPull({ all: true }, 'Mise à jour de tous les projets');
    $$('[data-pull]', body).forEach((b) => { b.onclick = () => runPull({ dirs: [b.dataset.pull] }, `git pull · ${b.dataset.pull.split('/').pop()}`); });
    const selBtn = $('#gsel', body);
    $$('[data-sel]', body).forEach((c) => { c.onchange = () => { selBtn.disabled = !$$('[data-sel]:checked', body).length; }; });
    selBtn.onclick = () => runPull({ dirs: $$('[data-sel]:checked', body).map((c) => c.dataset.sel) }, 'Mise à jour de la sélection');
    $('#gun', body).onclick = async () => { if (await confirmBox('Délier GitHub ?', 'Le panneau oubliera le jeton. Pense aussi à le supprimer sur GitHub.', 'Délier') && await tryDo(() => post('/api/github/unlink'))) win.rerender(); };
    $('#gdir', body).onclick = async (e) => { e.preventDefault(); const r = await dialog({ title: 'Dossier des projets', fields: [{ name: 'd', label: 'Chemin sur le VPS', value: g.dir, mono: true }] }); if (r && await tryDo(() => post('/api/github/dir', { dir: r.d }), 'Dossier enregistré.')) win.rerender(); };
    try {
      const { repos } = await api('/api/github/repos');
      $('#grepos', body).outerHTML = `<div class="card" style="padding:0;overflow:auto"><table class="tbl"><thead><tr><th>Dépôt</th><th class="hide-m">Dernier envoi</th><th></th></tr></thead><tbody>
        ${repos.map((r) => `<tr><td><b>${esc(r.name)}</b> ${r.private ? '<span class="tag">privé</span>' : ''}${r.language ? ` <span class="tag blue">${esc(r.language)}</span>` : ''}<div class="muted small">${esc(r.full)}${r.description ? ` · ${esc(r.description)}` : ''}</div></td>
          <td class="hide-m muted small">${date(Date.parse(r.pushed))}</td>
          <td style="text-align:right;white-space:nowrap">${r.local ? `<span class="tag ok">sur le VPS</span> <button class="btn sm" data-pull2="${esc(r.local)}">⬇</button>` : `<button class="btn sm pri" data-clone="${esc(r.full)}">Cloner</button>`}</td></tr>`).join('')}
        </tbody></table></div>`;
      $$('[data-clone]', body).forEach((b) => { b.onclick = async () => {
        const r = await dialog({ title: `Cloner ${b.dataset.clone}`, fields: [{ name: 'f', label: `Nom du dossier (dans ${g.dir})`, value: b.dataset.clone.split('/')[1], mono: true }], ok: 'Cloner' });
        if (!r) return;
        const j = await tryDo(() => post('/api/github/clone', { full: b.dataset.clone, folder: r.f }));
        if (j) { winJob(j.id, `Clonage de ${b.dataset.clone}`); setTimeout(() => wins.get('github')?.rerender(), 6000); }
      }; });
      $$('[data-pull2]', body).forEach((b) => { b.onclick = () => runPull({ dirs: [b.dataset.pull2] }, `git pull · ${b.dataset.pull2.split('/').pop()}`); });
    } catch (e) { $('#grepos', body).innerHTML = `<span class="bad-t">${esc(e.message)}</span>`; }
  } });
}

// ================================================================ Nginx
function winNginx() {
  openWin('nginx', { title: 'Nginx', icon: '🌐', w: 980, h: 640, flush: true, async render(body, win) {
    let d;
    try { d = await api('/api/nginx'); } catch (e) { body.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    if (!d.installed) { body.innerHTML = '<div class="empty">Nginx n’est pas installé sur ce VPS.<br><span class="mono small">apt install nginx</span></div>'; return; }
    body.innerHTML = `<div class="wtool"><span class="tag ${d.status === 'active' ? 'ok' : 'bad'}">${d.status === 'active' ? '● actif' : esc(d.status)}</span><span class="muted small">${esc(d.version)}</span><span class="grow"></span>
        <button class="btn sm" id="ntest">✔ Tester</button><button class="btn sm" id="nrel">🔄 Recharger</button><button class="btn sm pri" id="nnew">＋ Nouveau site</button></div>
      <div style="padding:14px">
        ${d.stats ? '' : '<div class="notice info">📈 Active les statistiques pour avoir le nombre de visiteurs, les temps de réponse et les erreurs de tes sites dans le récap du soir. <button class="btn sm pri" id="nstats" style="margin-left:6px">Activer</button></div>'}
        <div class="grid g3">${d.sites.map((s) => `<div class="card" style="display:grid;gap:8px;${s.enabled ? '' : 'opacity:.6'}">
          <div style="display:flex;align-items:center;gap:8px"><b style="flex:1;overflow:hidden;text-overflow:ellipsis">${esc(s.name)}</b>${s.kind === 'site' ? `<label class="chk small" title="Activer / désactiver"><input type="checkbox" data-en="${esc(s.name)}" ${s.enabled ? 'checked' : ''} /> actif</label>` : '<span class="tag">conf.d</span>'}</div>
          <div class="small">${s.domains.map((x) => `<a href="${s.ssl ? 'https' : 'http'}://${esc(x)}" target="_blank" rel="noopener">${esc(x)}</a>`).join(', ') || '<span class="muted">aucun domaine</span>'}</div>
          <div class="btns small">${s.ports.map((p) => `<span class="tag acc">→ port ${p}</span>`).join('')}${s.roots.length ? '<span class="tag">fichiers statiques</span>' : ''}${s.ssl ? '<span class="tag ok">🔒 HTTPS</span>' : s.kind === 'site' ? '<span class="tag warn">pas de HTTPS</span>' : ''}${s.restricted ? '<span class="tag blue">IP limitées</span>' : ''}</div>
          <div class="btns"><button class="btn sm" data-edit="${esc(s.name)}">✏️ Modifier</button>${!s.ssl && s.domains.length && s.kind === 'site' ? `<button class="btn sm" data-ssl="${esc(s.domains[0])}">🔒 HTTPS</button>` : ''}${s.panel ? '' : `<button class="btn sm ic bad" data-rm="${esc(s.name)}" title="Supprimer">🗑</button>`}</div></div>`).join('')}</div></div>`;
    $('#ntest', body).onclick = async () => { const r = await tryDo(() => post('/api/nginx/test')); if (r) toast(r.ok ? '✔ Configuration correcte' : r.out, r.ok ? 'ok' : 'bad'); };
    $('#nrel', body).onclick = () => tryDo(() => post('/api/nginx/reload'), 'Nginx rechargé.');
    $('#nstats', body)?.addEventListener('click', async () => { if (await tryDo(() => post('/api/nginx/stats'), 'Statistiques activées : les visites sont comptées à partir de maintenant.')) win.rerender(); });
    $$('[data-en]', body).forEach((c) => { c.onchange = async () => { if (!c.checked && !(await confirmBox(`Désactiver ${c.dataset.en} ?`, 'Le site ne sera plus servi par Nginx (le fichier est gardé).', 'Désactiver'))) { c.checked = true; return; } if (!(await tryDo(() => post('/api/nginx/enable', { name: c.dataset.en, on: c.checked }), c.checked ? 'Site activé.' : 'Site désactivé.'))) c.checked = !c.checked; win.rerender(); }; });
    $$('[data-edit]', body).forEach((b) => { b.onclick = () => winNginxEdit(b.dataset.edit); });
    $$('[data-rm]', body).forEach((b) => { b.onclick = async () => { if (await confirmBox(`Supprimer le site ${b.dataset.rm} ?`, 'Une copie est gardée dans l’historique du panneau.', 'Supprimer') && await tryDo(() => del(`/api/nginx/site?name=${encodeURIComponent(b.dataset.rm)}`), 'Site supprimé.')) win.rerender(); }; });
    $$('[data-ssl]', body).forEach((b) => { b.onclick = async () => {
      const r = await dialog({ title: `HTTPS pour ${b.dataset.ssl}`, text: 'Certificat gratuit Let’s Encrypt, renouvelé tout seul. Le domaine doit déjà pointer vers ce VPS.', fields: [{ name: 'email', label: 'E-mail pour les avertissements d’expiration (facultatif)', type: 'email' }], ok: 'Obtenir le certificat' });
      if (!r) return;
      const j = await tryDo(() => post('/api/nginx/certificate', { domain: b.dataset.ssl, email: r.email }));
      if (j) winJob(j.id, `Certificat ${b.dataset.ssl}`);
    }; });
    $('#nnew', body).onclick = async () => {
      const p = await api('/api/ports').catch(() => ({ free: 3001 }));
      const r = await dialog({ title: 'Nouveau site', text: 'Relie un nom de domaine à une application qui tourne sur le VPS.', fields: [
        { name: 'domain', label: 'Domaine (doit pointer vers le VPS)', placeholder: 'rp.jdev-hub.fr', mono: true, required: true },
        { name: 'port', label: `Port de l’application (libre conseillé : ${p.free})`, value: String(p.free || ''), mono: true, required: true },
        { name: 'ips', label: 'Réserver à ces adresses IP (une par ligne, vide = tout le monde)', type: 'textarea', mono: true },
        { name: 'ssl', label: 'Activer HTTPS tout de suite', type: 'checkbox', value: true },
      ], ok: 'Créer' });
      if (!r) return;
      const res = await tryDo(() => post('/api/nginx/site', { domain: r.domain, port: r.port, ips: r.ips.split(/\s+/).filter(Boolean) }), `Site ${r.domain} créé.`);
      if (!res) return;
      if (r.ssl) { const j = await tryDo(() => post('/api/nginx/certificate', { domain: r.domain })); if (j) winJob(j.id, `Certificat ${r.domain}`); }
      win.rerender();
    };
  } });
}
function winNginxEdit(name) {
  openWin(`nginx:${name}`, { title: name, sub: 'Nginx', icon: '🌐', w: 900, h: 620, flush: true, async render(body, win) {
    let f;
    try { f = await api(`/api/nginx/site?name=${encodeURIComponent(name)}`); } catch (e) { body.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    let dirty = false;
    body.style.display = 'flex'; body.style.flexDirection = 'column';
    body.innerHTML = `<div class="wtool"><span class="muted small mono">${esc(f.file)}</span><span class="grow"></span>
        ${f.backups.length ? `<select class="field" id="nb" style="min-height:30px;padding:3px 8px"><option value="">Versions précédentes (${f.backups.length})</option>${f.backups.map((b) => `<option value="${esc(b.id)}">${date(b.at)}</option>`).join('')}</select>` : ''}
        <button class="btn sm pri" id="nsave">💾 Tester et appliquer</button></div>
      <div id="nerr"></div><textarea class="editor" id="ned" spellcheck="false" style="flex:1"></textarea>`;
    const ed = $('#ned', body);
    ed.value = f.content;
    ed.oninput = () => { dirty = true; };
    const save = async () => {
      $('#nerr', body).innerHTML = '';
      try { await put('/api/nginx/site', { name, content: ed.value }); dirty = false; toast('Configuration testée et appliquée.', 'ok'); }
      catch (e) { $('#nerr', body).innerHTML = `<div class="notice bad" style="margin:10px 14px;white-space:pre-wrap;font:12px/1.5 var(--mono)">${esc(e.message)}</div>`; }
    };
    $('#nsave', body).onclick = save;
    ed.onkeydown = (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); save(); } if (e.key === 'Tab') { e.preventDefault(); ed.setRangeText('    ', ed.selectionStart, ed.selectionEnd, 'end'); } };
    $('#nb', body)?.addEventListener('change', async (e) => {
      if (!e.target.value) return;
      if (await confirmBox('Revenir à cette version ?', 'Elle sera testée avant d’être appliquée.', 'Restaurer', false) && await tryDo(() => post('/api/nginx/restore', { name, id: e.target.value }), 'Version restaurée.')) { dirty = false; win.rerender(); }
      else e.target.value = '';
    });
    win.beforeClose = async () => !dirty || !!(await confirmBox('Fermer sans appliquer ?', 'Tes modifications seront perdues.', 'Fermer'));
  } });
}

// ================================================================ Ports
function winPorts() {
  openWin('ports', { title: 'Ports', icon: '🔌', w: 960, h: 620, flush: true, async render(body, win) {
    let tab = win.tab || 'ports';
    let d;
    try { d = await api('/api/ports'); } catch (e) { body.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    const paint = () => {
      win.tab = tab;
      body.innerHTML = `<div class="wtool"><div class="tabs" style="margin:0;border:0"><button data-t="ports" class="${tab === 'ports' ? 'on' : ''}">Ports ouverts (${d.ports.length})</button><button data-t="redir" class="${tab === 'redir' ? 'on' : ''}">Redirections (${d.redirects.length})</button><button data-t="fw" class="${tab === 'fw' ? 'on' : ''}">Pare-feu</button></div>
        <span class="grow"></span><span class="muted small">Port libre conseillé : <b class="mono">${d.free}</b></span><button class="btn sm ic" id="pref" title="Actualiser">🔄</button></div><div id="pt"></div>`;
      $$('.tabs button', body).forEach((b) => { b.onclick = () => { tab = b.dataset.t; paint(); }; });
      $('#pref', body).onclick = () => win.rerender();
      const el = $('#pt', body);
      if (tab === 'ports') {
        el.innerHTML = `<table class="tbl"><thead><tr><th>Port</th><th>Utilisé par</th><th class="hide-m">Écoute sur</th><th>Accès</th><th></th></tr></thead><tbody>
          ${d.ports.map((p) => `<tr><td class="mono"><b>${p.port}</b> <span class="muted small">${p.proto}</span></td>
            <td>${p.app ? `🧩 <b>${esc(p.app.label)}</b>` : `<b>${esc(p.process || '?')}</b>`}${p.known ? ` <span class="tag">${esc(p.known)}</span>` : ''}<div class="muted small mono" style="max-width:360px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${p.pid ? `pid ${p.pid}` : ''} ${esc(p.cmd)}</div></td>
            <td class="hide-m mono small">${p.addrs.map(esc).join(', ')}</td>
            <td>${p.public ? '<span class="tag warn">public</span>' : '<span class="tag ok">local</span>'}</td>
            <td style="text-align:right">${p.pid && ![22, 80, 443].includes(p.port) ? `<button class="btn sm ic bad" data-kill="${p.pid}" data-port="${p.port}" title="Arrêter ce processus">⏹</button>` : ''}</td></tr>`).join('')}</tbody></table>
          <p class="muted small" style="padding:0 14px">« local » = joignable seulement depuis le VPS (normal pour un site derrière Nginx). « public » = joignable depuis Internet si le pare-feu le laisse passer.</p>`;
        $$('[data-kill]', el).forEach((b) => { b.onclick = async () => { if (await confirmBox(`Arrêter le processus ${b.dataset.kill} ?`, `Il libère le port ${b.dataset.port}. Si c’est une application pm2, utilise plutôt « Arrêter » dans Applications (sinon pm2 la relance).`, 'Arrêter') && await tryDo(() => post('/api/ports/kill', { pid: Number(b.dataset.kill) }), 'Processus arrêté.')) setTimeout(() => win.rerender(), 1500); }; });
      }
      if (tab === 'redir') {
        el.innerHTML = `<div style="padding:14px"><p class="sub">Une redirection envoie ce qui arrive sur un port vers un autre port du VPS (ex. 30121 → 30120). Elle est réappliquée automatiquement au redémarrage du panneau.</p>
          <table class="tbl"><thead><tr><th>Depuis</th><th>Vers</th><th>Note</th><th></th></tr></thead><tbody>
          ${d.redirects.map((r) => `<tr><td class="mono">${r.from}/${r.proto}</td><td class="mono">→ ${r.to}</td><td class="muted small">${esc(r.note)}</td><td style="text-align:right"><button class="btn sm ic bad" data-rd="${r.from}" data-pr="${r.proto}">🗑</button></td></tr>`).join('') || '<tr><td colspan="4" class="empty">Aucune redirection.</td></tr>'}
          </tbody></table>
          <form class="btns" id="rf" style="margin-top:12px"><input class="field mono" name="from" placeholder="Port d’entrée" style="width:130px" required /><span>→</span><input class="field mono" name="to" placeholder="Port de destination" style="width:150px" required />
            <select class="field" name="proto"><option>tcp</option><option>udp</option></select><input class="field" name="note" placeholder="Note (facultatif)" style="width:180px" /><button class="btn pri">Ajouter</button></form></div>`;
        $('#rf', el).onsubmit = async (e) => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)); if (await tryDo(() => post('/api/ports/redirect', f), 'Redirection ajoutée.')) win.rerender(); };
        $$('[data-rd]', el).forEach((b) => { b.onclick = async () => { if (await tryDo(() => del(`/api/ports/redirect?from=${b.dataset.rd}&proto=${b.dataset.pr}`), 'Redirection supprimée.')) win.rerender(); }; });
      }
      if (tab === 'fw') {
        const fw = d.firewall;
        el.innerHTML = `<div style="padding:14px">${!fw.installed ? '<div class="notice">ufw (le pare-feu simple d’Ubuntu/Debian) n’est pas installé. <span class="mono">apt install ufw</span></div>'
          : `${fw.active ? '<div class="notice ok">🛡 Pare-feu actif : seuls les ports autorisés ci-dessous sont joignables depuis Internet.</div>' : '<div class="notice">Pare-feu installé mais <b>inactif</b> : tous les ports « public » sont joignables. Active-le en SSH avec <span class="mono">ufw allow OpenSSH && ufw allow 80,443/tcp && ufw enable</span>.</div>'}
          <table class="tbl"><thead><tr><th>#</th><th>Port</th><th>Action</th><th>Depuis</th><th></th></tr></thead><tbody>
          ${fw.rules.map((r) => `<tr><td class="muted">${r.n}</td><td class="mono">${esc(r.to)}</td><td><span class="tag ${r.action === 'ALLOW' ? 'ok' : 'bad'}">${r.action === 'ALLOW' ? 'autorisé' : r.action === 'LIMIT' ? 'limité' : 'bloqué'}</span></td><td class="mono small">${esc(r.from)}</td><td style="text-align:right"><button class="btn sm ic bad" data-fd="${r.n}">🗑</button></td></tr>`).join('') || '<tr><td colspan="5" class="empty">Aucune règle.</td></tr>'}
          </tbody></table>
          <form class="btns" id="ff" style="margin-top:12px"><select class="field" name="allow"><option value="1">Ouvrir</option><option value="">Bloquer</option></select><input class="field mono" name="port" placeholder="Port" style="width:110px" required />
            <select class="field" name="proto"><option>tcp</option><option>udp</option></select><input class="field mono" name="from" placeholder="Seulement depuis l’IP… (facultatif)" style="width:240px" /><button class="btn pri">Ajouter la règle</button></form>`}</div>`;
        $('#ff', el)?.addEventListener('submit', async (e) => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)); if (await tryDo(() => post('/api/ports/firewall', { ...f, allow: !!f.allow }), 'Règle ajoutée.')) win.rerender(); });
        $$('[data-fd]', el).forEach((b) => { b.onclick = async () => { if (await confirmBox(`Supprimer la règle ${b.dataset.fd} ?`, '', 'Supprimer') && await tryDo(() => del(`/api/ports/firewall?n=${b.dataset.fd}`), 'Règle supprimée.')) win.rerender(); }; });
      }
    };
    paint();
  } });
}

// ================================================================ Statistiques
function winStats() {
  openWin('stats', { title: 'Statistiques du jour', icon: '📈', w: 980, h: 680, async render(body, win) {
    const paint = async () => {
      let t;
      try { t = await api('/api/stats'); } catch (e) { body.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
      const b = t.bot;
      const pagesByHour = Array.from({ length: 24 }, (_, i) => t.hosts.reduce((s, h) => s + (h.hours?.[i] || 0), 0));
      const maxP = Math.max(1, ...pagesByHour);
      const nowH = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', hour: 'numeric', hourCycle: 'h23' }).format(new Date())) % 24;
      const hot = new Set(t.tension.map((x) => x.h));
      const lat = t.apps.filter((a) => a.avgMs != null);
      body.innerHTML = `
        ${t.nginxStats ? '' : '<div class="notice info">📈 Les visites ne sont pas encore comptées : ouvre <b>Nginx</b> et clique « Activer » sur le bandeau des statistiques.</div>'}
        <div class="grid g4">
          <div class="card tile"><div class="k">Visiteurs</div><div class="v">${nf(t.visitors)}<small> · ${nf(t.pages)} pages</small></div></div>
          <div class="card tile"><div class="k">Bot · actions</div><div class="v">${b ? nf(b.interactions) : '—'}<small>${b ? ` · ${b.ticketsOpened ?? 0} ticket(s)` : ''}</small></div></div>
          <div class="card tile"><div class="k">Latence moyenne</div><div class="v">${lat.length ? `${Math.round(lat.reduce((s, a) => s + a.avgMs, 0) / lat.length)} ms` : '—'}<small>${b?.avgPing ? ` · Discord ${b.avgPing} ms` : ''}</small></div></div>
          <div class="card tile"><div class="k">Incidents</div><div class="v ${t.incidents.length ? 'warn-t' : 'ok-t'}">${t.incidents.length}<small> · ${t.tension.length} zone(s) de tension</small></div></div>
        </div>
        <div class="grid g2" style="margin-top:12px">
          <div class="card"><h3>Pages vues par heure</h3><div class="hours">${pagesByHour.map((v, i) => `<div style="height:${(v / maxP) * 100}%" class="${i === nowH ? 'now' : ''}" title="${i} h : ${v} pages"></div>`).join('')}</div><div class="hlabels"><span>0 h</span><span>6 h</span><span>12 h</span><span>18 h</span><span>23 h</span></div></div>
          <div class="card"><h3>Charge du VPS par heure <span class="muted small">(rouge = tension)</span></h3><div class="hours">${t.hours.map((h) => `<div style="height:${h.cpuMax || 0}%" class="${hot.has(h.h) ? 'hot' : ''} ${h.h === nowH ? 'now' : ''}" title="${h.h} h : CPU max ${h.cpuMax} %, RAM max ${h.memMax} %, ${h.incidents} incident(s)"></div>`).join('')}</div><div class="hlabels"><span>0 h</span><span>6 h</span><span>12 h</span><span>18 h</span><span>23 h</span></div></div>
        </div>
        <div class="card" style="margin-top:12px;padding:0;overflow:auto"><table class="tbl"><thead><tr><th>Site</th><th>Visiteurs</th><th>Pages</th><th class="hide-m">Temps de réponse</th><th class="hide-m">Erreurs</th><th class="hide-m">Robots</th></tr></thead><tbody>
          ${t.hosts.map((h) => `<tr><td><b>${esc(h.host)}</b>${h.pages ? `<div class="muted small">pic vers ${h.peakHour} h</div>` : ''}</td><td>${nf(h.visitors)}</td><td>${nf(h.pages)}</td><td class="hide-m">${h.avgMs != null ? `${h.avgMs} ms` : '—'}${h.slow ? ` <span class="tag warn">${h.slow} lentes</span>` : ''}</td><td class="hide-m">${h.s5xx ? `<span class="tag bad">${h.s5xx} serveur</span>` : ''} ${h.s4xx ? `<span class="tag">${h.s4xx} 4xx</span>` : ''}</td><td class="hide-m muted">${nf(h.bots)}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">Pas encore de visites aujourd’hui.</td></tr>'}
        </tbody></table></div>
        <div class="grid g2" style="margin-top:12px">
          <div class="card"><h3>🤖 Bot Discord</h3>${b ? `<div class="kv"><span>Actions</span><span>${nf(b.interactions)}${Object.keys(b.commands || {}).length ? ` · ${Object.entries(b.commands).sort((x, y) => y[1] - x[1]).slice(0, 5).map(([k, v]) => `/${esc(k)} ×${v}`).join(', ')}` : ''}</span>
            <span>Messages vus</span><span>${nf(b.messages)}</span><span>Tickets</span><span>${b.ticketsOpened ?? '?'} ouvert(s), ${b.ticketsClosed ?? '?'} fermé(s), ${b.ticketsOpen ?? '?'} en cours</span>
            <span>IA</span><span>${b.ai ? `${nf(b.ai.replies)} réponse(s) · ${b.ai.advisor || 0} Opus · ${b.ai.transfers || 0} transfert(s)` : '—'}</span>
            <span>Latence</span><span>${b.avgPing ?? '?'} ms moy. · ${b.ping?.max || '?'} ms max</span><span>Erreurs</span><span class="${b.errors ? 'warn-t' : ''}">${b.errors || 0}</span></div>${b.stale ? '<p class="warn-t small">⚠ Pas de mise à jour depuis plus de 5 min : le bot est-il arrêté ?</p>' : ''}` : '<p class="muted small">Pas encore de statistiques du bot (elles arrivent une fois le bot mis à jour et redémarré).</p>'}</div>
          <div class="card"><h3>🧩 Applications</h3><div class="kv">${t.apps.map((a) => `<span>${esc(a.name)}</span><span>${a.avgMs != null ? `${a.avgMs} ms moy. · ` : ''}${a.uptimePct != null ? `dispo ${a.uptimePct} % · ` : ''}pic ${mb(a.memPeak)}${a.crashes ? ` · 💥 ${a.crashes}` : ''}${a.errors ? ` · 🐞 ${a.errors}` : ''}</span>`).join('') || '<span class="muted">—</span><span></span>'}</div></div>
        </div>
        <div class="card" style="margin-top:12px"><h3>🔥 Zones de tension et incidents</h3>
          ${t.tension.map((h) => `<div class="small">• <b>${h.h} h–${h.h + 1} h</b> : processeur jusqu’à ${h.cpuMax} %, mémoire ${h.memMax} %${h.incidents ? `, ${h.incidents} incident(s)` : ''}</div>`).join('') || '<p class="ok-t small" style="margin:0">Aucune zone de tension aujourd’hui ✅</p>'}
          ${t.incidents.length ? `<div style="margin-top:10px">${t.incidents.slice(0, 20).map((i) => `<div class="ev"><div>${{ crash: '💥', error: '🐞', down: '🌐', restart: '🔁' }[i.kind] || '•'}</div><div style="flex:1;min-width:0"><b>${esc(i.app)}</b> <span class="muted small">${esc(i.text)}</span></div><div class="t">${new Date(i.at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</div></div>`).join('')}</div>` : ''}</div>
        <div class="btns" style="margin-top:14px"><button class="btn pri" id="srep">📨 M’envoyer le récap maintenant</button><span class="muted small">Envoyé automatiquement chaque soir (heure dans Réglages).</span></div>`;
      $('#srep', body).onclick = async () => { const r = await tryDo(() => post('/api/alerts/report')); if (r) toast(r.sent ? 'Récap envoyé en message privé.' : `Pas envoyé : ${r.error || 'aucun canal configuré (Réglages → Alertes)'}`, r.sent ? 'ok' : 'bad'); };
    };
    win.every(60000, paint);
  } });
}

// ================================================================ Alertes et journal
function winAlerts() {
  openWin('alertes', { title: 'Alertes', icon: '🔔', w: 820, h: 600, async render(body, win) {
    const paint = async () => {
      let d;
      try { d = await api('/api/alerts'); } catch { return; }
      body.innerHTML = `<div class="grid g2"><div class="card"><h3>Où arrivent les alertes</h3>
          <div class="small" style="line-height:1.9">${d.dm ? '✅ Message privé Discord (envoyé par le bot)' : `❌ Message privé Discord — ${d.token ? 'ajoute ton ID Discord' : 'jeton du bot introuvable'} dans Réglages`}<br>${d.webhook ? '✅ Salon Discord (webhook)' : '➖ Salon Discord : pas de webhook (facultatif)'}</div>
          <div class="btns" style="margin-top:10px"><button class="btn sm pri" id="atest">Envoyer un test</button><button class="btn sm" id="aset">Réglages</button></div></div>
        <div class="card"><h3>Ce qui est surveillé (toutes les 30 s)</h3><div class="small muted" style="line-height:1.7">Plantages et redémarrages tout seuls · relance automatique · nouvelles erreurs dans les journaux · site qui ne répond plus ou lent · RAM (avec prêt entre applis) · disque · charge · sauvegardes · récap chaque soir.</div></div></div>
        <div class="card" style="margin-top:12px">${d.events.map((e) => `<div class="ev"><div>${LV[e.level] || '•'}</div><div style="flex:1;min-width:0"><b>${esc(e.title)}</b>${e.sent?.length ? ` <span class="tag ok">${e.sent.map((s) => (s === 'mp' ? 'MP' : 'salon')).join(' + ')}</span>` : ''}${e.error ? ` <span class="tag bad" title="${esc(e.error)}">non envoyé</span>` : ''}<pre>${esc(String(e.text).replace(/```/g, ''))}</pre></div><div class="t">${date(e.at)}</div></div>`).join('') || '<p class="muted" style="margin:0">Aucune alerte depuis le démarrage du panneau. Tout va bien.</p>'}</div>`;
      $('#atest', body).onclick = async () => { const r = await tryDo(() => post('/api/alerts/test')); if (r) toast(r.sent ? `Test envoyé (${r.via.join(' + ')}).` : `Pas envoyé : ${r.error || 'aucun canal configuré'}`, r.sent ? 'ok' : 'bad'); paint(); };
      $('#aset', body).onclick = () => winSettings('alertes');
    };
    win.every(15000, paint);
  } });
}
function winJournal() {
  openWin('journal', { title: 'Journal des actions', icon: '📜', w: 820, h: 560, flush: true, async render(body) {
    const { items } = await api('/api/audit');
    body.innerHTML = `<table class="tbl"><thead><tr><th>Date</th><th>Action</th><th>Détail</th></tr></thead><tbody>
      ${items.map((i) => `<tr><td class="muted small" style="white-space:nowrap">${date(Date.parse(i.at))}</td><td class="mono small">${esc(i.action)}</td><td class="small">${esc(i.detail)}</td></tr>`).join('') || '<tr><td colspan="3" class="empty">Rien pour le moment.</td></tr>'}
      </tbody></table>`;
  } });
}

// ================================================================ Réglages
function winSettings(startTab) {
  const existed = wins.has('reglages');
  const w = openWin('reglages', { title: 'Réglages', icon: '⚙️', w: 900, h: 640, flush: true, async render(body, win) {
    let tab = win.tab || startTab || 'alertes';
    const [s, o] = await Promise.all([api('/api/settings'), api('/api/overview')]);
    const names = [...new Set([...o.apps.map((a) => a.name), ...Object.keys(s.apps)])];
    const paint = () => {
      win.tab = tab;
      body.innerHTML = `<div class="wtool"><div class="tabs" style="margin:0;border:0">${[['alertes', '🔔 Alertes'], ['apps', '🧩 Applications'], ['fichiers', '📁 Fichiers'], ['securite', '🔒 Sécurité']].map(([k, l]) => `<button data-t="${k}" class="${tab === k ? 'on' : ''}">${l}</button>`).join('')}</div><span class="grow"></span>${tab !== 'securite' ? '<button class="btn sm pri" id="ssave">💾 Enregistrer</button>' : ''}</div>
        <form id="sf" style="padding:16px">${{
          alertes: `<div class="form">
            <div class="full notice info">Les alertes arrivent en <b>message privé</b> envoyé par ton bot Orion (même s’il est arrêté, le panneau utilise son jeton). Tu peux aussi ajouter un salon avec un webhook.</div>
            <label>Ton ID Discord <span class="muted">(Discord → Paramètres → Avancés → Mode développeur, puis clic droit sur ton profil → Copier l’identifiant)</span><input class="field mono" name="dmUser" value="${esc(s.alerts.dmUser)}" placeholder="123456789012345678" /></label>
            <label>Fichier .env du bot (où lire DISCORD_TOKEN)<input class="field mono" name="botEnv" value="${esc(s.alerts.botEnv)}" /></label>
            <label class="full">…ou jeton d’un autre bot <span class="muted">(facultatif, sinon celui du .env)</span><input class="field mono" name="botToken" value="${esc(s.alerts.botToken)}" autocomplete="off" /></label>
            <label class="full">Webhook d’un salon <span class="muted">(facultatif)</span><input class="field mono" name="webhook" value="${esc(s.alerts.webhook)}" placeholder="https://discord.com/api/webhooks/…" /></label>
            <label class="chk"><input type="checkbox" name="errors" ${s.alerts.errors !== false ? 'checked' : ''} /> Me prévenir à chaque nouvelle erreur (bug) dans les journaux</label>
            <label class="chk"><input type="checkbox" name="autoRestart" ${s.alerts.autoRestart !== false ? 'checked' : ''} /> Relancer tout seul une appli plantée (3 fois/heure max)</label>
            <label class="chk"><input type="checkbox" name="dailyReport" ${s.alerts.dailyReport ? 'checked' : ''} /> Récap chaque soir (visiteurs, bot, latence, tensions, plantages)</label>
            <label>Heure du récap<input class="field" type="number" min="0" max="23" name="reportHour" value="${s.alerts.reportHour}" /></label>
            <label>Alerte RAM d’une application (% de sa part)<input class="field" type="number" name="memoryPct" value="${s.alerts.memoryPct}" /></label>
            <label>Alerte RAM du VPS (%)<input class="field" type="number" name="systemMemPct" value="${s.alerts.systemMemPct}" /></label>
            <label>Alerte disque (%)<input class="field" type="number" name="diskPct" value="${s.alerts.diskPct}" /></label>
            <label>Fichier des statistiques du bot<input class="field mono" name="botFile" value="${esc(s.stats.botFile)}" /></label></div>`,
          apps: `<p class="sub">Nom affiché, icône, adresse surveillée (alerte si elle ne répond plus + mesure de la latence) et commande de mise à jour lancée dans le dossier de l’application.</p>
            <div class="scroll"><table class="tbl"><thead><tr><th>pm2</th><th>Nom affiché</th><th>Groupe</th><th>Adresse surveillée</th><th>Mise à jour</th></tr></thead><tbody>
            ${names.map((n) => { const m = s.apps[n] || {}; return `<tr data-app="${esc(n)}"><td class="mono small">${esc(n)}</td><td><input class="field" name="label" value="${esc(m.label || n)}" style="min-width:150px" /></td><td><input class="field" name="group" value="${esc(m.group || 'Autres')}" style="min-width:90px" /></td>
              <td><input class="field mono" name="url" value="${esc(m.url || '')}" placeholder="http://127.0.0.1:3000/api/health" style="min-width:220px" /></td><td><input class="field mono" name="deploy" value="${esc(m.deploy || '')}" placeholder="./deploy.sh" style="min-width:150px" /></td></tr>`; }).join('')}
            </tbody></table></div>`,
          fichiers: `<div class="form"><label class="full">Dossiers visibles dans Fichiers (un par ligne)<textarea class="field mono" name="roots">${esc(s.roots.join('\n'))}</textarea></label>
            <label class="full">Dossier des sauvegardes (alerte si rien depuis 36 h)<input class="field mono" name="backupsDir" value="${esc(s.backupsDir)}" /></label></div>`,
          securite: s.open ? `<div class="notice bad">🔓 Le panneau est en <b>mode test sans mot de passe</b>. Avant d’y mettre quoi que ce soit d’important, en SSH : <span class="mono">cd /root/orion/panel && npm run setup && pm2 restart orion-panel</span> (mot de passe + code à 6 chiffres).</div>`
            : `<div class="form" style="max-width:460px"><label class="full">Mot de passe actuel<input class="field" type="password" name="current" autocomplete="current-password" /></label><label class="full">Nouveau (12 caractères minimum)<input class="field" type="password" name="next" autocomplete="new-password" /></label><div><button class="btn pri" id="spw">Changer le mot de passe</button></div></div>`,
        }[tab]}</form>`;
      $$('.tabs button', body).forEach((b) => { b.onclick = () => { collect(); tab = b.dataset.t; paint(); }; });
      $('#ssave', body)?.addEventListener('click', save);
      $('#sf', body).onsubmit = (e) => { e.preventDefault(); if (tab !== 'securite') save(); };
      $('#spw', body)?.addEventListener('click', async (e) => { e.preventDefault(); const f = $('#sf', body); if (await tryDo(() => post('/api/password', { current: f.current.value, next: f.next.value }), 'Mot de passe changé.')) f.reset(); });
    };
    // garde ce qui a été tapé quand on change d'onglet
    const collect = () => {
      const f = $('#sf', body);
      if (!f) return;
      if (tab === 'alertes') {
        for (const k of ['dmUser', 'botEnv', 'botToken', 'webhook', 'reportHour', 'memoryPct', 'systemMemPct', 'diskPct']) s.alerts[k] = f[k].value;
        for (const k of ['errors', 'autoRestart', 'dailyReport']) s.alerts[k] = f[k].checked;
        s.stats.botFile = f.botFile.value;
      }
      if (tab === 'apps') $$('tr[data-app]', f).forEach((r) => { s.apps[r.dataset.app] = { ...(s.apps[r.dataset.app] || {}), ...Object.fromEntries($$('input', r).map((i) => [i.name, i.value])) }; });
      if (tab === 'fichiers') { s.roots = f.roots.value.split('\n').map((x) => x.trim()).filter(Boolean); s.backupsDir = f.backupsDir.value; }
    };
    const save = async () => {
      collect();
      const r = await tryDo(() => put('/api/settings', { roots: s.roots, apps: s.apps, backupsDir: s.backupsDir, pool: s.pool, stats: s.stats, alerts: { ...s.alerts, reportHour: Number(s.alerts.reportHour) } }), 'Réglages enregistrés.');
      if (r) win.rerender();
    };
    paint();
  } });
  if (existed && startTab && w.tab !== startTab) { w.tab = startTab; w.rerender(); }
}

// ================================================================ Démarrage
window.addEventListener('resize', () => { for (const w of wins.values()) { const d = $('#desk'); if (!d || mobile()) continue; if (w.el.offsetLeft > d.clientWidth - 80) w.el.style.left = `${Math.max(0, d.clientWidth - w.el.offsetWidth - 10)}px`; } });
boot();
