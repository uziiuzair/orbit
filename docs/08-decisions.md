# 08 Decisions

Short ADR log. Add an entry when a decision here changes.

## D1 One SQLite file, no server DB
Single user, local-first, WAL is enough. Postgres only if Orbit is ever multi-user, which is not a goal.

## D2 Next.js + TypeScript end to end
Founder constraint: `npm i -g` install, one binary. A Python pipeline would mean two runtimes and a worse install story. Next.js standalone bundles into the package.

## D3 Daemon under launchd, scheduler in-process
The server must survive terminal close. launchd KeepAlive gives restart and boot; croner inside the daemon avoids a second schedule to keep in sync. No pm2 (extra global dependency, its own daemon).

## D4 No resident agents, no heartbeats
Amended by D15: a per-venture agent run on a trigger is allowed; a process that thinks between triggers still is not.

The Paperclip lesson: cost and oversight both fail when a process thinks between runs. Orbit runs stages on a schedule and is otherwise an HTTP server.

## D5 Model phrases, code verifies
Amended by D15: the model may choose what to read through Orbit-controlled, recorded tools; claims still have to cite what was read.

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

Founder direction (2026-10-27, later): the orbit takes a third of `/`, and "where you left off" takes the other two thirds. It is editorial, not cards: a dateline, one headline, then one entry per tracked venture touched on the founder's last working day before today (in the machine's time zone), most recently touched first, in two columns. The day, the times, the counts and which nodes wear the accent ring come from the ledger (`lastWorkingDay`). The words come from each venture's validated briefing (`left_off.did` and `left_off.next`, cited and checked like every other sentence), and only from a briefing written after that day's last event. A fresh briefing without `left_off` lends its headline and first waiting item; otherwise the entry says the briefing is on its way. Today's work appears tomorrow.

## D14 The server keeps the code lane live
Founder direction (2026-10-27): the dashboard is a live server on the founder's Mac, not a nightly snapshot. While the Next server runs it collects and attributes the git lane on boot and every 60 seconds (`apps/web/lib/live.ts`), and open pages re-read every 30 seconds and on focus. This narrows D4 rather than reversing it: no model calls and no thinking between runs, only an incremental `git log` per repo. Lanes with API cost or rate limits stay on the nightly schedule. Choosing what is tracked is done in the UI at `/ventures`, which edits `ventures.yml` with comments preserved (`track: false` keeps a venture's rules and history but stops collecting and drawing it).

## D15 The model may choose what to read, through tools Orbit controls
Founder direction (2026-10-27, venture briefing). Amends D4 and D5; spec in `docs/superpowers/specs/2026-10-27-venture-briefing-design.md`.

- **D5 becomes:** the model may choose what to read, but only through tools Orbit controls, and every read is recorded as an `observation`. Claims must cite recorded reads. "Ids in, ids out" survives: the ids are now ids of recorded observations (or lane ids and Gmail thread ids code knows about) rather than of pre-selected ledger rows. The validator drops any sentence it cannot trace and marks a source `unverified` when its quote is not a verbatim substring of the recorded output.
- **D4 becomes:** an agent runs per venture only when triggered (20 minutes of quiet after new activity, nightly when stale, weekly regardless, or Refresh and `orbit brief`), one run at a time on the machine, never continuously and never between triggers. Still not a resident process.
- **Unchanged:** the model never writes to the ledger, never sets a trust tier, never emits a URL shown to the user (links are built by code from source references), and secrets never enter prompts.

How the boundary is held, as built:
- **Two tools only.** `exec` and `read_file`, served by `orbit agent-tools` over stdio. Every call, refused or not, is recorded before its result returns, prefixed `[obs:<id>]`.
- **Command policy is an allowlist** (`packages/proxy`): `git` (read subcommands), `ls cat head tail wc file stat find rg grep du`, each with an option table; anything unnamed is refused. No shell, stdin closed, env stripped to a fixed set, paths contained to the venture's roots. Git runs with Orbit's own prefix flags (`-c core.fsmonitor=false`, `-c log.showSignature=false`, submodule, mailmap and ignore-revs overrides, `--ignore-submodules=all`) so nothing a repo configures executes.
- **OS sandbox on macOS.** `sandbox-exec` with a per-run generated profile: process-exec only of the allowlisted binaries and git-core, file-read only under the roots plus system paths, no writes, no network. Both walls apply; `orbit doctor` reports whether the sandbox is available.
- **Gmail through the founder's connector, read tools only.** `search_threads`, `get_thread`, `get_message` are allowed; every other Gmail tool and every other MCP server is denied by name. The adapter fails closed: if the run's init tool list holds anything beyond the allowed tools, the run aborts with an error naming them. Gmail results bypass Orbit's server, so briefings cite them as `gmail:<thread id>` and code repoints each to the recorded Gmail observation that holds the quote.
- **The headless run is bare of the founder's context.** It runs in an empty folder of its own (`~/.orbit/out/<date>/run-<id>/`), never the venture's repo, so a repo's `.claude/settings.json` and `.mcp.json` never load. `--no-session-persistence`, `--permission-mode dontAsk`, `--tools ""`, `--settings {"disableAllHooks":true,"autoMemoryEnabled":false}`, and `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` plus `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` in the environment. `--bare` was rejected because it never reads the subscription login. `--strict-mcp-config` is not used: it would also hide the claude.ai connector Gmail needs, so the deny list and the fail-closed check do that job.
- **A run never reads a run.** Briefings save no transcript, and any headless (`"entrypoint":"sdk-cli"`) session file under `~/.claude/projects` is left out: a session folder holding only those is not a root, `read_file` refuses one, and session activity ignores them. `exec` can still list or `cat` one inside a kept folder; with no transcripts written any more, only older ones are exposed.
- **One run at a time across processes.** `runBriefing` holds `~/.orbit/agent.lock` (created exclusively, holding its pid; a lock whose pid is dead is taken over). A run that finds it held fails with "another briefing is running".
- **Secrets are redacted from what is read.** Every tool output, recorded Gmail result and the raw stream file has each `secrets.env` value and token string (8 characters or more) replaced by `[redacted]` before it is stored or returned.
- **Email bodies are read for briefings.** `privacy.sendBodies` (and `maxSnippetChars`) belong to the email collector's prompt path and do not gate agent runs: a briefing reads full bodies through Gmail's read-only `get_thread` and `get_message`. The bodies are recorded as observations in `orbit.sqlite` and pruned with them.
- **Google Analytics is an Orbit-owned OAuth collector, not the model's.** Numbers are fetched by code in the nightly snapshot stage (`visitors_1d`); the model may only phrase the series it was given.
- **Retention.** `pruneObservations` keeps every observation a venture's latest brief cites plus its last 3 runs.

## D16 Waiting items are issues; Dig reads, Fix hands off
Founder direction (2026-10-28, waiting history, Dig and Fix). Spec in `docs/superpowers/specs/2026-10-28-waiting-dig-fix-design.md`.

- **Waiting items are issues with an identity that survives briefings.** Facts issues are keyed `facts:<venture>:<key>` off git; agent issues get a ULID that code assigns, and a briefing may only reuse an id from the open-issue list it was shown (an unknown id, another venture's id or a `facts:` id is rejected to null and the item becomes a new issue). The `issue`, `issue_sighting`, `dig` and `handoff` tables are written by code from validated output, never the ledger. Sightings are written only on change or reopen, so a page load with unchanged facts writes nothing; facts times read as "Noticed", not "happened".
- **History is code-only.** First seen or noticed, each wording change, each Dig, each hand-off, resolution and reopen, newest first. Earlier resolutions are not stored; a reopen shows as a sighting that changed nothing.
- **Dig reads.** A short issue-scoped run through the same `claude -p`, proxy allowlist and validator as briefings, sharing `agent.lock` and the in-process queue (a queued Dig goes before queued background briefings and never preempts a running one; a second click is absorbed). `looks_done` never resolves an issue; only the next briefing or git does.
- **Fix hands off, and does nothing else.** It writes a redacted brief to `~/.orbit/handoffs/<id>.md` (0600, at most 48 KB, untrusted text fenced as background) and opens Claude Code from it: in Conduit when its v2 command-line shim is on PATH, else a Terminal window on macOS, else a command to copy (`fix.open` overrides). Agent issues get a fresh worktree via `claude --worktree fix-<slug>-<id6>`; facts issues run in place (main checkout, or the worktree they are about). No permission-loosening flag is ever passed.
- **The panel.** Rows open a right-hand panel at `?issue=<id>` (Back closes it) with Dig, Fix and History under hairline rules; the Fix sentence is a preview computed at page load without writing a brief or a hand-off row.

## D17 Ship as one npm package; Orbit finds its own files; projects live in any folder
Founder direction (2026-10-28). Spec in `docs/superpowers/specs/2026-10-28-npm-release-design.md`.

- **One platform-neutral tarball.** `@ooozzy/orbit` ships `dist/` only: the esbuild CLI bundle, migrations, `sandbox.sb` and the Next standalone server with a flat, symlink-free `node_modules` (npm pack drops symlinks). No native binary is shipped. `better-sqlite3` is the single runtime dependency and npm installs it for the user's platform; `sharp`, `@img/*` and `typescript` are pruned. Release is `pnpm build:dist && pnpm pack:check`, plus a CI pack job on macOS and Ubuntu; the owner of the `@ooozzy` scope publishes by hand. Rejected: per-platform tarballs and shipping prebuilt binaries (more to publish, more to get wrong).
- **`packageRoot()` and `assetPath()`** in `@orbit/db` are the one answer to "where are Orbit's own files", for an install and a checkout alike. Module-relative paths (`new URL(..., import.meta.url)`) are banned, since inside the Next bundle they resolve into `.next/server/chunks`; a test guards it. The daemon hands its web child `ORBIT_PKG`.
- **Projects are any folder.** The `~/ooozzy` assumption is gone. `projectsRoot` (default `null`) replaces `ooozzyRoot`, which is still read when `projectsRoot` is unset and never written. `orbit init` works with no root; `orbit add <folder>` and the Ventures page add a folder from anywhere, stored once as its real absolute path (`~`, spaces, trailing slashes and symlinks normalised), refusing one a venture already covers. A folder without `.git` is added with a warning.
- **Unchanged:** the stack, the ledger rules and the proxy boundary (D15). Hooks remain unbuilt. The background service landed after the first release (D18).

## D18 `orbit start` installs the service; `orbit serve` is what it runs
`orbit start` without flags installs a launchd agent (macOS) or systemd user unit (Linux) and waits for the web server; `stop` removes the file as well as the job, since a leftover plist restarts Orbit at login. `orbit daemon` became a group of the same commands (plain `orbit daemon` starts), because typing it in a terminal should not tie the terminal up; the process the service runs is the hidden `orbit serve`. The service file carries the installing shell's `PATH` rather than a fixed one: a fixed `PATH` missed nvm, `~/.local/bin` (where `claude` and `conduit` live) and volta. Cost: a later change to that `PATH` needs `orbit restart`. `orbit open` checks the port first instead of opening a page that refuses to connect.

## D19 Teammates' commits are activity; the founder's attention is still the founder's
The git collector reads every author, not only the repo's `user.name`/`user.email`, so a co-founder's work on a shared venture shows up: in counts and ribbons, in "new activity since" a briefing, and as a briefing trigger. Commits get `actor = 'me'` or the author's name; bots (`[bot]`) are skipped. What measures the founder's own attention stays theirs: the orbit's placement and recency (`last_ts`), the shared-day edges, and "Where you left off" read only `actor IS NULL OR actor = 'me'`. Migration 005 clears the git cursors once so earlier teammate commits are read in. Cost: a founder committing under an identity that is not the repo's `user.name` or `user.email` now shows up as a teammate rather than disappearing. The venture page also says when Orbit last read its repos ("commits checked 1 min ago"), and the Ventures page when the last collect ran, so a quiet stretch reads as quiet, not stalled.

## D20 The CLI probes the port with `node:http`, never `fetch`
Found 2026-11-05: `orbit restart` on Node 24.19 (macOS) died with an uncaught `setTypeOfService EINVAL`. Node 24's bundled undici sets a socket option before the first write; when the connection resets between connect and that write, which is exactly what `waitForWeb` polls into while launchd boots the old server out, macOS answers EINVAL and undici throws it outside the promise, so the `try/catch` around `fetch` never sees it (nodejs/undici#6075, fixed only in undici 8.x as of this writing). `webAnswers` now uses `http.request` (HEAD, 127.0.0.1), whose failures all arrive on the `error` event. Rule going forward: anything in the CLI or daemon that polls a server that may be going away uses `node:http`, not `fetch`. The daemon itself was never affected; only the CLI's wait loop crashed.

## D21 Briefing failures heal when they can and show when they cannot
A connector added on claude.ai no longer stops briefings: the guard still kills any session showing a tool outside the allowlist before the model's first turn, then the adapter starts again with those exact MCP tools denied. It only ever hides tools; a list that changes mid-run or an unexpected built-in stays a refusal. A run that timed out before the model answered (the Mac slept, the network dropped) is tried again up to three times, 20 minutes apart. Anything still failing shows as "Briefing failed" on the home page and fails `orbit doctor`, so "Briefing on its way" only ever means on its way.

## D22 Every write transaction takes the lock first
Found 2026-11-20: the collect stage failed about once a day with `database is locked`, in under a second. The daemon, the web server, the CLI and each briefing's tool server write to one file. A plain `BEGIN` that reads and then writes holds a snapshot; if another connection commits before its first write, SQLite refuses the upgrade at once and the busy timeout never applies. `writeTx` in `packages/db/src/open.ts` opens with `BEGIN IMMEDIATE`, so a second writer waits instead. All write transactions go through it, and a test fails if `db.transaction` appears anywhere else.

## D24 Where you left off covers the last 36 hours
Founder direction (2026-11-20). The home panel showed only the last working day before today, so this morning's work was missing until tomorrow. It now lists every tracked venture the founder touched in a rolling 36 hours, today included, and says which day each was last touched. When the window is empty it falls back to the last working day, so the panel is never blank after a weekend.

## D23 The UI is Midnight, one fixed dark ground
Founder direction (2026-11-20), replacing the Dayline half of D13. The sky, orb, weather and clock-following grounds are gone. `apps/web/app/midnight.css` declares one blue-black ground and its inks, hairlines, accent and lane colours on `:root`; every other stylesheet still reads only those tokens. The orbit dashboard and the editorial grammar stay: no cards, hairlines and type scale for structure, one accent. Orbit no longer tracks Arlo desktop's Dayline files.

## Open questions (verify at build time)
- Claude Code `-p` structured output flag and envelope field names on the installed version.
- Codex `exec --output-schema` and JSONL event names on the installed version.
- `StatusCheckRollup.state` enum values from a live repo.
- Whether croner catches up a missed 05:00 after sleep under launchd; the 20h fallback check is the safety net.
- Plausible CE Stats API availability; Stripe Analytics API access and limits.
- `better-sqlite3` vs `node:sqlite` once Node 24 is the floor.
