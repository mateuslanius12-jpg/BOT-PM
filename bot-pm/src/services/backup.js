'use strict';
/**
 * Guarda os dados como arquivo anexado num canal privado do Discord e restaura ao iniciar.
 */
const zlib = require('zlib');
const db = require('../database');
const { withLock } = require('../utils/lock');

const NAME = 'pm-dados.db.gz';
const KEEP = 5;
const MAX_BYTES = 8 * 1024 * 1024;

let channel = null;
let botId = null;
let savedVersion = -1;
let bootedAt = 0;
let retired = false;
let onRetire = () => {};

async function snapshots() {
  const messages = await channel.messages.fetch({ limit: 100 });
  return [...messages.values()]
    .filter((m) => m.author.id === botId && [...m.attachments.values()].some((a) => a.name === NAME))
    .sort((a, b) => b.createdTimestamp - a.createdTimestamp || (BigInt(b.id) > BigInt(a.id) ? 1 : -1));
}

// conteúdo da mensagem: "boot:<momento em que a instância ligou>"
const bootOf = (m) => Number(/boot:(\d+)/.exec(m.content || '')?.[1] || 0);

/** Baixa a cópia mais recente. Qualquer falha interrompe a inicialização (nunca sobrescreve com vazio). */
async function restore(dataChannel, ownId, options = {}) {
  channel = dataChannel;
  botId = ownId;
  bootedAt = options.bootedAt || Date.now();
  onRetire = options.onRetire || (() => {});
  retired = false;
  savedVersion = -1;
  const [latest] = await snapshots();
  if (!latest) { await db.replace(null); return false; }
  const attachment = [...latest.attachments.values()].find((a) => a.name === NAME);
  const response = await (options.fetch || fetch)(attachment.url, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`Não foi possível baixar os dados (HTTP ${response.status}).`);
  await db.replace(zlib.gunzipSync(Buffer.from(await response.arrayBuffer())));
  return true;
}

/** Envia uma nova cópia se algo mudou desde a última. */
const save = (force = false) => withLock('backup', async () => {
  if (!channel || retired || (!force && db.version() === savedVersion)) return false;
  const existing = await snapshots();
  if (existing[0] && bootOf(existing[0]) > bootedAt) {
    // um deploy novo assumiu: esta instância antiga não pode mais gravar
    retired = true;
    onRetire();
    return false;
  }
  const { data, version } = await db.snapshot();
  const packed = zlib.gzipSync(data);
  if (packed.length > MAX_BYTES) throw new Error('Arquivo de dados grande demais para anexar no Discord.');
  const sent = await channel.send({
    content: `💾 Dados do bot — não apague. boot:${bootedAt}`,
    files: [{ attachment: packed, name: NAME }],
    flags: 4096, // mensagem silenciosa: não gera notificação
  });
  savedVersion = version;
  for (const old of existing.filter((m) => m.id !== sent.id).slice(KEEP - 1)) await old.delete().catch(() => {});
  return true;
});

function start() {
  setInterval(() => save().catch((e) => console.error('[backup]', e.message)), 3000).unref();
}

module.exports = { restore, save, start };
