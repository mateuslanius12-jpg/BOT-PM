'use strict';
const db = require('../database');
const settings = require('./settings');
const { HANDLERS, textChannel } = require('./discordSync');
const { processNoShows } = require('./convocation');
const { audit, enqueue } = require('./audit');
const { embed, COLORS } = require('../utils/ui');
const { cut } = require('../utils/text');
const { formatDateTime } = require('../utils/time');

const MAX_ATTEMPTS = 6;

async function runJobs(guild) {
  for (let i = 0; i < 50; i += 1) {
    // "aluga" um job por 2 minutos; se o processo cair, ele volta para a fila
    const job = await db.one(
      `UPDATE jobs SET run_after = later(120), attempts = attempts + 1 WHERE id = (
         SELECT id FROM jobs WHERE guild_id=$1 AND done_at IS NULL AND failed_at IS NULL AND run_after <= now()
         ORDER BY id LIMIT 1) RETURNING *`, [guild.id]);
    if (!job) return;
    job.payload = JSON.parse(job.payload);
    try {
      await HANDLERS[job.type](guild, job.payload);
      await db.query('UPDATE jobs SET done_at=now() WHERE id=$1', [job.id]);
    } catch (e) {
      console.error(`[fila] ${job.type} #${job.id}:`, e.message);
      const dead = job.attempts >= MAX_ATTEMPTS;
      await db.query(
        `UPDATE jobs SET last_error=$2, failed_at = CASE WHEN $3 THEN now() END,
         run_after = later($4) WHERE id=$1`,
        [job.id, e.message, dead, Math.min(3600, 15 * 2 ** job.attempts)]);
      if (job.attempts === 1 || dead) {
        await audit(null, { guildId: guild.id, event: dead ? 'Erro: ação abandonada' : 'Erro: ação será repetida', actorId: 'SISTEMA', targetId: job.payload.userId || null, details: `${job.type} #${job.id}: ${e.message}` });
      }
    }
  }
}

async function flushLogs(guild) {
  const s = await settings.get(guild.id);
  if (!s.logs_channel_id) return;
  const rows = await db.many('SELECT * FROM logs WHERE guild_id=$1 AND sent_at IS NULL AND attempts < 5 ORDER BY id LIMIT 10', [guild.id]);
  if (!rows.length) return;
  const channel = await textChannel(guild, s.logs_channel_id);
  const who = (id) => (!id ? '—' : id === 'SISTEMA' ? 'Sistema' : `<@${id}> (\`${id}\`)`);
  for (const l of rows) {
    try {
      await channel.send({
        embeds: [embed(`📑 ${l.event}`, `**Executor:** ${who(l.actor_id)}\n**Candidato:** ${who(l.target_id)}\n**Quando:** ${formatDateTime(l.created_at)}\n${l.details ? `**Detalhes:** ${cut(l.details, 3000)}` : ''}`, l.event.startsWith('Erro') ? COLORS.red : COLORS.gray)],
        allowedMentions: { parse: [] },
      });
      await db.query('UPDATE logs SET sent_at=now() WHERE id=$1', [l.id]);
    } catch (e) {
      await db.query('UPDATE logs SET attempts=attempts+1 WHERE id=$1', [l.id]);
      console.error('[logs]', e.message);
      return;
    }
  }
}

/** Ao iniciar: redesenha painéis abertos e cartões ativos (recria os apagados). */
async function recover(guildId) {
  const groups = await db.many("SELECT id FROM convocation_groups WHERE guild_id=$1 AND status='ABERTA'", [guildId]);
  for (const g of groups) await enqueue(null, guildId, 'panel', { groupId: g.id });
  const cards = await db.many("SELECT id FROM enlistments WHERE guild_id=$1 AND status IN ('INSCRITO','CONVOCADO','PRESENCA_CONFIRMADA','AGUARDANDO_ANALISE')", [guildId]);
  for (const c of cards) await enqueue(null, guildId, 'card', { enlistmentId: c.id });
  const pend = await db.many("SELECT j.id FROM justifications j JOIN convocations cv ON cv.id=j.convocation_id JOIN enlistments e ON e.id=cv.enlistment_id WHERE e.guild_id=$1 AND j.status='PENDENTE'", [guildId]);
  for (const j of pend) await enqueue(null, guildId, 'justification_card', { justificationId: j.id });
}

let running = false;
let again = false;
let bot = null;

/** Executa fn em cada servidor; o erro de um não atrapalha os outros. */
async function eachGuild(fn) {
  for (const guild of bot.guilds.cache.values()) {
    await fn(guild).catch((e) => console.error(`[worker] ${guild.name}:`, e.message));
  }
}

async function tick() {
  if (!bot) return;
  if (running) { again = true; return; }
  running = true;
  try {
    do {
      again = false;
      await eachGuild(async (g) => { await runJobs(g); await flushLogs(g); });
    } while (again);
  } finally {
    running = false;
  }
}

const cleanup = async () => {
  await db.query('DELETE FROM jobs WHERE done_at < later(-86400)');
  await db.query('DELETE FROM logs WHERE sent_at < later(-2592000)');
};

function start(client) {
  bot = client;
  setInterval(tick, 5000).unref();
  setInterval(() => eachGuild((g) => processNoShows(g.id)), 60000).unref();
  setInterval(() => cleanup().catch((e) => console.error('[limpeza]', e.message)), 3600 * 1000).unref();
  tick();
}

module.exports = { start, tick, recover, runJobs, flushLogs };
