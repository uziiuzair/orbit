# Orbit

A local-first cockpit for a founder who runs several products at once.
One daemon, one SQLite file, one page per venture, one brief per morning.

Orbit answers three questions every day without a resident agent:

1. **What are the numbers on each product right now?** Revenue, traffic, uptime, deploys, pipeline, agent spend, snapshotted nightly so trends exist.
2. **What needs me today?** A per-venture brief built from emails, repos and coding-agent sessions, where every line cites a verified event id and carries a trust tier.
3. **What did I do last on X?** A timeline narrated from an append-only event ledger, never from a model's memory.

Design rule: **the model phrases, it never retrieves and never asserts.** Collectors write the ledger, SQL selects the window, the model returns ids it was given, a validator drops anything it cannot trace.

## Install

Requirements:

- Node 22 or newer, and git.
- The Claude Code CLI, logged in (`claude auth status` should say so). Briefings run through it.
- Gmail, if you want email in briefings: connect it as a connector in your Claude account. Orbit only ever reads it.
- macOS for the command sandbox around briefing runs. Linux works without the sandbox (untested); `orbit doctor` says which you have.

```bash
npm i -g @ooozzy/orbit     # package is scoped; the binary is plain `orbit`
orbit init                 # creates ~/.orbit; needs no projects folder
orbit add ~/code/my-app    # add a project from any folder (repeat per project)
orbit doctor               # checks node, git, claude and its login, the sandbox, the database
orbit start                # runs in the background, now and at every login
orbit open                 # http://127.0.0.1:7331
```

`orbit init --root <dir>` is optional: it saves `projectsRoot` and scaffolds `ventures.yml` from the git repos in that folder. `orbit add <folder> [--venture <id>] [--name <name>]` takes any absolute or `~` path, stores its real path once, and warns (but still adds it) when the folder has no `.git`. `orbit start` installs a launchd agent (macOS) or a systemd user unit (Linux) that keeps Orbit running with no terminal open and starts it again at login; `orbit stop` removes it. `orbit start --foreground` runs it in the terminal instead.

`orbit` and `orbit-cli` are taken on npm (checked 2026-10-27). `@ooozzy/orbit` is free. The `bin` entry is still named `orbit`.

## Commands

| Command | What it does |
|---|---|
| `orbit init [--root <dir>] [--vault <dir>]` | Create `~/.orbit/` and the DDL; with `--root`, scaffold `ventures.yml` from that folder's repos |
| `orbit add <folder> [--venture <id>] [--name <name>]` | Add a project from any folder, as a new venture or to one you have (`--venture`) |
| `orbit doctor` | Check node, better-sqlite3, git, `~/.orbit`, config, ventures, secrets permissions, database integrity, the claude CLI and its login, the sandbox, the background service, Google Analytics |
| `orbit start [--foreground]` | Run Orbit (web server and nightly schedule) in the background, now and at every login. With `--foreground`, in this terminal |
| `orbit stop` | Stop the background service and keep it from starting at login |
| `orbit restart` | Restart the background service, picking up a new Node or Orbit install |
| `orbit status` | Whether the service runs and the web server answers |
| `orbit daemon [start\|stop\|restart\|status]` | The same four commands; plain `orbit daemon` starts |
| `orbit open` | Open the cockpit in the browser; says so when Orbit is not running |
| `orbit run <collect\|attribute\|snapshot\|select\|narrate\|validate\|render\|all> [--date YYYY-MM-DD]` | Run a pipeline stage now, in the foreground |
| `orbit connect ga` | Sign in to Google Analytics (read-only) for the traffic block |
| `orbit brief <venture>` | Run a venture's briefing now and print the validation report (spends model usage) |
| `orbit dig <issue>` | Dig into one issue now and print the validated result (spends model usage) |
| `orbit --version` | Print the installed version |

## Layout on disk

```
~/.orbit/
  orbit.sqlite        WAL; registry, snapshots, ledger, briefs
  ventures.yml        source of truth for venture ids and attribution rules
  config.json         provider, port, schedule, vault path, projectsRoot (null by default)
  secrets.env         API keys, chmod 600, never synced
  out/YYYY-MM-DD/     raw provider responses, validator reports, logs
<any folder>/         repos you added with `orbit add`; the folder is the join key for every coding agent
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

Built so far: phase 0 scaffold (db + DDL, `init`, `doctor`, `run`, `start --foreground`), the `git` collector, the deterministic rungs of the attribution ladder, the orbit dashboard, the Ventures roster, the venture page (briefing, lane map, traffic, inbox), the briefing agent behind the command proxy with its sandbox, Gmail reads through the Claude Code connector, and the Google Analytics collector, and the background service (launchd, systemd). Not yet: other collectors, the cross-venture daily brief and timeline narration, the Orbit MCP server, hooks.

## Releasing

Publishing is the owner of the `@ooozzy` npm scope's job, by hand. Publish the exact bytes the pack check passed, never a fresh rebuild: plain `npm publish` runs `prepack`, which rebuilds `dist/`.

Either publish the tarball CI checked (the `orbit-tarball` artifact of the macOS `pack` job):

```bash
npm publish ooozzy-orbit-<version>.tgz --access public
```

or build, check and publish from the same tree, skipping the rebuild:

```bash
pnpm build:dist && pnpm pack:check && npm publish --ignore-scripts --access public
```

`pnpm pack:check` uses a temp prefix and a temp HOME, a stub `claude` and no model call, and fails if any shipped file holds the builder's repo path or home folder. `prepack` stays for a plain `npm pack`. Details of what the tarball holds are in [docs/06-cli-and-daemon.md](docs/06-cli-and-daemon.md).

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
