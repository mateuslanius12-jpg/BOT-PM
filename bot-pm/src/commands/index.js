'use strict';
const { SlashCommandBuilder, PermissionFlagsBits, ChannelType, MessageFlags } = require('discord.js');
const db = require('../database');
const settings = require('../services/settings');
const enlistment = require('../services/enlistment');
const conv = require('../services/convocation');
const views = require('../services/views');
const { upsert, fetchMember, roleProblem, textChannel } = require('../services/discordSync');
const { requirePermission } = require('../utils/permissions');
const { embed } = require('../utils/ui');
const { clean, cut, chunkLines, STATUS } = require('../utils/text');
const { formatDateTime, formatRemaining } = require('../utils/time');
const { UserError } = require('../utils/errors');
const { audit } = require('../services/audit');
const { tick, recover } = require('../services/worker');

const eph = { flags: MessageFlags.Ephemeral };
const CHANNEL_OPTS = { alistamento: 'enlist_channel_id', candidatos: 'candidates_channel_id', convocacoes: 'convocations_channel_id', resultados: 'results_channel_id', logs: 'logs_channel_id' };
const ROLE_OPTS = { candidato: 'candidate_role_id', recruta: 'recruit_role_id', civil: 'civil_role_id', reprovado: 'failed_role_id', administrativo: 'admin_role_id', avaliador: 'evaluator_role_id' };
const MANAGED = ['candidato', 'recruta', 'civil', 'reprovado'];

const reply = (i, title, lines) => {
  const pages = chunkLines(lines.length ? lines : ['Nada encontrado.']);
  const more = pages.length > 1 ? '\n\n*Lista cortada: refine a consulta.*' : '';
  return i.editReply({ embeds: [embed(title, pages[0] + more)], allowedMentions: { parse: [] } });
};
const cmd = (name, description) => new SlashCommandBuilder().setName(name).setDescription(description).setDMPermission(false);

const configure = cmd('configurar', 'Configurar canais e cargos').setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
  .addSubcommand((s) => {
    s.setName('canais').setDescription('Definir canais');
    for (const n of Object.keys(CHANNEL_OPTS)) s.addChannelOption((o) => o.setName(n).setDescription(`Canal de ${n}`).addChannelTypes(ChannelType.GuildText));
    return s;
  })
  .addSubcommand((s) => {
    s.setName('cargos').setDescription('Definir cargos (aceita colar o ID)');
    for (const n of Object.keys(ROLE_OPTS)) s.addRoleOption((o) => o.setName(n).setDescription(`Cargo ${n}`));
    return s;
  })
  .addSubcommand((s) => s.setName('regras').setDescription('Regra para ausência sem aviso')
    .addStringOption((o) => o.setName('ausencia').setDescription('O que fazer com quem não responde').addChoices({ name: 'Decisão manual na avaliação', value: 'manual' }, { name: 'Reprovar automaticamente', value: 'reprovar' }))
    .addIntegerOption((o) => o.setName('tolerancia_horas').setDescription('Horas após o horário marcado').setMinValue(0).setMaxValue(168)))
  .addSubcommand((s) => s.setName('ver').setDescription('Ver a configuração atual'));

const withTarget = (b) => b
  .addUserOption((o) => o.setName('candidato').setDescription('Um candidato específico'))
  .addIntegerOption((o) => o.setName('turma').setDescription('Número da turma inteira').setMinValue(1));
const target = (i) => ({ userId: i.options.getUser('candidato')?.id, groupId: i.options.getInteger('turma') });

const commands = [
  {
    data: configure,
    async run(i) {
      await i.deferReply(eph);
      await requirePermission(i, 'config');
      await settings.ensureGuild(i.guildId, i.guild.name);
      const sub = i.options.getSubcommand();
      const values = {};
      if (sub === 'canais') {
        for (const [opt, col] of Object.entries(CHANNEL_OPTS)) {
          const ch = i.options.getChannel(opt);
          if (!ch) continue;
          const real = await textChannel(i.guild, ch.id);
          const perms = real.permissionsFor(i.guild.members.me);
          if (!perms?.has(['ViewChannel', 'SendMessages', 'EmbedLinks', 'ReadMessageHistory'])) throw new UserError(`Faltam permissões em <#${ch.id}>: Ver canal, Enviar mensagens, Inserir links e Ler histórico.`);
          values[col] = ch.id;
        }
      } else if (sub === 'cargos') {
        for (const [opt, col] of Object.entries(ROLE_OPTS)) {
          const role = i.options.getRole(opt);
          if (!role) continue;
          if (role.id === i.guildId) throw new UserError('Não use @everyone.');
          if (MANAGED.includes(opt)) {
            const problem = roleProblem(i.guild, i.guild.roles.cache.get(role.id));
            if (problem) throw new UserError(`Cargo <@&${role.id}>: ${problem}.`);
          }
          values[col] = role.id;
        }
        const merged = { ...(await settings.get(i.guildId)), ...values };
        if (merged.candidate_role_id && [merged.recruit_role_id, merged.civil_role_id, merged.failed_role_id].includes(merged.candidate_role_id)) throw new UserError('O cargo Candidato precisa ser diferente dos cargos Recruta, Civil e Reprovado.');
      } else if (sub === 'regras') {
        values.no_show_mode = i.options.getString('ausencia');
        values.no_show_hours = i.options.getInteger('tolerancia_horas');
      }
      if (sub !== 'ver') {
        await settings.update(i.guildId, values, i.user.id);
        if (sub === 'canais') await recover(i.guildId);
        tick();
      }
      const s = await settings.get(i.guildId);
      const show = (map, prefix) => Object.entries(map).map(([k, label]) => `${label}: ${s[k] ? `<${prefix}${s[k]}> (\`${s[k]}\`)` : '❌ não definido'}`);
      const missing = settings.missing(s);
      await reply(i, '⚙️ Configuração', [...show(settings.CHANNELS, '#'), '', ...show(settings.ROLES, '@&'), '',
        `Ausência sem aviso: **${s.no_show_mode}** (tolerância ${s.no_show_hours}h)`, '', missing.length ? `⚠️ Faltam ${missing.length} item(ns).` : '✅ Configuração completa. Use /alistamento.']);
    },
  },
  {
    data: cmd('alistamento', 'Publicar o painel de alistamento'),
    async run(i) {
      await i.deferReply(eph);
      await requirePermission(i, 'config').catch(() => requirePermission(i, 'admin'));
      const s = await settings.requireConfigured(i.guildId);
      const same = s.panel_channel_id === s.enlist_channel_id;
      const r = await upsert(i.guild, same ? s.panel_channel_id : null, same ? s.panel_message_id : null, s.enlist_channel_id, views.enlistPanel());
      await settings.update(i.guildId, { panel_channel_id: r.channelId, panel_message_id: r.messageId }, i.user.id);
      await audit(null, { guildId: i.guildId, event: 'Painel de alistamento publicado', actorId: i.user.id });
      await i.editReply(`✅ Painel publicado em <#${r.channelId}>.`);
    },
  },
  {
    data: cmd('candidatos', 'Consultar candidatos inscritos')
      .addStringOption((o) => o.setName('status').setDescription('Filtrar por status').addChoices(...Object.keys(STATUS).map((k) => ({ name: k, value: k }))))
      .addIntegerOption((o) => o.setName('pagina').setDescription('Página').setMinValue(1)),
    async run(i) {
      await i.deferReply(eph);
      await requirePermission(i, 'staff');
      const page = i.options.getInteger('pagina') || 1;
      const rows = await enlistment.list(i.guildId, i.options.getString('status'), 15, (page - 1) * 15);
      const total = rows[0]?.total || 0;
      await reply(i, `👥 Candidatos — página ${page}/${Math.max(1, Math.ceil(total / 15))} (${total})`,
        rows.map((e) => `**${e.code}** • ${clean(e.ig_id)} | ${clean(e.ig_name)} • <@${e.discord_id}>\n${STATUS[e.status]} • ${formatDateTime(e.created_at)}`));
    },
  },
  {
    data: cmd('convocar', 'Convocar um candidato').addUserOption((o) => o.setName('candidato').setDescription('Candidato').setRequired(true)),
    async run(i) {
      await requirePermission(i, 'admin');
      const user = i.options.getUser('candidato');
      const e = await enlistment.activeByUser(i.guildId, user.id);
      if (!e || e.status !== 'INSCRITO') throw new UserError('Esse usuário não tem alistamento aguardando convocação.');
      if (!(await fetchMember(i.guild, user.id))) throw new UserError('O candidato não está mais no servidor.');
      await i.showModal(views.convokeModal(e.id));
    },
  },
  {
    data: withTarget(cmd('reagendar', 'Alterar data, horário ou local'))
      .addStringOption((o) => o.setName('data').setDescription('DD/MM/AAAA'))
      .addStringOption((o) => o.setName('horario').setDescription('HH:MM'))
      .addStringOption((o) => o.setName('local').setDescription('Novo local').setMaxLength(100)),
    async run(i) {
      await i.deferReply(eph);
      await requirePermission(i, 'admin');
      const n = await conv.reschedule(i.guildId, target(i), { date: i.options.getString('data'), time: i.options.getString('horario'), location: i.options.getString('local') }, i.user.id);
      await i.editReply(`🔁 ${n} convocação(ões) reagendada(s). Os candidatos precisam confirmar novamente.`);
      tick();
    },
  },
  {
    data: withTarget(cmd('cancelarconvocacao', 'Cancelar uma convocação').addStringOption((o) => o.setName('motivo').setDescription('Motivo').setRequired(true).setMaxLength(500))),
    async run(i) {
      await i.deferReply(eph);
      await requirePermission(i, 'admin');
      const n = await conv.cancel(i.guildId, target(i), i.options.getString('motivo'), i.user.id);
      await i.editReply(`🚫 ${n} convocação(ões) cancelada(s). Os alistamentos voltaram para a fila.`);
      tick();
    },
  },
  {
    data: cmd('justificativas', 'Consultar justificativas pendentes'),
    async run(i) {
      await i.deferReply(eph);
      await requirePermission(i, 'staff');
      const rows = await db.many(
        `SELECT j.*, e.ig_name, c.discord_id FROM justifications j JOIN convocations cv ON cv.id=j.convocation_id
         JOIN enlistments e ON e.id=cv.enlistment_id JOIN candidates c ON c.id=e.candidate_id
         WHERE e.guild_id=$1 AND j.status='PENDENTE' ORDER BY j.id`, [i.guildId]);
      await reply(i, `📄 Justificativas pendentes (${rows.length})`, rows.map((j) =>
        `${clean(j.ig_name)} <@${j.discord_id}> • ${formatDateTime(j.requested_at)}${j.late ? ' ⚠️' : ''}\n${cut(clean(j.reason), 150)}${j.card_message_id ? `\n[Analisar](https://discord.com/channels/${i.guildId}/${j.card_channel_id}/${j.card_message_id})` : ''}`));
    },
  },
  {
    data: cmd('historico', 'Histórico de um candidato').addUserOption((o) => o.setName('candidato').setDescription('Candidato').setRequired(true)),
    async run(i) {
      await i.deferReply(eph);
      await requirePermission(i, 'staff');
      const user = i.options.getUser('candidato');
      const rows = await enlistment.history(i.guildId, user.id);
      await reply(i, `🗂️ Histórico — ${user.username}`, rows.map((h) =>
        `\`${formatDateTime(h.created_at)}\` **${h.event}** ${h.code || ''} — ${h.actor_id === 'SISTEMA' ? 'Sistema' : `<@${h.actor_id}>`}${h.details ? `\n${cut(clean(h.details), 200)}` : ''}`));
    },
  },
  {
    data: cmd('status', 'Status do sistema'),
    async run(i) {
      await i.deferReply(eph);
      await requirePermission(i, 'config').catch(() => requirePermission(i, 'staff'));
      const start = Date.now();
      const c = await db.one(
        `SELECT (SELECT count(*) FROM enlistments WHERE guild_id=$1 AND status IN ('INSCRITO','CONVOCADO','PRESENCA_CONFIRMADA','AGUARDANDO_ANALISE')) AS ativos,
                (SELECT count(*) FROM convocation_groups WHERE guild_id=$1 AND status='ABERTA') AS turmas,
                (SELECT count(*) FROM jobs WHERE guild_id=$1 AND done_at IS NULL AND failed_at IS NULL) AS fila,
                (SELECT count(*) FROM jobs WHERE guild_id=$1 AND failed_at IS NOT NULL) AS falhas`, [i.guildId]);
      const latency = Date.now() - start;
      const s = await settings.get(i.guildId);
      await reply(i, '📊 Status do sistema', [
        `Banco de dados: ✅ ${latency} ms`, `Discord: ${i.client.ws.ping} ms`, `Online há: ${formatRemaining(process.uptime() * 1000)}`,
        `Processos ativos: ${c.ativos}`, `Turmas abertas: ${c.turmas}`, `Ações na fila: ${c.fila}`, `Ações que falharam: ${c.falhas}`,
        `Configuração: ${settings.missing(s).length ? '⚠️ incompleta' : '✅ completa'}`]);
    },
  },
  {
    data: cmd('ajuda', 'Mostrar os comandos'),
    async run(i) {
      await i.deferReply(eph);
      await reply(i, '❓ Comandos', commands.map((c) => `**/${c.data.name}** — ${c.data.description}`)
        .concat('', 'Permissões: /configurar exige Administrador; convocar, reagendar e cancelar exigem o cargo administrativo; aprovar/reprovar exige o cargo avaliador.'));
    },
  },
];

module.exports = commands;
