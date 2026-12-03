'use strict';
const db = require('../database');

/** Grava histórico do candidato e log do servidor (o envio ao canal é feito pelo worker). */
async function audit(t, { guildId, event, actorId, targetId = null, candidateId = null, enlistmentId = null, details = null }) {
  const q = t || db;
  if (candidateId) {
    await q.query('INSERT INTO history (candidate_id, enlistment_id, event, actor_id, details) VALUES ($1,$2,$3,$4,$5)',
      [candidateId, enlistmentId, event, actorId, details]);
  }
  await q.query('INSERT INTO logs (guild_id, event, actor_id, target_id, details) VALUES ($1,$2,$3,$4,$5)',
    [guildId, event, actorId, targetId, details]);
}

async function enqueue(t, guildId, type, payload) {
  await (t || db).query('INSERT INTO jobs (guild_id, type, payload) VALUES ($1,$2,$3)', [guildId, type, JSON.stringify(payload)]);
}

module.exports = { audit, enqueue };
