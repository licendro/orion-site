// Site + bot lancés directement avec node (et pas via « npm start ») :
// quand on arrête l'un des deux, le vrai processus s'arrête vraiment.
//   pm2 start ecosystem.config.cjs && pm2 save
const path = require('node:path');

module.exports = {
  apps: [
    {
      name: 'orion',
      cwd: __dirname,
      script: path.join(__dirname, 'node_modules/next/dist/bin/next'),
      args: `start -p ${process.env.PORT || 3000}`,
      env: { NODE_ENV: 'production', PORT: process.env.PORT || 3000 },
      kill_timeout: 8000,
      max_restarts: 15,
      restart_delay: 3000,
      exp_backoff_restart_delay: 200,
      time: true,
    },
    {
      name: 'orion-bot',
      cwd: path.join(__dirname, 'discord'),
      script: 'bot.js',
      env: { NODE_ENV: 'production' },
      kill_timeout: 8000,     // laisse le temps au bot de se déconnecter de Discord
      shutdown_with_message: false,
      max_restarts: 15,
      restart_delay: 3000,
      exp_backoff_restart_delay: 200,
      time: true,
    },
  ],
};
