'use strict';
const { Client, GatewayIntentBits, Partials } = require('discord.js');
const config = require('./src/config');
const db = require('./src/database');
const backup = require('./src/services/backup');
const register = require('./src/events');
const keepAlive = require('./src/utils/keepAlive');

async function main() {
  config.validate();
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers], partials: [Partials.GuildMember] });
  const server = keepAlive(() => client.isReady());
  register(client);
  await client.login(config.token);

  const shutdown = async () => {
    server.close();
    await backup.save().catch((e) => console.error('[backup]', e.message));
    await client.destroy();
    await db.close();
    process.exit(0);
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

process.on('unhandledRejection', (e) => console.error('[promessa não tratada]', e));
process.on('uncaughtException', (e) => { console.error('[erro fatal]', e); process.exit(1); });

main().catch((e) => {
  console.error('[falha ao iniciar]', e.message);
  setTimeout(() => process.exit(1), 5000); // pausa para evitar reinício em loop apertado
});
