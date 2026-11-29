// Alertes : message privé Discord envoyé par le bot Orion (même s'il est arrêté : on passe par l'API Discord
// avec son jeton) et/ou webhook d'un salon. Anti-spam par clé.
import fs from 'node:fs';
import { config } from './config.js';

export const events = []; // derniers évènements, affichés dans la fenêtre Alertes
const last = new Map();
const COLORS = { danger: 0xef4444, warn: 0xf5a524, ok: 0x4ade80, info: 0x6eaaff };
const API = 'https://discord.com/api/v10';

let tokenCache = { at: 0, token: '' };
function botToken() {
  const a = config().alerts;
  if (a.botToken) return a.botToken;
  if (Date.now() - tokenCache.at < 5 * 60e3) return tokenCache.token;
  let token = '';
  try {
    const m = fs.readFileSync(a.botEnv, 'utf8').match(/^\s*DISCORD_TOKEN\s*=\s*["']?([^"'\s#]+)/m);
    token = m?.[1] || '';
  } catch { /* fichier absent */ }
  tokenCache = { at: Date.now(), token };
  return token;
}

let dmChannel = { user: '', id: '' };
async function dm(embed) {
  const { dmUser } = config().alerts;
  const token = botToken();
  if (!dmUser || !token) return false;
  const h = { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' };
  if (dmChannel.user !== dmUser) {
    const r = await fetch(`${API}/users/@me/channels`, { method: 'POST', headers: h, body: JSON.stringify({ recipient_id: dmUser }), signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`Discord ${r.status} : ouverture du MP impossible (ID utilisateur ? serveur en commun avec le bot ?)`);
    dmChannel = { user: dmUser, id: (await r.json()).id };
  }
  const r = await fetch(`${API}/channels/${dmChannel.id}/messages`, { method: 'POST', headers: h, body: JSON.stringify({ embeds: [embed] }), signal: AbortSignal.timeout(8000) });
  if (r.status === 404) dmChannel = { user: '', id: '' };
  if (!r.ok) throw new Error(`Discord ${r.status} : MP non envoyé`);
  return true;
}
async function webhook(embed) {
  const url = config().alerts.webhook;
  if (!url) return false;
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(8000), body: JSON.stringify({ username: 'Panneau VPS', embeds: [embed] }) });
  return r.ok;
}

// fields : [{ name, value, inline }] facultatif
export async function send(title, text, level = 'danger', key = null, cooldownMs = 30 * 60e3, fields = null) {
  if (key) {
    const t = last.get(key);
    if (t && Date.now() - t < cooldownMs) return false;
    last.set(key, Date.now());
  }
  const ev = { at: Date.now(), title, text, level, sent: [] };
  events.unshift(ev);
  events.length = Math.min(events.length, 300);
  const embed = { title, description: String(text || '').slice(0, 3900), color: COLORS[level] || COLORS.info, timestamp: new Date().toISOString(), footer: { text: 'Panneau VPS' } };
  if (fields) embed.fields = fields.slice(0, 25).map((f) => ({ name: String(f.name).slice(0, 256), value: String(f.value || '—').slice(0, 1024), inline: !!f.inline }));
  const why = (e) => (/fetch failed|ENOTFOUND|ECONNREFUSED|timeout/i.test(`${e.message} ${e.cause?.code || ''}`) ? 'Discord injoignable depuis le VPS (réseau)' : e.message);
  try { if (await dm(embed)) ev.sent.push('mp'); } catch (e) { ev.error = why(e); }
  try { if (await webhook(embed)) ev.sent.push('salon'); } catch (e) { ev.error = why(e); }
  return ev.sent.length > 0;
}
export const channels = () => ({ dm: !!(config().alerts.dmUser && botToken()), webhook: !!config().alerts.webhook, token: !!botToken() });
