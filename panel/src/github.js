// Compte GitHub lié (jeton personnel) : liste des dépôts, clonage, mise à jour (git pull) d'un ou de tous les projets.
// Le jeton n'est jamais écrit dans les dépôts (.git/config) : il est passé à git le temps de la commande.
import fs from 'node:fs';
import path from 'node:path';
import { config, patchConfig } from './config.js';
import { apps } from './system.js';
import { startJob, tryRun } from './run.js';

const API = 'https://api.github.com';
const token = () => config().github.token;
const header = () => ['-c', `http.https://github.com/.extraheader=AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token()}`).toString('base64')}`];

async function gh(p) {
  if (!token()) throw new Error('Aucun compte GitHub lié');
  const r = await fetch(`${API}${p}`, { headers: { Authorization: `Bearer ${token()}`, Accept: 'application/vnd.github+json', 'User-Agent': 'orion-panel' }, signal: AbortSignal.timeout(15000) });
  if (r.status === 401) throw new Error('Jeton GitHub refusé (expiré ou révoqué) : relie ton compte de nouveau.');
  if (!r.ok) throw new Error(`GitHub ${r.status}`);
  return r.json();
}

export async function link(newToken) {
  newToken = String(newToken || '').trim();
  if (!/^(gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})$/.test(newToken)) throw new Error('Ce n’est pas un jeton GitHub (il commence par ghp_ ou github_pat_).');
  const r = await fetch(`${API}/user`, { headers: { Authorization: `Bearer ${newToken}`, 'User-Agent': 'orion-panel' }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error('GitHub refuse ce jeton.');
  const u = await r.json();
  patchConfig((c) => { c.github.token = newToken; c.github.login = u.login; });
  return { login: u.login, avatar: u.avatar_url };
}
export function unlink() { patchConfig((c) => { c.github.token = ''; c.github.login = ''; }); }
export function setDir(dir) {
  dir = String(dir || '').trim();
  if (!dir.startsWith('/') || dir === '/') throw new Error('Chemin absolu requis (ex. /root/projets)');
  patchConfig((c) => { c.github.dir = dir.replace(/\/+$/, ''); });
}

// Dépôts git présents sur le VPS : dossier des projets + dossiers des applications pm2
export async function localRepos() {
  const dirs = new Set();
  const base = config().github.dir;
  try { for (const d of fs.readdirSync(base)) dirs.add(path.join(base, d)); } catch { /* dossier pas encore créé */ }
  const pm2 = await apps().catch(() => []);
  for (const a of pm2) if (a.cwd) { dirs.add(a.cwd); dirs.add(path.dirname(a.cwd)); }
  const out = [];
  for (const d of dirs) {
    if (!fs.existsSync(path.join(d, '.git'))) continue;
    const remote = (await tryRun('git', ['-C', d, 'remote', 'get-url', 'origin'], { timeout: 5000 })).out.trim();
    const full = remote.match(/github\.com[:/]([^/]+\/[^/]+?)(\.git)?$/)?.[1] || null;
    const log = (await tryRun('git', ['-C', d, 'log', '-1', '--format=%h|%s|%cr'], { timeout: 5000 })).out.trim().split('|');
    const branch = (await tryRun('git', ['-C', d, 'rev-parse', '--abbrev-ref', 'HEAD'], { timeout: 5000 })).out.trim();
    const dirty = (await tryRun('git', ['-C', d, 'status', '--porcelain'], { timeout: 5000 })).out.trim().split('\n').filter(Boolean).length;
    out.push({ dir: d, full, branch, hash: log[0], subject: log[1], when: log[2], dirty, apps: pm2.filter((a) => a.cwd && (a.cwd === d || a.cwd.startsWith(`${d}/`))).map((a) => a.name) });
  }
  return out;
}

export async function repos() {
  const list = await gh('/user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member');
  const local = await localRepos();
  return list.map((r) => ({
    full: r.full_name, name: r.name, private: r.private, description: r.description, pushed: r.pushed_at, branch: r.default_branch, url: r.html_url, language: r.language,
    local: local.find((l) => l.full?.toLowerCase() === r.full_name.toLowerCase())?.dir || null,
  }));
}

export function clone(full, folder) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(full)) throw new Error('Dépôt invalide');
  const base = config().github.dir;
  const name = String(folder || full.split('/')[1]).replace(/[^\w.-]/g, '');
  const dest = path.join(base, name);
  if (fs.existsSync(dest)) throw new Error(`Le dossier ${dest} existe déjà`);
  fs.mkdirSync(base, { recursive: true });
  return startJob(`clone-${name}`, [{ label: `git clone ${full} → ${dest}`, cmd: 'git', args: [...header(), 'clone', `https://github.com/${full}.git`, dest] }], { mask: [token()] });
}

// Mise à jour d'un ou plusieurs dépôts ; puis, si demandé, commande de mise à jour des applications concernées
export async function pull(dirs, { deploy = false } = {}) {
  const local = await localRepos();
  const targets = dirs === 'all' ? local : local.filter((l) => dirs.includes(l.dir));
  if (!targets.length) throw new Error('Aucun dépôt à mettre à jour');
  const meta = config().apps;
  const steps = [];
  for (const t of targets) {
    const auth = t.full && token() ? header() : [];
    steps.push({ label: `${t.full || path.basename(t.dir)} (${t.dir})`, cmd: 'git', args: [...auth, '-C', t.dir, 'pull', '--ff-only'], continueOnError: true });
    if (deploy) for (const a of t.apps) if (meta[a]?.deploy) steps.push({ label: `Mise à jour de l’application ${a}`, cmd: 'bash', args: ['-lc', meta[a].deploy], cwd: t.dir === meta[a].cwd ? t.dir : (await apps()).find((x) => x.name === a)?.cwd || t.dir, continueOnError: true });
  }
  return startJob(dirs === 'all' ? 'pull-tout' : 'pull', steps, { mask: [token()] });
}
export const linked = () => ({ linked: !!token(), login: config().github.login, dir: config().github.dir });
