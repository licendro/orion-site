// Fichiers .env des projets : liste, valeurs masquées, modification clé par clé (le reste du fichier est conservé).
import fs from 'node:fs';
import path from 'node:path';
import { DATA, config } from './config.js';
import { apps } from './system.js';

const SKIP = new Set(['node_modules', '.git', '.next', 'dist', 'build', '.cache', 'vendor', 'backups', 'trash']);
const IS_ENV = /^\.env(\.[\w.-]+)?$|\.env$/;
const KEY = /^[A-Za-z_][A-Za-z0-9_.]*$/;

async function bases() {
  const set = new Set([...config().roots, config().github.dir]);
  for (const a of await apps().catch(() => [])) if (a.cwd) set.add(a.cwd);
  return [...set].filter((d) => d && d !== '/' && fs.existsSync(d));
}
function walk(dir, depth, out) {
  let items = [];
  try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const it of items) {
    const p = path.join(dir, it.name);
    if (it.isDirectory()) { if (depth > 0 && !SKIP.has(it.name)) walk(p, depth - 1, out); }
    else if (it.isFile() && IS_ENV.test(it.name)) out.add(p);
  }
}
export async function list() {
  const found = new Set();
  for (const b of await bases()) walk(b, 3, found);
  const pm2 = await apps().catch(() => []);
  return [...found].sort().map((f) => {
    const st = fs.statSync(f);
    const dir = path.dirname(f);
    return {
      path: f, name: path.basename(f), dir, size: st.size, mtime: st.mtimeMs, example: /example|sample|template/i.test(f),
      keys: parse(fs.readFileSync(f, 'utf8')).filter((l) => l.key).length,
      apps: pm2.filter((a) => a.cwd && (a.cwd === dir || a.cwd.startsWith(`${dir}/`))).map((a) => a.name),
    };
  });
}
async function allowed(file) {
  const real = fs.realpathSync(file);
  if (!(await list()).some((f) => fs.realpathSync(f.path) === real)) throw new Error('Fichier .env non autorisé');
  return real;
}

function parse(text) {
  return text.split('\n').map((raw) => {
    const m = raw.match(/^\s*(export\s+)?([A-Za-z_][A-Za-z0-9_.]*)\s*=\s*(.*)$/);
    if (!m) return { raw };
    let v = m[3];
    let quote = '';
    if (/^(["']).*\1\s*(#.*)?$/.test(v)) { quote = v[0]; v = v.slice(1, v.lastIndexOf(quote)); }
    else v = v.replace(/\s+#.*$/, '').trim();
    return { raw, key: m[2], value: v, quote, exp: !!m[1] };
  });
}
const SECRET = /(TOKEN|SECRET|KEY|PASS|PWD|PRIVATE|CREDENTIAL|AUTH|WEBHOOK|DSN|DATABASE_URL|COOKIE|SALT)/i;
const mask = (k, v) => (!v ? '' : SECRET.test(k) || v.length > 24 ? `${v.slice(0, 3)}${'•'.repeat(Math.min(12, Math.max(4, v.length - 6)))}${v.length > 10 ? v.slice(-3) : ''}` : v);

export async function read(file) {
  const real = await allowed(file);
  const lines = parse(fs.readFileSync(real, 'utf8'));
  let comment = '';
  const entries = [];
  for (const l of lines) {
    if (!l.key) { comment = /^\s*#/.test(l.raw) ? l.raw.replace(/^\s*#\s?/, '') : ''; continue; }
    entries.push({ key: l.key, shown: mask(l.key, l.value), secret: SECRET.test(l.key), empty: !l.value, length: l.value.length, comment });
    comment = '';
  }
  return { path: real, entries };
}
export async function reveal(file, key) {
  const real = await allowed(file);
  const l = parse(fs.readFileSync(real, 'utf8')).find((x) => x.key === key);
  if (!l) throw new Error('Clé introuvable');
  return l.value;
}
const quoteValue = (v) => (v === '' ? '' : /[\s#"'$`\\]/.test(v) ? `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"` : v);

// changes : { set: { CLE: valeur }, remove: [CLE] }
export async function update(file, { set = {}, remove = [] }) {
  const real = await allowed(file);
  for (const k of Object.keys(set)) if (!KEY.test(k)) throw new Error(`Nom de variable invalide : ${k}`);
  for (const v of Object.values(set)) if (/[\r\n]/.test(String(v))) throw new Error('Une valeur ne peut pas contenir de retour à la ligne');
  const text = fs.readFileSync(real, 'utf8');
  const lines = parse(text);
  const done = new Set();
  const out = [];
  for (const l of lines) {
    if (l.key && remove.includes(l.key)) continue;
    if (l.key && l.key in set) {
      if (done.has(l.key)) continue;
      out.push(`${l.exp ? 'export ' : ''}${l.key}=${quoteValue(String(set[l.key]))}`);
      done.add(l.key);
    } else out.push(l.raw);
  }
  for (const [k, v] of Object.entries(set)) if (!done.has(k)) {
    if (out.length && out.at(-1) === '') out.pop();
    out.push(`${k}=${quoteValue(String(v))}`, '');
  }
  // sauvegarde de l'ancienne version (lisible par root seulement)
  const dir = path.join(DATA, 'env-backups');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(dir, `${real.replace(/[/\\]/g, '_')}.${Date.now()}`), text, { mode: 0o600 });
  const mode = fs.statSync(real).mode & 0o777;
  fs.writeFileSync(`${real}.tmp`, out.join('\n'), { mode });
  fs.renameSync(`${real}.tmp`, real);
  return read(real);
}
