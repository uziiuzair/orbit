# 01 Architecture

## Stack

| Layer | Choice | Why |
|---|---|---|
| Runtime | Node 22 LTS, TypeScript, ESM | Matches the global-npm install requirement; one language for CLI, daemon, UI, hooks |
| Web/UI | Next.js 15, App Router, `output: 'standalone'` | Ships inside the npm package; API routes double as the local HTTP API |
| DB | SQLite via `better-sqlite3`, WAL mode | Single file, synchronous, fast for one user; `node:sqlite` is still experimental in Node 22 so not default (revisit in Node 24) |
| Migrations | Plain SQL files in `packages/db/migrations/NNN_*.sql`, applied by version table | No ORM in the hot path; DDL is the spec |
| Scheduler | `croner` inside the daemon | No second process, no launchd calendar entry to drift from config |
| Process | `orbit start` installs a launchd LaunchAgent (macOS) or systemd user unit (Linux) that runs `orbit daemon` with KeepAlive | Survives terminal close and reboot; `orbit start --foreground` for dev |
| Logging | `pino` to `~/.orbit/out/<date>/orbit.log` plus stdout in foreground | Rotated by date folder, grep-able |
| Validation | `zod` for config, collector payloads and model output | Same schema object feeds structured-output requests and the validator |
| MCP | `@modelcontextprotocol/sdk` for the Orbit MCP server and for client calls to provider-registered servers | One SDK both directions |

Nothing in the stack is source-available. `better-sqlite3` is MIT, `croner` MIT, `pino` MIT, `zod` MIT, MCP SDK MIT, Next.js MIT.

## Processes

```
orbit (CLI)  ── one-shot commands; talks to the daemon over http://127.0.0.1:7331 when it is up,
                otherwise opens the DB directly for read-only commands
orbit daemon ── long-lived: Next.js server + croner scheduler + collector runner + MCP client pool
orbit mcp    ── stdio MCP server spawned by Claude Code / Codex; opens the DB read-only
agent run    ── per venture, on a trigger only (D15): the Next server's BriefingQueue spawns a headless
                `claude -p` whose only tools are `orbit agent-tools` (exec, read_file behind the
                command proxy in packages/proxy, inside sandbox-exec on macOS) and three Gmail reads
hooks/*.mjs  ── tiny scripts invoked by coding-agent hooks; POST to the daemon, fall back to
                appending JSONL to ~/.orbit/inbox/ if the daemon is down (drained next run)
```

The daemon binds 127.0.0.1 only. There is no auth on the local API by design; if a remote UI is ever wanted it goes behind Tailscale, not a login page.

## Pipeline (nightly, default 05:00 local)

```
collect    every enabled venture_source, idempotent, cursor per source
attribute  rules ladder -> event_ventures; residual -> model classifier (batched) or review queue
snapshot   metric_snapshot upserts; first run backfills 90 days where the provider gives a series
select     per venture: email candidates (metadata + snippet), ledger window, agent sessions
narrate    one structured-output request per venture per task via the configured provider
validate   id membership, quote substring, Sent-lane demotion, tier computation, dropped counts
render     DB rows (brief, timeline) + Obsidian projection + UI cache bust
```

Every stage is a pure function of (DB, config, clock) and can be re-run with `orbit run <stage> --date YYYY-MM-DD`. Stage outputs are written to `~/.orbit/out/<date>/<stage>.json` before the DB is touched, so a failed run is inspectable.

Besides the pipeline, the server's live loop collects git every 60 seconds (D14) and feeds a one-at-a-time briefing queue (D15). A briefing run starts only after a venture has been quiet for 20 minutes following new activity, nightly for ventures whose briefing is stale, weekly for the rest, or on Refresh and `orbit brief`. No heartbeats, no polling agents, nothing thinking between triggers.

## Venture join key

`~/ooozzy/<folder>` is the only convention Orbit relies on. `ventures.yml` maps folder globs to a venture id (`arlo*` -> `arlo`, `founders-circle*` -> `founders-circle`, `presence*` -> `presence`). Every coding agent exposes a working directory (Claude Code `cwd`, Codex `session_meta.cwd`, Cursor `workspace_roots`, OpenCode `session.directory`), so the code lane attributes at confidence 1.0 with no model involved.

## UI surfaces (Next.js routes)

| Route | Content |
|---|---|
| `/` | The orbit: you at the centre, each venture placed by how recently you touched it (inner ring this week, outer ring drifting), sized by 90-day activity, a halo when momentum has gone quiet, a line between ventures worked on the same days; dossier per venture beside it. See D13 |
| `/ventures` | The roster: one row per venture with a 26-fortnight activity ribbon; choose what the orbit tracks, add git repos no venture claims (D14), map GA properties; "Connect Google Analytics" until `orbit connect ga` is done |
| `/v/[id]` | One venture: the briefing (sentence, paragraph, waiting on you), the lane map computed from git, traffic from GA, inbox threads, each claim with its sources; Refresh queues a run |
| `/brief/[date]` | Cross-venture brief for a day, with coverage line per venture |
| `/timeline` | Global ledger, filterable by venture/type/source, FTS search |
| `/review` | Attribution review queue (`venture_id = 'unknown'` or confidence < threshold) |
| `/settings` | Provider, connectors, schedule, vault path; secrets are never displayed |
| `/api/*` | Local HTTP API used by the CLI and hooks (see 06) |

## Ports and files

- HTTP: `127.0.0.1:7331` (configurable `config.port`)
- DB: `~/.orbit/orbit.sqlite` (+ `-wal`, `-shm`)
- GA token: `~/.orbit/tokens/ga-<account>.json`; non-secret property list: `~/.orbit/ga-properties.json`
- Agent runs: raw stream and MCP config in `~/.orbit/out/<date>/agent-<venture>-<run>.jsonl`, `mcp-<run>.json`
- Hook inbox: `~/.orbit/inbox/*.jsonl` when the daemon is down
- launchd label: `fyi.ooozzy.orbit`
