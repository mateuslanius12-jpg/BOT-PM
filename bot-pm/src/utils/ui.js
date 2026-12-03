'use strict';
const { EmbedBuilder, ButtonBuilder, ButtonStyle, ActionRowBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');

const COLORS = { blue: 0x1f4e9a, green: 0x2e9e5b, red: 0xc0392b, yellow: 0xd9a404, gray: 0x6b7280 };
const embed = (title, description, color = COLORS.blue) => {
  const e = new EmbedBuilder().setTitle(title).setColor(color);
  if (description) e.setDescription(description);
  return e;
};
const STYLE = { primary: ButtonStyle.Primary, success: ButtonStyle.Success, danger: ButtonStyle.Danger, secondary: ButtonStyle.Secondary };
const button = (id, label, style = 'primary', disabled = false) =>
  new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(STYLE[style]).setDisabled(disabled);
const row = (...components) => new ActionRowBuilder().addComponents(...components);

function modal(id, title, fields) {
  return new ModalBuilder().setCustomId(id).setTitle(title).addComponents(...fields.map((f) => {
    const input = new TextInputBuilder().setCustomId(f.id).setLabel(f.label)
      .setStyle(f.long ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setRequired(f.required !== false).setMaxLength(f.max || 100);
    if (f.min) input.setMinLength(f.min);
    if (f.placeholder) input.setPlaceholder(f.placeholder);
    return row(input);
  }));
}

module.exports = { COLORS, embed, button, row, modal };
