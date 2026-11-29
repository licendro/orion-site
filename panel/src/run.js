// Lancer une commande sans shell (arguments séparés), et tâches longues suivies en direct.
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
export async function run(cmd, args = [], opts = {}) {
  const { stdout, stderr } = await exec(cmd, args, { timeout: 60000, maxBuffer: 20 * 1024 * 1024, ...opts });
  return { stdout, stderr };
}
// Comme run, mais renvoie le code et la sortie au lieu de lever une erreur
export async function tryRun(cmd, args = [], opts = {}) {
  try { const r = await run(cmd, args, opts); return { ok: true, code: 0, out: `${r.stdout}${r.stderr}` }; }
  catch (e) { return { ok: false, code: e.code, out: `${e.stdout || ''}${e.stderr || ''}${e.code === 'ENOENT' ? `${cmd} introuvable sur le VPS` : ''}`.trim() || e.message }; }
}
export async function has(cmd) { return (await tryRun('sh', ['-c', `command -v ${cmd}`])).ok; }

// ----- Tâches longues (mise à jour, clonage, certificat…) -----
const jobs = new Map();
export function startJob(name, steps, { onDone, mask = [] } = {}) {
  // steps : [{ label, cmd, args, cwd, env }] exécutées l'une après l'autre ; on s'arrête à la première erreur sauf continueOnError
  const id = `${name.replace(/[^\w.-]/g, '_')}-${Date.now()}`;
  const job = { id, name, out: '', status: 'running', started: Date.now(), ended: null, code: null, cmd: steps.map((s) => s.label).join(' → ') };
  jobs.set(id, job);
  const clean = (t) => mask.reduce((acc, m) => (m ? acc.split(m).join('••••') : acc), String(t));
  const add = (d) => { job.out = (job.out + clean(d)).slice(-200000); };
  (async () => {
    let failed = 0;
    for (const s of steps) {
      if (s.label) add(`\n▶ ${s.label}\n`);
      const code = await new Promise((resolve) => {
        const p = spawn(s.cmd, s.args || [], { cwd: s.cwd, env: { ...process.env, FORCE_COLOR: '0', GIT_TERMINAL_PROMPT: '0', ...s.env } });
        p.stdout.on('data', add); p.stderr.on('data', add);
        p.on('error', (e) => { add(`${e.message}\n`); resolve(127); });
        p.on('close', (c) => resolve(c ?? 1));
        setTimeout(() => { p.kill('SIGTERM'); add('\n[Arrêté : plus de 15 minutes]\n'); }, 15 * 60e3).unref();
      });
      if (code !== 0) { failed++; add(`✗ code ${code}\n`); if (!s.continueOnError) { job.code = code; break; } }
    }
    job.status = failed ? 'error' : 'ok';
    job.code ??= failed ? 1 : 0;
    job.ended = Date.now();
    try { await onDone?.(job); } catch { /* rien */ }
  })();
  for (const [k, j] of jobs) if (j.ended && Date.now() - j.ended > 3600e3) jobs.delete(k);
  return job;
}
export const job = (id) => jobs.get(id);
export const runningJobs = () => [...jobs.values()].filter((j) => j.status === 'running');
