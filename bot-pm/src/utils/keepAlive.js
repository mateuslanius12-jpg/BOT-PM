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
    const ping = () => fetch(url, { signal: AbortSignal.timeout(20000) })
      .then((r) => { if (!r.ok) console.warn(`[keep-alive] resposta HTTP ${r.status}`); })
      .catch((e) => console.warn('[keep-alive]', e.message));
    setTimeout(ping, 30000).unref();
    setInterval(ping, 5 * 60 * 1000).unref();
    console.log(`[keep-alive] ativo: ${url} a cada 5 minutos`);
  } else {
    console.warn('[keep-alive] sem URL pública (defina KEEP_ALIVE_URL fora do Render)');
  }
  return server;
}

module.exports = keepAlive;
