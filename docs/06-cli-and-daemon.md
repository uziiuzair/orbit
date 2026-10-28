# 06 CLI, daemon, packaging

## Package

```
@ooozzy/orbit
  bin: { "orbit": "dist/cli.js" }
  files: dist/, .next/standalone/, .next/static/, public/, migrations/, hooks/
  engines: node >= 22
```

- Monorepo (pnpm workspaces) during development: `apps/web` (Next.js), `packages/{cli,daemon,db,llm,collectors,attribute,brief,mcp,hooks}`. Published as one package by a build step that copies the Next standalone output and the compiled packages into `dist/`.
- `orbit doctor` also reports the `claude` CLI and its login (`claude auth status`, no model call), whether `sandbox-exec` is available, and whether a GA token exists ("not connected" is not an error).
- `better-sqlite3` ships prebuilt binaries for macOS arm64/x64 and Linux; `orbit doctor` verifies the native module loads and prints the rebuild command if not.
- Next.js standalone needs `.next/static` and `public` beside `server.js`; the build script asserts both exist before `npm publish`.

## CLI (`packages/cli`, built on `commander`)

```
orbit init [--hooks] [--gate <venture>] [--vault <path>]
orbit start [--foreground] | stop | restart | status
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
orbit open            # opens http://127.0.0.1:7331
orbit logs [--date]   # tails out/<date>/orbit.log
```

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

### macOS (launchd)

`~/Library/LaunchAgents/fyi.ooozzy.orbit.plist`:

```xml
<key>Label</key><string>fyi.ooozzy.orbit</string>
<key>ProgramArguments</key><array><string>/path/to/node</string><string>/path/to/orbit/dist/cli.js</string><string>daemon</string></array>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>StandardOutPath</key><string>~/.orbit/out/launchd.out.log</string>
<key>StandardErrorPath</key><string>~/.orbit/out/launchd.err.log</string>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string></dict>
```

- `orbit start` resolves the absolute node and script paths at install time (nvm/volta paths are not on launchd's PATH), writes the plist, runs `launchctl bootstrap gui/$(id -u) <plist>`.
- `orbit stop` runs `launchctl bootout gui/$(id -u)/fyi.ooozzy.orbit`.
- Sleep: a 05:00 job does not fire if the Mac is asleep. `orbit doctor` prints a `sudo pmset repeat wakeorpoweron MTWRFSU 04:55:00` suggestion; Orbit does not run it. Unverified whether croner inside a launchd KeepAlive process catches up after wake; the daemon therefore checks on wake (`powerMonitor` is Electron-only, so it polls `last_run_at` every 5 minutes and runs a missed daily job once if more than 20h have passed).

### Linux (systemd user unit)

`~/.config/systemd/user/orbit.service` with `Restart=always`, `WantedBy=default.target`; `loginctl enable-linger` noted in `doctor`.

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
  "ooozzyRoot": "~/ooozzy",
  "hooks": { "claudeCode": true, "codex": false, "cursor": false },
  "privacy": { "sendBodies": false, "maxSnippetChars": 200 },
  "agent": { "maxTurns": 40, "timeoutMs": 600000, "maxBudgetUsd": null },
  "fix": { "open": "auto" }
}
```

`fix.open` picks where a Fix session opens: `auto` (Conduit when its v2 command line tool is on PATH, else Terminal on macOS, else a command to copy), `conduit`, `terminal` or `copy`.

Secrets are never in `config.json`.
