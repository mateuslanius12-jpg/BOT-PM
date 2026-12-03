'use strict';
const chains = new Map();
/** Serializa tarefas com a mesma chave (evita dois painéis criados ao mesmo tempo). */
function withLock(key, fn) {
  const next = (chains.get(key) || Promise.resolve()).catch(() => {}).then(fn);
  chains.set(key, next);
  next.catch(() => {}).finally(() => { if (chains.get(key) === next) chains.delete(key); });
  return next;
}
module.exports = { withLock };
