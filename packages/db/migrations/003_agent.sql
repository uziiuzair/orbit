-- 003 agent runs and observations. Briefings cite observation ids; see docs/02.
CREATE TABLE agent_run (
  id          TEXT PRIMARY KEY,     -- ULID
  venture_id  TEXT NOT NULL,
  trigger     TEXT NOT NULL CHECK (trigger IN ('activity','nightly','weekly','manual')),
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  status      TEXT NOT NULL CHECK (status IN ('running','ok','failed','partial')),
  provider    TEXT NOT NULL,
  model       TEXT,
  turns       INTEGER,
  cost_usd    REAL,
  error       TEXT
);
CREATE INDEX idx_agent_run_venture ON agent_run(venture_id, started_at DESC);

CREATE TABLE observation (
  id          TEXT PRIMARY KEY,     -- ULID; briefings cite these ids
  run_id      TEXT NOT NULL REFERENCES agent_run(id),
  seq         INTEGER NOT NULL,     -- 1-based, per run
  tool        TEXT NOT NULL,
  input       TEXT NOT NULL,        -- JSON
  output      TEXT NOT NULL,        -- capped at 200 KB (UTF-8 bytes)
  output_hash TEXT NOT NULL,        -- sha256 hex of the full, uncapped output
  created_at  TEXT NOT NULL,
  UNIQUE (run_id, seq)
);
