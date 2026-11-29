// Statistiques d'utilisation du bot, écrites chaque minute dans data/bot-stats.json.
// Le panneau VPS les lit pour le récap du soir (aucun accès réseau, aucune donnée personnelle).
import fs from 'node:fs';
import path from 'node:path';

const day = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
const startOfDay = () => { // minuit à Paris, en millisecondes
  const paris = new Date(new Date().toLocaleString('en-US', { timeZone: 'Europe/Paris' }));
  const midnight = new Date(paris); midnight.setHours(0, 0, 0, 0);
  return Date.now() - (paris - midnight);
};

export function createStats({ client, db, file }) {
  file ||= path.join(path.dirname(db.name), 'bot-stats.json');
  let cur = blank();
  try { const saved = JSON.parse(fs.readFileSync(file, 'utf8')); if (saved.day === day()) cur = { ...cur, ...saved }; } catch { /* premier lancement */ }

  function blank() { return { day: day(), interactions: 0, commands: {}, messages: 0, errors: 0, ping: { sum: 0, n: 0, max: 0 }, startedAt: Date.now() }; }
  const roll = () => { if (cur.day !== day()) cur = blank(); };

  const one = (sql, ...a) => { try { return db.prepare(sql).get(...a); } catch { return null; } };
  function fromDb() {
    const since = startOfDay();
    const ai = one('SELECT value FROM settings WHERE key = ?', `ai_usage_${day()}`);
    let aiUsage = null;
    try { aiUsage = ai ? JSON.parse(ai.value) : null; } catch { /* rien */ }
    return {
      ticketsOpened: one('SELECT COUNT(*) n FROM ticket_stats WHERE opened_at >= ?', since)?.n ?? null,
      ticketsClosed: one('SELECT COUNT(*) n FROM ticket_stats WHERE closed_at >= ?', since)?.n ?? null,
      ticketsOpen: one("SELECT COUNT(*) n FROM tickets WHERE status != 'closed'")?.n ?? null,
      ai: aiUsage,
    };
  }

  function write() {
    roll();
    const ws = client.ws?.ping;
    if (Number.isFinite(ws) && ws > 0) { cur.ping.sum += ws; cur.ping.n += 1; cur.ping.max = Math.max(cur.ping.max, ws); }
    const out = { ...cur, ...fromDb(), guilds: client.guilds?.cache?.size ?? 0, members: [...(client.guilds?.cache?.values?.() || [])].reduce((t, g) => t + (g.memberCount || 0), 0), updatedAt: Date.now() };
    try { fs.writeFileSync(`${file}.tmp`, JSON.stringify(out)); fs.renameSync(`${file}.tmp`, file); } catch { /* disque plein ? le panneau le signalera */ }
  }

  return {
    interaction(i) { roll(); cur.interactions += 1; if (i.isChatInputCommand?.()) cur.commands[i.commandName] = (cur.commands[i.commandName] || 0) + 1; },
    message() { roll(); cur.messages += 1; },
    error() { roll(); cur.errors += 1; },
    start() { write(); return setInterval(write, 60e3); },
    write,
  };
}
