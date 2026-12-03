'use strict';
const { Events, REST, Routes, MessageFlags } = require('discord.js');
const config = require('../config');
const commands = require('../commands');
const handle = require('../handlers/interactionHandler');
const settings = require('../services/settings');
const worker = require('../services/worker');
const backup = require('../services/backup');
const migrate = require('../database/migrate');
const enlistment = require('../services/enlistment');
const { audit, enqueue } = require('../services/audit');

let ready = false; // só atende interações depois de restaurar os dados

async function onReady(client) {
  console.log(`[discord] conectado como ${client.user.tag}`);
  const guild = await client.guilds.fetch(config.guildId);
  await guild.roles.fetch();
  const me = await guild.members.fetchMe();
  const data = await guild.channels.fetch(config.dataChannelId);
  if (!data?.isTextBased()) throw new Error('DATA_CHANNEL_ID não é um canal de texto deste servidor.');
  if (data.permissionsFor(guild.roles.everyone).has('ViewChannel')) throw new Error('O canal de dados precisa ser PRIVADO (@everyone não pode ver).');
  if (!data.permissionsFor(me).has(['ViewChannel', 'SendMessages', 'AttachFiles', 'ReadMessageHistory'])) {
    throw new Error('O bot precisa de Ver canal, Enviar mensagens, Anexar arquivos e Ler histórico no canal de dados.');
  }
  const found = await backup.restore(data, client.user.id, {
    onRetire: () => { console.warn('[dados] outra instância assumiu; desconectando esta.'); client.destroy(); },
  });
  console.log(found ? '[dados] restaurados do Discord' : '[dados] nenhum backup encontrado; começando vazio');
  await migrate();
  await settings.ensureGuild(guild.id, guild.name);
  await backup.save(true); // marca esta instância como a atual
  backup.start();
  ready = true;
  await new REST().setToken(config.token).put(Routes.applicationGuildCommands(config.clientId, guild.id), { body: commands.map((c) => c.data.toJSON()) });
  console.log(`[discord] ${commands.length} comandos registrados`);
  const s = await settings.get(guild.id);
  if (settings.missing(s).length) {
    const text = '👮 O bot de alistamento precisa ser configurado. Use **/configurar canais** e **/configurar cargos**.';
    console.warn('[config] incompleta: execute /configurar');
    try {
      if (guild.systemChannel) await guild.systemChannel.send(text);
      else await (await guild.fetchOwner()).send(text);
    } catch (e) { console.warn('[config] não foi possível avisar:', e.message); }
  } else {
    await worker.recover(guild.id);
  }
  worker.start(guild);
}

function register(client) {
  client.once(Events.ClientReady, (c) => onReady(c).catch((e) => { console.error('[inicialização]', e); process.exit(1); }));
  client.on(Events.InteractionCreate, (i) => {
    if (!ready) {
      if (i.isRepliable()) i.reply({ content: '⏳ O bot está iniciando. Tente em alguns segundos.', flags: MessageFlags.Ephemeral }).catch(() => {});
      return;
    }
    handle(i).catch((e) => console.error('[interação]', e));
  });
  client.on(Events.GuildMemberRemove, async (member) => {
    if (!ready || member.guild.id !== config.guildId) return;
    try {
      const e = await enlistment.activeByUser(member.guild.id, member.id);
      if (!e) return;
      await audit(null, { guildId: member.guild.id, event: 'Candidato saiu do servidor', actorId: 'SISTEMA', targetId: member.id, candidateId: e.candidate_id, enlistmentId: e.id, details: e.code });
      await enqueue(null, member.guild.id, 'card', { enlistmentId: e.id });
    } catch (err) { console.error('[saída]', err.message); }
  });
  client.on(Events.Error, (e) => console.error('[discord]', e.message));
  client.on(Events.ShardDisconnect, () => console.warn('[discord] desconectado'));
  client.on(Events.ShardReconnecting, () => console.warn('[discord] reconectando...'));
  client.on(Events.ShardResume, () => console.log('[discord] conexão retomada'));
  // sessão invalidada não se recupera sozinha: reinicia o processo (o Render sobe de novo)
  client.on(Events.Invalidated, () => process.exit(1));
}

module.exports = register;
