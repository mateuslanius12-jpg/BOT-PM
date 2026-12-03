'use strict';
const db = require('../database');
const { audit, enqueue } = require('./audit');
const { UserError } = require('../utils/errors');
const { parseDateTime, formatDateTime } = require('../utils/time');

const OPEN = "('PENDENTE','CONFIRMADA','EM_ANALISE')";

function parseSchedule(date, time, location) {
  const at = parseDateTime(date, time);
  if (!at) throw new UserError('Data ou horário inválido. Use **DD/MM/AAAA** e **HH:MM**.');
  if (at <= new Date()) throw new UserError('A data da convocação precisa estar no futuro.');
  const loc = String(location || '').trim().replace(/\s+/g, ' ');
  if (!loc || loc.length > 100) throw new UserError('Informe um local com até 100 caracteres.');
  return { at, location: loc, key: loc.toLowerCase() };
}

const findOrCreateGroup = (t, guildId, s) => t.one(
  `INSERT INTO convocation_groups (guild_id, scheduled_at, location, location_key) VALUES ($1,$2,$3,$4)
   ON CONFLICT (guild_id, scheduled_at, location_key) WHERE status = 'ABERTA'
   DO UPDATE SET location_key = EXCLUDED.location_key RETURNING *`,
  [guildId, s.at, s.location, s.key]);

/** Carrega a convocação (as transações são executadas uma de cada vez). */
async function lockConvocation(t, convocationId) {
  const ref = await t.one('SELECT group_id FROM convocations WHERE id=$1', [convocationId]);
  if (!ref) throw new UserError('Convocação não encontrada.');
  const row = await t.one(
    `SELECT cv.*, e.ig_name, e.ig_id, e.code, e.guild_id, e.candidate_id, c.discord_id, g.scheduled_at, g.location, g.status AS group_status
     FROM convocations cv JOIN enlistments e ON e.id=cv.enlistment_id JOIN candidates c ON c.id=e.candidate_id
     JOIN convocation_groups g ON g.id=cv.group_id WHERE cv.id=$1`, [convocationId]);
  return row;
}

async function setStatus(t, row, convocationStatus, enlistmentStatus) {
  await t.query('UPDATE convocations SET status=$2, updated_at=now() WHERE id=$1', [row.id, convocationStatus]);
  await t.query('UPDATE enlistments SET status=$2, updated_at=now() WHERE id=$1', [row.enlistment_id, enlistmentStatus]);
  await t.query('DELETE FROM evaluation_drafts WHERE convocation_id=$1', [row.id]);
  await t.query('UPDATE convocation_groups SET draft_version = draft_version + 1 WHERE id=$1', [row.group_id]);
}

async function refresh(t, row) {
  await enqueue(t, row.guild_id, 'card', { enlistmentId: row.enlistment_id });
  await enqueue(t, row.guild_id, 'panel', { groupId: row.group_id });
}

const base = (row, event, actorId, details) => ({
  guildId: row.guild_id, event, actorId, targetId: row.discord_id, candidateId: row.candidate_id, enlistmentId: row.enlistment_id, details,
});

async function convoke(guildId, enlistmentId, { date, time, location, extra }, actorId) {
  const s = parseSchedule(date, time, location);
  return db.tx(async (t) => {
    const e = await t.one(
      'SELECT e.*, c.discord_id FROM enlistments e JOIN candidates c ON c.id=e.candidate_id WHERE e.id=$1 AND e.guild_id=$2',
      [enlistmentId, guildId]);
    if (!e) throw new UserError('Alistamento não encontrado.');
    if (e.status !== 'INSCRITO') throw new UserError('Este candidato já foi convocado ou o processo foi encerrado.');
    const g = await findOrCreateGroup(t, guildId, s);
    const cv = await t.one('INSERT INTO convocations (enlistment_id, group_id, extra, convoked_by) VALUES ($1,$2,$3,$4) RETURNING *',
      [e.id, g.id, String(extra || '').trim() || null, actorId]);
    await t.query("UPDATE enlistments SET status='CONVOCADO', updated_at=now() WHERE id=$1", [e.id]);
    await t.query('UPDATE convocation_groups SET draft_version = draft_version + 1 WHERE id=$1', [g.id]);
    const row = { ...cv, guild_id: guildId, enlistment_id: e.id, candidate_id: e.candidate_id, discord_id: e.discord_id };
    await audit(t, base(row, 'Convocação', actorId, `${e.code} — ${formatDateTime(s.at)} — ${s.location} (turma #${g.id})`));
    await enqueue(t, guildId, 'dm_convocation', { convocationId: cv.id, revision: 1 });
    await refresh(t, row);
    return { ...cv, group: g };
  });
}

function assertButton(row, userId, revision) {
  if (row.discord_id !== userId) throw new UserError('Esta convocação não é sua.');
  if (row.revision !== revision) throw new UserError('Esta convocação foi reagendada. Use a mensagem mais recente.');
}

async function confirmPresence(convocationId, revision, userId) {
  return db.tx(async (t) => {
    const row = await lockConvocation(t, convocationId);
    assertButton(row, userId, revision);
    if (row.status === 'CONFIRMADA') throw new UserError('Sua presença já está confirmada.');
    if (row.status === 'EM_ANALISE') throw new UserError('Sua justificativa está em análise.');
    if (row.status !== 'PENDENTE') throw new UserError('Esta convocação já foi encerrada.');
    if (new Date(row.scheduled_at) <= new Date()) throw new UserError('O horário desta convocação já passou.');
    await t.query('INSERT INTO attendances (convocation_id, revision) VALUES ($1,$2)', [row.id, row.revision]);
    await setStatus(t, row, 'CONFIRMADA', 'PRESENCA_CONFIRMADA');
    await audit(t, base(row, 'Confirmação de presença', userId, row.code));
    await enqueue(t, row.guild_id, 'roles', { userId, add: ['candidate'], remove: ['civil', 'failed'] });
    await refresh(t, row);
    return row;
  });
}

/** Validação antes de abrir o modal de justificativa. */
async function assertCanJustify(convocationId, revision, userId) {
  const row = await db.one(
    `SELECT cv.*, c.discord_id FROM convocations cv JOIN enlistments e ON e.id=cv.enlistment_id JOIN candidates c ON c.id=e.candidate_id WHERE cv.id=$1`,
    [convocationId]);
  if (!row) throw new UserError('Convocação não encontrada.');
  assertButton(row, userId, revision);
  if (row.status === 'EM_ANALISE') throw new UserError('Você já enviou uma justificativa; aguarde a análise.');
  if (!['PENDENTE', 'CONFIRMADA'].includes(row.status)) throw new UserError('Esta convocação já foi encerrada.');
}

async function justify(convocationId, revision, userId, reason) {
  const text = String(reason || '').trim();
  if (text.length < 10) throw new UserError('Explique o motivo com pelo menos 10 caracteres.');
  return db.tx(async (t) => {
    const row = await lockConvocation(t, convocationId);
    assertButton(row, userId, revision);
    if (!['PENDENTE', 'CONFIRMADA'].includes(row.status)) throw new UserError('Não é possível justificar: já existe um pedido ou a convocação foi encerrada.');
    const late = new Date(row.scheduled_at) - new Date() < 24 * 3600 * 1000;
    const j = await t.one('INSERT INTO justifications (convocation_id, reason, late) VALUES ($1,$2,$3) RETURNING *', [row.id, text, late]);
    await setStatus(t, row, 'EM_ANALISE', 'AGUARDANDO_ANALISE');
    await audit(t, base(row, 'Solicitação de ausência', userId, `${row.code}${late ? ' (FORA do prazo de 24h)' : ''}: ${text}`));
    await enqueue(t, row.guild_id, 'justification_card', { justificationId: j.id });
    await refresh(t, row);
    return j;
  });
}

/** Reprova dentro de uma transação já aberta (avaliação, recusa de justificativa ou falta). */
async function failInTx(t, row, actorId, origin, reason, roleKey) {
  await setStatus(t, row, 'REPROVADA', 'REPROVADO');
  await t.query('INSERT INTO evaluations (convocation_id, result, evaluated_by, origin, reason) VALUES ($1,$2,$3,$4,$5)',
    [row.id, 'REPROVADO', actorId, origin, reason]);
  await t.query(`UPDATE candidates SET cooldown_until = later(604800) WHERE id=$1`, [row.candidate_id]);
  await audit(t, base(row, 'Reprovação', actorId, `${row.code} — ${origin}${reason ? `: ${reason}` : ''}`));
  await enqueue(t, row.guild_id, 'roles', { userId: row.discord_id, add: [roleKey], remove: ['candidate'] });
  await enqueue(t, row.guild_id, 'dm_failed', { userId: row.discord_id, reason: origin === 'avaliacao' ? null : reason });
}

async function reviewJustification(guildId, justificationId, accept, actorId, refusalReason = null) {
  if (!accept && !String(refusalReason || '').trim()) throw new UserError('Informe o motivo da recusa.');
  return db.tx(async (t) => {
    const ref = await t.one('SELECT convocation_id FROM justifications WHERE id=$1', [justificationId]);
    if (!ref) throw new UserError('Justificativa não encontrada.');
    const row = await lockConvocation(t, ref.convocation_id);
    if (row.guild_id !== guildId) throw new UserError('Justificativa não encontrada.');
    const j = await t.one(
      `UPDATE justifications SET status=$2, reviewed_by=$3, reviewed_at=now(), refusal_reason=$4 WHERE id=$1 AND status='PENDENTE' RETURNING *`,
      [justificationId, accept ? 'ACEITA' : 'RECUSADA', actorId, accept ? null : refusalReason.trim()]);
    if (!j) throw new UserError('Esta justificativa já foi analisada.');
    if (accept) {
      await setStatus(t, row, 'JUSTIFICADA', 'ENCERRADO');
      await audit(t, base(row, 'Justificativa aceita', actorId, row.code));
      await enqueue(t, row.guild_id, 'roles', { userId: row.discord_id, add: [], remove: ['candidate'] });
      await enqueue(t, row.guild_id, 'dm_accepted', { userId: row.discord_id });
    } else {
      await audit(t, base(row, 'Justificativa recusada', actorId, `${row.code}: ${refusalReason.trim()}`));
      await failInTx(t, row, actorId, 'justificativa recusada', refusalReason.trim(), 'failed');
    }
    await enqueue(t, row.guild_id, 'justification_card', { justificationId });
    await refresh(t, row);
    return j;
  });
}

/** Seleciona convocações abertas por usuário OU por turma. */
async function targets(guildId, { userId, groupId }) {
  if (!userId === !groupId) throw new UserError('Informe **candidato** ou **turma** (apenas um dos dois).');
  const rows = await db.many(
    `SELECT cv.id FROM convocations cv JOIN enlistments e ON e.id=cv.enlistment_id JOIN candidates c ON c.id=e.candidate_id
     WHERE e.guild_id=$1 AND cv.status IN ${OPEN} AND ($2 IS NULL OR c.discord_id=$2) AND ($3 IS NULL OR cv.group_id=$3) ORDER BY cv.id`,
    [guildId, userId || null, groupId || null]);
  if (!rows.length) throw new UserError('Nenhuma convocação ativa encontrada.');
  return rows.map((r) => r.id);
}

async function closeEmptyGroup(t, groupId) {
  const g = await t.one(
    `UPDATE convocation_groups SET status='CANCELADA', finished_at=now() WHERE id=$1 AND status='ABERTA'
     AND NOT EXISTS (SELECT 1 FROM convocations WHERE group_id=$1 AND status IN ('PENDENTE','CONFIRMADA','EM_ANALISE','JUSTIFICADA','APROVADA','REPROVADA'))
     RETURNING id`, [groupId]);
  return Boolean(g);
}

const cancelPending = (t, convocationId) => t.query(
  "UPDATE justifications SET status='CANCELADA' WHERE convocation_id=$1 AND status='PENDENTE' RETURNING id", [convocationId]);

async function reschedule(guildId, target, changes, actorId) {
  if (!changes.date && !changes.time && !changes.location) throw new UserError('Informe nova data, horário ou local.');
  const ids = await targets(guildId, target);
  return db.tx(async (t) => {
    let count = 0;
    for (const id of ids) {
      const row = await lockConvocation(t, id);
      if (!['PENDENTE', 'CONFIRMADA', 'EM_ANALISE'].includes(row.status)) continue;
      const { formatDate, formatTime } = require('../utils/time');
      const s = parseSchedule(changes.date || formatDate(row.scheduled_at), changes.time || formatTime(row.scheduled_at), changes.location || row.location);
      const g = await findOrCreateGroup(t, guildId, s);
      if (g.id === row.group_id) continue;
      await setStatus(t, row, 'PENDENTE', 'CONVOCADO');
      const cancelled = await cancelPending(t, row.id);
      const updated = await t.one(
        "UPDATE convocations SET group_id=$2, revision=revision+1, dm_status='PENDENTE' WHERE id=$1 RETURNING revision", [row.id, g.id]);
      await t.query('UPDATE convocation_groups SET draft_version = draft_version + 1 WHERE id=$1', [g.id]);
      await closeEmptyGroup(t, row.group_id);
      await audit(t, base(row, 'Alteração de data/horário/local', actorId,
        `${row.code}: ${formatDateTime(row.scheduled_at)} ${row.location} → ${formatDateTime(s.at)} ${s.location}`));
      for (const j of cancelled.rows) await enqueue(t, guildId, 'justification_card', { justificationId: j.id });
      await enqueue(t, guildId, 'dm_convocation', { convocationId: row.id, revision: updated.revision, rescheduled: true });
      await refresh(t, row);
      await enqueue(t, guildId, 'panel', { groupId: g.id });
      count += 1;
    }
    if (!count) throw new UserError('Nada foi alterado: os dados informados são iguais aos atuais.');
    return count;
  });
}

async function cancel(guildId, target, reason, actorId) {
  const ids = await targets(guildId, target);
  return db.tx(async (t) => {
    let count = 0;
    for (const id of ids) {
      const row = await lockConvocation(t, id);
      if (!['PENDENTE', 'CONFIRMADA', 'EM_ANALISE'].includes(row.status)) continue;
      await setStatus(t, row, 'CANCELADA', 'INSCRITO');
      const cancelled = await cancelPending(t, row.id);
      await closeEmptyGroup(t, row.group_id);
      await audit(t, base(row, 'Cancelamento de convocação', actorId, `${row.code}: ${reason}`));
      for (const j of cancelled.rows) await enqueue(t, guildId, 'justification_card', { justificationId: j.id });
      await enqueue(t, guildId, 'roles', { userId: row.discord_id, add: [], remove: ['candidate'] });
      await enqueue(t, guildId, 'dm_cancelled', { userId: row.discord_id, reason });
      await refresh(t, row);
      count += 1;
    }
    return count;
  });
}

async function resendDm(guildId, enlistmentId) {
  const row = await db.one(
    `SELECT cv.* FROM convocations cv JOIN enlistments e ON e.id=cv.enlistment_id WHERE e.id=$1 AND e.guild_id=$2 AND cv.status IN ${OPEN}`,
    [enlistmentId, guildId]);
  if (!row) throw new UserError('Não há convocação ativa para reenviar.');
  await enqueue(null, guildId, 'dm_convocation', { convocationId: row.id, revision: row.revision });
}

/** Aplica a regra configurada para quem não respondeu à convocação. */
async function processNoShows(guildId) {
  const rows = await db.many(
    `SELECT cv.id FROM convocations cv JOIN convocation_groups g ON g.id=cv.group_id JOIN settings s ON s.guild_id=g.guild_id
     WHERE g.guild_id=$1 AND cv.status='PENDENTE' AND cv.dm_status='ENVIADA' AND s.no_show_mode='reprovar'
       AND shift(g.scheduled_at, s.no_show_hours * 3600) < now()`, [guildId]);
  let count = 0;
  for (const { id } of rows) {
    await db.tx(async (t) => {
      const row = await lockConvocation(t, id);
      if (row.status !== 'PENDENTE') return;
      await failInTx(t, row, 'SISTEMA', 'ausência sem aviso', 'Não confirmou presença nem justificou ausência.', 'failed');
      await refresh(t, row);
      count += 1;
    });
  }
  return count;
}

module.exports = { parseSchedule, convoke, confirmPresence, assertCanJustify, justify, reviewJustification, reschedule, cancel, resendDm, processNoShows, lockConvocation, setStatus, failInTx, refresh, base, closeEmptyGroup };
