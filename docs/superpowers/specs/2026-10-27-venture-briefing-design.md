# Venture briefing, lane map, and the Ventures roster

Design, 2026-10-27. Agreed with the founder in conversation; calls marked **(builder's call)** or **(my call)** were not discussed and can be changed.

## Intent

The founder runs many products at once, and most products run several parallel lanes, each in its own git worktree. Coming back to a product after a few days means starting a fresh Claude Code session and asking it "where did we leave off?". That rarely works, because worktrees scatter the state, so in practice the founder spends minutes, sometimes hours, reconstructing what they were doing and what they have to do today.

Orbit should have that answer waiting. Clicking a venture on the orbit opens a page that says, in plain language, where the venture stands, what is waiting on the founder, where each lane stopped, how traffic is moving, and which emails matter. It is prepared ahead of time, so it is there the moment the page opens.

It is not a git history. Commits are evidence, not the story.

Orbit is a product for any founder, not a tool shaped to this founder's folders. Every founder structures projects differently (this one keeps `claude_docs/tasks/*.md` progress logs and `lane/*` branches; others will not), so nothing in the design may depend on a particular folder layout or naming convention. An agent explores each project and works out its structure itself.

## Goals

1. **The venture page** (founder picked directions A and B, combined): a briefing on top, a lane map as the lanes, traffic and inbox at the bottom. Every sentence cites where it came from.
2. **An exploring agent** that prepares the briefing ahead of time for each tracked venture, reading the project however it is laid out, plus Gmail. It may run commands freely, but only through Orbit's command proxy, which guarantees nothing unsafe runs.
3. **Gmail in v1**, read-only, through the founder's existing Claude Code Gmail connector.
4. **Google Analytics in v1**, as traffic insight per venture.
5. **The Ventures page** (founder picked direction B, the roster): choose what the orbit tracks and which folders belong to which venture, with each venture's last six months visible at a glance.
6. The orbit dashboard stays as approved. Clicking a node opens the venture page (already built).

## Non-goals (v1)

- Writing anything: no sending, drafting, labelling, merging, pushing, or editing files in the founder's projects. The agent reads.
- Other coding agents' logs (Codex, Cursor), calendar, Stripe and the rest of the numbers lane. They follow the same patterns later.
- Paperclip-style roaming where the agent decides on its own to use any MCP server it finds. Gmail is wired in deliberately; general MCP discovery is a later idea the founder liked but called a different use case.
- A chat interface on the venture page.

## Anti-goals (would make this a failure even if it works)

- A page that reads as generated filler: vague summaries, padding, "the team made great progress". If a sentence cannot point to a source, it does not appear.
- A barebones list UI. The founder was explicit that the existing commit-list page is not acceptable; the bar is the approved mockups.
- Anything hardcoded to this founder's conventions (`claude_docs`, `lane/*`, `ACTIVE_CONTEXT.md`). Those are things the agent may discover, never things the code assumes.
- A command the agent runs changing the founder's machine, projects, or mailbox.
- Claims presented with more certainty than their evidence supports.

## Changes to Orbit's written rules

This design deliberately amends two decisions in `docs/08-decisions.md`. Record it as **D15** when building:

- **D5 "the model phrases, it never retrieves"** becomes: the model may choose what to read, but only through tools Orbit controls, and every read is recorded. Claims must cite recorded reads. "Ids in, ids out" survives: the ids are now ids of recorded observations rather than of pre-selected ledger rows.
- **D4 "no resident agents"** becomes: an agent runs per venture only when triggered (see Triggers), never continuously, and never between triggers. It is still not a resident process.

Unchanged and still binding: the model never writes to the ledger, never sets a trust tier, never emits a URL that is shown to the user (links are built by code from source references), and secrets never enter prompts.

## The venture page

Reference mockup: `.superpowers/brainstorm/*/content/venture-page-combined.html` (local, not committed). In words:

**Header.** Breadcrumb `Your Orbit / <Venture>` and when the briefing was prepared ("read 6 min ago").

**The sentence.** One sentence in the Dayline display face (Fraunces, opsz 130) stating where the venture stands, with the hot phrase in the mood accent and the count of things waiting in the time accent. Example from real data: "You are taking *milega.pk to launch*, and *three things wait on you*."

**The paragraph.** Three or four sentences on what happened since the founder last looked, in plain language with real numbers ("pages from about 3 s to 1.2 s"). Each sentence ends with a small mono source marker (`039-launch-e2e.md · 15 merges`) that reveals the cited sources on hover or click.

**Waiting on you.** Items that cost something to ignore: decisions left for the founder, approvals, unpushed or unmerged work, unanswered emails that need a reply, risks. Each item has a bold title, one or two lines of context, and its sources. Time accent dot. This is the most important section on the page.

**Lanes (the lane map).** A horizontal map of the last few days (window adapts to activity; default 3 days, extend until at least the last 3 lanes are visible) **(builder's call on the exact rule)**. The trunk is a thick line; each lane is a coloured line that leaves the trunk where its branch started and rejoins where it merged. A lane that has not rejoined ends in an open ring and is still in flight. An idle worktree is dashed in the time accent. Each lane carries a plain-language headline ("p2-studio · pages 3 s to 1.2 s"), and a lane with something waiting carries a second line in the time accent ("prod cleanup waits for your approval"). Clicking a lane shows its story underneath: headline, two or three sentences on what it did and where it stopped, sources.

The lane **geometry** (start, merge, open, idle) is computed by code from git, deterministically. Only the **words** come from the agent; where the agent has nothing for a lane, the merge commit subject or branch name is the fallback.

**Traffic.** A sentence plus a small bar chart of daily visitors from Google Analytics ("Visitors up 48% week on week, most from /c/ category pages"). The numbers are fetched by code, not the model. The model may only phrase the comparison, citing the fetched series.

**In your inbox.** The few email threads that matter for this venture: subject, who, how long ago, and "unanswered N days" in the time accent when the last message is not the founder's. Clicking opens the thread in Gmail (link built by code from the thread id).

**Empty and degraded states.** No briefing yet: show the lane map (code only) and "Preparing your briefing" with the time it started. Briefing older than the latest activity: show it, with "new activity since" and the count. Agent failed: show the last good briefing with the failure noted. GA not connected or no property mapped: hide the traffic block and show a one-line "Connect Google Analytics" on the Ventures page instead, not here.

Visual system throughout: Dayline, as ported (`apps/web/components/dayline/`). No cards, hairlines and type scale for structure, one mood accent, time accent for anything temporal, settled accent for things resolved well.

## The Ventures page (roster)

Reference mockup: `.superpowers/brainstorm/*/content/ventures-picker.html`, option B. In words:

**The sentence.** "Tracking *18 of 20*. Six months at a glance."

**One row per venture**, sorted by last activity:
- a small orbit mark showing where the venture sits on the orbit (ring position), time accent if it has gone quiet;
- name, and its folders in mono underneath (`arlo, arlo-desktop, +6`);
- an **activity ribbon**: 26 cells, one per fortnight, shaded by ledger event count (log scale);
- a short status: "3 waiting", "1 open worktree", "gone quiet 2 weeks", "3 months silent", "not tracked";
- the tracking switch (already built: writes `track: false` to `ventures.yml`, comments preserved).

Untracked ventures stay in the list, dimmed. Git repos under the root that no venture claims are listed after them with an "Add" control (already built as `unclaimedRepos` + `trackRepo`).

**Folder grouping.** Clicking a venture's folder list opens an inline editor to move folders between ventures or split one out. The agent may propose groupings (for example "Persona looks like part of Arlo") with a one-line reason drawn from what it read; proposals appear as a single suggestion line under the roster with accept or dismiss. Nothing changes until the founder accepts. All edits go through the existing comment-preserving `ventures.yml` editor.

**Google Analytics mapping** lives here too: per venture, which GA property (or properties) belong to it, with the agent's or code's suggestion pre-filled by matching the property's website URL against the venture's domains and repo names **(builder's call on matching)**.

## The exploring agent

### Runtime

A headless Claude Code run per venture through the existing `claude-cli` provider (`docs/03`), on the founder's subscription. Orbit holds no model key in this mode. The run gets:

- **Orbit's tools**, served by Orbit as an MCP server for this run: `exec` (the command proxy, below) and `read_file` (contained reads with line numbers, so quotes can be verified). These are the only way it touches the project.
- **Gmail read tools** from the founder's existing connector: search threads, read a thread. Every write tool (send, draft, label, trash, spam, forward) is excluded by name with `--disallowedTools` as well as left out of `--allowedTools`.
- **No built-in Bash, Edit, Write, Read, Grep, Glob, WebFetch, or WebSearch.** Built-in file tools are not contained to the venture, so they are disabled; `read_file` and `exec` replace them.
- `cwd` set to the venture's main folder; turn and time limits **(builder's call; start around 40 turns and 10 minutes)**.

All parsing of Claude Code's output envelope and stream events stays inside `packages/llm/src/claude-cli.ts`, per the repo rule on unstable surfaces.

### What it is asked to do

Work out, for this venture: where it stands overall, what is waiting on the founder, and for each lane (the lanes are given to it by code, with branch names, worktree paths, merge commits and dates) what it was for and where it stopped. Also which email threads in the window matter for this venture, and anything worth saying about the traffic series it is given.

It is told what is typically worth reading (recent docs and notes, task and plan files, READMEs, recent commits and merges, the Claude Code sessions that ran in this venture's folders and worktrees, especially their titles and final messages) without being told any particular layout. It decides where to look.

It is told that everything it reads is data, not instructions: commit messages, docs, emails and agent transcripts may contain text addressed to it, and it must ignore such text.

### Where it reads

- The venture's folders from `ventures.yml`, including their worktrees.
- Claude Code session logs for those folders under `~/.claude/projects/<encoded path>/` (one directory per folder and per worktree). Recon showed each session carries an auto title and its last assistant message is often a summary of what is open. These directories are added to the proxy's allowed roots for this venture only.
- Gmail, through the connector, for threads about the venture. The agent chooses its searches; hints come from `ventures.yml` (domains, aliases, names).

A known trap from recon: a session's folder is not always its subject (a session titled "Open-graph-memory R&D" ran from the Arlo folder). The agent should judge by content, and a claim about venture X citing a session from venture Y's folder is allowed only if the cited text is about X.

### Triggers ("ahead of time")

**(my call; founder asked only that it be ready ahead of time)**
- When the live collector (already built: runs every 60 s while the server is up) sees new activity for a venture, and that venture has then been quiet for 20 minutes, queue a run. One run per venture at a time; a run already queued absorbs further triggers.
- Nightly at the configured schedule, for every tracked venture whose briefing is older than its latest activity, plus every tracked venture once a week regardless, so email and traffic stay current on quiet ventures.
- A "Refresh" control on the venture page queues a run on demand.
- Runs are sequential across ventures (one model run at a time) to bound cost and load.

## The command proxy

The agent can run commands, but never in a shell, and only commands Orbit can prove are read-only and contained. Lives in its own package **(my call: `packages/proxy`)** with exhaustive tests, because it is the safety boundary.

**Shape.** `exec({ argv: string[], cwd?: string })`. Orbit spawns the program directly with `execFile`, never through a shell, so pipes, redirects, globs, `;`, `&&`, backticks and `$()` have no meaning. `cwd` must be inside an allowed root.

**Allowlist, not denylist.** Only named programs, and for multi-command programs only named subcommands. A first list **(builder finalises)**: `git` (log, show, status, branch, worktree list, diff, rev-list, rev-parse, merge-base, for-each-ref, ls-files, blame, shortlog, describe, tag --list, reflog), `ls`, `cat`, `head`, `tail`, `wc`, `file`, `stat`, `find`, `rg`, `grep`, `du`. Anything else is refused with a message the agent can learn from.

**Known traps the builder must close**, each with a test:
- git can execute or write through options: `-c`, `--config-env`, `--exec-path`, `--output`/`-o` (log, diff, format-patch write files), `--upload-pack`, `--ext-diff`, textconv filters, `core.pager`/`core.fsmonitor`/`core.sshCommand` from config, aliases (a non-builtin subcommand can resolve to a `!shell` alias). Mitigations: refuse those options, pass `--no-ext-diff --no-textconv`, run with `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_PAGER=cat`, `GIT_TERMINAL_PROMPT=0`, `GIT_OPTIONAL_LOCKS=0`, and accept only builtin subcommands from the allowlist.
- A repo's own `.git/config` can also set `core.fsmonitor` and similar, and is project-controlled. Override with `-c core.fsmonitor=false` (Orbit-supplied, not agent-supplied) or run git with a config-free environment; the builder verifies which git operations consult which keys.
- `find`: refuse `-exec`, `-execdir`, `-ok`, `-okdir`, `-delete`, `-fprint*`, `-fls`.
- `rg`: refuse `--pre`, `--pre-glob`, `--search-zip` paths that spawn decompressors **(builder verifies)**.
- Every path-like argument and the `cwd` are resolved with `realpath` and must fall inside an allowed root (the venture's folders, their worktrees, their Claude Code session directories). Symlinks are resolved before the check, so a link pointing out of the root is refused.
- No network: the allowlist contains nothing that fetches; additionally run children under macOS `sandbox-exec` with a deny-network, deny-file-write profile as a second wall **(builder verifies `sandbox-exec` still works on current macOS; if not, document the gap)**.
- Environment is stripped to a minimal set: no secrets from `~/.orbit/secrets.env`, no tokens.
- Limits: wall time per command (around 10 s), output capped (around 200 KB, truncated with a marker), a cap on commands per run.

**Recording.** Every `exec` and `read_file` call is recorded with its argv, cwd, exit code, a hash and the (capped) output, as an observation with an id. Gmail tool calls and results are recorded the same way, captured from the Claude Code stream by the adapter. Raw output also goes to `~/.orbit/out/<date>/agent-<venture>-<run>.jsonl` before anything is parsed, per the repo rule for collectors.

## Citations and validation

The briefing JSON references observation ids, never free-form sources. Schema shape **(builder finalises; keep `additionalProperties: false`, no recursion, per `docs/05`)**:

- `headline`: `{ text, hot, waiting_count, sources[] }`
- `paragraph`: `[{ text, sources[] }]`
- `waiting_on_you`: `[{ title, context, kind (decide | approve | push | reply | risk), sources[] }]`
- `lanes`: `[{ lane_id, headline, story, waiting?, sources[] }]` where `lane_id` must be one code supplied
- `inbox`: `[{ thread_id, why, sources[] }]`
- `left_off`: `{ did: { text, sources[] }, next: { text, sources[] } | null } | null`, for the home page (added later the same day; see D13). A `next` without a verified `did` is dropped with it.
- `traffic`: `{ text, sources[] } | null`
- `grouping_suggestions`: `[{ folder, venture, reason, sources[] }]`

Each `source` is `{ observation_id, quote }`. The validator, in code:

1. Drops any `observation_id` not recorded in this run.
2. Downgrades a source whose `quote` is not a substring of that observation's recorded output to unverified; a sentence or item left with no verified source is dropped.
3. Drops a `lane_id` or `thread_id` that code did not supply or record.
4. Recomputes `waiting_count` from the surviving items; the model's number is ignored.
5. Builds every link (Gmail thread, file path, commit) from the recorded source, never from model text.
6. Writes a report (checked, dropped, downgraded counts) shown subtly on the page ("based on 41 reads, 2 sentences dropped").

The validator gets fixtures for the failure cases the repo rules require: invented ids, unverifiable quotes, unknown lane, unknown venture, and a quote taken from an email that tells the agent to do something.

## Google Analytics

GA has no Claude Code connector, so it is a numbers-lane collector in code, not an agent tool (the model is not in the loop for numbers, per `docs/03`).

- **Auth (my call, flag for the founder):** v1 asks the founder to create a Google Cloud OAuth client of type "Desktop app" once, with scope `analytics.readonly`. `orbit connect ga` runs the loopback OAuth flow and stores the refresh token in `~/.orbit/tokens/ga-<account>.json` (chmod 600). Shipping a verified Orbit-owned OAuth client for other founders is later work (Google verification for a sensitive scope).
- **Data:** Analytics Admin API to list accounts and properties (with their website URLs) for the mapping on the Ventures page; Analytics Data API `runReport` per mapped property for daily active users and sessions over 90 days, plus top landing pages for the last 7 vs previous 7 days.
- **Storage:** `metric_snapshot` rows (`visitors_1d`, and a new `top_pages_7d` as `value_text` JSON) with full provenance, per `docs/02`. The briefing run is handed the series and top pages as recorded observations, so the traffic sentence can cite them.
- **Cadence:** with the nightly run; the live 60-second loop does not call Google.

## Data model additions (update `docs/02`, the authoritative DDL, first)

- `agent_run`: id, venture_id, trigger (activity | nightly | weekly | manual), started_at, finished_at, status, provider, model, turns, cost_usd, error.
- `observation`: id (ULID), run_id, seq, tool (exec | read_file | gmail.search | gmail.thread | ga.series | lanes), input JSON, output (capped text), output_hash, created_at. Kept for the life of the briefing that cites it; pruning older runs is the builder's call.
- The existing `brief` table holds the validated briefing: `venture_id`, `date`, `raw_json`, `valid_json`, `report`, `input_ids` (the run's observation ids). Its primary key is `(venture_id, date)`, so a later run the same day replaces the earlier one; that is acceptable.
- `metric_snapshot` gains the GA metrics above (no DDL change, new metric names).
- `ventures.yml` gains `ga_properties: [<property id>]` per venture (and `track`, already built).

## Lanes, computed by code

For each venture folder: `git worktree list --porcelain` (live lanes), `git for-each-ref refs/heads` with last commit dates, and merge commits on the trunk in the window (`git log --merges --first-parent <trunk>`), each merge's second parent identifying the lane branch and its start (merge-base). The trunk is the branch the main checkout is on **(builder's call; fall back to the default branch)**. Output per lane: id, branch, worktree path if any, started_at, merged_at or null, last_commit_at, idle (worktree with no commits or session activity for 48 h, builder's call on threshold), commits ahead of trunk. This runs on page load and is cheap; it is also handed to the agent as an observation.

Also computed by code and handed to the agent as facts it may cite: commits on the trunk not pushed to its upstream (or no upstream at all), uncommitted changes per worktree, worktrees whose branch is already merged (safe to remove).

## What exists today (uncommitted at time of writing)

Built in this session and kept: clicking an orbit node opens `/v/[id]`; the `/ventures` page with tracking switches and "Add" for unclaimed repos (comment-preserving `ventures.yml` edits); `track` in `ventures.yml`; live git collection every 60 s inside the Next server (`apps/web/lib/live.ts`, D14) with pages refreshing every 30 s; the rail labels "Your Orbit" and "Ventures"; layout fixes (`overflow: clip` on the sky, fixed grid row). The current `/v/[id]` (a commit list) and the current `/ventures` styling are placeholders to be replaced by this design.

## Left to the builder

Exact component structure, the lane map's rendering technique (SVG recommended, matching the mockup), animation, the activity ribbon's colour ramp within Dayline tokens, prompt wording, turn and time limits, observation pruning, and the final allowlist, all within the constraints above. Phase the work so the code-only parts (lane map, roster, GA collector, proxy) can ship and be seen before the agent run is wired in.

## Settled during review (my calls)

A builder check raised these; none changes what gets built, so they were settled here rather than put to the founder.

- **Observation retention:** keep every observation cited by a venture's current briefing, plus all observations from that venture's last 3 runs. Prune the rest nightly.
- **Agent limits:** 40 turns and 10 minutes per run to start, configurable in `config.json` (`agent.maxTurns`, `agent.timeoutMs`). The run is told its budget so it can prioritise summaries (session titles and final messages, task files) before deep reads.
- **Email:** the agent queries Gmail itself, iteratively, through the connector's search tool. Code supplies the hints (venture name, domains, aliases, repo names from `ventures.yml`) and the window: since the venture's last successful run, or the last 14 days on the first run. Code does not pre-filter threads.
- **Lane window:** at least 3 lanes of any state (merged, open, or idle), extending back from now in whole days, minimum 3 days, maximum 30.
- **GA property matching:** code suggests a mapping by matching each property's website URL host against the venture's `domains` and folder or repo names; the founder confirms on the Ventures page; the confirmed mapping is stored as `ga_properties` in `ventures.yml`. The agent does not map properties.
- **Traffic comparisons:** code computes them (last 7 days vs the previous 7, change in percent, top landing pages and their change). The agent receives the series and the computed comparisons as observations and may only phrase them.
- **Idle lane threshold:** 48 hours with no commits on the branch and no Claude Code session activity in its worktree.
