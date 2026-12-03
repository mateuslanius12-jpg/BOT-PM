'use strict';
const { MessageFlags } = require('discord.js');
const commands = require('../commands');
const config = require('../config');
const routes = { ...require('../interactions/candidate'), ...require('../interactions/admin') };
const { UserError } = require('../utils/errors');
const { audit } = require('../services/audit');

const busy = new Set();

async function respond(i, content) {
  const body = { content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } };
  if (i.deferred || i.replied) await i.followUp(body);
  else await i.reply(body);
}

async function handle(i) {
  const isCommand = i.isChatInputCommand();
  if (!isCommand && !i.isButton() && !i.isModalSubmit()) return;
  if (i.guildId && i.guildId !== config.guildId) return;
  let name; let args = [];
  if (isCommand) name = i.commandName;
  else {
    const [prefix, action, ...rest] = i.customId.split(':');
    if (prefix !== 'pm') return;
    name = action; args = rest;
  }
  // proteção contra clique duplo (o banco é a garantia definitiva)
  const key = `${i.user.id}:${isCommand ? name : i.customId}`;
  try {
    if (busy.has(key)) { await respond(i, '⏳ Ação em andamento, aguarde.'); return; }
    busy.add(key);
    try {
      if (isCommand) await commands.find((c) => c.data.name === name)?.run(i);
      else if (Object.hasOwn(routes, name)) await routes[name](i, args);
    } finally { busy.delete(key); }
  } catch (e) {
    if (e instanceof UserError) { await respond(i, `⚠️ ${e.message}`).catch(() => {}); return; }
    console.error(`[interação ${name}]`, e);
    await audit(null, { guildId: config.guildId, event: 'Erro do sistema', actorId: i.user.id, details: `${name}: ${e.message}` }).catch(() => {});
    await respond(i, '❌ Ocorreu um erro interno. Ele foi registrado; tente novamente.').catch(() => {});
  }
}

module.exports = handle;
