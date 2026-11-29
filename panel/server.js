// ============================================================================
//  Panneau de gestion du VPS (Orion)
//  Applications pm2 (démarrer, arrêter, mémoire, journaux, mises à jour), état du serveur,
//  explorateur de fichiers, alertes Discord. Écoute sur 127.0.0.1 : on y accède via Nginx + HTTPS.
// ============================================================================
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import Fastify from 'fastify';
import { audit, config, patchConfig, readAudit, saveConfig } from './src/config.js';
import { check, hashPassword, login, logout } from './src/auth.js';
import { action, apps, deploy, gitInfo, setMemory, systemStats } from './src/system.js';
import { job, runningJobs } from './src/run.js';
import * as files from './src/files.js';
import { history, report, startMonitor } from './src/monitor.js';
import { channels, events, send } from './src/notify.js';
import { limitOf, snapshot as loansNow } from './src/pool.js';
import * as nginx from './src/nginx.js';
import * as ports from './src/ports.js';
import * as github from './src/github.js';
import * as envs from './src/envs.js';
import * as stats from './src/stats.js';

const run = promisify(execFile);
const PUBLIC = new URL('./public/', import.meta.url).pathname;
const c0 = config();
if (!c0.auth.hash && !c0.auth.disabled && !(c0.auth.codeOnly && c0.auth.totp)) { console.error('Panneau non configuré : lance d’abord « npm run setup ».'); process.exit(1); }

const app = Fastify({ trustProxy: '127.0.0.1', bodyLimit: 1024 * 1024 });
app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: 100 * 1024 * 1024 }, (req, body, done) => done(null, body));

const cookies = (req) => Object.fromEntries(String(req.headers.cookie || '').split(';').map((x) => x.trim().split('=')).filter((x) => x[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
const COOKIE = 'orion_panel';

// En-têtes de sécurité sur toutes les réponses
app.addHook('onSend', async (req, reply, payload) => {
  reply.header('X-Frame-Options', 'DENY').header('X-Content-Type-Options', 'nosniff').header('Referrer-Policy', 'no-referrer')
    .header('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'")
    .header('Cache-Control', 'no-store');
  return payload;
});

// Toute l'API (sauf la connexion) exige une session ; les actions exigent l'en-tête X-Panel (anti-CSRF)
app.addHook('onRequest', async (req, reply) => {
  if (!req.url.startsWith('/api/') || req.url.startsWith('/api/login')) return;
  if (!check(cookies(req)[COOKIE])) return reply.code(401).send({ error: 'Session expirée, reconnecte-toi.' });
  if (req.method !== 'GET' && req.headers['x-panel'] !== '1') return reply.code(403).send({ error: 'Requête refusée' });
});

const fail = (reply, e, code = 400) => reply.code(code).send({ error: e.message || String(e) });
const safe = (fn) => async (req, reply) => { try { return await fn(req, reply); } catch (e) { return fail(reply, e); } };

// ---------- Pages ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
app.get('/', (req, reply) => reply.type(TYPES['.html']).send(fs.readFileSync(path.join(PUBLIC, 'index.html'))));
app.get('/assets/:file', (req, reply) => {
  const f = path.join(PUBLIC, path.basename(req.params.file));
  if (!fs.existsSync(f)) return reply.code(404).send('');
  reply.type(TYPES[path.extname(f)] || 'application/octet-stream').send(fs.readFileSync(f));
});

// ---------- Connexion ----------
app.get('/api/login-mode', async () => ({ codeOnly: !!config().auth.codeOnly }));
app.post('/api/login', async (req, reply) => {
  const r = login(req.body || {}, req.ip);
  if (r.error) { audit('connexion.echec', req.ip); return fail(reply, r.error, 401); }
  audit('connexion', req.ip);
  reply.header('Set-Cookie', `${COOKIE}=${r.token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200${req.protocol === 'https' || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}`);
  return { ok: true };
});
app.post('/api/logout', async (req, reply) => {
  logout(cookies(req)[COOKIE]);
  reply.header('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
  return { ok: true };
});
app.get('/api/me', async () => ({ user: config().auth.user, twofa: !!config().auth.totp, open: !!config().auth.disabled, host: (await import('node:os')).hostname() }));
app.put('/api/pool', safe(async (req) => {
  const p = req.body || {};
  patchConfig((c) => { c.pool = { enabled: p.enabled !== false, maxLoanPct: Math.min(100, Math.max(5, Number(p.maxLoanPct) || 30)), minutes: Math.min(720, Math.max(5, Number(p.minutes) || 30)) }; });
  audit('memoire.partage', JSON.stringify(config().pool));
  return { ok: true, pool: config().pool };
}));

// ---------- Vue d'ensemble ----------
app.get('/api/overview', async (req, reply) => {
  try {
    const [system, list] = await Promise.all([systemStats(), apps()]);
    return { system, apps: list.map((a) => ({ ...a, limit: limitOf(a) })), loans: loansNow(), pool: config().pool, history: history(), jobs: runningJobs().map((j) => ({ id: j.id, name: j.name, cmd: j.cmd })) };
  } catch (e) { return fail(reply, e, 500); }
});

// ---------- Applications ----------
const findApp = async (name) => { const a = (await apps()).find((x) => x.name === name); if (!a) throw new Error('Application introuvable dans pm2'); return a; };

app.post('/api/apps/:name/:act', async (req, reply) => {
  try { const r = await action(req.params.name, req.params.act); audit(`app.${req.params.act}`, req.params.name); return { ok: true, ...r }; } catch (e) { return fail(reply, e); }
});
app.post('/api/apps/:name/memory', async (req, reply) => {
  try {
    const r = await setMemory(req.params.name, req.body?.mb, { lend: req.body?.lend !== false });
    audit('app.memoire', `${req.params.name} → ${req.body?.mb} Mo`);
    return { ok: true, ...r };
  } catch (e) { return fail(reply, e); }
});
app.post('/api/apps/:name/deploy', async (req, reply) => {
  try {
    const j = await deploy(req.params.name);
    audit('app.mise_a_jour', req.params.name);
    return { id: j.id };
  } catch (e) { return fail(reply, e); }
});
app.get('/api/jobs/:id', async (req, reply) => {
  const j = job(req.params.id);
  return j ? { status: j.status, out: j.out, code: j.code, started: j.started, ended: j.ended, cmd: j.cmd } : fail(reply, new Error('Tâche introuvable'), 404);
});
app.get('/api/apps/:name/git', async (req, reply) => {
  try { const a = await findApp(req.params.name); return { git: await gitInfo(a.cwd) }; } catch (e) { return fail(reply, e); }
});

// Journaux : lecture de la fin du fichier, puis suite en direct à partir d'une position
app.get('/api/apps/:name/logs', async (req, reply) => {
  try {
    const a = await findApp(req.params.name);
    const file = req.query.type === 'err' ? a.errLog : a.outLog;
    if (!file || !fs.existsSync(file)) return { content: '', offset: 0, size: 0 };
    const size = fs.statSync(file).size;
    let start = req.query.offset != null ? Number(req.query.offset) : Math.max(0, size - 64 * 1024);
    if (start > size) start = 0; // fichier vidé entre-temps
    const len = Math.min(size - start, 256 * 1024);
    const buf = Buffer.alloc(len);
    if (len) { const fd = fs.openSync(file, 'r'); fs.readSync(fd, buf, 0, len, start); fs.closeSync(fd); }
    return { content: buf.toString('utf8'), offset: start + len, size, file };
  } catch (e) { return fail(reply, e); }
});
app.get('/api/apps/:name/logs/download', async (req, reply) => {
  try {
    const a = await findApp(req.params.name);
    const file = req.query.type === 'err' ? a.errLog : a.outLog;
    reply.header('Content-Disposition', `attachment; filename="${a.name}-${req.query.type === 'err' ? 'erreurs' : 'sortie'}.log"`).type('text/plain; charset=utf-8');
    return reply.send(fs.createReadStream(file));
  } catch (e) { return fail(reply, e); }
});
app.post('/api/apps/:name/logs/flush', async (req, reply) => {
  try { await findApp(req.params.name); await run(process.env.PM2_BIN || 'pm2', ['flush', req.params.name], { timeout: 20000 }); audit('app.journaux_vides', req.params.name); return { ok: true }; }
  catch (e) { return fail(reply, e); }
});

// ---------- Fichiers ----------
app.get('/api/files/roots', safe(async () => ({ roots: files.roots() })));
app.get('/api/files', safe(async (req) => files.list(req.query.path || config().roots[0])));
app.get('/api/file', safe(async (req) => files.read(req.query.path)));
app.put('/api/file', safe(async (req) => { const m = files.write(req.body.path, req.body.content, req.body.mtime); audit('fichier.modifie', req.body.path); return { ok: true, mtime: m }; }));
app.post('/api/files/mkdir', safe(async (req) => { const d = files.mkdir(req.body.path); audit('fichier.dossier', d); return { ok: true, path: d }; }));
app.post('/api/files/rename', safe(async (req) => { const d = files.rename(req.body.path, req.body.name); audit('fichier.renomme', `${req.body.path} → ${d}`); return { ok: true, path: d }; }));
app.delete('/api/file', safe(async (req) => { const d = files.remove(req.query.path); audit('fichier.supprime', req.query.path); return { ok: true, trash: d }; }));
app.post('/api/files/upload', safe(async (req) => { const f = files.saveUpload(req.query.dir, req.query.name, req.body); audit('fichier.envoye', f); return { ok: true, path: f }; }));
app.get('/api/files/download', safe(async (req, reply) => {
  const f = files.resolveSafe(req.query.path);
  if (fs.statSync(f).isDirectory()) throw new Error('Télécharge les fichiers un par un');
  audit('fichier.telecharge', f);
  reply.header('Content-Disposition', `attachment; filename="${encodeURIComponent(path.basename(f))}"`).type('application/octet-stream');
  return reply.send(fs.createReadStream(f));
}));
app.get('/api/trash', safe(async () => ({ items: files.trash() })));
app.post('/api/trash/restore', safe(async (req) => { const d = files.restore(req.body.name); audit('fichier.restaure', d); return { ok: true, path: d }; }));


// ---------- Nginx ----------
app.get('/api/nginx', safe(async () => ({ installed: nginx.installed(), status: await nginx.status(), version: await nginx.version(), sites: nginx.sites(), stats: nginx.statsEnabled() })));
app.get('/api/nginx/site', safe(async (req) => ({ ...nginx.read(req.query.name), backups: nginx.backups(req.query.name) })));
app.put('/api/nginx/site', safe(async (req) => { const out = await nginx.write(req.body.name, String(req.body.content ?? '')); audit('nginx.modifie', req.body.name); return { ok: true, out }; }));
app.post('/api/nginx/site', safe(async (req) => { const r = await nginx.create(req.body || {}); audit('nginx.cree', `${req.body.domain} → ${req.body.port}`); return r; }));
app.post('/api/nginx/enable', safe(async (req) => { const out = await nginx.setEnabled(req.body.name, !!req.body.on); audit(req.body.on ? 'nginx.active' : 'nginx.desactive', req.body.name); return { ok: true, out }; }));
app.post('/api/nginx/restore', safe(async (req) => { const out = await nginx.restore(req.body.name, req.body.id); audit('nginx.restaure', req.body.id); return { ok: true, out }; }));
app.delete('/api/nginx/site', safe(async (req) => { await nginx.remove(req.query.name); audit('nginx.supprime', req.query.name); return { ok: true }; }));
app.post('/api/nginx/test', safe(async () => nginx.test()));
app.post('/api/nginx/reload', safe(async () => { const out = await nginx.reload(); audit('nginx.recharge'); return { ok: true, out }; }));
app.post('/api/nginx/certificate', safe(async (req) => { const j = await nginx.certificate(req.body.domain, req.body.email); audit('nginx.certificat', req.body.domain); return { id: j.id }; }));
app.post('/api/nginx/stats', safe(async () => { const out = await nginx.enableStats(config().stats.nginxLog); audit('nginx.statistiques', 'activées'); return { ok: true, out }; }));

// ---------- Ports, redirections, pare-feu ----------
app.get('/api/ports', safe(async () => ({ ports: await ports.list(), redirects: ports.redirects(), firewall: await ports.firewall(), free: await ports.free() })));
app.post('/api/ports/redirect', safe(async (req) => { const r = await ports.addRedirect(req.body || {}); audit('port.redirection', `${r.from} → ${r.to}`); return r; }));
app.delete('/api/ports/redirect', safe(async (req) => { await ports.removeRedirect({ from: req.query.from, proto: req.query.proto }); audit('port.redirection_supprimee', req.query.from); return { ok: true }; }));
app.post('/api/ports/firewall', safe(async (req) => { const out = await ports.firewallRule(req.body || {}); audit(req.body.allow ? 'parefeu.ouvre' : 'parefeu.ferme', `${req.body.port}/${req.body.proto || 'tcp'}${req.body.from ? ` depuis ${req.body.from}` : ''}`); return { ok: true, out }; }));
app.delete('/api/ports/firewall', safe(async (req) => { const out = await ports.firewallDelete(req.query.n); audit('parefeu.regle_supprimee', req.query.n); return { ok: true, out }; }));
app.post('/api/ports/kill', safe(async (req) => {
  const pid = Number(req.body?.pid);
  const row = (await ports.list()).find((p) => p.pid === pid);
  if (!row) throw new Error('Ce processus n’écoute sur aucun port');
  if (pid === process.pid || [22, 80, 443].includes(row.port)) throw new Error('Processus protégé (panneau, SSH ou Nginx).');
  process.kill(pid, 'SIGTERM');
  audit('port.processus_arrete', `${row.process} (${pid}) port ${row.port}`);
  return { ok: true };
}));

// ---------- GitHub ----------
app.get('/api/github', safe(async () => ({ ...github.linked(), local: await github.localRepos() })));
app.get('/api/github/repos', safe(async () => ({ repos: await github.repos() })));
app.post('/api/github/link', safe(async (req) => { const r = await github.link(req.body?.token); audit('github.lie', r.login); return r; }));
app.post('/api/github/unlink', safe(async () => { github.unlink(); audit('github.delie'); return { ok: true }; }));
app.post('/api/github/dir', safe(async (req) => { github.setDir(req.body?.dir); return { ok: true }; }));
app.post('/api/github/clone', safe(async (req) => { const j = github.clone(req.body.full, req.body.folder); audit('github.clone', req.body.full); return { id: j.id }; }));
app.post('/api/github/pull', safe(async (req) => { const j = await github.pull(req.body?.all ? 'all' : (req.body?.dirs || []), { deploy: !!req.body?.deploy }); audit('github.pull', req.body?.all ? 'tout' : (req.body?.dirs || []).join(', ')); return { id: j.id }; }));

// ---------- Fichiers .env ----------
app.get('/api/envs', safe(async () => ({ files: await envs.list() })));
app.get('/api/env', safe(async (req) => envs.read(req.query.path)));
app.post('/api/env/reveal', safe(async (req) => { audit('env.affiche', `${req.body.path} ${req.body.key}`); return { value: await envs.reveal(req.body.path, req.body.key) }; }));
app.put('/api/env', safe(async (req) => {
  const r = await envs.update(req.body.path, { set: req.body.set || {}, remove: req.body.remove || [] });
  audit('env.modifie', `${req.body.path} : ${[...Object.keys(req.body.set || {}), ...(req.body.remove || []).map((k) => `-${k}`)].join(', ')}`);
  for (const name of req.body.restart || []) await action(name, 'restart').then(() => audit('app.restart', `${name} (après .env)`)).catch(() => {});
  return r;
}));

// ---------- Alertes, journal, réglages ----------
app.get('/api/alerts', async () => ({ events, ...channels() }));
app.get('/api/alerts/channels', async () => channels());
app.post('/api/alerts/test', async () => { const sent = await send('✅ Test du panneau', 'Les alertes du panneau VPS arrivent bien ici.', 'ok'); return { sent, error: events[0]?.error || null, via: events[0]?.sent || [] }; });
app.post('/api/alerts/report', async () => { const sent = await report(); return { sent, error: events[0]?.error || null }; });
app.get('/api/stats', async () => stats.today());
app.get('/api/audit', async () => ({ items: readAudit() }));

app.get('/api/settings', async () => {
  const c = config();
  return { roots: c.roots, apps: c.apps, backupsDir: c.backupsDir, pool: c.pool, stats: c.stats, open: !!c.auth.disabled,
    alerts: { ...c.alerts, webhook: c.alerts.webhook ? '••••••' + c.alerts.webhook.slice(-6) : '', botToken: c.alerts.botToken ? '••••••' : '' } };
});
app.put('/api/settings', safe(async (req) => {
  const b = req.body || {};
  const c = config();
  const roots = (Array.isArray(b.roots) ? b.roots : []).map((r) => String(r).trim()).filter((r) => r.startsWith('/') && r !== '/');
  if (!roots.length) throw new Error('Ajoute au moins un dossier (chemin absolu, pas « / »).');
  const appsMeta = {};
  for (const [name, m] of Object.entries(b.apps || {})) {
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(name)) continue;
    appsMeta[name] = { label: String(m.label || name).slice(0, 60), url: String(m.url || '').slice(0, 300), deploy: String(m.deploy || '').slice(0, 500), group: String(m.group || 'Autres').slice(0, 40), icon: String(m.icon || '').slice(0, 8) };
  }
  const a = b.alerts || {};
  const webhook = a.webhook && !String(a.webhook).startsWith('••') ? String(a.webhook).trim() : c.alerts.webhook;
  if (webhook && !/^https:\/\/(discord\.com|discordapp\.com)\/api\/webhooks\//.test(webhook)) throw new Error('Le webhook doit être une adresse Discord (https://discord.com/api/webhooks/…).');
  const dmUser = String(a.dmUser ?? c.alerts.dmUser).trim();
  if (dmUser && !/^\d{15,21}$/.test(dmUser)) throw new Error('L’ID Discord est un nombre de 17 à 20 chiffres (clic droit sur ton profil → Copier l’identifiant).');
  const botToken = a.botToken && !String(a.botToken).startsWith('••') ? String(a.botToken).trim() : (a.botToken === '' ? '' : c.alerts.botToken);
  const p = b.pool || {};
  saveConfig({ ...c, roots, apps: appsMeta, backupsDir: String(b.backupsDir || c.backupsDir),
    pool: { enabled: p.enabled !== false, maxLoanPct: Math.min(100, Math.max(5, Number(p.maxLoanPct) || 30)), minutes: Math.min(720, Math.max(5, Number(p.minutes) || 30)) },
    stats: { ...c.stats, ...(b.stats?.botFile ? { botFile: String(b.stats.botFile) } : {}) },
    alerts: {
      ...c.alerts, webhook, dmUser, botToken, botEnv: String(a.botEnv || c.alerts.botEnv),
      memoryPct: Number(a.memoryPct) || 90, systemMemPct: Number(a.systemMemPct) || 90, diskPct: Number(a.diskPct) || 85,
      errors: a.errors !== false, autoRestart: a.autoRestart !== false,
      dailyReport: !!a.dailyReport, reportHour: Math.min(23, Math.max(0, Number(a.reportHour ?? 22))),
    } });
  audit('reglages', 'modifiés');
  return { ok: true };
}));
app.post('/api/password', safe(async (req) => {
  const { current, next } = req.body || {};
  const c = config();
  const cur = hashPassword(current, c.auth.salt);
  if (cur.hash !== c.auth.hash) throw new Error('Mot de passe actuel incorrect');
  if (String(next || '').length < 12) throw new Error('12 caractères minimum');
  saveConfig({ ...c, auth: { ...c.auth, ...hashPassword(next) } });
  audit('mot_de_passe', 'changé');
  return { ok: true };
}));

app.setErrorHandler((err, req, reply) => reply.code(err.statusCode && err.statusCode < 500 ? err.statusCode : 500).send({ error: err.statusCode < 500 ? err.message : 'Erreur interne' }));

setInterval(files.purgeTrash, 6 * 3600e3).unref();
ports.restoreRedirects().catch(() => {});
startMonitor();
const { port, host } = config();
app.listen({ port: Number(process.env.PORT || port), host: process.env.HOST || host }).then(() => console.log(`Panneau VPS sur http://${process.env.HOST || host}:${process.env.PORT || port}`));
