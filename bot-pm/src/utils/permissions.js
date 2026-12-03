'use strict';
const { PermissionFlagsBits } = require('discord.js');
const { UserError } = require('./errors');
const settings = require('../services/settings');

const hasRole = (member, id) => Boolean(id && member?.roles?.cache?.has(id));
const isOwnerOrAdmin = (i) => Boolean(i.memberPermissions?.has(PermissionFlagsBits.Administrator));

/**
 * level: 'config' (Administrador do Discord), 'staff' (cargo administrativo ou avaliador),
 * 'admin' (cargo que convoca), 'evaluator' (somente o cargo avaliador).
 */
async function require_(interaction, level) {
  if (!interaction.inGuild()) throw new UserError('Use esta função dentro do servidor.');
  if (level === 'config') {
    if (!isOwnerOrAdmin(interaction)) throw new UserError('Apenas administradores do servidor podem usar esta função.');
    return settings.get(interaction.guildId);
  }
  const s = await settings.requireConfigured(interaction.guildId);
  const member = await interaction.guild.members.fetch(interaction.user.id);
  const admin = hasRole(member, s.admin_role_id);
  const evaluator = hasRole(member, s.evaluator_role_id);
  const ok = { staff: admin || evaluator, admin, evaluator }[level];
  if (!ok) {
    const role = level === 'evaluator' ? s.evaluator_role_id : s.admin_role_id;
    throw new UserError(`Você precisa do cargo <@&${role}> para fazer isso.`);
  }
  return s;
}

module.exports = { requirePermission: require_ };
