'use strict';
require('dotenv').config();

const REQUIRED = ['DISCORD_TOKEN', 'CLIENT_ID', 'GUILD_ID', 'DATA_CHANNEL_ID'];

const config = {
  token: process.env.DISCORD_TOKEN,
  clientId: process.env.CLIENT_ID,
  guildId: process.env.GUILD_ID,
  dataChannelId: process.env.DATA_CHANNEL_ID,
  dataFile: process.env.DATA_FILE || '',
  timezone: process.env.TIMEZONE || 'America/Sao_Paulo',
  port: Number(process.env.PORT) || 3000,
  keepAliveUrl: process.env.KEEP_ALIVE_URL || process.env.RENDER_EXTERNAL_URL || '',
  cooldownDays: 7,
};

config.validate = () => {
  const missing = REQUIRED.filter((k) => !process.env[k]);
  if (missing.length) throw new Error(`Variáveis de ambiente ausentes: ${missing.join(', ')}`);
  new Intl.DateTimeFormat('pt-BR', { timeZone: config.timezone }); // lança se o fuso for inválido
};

module.exports = config;
