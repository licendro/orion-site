// Gestion de Nginx : sites (lire, modifier, activer, désactiver, créer), test de la config, rechargement,
// certificat HTTPS. Toute modification est testée (nginx -t) et annulée automatiquement si elle casse quelque chose.
import fs from 'node:fs';
import path from 'node:path';
import { DATA } from './config.js';
import { has, run, startJob, tryRun } from './run.js';

const ROOT = process.env.NGINX_DIR || '/etc/nginx';
const AVAIL = path.join(ROOT, 'sites-available');
const ENABLED = path.join(ROOT, 'sites-enabled');
const CONFD = path.join(ROOT, 'conf.d');
const BACKUPS = path.join(DATA, 'nginx-backups');
const NAME = /^[A-Za-z0-9_.-]{1,80}$/;
const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

export const installed = () => fs.existsSync(ROOT);
const fileOf = (name) => {
  if (!NAME.test(name)) throw new Error('Nom de site invalide');
  for (const dir of [AVAIL, CONFD]) { const f = path.join(dir, name); if (fs.existsSync(f)) return f; }
  return path.join(AVAIL, name);
};

function parse(text) {
  const strip = text.replace(/#.*$/gm, '');
  const all = (re) => [...strip.matchAll(re)].map((m) => m[1].trim());
  return {
    domains: [...new Set(all(/server_name\s+([^;]+);/g).flatMap((s) => s.split(/\s+/)).filter((d) => d && d !== '_'))],
    listens: [...new Set(all(/listen\s+([^;]+);/g))],
    proxies: [...new Set(all(/proxy_pass\s+([^;]+);/g))],
    ports: [...new Set(all(/proxy_pass\s+https?:\/\/[^:/;]+:(\d+)/g).map(Number))],
    roots: [...new Set(all(/\broot\s+([^;]+);/g))],
    ssl: /ssl_certificate\s/.test(strip),
    restricted: /\bdeny\s+all\s*;/.test(strip),
  };
}

export function sites() {
  if (!installed()) return [];
  const enabled = new Map();
  try {
    for (const f of fs.readdirSync(ENABLED)) {
      const p = path.join(ENABLED, f);
      try { enabled.set(fs.realpathSync(p), f); } catch { enabled.set(p, f); }
    }
  } catch { /* pas de sites-enabled */ }
  const out = [];
  for (const [dir, kind] of [[AVAIL, 'site'], [CONFD, 'conf']]) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const name of names) {
      const file = path.join(dir, name);
      try {
        const st = fs.statSync(file);
        if (!st.isFile()) continue;
        if (kind === 'conf' && !name.endsWith('.conf')) continue;
        const text = fs.readFileSync(file, 'utf8');
        out.push({ name, kind, file, enabled: kind === 'conf' ? true : enabled.has(fs.realpathSync(file)), mtime: st.mtimeMs, size: st.size, ...parse(text), panel: name.startsWith('orion-panel-') });
      } catch { /* illisible */ }
    }
  }
  return out.sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name));
}

export const read = (name) => { const f = fileOf(name); return { name, file: f, content: fs.readFileSync(f, 'utf8') }; };

export async function test() { return tryRun('nginx', ['-t'], { timeout: 20000 }); }
export async function reload() {
  const t = await test();
  if (!t.ok) throw new Error(`La configuration Nginx a une erreur, rien n’a été rechargé :\n${t.out}`);
  const r = await tryRun('systemctl', ['reload', 'nginx'], { timeout: 20000 });
  if (!r.ok) { const r2 = await tryRun('nginx', ['-s', 'reload']); if (!r2.ok) throw new Error(r.out || r2.out); }
  return t.out;
}

function backup(file) {
  if (!fs.existsSync(file)) return null;
  fs.mkdirSync(BACKUPS, { recursive: true, mode: 0o700 });
  const b = path.join(BACKUPS, `${path.basename(file)}.${Date.now()}`);
  fs.copyFileSync(file, b);
  // garder les 20 dernières versions de chaque site
  const mine = fs.readdirSync(BACKUPS).filter((f) => f.startsWith(`${path.basename(file)}.`)).sort();
  for (const old of mine.slice(0, -20)) fs.rmSync(path.join(BACKUPS, old), { force: true });
  return b;
}
// Applique un changement ; s'il casse la config, on remet tout comme avant
async function safely(change, undo) {
  change();
  const t = await test();
  if (!t.ok) { undo(); throw new Error(`Nginx refuse ce changement (rien n’a été appliqué) :\n${t.out}`); }
  await reload();
  return t.out;
}

export async function write(name, content) {
  const file = fileOf(name);
  const prev = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  backup(file);
  return safely(() => fs.writeFileSync(file, content), () => (prev == null ? fs.rmSync(file, { force: true }) : fs.writeFileSync(file, prev)));
}
export async function setEnabled(name, on) {
  const file = fileOf(name);
  if (!file.startsWith(AVAIL)) throw new Error('Seuls les sites de sites-available s’activent ou se désactivent.');
  const link = path.join(ENABLED, name);
  const existing = fs.readdirSync(ENABLED).map((f) => path.join(ENABLED, f)).filter((p) => { try { return fs.realpathSync(p) === fs.realpathSync(file); } catch { return false; } });
  if (on) {
    if (existing.length) return 'Déjà activé';
    return safely(() => fs.symlinkSync(file, link), () => fs.rmSync(link, { force: true }));
  }
  if (!existing.length) return 'Déjà désactivé';
  return safely(() => existing.forEach((p) => fs.rmSync(p, { force: true })), () => fs.symlinkSync(file, existing[0]));
}
export async function remove(name) {
  const file = fileOf(name);
  await setEnabled(name, false).catch(() => {});
  backup(file);
  fs.rmSync(file, { force: true });
  return reload();
}
export function backups(name) {
  try { return fs.readdirSync(BACKUPS).filter((f) => f.startsWith(`${name}.`)).sort().reverse().map((f) => ({ id: f, at: Number(f.split('.').pop()) })); } catch { return []; }
}
export async function restore(name, id) {
  if (!id.startsWith(`${name}.`) || id.includes('/')) throw new Error('Version invalide');
  return write(name, fs.readFileSync(path.join(BACKUPS, id), 'utf8'));
}

// Nouveau site : un domaine → une application locale (port), avec WebSocket, envois de 100 Mo, IP autorisées
export async function create({ domain, port, ips = [], name }) {
  domain = String(domain || '').trim().toLowerCase();
  port = Number(port);
  if (!DOMAIN.test(domain)) throw new Error('Nom de domaine invalide (ex. rp.jdev-hub.fr)');
  if (!(port >= 1 && port <= 65535)) throw new Error('Port invalide');
  const allow = ips.map((i) => String(i).trim()).filter(Boolean);
  for (const ip of allow) if (!/^[0-9a-f:.]+(\/\d{1,3})?$/i.test(ip)) throw new Error(`Adresse IP invalide : ${ip}`);
  name = name || domain;
  const file = fileOf(name);
  if (fs.existsSync(file)) throw new Error('Un site porte déjà ce nom');
  const conf = `# Créé par le panneau VPS le ${new Date().toLocaleString('fr-FR', { timeZone: 'Europe/Paris' })}
server {
    listen 80;${fs.existsSync('/proc/net/if_inet6') ? '\n    listen [::]:80;' : ''}
    server_name ${domain};
    client_max_body_size 100m;

    location / {
${allow.length ? `${allow.map((ip) => `        allow ${ip};`).join('\n')}\n        deny all;\n\n` : ''}        proxy_pass http://127.0.0.1:${port};
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 120s;
    }
}
`;
  fs.writeFileSync(file, conf);
  try { await setEnabled(name, true); } catch (e) { fs.rmSync(file, { force: true }); throw e; }
  return { name, file };
}

// Certificat HTTPS gratuit (Let's Encrypt) : tâche suivie en direct
export async function certificate(domain, email) {
  if (!DOMAIN.test(String(domain))) throw new Error('Domaine invalide');
  if (!(await has('certbot'))) throw new Error('certbot n’est pas installé (apt install certbot python3-certbot-nginx).');
  const args = ['--nginx', '-d', domain, '--non-interactive', '--agree-tos', '--redirect'];
  if (email && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) args.push('-m', email); else args.push('--register-unsafely-without-email');
  return startJob(`certificat-${domain}`, [{ label: `Certificat HTTPS pour ${domain}`, cmd: 'certbot', args }]);
}

// Journal de statistiques (visites, temps de réponse) : un fichier ajouté dans conf.d
export const STATS_CONF = path.join(CONFD, 'orion-panel-stats.conf');
export async function enableStats(logFile) {
  const conf = `# Ajouté par le panneau VPS : statistiques (visiteurs, temps de réponse, erreurs) pour le récap du soir
log_format orion_stats '$msec|$remote_addr|$host|$status|$request_time|$upstream_response_time|$request_method|$uri|$http_user_agent';
access_log ${logFile} orion_stats;
`;
  return safely(() => fs.writeFileSync(STATS_CONF, conf), () => fs.rmSync(STATS_CONF, { force: true }));
}
export const statsEnabled = () => fs.existsSync(STATS_CONF);
export async function version() { const r = await tryRun('nginx', ['-v']); return r.out.replace(/^nginx version:\s*/, '').trim(); }
export async function status() {
  const r = await tryRun('systemctl', ['is-active', 'nginx'], { timeout: 5000 });
  if (/^(active|inactive|failed|activating|deactivating)$/.test(r.out.trim())) return r.out.trim();
  return (await tryRun('pgrep', ['-x', 'nginx'], { timeout: 5000 })).ok ? 'active' : 'inactive';
}
export { run };
