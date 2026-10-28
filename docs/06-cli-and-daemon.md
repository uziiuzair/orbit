# 06 CLI, daemon, packaging

## Package

```
@ooozzy/orbit
  bin: { "orbit": "dist/cli.js" }
  files: dist/, README.md, LICENSE
  engines: node >= 22
  dependencies: better-sqlite3 (the only runtime dependency)
```

What `npm pack` ships, as assembled by `scripts/build-dist.mjs` (also run by `prepack`):

```
dist/cli.js         the CLI, one esbuild ESM bundle on plain node; better-sqlite3 stays external
dist/migrations/    packages/db/migrations
dist/sandbox.sb     the macOS sandbox profile for briefing runs
dist/web/           the Next standalone server: server.js, .next/, .next/static, public/,
                    and a flat node_modules with no symlinks
dist/BUILD_INFO.json  version, git sha, build date
dist/THIRD_PARTY_NOTICES  name, version, licence and licence text of each package bundled
                    into dist/cli.js (dist/web/node_modules keeps each package's own files)
```

Next writes the builder's absolute repo path into `server.js`, its manifests and its chunks. `build-dist` rewrites every copy to `/orbit-build`, the same string everywhere so module ids still match, and deletes `apps/web/.next/BUILD_ID` so the checkout's daemon keeps running `next dev`. The CLI's `--version` is package.json's, baked in with esbuild's `define` (a checkout reads package.json).

- Monorepo (pnpm workspaces) during development: `apps/web` (Next.js), `packages/{cli,daemon,db,llm,collectors,attribute,brief,mcp,hooks}`. Published as one package. `hooks/` is future work and ships nothing.
- No native binary ships. One tarball serves every platform: `better-sqlite3` is a normal dependency that npm builds or fetches for the user's machine, and the standalone server resolves it from the package's own `node_modules`. `sharp`, its `@img/*` binaries and `typescript` are pruned from `dist/web` (image optimisation is off in `next.config.ts`).
- Finding its own files: `packageRoot()` and `assetPath()` in `packages/db/src/package-root.ts` locate `migrations`, `sandbox.sb` and `web` for both an installed package and a checkout, and are the only place that knows the layout. They never use `import.meta.url`, which inside the Next bundle points into `.next/server/chunks`. The daemon passes `ORBIT_PKG` to its web child.
- `orbit doctor` also reports the `claude` CLI and its login (`claude auth status`, no model call), the sandbox, and whether a GA token exists ("not connected" is not an error). The sandbox check passes off macOS ("not on macOS; agent commands run behind the command policy only") and fails only on a Mac without `/usr/bin/sandbox-exec`.
- `orbit doctor` verifies that `better-sqlite3` loads; if not, it prints the command that compiles it from source: `npm run build-release --prefix "<package>/node_modules/better-sqlite3"`. better-sqlite3 13 ships prebuilt binaries and no install script, so `npm rebuild` does nothing; the compiled `build/Release` binary is what it loads when no prebuilt one fits.

### Release checks

`pnpm build:dist && pnpm pack:check`. The check packs the tarball, asserts its file list against an allowlist (no env or secrets files, no `.superpowers/` or `.claude/`, no tests or fixtures), requires `dist/THIRD_PARTY_NOTICES`, unpacks it and fails if any file holds the builder's repo root or home folder, installs it with `npm i -g` into a temp prefix with a temp HOME, then runs `orbit --version` (must equal package.json's), `orbit init`, `orbit add`, `orbit doctor` (no FAIL line on any OS), doctor's rebuild hint end to end (prebuilt binaries hidden, the printed command run, doctor passing again), a licence check on the installed production tree, the agent-tools server over MCP, and `orbit start --foreground` with page requests that open the database. A stub `claude` stands in for the real one, so no model runs. CI runs it as the `pack` job on macOS and Ubuntu; with `ORBIT_PACK_OUT` set the check copies the tarball it passed there, and the macOS job uploads it as the `orbit-tarball` artifact.

### Publishing

Run by the owner of the `@ooozzy` scope. Agents and CI never publish. Publish the bytes the check passed: plain `npm publish` runs `prepack`, which rebuilds `dist/`, so use one of

- the CI artifact: `npm publish ooozzy-orbit-<version>.tgz --access public`
- the same tree: `pnpm build:dist && pnpm pack:check && npm publish --ignore-scripts --access public`

`prepack` stays so a plain `npm pack` still builds `dist/`.

## CLI (`packages/cli`, built on `commander`)

```
orbit init [--root <path>] [--vault <path>]   # --hooks and --gate <venture> are future work, not in this release
orbit add <folder> [--venture <id>] [--name <name>]
orbit start [--foreground] | stop | restart | status
orbit daemon [start|stop|restart|status]   # the same; plain `orbit daemon` starts
orbit serve           # hidden; what the service runs: web server and schedule, attached to nothing
orbit run <collect|attribute|snapshot|select|narrate|validate|render|all> [--date YYYY-MM-DD] [--venture <id>]
orbit provider use <claude-cli|codex-cli|anthropic|openai> [--model <m>] [--task <brief|narrate|classify|collect>]
orbit provider doctor
orbit connect ga     # Google Analytics, read-only; needs ORBIT_GA_CLIENT_ID and ORBIT_GA_CLIENT_SECRET in secrets.env
orbit connect <gmail|gcal|github|stripe|paddle|polar|lemonsqueezy|umami|plausible|posthog|kuma|gatus|upptime|vercel|coolify|dokploy|twenty|chatwoot> [--venture <id>] [--via <claude|codex|orbit>]
orbit venture add <id> [--folders <glob,...>] | list | edit
orbit review [--venture <id>]
orbit brief <venture>  # one briefing run now (trigger "manual"); prints status, model, turns, cost, reads per tool and the validation report
orbit agent-tools --run <id> --venture <id>   # hidden; the agent run's only MCP server (exec, read_file), spawned by the runner
orbit mcp
orbit doctor
orbit open            # opens http://127.0.0.1:7331, or says Orbit is not running
orbit logs [--date]   # tails out/<date>/orbit.log
```

`orbit init` never needs a projects root. With `--root <path>` (saved as `projectsRoot`) or a root already in `config.json`, it scaffolds `ventures.yml` from the folders there; otherwise, or when that folder does not exist, it writes a `ventures.yml` holding only comments that point at `orbit add`.

`orbit add <folder>` adds a project from anywhere on disk. The path may use `~`, be relative to the current directory, contain spaces, end in a slash or be a symlink; it is stored once, as its absolute real path. The folder must exist and be a directory. Without `.git` it prints a warning on stderr and still adds it. Without `--venture` it creates a venture whose id is the folder name as lowercase ASCII letters, digits and hyphens (named `--name`, else from the id), and errors when that id exists (`venture <id> already exists`). With `--venture <id>` it adds the folder to that venture (`unknown venture <id>` if there is none). A folder some venture already covers, literally or through a glob, is refused (`folder already belongs to <id>`). The Ventures page's "Add a folder" field does the same. `orbit venture add <id>` stays the id-first form.

When the daemon is up, `run` and `status` go through `POST /api/run` and `GET /api/status`; otherwise `run` executes in-process and `status` reports "daemon not running".

## Daemon (`packages/daemon`)

- Starts the Next.js standalone server on `127.0.0.1:<port>`.
- Registers croner jobs from `config.schedule` (default `0 5 * * *` in the machine's local time zone; `0 */1 * * *` optional light `collect` for code and uptime lanes only).
- Hosts the briefing queue through the Next server (D15, `apps/web/lib/briefing-queue.ts`): one agent run at a time, triggered by 20 minutes of quiet after new activity, by the nightly job for stale ventures (plus every tracked venture on Mondays), and by Refresh.
- Drains `~/.orbit/inbox/*.jsonl` on start and every 5 minutes (hook events written while the daemon was down).
- Exposes:

| Route | Purpose |
|---|---|
| `GET /api/status` | version, uptime, last/next run, provider, DB size |
| `POST /api/run` `{stage, date?, venture?}` | run a stage; returns `run.id`; progress via `GET /api/run/:id` |
| `POST /api/ingest/agent` | hook endpoint for Claude Code / Codex / Cursor events |
| `GET /api/ventures`, `/api/ventures/:id/latest`, `/api/ventures/:id/series?metric&days` | UI data |
| `GET /api/brief?date&venture`, `GET /api/timeline?venture&days` | UI data |
| `GET /api/review`, `POST /api/review/:event_id` `{venture_id}` | attribution corrections (write-back queued) |

## Process management

`orbit start` installs the service and waits up to a minute for the web server to answer, printing the end of the error log if it never does. It refuses when something else already answers on the port (a foreground run or a dev server), and when the service already runs it says so; `orbit restart` reinstalls it. Install writes the file with the absolute node and CLI paths of the process that ran `orbit start` (nvm and volta paths are not on a service manager's PATH), plus that shell's `PATH` (so git, `claude` and `conduit` resolve) and `ORBIT_HOME` when set. The job runs `orbit serve` with the package root as its working directory, logging to `~/.orbit/out/service.out.log` and `service.err.log`. `orbit stop` stops the job and deletes the file: a plist left in LaunchAgents would start Orbit again at the next login. The daemon exits when its web server dies, so the service manager restarts the whole process. Code: `packages/daemon/src/service.ts`; tests run against a fake `launchctl`/`systemctl`, and test runs put refusing stubs of both on PATH.

### macOS (launchd)

`~/Library/LaunchAgents/fyi.ooozzy.orbit.plist`:

```xml
<key>Label</key><string>fyi.ooozzy.orbit</string>
<key>ProgramArguments</key><array><string>/path/to/node</string><string>/path/to/orbit/dist/cli.js</string><string>serve</string></array>
<key>WorkingDirectory</key><string>/path/to/orbit</string>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>(the installing shell's PATH)</string></dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>StandardOutPath</key><string>~/.orbit/out/service.out.log</string>
<key>StandardErrorPath</key><string>~/.orbit/out/service.err.log</string>
```

- Start: `launchctl bootout` of any old job (waiting until it is gone), write the plist, `launchctl bootstrap gui/$(id -u) <plist>`.
- Stop: `launchctl bootout gui/$(id -u)/fyi.ooozzy.orbit`, then delete the plist.
- Status: `launchctl print gui/$(id -u)/fyi.ooozzy.orbit` (state and pid).
- Sleep: a 05:00 job does not fire if the Mac is asleep. Unverified whether croner inside a launchd KeepAlive process catches up after wake; the daemon therefore polls `last_run_at` every 5 minutes and runs a missed daily job once if more than 20h have passed.

### Linux (systemd user unit)

`~/.config/systemd/user/orbit.service` with `ExecStart=<node> <cli.js> serve`, `Restart=always`, `WantedBy=default.target`. Start: write it, `systemctl --user daemon-reload`, `enable`, `restart`. Stop: `disable --now`, delete, reload. Without `loginctl enable-linger` a user unit stops at logout. Untested on a real Linux machine.

### Dev

`orbit start --foreground` runs the daemon in the terminal with pino-pretty.

## Config

```json
// ~/.orbit/config.json
{
  "port": 7331,
  "schedule": { "nightly": "0 5 * * *", "light": null },
  "provider": { "default": "claude-cli", "tasks": { "classify": "claude-cli" }, "models": {} },
  "vault": "~/Library/Mobile Documents/iCloud~md~obsidian/Documents/uziiuzair",
  "projectsRoot": null,
  "hooks": { "claudeCode": true, "codex": false, "cursor": false },
  "privacy": { "sendBodies": false, "maxSnippetChars": 200 },
  "agent": { "maxTurns": 40, "timeoutMs": 600000, "maxBudgetUsd": null },
  "fix": { "open": "auto" }
}
```

`projectsRoot` is a folder whose git repos the Ventures page suggests ("Not in your orbit yet") and `orbit init --root` scaffolds from. It defaults to `null`: no suggestions, and projects are added one folder at a time. Configs written before it existed carry `"ooozzyRoot": "~/ooozzy"`; that key is still read as a fallback when `projectsRoot` is unset, and is never written.

`hooks` and `~/.orbit/hooks/` are future work: nothing installs or reads agent hooks in this release.

`fix.open` picks where a Fix session opens: `auto` (Conduit when its v2 command line tool is on PATH, else Terminal on macOS, else a command to copy), `conduit`, `terminal` or `copy`.

Secrets are never in `config.json`.
