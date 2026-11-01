# 02 Data model

All tables live in `~/.orbit/orbit.sqlite`. Money is integer minor units plus `currency`. Rates and uptime are 0 to 1. Timestamps are RFC 3339 UTC strings. `provenance` is JSON with a fixed shape (see 05).

## Registry

```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE venture (
  id          TEXT PRIMARY KEY,            -- slug from ventures.yml: 'arlo', 'presence'
  name        TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('active','paused','sunset')),
  url         TEXT,
  folder_glob TEXT,                        -- '~/ooozzy/arlo*'
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE venture_source (
  id           INTEGER PRIMARY KEY,
  venture_id   TEXT NOT NULL REFERENCES venture(id),
  kind         TEXT NOT NULL,   -- revenue|analytics|uptime|deploy|crm|support|repo|email|calendar|agent
  provider     TEXT NOT NULL,   -- stripe|paddle|polar|lemonsqueezy|plausible|umami|posthog|uptime_kuma|gatus|upptime|vercel|coolify|dokploy|twenty|chatwoot|github|git|gmail|gcal|claude-code|codex|cursor|ccusage
  external_id  TEXT,            -- site_id / store_id / monitor_id / projectId / owner/repo / account email
  config_json  TEXT,            -- non-secret knobs
  secret_ref   TEXT,            -- env var name in secrets.env; never the value
  auth_mode    TEXT NOT NULL DEFAULT 'orbit' CHECK (auth_mode IN ('orbit','provider-mcp','none')),
  enabled      INTEGER NOT NULL DEFAULT 1
);
```

`auth_mode = 'provider-mcp'` means Orbit holds no credential; the collector runs through the model provider's MCP connector (see 03).

## Snapshots (medium table, one row per venture per metric per day)

```sql
CREATE TABLE metric_snapshot (
  venture_id    TEXT NOT NULL REFERENCES venture(id),
  metric        TEXT NOT NULL,  -- mrr_cents|arr_cents|active_subs|churn_rate|mrr_new_cents|mrr_churn_cents|visitors_1d|signups_1d|uptime_30d|deploy_state|deploy_age_s|open_conversations|pipeline_cents|agent_cost_usd|commits_1d|prs_merged_1d
  captured_at   TEXT NOT NULL,  -- run time truncated to day, UTC
  period_start  TEXT,
  period_end    TEXT,
  value_num     REAL,
  value_int     INTEGER,
  value_text    TEXT,
  currency      TEXT,
  source        TEXT NOT NULL,
  source_kind   TEXT NOT NULL CHECK (source_kind IN ('provider_metric','computed','scraped')),
  provenance    TEXT NOT NULL,
  PRIMARY KEY (venture_id, metric, captured_at)
);
CREATE INDEX ix_snapshot_latest ON metric_snapshot (venture_id, metric, captured_at DESC);

CREATE VIEW venture_latest AS
SELECT s.* FROM metric_snapshot s
JOIN (SELECT venture_id, metric, MAX(captured_at) captured_at
      FROM metric_snapshot GROUP BY venture_id, metric) m
USING (venture_id, metric, captured_at);
```

Upsert: `INSERT ... ON CONFLICT(venture_id, metric, captured_at) DO UPDATE SET value_num=excluded.value_num, value_int=excluded.value_int, value_text=excluded.value_text, provenance=excluded.provenance`.

## Ledger (append-only, CloudEvents-shaped)

```sql
CREATE TABLE events (
  event_id      TEXT PRIMARY KEY,   -- ULID at ingest
  source        TEXT NOT NULL,      -- 'github://uziiuzair/arlo' | 'git://~/ooozzy/arlo' | 'gmail://business@...' | 'gcal://primary' | 'claude-code://<host>' | 'codex://<host>' | 'cursor://<host>' | 'stripe://acct_..' | 'vercel://prj_..'
  source_ref    TEXT NOT NULL,      -- sha | gmail message id | gcal event id | evt_.. | session_id | deployment uid
  type          TEXT NOT NULL,      -- git.commit | github.pr.opened | github.pr.merged | github.check.completed | deploy.succeeded | deploy.failed | email.received | email.sent | calendar.event | agent.session | agent.file_edit | payment.received | subscription.changed | metric.threshold
  ts            TEXT NOT NULL,
  ts_end        TEXT,
  observed_at   TEXT NOT NULL,
  actor         TEXT,               -- 'me' | a teammate's git name, else email | 'claude-code' | 'codex' | 'cursor'
  subject       TEXT,               -- repo path | threadId | PR number | invoice id
  title         TEXT,
  body          TEXT,               -- searchable, capped 2000 chars, never full MIME
  payload       TEXT NOT NULL,      -- upstream JSON verbatim
  payload_hash  TEXT NOT NULL,
  schema_ver    INTEGER NOT NULL DEFAULT 1,
  UNIQUE (source, source_ref)
);
CREATE INDEX idx_events_ts ON events(ts);
CREATE VIRTUAL TABLE events_fts USING fts5(title, body, content='events', content_rowid='rowid');

CREATE TABLE event_ventures (
  event_id      TEXT NOT NULL REFERENCES events(event_id),
  venture_id    TEXT NOT NULL,      -- slug | 'personal' | 'unknown'
  confidence    REAL NOT NULL,
  method        TEXT NOT NULL,      -- rule:trailer|rule:path|rule:repo|rule:domain|rule:alias|rule:thread|rule:calendar|rule:account|llm:<model>|manual
  rule_id       TEXT,
  decided_at    TEXT NOT NULL,
  superseded_by TEXT,               -- never delete, supersede
  PRIMARY KEY (event_id, decided_at)
);
CREATE INDEX idx_ev_venture ON event_ventures(venture_id, superseded_by);

CREATE TABLE sync_state (
  source        TEXT PRIMARY KEY,
  cursor        TEXT,               -- historyId | syncToken | ETag | last sha | byte offset
  last_run_at   TEXT,
  last_status   TEXT,
  last_error    TEXT
);
```

Ingest: `INSERT INTO events (...) ON CONFLICT(source, source_ref) DO UPDATE SET payload=excluded.payload, payload_hash=excluded.payload_hash, observed_at=excluded.observed_at WHERE events.payload_hash <> excluded.payload_hash`.

## Agent sessions (enrichment over the ledger)

```sql
CREATE TABLE agent_session (
  event_id      TEXT PRIMARY KEY REFERENCES events(event_id),
  agent         TEXT NOT NULL,      -- claude-code|codex|cursor|opencode|gemini
  cwd           TEXT NOT NULL,
  git_branch    TEXT,
  files_touched TEXT,               -- JSON array
  last_message  TEXT,               -- last_assistant_message, capped 4000
  tokens_in     INTEGER, tokens_out INTEGER, cost_usd REAL,  -- from ccusage, API-equivalent estimate
  tier          TEXT CHECK (tier IN ('claimed','evidenced','verified')),
  tier_basis    TEXT                -- JSON: commits found, PR, checks, deploy
);
```

## Briefs and narration

```sql
CREATE TABLE brief (
  venture_id    TEXT NOT NULL,
  date          TEXT NOT NULL,
  provider      TEXT NOT NULL,      -- claude-cli|codex-cli|anthropic|openai
  model         TEXT,
  input_ids     TEXT NOT NULL,      -- JSON array of event ids sent
  raw_json      TEXT NOT NULL,      -- model output before validation
  valid_json    TEXT NOT NULL,      -- after validator
  report        TEXT NOT NULL,      -- validator report JSON (dropped, demoted, rejected ids)
  cost_usd      REAL,
  created_at    TEXT NOT NULL,
  PRIMARY KEY (venture_id, date)
);

CREATE TABLE run (
  id            TEXT PRIMARY KEY,   -- ULID
  stage         TEXT NOT NULL,
  started_at    TEXT NOT NULL, finished_at TEXT,
  status        TEXT NOT NULL,      -- ok|failed|partial
  summary       TEXT                -- JSON counters
);
```

## Agent runs and observations

A per-venture agent run records every tool call as an observation. Briefings cite observation ids in `brief.input_ids`. Retention: `pruneObservations` keeps every observation cited by each venture's latest brief plus all observations of that venture's last 3 runs, plus every observation cited by each issue's latest dig, and deletes the rest.

```sql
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
```

## Issues

Briefings rewrite `waiting_on_you` every run, so History needs an identity that survives. Facts issues use `facts:<venture id>:<key>` as id, so two ventures never share one; agent issues get a ULID from code. These tables are written by code from validated output, like `brief`; they are not ledger. `agent_run.trigger` gains `'dig'` (migration 004 rebuilds `agent_run`, since SQLite cannot alter a CHECK).

```sql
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
  worktree    TEXT,                 -- worktree slug (.claude/worktrees/<slug>); null when not a git repo
  brief_path  TEXT NOT NULL         -- ~/.orbit/handoffs/<id>.md
);
```

## Secrets

Never in the DB. `~/.orbit/secrets.env` (chmod 600) holds API keys; `venture_source.secret_ref` names the variable. OAuth refresh tokens that Orbit itself owns go in `~/.orbit/tokens/<provider>-<account>.json` (chmod 600). Provider-native connectors hold nothing in Orbit at all.
