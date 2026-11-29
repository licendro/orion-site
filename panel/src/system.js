// État du VPS, applications pm2, actions autorisées. Aucune commande libre : uniquement des appels prévus.
import { execFile } from 'node:child_process';
import { startJob } from './run.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { config } from './config.js';

const run = promisify(execFile);
const PM2 = process.env.PM2_BIN || 'pm2';
export const SELF = process.env.PANEL_NAME || 'orion-panel';

// ---------- Système ----------
let lastCpu = os.cpus().map((c) => c.times);
function cpuPct() {
  const now = os.cpus().map((c) => c.times);
  let idle = 0, total = 0;
  now.forEach((t, i) => {
    const p = lastCpu[i] || t;
    const d = (k) => t[k] - p[k];
    const tot = d('user') + d('nice') + d('sys') + d('idle') + d('irq');
    idle += d('idle'); total += tot;
  });
  lastCpu = now;
  return total ? Math.round((1 - idle / total) * 100) : 0;
}
function meminfo() {
  try {
    const m = Object.fromEntries(fs.readFileSync('/proc/meminfo', 'utf8').split('\n').filter(Boolean).map((l) => { const [k, v] = l.split(':'); return [k, parseInt(v, 10) * 1024]; }));
    return { total: m.MemTotal, available: m.MemAvailable, swapTotal: m.SwapTotal, swapFree: m.SwapFree };
  } catch { return { total: os.totalmem(), available: os.freemem(), swapTotal: 0, swapFree: 0 }; }
}
async function disk() {
  try {
    const { stdout } = await run('df', ['-B1', '-P', '/'], { timeout: 5000 });
    const [, size, used, avail] = stdout.trim().split('\n')[1].split(/\s+/);
    return { total: Number(size), used: Number(used), free: Number(avail) };
  } catch { return null; }
}
function lastBackup() {
  const dir = config().backupsDir;
  try {
    const files = fs.readdirSync(dir).filter((f) => /\.(db|sqlite|tar\.gz|zip|sql)$/.test(f))
      .map((f) => ({ f, s: fs.statSync(path.join(dir, f)) })).sort((a, b) => b.s.mtimeMs - a.s.mtimeMs);
    return files[0] ? { name: files[0].f, at: files[0].s.mtimeMs, size: files[0].s.size, count: files.length } : null;
  } catch { return null; }
}
export { meminfo };
export async function systemStats() {
  const m = meminfo();
  return {
    hostname: os.hostname(), uptime: os.uptime(), cpus: os.cpus().length, cpu: cpuPct(), load: os.loadavg(),
    mem: { total: m.total, used: m.total - m.available }, swap: { total: m.swapTotal, used: m.swapTotal - m.swapFree },
    disk: await disk(), backup: lastBackup(), node: process.version,
  };
}

// ---------- Applications pm2 ----------
export async function apps() {
  const { stdout } = await run(PM2, ['jlist'], { timeout: 15000, maxBuffer: 20 * 1024 * 1024 });
  const list = JSON.parse(stdout.slice(stdout.indexOf('[')));
  const meta = config().apps;
  return list.map((p) => {
    const e = p.pm2_env || {};
    return {
      name: p.name, id: p.pm_id, pid: p.pid, status: e.status, cpu: p.monit?.cpu ?? 0, memory: p.monit?.memory ?? 0,
      maxMemory: Number(e.max_memory_restart) || null, restarts: e.restart_time || 0, unstable: e.unstable_restarts || 0,
      uptime: e.status === 'online' ? Date.now() - e.pm_uptime : 0, startedAt: e.pm_uptime, cwd: e.pm_cwd, script: e.pm_exec_path,
      outLog: e.pm_out_log_path, errLog: e.pm_err_log_path, node: e.node_version, port: e.env?.PORT || null,
      label: meta[p.name]?.label || p.name, group: meta[p.name]?.group || 'Autres', url: meta[p.name]?.url || '',
      deploy: meta[p.name]?.deploy || '', self: p.name === SELF,
      alloc: config().memory[p.name]?.mb ? config().memory[p.name].mb * 1048576 : null, lend: config().memory[p.name]?.lend !== false,
    };
  });
}

// Mémorisé par la surveillance : arrêts voulus (pas d'alerte) et redémarrages faits depuis le panneau
export const intent = { stopped: new Set(), restartedAt: new Map() };

// Processus restés en vie après un arrêt (ex. ancien lancement via « npm start » qui laisse next-server tourner)
const RUNTIME = /^(node|nodejs|npm|next-server|bun|deno|python3?|java)/i;
function leftovers(cwd, keep = new Set()) {
  if (!cwd || cwd === '/' || cwd.length < 6) return [];
  const out = [];
  for (const d of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    const pid = Number(d);
    if (pid === process.pid || keep.has(pid)) continue;
    try {
      const comm = fs.readFileSync(`/proc/${pid}/comm`, 'utf8').trim();
      if (!RUNTIME.test(comm)) continue;
      const pcwd = fs.readlinkSync(`/proc/${pid}/cwd`);
      if (pcwd === cwd || pcwd.startsWith(`${cwd}/`)) out.push({ pid, comm });
    } catch { /* processus terminé entre-temps */ }
  }
  return out;
}
async function pm2Pids() {
  try { return new Set((await apps()).map((a) => a.pid).filter(Boolean)); } catch { return new Set(); }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function killLeftovers(cwd) {
  let list = leftovers(cwd, await pm2Pids());
  if (!list.length) return [];
  for (const p of list) { try { process.kill(p.pid, 'SIGTERM'); } catch { /* déjà fini */ } }
  await wait(3000);
  for (const p of leftovers(cwd, await pm2Pids())) { try { process.kill(p.pid, 'SIGKILL'); } catch { /* déjà fini */ } }
  return list;
}

const NAME = /^[A-Za-z0-9_.-]{1,64}$/;
export async function action(name, act) {
  if (!NAME.test(name)) throw new Error('Nom d’application invalide');
  if (!['start', 'stop', 'restart', 'reload'].includes(act)) throw new Error('Action inconnue');
  if (name === SELF && act === 'stop') throw new Error('Le panneau ne peut pas s’arrêter lui-même.');
  const before = (await apps()).find((a) => a.name === name);
  if (act === 'stop') intent.stopped.add(name); else { intent.stopped.delete(name); intent.restartedAt.set(name, Date.now()); }
  await run(PM2, [act, name], { timeout: 60000 });
  let killed = [];
  let still = null;
  // Arrêt : on vérifie qu'il ne reste vraiment plus rien qui tourne pour cette application
  if (act === 'stop' && before?.cwd && name !== SELF) {
    killed = await killLeftovers(before.cwd);
    const port = Number(before.port) || Number(String(config().apps[name]?.url || '').match(/:(\d{2,5})\b/)?.[1]) || null;
    if (port) {
      await wait(500);
      const ss = await run('ss', ['-H', '-tlnp', `sport = :${port}`], { timeout: 5000 }).then((r) => r.stdout.trim()).catch(() => '');
      if (ss) {
        const m = ss.match(/\("([^"]+)",pid=(\d+)/);
        still = { port, process: m?.[1] || '?', pid: m ? Number(m[2]) : null };
      }
    }
  }
  await run(PM2, ['save'], { timeout: 20000 }).catch(() => {});
  return { killed: killed.length, still };
}

// RAM attribuée : contrôlée par le panneau (sans redémarrage), avec un plafond de sécurité pm2 plus haut
// au cas où le panneau serait lui-même arrêté.
export async function setMemory(name, mb, { lend = true } = {}) {
  if (!NAME.test(name)) throw new Error('Nom d’application invalide');
  mb = Math.round(Number(mb));
  if (!(mb >= 64 && mb <= 32768)) throw new Error('Limite entre 64 Mo et 32 Go');
  const { patchConfig } = await import('./config.js');
  patchConfig((c) => { c.memory[name] = { mb, lend: !!lend }; });
  const a = (await apps()).find((x) => x.name === name);
  const ceiling = Math.round(mb * (1 + (config().pool.maxLoanPct || 30) / 100) + 64);
  // Le plafond pm2 n'est changé (= 1 redémarrage) que s'il est trop bas pour permettre les prêts, ou absent
  if (a && name !== SELF && (!a.maxMemory || a.maxMemory < ceiling * 1048576 * 0.98 || a.maxMemory > ceiling * 1048576 * 1.5)) {
    intent.restartedAt.set(name, Date.now());
    await run(PM2, ['restart', name, '--max-memory-restart', `${ceiling}M`, '--update-env'], { timeout: 60000 });
    await run(PM2, ['save'], { timeout: 20000 }).catch(() => {});
    return { restarted: true, ceiling };
  }
  return { restarted: false, ceiling };
}

// ---------- Mises à jour (commande définie dans Réglages) ----------
export async function deploy(name) {
  const meta = config().apps[name];
  if (!meta?.deploy) throw new Error('Aucune commande de mise à jour pour cette application (Réglages).');
  const a = (await apps()).find((x) => x.name === name);
  const cwd = meta.cwd || a?.cwd;
  if (!cwd || !fs.existsSync(cwd)) throw new Error('Dossier de l’application introuvable');
  intent.restartedAt.set(name, Date.now() + 10 * 60e3); // pas d'alerte « redémarrage » pendant la mise à jour
  return startJob(name, [{ label: meta.deploy, cmd: 'bash', args: ['-lc', meta.deploy], cwd }], { onDone: () => intent.restartedAt.set(name, Date.now()) });
}

// Dernier commit git de l'application (si c'est un dépôt)
export async function gitInfo(cwd) {
  try {
    const { stdout } = await run('git', ['-C', cwd, 'log', '-1', '--format=%h|%s|%cr|%an'], { timeout: 5000 });
    const [hash, subject, when, author] = stdout.trim().split('|');
    const st = await run('git', ['-C', cwd, 'status', '--porcelain'], { timeout: 5000 });
    return { hash, subject, when, author, dirty: st.stdout.trim().split('\n').filter(Boolean).length };
  } catch { return null; }
}
