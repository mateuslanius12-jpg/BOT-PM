'use strict';
// SOMENTE PARA TESTES offline: registra o que o bot montaria, sem falar com o Discord.
function builder(init = {}) {
  const data = { ...init };
  const p = new Proxy({}, { get(_, k) {
    if (k === 'data') return data;
    if (k === 'toJSON') return () => data;
    if (k === 'then') return undefined;
    return (...a) => {
      if (k === 'addComponents') (data.components ||= []).push(...a);
      else if (/^add\w*(Option|Subcommand)$/.test(k)) { const c = builder(); a[0](c); (data.options ||= []).push(c.data); }
      else data[k.replace(/^set/, '')] = a.length > 1 ? a : a[0];
      return p;
    };
  } });
  return p;
}
const B = function () { return builder(); };
const any = new Proxy({}, { get: (_, k) => k });
module.exports = { EmbedBuilder: B, ButtonBuilder: B, ActionRowBuilder: B, ModalBuilder: B, TextInputBuilder: B, SlashCommandBuilder: B,
  ButtonStyle: any, TextInputStyle: any, PermissionFlagsBits: any, ChannelType: any, Events: any, MessageFlags: { Ephemeral: 64 }, Routes: {}, REST: class {} };
