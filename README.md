# Orbit

A local-first cockpit for a founder who runs several products at once.
One daemon, one SQLite file, one page per venture, one brief per morning.

Orbit answers three questions every day without a resident agent:

1. **What are the numbers on each product right now?** Revenue, traffic, uptime, deploys, pipeline, agent spend, snapshotted nightly so trends exist.
2. **What needs me today?** A per-venture brief built from emails, repos and coding-agent sessions, where every line cites a verified event id and carries a trust tier.
3. **What did I do last on X?** A timeline narrated from an append-only event ledger, never from a model's memory.

Design rule: **the model phrases, it never retrieves and never asserts.** Collectors write the ledger, SQL selects the window, the model returns ids it was given, a validator drops anything it cannot trace.

## Install

```bash
npm i -g @ooozzy/orbit     # package is scoped; the binary is plain `orbit`
orbit init                 # creates ~/.orbit, writes ventures.yml from ~/ooozzy/*
orbit start                # installs the launchd agent and starts the daemon
open http://localhost:7331
```

`orbit` and `orbit-cli` are taken on npm (checked 2026-10-27). `@ooozzy/orbit` is free. The `bin` entry is still named `orbit`.

## Commands

| Command | What it does |
|---|---|
| `orbit init` | Create `~/.orbit/`, DDL, `ventures.yml` scaffold from `~/ooozzy/*` folders |
| `orbit start` / `stop` / `restart` | Manage the daemon (launchd on macOS, systemd user unit on Linux) |
| `orbit status` | Daemon health, last run, next run, provider in use |
| `orbit run [collect\|attribute\|snapshot\|brief\|all]` | Run a pipeline stage now, in the foreground |
| `orbit provider use <claude-cli\|codex-cli\|anthropic\|openai>` | Pick the model provider |
| `orbit connect ga` | Sign in to Google Analytics (read-only) for the traffic block |
| `orbit connect <service>` | Register a connector (provider-native MCP or Orbit-owned OAuth); only `ga` is built |
| `orbit brief <id>` | Prepare a venture's briefing now and print the validation report (spends model usage) |
| `orbit mcp` | Serve Orbit itself as an MCP server over stdio |
| `orbit review` | Open the attribution review queue |
| `orbit doctor` | Check CLIs, keys, hooks, launchd, DB integrity |

## Layout on disk

```
~/.orbit/
  orbit.sqlite        WAL; registry, snapshots, ledger, briefs
  ventures.yml        source of truth for venture ids and attribution rules
  config.json         provider, port, schedule, vault path
  secrets.env         API keys, chmod 600, never synced
  out/YYYY-MM-DD/     raw provider responses, validator reports, logs
  hooks/              scripts installed into Claude Code / Codex / Cursor hook configs
~/ooozzy/<product>/   repos; the folder name is the join key for every coding agent
<vault>/orbit/        Obsidian projection (journal + brief), never source of truth
```

## Development

```bash
pnpm install
pnpm orbit init            # ~/.orbit (set ORBIT_HOME to use another folder)
pnpm orbit run all         # collect (git) -> attribute (rules ladder); later stages are no-ops for now
pnpm dev                   # http://127.0.0.1:7331, the orbit
pnpm orbit start --foreground   # daemon: web server + nightly croner schedule
pnpm test && pnpm typecheck
```

Built so far: phase 0 scaffold (db + DDL, `init`, `doctor`, `run`, `start --foreground`), the `git` collector, the deterministic rungs of the attribution ladder, the orbit dashboard, the Ventures roster, the venture page (briefing, lane map, traffic, inbox), the briefing agent behind the command proxy with its sandbox, Gmail reads through the Claude Code connector, and the Google Analytics collector. Not yet: launchd install, other collectors, the cross-venture daily brief and timeline narration, the Orbit MCP server, hooks.

## Specs

- [docs/01-architecture.md](docs/01-architecture.md) stack, processes, ports, daemon
- [docs/02-data-model.md](docs/02-data-model.md) DDL for registry, snapshots, ledger, briefs
- [docs/03-providers-and-connectors.md](docs/03-providers-and-connectors.md) Claude CLI, Codex CLI, API keys, MCP, auth
- [docs/04-collectors.md](docs/04-collectors.md) one module per source, cursors, endpoints
- [docs/05-brief-and-timeline.md](docs/05-brief-and-timeline.md) prompts, JSON schema, validator, trust tiers
- [docs/06-cli-and-daemon.md](docs/06-cli-and-daemon.md) command surface, launchd, packaging
- [docs/07-build-plan.md](docs/07-build-plan.md) phases, first weekend to later
- [docs/08-decisions.md](docs/08-decisions.md) ADR-style log of why

Background research lives in the `uziiuzair` project: "OSS Multi-Venture Founder Platforms" (landscape) and "Founder Cockpit - Build Plan" (component research with sources).

## License

MIT. Orbit depends only on MIT/Apache/BSD packages; anything source-available (Elastic, FSL, PolyForm) is excluded by policy, see docs/08-decisions.md.
