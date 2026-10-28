-- 004 issue identity, sightings, digs and hand-offs; agent_run.trigger gains 'dig'.
-- SQLite cannot alter a CHECK, so agent_run is rebuilt. observation.run_id references it,
-- so foreign key checks are deferred to commit, where they hold again.
PRAGMA defer_foreign_keys = ON;
CREATE TEMP TABLE agent_run_copy AS SELECT * FROM agent_run;
DROP TABLE agent_run;
CREATE TABLE agent_run (
  id          TEXT PRIMARY KEY,     -- ULID
  venture_id  TEXT NOT NULL,
  trigger     TEXT NOT NULL CHECK (trigger IN ('activity','nightly','weekly','manual','dig')),
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  status      TEXT NOT NULL CHECK (status IN ('running','ok','failed','partial')),
  provider    TEXT NOT NULL,
  model       TEXT,
  turns       INTEGER,
  cost_usd    REAL,
  error       TEXT
);
INSERT INTO agent_run SELECT * FROM agent_run_copy;
DROP TABLE agent_run_copy;
CREATE INDEX idx_agent_run_venture ON agent_run(venture_id, started_at DESC);

CREATE TABLE issue (
  id          TEXT PRIMARY KEY,     -- ULID, or 'facts:<venture id>:<key>' for facts issues
  venture_id  TEXT NOT NULL,
  origin      TEXT NOT NULL CHECK (origin IN ('facts','agent')),
  kind        TEXT NOT NULL,        -- decide|approve|push|reply|risk
  title       TEXT NOT NULL,        -- latest wording
  repo        TEXT,                 -- repo folder name when known
  first_seen  TEXT NOT NULL,
  last_seen   TEXT NOT NULL,
  resolved_at TEXT                  -- null while open
);
CREATE INDEX idx_issue_venture ON issue(venture_id, resolved_at);

CREATE TABLE issue_sighting (       -- one row per briefing (or facts read) that showed it
  issue_id    TEXT NOT NULL REFERENCES issue(id),
  seen_at     TEXT NOT NULL,
  source      TEXT NOT NULL,        -- 'brief:<agent_run id>' | 'facts'
  title       TEXT NOT NULL,
  context     TEXT NOT NULL,
  sources     TEXT NOT NULL,        -- JSON ValidSource[]
  PRIMARY KEY (issue_id, seen_at)
);

CREATE TABLE dig (
  id          TEXT PRIMARY KEY,     -- ULID
  issue_id    TEXT NOT NULL REFERENCES issue(id),
  run_id      TEXT NOT NULL REFERENCES agent_run(id),
  created_at  TEXT NOT NULL,
  valid_json  TEXT NOT NULL,        -- validated DigResult
  report      TEXT NOT NULL
);

CREATE TABLE handoff (
  id          TEXT PRIMARY KEY,     -- ULID
  issue_id    TEXT NOT NULL REFERENCES issue(id),
  created_at  TEXT NOT NULL,
  target      TEXT NOT NULL CHECK (target IN ('conduit','terminal','copy')),
  repo_path   TEXT NOT NULL,
  worktree    TEXT,                 -- slug passed to claude --worktree; null when not a git repo
  brief_path  TEXT NOT NULL         -- ~/.orbit/handoffs/<id>.md
);
