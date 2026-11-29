// Statistiques du jour : visites (journal Nginx du panneau), temps de réponse, erreurs, plantages,
// pics de charge (« zones de tension »), utilisation du bot. Lecture incrémentale : rien n'est relu deux fois.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA, config } from './config.js';

const FILE = path.join(DATA, 'stats.json');
const BOT = /bot|crawl|spider|slurp|curl|wget|python|go-http|httpclient|monitor|uptime|preview|headless|facebookexternalhit|discordbot/i;
const ASSET = /\.(js|css|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|map|txt|xml|webmanifest)$|^\/_next\//i;
const day = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
const HOUR = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', hour: 'numeric', hourCycle: 'h23' });
export const hour = (t = Date.now()) => Number(HOUR.format(new Date(t))) % 24;

function blank() {
  return {
    day: day(), offset: null, inode: null,
    hosts: {},          // domaine → { req, pages, visitors:Set, bots, s5xx, s4xx, time:{sum,n}, slow, hours:[24] }
    apps: {},           // application → { checks, fails, lat:{sum,n,max}, restarts, crashes, errors, memPeak }
    hours: Array.from({ length: 24 }, () => ({ cpu: 0, mem: 0, n: 0, cpuMax: 0, memMax: 0, incidents: 0 })),
    incidents: [],      // { at, app, kind, text }
  };
}
let S = load();
function load() {
  try {
    const s = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (s.day !== day()) return { ...blank(), offset: s.offset, inode: s.inode, previous: summary(s) };
    for (const h of Object.values(s.hosts)) h.visitors = new Set(h.visitors);
    return s;
  } catch { return blank(); }
}
let dirty = false;
export function save() {
  if (!dirty) return;
  const out = { ...S, hosts: Object.fromEntries(Object.entries(S.hosts).map(([k, h]) => [k, { ...h, visitors: [...h.visitors] }])) };
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(`${FILE}.tmp`, JSON.stringify(out));
  fs.renameSync(`${FILE}.tmp`, FILE);
  dirty = false;
}
function roll() {
  if (S.day === day()) return null;
  const prev = summary(S);
  S = { ...blank(), offset: S.offset, inode: S.inode, previous: prev };
  dirty = true;
  return prev;
}
const appOf = (name) => (S.apps[name] ||= { checks: 0, fails: 0, lat: { sum: 0, n: 0, max: 0 }, restarts: 0, crashes: 0, errors: 0, memPeak: 0 });

// ----- Ingestion du journal Nginx -----
export function ingestNginx() {
  roll();
  const file = config().stats.nginxLog;
  let st;
  try { st = fs.statSync(file); } catch { return false; }
  if (S.inode == null || S.offset == null) { S.inode = st.ino; S.offset = st.size; } // premier passage : on part de maintenant
  else if (S.inode !== st.ino || S.offset > st.size) { S.inode = st.ino; S.offset = 0; } // fichier renouvelé (logrotate)
  if (st.size === S.offset) return true;
  const len = Math.min(st.size - S.offset, 4 * 1024 * 1024); // 4 Mo max par passage : la suite au prochain
  const buf = Buffer.alloc(len);
  const fd = fs.openSync(file, 'r');
  fs.readSync(fd, buf, 0, len, S.offset);
  fs.closeSync(fd);
  const text = buf.toString('utf8');
  const lastNl = text.lastIndexOf('\n');
  if (lastNl < 0) return true;
  S.offset += Buffer.byteLength(text.slice(0, lastNl + 1));
  const today = day();
  for (const line of text.slice(0, lastNl).split('\n')) {
    const f = line.split('|');
    if (f.length < 9) continue;
    const [msec, ip, host, status, rt, , method, uri] = f;
    const ua = f.slice(8).join('|');
    const t = Number(msec) * 1000;
    if (new Date(t).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' }) !== today) continue;
    const h = (S.hosts[host || '?'] ||= { req: 0, pages: 0, visitors: new Set(), bots: 0, s5xx: 0, s4xx: 0, time: { sum: 0, n: 0 }, slow: 0, hours: Array(24).fill(0) });
    h.req++;
    const code = Number(status);
    if (code >= 500) { h.s5xx++; S.hours[hour(t)].incidents++; }
    else if (code >= 400) h.s4xx++;
    const sec = Number(rt);
    if (Number.isFinite(sec)) { h.time.sum += sec; h.time.n++; if (sec > 2) h.slow++; }
    if (BOT.test(ua)) { h.bots++; continue; }
    if (method === 'GET' && !ASSET.test(uri) && code < 400) {
      h.pages++;
      h.hours[hour(t)]++;
      h.visitors.add(crypto.createHash('sha1').update(`${today}|${ip}|${ua}`).digest('base64').slice(0, 12)); // anonyme, remis à zéro chaque jour
    }
  }
  dirty = true;
  return true;
}

// ----- Évènements remontés par la surveillance -----
export function sample({ cpu, memPct }) {
  roll();
  const b = S.hours[hour()];
  b.cpu += cpu; b.mem += memPct; b.n++; b.cpuMax = Math.max(b.cpuMax, cpu); b.memMax = Math.max(b.memMax, memPct);
  dirty = true;
}
export function check(name, ok, ms) {
  roll();
  const a = appOf(name);
  a.checks++;
  if (!ok) a.fails++;
  else if (Number.isFinite(ms)) { a.lat.sum += ms; a.lat.n++; a.lat.max = Math.max(a.lat.max, ms); }
  dirty = true;
}
export function memory(name, bytes) { const a = appOf(name); if (bytes > a.memPeak) { a.memPeak = bytes; dirty = true; } }
export function incident(app, kind, text) {
  roll();
  const a = appOf(app);
  if (kind === 'restart') a.restarts++;
  if (kind === 'crash') a.crashes++;
  if (kind === 'error') a.errors++;
  S.hours[hour()].incidents++;
  S.incidents.unshift({ at: Date.now(), app, kind, text: String(text).slice(0, 300) });
  S.incidents.length = Math.min(S.incidents.length, 200);
  dirty = true;
}

function bot() {
  try {
    const b = JSON.parse(fs.readFileSync(config().stats.botFile, 'utf8'));
    return { ...b, stale: Date.now() - (b.updatedAt || 0) > 5 * 60e3, avgPing: b.ping?.n ? Math.round(b.ping.sum / b.ping.n) : null };
  } catch { return null; }
}

export function summary(s = S) {
  const hosts = Object.entries(s.hosts).map(([host, h]) => ({
    host, req: h.req, pages: h.pages, visitors: h.visitors instanceof Set ? h.visitors.size : (h.visitors?.length || 0), bots: h.bots,
    s5xx: h.s5xx, s4xx: h.s4xx, avgMs: h.time.n ? Math.round((h.time.sum / h.time.n) * 1000) : null, slow: h.slow,
    peakHour: h.hours.indexOf(Math.max(...h.hours)), hours: h.hours,
  })).sort((a, b) => b.pages - a.pages);
  const apps = Object.entries(s.apps).map(([name, a]) => ({ name, ...a, avgMs: a.lat.n ? Math.round(a.lat.sum / a.lat.n) : null, maxMs: a.lat.max || null, uptimePct: a.checks ? Math.round(((a.checks - a.fails) / a.checks) * 1000) / 10 : null }));
  const hours = s.hours.map((h, i) => ({ h: i, cpu: h.n ? Math.round(h.cpu / h.n) : null, mem: h.n ? Math.round(h.mem / h.n) : null, cpuMax: h.cpuMax, memMax: h.memMax, incidents: h.incidents }));
  // Zones de tension : heures avec pics de processeur/mémoire ou incidents
  const tension = hours.filter((h) => h.cpuMax >= 80 || h.memMax >= 85 || h.incidents >= 3)
    .map((h) => ({ ...h, score: (h.cpuMax >= 80 ? h.cpuMax : 0) + (h.memMax >= 85 ? h.memMax : 0) + h.incidents * 10 })).sort((a, b) => b.score - a.score).slice(0, 4);
  return { day: s.day, hosts, apps, hours, tension, incidents: s.incidents.slice(0, 50), visitors: hosts.reduce((t, h) => t + h.visitors, 0), pages: hosts.reduce((t, h) => t + h.pages, 0) };
}
export const today = () => ({ ...summary(), bot: bot(), nginxStats: fs.existsSync(config().stats.nginxLog), previous: S.previous || null });
export { roll, bot };
