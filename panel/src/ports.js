// Ports ouverts sur le VPS (qui écoute où), redirections de ports et pare-feu (ufw).
import fs from 'node:fs';
import { config, patchConfig } from './config.js';
import { apps } from './system.js';
import { has, tryRun } from './run.js';

const parent = (pid) => { try { return Number(fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ')[1]); } catch { return 0; } };
const cmdline = (pid) => { try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').join(' ').trim(); } catch { return ''; } };

const KNOWN = { 22: 'SSH', 80: 'HTTP (Nginx)', 443: 'HTTPS (Nginx)', 53: 'DNS', 3306: 'MySQL / MariaDB', 5432: 'PostgreSQL', 6379: 'Redis', 27017: 'MongoDB', 30120: 'FiveM', 40120: 'txAdmin', 25: 'Mail (SMTP)', 9090: 'Cockpit' };

export async function list() {
  const r = await tryRun('ss', ['-H', '-tulpn'], { timeout: 10000 });
  if (!r.ok) throw new Error(`Impossible de lister les ports : ${r.out}`);
  const pm2 = await apps().catch(() => []);
  const byPid = new Map(pm2.filter((a) => a.pid).map((a) => [a.pid, a]));
  const owner = (pid) => { for (let p = pid, i = 0; p > 1 && i < 8; p = parent(p), i++) if (byPid.has(p)) return byPid.get(p); return null; };
  const rows = new Map();
  for (const line of r.out.split('\n')) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 5) continue;
    const [proto, state, , , local] = cols;
    const proc = cols.slice(6).join(' ');
    const i = local.lastIndexOf(':');
    const addr = local.slice(0, i).replace(/^\[|\]$/g, '').replace(/%.*$/, '');
    const port = Number(local.slice(i + 1));
    if (!port) continue;
    if (proto === 'udp' && state !== 'UNCONN') continue;
    const m = proc.match(/\("([^"]+)",pid=(\d+)/);
    const pid = m ? Number(m[2]) : null;
    const key = `${proto}:${port}`;
    const row = rows.get(key) || { proto, port, addrs: [], process: m?.[1] || '', pid, app: null, cmd: '', known: KNOWN[port] || '' };
    if (!row.addrs.includes(addr)) row.addrs.push(addr);
    if (pid && !row.app) { const a = owner(pid); if (a) row.app = { name: a.name, label: a.label }; row.cmd = cmdline(pid).slice(0, 200); }
    rows.set(key, row);
  }
  return [...rows.values()].map((r) => ({ ...r, public: r.addrs.some((a) => !/^(127\.|::1$|localhost)/.test(a)) })).sort((a, b) => a.port - b.port);
}

// Port libre conseillé pour une nouvelle application
export async function free(from = 3001) {
  const used = new Set((await list()).map((r) => r.port));
  for (let p = from; p < 65000; p++) if (!used.has(p)) return p;
  return null;
}

// ----- Redirections (iptables REDIRECT, IPv4 + IPv6) -----
const TAG = 'orion-panel';
const spec = (r) => ['-p', r.proto || 'tcp', '--dport', String(r.from), '-m', 'comment', '--comment', `${TAG}:${r.from}->${r.to}`, '-j', 'REDIRECT', '--to-ports', String(r.to)];
async function apply(r, op) {
  const out = [];
  for (const bin of ['iptables', 'ip6tables']) {
    if (!(await has(bin))) continue;
    if (op === '-A' && (await tryRun(bin, ['-t', 'nat', '-C', 'PREROUTING', ...spec(r)])).ok) continue;
    const x = await tryRun(bin, ['-t', 'nat', op, 'PREROUTING', ...spec(r)]);
    if (!x.ok && bin === 'iptables') throw new Error(x.out);
    out.push(bin);
  }
  return out;
}
export const redirects = () => config().redirects;
export async function addRedirect({ from, to, proto = 'tcp', note = '' }) {
  from = Number(from); to = Number(to);
  if (!(from > 0 && from < 65536 && to > 0 && to < 65536) || from === to) throw new Error('Ports invalides');
  if ([22, 80, 443].includes(from)) throw new Error('Les ports 22, 80 et 443 ne peuvent pas être redirigés depuis le panneau (risque de te couper l’accès).');
  if (!['tcp', 'udp'].includes(proto)) throw new Error('Protocole : tcp ou udp');
  if (redirects().some((r) => r.from === from && r.proto === proto)) throw new Error('Ce port est déjà redirigé');
  const r = { from, to, proto, note: String(note).slice(0, 80), at: Date.now() };
  await apply(r, '-A');
  patchConfig((c) => { c.redirects.push(r); });
  return r;
}
export async function removeRedirect({ from, proto = 'tcp' }) {
  const r = redirects().find((x) => x.from === Number(from) && x.proto === proto);
  if (!r) throw new Error('Redirection introuvable');
  await apply(r, '-D').catch(() => {});
  patchConfig((c) => { c.redirects = c.redirects.filter((x) => !(x.from === r.from && x.proto === r.proto)); });
}
export async function restoreRedirects() { for (const r of redirects()) await apply(r, '-A').catch((e) => console.error('[redirection]', e.message)); }

// ----- Pare-feu ufw -----
export async function firewall() {
  if (!(await has('ufw'))) return { installed: false, active: false, rules: [] };
  const r = await tryRun('ufw', ['status', 'numbered'], { timeout: 10000 });
  const active = /Status: active/i.test(r.out);
  const rules = r.out.split('\n').map((l) => l.match(/^\[\s*(\d+)\]\s+(.+?)\s{2,}(ALLOW|DENY|REJECT|LIMIT)\s+(IN|OUT)?\s*(.*)$/)).filter(Boolean)
    .map((m) => ({ n: Number(m[1]), to: m[2].trim(), action: m[3], dir: m[4] || 'IN', from: m[5].trim() }));
  return { installed: true, active, rules };
}
export async function firewallRule({ port, proto = 'tcp', allow = true, from = '' }) {
  port = Number(port);
  if (!(port > 0 && port < 65536)) throw new Error('Port invalide');
  if (!allow && port === 22) throw new Error('Fermer le port 22 te couperait l’accès SSH : refusé.');
  if (!['tcp', 'udp'].includes(proto)) throw new Error('Protocole : tcp ou udp');
  if (from && !/^[0-9a-f:.]+(\/\d{1,3})?$/i.test(from)) throw new Error('Adresse IP invalide');
  const args = from ? [allow ? 'allow' : 'deny', 'from', from, 'to', 'any', 'port', String(port), 'proto', proto] : [allow ? 'allow' : 'deny', `${port}/${proto}`];
  const r = await tryRun('ufw', args, { timeout: 15000 });
  if (!r.ok) throw new Error(r.out);
  return r.out;
}
export async function firewallDelete(n) {
  const fw = await firewall();
  const rule = fw.rules.find((x) => x.n === Number(n));
  if (!rule) throw new Error('Règle introuvable');
  if (/^22(\/tcp)?\b|OpenSSH/i.test(rule.to) && rule.action === 'ALLOW' && fw.rules.filter((x) => /^22(\/tcp)?\b|OpenSSH/i.test(x.to) && x.action === 'ALLOW').length <= 1) throw new Error('C’est la dernière règle qui autorise SSH : la supprimer te couperait l’accès.');
  const r = await tryRun('ufw', ['--force', 'delete', String(n)], { timeout: 15000 });
  if (!r.ok) throw new Error(r.out);
  return r.out;
}
