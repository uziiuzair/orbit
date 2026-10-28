# 07 Build plan

The order is deliberate: the ledger must be true before anything narrates it. No model call until phase 2.

## Phase 0: scaffold (first evening)

- pnpm monorepo, TypeScript strict, ESM, `apps/web` (Next 15 standalone), `packages/*` as listed in 06.
- `packages/db`: migrations runner, DDL from 02, `open()` with WAL + foreign keys, typed query helpers.
- `packages/cli`: `init`, `doctor`, `start --foreground`, `run` wiring (stages can be no-ops).
- `orbit init` scaffolds `~/.orbit/` and an empty `ventures.yml` (or one from a `--root` folder); `orbit add <folder>` adds projects from anywhere.
- CI: typecheck, vitest on db and validator, and a `pack` job that installs the tarball clean and runs it.
- Distribution (done, 2026-10-28): the tarball is built by `pnpm build:dist`, checked by `pnpm pack:check` and installs globally into a clean temp prefix with `orbit doctor` passing. `pnpm pack:check` passed on macOS on 2026-10-28; the Ubuntu leg of the CI job is configured but has not run yet. Not yet published to npm.

## Phase 1: ledger and numbers (first weekend)

Collectors: `git`, `github`, `claude-code` (hooks + one-time backfill), `ccusage`, plus whichever numbers apply per venture (Stripe fallback path, Umami or Plausible, Uptime Kuma, Vercel/Coolify). 90-day backfill where a series exists.

Attribution: rules ladder only (no model). Review queue in the UI over `venture_id = 'unknown'`.

UI: `/` grid with latest numbers and sparklines, `/v/[id]` with timeline from SQL, `/timeline` with FTS, `/review`.

Daemon: launchd install, nightly `collect -> attribute -> snapshot`. Done when "what happened on Arlo last week" is answerable from the UI with no model involved.

## Phase 2: brief and narration (weeks 1 to 2)

- `packages/llm`: provider interface, `claude-cli` and `anthropic` adapters first (the two the founder uses daily), then `codex-cli` and `openai`. `orbit provider doctor` checks each.
- Connectors: Gmail and Calendar via `provider-mcp` (agent collector) when provider is a CLI; Orbit OAuth path for API providers. Sent lane.
- `packages/brief`: selection SQL, collapse, importance, prompt contract, schema, validator, tiers, provenance, coverage line.
- `packages/mcp`: `orbit mcp` read-only server; register with Claude Code and Codex.
- Obsidian projection.
- UI: `/brief/[date]`, brief and validator report on `/v/[id]`, "unverified claims" list, tier badges everywhere.
- Codex and Cursor hooks.

## Phase 3: compounding (later)

- Write-back: Gmail labels via filters, calendar `extendedProperties.private.venture`, `prepare-commit-msg` trailer hook.
- Stripe Analytics API when preview/GA access exists; bump `definition_version`.
- Twenty and Chatwoot panels when a venture has the volume.
- Light hourly `collect` for code and uptime lanes.
- OTEL sink for live agent cost (`claude_code.cost.usage` with a `venture` resource attribute).
- Local model mode (Ollama) for collect/classify after measuring on real prompts; pin low thinking.
- Graphiti for cross-venture people and company facts, `group_id = venture_id`, each fact traceable to `event_id`. Needs Neo4j or FalkorDB; not before the ledger is stable.
- Publish `@ooozzy/orbit` to npm (packaging is ready, the owner runs `npm publish --access public`); `npx @ooozzy/orbit init` as the zero-install path.

## Definition of done per phase

| Phase | Test |
|---|---|
| 0 | `npm pack` installs globally on a clean machine and `orbit doctor` passes. Met on macOS (`pnpm pack:check` passed); Ubuntu CI not yet run; not yet published |
| 1 | Nightly run produces snapshots and events for every active venture; UI answers last-week questions; zero model calls in logs |
| 2 | Brief for every venture every morning; validator report shows rejected ids = 0 on a clean day and > 0 on a seeded bad day (test fixture); tiers render |
| 3 | A corrected attribution appears as a Gmail label / calendar property / commit trailer and is re-attributed at 1.0 next run |

## Do not bother (carried from research)

Paperclip (resident heartbeats, no oversight), Gas Town, Vibe Kanban (sunsetting), Superset (ELv2), screenpipe / Dex / cc-transcript / claudia (non-commercial licences), Midday (AGPL non-commercial), Dataview (use Bases), GitHub Events API, Gmail Pub/Sub, Airbyte/PyAirbyte, n8n/Activepieces for a 300-line pipeline, Stripe Sigma/Data Pipeline, Mem0 for provenance, Letta as a service, desktop scheduled tasks for nightly work, and any "MultiMRR"/"FounderDash"/"kungfu" fork (no verifiable repos).
