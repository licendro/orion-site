// pm2 start ecosystem.config.cjs && pm2 save
module.exports = {
  apps: [{
    name: 'orion-panel',
    script: 'server.js',
    cwd: __dirname,
    max_memory_restart: '220M',
    node_args: '--max-old-space-size=128',
    kill_timeout: 5000,
    env: { NODE_ENV: 'production' },
    time: true,
  }],
};
