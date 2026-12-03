'use strict';
const fs = require('fs');
const path = require('path');
const db = require('./index');

async function migrate() {
  const dir = path.join(__dirname, '..', '..', 'migrations');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  await db.query("CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))");
  for (const file of files) {
    await db.tx(async (t) => {
      if (await t.one('SELECT 1 AS x FROM schema_migrations WHERE name = $1', [file])) return;
      await t.exec(fs.readFileSync(path.join(dir, file), 'utf8'));
      await t.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
      console.log(`[dados] estrutura aplicada: ${file}`);
    });
  }
}

module.exports = migrate;
