# Panneau VPS Orion

Un vrai **bureau dans le navigateur** (fenêtres déplaçables, barre des tâches, menu Démarrer, notifications) pour gérer tout le VPS sans taper de commandes. Sur téléphone, le bureau devient un écran d'accueil et chaque fenêtre s'ouvre en plein écran.

| Fenêtre | Ce qu'elle fait |
|---|---|
| 📊 Moniteur | CPU, RAM, disque, swap, courbes 24 h, état de chaque application, boutons Démarrer / Arrêter / Redémarrer |
| 🧩 Applications | Liste pm2, fiche de chaque appli : journaux en direct (filtre, erreurs seules, téléchargement), version git, mise à jour |
| 🧠 Mémoire | Part de RAM de chaque site/bot **sans redémarrage**, **prêt automatique** entre applis quand l'une en manque et qu'une autre en a trop, redémarrage propre si elle dépasse |
| 📁 Fichiers | Explorateur, éditeur, envoi/téléchargement, corbeille 30 jours |
| 🔐 Variables .env | Tous les .env des projets, valeurs secrètes masquées (👁 pour afficher), ajout/modif/suppression clé par clé, redémarrage des applis concernées |
| 🐙 GitHub | Compte lié par jeton, liste de tes dépôts, **cloner** en un clic, **tout mettre à jour** (git pull de tous les projets, + leurs mises à jour si coché) |
| 🌐 Nginx | Sites (activer/désactiver), éditeur **testé avant d'être appliqué** (annulé tout seul si erreur), historique des versions, nouveau site domaine → port (avec IP autorisées), HTTPS Let's Encrypt, statistiques de visites |
| 🔌 Ports | Qui écoute sur quel port (appli pm2 reconnue), local/public, port libre conseillé, **redirections de ports**, pare-feu ufw |
| 📈 Statistiques | Visiteurs et pages par site, temps de réponse, erreurs, utilisation du bot, latence, zones de tension par heure, incidents |
| 🔔 Alertes / 📜 Journal / ⚙️ Réglages | Historique des alertes, toutes les actions faites, réglages |

**Alertes en message privé Discord**, envoyées par ton bot (le panneau utilise son jeton : ça marche même si le bot est arrêté) :
plantage + redémarrage tout seul, **relance automatique** d'une appli en erreur (3 fois/heure), **chaque nouvelle erreur** dans les journaux (une seule fois par type d'erreur et par 30 min), site qui ne répond plus ou lent, RAM, disque, charge, sauvegardes.
**Chaque soir** (22 h par défaut) : récap avec le total de visiteurs, l'utilisation du bot (actions, tickets, IA), la latence moyenne, les zones de tension, les plantages et les erreurs du jour.

**Arrêter = vraiment arrêter** : après un arrêt, le panneau vérifie qu'aucun processus de l'appli ne tourne encore et que son port ne répond plus (sinon il te montre le programme qui le garde ouvert). Le bot se déconnecte proprement de Discord et passe hors ligne tout de suite.

Sécurité : mot de passe + code à 6 chiffres, aucune commande libre (seulement des actions prévues), SSH (22), HTTP/HTTPS protégés contre les fausses manips, chaque modification Nginx/.env sauvegardée.

## Installation sur le VPS

```bash
cd /root/orion && git pull
cd panel
npm ci --omit=dev
npm run setup                  # identifiant, mot de passe, double authentification, ton ID Discord
pm2 start ecosystem.config.cjs # nom : orion-panel, port 3030 (local uniquement)
pm2 save
```

Pendant `npm run setup`, ouvre ton appli d'authentification (Google Authenticator, Aegis, 2FAS…), choisis **Saisir une clé** et recopie la clé affichée.

### Accès sécurisé : panel.jdev-hub.fr

1. Chez ton registraire (IONOS → DNS), ajoute un enregistrement **A** : `panel` → l'IP du VPS.
2. Nginx + HTTPS :

```bash
cp /root/orion/panel/deploy/panel.jdev-hub.fr.conf /etc/nginx/sites-available/panel.jdev-hub.fr
ln -s /etc/nginx/sites-available/panel.jdev-hub.fr /etc/nginx/sites-enabled/
nginx -t && systemctl reload nginx
certbot --nginx -d panel.jdev-hub.fr
```

Ouvre `https://panel.jdev-hub.fr`. Conseillé : n'autorise que ton IP dans la config Nginx (lignes `allow` / `deny`).

### Premiers réglages (dans le panneau → Réglages)

- **Applications** : nom affiché, groupe, adresse surveillée (ex. `http://127.0.0.1:3000/api/health` pour Orion Store) et commande de mise à jour (ex. `./deploy.sh`).
- **Dossiers accessibles** : par exemple `/root/orion` et le dossier du site RP.
- **Alertes** : ton ID Discord (message privé envoyé par le bot), heure du récap du soir, puis **Alertes → Envoyer un test**.
- **Nginx → Activer les statistiques** pour compter les visiteurs.

## Roue de secours : Cockpit

Si le panneau lui-même ne répond plus, Cockpit (outil officiel d'Ubuntu) donne un terminal dans le navigateur :

```bash
apt install -y cockpit && systemctl enable --now cockpit.socket
# puis https://IP-DU-VPS:9090 (identifiants Linux du VPS)
```

## En cas de problème

```bash
pm2 logs orion-panel --lines 50   # journaux du panneau
pm2 restart orion-panel           # le redémarrer
npm run setup                     # refaire mot de passe / 2FA (perdus)
```
