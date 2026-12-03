'use strict';
const db = require('../database');
const { audit } = require('./audit');
const { UserError } = require('../utils/errors');

const CHANNELS = {
  enlist_channel_id: 'Canal de alistamento',
  candidates_channel_id: 'Canal de candidatos inscritos',
  convocations_channel_id: 'Canal de convocações',
  results_channel_id: 'Canal de resultados',
  logs_channel_id: 'Canal de logs',
};
const ROLES = {
  candidate_role_id: 'Cargo Candidato',
  recruit_role_id: 'Cargo Recruta',
  civil_role_id: 'Cargo Civil',
  failed_role_id: 'Cargo Reprovado (opcional; padrão: Civil)',
  admin_role_id: 'Cargo administrativo (convocar)',
  evaluator_role_id: 'Cargo avaliador (aprovar/reprovar)',
};
const EXTRA = ['no_show_mode', 'no_show_hours', 'panel_channel_id', 'panel_message_id'];
const ALLOWED = new Set([...Object.keys(CHANNELS), ...Object.keys(ROLES), ...EXTRA]);

async function ensureGuild(guildId, name = null) {
  await db.query('INSERT INTO guilds (guild_id, name) VALUES ($1,$2) ON CONFLICT (guild_id) DO UPDATE SET name = COALESCE($2, guilds.name)', [guildId, name]);
  await db.query('INSERT INTO settings (guild_id) VALUES ($1) ON CONFLICT DO NOTHING', [guildId]);
}

const get = async (guildId) => (await db.one('SELECT * FROM settings WHERE guild_id = $1', [guildId])) || {};

async function update(guildId, values, actorId) {
  const keys = Object.keys(values).filter((k) => ALLOWED.has(k) && values[k] !== undefined && values[k] !== null);
  if (!keys.length) throw new UserError('Informe pelo menos uma opção para alterar.');
  await ensureGuild(guildId);
  const sets = keys.map((k, i) => `${k} = $${i + 3}`).join(', ');
  await db.query(`UPDATE settings SET ${sets}, updated_by = $2, updated_at = now() WHERE guild_id = $1`,
    [guildId, actorId, ...keys.map((k) => values[k])]);
  if (keys.some((k) => !k.startsWith('panel_'))) {
    await audit(null, { guildId, event: 'Configuração alterada', actorId, details: keys.map((k) => `${k}=${values[k]}`).join(', ') });
  }
}

function missing(s) {
  return Object.entries({ ...CHANNELS, ...ROLES })
    .filter(([k]) => k !== 'failed_role_id' && !s[k]).map(([, label]) => label);
}

async function requireConfigured(guildId) {
  const s = await get(guildId);
  const m = missing(s);
  if (m.length) throw new UserError(`O bot ainda não está configurado. Um administrador deve usar **/configurar**.\nFaltando: ${m.join(', ')}.`);
  return s;
}

module.exports = { CHANNELS, ROLES, ensureGuild, get, update, missing, requireConfigured };
