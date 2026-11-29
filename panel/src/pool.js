// Partage de RAM : chaque application a une part (Mo). Si l'une arrive au bout de sa part alors qu'une autre
// en utilise peu, le panneau lui en prête temporairement un morceau. Au-delà de sa part (+ prêt), il la redémarre.
import { config } from './config.js';
import { meminfo } from './system.js';

const MB = 1048576;
export const loans = new Map(); // emprunteur → { mb, from: { donneur: mb }, until, at }

const lentBy = (donor) => [...loans.values()].reduce((t, l) => t + (l.from[donor] || 0), 0);
export const extra = (name) => (loans.get(name)?.mb || 0) * MB;
export const limitOf = (a) => (a.alloc ? a.alloc + extra(a.name) : null);

// Renvoie la liste des évènements (prêt accordé, rendu, repris) pour que la surveillance les signale
export function balance(list) {
  const { pool } = config();
  const out = [];
  const byName = new Map(list.map((a) => [a.name, a]));
  const now = Date.now();

  // 1. Un donneur a de nouveau besoin de sa RAM → il la reprend
  for (const [borrower, l] of loans) {
    for (const [donor, mb] of Object.entries(l.from)) {
      const d = byName.get(donor);
      if (!d || d.status !== 'online' || d.memory > d.alloc * 0.75) {
        l.mb -= mb; delete l.from[donor];
        out.push({ type: 'reprise', borrower, donor, mb });
      }
    }
    if (l.mb <= 0) loans.delete(borrower);
  }
  // 2. Prêts arrivés à échéance : rendus si l'emprunteur est revenu sous sa part, sinon prolongés
  for (const [borrower, l] of loans) {
    if (now < l.until) continue;
    const b = byName.get(borrower);
    if (!b || b.status !== 'online' || b.memory < b.alloc * 0.85) { loans.delete(borrower); out.push({ type: 'rendu', borrower, mb: l.mb }); }
    else l.until = now + pool.minutes * 60e3;
  }
  if (!pool.enabled) return out;

  // 3. Nouveaux prêts
  const sysFree = meminfo().available;
  for (const b of list) {
    if (b.status !== 'online' || !b.alloc || !b.lend) continue;
    const limit = limitOf(b);
    if (b.memory < limit * 0.85) continue;
    const already = loans.get(b.name)?.mb || 0;
    let want = Math.round((b.alloc / MB) * (pool.maxLoanPct / 100)) - already;
    want = Math.min(want, Math.floor((sysFree - 200 * MB) / MB));
    if (want < 32) continue;
    const from = {};
    let got = 0;
    const donors = list.filter((d) => d.name !== b.name && d.status === 'online' && d.alloc && d.lend && !loans.has(d.name))
      .map((d) => ({ d, spare: Math.floor((d.alloc * 0.7 - d.memory) / MB) - lentBy(d.name) }))
      .filter((x) => x.spare >= 16).sort((x, y) => y.spare - x.spare);
    for (const { d, spare } of donors) {
      if (got >= want) break;
      const take = Math.min(spare, want - got);
      from[d.name] = take; got += take;
    }
    if (got < 32) continue;
    const l = loans.get(b.name) || { mb: 0, from: {}, at: now };
    l.mb += got; l.until = now + pool.minutes * 60e3;
    for (const [k, v] of Object.entries(from)) l.from[k] = (l.from[k] || 0) + v;
    loans.set(b.name, l);
    out.push({ type: 'pret', borrower: b.name, mb: got, from });
  }
  return out;
}
export const snapshot = () => Object.fromEntries([...loans].map(([k, v]) => [k, { ...v }]));
