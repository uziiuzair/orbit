# 08 Decisions

Short ADR log. Add an entry when a decision here changes.

## D1 One SQLite file, no server DB
Single user, local-first, WAL is enough. Postgres only if Orbit is ever multi-user, which is not a goal.

## D2 Next.js + TypeScript end to end
Founder constraint: `npm i -g` install, one binary. A Python pipeline would mean two runtimes and a worse install story. Next.js standalone bundles into the package.

## D3 Daemon under launchd, scheduler in-process
The server must survive terminal close. launchd KeepAlive gives restart and boot; croner inside the daemon avoids a second schedule to keep in sync. No pm2 (extra global dependency, its own daemon).

## D4 No resident agents, no heartbeats
The Paperclip lesson: cost and oversight both fail when a process thinks between runs. Orbit runs stages on a schedule and is otherwise an HTTP server.

## D5 Model phrases, code verifies
Ids in, ids out; validator between model and user; tiers computed from ledger columns. The model never sets a tier, never emits a URL, never writes to the ledger.

## D6 Provider-native auth for connectors when a CLI is the provider
Founder constraint. Gmail and Calendar are reached through the CLI's own MCP connectors; Orbit holds no Google token in that mode. Consequence: email collection is an agent collector (list, not judge) with completeness checks. Orbit-owned OAuth is the fallback for API-key providers.

## D7 Orbit exposes itself as a read-only MCP server
So Claude Code and Codex can ask the cockpit questions in normal sessions. No write tools; corrections go through the UI or CLI.

## D8 Folder name is the venture join key
`~/ooozzy/<product>` already exists and every coding agent reports a cwd. One glob per venture in `ventures.yml`; no agent-side configuration.

## D9 Append-only ledger, revisable attribution
`events` never updated except on upstream payload change; `event_ventures` rows are superseded, never deleted. Corrections are history.

## D10 License policy
MIT for Orbit. Dependencies must be OSI-approved permissive or weak copyleft used unmodified. No Elastic, FSL, BSL, PolyForm. Checked in CI with `license-checker`.

## D11 Secrets
`~/.orbit/secrets.env` and `~/.orbit/tokens/` only, chmod 600, never in the DB, never in prompts, never in the vault.

## D12 Obsidian is a projection
The vault is written, never read. Deleting it loses nothing. Bases over properties; no Dataview.

## D13 The dashboard is an orbit, in Arlo's Dayline
Founder direction (2026-10-27). `/` ports Arlo desktop's people orbit (d3-force, radial bands) with ventures in place of people: ring = days since the last attributed event, drift = position inside that window, size = log of 90-day events, halo = 5+ events in 90 days then 14+ days of silence, line = 3+ shared active days in 30. Every encoding is a SQL count over the ledger (`packages/db/src/orbit.ts`), never a model judgement. The visual system is Dayline, ported from `~/ooozzy/arlo-desktop/app/src/dayline/`; keep the copy in `apps/web/components/dayline/` in step with it. The numbers grid moves to `/v/[id]` when snapshots exist.

## D14 The server keeps the code lane live
Founder direction (2026-10-27): the dashboard is a live server on the founder's Mac, not a nightly snapshot. While the Next server runs it collects and attributes the git lane on boot and every 60 seconds (`apps/web/lib/live.ts`), and open pages re-read every 30 seconds and on focus. This narrows D4 rather than reversing it: no model calls and no thinking between runs, only an incremental `git log` per repo. Lanes with API cost or rate limits stay on the nightly schedule. Choosing what is tracked is done in the UI at `/ventures`, which edits `ventures.yml` with comments preserved (`track: false` keeps a venture's rules and history but stops collecting and drawing it).

## Open questions (verify at build time)
- Claude Code `-p` structured output flag and envelope field names on the installed version.
- Codex `exec --output-schema` and JSONL event names on the installed version.
- `StatusCheckRollup.state` enum values from a live repo.
- Whether croner catches up a missed 05:00 after sleep under launchd; the 20h fallback check is the safety net.
- Plausible CE Stats API availability; Stripe Analytics API access and limits.
- `better-sqlite3` vs `node:sqlite` once Node 24 is the floor.
