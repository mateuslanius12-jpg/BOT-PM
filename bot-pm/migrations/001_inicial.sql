CREATE TABLE guilds (
  guild_id TEXT PRIMARY KEY,
  name TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE settings (
  guild_id TEXT PRIMARY KEY REFERENCES guilds ON DELETE CASCADE,
  enlist_channel_id TEXT,
  candidates_channel_id TEXT,
  convocations_channel_id TEXT,
  results_channel_id TEXT,
  logs_channel_id TEXT,
  candidate_role_id TEXT,
  recruit_role_id TEXT,
  civil_role_id TEXT,
  failed_role_id TEXT,
  admin_role_id TEXT,
  evaluator_role_id TEXT,
  no_show_mode TEXT NOT NULL DEFAULT 'manual' CHECK (no_show_mode IN ('manual','reprovar')),
  no_show_hours INTEGER NOT NULL DEFAULT 2 CHECK (no_show_hours BETWEEN 0 AND 168),
  panel_channel_id TEXT,
  panel_message_id TEXT,
  updated_by TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE candidates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL REFERENCES guilds ON DELETE CASCADE,
  discord_id TEXT NOT NULL,
  ig_name TEXT NOT NULL,
  ig_id TEXT NOT NULL,
  cooldown_until TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (guild_id, discord_id)
);

CREATE TABLE enlistments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  guild_id TEXT NOT NULL REFERENCES guilds ON DELETE CASCADE,
  candidate_id INTEGER NOT NULL REFERENCES candidates ON DELETE CASCADE,
  ig_name TEXT NOT NULL,
  ig_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'INSCRITO' CHECK (status IN
    ('INSCRITO','CONVOCADO','PRESENCA_CONFIRMADA','AGUARDANDO_ANALISE','APROVADO','REPROVADO','ENCERRADO')),
  card_channel_id TEXT,
  card_message_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
-- Impede dois processos ativos para o mesmo candidato
CREATE UNIQUE INDEX enlistments_one_active ON enlistments (candidate_id)
  WHERE status IN ('INSCRITO','CONVOCADO','PRESENCA_CONFIRMADA','AGUARDANDO_ANALISE');

CREATE TABLE convocation_groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL REFERENCES guilds ON DELETE CASCADE,
  scheduled_at TEXT NOT NULL,
  location TEXT NOT NULL,
  location_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ABERTA' CHECK (status IN ('ABERTA','FINALIZADA','CANCELADA')),
  panel_channel_id TEXT,
  panel_message_ids TEXT NOT NULL DEFAULT '[]',
  draft_version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  finished_at TEXT
);
CREATE UNIQUE INDEX groups_one_open ON convocation_groups (guild_id, scheduled_at, location_key) WHERE status = 'ABERTA';

CREATE TABLE convocations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  enlistment_id INTEGER NOT NULL REFERENCES enlistments ON DELETE CASCADE,
  group_id INTEGER NOT NULL REFERENCES convocation_groups ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'PENDENTE' CHECK (status IN
    ('PENDENTE','CONFIRMADA','EM_ANALISE','JUSTIFICADA','APROVADA','REPROVADA','RETIRADA','CANCELADA')),
  extra TEXT,
  convoked_by TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  dm_status TEXT NOT NULL DEFAULT 'PENDENTE',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX convocations_one_active ON convocations (enlistment_id)
  WHERE status IN ('PENDENTE','CONFIRMADA','EM_ANALISE');

CREATE TABLE attendances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  convocation_id INTEGER NOT NULL REFERENCES convocations ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  confirmed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (convocation_id, revision)
);

CREATE TABLE justifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  convocation_id INTEGER NOT NULL REFERENCES convocations ON DELETE CASCADE,
  reason TEXT NOT NULL,
  late INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'PENDENTE' CHECK (status IN ('PENDENTE','ACEITA','RECUSADA','CANCELADA')),
  requested_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  reviewed_by TEXT,
  reviewed_at TEXT,
  refusal_reason TEXT,
  card_channel_id TEXT,
  card_message_id TEXT
);
CREATE UNIQUE INDEX justifications_one_pending ON justifications (convocation_id) WHERE status = 'PENDENTE';

CREATE TABLE evaluation_drafts (
  convocation_id INTEGER PRIMARY KEY REFERENCES convocations ON DELETE CASCADE,
  decision TEXT NOT NULL CHECK (decision IN ('APROVADO','REPROVADO','RETIRADO')),
  decided_by TEXT NOT NULL,
  decided_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE evaluations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  convocation_id INTEGER NOT NULL UNIQUE REFERENCES convocations ON DELETE CASCADE,
  result TEXT NOT NULL CHECK (result IN ('APROVADO','REPROVADO','RETIRADO')),
  evaluated_by TEXT NOT NULL,
  origin TEXT NOT NULL,
  reason TEXT,
  evaluated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  candidate_id INTEGER NOT NULL REFERENCES candidates ON DELETE CASCADE,
  enlistment_id INTEGER REFERENCES enlistments ON DELETE CASCADE,
  event TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  details TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  event TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  target_id TEXT,
  details TEXT,
  sent_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX logs_unsent ON logs (id) WHERE sent_at IS NULL;

-- Fila de ações no Discord (cargos, DMs, painéis): sobrevive a reinícios
CREATE TABLE jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  run_after TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  done_at TEXT,
  failed_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX jobs_pending ON jobs (run_after) WHERE done_at IS NULL AND failed_at IS NULL;
