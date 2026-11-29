// Surveillance toutes les 30 s : plantages, redémarrages, nouvelles erreurs dans les journaux, mémoire (avec prêt
// automatique entre applications), site qui ne répond plus, disque, sauvegardes. Message privé Discord à chaque souci
// et récap chaque soir.
import fs from 'node:fs';
import { config } from './config.js';
import { apps, intent, systemStats } from './system.js';
import { run } from './run.js';
import { send } from './notify.js';
import { balance, limitOf } from './pool.js';
import * as stats from './stats.js';

const PM2 = process.env.PM2_BIN || 'pm2';
const MB = 1048576;
const mb = (b) => `${Math.round(b / MB)} Mo`;
const state = { restarts: new Map(), status: new Map(), http: new Map(), errOffset: new Map(), autoRestarts: new Map(), lastReport: null, history: [] };

function tail(file, lines = 15) {
  try {
    const st = fs.statSync(file);
    const len = Math.min(st.size, 16384);
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(file, 'r'); fs.readSync(fd, buf, 0, len, st.size - len); fs.closeSync(fd);
    return buf.toString('utf8').trim().split('\n').slice(-lines).join('\n');
  } catch { return ''; }
}
const block = (t) => `\`\`\`\n${String(t || '(aucune)').slice(-1500)}\n\`\`\``;

// Nouvelles lignes dans le journal d'erreurs depuis le dernier passage
function newErrors(a) {
  if (!a.errLog) return '';
  let st;
  try { st = fs.statSync(a.errLog); } catch { return ''; }
  const prev = state.errOffset.get(a.name);
  state.errOffset.set(a.name, st.size);
  if (prev == null || st.size <= prev) return '';
  const len = Math.min(st.size - prev, 64 * 1024);
  const buf = Buffer.alloc(len);
  const fd = fs.openSync(a.errLog, 'r'); fs.readSync(fd, buf, 0, len, st.size - len); fs.closeSync(fd);
  return buf.toString('utf8').trim();
}
// Signature d'une erreur (sans chiffres, dates, identifiants) pour ne pas recevoir 50 fois la même
const signature = (text) => {
  const line = text.split('\n').find((l) => /error|exception|fail|erreur|cannot|undefined|denied|refused|timeout/i.test(l)) || text.split('\n')[0];
  return line.replace(/^\S*\d{4}-\d\d-\d\d\S*\s*/, '').replace(/0x[0-9a-f]+|\d+/gi, '#').replace(/["'`][^"'`]{0,80}["'`]/g, '"…"').slice(0, 160);
};

async function restartApp(a, why) {
  intent.restartedAt.set(a.name, Date.now());
  await run(PM2, ['restart', a.name], { timeout: 60000 });
  stats.incident(a.name, 'restart', why);
}

async function tick() {
  const c = config();
  let list;
  try { list = await apps(); } catch (e) { return send('🔴 pm2 ne répond pas', `Impossible de lire l’état des applications : ${e.message}`, 'danger', 'pm2', 10 * 60e3); }

  // Partage de RAM entre applications
  for (const ev of balance(list)) {
    const label = (n) => list.find((x) => x.name === n)?.label || n;
    if (ev.type === 'pret') await send(`🧠 RAM prêtée à ${label(ev.borrower)}`, `+${ev.mb} Mo temporairement (pris sur ${Object.entries(ev.from).map(([k, v]) => `${label(k)} : ${v} Mo`).join(', ')}), pendant ${c.pool.minutes} min renouvelables.`, 'info', `pret:${ev.borrower}`, 30 * 60e3);
    if (ev.type === 'reprise') await send(`🧠 ${label(ev.donor)} reprend sa RAM`, `${ev.mb} Mo rendus par ${label(ev.borrower)} : ${label(ev.donor)} en a de nouveau besoin.`, 'info', `reprise:${ev.borrower}`, 30 * 60e3);
  }

  for (const a of list) {
    if (a.self && a.status !== 'online') continue;
    stats.memory(a.name, a.memory);

    // Redémarrage non demandé = plantage
    const prev = state.restarts.get(a.name);
    const recentIntent = Date.now() - (intent.restartedAt.get(a.name) || 0) < 90e3;
    if (prev != null && a.restarts > prev && !recentIntent) {
      const near = a.maxMemory && a.memory > a.maxMemory * 0.8;
      stats.incident(a.name, 'crash', `${a.restarts - prev} redémarrage(s)`);
      await send(`💥 ${a.label} a planté et redémarré tout seul`,
        `${a.restarts - prev} redémarrage(s) automatique(s)${near ? ` — probablement la mémoire (${mb(a.maxMemory)})` : ''}. ${a.status === 'online' ? 'Elle tourne de nouveau.' : `Statut : **${a.status}**.`}\n\nDernières erreurs :\n${block(tail(a.errLog))}`, 'warn', `restart:${a.name}`, 10 * 60e3);
    }
    state.restarts.set(a.name, a.restarts);

    // Arrêtée ou en erreur sans qu'on l'ait voulu → relance automatique (3 fois par heure maximum)
    const prevStatus = state.status.get(a.name);
    // Déjà arrêtée au démarrage du panneau, ou arrêtée à la main (pm2 stop) : c'est voulu, on ne la relance pas
    if (a.status === 'stopped' && (prevStatus === undefined || prevStatus === 'stopping')) intent.stopped.add(a.name);
    if (a.status !== 'online' && !intent.stopped.has(a.name) && !['launching', 'stopping', 'waiting restart'].includes(a.status)) {
      const tries = (state.autoRestarts.get(a.name) || []).filter((t) => Date.now() - t < 3600e3);
      if (c.alerts.autoRestart && a.status === 'errored' && tries.length < 3) {
        tries.push(Date.now()); state.autoRestarts.set(a.name, tries);
        let ok = true;
        try { await restartApp(a, `relance automatique (${a.status})`); } catch { ok = false; }
        await send(`🔁 ${a.label} était ${a.status === 'errored' ? 'en erreur' : 'arrêtée'} : relance automatique`, `Tentative ${tries.length}/3 cette heure-ci ${ok ? 'lancée' : '**échouée**'}.\n\nDernières erreurs :\n${block(tail(a.errLog))}`, 'danger', `status:${a.name}:${tries.length}`, 5 * 60e3);
      } else if (prevStatus !== a.status) {
        stats.incident(a.name, 'crash', a.status);
        await send(`🔴 ${a.label} est ${a.status === 'errored' ? 'en erreur' : 'arrêtée'}`, `${a.status !== 'errored' ? 'Arrêtée sans passer par le panneau.' : c.alerts.autoRestart ? '3 relances ratées en moins d’une heure : je n’insiste plus, il faut regarder les journaux.' : 'Relance automatique désactivée.'}\n\n${block(tail(a.errLog))}`, 'danger', `down:${a.name}`, 30 * 60e3);
      }
    } else if (a.status === 'online' && prevStatus && prevStatus !== 'online' && !intent.stopped.has(a.name) && !recentIntent) {
      await send(`🟢 ${a.label} fonctionne de nouveau`, 'L’application est revenue en ligne.', 'ok');
    }
    state.status.set(a.name, a.status);

    // Nouvelles erreurs dans les journaux (bugs)
    const errs = newErrors(a);
    if (errs && c.alerts.errors && !a.self) {
      const sig = signature(errs);
      stats.incident(a.name, 'error', sig);
      await send(`🐞 Erreur dans ${a.label}`, `${block(errs.split('\n').slice(-20).join('\n'))}`, 'warn', `err:${a.name}:${sig}`, 30 * 60e3);
    }

    // Mémoire : part attribuée (+ prêt) dépassée → redémarrage par le panneau
    const limit = limitOf(a);
    if (limit && a.status === 'online' && !a.self) {
      if (a.memory > limit) {
        await restartApp(a, `mémoire ${mb(a.memory)} > ${mb(limit)}`).catch(() => {});
        await send(`🧠 ${a.label} redémarrée : RAM dépassée`, `${mb(a.memory)} utilisés pour ${mb(limit)} autorisés${limit > a.alloc ? ` (dont ${mb(limit - a.alloc)} prêtés)` : ''} et aucune autre application ne pouvait lui en prêter. Augmente sa part dans la fenêtre Mémoire si ça se répète.`, 'warn', `memkill:${a.name}`, 10 * 60e3);
      } else if (a.memory > limit * (c.alerts.memoryPct / 100)) {
        await send(`🧠 ${a.label} : mémoire presque pleine`, `${mb(a.memory)} sur ${mb(limit)}.`, 'warn', `mem:${a.name}`, 60 * 60e3);
      }
    } else if (a.maxMemory && a.memory > a.maxMemory * (c.alerts.memoryPct / 100)) {
      await send(`🧠 ${a.label} : mémoire presque pleine`, `${mb(a.memory)} utilisés sur ${mb(a.maxMemory)} (limite pm2).`, 'warn', `mem:${a.name}`, 60 * 60e3);
    }

    // Le site répond-il, et en combien de temps ?
    if (a.url && a.status === 'online') {
      let ok = false, info = '';
      const t0 = performance.now();
      try { const r = await fetch(a.url, { signal: AbortSignal.timeout(8000), redirect: 'manual' }); ok = r.status < 500; info = `HTTP ${r.status}`; }
      catch (e) { info = e.name === 'TimeoutError' ? 'pas de réponse en 8 s' : e.message; }
      const ms = Math.round(performance.now() - t0);
      stats.check(a.name, ok, ms);
      const fails = ok ? 0 : (state.http.get(a.name) || 0) + 1;
      if (fails === 2) { stats.incident(a.name, 'down', info); await send(`🌐 ${a.label} ne répond plus`, `${a.url} : ${info}.`, 'danger', `http:${a.name}`, 15 * 60e3); }
      if (ok && (state.http.get(a.name) || 0) >= 2) await send(`🌐 ${a.label} répond de nouveau`, `${a.url} : ${info} en ${ms} ms.`, 'ok');
      if (ok && ms > 3000) await send(`🐢 ${a.label} est lente`, `${a.url} a mis ${(ms / 1000).toFixed(1)} s à répondre.`, 'warn', `slow:${a.name}`, 60 * 60e3);
      state.http.set(a.name, fails);
    }
  }
  for (const name of state.status.keys()) if (!list.find((a) => a.name === name)) state.status.delete(name);

  // Système
  const s = await systemStats();
  const memPct = (s.mem.used / s.mem.total) * 100;
  state.history.push({ t: Date.now(), cpu: s.cpu, mem: Math.round(memPct) });
  state.history = state.history.filter((h) => Date.now() - h.t < 24 * 3600e3);
  stats.sample({ cpu: s.cpu, memPct: Math.round(memPct) });
  if (memPct > c.alerts.systemMemPct) await send('🧠 Mémoire du VPS presque pleine', `${Math.round(memPct)} % utilisés (${mb(s.mem.used)} / ${mb(s.mem.total)}).${s.swap.total ? ` Swap : ${mb(s.swap.used)} / ${mb(s.swap.total)}.` : ' Pas de swap !'}`, 'warn', 'sysmem', 60 * 60e3);
  if (s.disk) {
    const dPct = (s.disk.used / s.disk.total) * 100;
    if (dPct > c.alerts.diskPct) await send('💽 Disque presque plein', `${Math.round(dPct)} % utilisés, ${mb(s.disk.free)} libres.`, 'danger', 'disk', 6 * 3600e3);
  }
  if (s.load[0] > s.cpus * 2) await send('🔥 VPS très chargé', `Charge ${s.load[0].toFixed(1)} pour ${s.cpus} cœurs.`, 'warn', 'load', 60 * 60e3);
  if (s.backup && Date.now() - s.backup.at > 36 * 3600e3) await send('💾 Pas de sauvegarde récente', `Dernière : ${s.backup.name}, il y a ${Math.round((Date.now() - s.backup.at) / 3600e3)} h.`, 'warn', 'backup', 12 * 3600e3);

  stats.ingestNginx();
  stats.save();

  // Récap du soir
  const hourParis = stats.hour();
  const day = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
  if (c.alerts.dailyReport && hourParis === Number(c.alerts.reportHour) && state.lastReport !== day) {
    state.lastReport = day;
    await report(list, s);
  }
}

export async function report(list, s) {
  list ||= await apps();
  s ||= await systemStats();
  const t = stats.today();
  const fields = [];
  const nf = (n) => Number(n || 0).toLocaleString('fr-FR');
  // Visiteurs
  if (t.hosts.length) fields.push({ name: `👥 Visiteurs : ${nf(t.visitors)} · ${nf(t.pages)} pages vues`, value: t.hosts.slice(0, 6).map((h) => `**${h.host}** · ${nf(h.visitors)} visiteurs, ${nf(h.pages)} pages${h.avgMs != null ? `, ${h.avgMs} ms en moyenne` : ''}${h.s5xx ? `, ⚠ ${h.s5xx} erreurs serveur` : ''}${h.pages ? `, pic vers ${h.peakHour} h` : ''}`).join('\n') });
  else fields.push({ name: '👥 Visiteurs', value: t.nginxStats ? 'Aucune visite enregistrée aujourd’hui.' : 'Statistiques de visites pas encore activées (fenêtre Nginx → « Activer les statistiques »).' });
  // Bot
  const b = t.bot;
  if (b) {
    const cmds = Object.entries(b.commands || {}).sort((x, y) => y[1] - x[1]).slice(0, 4).map(([k, v]) => `/${k} ×${v}`).join(', ');
    fields.push({ name: '🤖 Bot Discord', value: [
      `${nf(b.interactions)} actions (boutons, commandes)${cmds ? ` · ${cmds}` : ''}`,
      `${nf(b.messages)} messages vus · ${b.ticketsOpened ?? '?'} ticket(s) ouvert(s), ${b.ticketsClosed ?? '?'} fermé(s)${b.ticketsOpen != null ? `, ${b.ticketsOpen} en cours` : ''}`,
      b.ai ? `IA : ${nf(b.ai.replies)} réponse(s)${b.ai.advisor ? `, ${b.ai.advisor} appel(s) à Opus` : ''}${b.ai.transfers ? `, ${b.ai.transfers} transfert(s) à l’équipe` : ''}` : '',
      `Latence Discord : ${b.avgPing ?? '?'} ms en moyenne${b.ping?.max ? `, ${b.ping.max} ms au pire` : ''}${b.errors ? ` · ⚠ ${b.errors} erreur(s)` : ''}${b.stale ? ' · ⚠ stats pas mises à jour depuis 5 min (bot arrêté ?)' : ''}`,
    ].filter(Boolean).join('\n') });
  }
  // Applications
  fields.push({ name: '🧩 Applications', value: list.map((a) => {
    const st = t.apps.find((x) => x.name === a.name);
    return `${a.status === 'online' ? '🟢' : '🔴'} **${a.label}** · ${mb(a.memory)}${a.alloc ? ` / ${mb(a.alloc)}` : ''}${st?.memPeak ? ` (pic ${mb(st.memPeak)})` : ''}${st?.avgMs != null ? ` · ${st.avgMs} ms moy.` : ''}${st?.uptimePct != null && st.uptimePct < 100 ? ` · dispo ${st.uptimePct} %` : ''}${st?.crashes ? ` · 💥 ${st.crashes}` : ''}${st?.errors ? ` · 🐞 ${st.errors}` : ''}`;
  }).join('\n').slice(0, 1024) });
  // Zones de tension
  fields.push({ name: '🔥 Zones de tension', value: t.tension.length ? t.tension.map((h) => `**${h.h} h–${h.h + 1} h** : processeur jusqu’à ${h.cpuMax} %, mémoire ${h.memMax} %${h.incidents ? `, ${h.incidents} incident(s)` : ''}`).join('\n') : 'Aucune : la journée a été calme ✅' });
  const crashes = t.incidents.filter((i) => ['crash', 'down', 'restart'].includes(i.kind));
  if (crashes.length) fields.push({ name: `💥 Plantages et coupures (${crashes.length})`, value: crashes.slice(0, 8).map((i) => `${new Date(i.at).toLocaleTimeString('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit' })} · ${i.app} · ${i.text}`).join('\n') });
  const errs = t.incidents.filter((i) => i.kind === 'error');
  if (errs.length) fields.push({ name: `🐞 Erreurs (${errs.length})`, value: [...new Set(errs.map((i) => `${i.app} : ${i.text}`))].slice(0, 6).join('\n') });
  const memPct = Math.round((s.mem.used / s.mem.total) * 100);
  fields.push({ name: '🖥️ VPS', value: `RAM ${memPct} % · Disque ${s.disk ? Math.round((s.disk.used / s.disk.total) * 100) : '?'} % · Charge ${s.load[0].toFixed(2)} · allumé depuis ${Math.floor(s.uptime / 86400)} j\n${s.backup ? `💾 Sauvegarde : ${s.backup.name}` : '💾 Aucune sauvegarde trouvée'}` });
  const bad = crashes.length || t.tension.length || list.some((a) => a.status !== 'online');
  return send(`📊 Récap du ${new Date().toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris', weekday: 'long', day: 'numeric', month: 'long' })}`, bad ? 'Quelques points à regarder ci-dessous.' : 'Tout s’est bien passé aujourd’hui.', bad ? 'warn' : 'ok', null, 0, fields);
}

export const history = () => state.history;
export function startMonitor() {
  const loop = () => tick().catch((e) => console.error('[surveillance]', e.message));
  setTimeout(loop, 5000);
  setInterval(loop, 30e3).unref?.();
  process.on('SIGINT', () => { try { stats.save(); } catch { /* rien */ } process.exit(0); });
}
