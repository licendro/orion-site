#!/usr/bin/env bash
# Mise à jour du site ET du bot sur le VPS :  cd /root/orion && ./deploy.sh
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p data

echo "→ Récupération du code"
git pull --ff-only

echo "→ Site : dépendances + construction"
npm ci --no-audit --no-fund
npm run build

# Anciennes installations lancées via « npm start » : npm ne transmet pas l'arrêt au vrai processus,
# donc le site/bot continuait de tourner après « Arrêter ». On les relance directement avec node.
for app in orion orion-bot; do
  if pm2 jlist 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const l=JSON.parse(s.slice(s.indexOf("[")));const a=l.find(x=>x.name===process.argv[1]);process.exit(a&&/npm/.test(a.pm2_env.pm_exec_path||"")?0:1)})' "$app"; then
    echo "→ $app : passage au lancement direct (arrêt fiable)"
    pm2 delete "$app" >/dev/null
  fi
done

if [ -f discord/.env ]; then
  echo "→ Bot : dépendances"
  (cd discord && npm ci --no-audit --no-fund)
  echo "→ Redémarrage du site et du bot"
  pm2 startOrReload ecosystem.config.cjs --update-env
else
  echo "→ Redémarrage du site"
  pm2 startOrReload ecosystem.config.cjs --only orion --update-env
fi
pm2 save >/dev/null

# Sauvegarde de la base chaque nuit à 4 h 15, gardée 14 jours (dossier backups/)
if ! crontab -l 2>/dev/null | grep -q 'scripts/backup.mjs'; then
  (crontab -l 2>/dev/null; echo "15 4 * * * cd $(pwd) && mkdir -p backups && node scripts/backup.mjs >> backups/backup.log 2>&1") | crontab -
  echo "→ Sauvegarde nocturne installée"
fi
pm2 save >/dev/null

# Surveillance toutes les 2 minutes (alertes dans le salon 🚨 alertes du Discord)
if ! crontab -l 2>/dev/null | grep -q '/api/monitor'; then
  (crontab -l 2>/dev/null; echo "*/2 * * * * curl -fsS http://127.0.0.1:${PORT:-3000}/api/monitor >/dev/null 2>&1") | crontab -
  echo "→ Surveillance automatique installée"
fi

sleep 4
curl -fsS "http://127.0.0.1:${PORT:-3000}/api/health" && echo && echo "✓ Site et bot à jour"
