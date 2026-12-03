'use strict';
const { COLORS, embed, button, row, modal } = require('../utils/ui');
const { clean, cut, chunkLines, STATUS } = require('../utils/text');
const { formatDate, formatTime, formatDateTime } = require('../utils/time');

const enlistPanel = () => ({
  embeds: [embed('🚔 ALISTAMENTO — POLÍCIA MILITAR',
    'Estão **abertas as inscrições** para novos integrantes da Polícia Militar.\n\nClique em **ALISTAR-SE** e preencha o formulário com seu nome e ID in-game. Depois, aguarde a convocação.')],
  components: [row(button('pm:enlist', 'ALISTAR-SE', 'primary'))],
});

const enlistModal = () => modal('pm:enlistm', 'Alistamento — Polícia Militar', [
  { id: 'name', label: 'Nome in-game', min: 2, max: 50 },
  { id: 'igid', label: 'ID in-game', max: 20 },
]);

const convokeModal = (enlistmentId) => modal(`pm:convm:${enlistmentId}`, 'Convocar candidato', [
  { id: 'date', label: 'Data (DD/MM/AAAA)', max: 10 },
  { id: 'time', label: 'Horário (HH:MM)', max: 5 },
  { id: 'location', label: 'Local fora do game', max: 100 },
  { id: 'extra', label: 'Informações adicionais (opcional)', long: true, required: false, max: 600 },
]);

function candidateCard(e) {
  const lines = [
    `**Nome in-game:** ${clean(e.ig_name)}`,
    `**ID in-game:** ${clean(e.ig_id)}`,
    `**Usuário:** <@${e.discord_id}>`,
    `**ID do Discord:** \`${e.discord_id}\``,
    `**Inscrição:** ${formatDateTime(e.created_at)}`,
    `**Status:** ${STATUS[e.status]}`,
  ];
  const open = ['CONVOCADO', 'PRESENCA_CONFIRMADA', 'AGUARDANDO_ANALISE'].includes(e.status);
  if (e.scheduled_at && e.status !== 'INSCRITO') {
    lines.push('', `**Convocação:** ${formatDateTime(e.scheduled_at)} — ${clean(e.location)} (turma #${e.group_id})`, `**Convocado por:** <@${e.convoked_by}>`);
    if (open && e.dm_status === 'BLOQUEADA') lines.push('⚠️ **Mensagem privada bloqueada.** Peça ao candidato para liberar as DMs e reenvie.');
  }
  const buttons = [];
  if (e.status === 'INSCRITO') buttons.push(button(`pm:conv:${e.id}`, 'CONVOCAR CANDIDATO', 'primary'));
  if (open) buttons.push(button(`pm:resend:${e.id}`, 'REENVIAR CONVOCAÇÃO', 'secondary'));
  const color = e.status === 'APROVADO' ? COLORS.green : e.status === 'REPROVADO' ? COLORS.red : COLORS.blue;
  return { embeds: [embed(`Candidato ${e.code}`, lines.join('\n'), color)], components: buttons.length ? [row(...buttons)] : [] };
}

function convocationDm(c, rescheduled) {
  const lines = [
    rescheduled ? '🔁 **Sua convocação foi reagendada. Responda novamente.**\n' : '',
    'Parabéns! Você foi convocado para participar do processo seletivo da Polícia Militar.',
    '', '**INFORMAÇÕES DA CONVOCAÇÃO**', '',
    `Nome: ${clean(c.ig_name)}`, `ID: ${clean(c.ig_id)}`, `Data: ${formatDate(c.scheduled_at)}`,
    `Horário: ${formatTime(c.scheduled_at)}`, `Local: ${clean(c.location)}`,
    c.extra ? `Informações adicionais: ${clean(c.extra)}` : null,
    '', 'Você deverá comparecer no dia e horário informados para realizar o teste físico e participar do edital.',
    '', '**ATENÇÃO:**', '',
    'Caso não consiga comparecer, deverá informar a administração com pelo menos 24 horas de antecedência.',
    '', 'A ausência sem justificativa aceita poderá resultar em reprovação automática.',
  ].filter((l) => l !== null);
  return {
    embeds: [embed('🚔 CONVOCAÇÃO — POLÍCIA MILITAR', lines.join('\n').trim())],
    components: [row(
      button(`pm:pres:${c.id}:${c.revision}`, '✅ MARCAR PRESENÇA', 'success'),
      button(`pm:abs:${c.id}:${c.revision}`, '❌ NÃO CONSEGUIREI IR', 'danger'))],
  };
}

function justificationCard(j) {
  const state = { PENDENTE: '⏳ AGUARDANDO ANÁLISE', ACEITA: '✅ ACEITA', RECUSADA: '❌ RECUSADA', CANCELADA: '🚫 SEM EFEITO' }[j.status];
  const lines = [
    `**Candidato:** ${clean(j.ig_name)} (ID ${clean(j.ig_id)}) — <@${j.discord_id}>`,
    `**Convocação:** ${formatDateTime(j.scheduled_at)} — ${clean(j.location)}`,
    `**Enviada em:** ${formatDateTime(j.requested_at)}${j.late ? ' ⚠️ **fora do prazo de 24h**' : ''}`,
    `**Motivo:** ${cut(clean(j.reason), 1800)}`,
    `**Situação:** ${state}`,
  ];
  if (j.reviewed_by) lines.push(`**Analisada por:** <@${j.reviewed_by}> em ${formatDateTime(j.reviewed_at)}`);
  if (j.refusal_reason) lines.push(`**Motivo da recusa:** ${cut(clean(j.refusal_reason), 900)}`);
  return {
    embeds: [embed('📄 JUSTIFICATIVA DE AUSÊNCIA', lines.join('\n'), COLORS.yellow)],
    components: j.status === 'PENDENTE' ? [row(
      button(`pm:jacc:${j.id}`, '✅ ACEITAR JUSTIFICATIVA', 'success'),
      button(`pm:jref:${j.id}`, '❌ RECUSAR JUSTIFICATIVA', 'danger'))] : [],
  };
}

/** Painel coletivo: devolve uma ou mais mensagens, conforme o tamanho da lista. */
function groupPanel(group, list) {
  const mark = { CONFIRMADA: '✅ MARCOU PRESENÇA', APROVADA: '🎖️ APROVADO', REPROVADA: '❌ REPROVADO' };
  const present = list.filter((m) => m.attended && mark[m.status]);
  const absent = list.filter((m) => ['EM_ANALISE', 'JUSTIFICADA'].includes(m.status));
  const lines = [
    `**DATA:** ${formatDate(group.scheduled_at)}`, `**HORÁRIO:** ${formatTime(group.scheduled_at)}`, `**LOCAL:** ${clean(group.location)}`,
    '', '**CANDIDATOS CONFIRMADOS**', 'ID | NOME | STATUS',
    ...(present.length ? present.map((m) => `${clean(m.ig_id)} | ${clean(m.ig_name)} | ${mark[m.status]}`) : ['—']),
    '', '**CANDIDATOS COM AUSÊNCIA JUSTIFICADA**', 'ID | NOME | MOTIVO',
    ...(absent.length ? absent.map((m) => `${clean(m.ig_id)} | ${clean(m.ig_name)} | ${cut(clean(m.reason), 200)}${m.status === 'EM_ANALISE' ? ' *(em análise)*' : ''}`) : ['—']),
  ];
  if (group.status !== 'ABERTA') lines.push('', group.status === 'FINALIZADA' ? '🏁 **AVALIAÇÃO FINALIZADA**' : '🚫 **CONVOCAÇÃO CANCELADA/REAGENDADA**');
  const pages = chunkLines(lines);
  return pages.map((text, i) => ({
    embeds: [embed(`🚔 BATALHÃO DA POLÍCIA MILITAR${i ? ' (continuação)' : ''}`, text)
      .setFooter({ text: `Turma #${group.id} • Página ${i + 1}/${pages.length}` })],
    components: i === 0 && group.status === 'ABERTA' ? [row(button(`pm:eval:${group.id}`, 'FINALIZAR AVALIAÇÃO', 'primary'))] : [],
  }));
}

const DECISION = { APROVADO: '✅ Aprovado', REPROVADO: '❌ Reprovado', RETIRADO: '➖ Retirado' };
const SITUATION = { PENDENTE: 'sem resposta', CONFIRMADA: 'confirmou presença', EM_ANALISE: '⚠️ justificativa pendente' };
const PER_PAGE = 4; // 4 candidatos + 1 linha de navegação = limite de 5 linhas do Discord

function evaluationPanel(group, members, page = 0) {
  const pages = Math.max(1, Math.ceil(members.length / PER_PAGE));
  const p = Math.min(Math.max(page, 0), pages - 1);
  const slice = members.slice(p * PER_PAGE, p * PER_PAGE + PER_PAGE);
  const pending = members.filter((m) => !m.decision).length;
  const lines = slice.map((m, i) => `**${p * PER_PAGE + i + 1}.** ${clean(m.ig_id)} | ${clean(m.ig_name)} — ${SITUATION[m.status]}\nResultado: ${DECISION[m.decision] || '— não definido'}`);
  const rows = slice.map((m, i) => {
    const id = (d) => `pm:dec:${group.id}:${m.id}:${d}:${p}`;
    const n = p * PER_PAGE + i + 1;
    const blocked = m.status === 'EM_ANALISE';
    return row(
      button(id('APROVADO'), `${n} ✅ APROVADO`, m.decision === 'APROVADO' ? 'success' : 'secondary', blocked),
      button(id('REPROVADO'), `${n} ❌ REPROVADO`, m.decision === 'REPROVADO' ? 'danger' : 'secondary', blocked),
      button(id('RETIRADO'), `${n} ➖ RETIRAR`, m.decision === 'RETIRADO' ? 'primary' : 'secondary'));
  });
  rows.push(row(
    button(`pm:evpg:${group.id}:${p - 1}`, '◀', 'secondary', p === 0),
    button(`pm:evpg:${group.id}:${p + 1}`, '▶', 'secondary', p >= pages - 1),
    button(`pm:sum:${group.id}:0`, pending ? `Faltam ${pending}` : 'CONFIRMAR RESULTADOS', 'success', pending > 0 || !members.length)));
  return {
    content: '',
    embeds: [embed(`📋 AVALIAÇÃO — TURMA #${group.id}`, lines.join('\n\n') || 'Nenhum candidato para avaliar.').setFooter({ text: `Página ${p + 1}/${pages}` })],
    components: rows,
  };
}

function summaryPanel(group, members, page = 0) {
  const pages = chunkLines(members.map((m) => `${DECISION[m.decision]} — ${clean(m.ig_id)} | ${clean(m.ig_name)}`));
  const p = Math.min(Math.max(page, 0), pages.length - 1);
  const count = (d) => members.filter((m) => m.decision === d).length;
  return {
    embeds: [embed('🔎 RESUMO — CONFIRA ANTES DE CONFIRMAR',
      `Aprovados: **${count('APROVADO')}** • Reprovados: **${count('REPROVADO')}** • Retirados: **${count('RETIRADO')}**\n\n${pages[p]}`, COLORS.yellow)
      .setFooter({ text: `Página ${p + 1}/${pages.length}` })],
    components: [row(
      button(`pm:sum:${group.id}:${p - 1}`, '◀', 'secondary', p === 0),
      button(`pm:sum:${group.id}:${p + 1}`, '▶', 'secondary', p >= pages.length - 1),
      button(`pm:evpg:${group.id}:0`, 'VOLTAR', 'secondary'),
      button(`pm:fin:${group.id}:${group.draft_version}`, 'CONFIRMAR RESULTADOS', 'success'))],
  };
}

const dm = {
  approved: () => ({ embeds: [embed('🚔 PARABÉNS! VOCÊ FOI APROVADO!', 'Você concluiu com sucesso o processo seletivo da Polícia Militar.\n\nSua aprovação foi confirmada pela administração.\n\nVocê já está autorizado a iniciar suas atividades como recruta.\n\nSeja bem-vindo à Polícia Militar!', COLORS.green)] }),
  failed: (reason) => ({ embeds: [embed('🚔 RESULTADO DO PROCESSO SELETIVO', `Infelizmente, você não foi aprovado no processo seletivo da Polícia Militar.\n\n${reason ? `**Motivo:** ${cut(clean(reason), 1500)}\n\n` : ''}Agradecemos sua participação.\n\nVocê poderá realizar um novo alistamento após o prazo de 7 dias.`, COLORS.red)] }),
  accepted: () => ({ embeds: [embed('✅ JUSTIFICATIVA ACEITA', 'Sua justificativa foi aceita e a convocação foi encerrada, sem reprovação por ausência.\n\nPara continuar no processo, realize um **novo alistamento**.', COLORS.green)] }),
  cancelled: (reason) => ({ embeds: [embed('🚫 CONVOCAÇÃO CANCELADA', `Sua convocação foi cancelada.\n\n**Motivo:** ${cut(clean(reason), 1500)}\n\nSeu alistamento continua ativo; aguarde nova convocação.`, COLORS.gray)] }),
};

module.exports = { enlistPanel, enlistModal, convokeModal, candidateCard, convocationDm, justificationCard, groupPanel, evaluationPanel, summaryPanel, dm };
