'use strict';
/** Neutraliza markdown e menções em textos digitados por usuários. */
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().replace(/([\\*_~`|>\[\]()#])/g, '\\$1').replace(/@/g, '@\u200b').replace(/</g, '<\u200b');
const cut = (s, n) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));

/** Divide linhas em blocos que respeitam o limite de caracteres. */
function chunkLines(lines, limit = 3800) {
  const pages = [];
  let current = '';
  for (const raw of lines) {
    const line = cut(raw, limit);
    if (current && current.length + line.length + 1 > limit) { pages.push(current); current = ''; }
    current += (current ? '\n' : '') + line;
  }
  if (current) pages.push(current);
  return pages;
}

const STATUS = {
  INSCRITO: '📝 INSCRITO — AGUARDANDO CONVOCAÇÃO',
  CONVOCADO: '📨 CONVOCADO',
  PRESENCA_CONFIRMADA: '✅ PRESENÇA CONFIRMADA',
  AGUARDANDO_ANALISE: '⏳ AGUARDANDO ANÁLISE',
  APROVADO: '🎖️ APROVADO',
  REPROVADO: '❌ REPROVADO',
  ENCERRADO: '📁 ENCERRADO (ausência justificada)',
};

module.exports = { clean, cut, chunkLines, STATUS };
