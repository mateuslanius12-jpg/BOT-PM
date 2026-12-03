'use strict';
const http = require('http');
const config = require('../config');

/** Servidor HTTP (exigido pelo Web Service do Render) + auto-ping para não dormir. */
function keepAlive(isReady) {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, discord: Boolean(isReady()), uptime: Math.round(process.uptime()) }));
  });
  server.listen(config.port, '0.0.0.0', () => console.log(`[http] porta ${config.port}`));
  if (config.keepAliveUrl) {
    const url = `${config.keepAliveUrl.replace(/\/$/, '')}/health`;
    setInterval(() => {
      fetch(url, { signal: AbortSignal.timeout(20000) }).catch((e) => console.warn('[keep-alive]', e.message));
    }, 10 * 60 * 1000).unref();
  }
  return server;
}

module.exports = keepAlive;
