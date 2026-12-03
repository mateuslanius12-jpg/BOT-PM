'use strict';
const crypto = require('crypto');
const db = require('../database');
const { audit, enqueue } = require('./audit');
const { UserError } = require('../utils/errors');
const { formatRemaining, formatDateTime } = require('../utils/time');

const ACTIVE = ['INSCRITO', 'CONVOCADO', 'PRESENCA_CONFIRMADA', 'AGUARDANDO_ANALISE'];

function checkEligibility(candidate, active, now = new Date()) {
  if (active) throw new UserError(`Você já possui um processo ativo (**${active.code}**). Aguarde o andamento.`);
  if (candidate?.cooldown_until && new Date(candidate.cooldown_until) > now) {
    const until = new Date(candidate.cooldown_until);
    throw new UserError(`Você poderá se alistar novamente em **${formatRemaining(until - now)}** (a partir de ${formatDateTime(until)}).`);
  }
}

const findActive = (q, candidateId) => q.one(
  `SELECT * FROM enlistments WHERE candidate_id = $1 AND status IN ('${ACTIVE.join("','")}')`, [candidateId]);

/** Verificação antes de abrir o formulário. */
async function assertCanEnlist(guildId, discordId) {
  const c = await db.one('SELECT * FROM candidates WHERE guild_id=$1 AND discord_id=$2', [guildId, discordId]);
  if (c) checkEligibility(c, await findActive(db, c.id));
}

async function create(guildId, discordId, igName, igId) {
  const name = String(igName).trim();
  const id = String(igId).trim();
  if (name.length < 2 || name.length > 50) throw new UserError('O nome in-game deve ter entre 2 e 50 caracteres.');
  if (!/^[A-Za-z0-9._-]{1,20}$/.test(id)) throw new UserError('ID in-game inválido: use até 20 letras ou números, sem espaços.');
  return db.tx(async (t) => {
    // transações são serializadas, então cliques simultâneos não duplicam
    const c = await t.one(
      `INSERT INTO candidates (guild_id, discord_id, ig_name, ig_id) VALUES ($1,$2,$3,$4)
       ON CONFLICT (guild_id, discord_id) DO UPDATE SET ig_name = EXCLUDED.ig_name, ig_id = EXCLUDED.ig_id RETURNING *`,
      [guildId, discordId, name, id]);
    checkEligibility(c, await findActive(t, c.id));
    const code = `PM-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const e = await t.one('INSERT INTO enlistments (code, guild_id, candidate_id, ig_name, ig_id) VALUES ($1,$2,$3,$4,$5) RETURNING *',
      [code, guildId, c.id, name, id]);
    await audit(t, { guildId, event: 'Novo alistamento', actorId: discordId, targetId: discordId, candidateId: c.id, enlistmentId: e.id, details: `${code} — ${name} (ID ${id})` });
    await enqueue(t, guildId, 'card', { enlistmentId: e.id });
    return e;
  });
}

const details = (enlistmentId) => db.one(
  `SELECT e.*, c.discord_id, c.cooldown_until, cv.id AS convocation_id, cv.status AS convocation_status, cv.dm_status, cv.convoked_by,
          g.scheduled_at, g.location, g.id AS group_id
   FROM enlistments e JOIN candidates c ON c.id = e.candidate_id
   LEFT JOIN convocations cv ON cv.id = (SELECT max(id) FROM convocations WHERE enlistment_id = e.id)
   LEFT JOIN convocation_groups g ON g.id = cv.group_id
   WHERE e.id = $1`, [enlistmentId]);

const activeByUser = (guildId, discordId) => db.one(
  `SELECT e.* FROM enlistments e JOIN candidates c ON c.id = e.candidate_id
   WHERE e.guild_id=$1 AND c.discord_id=$2 AND e.status IN ('${ACTIVE.join("','")}')`, [guildId, discordId]);

const list = (guildId, status, limit, offset) => db.many(
  `SELECT e.*, c.discord_id, count(*) OVER() AS total FROM enlistments e JOIN candidates c ON c.id = e.candidate_id
   WHERE e.guild_id=$1 AND ($2 IS NULL OR e.status=$2) ORDER BY e.id DESC LIMIT $3 OFFSET $4`,
  [guildId, status, limit, offset]);

const history = (guildId, discordId) => db.many(
  `SELECT h.*, e.code FROM history h JOIN candidates c ON c.id = h.candidate_id LEFT JOIN enlistments e ON e.id = h.enlistment_id
   WHERE c.guild_id=$1 AND c.discord_id=$2 ORDER BY h.id DESC LIMIT 100`, [guildId, discordId]);

module.exports = { ACTIVE, checkEligibility, assertCanEnlist, create, details, activeByUser, list, history };
