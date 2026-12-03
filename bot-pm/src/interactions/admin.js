'use strict';
/** Interações da administração. */
const { MessageFlags } = require('discord.js');
const conv = require('../services/convocation');
const evaluation = require('../services/evaluation');
const enlistment = require('../services/enlistment');
const views = require('../services/views');
const { fetchMember } = require('../services/discordSync');
const { requirePermission } = require('../utils/permissions');
const { modal } = require('../utils/ui');
const { UserError } = require('../utils/errors');
const { tick } = require('../services/worker');

const eph = { flags: MessageFlags.Ephemeral };

async function assertConvocable(i, enlistmentId) {
  const e = await enlistment.details(enlistmentId);
  if (!e || e.guild_id !== i.guildId) throw new UserError('Alistamento não encontrado.');
  if (e.status !== 'INSCRITO') throw new UserError('Este candidato já foi convocado ou o processo foi encerrado.');
  if (!(await fetchMember(i.guild, e.discord_id))) throw new UserError('O candidato não está mais no servidor.');
}

async function showEvaluation(i, groupId, page, first = false) {
  const { group, members } = await evaluation.load(i.guildId, groupId);
  await i.editReply(views.evaluationPanel(group, members, page));
  return first;
}

module.exports = {
  async conv(i, [id]) {
    await requirePermission(i, 'admin');
    await assertConvocable(i, Number(id));
    await i.showModal(views.convokeModal(id));
  },
  async convm(i, [id]) {
    await i.deferReply(eph);
    await requirePermission(i, 'admin');
    await assertConvocable(i, Number(id));
    const f = (k) => i.fields.getTextInputValue(k);
    const c = await conv.convoke(i.guildId, Number(id), { date: f('date'), time: f('time'), location: f('location'), extra: f('extra') }, i.user.id);
    await i.editReply(`✅ Convocação registrada (turma #${c.group.id}). A mensagem privada está sendo enviada; se estiver bloqueada, o cartão do candidato avisará.`);
    tick();
  },
  async resend(i, [id]) {
    await i.deferReply(eph);
    await requirePermission(i, 'admin');
    await conv.resendDm(i.guildId, Number(id));
    await i.editReply('📨 Reenvio colocado na fila.');
    tick();
  },
  async jacc(i, [id]) {
    await i.deferReply(eph);
    await requirePermission(i, 'staff');
    await conv.reviewJustification(i.guildId, Number(id), true, i.user.id);
    await i.editReply('✅ Justificativa aceita.');
    tick();
  },
  async jref(i, [id]) {
    await requirePermission(i, 'evaluator');
    await i.showModal(modal(`pm:jrefm:${id}`, 'Recusar justificativa', [{ id: 'reason', label: 'Motivo da recusa', long: true, min: 5, max: 900 }]));
  },
  async jrefm(i, [id]) {
    await i.deferReply(eph);
    await requirePermission(i, 'evaluator');
    await conv.reviewJustification(i.guildId, Number(id), false, i.user.id, i.fields.getTextInputValue('reason'));
    await i.editReply('❌ Justificativa recusada e candidato reprovado.');
    tick();
  },
  // FINALIZAR AVALIAÇÃO: abre um painel visível só para o avaliador
  async eval(i, [groupId]) {
    await i.deferReply(eph);
    await requirePermission(i, 'evaluator');
    await showEvaluation(i, Number(groupId), 0);
  },
  async evpg(i, [groupId, page]) {
    await i.deferUpdate();
    await requirePermission(i, 'evaluator');
    await showEvaluation(i, Number(groupId), Number(page));
  },
  async dec(i, [groupId, convocationId, decision, page]) {
    await i.deferUpdate();
    await requirePermission(i, 'evaluator');
    await evaluation.decide(i.guildId, Number(groupId), Number(convocationId), decision, i.user.id);
    await showEvaluation(i, Number(groupId), Number(page));
  },
  async sum(i, [groupId, page]) {
    await i.deferUpdate();
    await requirePermission(i, 'evaluator');
    const { group, members } = await evaluation.load(i.guildId, Number(groupId));
    if (!members.length || members.some((m) => !m.decision)) throw new UserError('Ainda há candidatos sem resultado.');
    await i.editReply(views.summaryPanel(group, members, Number(page)));
  },
  async fin(i, [groupId, version]) {
    await i.deferUpdate();
    await requirePermission(i, 'evaluator');
    const t = await evaluation.finalize(i.guildId, Number(groupId), Number(version), i.user.id);
    await i.editReply({ content: `🏁 Avaliação finalizada: ${t.APROVADO.length} aprovado(s), ${t.REPROVADO.length} reprovado(s), ${t.RETIRADO.length} retirado(s). Cargos e mensagens estão sendo aplicados.`, embeds: [], components: [] });
    tick();
  },
};
