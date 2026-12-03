'use strict';
const config = require('../config');

function parts(date) {
  const p = new Intl.DateTimeFormat('en-US', {
    timeZone: config.timezone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(date);
  return Object.fromEntries(p.map((x) => [x.type, x.value]));
}

function offsetMs(date) {
  const p = parts(date);
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(date.getTime() / 1000) * 1000;
}

/** Converte "DD/MM/AAAA" + "HH:MM" (no fuso configurado) em Date. Retorna null se inválido. */
function parseDateTime(dateStr, timeStr) {
  const d = /^\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s*$/.exec(dateStr || '');
  const t = /^\s*(\d{1,2})[:hH](\d{2})\s*$/.exec(timeStr || '');
  if (!d || !t) return null;
  const [day, month, year, hour, min] = [+d[1], +d[2], +d[3], +t[1], +t[2]];
  if (hour > 23 || min > 59) return null;
  const naive = Date.UTC(year, month - 1, day, hour, min);
  const check = new Date(naive);
  if (check.getUTCDate() !== day || check.getUTCMonth() !== month - 1) return null;
  let result = new Date(naive - offsetMs(new Date(naive)));
  result = new Date(naive - offsetMs(result));
  return result;
}

const formatDate = (v) => { const p = parts(new Date(v)); return `${p.day}/${p.month}/${p.year}`; };
const formatTime = (v) => { const p = parts(new Date(v)); return `${p.hour}:${p.minute}`; };
const formatDateTime = (v) => `${formatDate(v)} ${formatTime(v)}`;

function formatRemaining(ms) {
  const total = Math.max(1, Math.ceil(ms / 60000));
  const d = Math.floor(total / 1440);
  const h = Math.floor((total % 1440) / 60);
  const m = total % 60;
  return [d && `${d} dia(s)`, h && `${h} hora(s)`, m && `${m} minuto(s)`].filter(Boolean).join(', ');
}

module.exports = { parseDateTime, formatDate, formatTime, formatDateTime, formatRemaining };
