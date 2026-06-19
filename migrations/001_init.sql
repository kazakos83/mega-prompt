-- ============================================================================
-- ClaudeClaw V3 — initial schema (migration 001)
-- ----------------------------------------------------------------------------
-- Migrations are numbered, idempotent, and run on startup. NEVER edit this
-- file once it has shipped; add a new numbered migration instead.
--
-- WAL mode and a 5s busy timeout are set by the connection init pragma in
-- src/db.ts, not here, so every process that opens the db gets them.
-- ============================================================================

-- --- agents: the registry ---------------------------------------------------
CREATE TABLE IF NOT EXISTS agents (
  id            TEXT PRIMARY KEY,           -- e.g. "main", "comms"
  display_name  TEXT NOT NULL,
  description   TEXT NOT NULL,              -- used by the auto-assign classifier
  model         TEXT NOT NULL,
  folder        TEXT NOT NULL,              -- path under agents/
  enabled       INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- --- conversation_log: every message in and out ----------------------------
CREATE TABLE IF NOT EXISTS conversation_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ts          TEXT NOT NULL DEFAULT (datetime('now')),
  channel     TEXT NOT NULL,                -- "telegram", "dashboard", "warroom"
  chat_id     TEXT,                         -- external conversation id
  agent_id    TEXT,                         -- which agent handled it (NULL inbound)
  role        TEXT NOT NULL,                -- "user" | "assistant" | "system"
  content     TEXT NOT NULL,
  meta_json   TEXT,                         -- attachments, transcription source, etc.
  FOREIGN KEY (agent_id) REFERENCES agents(id)
);
CREATE INDEX IF NOT EXISTS idx_convlog_ts ON conversation_log(ts);
CREATE INDEX IF NOT EXISTS idx_convlog_chat ON conversation_log(chat_id, ts);

-- --- memory: long-lived extracted facts (Tier 2+) --------------------------
CREATE TABLE IF NOT EXISTS memory (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  ts           TEXT NOT NULL DEFAULT (datetime('now')),
  agent_id     TEXT,                        -- owning agent, or NULL for shared
  text         TEXT NOT NULL,               -- the fact, in plain language
  importance   REAL NOT NULL DEFAULT 0.5,   -- 0..1, set at extraction time
  salience     REAL NOT NULL DEFAULT 0.5,   -- 0..1, nudged by the feedback loop
  pinned       INTEGER NOT NULL DEFAULT 0,  -- user-pinned memories never decay
  last_used_at TEXT,                        -- updated by the relevance feedback step
  source_turn  INTEGER,                     -- conversation_log.id it came from
  FOREIGN KEY (agent_id) REFERENCES agents(id)
);
CREATE INDEX IF NOT EXISTS idx_memory_agent ON memory(agent_id);
CREATE INDEX IF NOT EXISTS idx_memory_salience ON memory(salience DESC);

-- FTS5 keyword index over memory.text (layer 1 of three-layer retrieval).
CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
  text,
  content='memory',
  content_rowid='id'
);
-- Keep the FTS index in sync with the memory table.
CREATE TRIGGER IF NOT EXISTS memory_ai AFTER INSERT ON memory BEGIN
  INSERT INTO memory_fts(rowid, text) VALUES (new.id, new.text);
END;
CREATE TRIGGER IF NOT EXISTS memory_ad AFTER DELETE ON memory BEGIN
  INSERT INTO memory_fts(memory_fts, rowid, text) VALUES('delete', old.id, old.text);
END;
CREATE TRIGGER IF NOT EXISTS memory_au AFTER UPDATE ON memory BEGIN
  INSERT INTO memory_fts(memory_fts, rowid, text) VALUES('delete', old.id, old.text);
  INSERT INTO memory_fts(rowid, text) VALUES (new.id, new.text);
END;

-- --- embeddings: vector store (Tier 3 only) --------------------------------
-- Stored as a packed float32 blob. Cosine similarity is computed in src/memory.ts.
CREATE TABLE IF NOT EXISTS embeddings (
  memory_id  INTEGER PRIMARY KEY,
  dim        INTEGER NOT NULL,
  vector     BLOB NOT NULL,
  model      TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (memory_id) REFERENCES memory(id) ON DELETE CASCADE
);

-- --- hive_mind_log: cross-agent shared activity ----------------------------
-- The backbone of the Hive Mind views (list / 2D graph / 3D brain).
CREATE TABLE IF NOT EXISTS hive_mind_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  ts         TEXT NOT NULL DEFAULT (datetime('now')),
  agent_id   TEXT NOT NULL,
  event      TEXT NOT NULL,                 -- "spawned", "responded", "tool_call", "memory_write"...
  region     TEXT,                          -- 3D brain region this agent maps to
  summary    TEXT NOT NULL,
  ref_json   TEXT,                          -- ids of related rows for graph edges
  FOREIGN KEY (agent_id) REFERENCES agents(id)
);
CREATE INDEX IF NOT EXISTS idx_hive_ts ON hive_mind_log(ts);
CREATE INDEX IF NOT EXISTS idx_hive_agent ON hive_mind_log(agent_id, ts);

-- --- mission_tasks: the queue of work --------------------------------------
CREATE TABLE IF NOT EXISTS mission_tasks (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  ts          TEXT NOT NULL DEFAULT (datetime('now')),
  agent_id     TEXT,                        -- assigned agent (NULL until auto-assign)
  title        TEXT NOT NULL,
  detail       TEXT,
  status       TEXT NOT NULL DEFAULT 'queued', -- queued|in_progress|done|blocked|cancelled
  priority     INTEGER NOT NULL DEFAULT 3,  -- 1 (high) .. 5 (low)
  origin       TEXT,                        -- "telegram", "scheduler", "warroom"
  updated_at   TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (agent_id) REFERENCES agents(id)
);
CREATE INDEX IF NOT EXISTS idx_mission_agent ON mission_tasks(agent_id, status);

-- --- scheduled_tasks: cron entries -----------------------------------------
CREATE TABLE IF NOT EXISTS scheduled_tasks (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id    TEXT NOT NULL,
  cron        TEXT NOT NULL,                -- standard 5-field cron expression
  prompt      TEXT NOT NULL,               -- what to tell the agent when it fires
  enabled     INTEGER NOT NULL DEFAULT 1,
  last_run_at TEXT,
  next_run_at TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (agent_id) REFERENCES agents(id)
);
CREATE INDEX IF NOT EXISTS idx_sched_enabled ON scheduled_tasks(enabled, next_run_at);

-- --- audit_log: append-only record of every state-changing action ----------
CREATE TABLE IF NOT EXISTS audit_log (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  ts           TEXT NOT NULL DEFAULT (datetime('now')),
  actor_type   TEXT NOT NULL,              -- "agent" | "user" | "system" | "scheduler"
  actor_id     TEXT,
  action       TEXT NOT NULL,              -- "tool_call" | "kill_switch_flip" | "exfil_block" ...
  target       TEXT,                       -- e.g. "gmail.send", "LLM_SPAWN_ENABLED"
  payload_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_log(ts);
CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_log(action, ts);

-- --- warroom_transcript: war room turns ------------------------------------
CREATE TABLE IF NOT EXISTS warroom_transcript (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  ts            TEXT NOT NULL DEFAULT (datetime('now')),
  meeting_id    TEXT NOT NULL,             -- one per /standup or /discuss invocation
  kind          TEXT NOT NULL,             -- "standup" | "discuss" | "consolidation"
  source_turn_id TEXT,                     -- shared id for atomic persistence of a round
  agent_id      TEXT,
  content       TEXT NOT NULL,
  FOREIGN KEY (agent_id) REFERENCES agents(id)
);
CREATE INDEX IF NOT EXISTS idx_warroom_meeting ON warroom_transcript(meeting_id, ts);

-- --- memory_consolidations: bookkeeping for the extraction job -------------
CREATE TABLE IF NOT EXISTS memory_consolidations (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  last_run_at  TEXT NOT NULL DEFAULT (datetime('now')),
  rows_scanned INTEGER NOT NULL DEFAULT 0,
  facts_added  INTEGER NOT NULL DEFAULT 0,
  ok           INTEGER NOT NULL DEFAULT 1,
  note         TEXT
);

-- --- suggestions: surfaced "spin up a new agent" recommendations -----------
CREATE TABLE IF NOT EXISTS suggestions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ts          TEXT NOT NULL DEFAULT (datetime('now')),
  kind        TEXT NOT NULL DEFAULT 'new_agent',
  overloaded_agent TEXT,
  body        TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'open', -- open|dismissed|actioned
  FOREIGN KEY (overloaded_agent) REFERENCES agents(id)
);
