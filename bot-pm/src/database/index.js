'use strict';
/** Armazenamento interno (SQLite nativo do Node). A cópia permanente fica num canal do Discord. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const config = require('../config');

let sqlite;
let version = 0; // aumenta a cada alteração; usado pelo backup
let queue = Promise.resolve();

const iso = (ms) => new Date(ms).toISOString();
const file = () => config.dataFile || path.join(os.tmpdir(), 'bot-pm.db');

function open() {
  if (!sqlite) {
    sqlite = new DatabaseSync(file());
    sqlite.exec('PRAGMA foreign_keys = ON');
    sqlite.function('now', () => iso(Date.now()));
    sqlite.function('later', (seconds) => iso(Date.now() + Number(seconds) * 1000));
    sqlite.function('shift', (date, seconds) => iso(Date.parse(date) + Number(seconds) * 1000));
  }
  return sqlite;
}

const value = (v) => {
  if (v === undefined || v === null) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v;
};

const changes = () => open().prepare('SELECT total_changes() AS n').get().n;

function run(sql, params = []) {
  const named = {};
  const text = sql.replace(/\$(\d+)/g, (_, n) => { named[`$p${n}`] = value(params[n - 1]); return `$p${n}`; });
  const before = changes();
  const statement = open().prepare(text);
  const rows = (Object.keys(named).length ? statement.all(named) : statement.all()).map((r) => ({ ...r }));
  // só conta como alteração se alguma linha mudou de fato (senão o backup seria enviado à toa)
  if (changes() !== before) version += 1;
  return { rows };
}

/** Uma operação por vez: nada se intromete no meio de uma transação. */
function exclusive(fn) {
  const result = queue.then(fn);
  queue = result.catch(() => {});
  return result;
}

const handle = {
  query: async (s, p) => run(s, p),
  one: async (s, p) => run(s, p).rows[0] || null,
  many: async (s, p) => run(s, p).rows,
  exec: async (s) => { open().exec(s); version += 1; },
};

const query = (s, p) => exclusive(() => run(s, p));
const one = async (s, p) => (await query(s, p)).rows[0] || null;
const many = async (s, p) => (await query(s, p)).rows;

/** Executa fn dentro de uma transação; desfaz tudo em caso de erro. */
const tx = (fn) => exclusive(async () => {
  open().exec('BEGIN');
  try {
    const result = await fn(handle);
    open().exec('COMMIT');
    return result;
  } catch (e) {
    open().exec('ROLLBACK');
    throw e;
  }
});

/** Gera uma cópia consistente do banco e devolve o conteúdo. */
const snapshot = () => exclusive(() => {
  const copy = `${file()}.copy`;
  fs.rmSync(copy, { force: true });
  open().exec(`VACUUM INTO '${copy.replace(/'/g, "''")}'`);
  const data = fs.readFileSync(copy);
  fs.rmSync(copy, { force: true });
  return { data, version };
});

const close = () => exclusive(() => { sqlite?.close(); sqlite = undefined; });

/** Substitui o banco local pelo conteúdo recebido (null = começar vazio). */
async function replace(data) {
  await close();
  fs.rmSync(file(), { force: true });
  if (data) fs.writeFileSync(file(), data);
}

module.exports = { query, one, many, tx, snapshot, replace, close, version: () => version };
