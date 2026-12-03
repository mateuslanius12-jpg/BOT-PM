'use strict';
const db = require('../database');
const { audit, enqueue } = require('./audit');
const { UserError } = require('../utils/errors');
const conv = require('./convocation');

const DECISIONS = ['APROVADO', 'REPROVADO', 'RETIRADO'];
const EVALUABLE = "('PENDENTE','CONFIRMADA','EM_ANALISE')";

const members = (q, groupId) => q.many(
  `SELECT cv.id, cv.status, e.ig_name, e.ig_id, c.discord_id, d.decision
   FROM convocations cv JOIN enlistments e ON e.id=cv.enlistment_id JOIN candidates c ON c.id=e.candidate_id
   LEFT JOIN evaluation_drafts d ON d.convocation_id=cv.id
   WHERE cv.group_id=$1 AND cv.status IN ${EVALUABLE} ORDER BY cv.id`, [groupId]);

async function load(guildId, groupId) {
  const group = await db.one('SELECT * FROM convocation_groups WHERE id=$1 AND guild_id=$2', [groupId, guildId]);
  if (!group) throw new UserError('Turma não encontrada.');
  if (group.status !== 'ABERTA') throw new UserError('Esta avaliação já foi encerrada.');
  return { group, members: await members(db, groupId) };
}

async function decide(guildId, groupId, convocationId, decision, actorId) {
  if (!DECISIONS.includes(decision)) throw new UserError('Resultado inválido.');
  await db.tx(async (t) => {
    const g = await t.one("SELECT * FROM convocation_groups WHERE id=$1 AND guild_id=$2 AND status='ABERTA'", [groupId, guildId]);
    if (!g) throw new UserError('Esta avaliação já foi encerrada.');
    const m = (await members(t, groupId)).find((x) => x.id === convocationId);
    if (!m) throw new UserError('Candidato não está mais nesta turma.');
    if (m.status === 'EM_ANALISE' && decision !== 'RETIRADO') throw new UserError('Há justificativa pendente: analise-a antes ou retire o candidato desta avaliação.');
    await t.query(
      `INSERT INTO evaluation_drafts (convocation_id, decision, decided_by) VALUES ($1,$2,$3)
       ON CONFLICT (convocation_id) DO UPDATE SET decision=$2, decided_by=$3, decided_at=now()`, [convocationId, decision, actorId]);
    await t.query('UPDATE convocation_groups SET draft_version=draft_version+1 WHERE id=$1', [groupId]);
  });
}

/** Confirma todos os resultados em uma única transação. version impede confirmar um resumo desatualizado. */
async function finalize(guildId, groupId, version, actorId) {
  return db.tx(async (t) => {
    const g = await t.one('SELECT * FROM convocation_groups WHERE id=$1 AND guild_id=$2', [groupId, guildId]);
    if (!g || g.status !== 'ABERTA') throw new UserError('Esta avaliação já foi finalizada.');
    if (g.draft_version !== version) throw new UserError('A turma mudou depois do resumo. Revise e confirme novamente.');
    const list = await members(t, groupId);
    if (!list.length) throw new UserError('Não há candidatos para avaliar.');
    const pending = list.filter((m) => !m.decision);
    if (pending.length) throw new UserError(`Faltam resultados para ${pending.length} candidato(s).`);
    const totals = { APROVADO: [], REPROVADO: [], RETIRADO: [] };
    for (const m of list) {
      const row = await conv.lockConvocation(t, m.id);
      const cancelled = await t.query("UPDATE justifications SET status='CANCELADA' WHERE convocation_id=$1 AND status='PENDENTE' RETURNING id", [row.id]);
      for (const j of cancelled.rows) await enqueue(t, guildId, 'justification_card', { justificationId: j.id });
      if (m.decision === 'REPROVADO') {
        await conv.failInTx(t, row, actorId, 'avaliacao', null, 'civil');
      } else if (m.decision === 'APROVADO') {
        await conv.setStatus(t, row, 'APROVADA', 'APROVADO');
        await t.query("INSERT INTO evaluations (convocation_id, result, evaluated_by, origin) VALUES ($1,'APROVADO',$2,'avaliacao')", [row.id, actorId]);
        await audit(t, conv.base(row, 'Aprovação', actorId, row.code));
        await enqueue(t, guildId, 'roles', { userId: row.discord_id, add: ['recruit'], remove: ['candidate', 'civil', 'failed'] });
        await enqueue(t, guildId, 'dm_approved', { userId: row.discord_id });
      } else {
        await conv.setStatus(t, row, 'RETIRADA', 'INSCRITO');
        await t.query("INSERT INTO evaluations (convocation_id, result, evaluated_by, origin) VALUES ($1,'RETIRADO',$2,'avaliacao')", [row.id, actorId]);
        await audit(t, conv.base(row, 'Retirado da avaliação', actorId, `${row.code}: voltou para a fila de convocação`));
        await enqueue(t, guildId, 'roles', { userId: row.discord_id, add: [], remove: ['candidate'] });
        await enqueue(t, guildId, 'dm_cancelled', { userId: row.discord_id, reason: 'Você foi retirado desta avaliação e aguardará nova convocação.' });
      }
      await enqueue(t, guildId, 'card', { enlistmentId: row.enlistment_id });
      totals[m.decision].push(m);
    }
    await t.query("UPDATE convocation_groups SET status='FINALIZADA', finished_at=now() WHERE id=$1", [groupId]);
    await audit(t, { guildId, event: 'Avaliação finalizada', actorId, details: `Turma #${groupId}: ${totals.APROVADO.length} aprovado(s), ${totals.REPROVADO.length} reprovado(s), ${totals.RETIRADO.length} retirado(s)` });
    await enqueue(t, guildId, 'panel', { groupId });
    await enqueue(t, guildId, 'results', { groupId });
    return totals;
  });
}

module.exports = { load, decide, finalize };
