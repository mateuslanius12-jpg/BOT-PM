'use strict';
/** Tudo que o bot precisa refletir no Discord (executado pela fila). */
const db = require('../database');
const views = require('./views');
const settings = require('./settings');
const enlistment = require('./enlistment');
const { audit, enqueue } = require('./audit');
const { withLock } = require('../utils/lock');
const { embed } = require('../utils/ui');
const { clean, chunkLines } = require('../utils/text');
const { formatDateTime } = require('../utils/time');

const NO_MENTIONS = { parse: [] };
const isCode = (e, ...codes) => codes.includes(Number(e?.code));

async function textChannel(guild, id) {
  if (!id) throw new Error('Canal não configurado (use /configurar canais).');
  const channel = await guild.channels.fetch(id);
  if (!channel?.isTextBased()) throw new Error(`Canal ${id} inválido.`);
  return channel;
}

/** Edita a mensagem salva; se tiver sido apagada, publica outra. */
async function upsert(guild, channelId, messageId, fallbackChannelId, payload) {
  const body = { ...payload, allowedMentions: NO_MENTIONS };
  if (channelId && messageId) {
    try {
      const channel = await textChannel(guild, channelId);
      const message = await channel.messages.fetch(messageId);
      await message.edit(body);
      return { channelId, messageId };
    } catch (e) {
      if (!isCode(e, 10008, 10003)) throw e; // mensagem ou canal inexistente
    }
  }
  const channel = await textChannel(guild, fallbackChannelId);
  const message = await channel.send(body);
  return { channelId: channel.id, messageId: message.id };
}

const syncCard = (guild, enlistmentId) => withLock(`card:${enlistmentId}`, async () => {
  const e = await enlistment.details(enlistmentId);
  if (!e) return;
  const s = await settings.get(guild.id);
  const r = await upsert(guild, e.card_channel_id, e.card_message_id, s.candidates_channel_id, views.candidateCard(e));
  await db.query('UPDATE enlistments SET card_channel_id=$2, card_message_id=$3 WHERE id=$1', [e.id, r.channelId, r.messageId]);
});

const syncJustification = (guild, id) => withLock(`just:${id}`, async () => {
  const j = await db.one(
    `SELECT j.*, e.ig_name, e.ig_id, c.discord_id, g.scheduled_at, g.location FROM justifications j
     JOIN convocations cv ON cv.id=j.convocation_id JOIN enlistments e ON e.id=cv.enlistment_id
     JOIN candidates c ON c.id=e.candidate_id JOIN convocation_groups g ON g.id=cv.group_id WHERE j.id=$1`, [id]);
  if (!j) return;
  const s = await settings.get(guild.id);
  const r = await upsert(guild, j.card_channel_id, j.card_message_id, s.candidates_channel_id, views.justificationCard(j));
  await db.query('UPDATE justifications SET card_channel_id=$2, card_message_id=$3 WHERE id=$1', [id, r.channelId, r.messageId]);
});

const panelMembers = (groupId) => db.many(
  `SELECT cv.id, cv.status, e.ig_name, e.ig_id,
     (SELECT reason FROM justifications WHERE convocation_id=cv.id ORDER BY id DESC LIMIT 1) AS reason,
     EXISTS (SELECT 1 FROM attendances a WHERE a.convocation_id=cv.id AND a.revision=cv.revision) AS attended
   FROM convocations cv JOIN enlistments e ON e.id=cv.enlistment_id
   WHERE cv.group_id=$1 ORDER BY cv.id`, [groupId]);

const syncPanel = (guild, groupId) => withLock(`panel:${groupId}`, async () => {
  const group = await db.one('SELECT * FROM convocation_groups WHERE id=$1', [groupId]);
  if (!group) return;
  const list = await panelMembers(groupId);
  const ids = JSON.parse(group.panel_message_ids || '[]');
  // o painel nasce com a primeira presença confirmada
  if (!ids.length && !list.some((m) => m.attended && m.status === 'CONFIRMADA')) return;
  const s = await settings.get(guild.id);
  const pages = views.groupPanel(group, list);
  let channelId = group.panel_channel_id;
  const save = () => db.query('UPDATE convocation_groups SET panel_channel_id=$2, panel_message_ids=$3 WHERE id=$1', [groupId, channelId, JSON.stringify(ids)]);
  for (let i = 0; i < pages.length; i += 1) {
    const r = await upsert(guild, channelId, ids[i], i === 0 ? s.convocations_channel_id : channelId, pages[i]);
    channelId = r.channelId;
    ids[i] = r.messageId;
    await save(); // salva a cada página para não duplicar se algo falhar no meio
  }
  while (ids.length > pages.length) {
    const extra = ids.pop();
    try { await (await (await textChannel(guild, channelId)).messages.fetch(extra)).delete(); } catch (e) { if (!isCode(e, 10008)) throw e; }
    await save();
  }
});

async function fetchMember(guild, userId) {
  try { return await guild.members.fetch({ user: userId, force: true }); } catch (e) { if (isCode(e, 10007, 10013)) return null; throw e; }
}

/** Motivo pelo qual o bot não pode gerenciar o cargo, ou null se puder. */
function roleProblem(guild, role) {
  const me = guild.members.me;
  if (!role) return 'cargo não existe';
  if (role.id === guild.id || role.managed) return 'cargo não pode ser atribuído';
  if (!me.permissions.has('ManageRoles')) return 'o bot não tem a permissão Gerenciar Cargos';
  if (me.roles.highest.comparePositionTo(role) <= 0) return 'o cargo está acima (ou no mesmo nível) do cargo do bot';
  return null;
}

async function applyRoles(guild, { userId, add, remove }) {
  const s = await settings.get(guild.id);
  const resolve = (k) => (k === 'failed' ? s.failed_role_id || s.civil_role_id : s[`${k}_role_id`]);
  const member = await fetchMember(guild, userId);
  if (!member) {
    await audit(null, { guildId: guild.id, event: 'Erro: candidato fora do servidor', actorId: 'SISTEMA', targetId: userId, details: 'Cargos não alterados.' });
    return;
  }
  const toAdd = [...new Set(add.map(resolve).filter(Boolean))];
  const toRemove = [...new Set(remove.map(resolve).filter(Boolean))].filter((id) => !toAdd.includes(id) && member.roles.cache.has(id));
  const changes = [];
  for (const [id, op] of [...toRemove.map((id) => [id, 'remove']), ...toAdd.filter((id) => !member.roles.cache.has(id)).map((id) => [id, 'add'])]) {
    const problem = roleProblem(guild, guild.roles.cache.get(id));
    if (problem) throw new Error(`Cargo ${id}: ${problem}.`);
    await member.roles[op](id, 'Processo de alistamento PM');
    changes.push(`${op === 'add' ? '+' : '-'}<@&${id}>`);
  }
  if (changes.length) await audit(null, { guildId: guild.id, event: 'Alteração de cargos', actorId: 'SISTEMA', targetId: userId, details: changes.join(' ') });
}

/** Envia DM; retorna false quando o usuário bloqueia mensagens ou saiu do servidor. */
async function sendDm(guild, userId, payload, what) {
  const member = await fetchMember(guild, userId);
  try {
    if (!member) throw Object.assign(new Error('fora do servidor'), { code: 50007 });
    await member.send(payload);
    return true;
  } catch (e) {
    if (!isCode(e, 50007, 50278)) throw e;
    await audit(null, { guildId: guild.id, event: 'Erro: mensagem privada não entregue', actorId: 'SISTEMA', targetId: userId, details: `${what}: DMs bloqueadas ou usuário fora do servidor.` });
    return false;
  }
}

async function dmConvocation(guild, { convocationId, revision, rescheduled }) {
  const c = await db.one(
    `SELECT cv.*, e.ig_name, e.ig_id, c.discord_id, g.scheduled_at, g.location FROM convocations cv
     JOIN enlistments e ON e.id=cv.enlistment_id JOIN candidates c ON c.id=e.candidate_id
     JOIN convocation_groups g ON g.id=cv.group_id WHERE cv.id=$1`, [convocationId]);
  if (!c || c.revision !== revision || !['PENDENTE', 'CONFIRMADA', 'EM_ANALISE'].includes(c.status)) return;
  const ok = await sendDm(guild, c.discord_id, views.convocationDm(c, rescheduled), 'Convocação');
  await db.query('UPDATE convocations SET dm_status=$2 WHERE id=$1', [convocationId, ok ? 'ENVIADA' : 'BLOQUEADA']);
  await enqueue(null, guild.id, 'card', { enlistmentId: c.enlistment_id });
}

async function postResults(guild, { groupId }) {
  const group = await db.one('SELECT * FROM convocation_groups WHERE id=$1', [groupId]);
  const rows = await db.many(
    `SELECT ev.result, ev.evaluated_by, e.ig_name, e.ig_id FROM evaluations ev JOIN convocations cv ON cv.id=ev.convocation_id
     JOIN enlistments e ON e.id=cv.enlistment_id WHERE cv.group_id=$1 AND ev.origin='avaliacao' ORDER BY ev.result, ev.id`, [groupId]);
  if (!rows.length) return;
  const s = await settings.get(guild.id);
  const channel = await textChannel(guild, s.results_channel_id);
  const pages = chunkLines(rows.map((r) => `${r.result} | ${clean(r.ig_id)} | ${clean(r.ig_name)}`));
  for (const page of pages) {
    await channel.send({ embeds: [embed(`🏁 RESULTADOS — TURMA #${groupId}`, `${formatDateTime(group.scheduled_at)} — ${clean(group.location)}\nAvaliador: <@${rows[0].evaluated_by}>\n\n${page}`)], allowedMentions: NO_MENTIONS });
  }
}

const HANDLERS = {
  card: (g, p) => syncCard(g, p.enlistmentId),
  panel: (g, p) => syncPanel(g, p.groupId),
  justification_card: (g, p) => syncJustification(g, p.justificationId),
  roles: applyRoles,
  dm_convocation: dmConvocation,
  dm_approved: (g, p) => sendDm(g, p.userId, views.dm.approved(), 'Aprovação'),
  dm_failed: (g, p) => sendDm(g, p.userId, views.dm.failed(p.reason), 'Reprovação'),
  dm_accepted: (g, p) => sendDm(g, p.userId, views.dm.accepted(), 'Justificativa aceita'),
  dm_cancelled: (g, p) => sendDm(g, p.userId, views.dm.cancelled(p.reason), 'Cancelamento'),
  results: postResults,
};

module.exports = { HANDLERS, upsert, fetchMember, roleProblem, textChannel, syncPanel };
