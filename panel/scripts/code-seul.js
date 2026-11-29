// Connexion au panneau avec le seul code à 6 chiffres (Google Authenticator, Aegis, 2FAS…), sans mot de passe.
// Usage : npm run code-seul   (puis pm2 restart orion-panel)
import readline from 'node:readline';
import { config, saveConfig } from '../src/config.js';
import { newTotpSecret, totpAt } from '../src/auth.js';

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q) => new Promise((r) => rl.question(q, r));
const c = config();
const secret = newTotpSecret();
console.log('\nOuvre ton appli d’authentification → Ajouter (+) → Saisir une clé :');
console.log(`  Nom : Panneau VPS Orion\n  Clé : ${secret.match(/.{1,4}/g).join(' ')}\n`);
let ok = false;
for (let i = 0; i < 3 && !ok; i++) {
  const code = (await ask('Code à 6 chiffres affiché par l’appli : ')).replace(/\s/g, '');
  ok = [-1, 0, 1].some((d) => totpAt(secret, Date.now() + d * 30000) === code);
  if (!ok) console.log('Code incorrect, réessaie (vérifie que tu as bien ajouté la NOUVELLE clé).');
}
rl.close();
if (!ok) { console.log('Rien n’a été changé.'); process.exit(1); }
saveConfig({ ...c, auth: { ...c.auth, totp: secret, codeOnly: true, disabled: false } });
console.log('✓ Mode code seul activé. Lance maintenant : pm2 restart orion-panel');
