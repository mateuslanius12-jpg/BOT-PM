'use strict';
// Testes dos fluxos com o armazenamento real (SQLite) e o discord.js simulado (tests/stubs).
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-test-'));
const r = spawnSync(process.execPath, [path.join(__dirname, 'flows.js')], { stdio: 'inherit',
  env: { ...process.env, DATA_FILE: path.join(dir, 'test.db'), TIMEZONE: 'America/Sao_Paulo', NODE_PATH: path.join(__dirname, 'stubs') } });
fs.rmSync(dir, { recursive: true, force: true });
process.exit(r.status ?? 1);
