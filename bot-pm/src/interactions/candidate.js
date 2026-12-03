'use strict';
/** Interações feitas pelo candidato. */
const { MessageFlags } = require('discord.js');
const enlistment = require('../services/enlistment');
const conv = require('../services/convocation');
const settings = require('../services/settings');
const views = require('../services/views');
const { modal } = require('../utils/ui');
const { UserError } = require('../utils/errors');
const { tick } = require('../services/worker');

const eph = { flags: MessageFlags.Ephemeral };

module.exports = {
  async enlist(i) {
    if (!i.inGuild()) throw new UserError('Use o painel dentro do servidor.');
    await settings.requireConfigured(i.guildId);
    await enlistment.assertCanEnlist(i.guildId, i.user.id);
    await i.showModal(views.enlistModal());
  },
  async enlistm(i) {
    await i.deferReply(eph);
    await settings.requireConfigured(i.guildId);
    const e = await enlistment.create(i.guildId, i.user.id, i.fields.getTextInputValue('name'), i.fields.getTextInputValue('igid'));
    await i.editReply(`✅ **Inscrição realizada!**\nProtocolo: **${e.code}**\nAguarde a convocação (ela chega no seu privado — mantenha as DMs abertas).`);
    tick();
  },
  // Botões abaixo chegam pela DM
  async pres(i, [id, rev]) {
    await i.deferReply(eph);
    await conv.confirmPresence(Number(id), Number(rev), i.user.id);
    await i.editReply('✅ Presença confirmada! Compareça no dia e horário informados.');
    tick();
  },
  async abs(i, [id, rev]) {
    await conv.assertCanJustify(Number(id), Number(rev), i.user.id);
    await i.showModal(modal(`pm:absm:${id}:${rev}`, 'Justificativa de ausência', [
      { id: 'reason', label: 'Por que você não poderá comparecer?', long: true, min: 10, max: 900, placeholder: 'Explique o motivo pelo qual você não poderá comparecer à convocação.' },
    ]));
  },
  async absm(i, [id, rev]) {
    await i.deferReply(eph);
    await conv.justify(Number(id), Number(rev), i.user.id, i.fields.getTextInputValue('reason'));
    await i.editReply('📨 Justificativa enviada. Status: **AGUARDANDO ANÁLISE**.');
    tick();
  },
};
