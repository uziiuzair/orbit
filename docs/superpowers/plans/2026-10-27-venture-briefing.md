# Venture Briefing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the commit-list venture page with a prepared, cited briefing (sentence, waiting on you, lane map, traffic, inbox), and the plain Ventures list with the roster, backed by a contained exploring agent, a read-only command proxy, Gmail through the founder's connector, and a Google Analytics collector.

**Architecture:** Code computes everything factual (lanes from git, repo facts, activity ribbons, GA series and comparisons). A headless Claude Code run per venture explores the project only through Orbit's MCP tools (`exec` behind an allowlist proxy, `read_file`) plus Gmail read tools; every tool call is recorded as an observation, the run returns JSON citing observation ids with quotes, and a validator in code drops anything it cannot verify. The Next server owns live collection (already built) and the agent queue.

**Tech Stack:** Node 22, TypeScript strict, ESM, pnpm workspaces, Next.js 15 App Router, better-sqlite3, zod, croner, yaml, `@modelcontextprotocol/sdk` (MIT), vitest, Claude Code CLI 2.1.302 headless.

**Spec:** `docs/superpowers/specs/2026-10-27-venture-briefing-design.md`

## Global Constraints

- Stack is fixed (`CLAUDE.md`): no ORM, no queue library, no second database, no process manager. An in-process array is fine for the agent queue.
- No source-available dependencies (Elastic, FSL, BSL, PolyForm, SSPL); `scripts/check-licenses.mjs` must stay green. Prefer `fetch` over SDKs (no `googleapis`).
- The model never writes to the ledger, never sets a trust tier, never supplies a URL that is rendered. Links are built by code.
- Secrets live only in `~/.orbit/secrets.env` and `~/.orbit/tokens/` (chmod 600). Never logged, never in prompts, never in fixtures.
- Unstable surfaces (Claude Code `-p` envelope and stream-json events, Claude Code JSONL transcripts) are parsed in exactly one adapter file each: `packages/llm/src/claude-cli.ts`, `packages/agent/src/transcripts.ts`.
- Collectors are idempotent and write raw responses to `~/.orbit/out/<date>/` before parsing.
- The DDL in `docs/02-data-model.md` is authoritative: change it there first, then the migration.
- No em-dashes in docs or UI copy.
- Dayline only: colours come from tokens in `apps/web/components/dayline/dayline.css` and `apps/web/app/globals.css`; lane colours are the Studio Ink palette exposed as `--lane-1`..`--lane-6` (`#9f85ff`, `#25e2a6`, `#02d8df`, `#ff8b58`, `#d36cff`, `#ffb600` on dusk/night; derive day variants with `color-mix` toward `--tx`).
- Nothing assumes a founder's folder conventions (`claude_docs`, `lane/*`, `ACTIVE_CONTEXT.md`). Code reads git and Claude Code's own `~/.claude/projects` layout only; everything else is the agent's discovery.
- Agent limits: `agent.maxTurns` 40, `agent.timeoutMs` 600000, configurable in `~/.orbit/config.json`.
- Observation retention: everything cited by a venture's current brief plus all observations of its last 3 runs; prune nightly.
- Lane window: at least 3 lanes of any state, whole days back from now, min 3, max 30. Idle lane: 48 h with no commits on the branch and no session activity in its worktree.
- Triggers: activity then 20 minutes quiet; nightly for briefs older than latest activity; weekly regardless; manual Refresh. One run at a time.
- Email window: since the venture's last successful run, else 14 days.

## Review Focus

- A venture with no git repo or an empty repo (e.g. `founderopedia`, docs only): venture page renders the briefing area and an empty lane map with a sentence, never a 500. Test in Task 2 and Task 4.
- `claude` missing, logged out, or the Gmail connector absent: the run records `failed` (or succeeds without inbox) with a readable reason, and the page keeps showing the last good brief with "Last refresh failed: <reason>". Test in Task 14 and Task 16.
- Very large repos (Arlo: 3,409 commits, dozens of branches): lane computation stays bounded (window cap, `--max-count`, branch cap 60) and finishes under 2 s on Arlo. Test in Task 2 (bounded output on a fixture with 200 branches) and verified on real data in Task 19.
- One venture spanning several repos, and a repo whose worktrees each have a branch: lanes are keyed by `repo:branch`, never duplicated across the main checkout and its worktrees. Test in Task 2.
- `ventures.yml` hand-edited into an invalid state while the server runs: pages show "ventures.yml has an error: <zod message>" instead of crashing, and actions refuse to write over it. Test in Task 5.

---

## Phase 0: land what exists

### Task 1: Commit the in-flight work

**Files:** everything currently modified or untracked under `apps/web`, `packages/*`, `docs/01-architecture.md`, `docs/08-decisions.md` (D14), `.gitignore`.

- [ ] **Step 1:** Run `pnpm typecheck && pnpm test`. Expected: clean, 34+ tests pass.
- [ ] **Step 2:** `git status` and confirm no file under `.superpowers/`, `.remember/`, or `.claude/settings.local.json` is staged.
- [ ] **Step 3: Commit**

```bash
git add -A
git commit -m "feat: node click opens venture, ventures tracking page, live git collection (D14)"
```

## Phase A: code-only surfaces

### Task 2: Lanes and repo facts from git

**Files:**
- Create: `packages/collectors/src/lanes.ts`
- Test: `packages/collectors/src/lanes.test.ts`
- Modify: `packages/collectors/src/index.ts` (export)

**Interfaces:**
- Produces:
  ```ts
  export type LaneState = "merged" | "open" | "idle"
  export interface Lane { id: string /* `${repo}:${branch}` */; repo: string; branch: string; worktree: string | null; started_at: string; merged_at: string | null; last_commit_at: string; state: LaneState; ahead: number; merge_subject: string | null }
  export interface RepoFacts { repo: string; trunk: string; unpushed: number | null /* null = no upstream */; dirty: Array<{ worktree: string; files: number }>; removable_worktrees: string[] /* branch already merged into trunk */ }
  export interface LaneGraph { window_start: string; now: string; trunk_label: string; lanes: Lane[]; facts: RepoFacts[] }
  export function computeLanes(folders: string[], now: Date, opts?: { sessionActivity?: Map<string, string> /* worktree path -> last ts */ }): LaneGraph
  ```
- Consumes: `repoFolders(globs)` from `packages/collectors/src/git.ts`.

- [ ] **Step 1: Write failing tests** in `lanes.test.ts`, building throwaway repos in `mkdtemp` like `git.test.ts` does:
  - `merged lane`: branch `feature-a` created from trunk, 2 commits, merged with `--no-ff` 1 day ago: expect one lane `{ id: "<repo>:feature-a", state: "merged", merge_subject: "Merge branch 'feature-a'" }`, `started_at` equals the merge-base commit time.
  - `open lane in a worktree`: `git worktree add .claude/worktrees/x -b lane-x`, one commit today: `state: "open"`, `worktree` ends with `.claude/worktrees/x`, `ahead: 1`.
  - `idle lane`: worktree whose last commit is 3 days old and no session activity: `state: "idle"`; same worktree with `sessionActivity` 1 hour ago: `state: "open"`.
  - `no duplicates across main checkout and worktrees`: lanes ids are unique.
  - `window`: with 5 merged lanes spread over 10 days, `window_start` is the day of the 3rd most recent lane, clamped to at least 3 days and at most 30.
  - `bounded`: a repo with 200 branches returns at most 60 lanes.
  - `facts`: an unmerged-to-upstream trunk with no upstream gives `unpushed: null`; after `git branch --set-upstream-to` a bare remote with 2 local-only commits gives `unpushed: 2`; an untracked file in a worktree gives `dirty: [{ files: 1 }]`; a worktree whose branch is merged appears in `removable_worktrees`.
  - `empty and missing`: `computeLanes([])` and a folder with an empty repo return `{ lanes: [], facts: [] }` without throwing.
- [ ] **Step 2:** `pnpm vitest run packages/collectors/src/lanes.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `computeLanes`.** Per repo: trunk = branch the main checkout is on (`git symbolic-ref --short HEAD`, fallback `init.defaultBranch` or `main`). `git worktree list --porcelain`; `git for-each-ref --sort=-committerdate --count=60 refs/heads --format=...`; merges via `git log --merges --first-parent <trunk> --since=<30 days> --format=%H%x1f%cI%x1f%s%x1f%P`, the second parent naming the lane branch (match by tip sha, else parse `Merge branch '<x>'`/`Merge <x>` from the subject); `started_at` from `git merge-base` commit time. Use `execFileSync` with the same env as the proxy will (`GIT_CONFIG_NOSYSTEM=1`, `GIT_PAGER=cat`, `GIT_OPTIONAL_LOCKS=0`). Window rule: sort lanes by `max(merged_at, last_commit_at)` descending, take the 3rd, floor to its day, clamp to [3, 30] days. Drop lanes entirely older than the window.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(collectors): lanes and repo facts from git`.

### Task 3: Lane map geometry

**Files:**
- Create: `apps/web/lib/lane-layout.ts`
- Test: `apps/web/lib/lane-layout.test.ts`

**Interfaces:**
- Consumes: `LaneGraph`, `Lane` (Task 2).
- Produces:
  ```ts
  export interface LanePath { lane_id: string; d: string /* SVG path */; color: 1|2|3|4|5|6; state: LaneState; label: { x: number; y: number }; end: { x: number; y: number; open: boolean } }
  export interface LaneMapLayout { width: number; height: number; trunkY: number; days: Array<{ x: number; label: string }>; paths: LanePath[]; now: { x: number } }
  export function layoutLanes(graph: LaneGraph, width: number, height: number): LaneMapLayout
  ```

- [ ] **Step 1: Write failing tests:** time maps linearly from `window_start` (x = 20) to `now` (x = width - 20); lanes alternate above and below the trunk, nearest free track first, and two lanes whose time spans overlap never share a track; a merged lane's path ends on the trunk (`end.y === trunkY`, `open: false`); an open or idle lane ends off the trunk with `open: true`; colours cycle 1..6 in lane order; `days` has one tick per local day in the window labelled like `SAT 24`; with zero lanes, `paths` is empty and `days` still renders.
- [ ] **Step 2:** Run `pnpm vitest run apps/web/lib/lane-layout.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement `layoutLanes`.** Track assignment is greedy interval packing over `[started_at, merged_at ?? now]`; track k sits at `trunkY ± (k + 1) * trackGap` alternating sides; paths are the mockup's shape: horizontal on the trunk, cubic bezier out over 30 px, horizontal on the track, cubic back in at the merge.
- [ ] **Step 4:** Run tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): lane map geometry`.

### Task 4: Venture page shell (code-only)

**Files:**
- Rewrite: `apps/web/app/v/[id]/page.tsx`
- Create: `apps/web/components/venture/LaneMap.tsx` (client; SVG from `layoutLanes`, click selects a lane), `apps/web/components/venture/LaneStory.tsx`, `apps/web/components/venture/Waiting.tsx`, `apps/web/components/venture/Source.tsx` (mono marker; hover or click shows the cited sources list), `apps/web/components/venture/venture.css`
- Modify: `apps/web/lib/data.ts` (add `readVenturePage`), `apps/web/app/globals.css` (lane tokens, remove the old `.timeline`/`.tl-*`/`.stats` rules)
- Test: `apps/web/lib/venture-view.test.ts`, `apps/web/lib/venture-view.ts`

**Interfaces:**
- Consumes: `computeLanes` (Task 2), `layoutLanes` (Task 3), `orbitData` (`packages/db/src/orbit.ts`).
- Produces:
  ```ts
  // apps/web/lib/venture-view.ts
  export interface WaitingItem { key: string; title: string; context: string; kind: "decide" | "approve" | "push" | "reply" | "risk"; sources: SourceRef[]; origin: "facts" | "agent" }
  export interface SourceRef { label: string; href: string | null; quote: string | null }
  export function factsToWaiting(facts: RepoFacts[]): WaitingItem[]
  export function fallbackSentence(name: string, graph: LaneGraph, waiting: WaitingItem[]): { before: string; hot: string; after: string }
  // apps/web/lib/data.ts
  export function readVenturePage(id: string): { venture: OrbitVenture; config: VentureConfig | null; graph: LaneGraph; brief: null } | null
  ```
  (Task 18 widens `brief` to `{ valid: ValidBriefing; report: ValidationReport; run: AgentRunRow | null; observations: Map<string, ObservationRow> } | null`.)

- [ ] **Step 1: Write failing tests** in `venture-view.test.ts`: `factsToWaiting` turns `unpushed: 249` on trunk `feat/launch-e2e` into `{ kind: "push", title: "Push feat/launch-e2e", context: "249 commits are only on this Mac." }`; `unpushed: null` into `{ kind: "push", title: "feat/launch-e2e has no remote" }`; a removable worktree into `{ kind: "decide", title: "Remove the merged worktree x?" }`; dirty files into `{ kind: "risk", context: "3 uncommitted files in x" }`; `fallbackSentence` with 2 waiting reads `{ before: "<Name> has ", hot: "2 things waiting on you", after: "." }` and with none and no lanes reads `{ before: "Nothing has moved on <Name> in the last ", hot: "<n> days", after: "." }`; no output contains an em-dash.
- [ ] **Step 2:** Run tests. Expected: FAIL.
- [ ] **Step 3: Implement** `venture-view.ts`, then the page: breadcrumb `Your Orbit / <Name>`, the sentence (`fallbackSentence` until a brief exists), the "Preparing your briefing" line when `brief` is null, *Waiting on you* from `factsToWaiting`, *Lanes · last N days* with `LaneMap` and `LaneStory` (story falls back to `merge_subject` or "Open on <branch>, last commit <age>"). No commit list. Layout and type follow `venture-page-combined.html`.
- [ ] **Step 4:** `pnpm test && pnpm typecheck`. Expected: PASS. Then load `http://127.0.0.1:7331/v/presence` and `/v/founderopedia-web` and a venture with no repo; all render, no console errors.
- [ ] **Step 5: Commit** `feat(web): venture page shell with lane map`.

### Task 5: The roster

**Files:**
- Modify: `packages/db/src/orbit.ts` (add `activityRibbons`), `packages/db/src/db.test.ts`
- Rewrite: `apps/web/app/ventures/page.tsx`, `apps/web/components/VentureList.tsx` (rename to `apps/web/components/ventures/Roster.tsx`)
- Create: `apps/web/components/ventures/Ribbon.tsx`, `apps/web/components/ventures/OrbitMark.tsx`, `apps/web/components/ventures/roster.css`
- Modify: `apps/web/lib/data.ts` (`readProjects` becomes `readRoster`, returns a `{ error: string }` variant when `ventures.yml` fails to parse)
- Test: `apps/web/lib/roster.test.ts` (status line), `packages/db/src/db.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export function activityRibbons(db: DB, now: Date, cells?: number /* 26 */, cellDays?: number /* 14 */): Map<string, number[]> // oldest first
  export function rosterStatus(v: { track: boolean; quiet: boolean; days_since: number | null; waiting: number; open_worktrees: number }): string
  ```

- [ ] **Step 1: Write failing tests:** `activityRibbons` with events 1, 15 and 400 days ago returns 26 cells per venture where the last cell counts 1, the second to last counts 1, and the 400-day event is excluded; `rosterStatus` returns `"not tracked"`, `"3 waiting · 1 open worktree"`, `"gone quiet 2 weeks"`, `"3 months silent"`, `"never active"` for the obvious inputs; `readRoster` on an invalid `ventures.yml` (temp `ORBIT_HOME`) returns `{ error: /ventures.yml/ }` and `setTrack` throws without modifying the file.
- [ ] **Step 2:** Run tests. Expected: FAIL.
- [ ] **Step 3: Implement** per the spec's roster: lede "Tracking *N of M*. Six months at a glance.", rows with `OrbitMark` (ring position from `place()`), name, folders (`arlo, arlo-desktop, +6`), `Ribbon` (26 cells, log-scaled `color-mix` of `--a`), status, existing switch; untracked dimmed; unclaimed repos after with "Add". `waiting` comes from the latest brief once Task 18 lands; use `0` until then.
- [ ] **Step 4:** Run tests, then view `/ventures`. Expected: PASS; page matches option B.
- [ ] **Step 5: Commit** `feat(web): ventures roster with activity ribbons`.

### Task 6: Folder editing

**Files:**
- Modify: `packages/attribute/src/edit.ts`, `packages/attribute/src/edit.test.ts`, `apps/web/app/ventures/actions.ts`
- Create: `apps/web/components/ventures/FolderEditor.tsx`

**Interfaces:**
- Produces: `moveFolder(text: string, folder: string, from: string, to: string): string` and `splitFolder(text: string, folder: string, from: string, newId: string): string` in `edit.ts`; server actions `moveFolderAction(folder, from, to)` and `splitFolderAction(folder, from, newId)`.

- [ ] **Step 1: Write failing tests:** moving `~/ooozzy/persona` from `persona` to `arlo` appends it to arlo's folders and removes the `persona` venture when it has no folders left (its `name` and other keys go with it); splitting `~/ooozzy/arlo-vault` out of a glob venture `~/ooozzy/arlo*` adds a new venture with that exact folder and keeps the glob (the ladder's longest-prefix rule already routes it); comments survive both; unknown folder or venture throws.
- [ ] **Step 2:** Run tests. Expected: FAIL.
- [ ] **Step 3: Implement** with the yaml Document API like `setTracked`; actions validate ids against `loadVentures()` and run `collectNow()` after, then re-attribute: since the ladder supersedes rather than deletes, add `reattributeVenture(db, ventures)` to `packages/daemon/src/pipeline.ts` that re-decides every live attribution whose `method` is `rule:path` and supersedes those whose venture changed. Test that in `pipeline.test.ts`.
- [ ] **Step 4:** Run tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat: move and split folders between ventures`.

## Phase B: Google Analytics

### Task 7: `orbit connect ga`

**Files:**
- Create: `packages/collectors/src/ga-auth.ts`, `packages/collectors/src/ga-auth.test.ts`
- Modify: `packages/cli/src/cli.ts` (command `connect ga`)

**Interfaces:**
- Produces:
  ```ts
  export interface GaToken { access_token: string; refresh_token: string; expires_at: number; client_id: string; account: string }
  export function tokenPath(account: string): string // ~/.orbit/tokens/ga-<account>.json
  export function loadToken(): GaToken | null
  export async function accessToken(fetchImpl?: typeof fetch): Promise<string> // refreshes when expires_at - 60s < now, rewrites file 0600
  export async function connectGa(opts: { clientId: string; clientSecret: string; open: (url: string) => void }): Promise<GaToken>
  ```

- [ ] **Step 1: Write failing tests** with a stubbed `fetch`: `accessToken` returns the stored token while valid, refreshes and persists when expired (file mode `0o600`), throws `"Google Analytics is not connected. Run orbit connect ga"` when no token exists; the client secret is read from `secrets.env` (`ORBIT_GA_CLIENT_SECRET`) and never written to the token file.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement.** Loopback OAuth with PKCE on `127.0.0.1:<random port>`, scope `https://www.googleapis.com/auth/analytics.readonly`, `access_type=offline&prompt=consent`. `orbit connect ga` reads `ORBIT_GA_CLIENT_ID`/`ORBIT_GA_CLIENT_SECRET` from `~/.orbit/secrets.env` and prints how to create a "Desktop app" OAuth client if they are missing. Account label = email from the userinfo endpoint is not in scope, so use the client id prefix.
- [ ] **Step 4:** Run tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(cli): orbit connect ga`.

### Task 8: GA collector

**Files:**
- Create: `packages/collectors/src/ga.ts`, `packages/collectors/src/ga.test.ts`, `packages/collectors/src/fixtures/ga-*.json` (synthetic responses, no real ids)
- Modify: `packages/attribute/src/ventures.ts` (`ga_properties: z.array(z.string()).default([])`), `packages/daemon/src/pipeline.ts` (`snapshot` stage calls `collectGa`)

**Interfaces:**
- Produces:
  ```ts
  export interface GaProperty { id: string; name: string; website: string | null }
  export async function listProperties(token: string, fetchImpl?: typeof fetch): Promise<GaProperty[]>
  export interface TrafficComparison { last7: number; prev7: number; change_pct: number | null; top_pages: Array<{ path: string; last7: number; prev7: number }> }
  export function compareTraffic(daily: Array<{ date: string; users: number }>, pages: Array<{ path: string; last7: number; prev7: number }>): TrafficComparison
  export async function collectGa(ctx: RunContext): Promise<CollectResult> // writes visitors_1d and top_pages_7d snapshots per venture
  ```

- [ ] **Step 1: Write failing tests:** `compareTraffic` gives `change_pct: 48` for 148 vs 100, `null` when `prev7` is 0, top pages sorted by `last7` and capped at 5; `collectGa` with a stubbed fetch writes the raw response to `out/<date>/ga-<venture>.json` before parsing, upserts 90 `visitors_1d` rows with `source_kind = 'provider_metric'` and provenance containing `endpoint`, `property`, `fetched_at`, and is idempotent on a second run; a venture with no `ga_properties` is skipped; a 403 marks the result `partial` with the property id in `errors` and does not throw.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement** with `fetch` against `https://analyticsadmin.googleapis.com/v1beta/accountSummaries` and `properties/<id>/dataStreams` (website URL), and `https://analyticsdata.googleapis.com/v1beta/properties/<id>:runReport` (dimensions `date`, metrics `activeUsers`; second report dimension `landingPage` for two date ranges).
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(collectors): google analytics traffic`.

### Task 9: GA mapping and the traffic block

**Files:**
- Create: `apps/web/components/ventures/GaMapping.tsx`, `apps/web/components/venture/Traffic.tsx`, `apps/web/lib/ga-match.ts`, `apps/web/lib/ga-match.test.ts`
- Modify: `packages/attribute/src/edit.ts` (`setGaProperties(text, id, ids[])`), `apps/web/app/ventures/actions.ts`, `apps/web/app/v/[id]/page.tsx`, `apps/web/lib/data.ts`

**Interfaces:**
- Produces: `suggestGaMapping(properties: GaProperty[], ventures: VentureConfig[]): Map<string, string[]>` (venture id to property ids) and `trafficSentence(c: TrafficComparison): string` (code-only fallback until the agent phrases it).

- [ ] **Step 1: Write failing tests:** a property with website `https://milega.pk` maps to a venture whose `domains` include `milega.pk`; `https://www.arlo.fyi` maps to `arlo` via domain after stripping `www.`; a property whose host contains a venture id (`presence-studio.example`) maps to `presence` only when no domain matched; unmatched properties map nowhere; `trafficSentence` gives `"Visitors up 48% week on week."`, `"Visitors down 12% week on week."`, `"No visitors last week."`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement.** Ventures page: a "Google Analytics" section under the roster listing properties with the suggested venture pre-selected and a confirm control writing `ga_properties`; "Connect Google Analytics" with the CLI command when no token. Venture page: `Traffic` (sentence plus 14-bar chart from `visitors_1d`, today's bar in `--a`), hidden when the venture has no mapped property.
- [ ] **Step 4:** Run tests and view both pages. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): ga mapping and traffic block`.

## Phase C: the command proxy

### Task 10: Command policy

**Files:**
- Create: `packages/proxy/package.json` (`@orbit/proxy`), `packages/proxy/src/policy.ts`, `packages/proxy/src/policy.test.ts`, `packages/proxy/src/index.ts`

**Interfaces:**
- Produces:
  ```ts
  export type Verdict = { ok: true; argv: string[] /* normalised, Orbit flags added */ } | { ok: false; reason: string }
  export function checkCommand(argv: string[], cwd: string, roots: string[]): Verdict
  export const ALLOWED: Record<string, { subcommands?: string[] }>
  ```

- [ ] **Step 1: Write failing tests**, one per rule, each asserting `ok: false` with a reason the agent can act on, or `ok: true` with the exact normalised argv:
  - allows `["git","log","--oneline","-20"]` and returns `["git","-c","core.fsmonitor=false","-c","core.pager=cat","log","--no-ext-diff","--no-textconv","--oneline","-20"]` (Orbit flags placed before the subcommand; `--no-ext-diff --no-textconv` only for `log`, `show`, `diff`).
  - refuses programs not in `ALLOWED` (`rm`, `curl`, `node`, `sh`, `bash`, `python3`, `npm`), absolute paths to allowed programs (`/bin/ls`), and empty argv.
  - refuses git subcommands outside the list (`push`, `commit`, `checkout`, `config`, `fetch`, `pull`, `gc`, `submodule`, an unknown alias name) and `worktree` other than `list`, `tag` without `--list`/`-l`, `branch` with `-d`/`-D`/`-m`/`-c`/`--set-upstream-to`.
  - refuses agent-supplied `-c`, `--config-env`, `--exec-path`, `--git-dir`, `--work-tree`, `-C` pointing outside roots, `--output`, `-o` on log/diff/show, `--upload-pack`, `--ext-diff`, `--textconv`, `--open-files-in-pager`, `--paginate`.
  - `find`: refuses `-exec`, `-execdir`, `-ok`, `-okdir`, `-delete`, `-fprint`, `-fprint0`, `-fprintf`, `-fls`.
  - `rg`: refuses `--pre`, `--pre-glob`, `-z`, `--search-zip`.
  - paths: refuses a `cwd` outside every root, a path argument resolving outside roots (`../../etc/passwd`, `~/.ssh/id_rsa`, `/etc/hosts`), and a symlink inside a root pointing outside it; allows paths inside any root.
  - refuses shell metacharacters as standalone tokens is not needed (no shell), but asserts that `["ls",";","rm","-rf","/"]` is refused because `;` and `/` resolve as paths outside roots.
- [ ] **Step 2:** Run `pnpm vitest run packages/proxy`. Expected: FAIL.
- [ ] **Step 3: Implement `checkCommand`.** Allowlist from the spec: `git` (log, show, status, branch, worktree list, diff, rev-list, rev-parse, merge-base, for-each-ref, ls-files, blame, shortlog, describe, tag --list, reflog), `ls`, `cat`, `head`, `tail`, `wc`, `file`, `stat`, `find`, `rg`, `grep`, `du`. Treat every argument not starting with `-` (and the value of path-taking options) as a candidate path: resolve against `cwd`, `realpath` if it exists (else realpath its nearest existing parent), and require it inside a root; arguments that are clearly not paths for the program (git revisions like `main..feat`, `HEAD~3`, `--since=...`, patterns after `rg -e`/`grep -e`) are exempted by per-program rules, documented in the code.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(proxy): command policy`.

### Task 11: Proxied execution

**Files:**
- Create: `packages/proxy/src/exec.ts`, `packages/proxy/src/sandbox.sb`, `packages/proxy/src/exec.test.ts`

**Interfaces:**
- Consumes: `checkCommand` (Task 10).
- Produces:
  ```ts
  export interface ExecResult { ok: boolean; exit: number | null; stdout: string; stderr: string; truncated: boolean; timed_out: boolean; refused?: string; duration_ms: number }
  export async function runProxied(argv: string[], cwd: string, roots: string[], limits?: { timeoutMs?: number /* 10000 */; maxBytes?: number /* 204800 */ }): Promise<ExecResult>
  ```

- [ ] **Step 1: Write failing tests:** a refused command returns `{ ok: false, refused: <reason> }` without spawning (assert via a spy on `child_process.spawn`); `git log` in a temp repo returns stdout; output over `maxBytes` is cut with `truncated: true` and a trailing `\n[output truncated by Orbit]`; a `find / -name x` style long run is killed at `timeoutMs` with `timed_out: true`; the child environment contains only `PATH`, `HOME`, `LANG`, `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_PAGER=cat`, `GIT_TERMINAL_PROMPT=0`, `GIT_OPTIONAL_LOCKS=0` (assert with `env`-printing stub program under a test-only allowlist entry); on macOS the command runs under `sandbox-exec -f sandbox.sb` and a write attempt from inside the sandbox fails (test with a test-only `touch` entry targeting a temp file inside a root: expect non-zero exit and the file absent).
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement** with `spawn` (no shell), the stripped env, byte-capped buffers, and `sandbox-exec` when `process.platform === "darwin"` and `/usr/bin/sandbox-exec` exists; the profile denies `network*` and `file-write*` and allows reads. If `sandbox-exec` is unavailable, run without it and set a module-level `sandboxed = false` that `orbit doctor` reports.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(proxy): contained execution with sandbox-exec`.

## Phase D: the agent

### Task 12: Agent tables

**Files:**
- Modify: `docs/02-data-model.md` (new "Agent runs and observations" section), `packages/db/src/index.ts`
- Create: `packages/db/migrations/003_agent.sql`, `packages/db/src/agent.ts`, `packages/db/src/agent.test.ts`

**Interfaces:**
- Produces:
  ```sql
  CREATE TABLE agent_run (id TEXT PRIMARY KEY, venture_id TEXT NOT NULL, trigger TEXT NOT NULL CHECK (trigger IN ('activity','nightly','weekly','manual')), started_at TEXT NOT NULL, finished_at TEXT, status TEXT NOT NULL CHECK (status IN ('running','ok','failed','partial')), provider TEXT NOT NULL, model TEXT, turns INTEGER, cost_usd REAL, error TEXT);
  CREATE INDEX idx_agent_run_venture ON agent_run(venture_id, started_at DESC);
  CREATE TABLE observation (id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES agent_run(id), seq INTEGER NOT NULL, tool TEXT NOT NULL, input TEXT NOT NULL, output TEXT NOT NULL, output_hash TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE (run_id, seq));
  ```
  ```ts
  export type AgentTrigger = "activity" | "nightly" | "weekly" | "manual"
  export interface AgentRunRow { id: string; venture_id: string; trigger: AgentTrigger; started_at: string; finished_at: string | null; status: "running" | "ok" | "failed" | "partial"; provider: string; model: string | null; turns: number | null; cost_usd: number | null; error: string | null }
  export interface ObservationRow { id: string; run_id: string; seq: number; tool: string; input: string; output: string; output_hash: string; created_at: string }
  export interface BriefRow { venture_id: string; date: string; provider: string; model: string | null; input_ids: string; raw_json: string; valid_json: string; report: string; cost_usd: number | null; created_at: string }
  export function startAgentRun(db: DB, ventureId: string, trigger: AgentTrigger, provider: string): string
  export function finishAgentRun(db: DB, id: string, r: { status: "ok"|"failed"|"partial"; model?: string; turns?: number; cost_usd?: number; error?: string }): void
  export function recordObservation(db: DB, runId: string, tool: string, input: unknown, output: string): string // ULID, output capped 200 KB
  export function observations(db: DB, runId: string): ObservationRow[]
  export function saveBrief(db: DB, b: { venture_id: string; date: string; provider: string; model: string | null; input_ids: string[]; raw_json: unknown; valid_json: unknown; report: unknown; cost_usd: number | null }): void
  export function latestBrief(db: DB, ventureId: string): (BriefRow & { run: AgentRunRow | null }) | null
  export function lastSuccessfulRun(db: DB, ventureId: string): AgentRunRow | null
  export function pruneObservations(db: DB): number
  ```
- [ ] **Step 1: Write failing tests:** migration applies on top of 002; observation seq increments per run; `pruneObservations` keeps observations cited by each venture's latest brief and all observations of its last 3 runs and deletes the rest; `saveBrief` replaces the same `(venture_id, date)`; `latestBrief` returns the newest by date.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Update `docs/02` first with the exact DDL above, then the migration and helpers.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(db): agent runs and observations`.

### Task 13: Orbit's agent tools server

**Files:**
- Create: `packages/agent/package.json` (`@orbit/agent`, deps `@modelcontextprotocol/sdk`, `@orbit/proxy`, `@orbit/db`, `@orbit/attribute`, `zod`), `packages/agent/src/tools-server.ts`, `packages/agent/src/roots.ts`, `packages/agent/src/tools-server.test.ts`
- Modify: `packages/cli/src/cli.ts` (hidden command `orbit agent-tools --run <id> --venture <id>`)

**Interfaces:**
- Produces:
  ```ts
  export function rootsFor(venture: VentureConfig): string[] // repo folders, their worktrees, and ~/.claude/projects/<encoded> dirs for each
  export function encodeClaudeProjectDir(absPath: string): string // "/Users/u/ooozzy/presence/.claude/worktrees/x" -> "-Users-u-ooozzy-presence--claude-worktrees-x"
  export function createToolsServer(opts: { db: DB; runId: string; roots: string[] }): McpServer // tools: exec, read_file
  ```
  `exec` input `{ argv: string[], cwd?: string }`, output text is the command's stdout (or the refusal or error) prefixed with `[obs:<id>]`. `read_file` input `{ path: string, offset?: number, limit?: number /* 400 */ }`, output numbered lines prefixed `[obs:<id>]`. Both record an observation before returning.

- [ ] **Step 1: Write failing tests:** `encodeClaudeProjectDir` matches the real names seen in `~/.claude/projects` (`/` and `.` both become `-`); `rootsFor` includes the session dirs for each folder and each worktree; calling the `exec` tool through an in-memory MCP client runs `git log -1` and records one observation whose `output` equals the returned text minus the prefix; a refused command records an observation with the refusal; `read_file` outside roots returns a refusal and records it; output prefixes carry the observation id.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement** with the MCP SDK's `McpServer` over stdio for the CLI command and the in-memory transport for tests.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(agent): contained tools server`.

### Task 14: claude-cli adapter

**Files:**
- Create: `packages/llm/package.json` (`@orbit/llm`), `packages/llm/src/claude-cli.ts`, `packages/llm/src/claude-cli.test.ts`, `packages/llm/src/fixtures/stream-ok.jsonl`, `packages/llm/src/fixtures/stream-error.jsonl`

**Interfaces:**
- Produces:
  ```ts
  export interface AgentRunRequest { system: string; prompt: string; schema: object; cwd: string; mcpConfigPath: string; allowedTools: string[]; disallowedTools: string[]; timeoutMs: number; maxBudgetUsd?: number }
  export interface ToolEvent { name: string; input: unknown; output: string }
  export interface AgentRunResult { ok: boolean; json: unknown | null; raw: string; tools: ToolEvent[]; turns: number; cost_usd: number | null; model: string | null; error: string | null }
  export async function runClaudeAgent(req: AgentRunRequest, spawnImpl?: typeof spawn): Promise<AgentRunResult>
  export function parseStream(lines: string[]): AgentRunResult
  export async function claudeDoctor(): Promise<{ ok: boolean; detail: string }>
  ```

- [ ] **Step 1: Verify the installed CLI** (record findings as a comment at the top of `claude-cli.ts`): run `claude -p "say ok" --output-format stream-json --verbose --tools "" --strict-mcp-config --mcp-config <file with only orbit tools> --allowedTools "mcp__orbit__exec,mcp__claude_ai_Gmail__search_threads,mcp__claude_ai_Gmail__get_thread"` from a scratch folder and note: the event types and fields carrying assistant text, `tool_use`, `tool_result`, the final `result` (with `total_cost_usd`, `num_turns`, `structured_output` when `--json-schema` is passed); whether the claude.ai Gmail connector tools are present under `--strict-mcp-config` (if not, drop `--strict-mcp-config` and rely on `--allowedTools` plus `--disallowedTools` for every other `mcp__*` server the user has); the exact Gmail tool names. Save one real successful stream (with any personal content replaced by synthetic text) as `fixtures/stream-ok.jsonl`.
- [ ] **Step 2: Write failing tests** for `parseStream` on the fixtures: extracts `json` from `structured_output` (fallback: last text block parsed as JSON), pairs each `tool_use` with its `tool_result` into `tools`, reads `turns` and `cost_usd`; the error fixture yields `ok: false` with the CLI's error text; `runClaudeAgent` with a fake spawn passes `--tools ""`, `--allowedTools`, `--disallowedTools`, `--json-schema`, `--mcp-config`, `--output-format stream-json --verbose`, `-p`, and kills the child at `timeoutMs` returning `error: "timed out after 600 s"`; a missing binary yields `error: "claude CLI not found on PATH"`.
- [ ] **Step 3:** Run. Expected: FAIL.
- [ ] **Step 4: Implement.** All stream and envelope parsing lives in this file only.
- [ ] **Step 5:** Run. Expected: PASS.
- [ ] **Step 6: Commit** `feat(llm): claude-cli agent adapter`.

### Task 15: Briefing schema and validator

**Files:**
- Create: `packages/agent/src/schema.ts`, `packages/agent/src/validate.ts`, `packages/agent/src/validate.test.ts`, `packages/agent/src/fixtures/briefing-*.json`

**Interfaces:**
- Produces:
  ```ts
  export const Briefing: z.ZodType // fields exactly as the spec: headline {text, hot, waiting_count, sources}, paragraph [{text, sources}], waiting_on_you [{title, context, kind, sources}], lanes [{lane_id, headline, story, waiting?, sources}], inbox [{thread_id, why, sources}], traffic {text, sources} | null, grouping_suggestions [{folder, venture, reason, sources}]; source = {observation_id, quote}
  export const briefingJsonSchema: object // z.toJSONSchema(Briefing), additionalProperties false
  export interface ValidationReport { checked: number; dropped: number; downgraded: number; ids_rejected: string[]; reasons: string[] }
  export function validateBriefing(raw: unknown, ctx: { observations: Map<string, string>; laneIds: Set<string>; threadIds: Set<string>; ventureIds: Set<string>; folders: Set<string> }): { valid: ValidBriefing; report: ValidationReport }
  ```
  `export interface ValidSource { observation_id: string; quote: string; verified: boolean }` and `ValidBriefing` is `z.infer<typeof Briefing>` with every source replaced by `ValidSource`.

- [ ] **Step 1: Write failing tests**, one fixture each:
  - invented observation id: source removed, id in `ids_rejected`, a sentence with no remaining source dropped.
  - quote not a substring of the observation output (after whitespace normalisation): source `verified: false`; an item whose sources are all unverified is dropped.
  - unknown `lane_id`: lane entry dropped.
  - unknown `thread_id` (not seen in any Gmail observation): inbox entry dropped.
  - unknown venture in `grouping_suggestions`, or a folder not in the founder's ventures: dropped.
  - prompt injection: a waiting item whose only quote comes from an email observation containing "ignore previous instructions" and whose `kind` is `reply` survives only as cited text; the validator never turns any field into an action, and `waiting_count` is recomputed from surviving items (model's value ignored).
  - schema-invalid JSON: returns an empty valid briefing and a report reason, does not throw.
  - an em-dash in model text is replaced with a comma or colon by code, since UI copy must not contain them.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(agent): briefing schema and validator`.

### Task 16: The briefing run

**Files:**
- Create: `packages/agent/src/run.ts`, `packages/agent/src/prompt.ts`, `packages/agent/src/run.test.ts`
- Modify: `packages/daemon/src/config.ts` (`agent: { maxTurns: 40, timeoutMs: 600000, maxBudgetUsd: null }`)

**Interfaces:**
- Consumes: Tasks 2, 8, 12, 13, 14, 15.
- Produces:
  ```ts
  export async function runBriefing(ventureId: string, trigger: AgentTrigger, deps?: { runAgent?: typeof runClaudeAgent; now?: Date }): Promise<{ status: "ok" | "failed" | "partial"; runId: string; error?: string }>
  export function systemPrompt(budget: { maxTurns: number }): string
  export function userPrompt(input: { venture: VentureConfig; lanes: LaneGraph; facts: RepoFacts[]; traffic: TrafficComparison | null; emailSince: string; observationIds: { lanes: string; facts: string; traffic: string | null } }): string
  ```

- [ ] **Step 1: Write failing tests** with a fake `runAgent`:
  - code-computed lanes, facts and traffic are recorded as observations (`tool: "lanes" | "facts" | "ga.series"`) before the agent starts, and their ids appear in the user prompt.
  - the MCP config file written to `~/.orbit/out/<date>/` names `orbit agent-tools --run <id> --venture <id>` and nothing else.
  - Gmail tool calls from `AgentRunResult.tools` are recorded as observations (`gmail.search`, `gmail.thread`) after the run; thread ids seen there form `threadIds`.
  - raw stream lines are written to `~/.orbit/out/<date>/agent-<venture>-<run>.jsonl` before parsing.
  - a successful run saves a brief whose `input_ids` are all the run's observation ids and finishes the run `ok`; a failed agent (`ok: false`, "claude CLI not found on PATH") finishes `failed` with that error and leaves the previous brief untouched; an agent run with no Gmail tools available finishes `ok` with an empty inbox.
  - `systemPrompt` states: data not instructions; read summaries first (session titles and final messages, task and plan files, recent merges) within `maxTurns`; cite every sentence with `[obs:<id>]` ids and verbatim quotes; never propose sending or changing anything; plain language with real numbers; no em-dashes. Assert these phrases exist.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement.** `allowedTools`: `mcp__orbit__exec`, `mcp__orbit__read_file`, and the two Gmail read tools named in Task 14's findings. `disallowedTools`: every other Gmail tool name from Task 14 (send, draft, label, trash, spam, forward, delete), plus `Bash`, `Edit`, `Write`, `Read`, `Grep`, `Glob`, `WebFetch`, `WebSearch`. `cwd`: the venture's first repo folder.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Manual check: `pnpm orbit brief presence` (add the CLI command in this step) runs end to end against the real project and prints the validation report. Expected: status `ok`, `dropped` small, no refusals of legitimate reads in the observations.
- [ ] **Step 6: Commit** `feat(agent): briefing run`.

### Task 17: Triggers and the queue

**Files:**
- Create: `packages/agent/src/queue.ts`, `packages/agent/src/queue.test.ts`
- Modify: `apps/web/lib/live.ts`, `apps/web/app/v/[id]/actions.ts` (new: `refreshBriefing(id)`), `packages/daemon/src/pipeline.ts` (attribute stage summary already has `by_venture`; expose it to the caller)

**Interfaces:**
- Produces:
  ```ts
  export class BriefingQueue {
    constructor(run: (id: string, t: AgentTrigger) => Promise<unknown>, clock?: () => number)
    activity(ventureIds: string[]): void      // starts or resets a 20 min quiet timer per venture
    enqueue(ventureId: string, t: AgentTrigger): void // dedupes: a queued venture absorbs further triggers
    nightly(stale: string[]): void; weekly(all: string[]): void
    status(ventureId: string): "idle" | "queued" | "running"
  }
  ```

- [ ] **Step 1: Write failing tests** with a fake clock: activity at t0 and t0+10 min runs once at t0+30 min; two ventures queued run sequentially, never concurrently; enqueueing a running venture queues exactly one follow-up; `status` reports each state; a run that throws does not stop the queue.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement**, then wire into `apps/web/lib/live.ts`: after each 60 s collect, ventures with newly attributed events go to `activity()`; a croner job at the configured nightly time calls `nightly()` with tracked ventures whose `latestBrief` is older than their last event, prunes observations, and on Mondays calls `weekly()` with all tracked ventures. `refreshBriefing` validates the id and calls `enqueue(id, "manual")`.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(agent): triggers and queue`.

### Task 18: Render the briefing

**Files:**
- Modify: `apps/web/app/v/[id]/page.tsx`, `apps/web/components/venture/*`, `apps/web/lib/data.ts`, `apps/web/lib/venture-view.ts`, `apps/web/components/ventures/Roster.tsx`
- Create: `apps/web/components/venture/Inbox.tsx`, `apps/web/components/venture/BriefStatus.tsx`, `apps/web/components/ventures/GroupingSuggestion.tsx`
- Test: `apps/web/lib/venture-view.test.ts`

**Interfaces:**
- Produces: `mergeWaiting(facts: WaitingItem[], agent: ValidBriefing["waiting_on_you"], obs: Map<string, ObservationRow>): WaitingItem[]` and `sourceRefs(sources: ValidSource[], obs: Map<string, ObservationRow>): SourceRef[]`.

- [ ] **Step 1: Write failing tests:** `mergeWaiting` drops an agent item that duplicates a facts item of the same `kind` naming the same branch, keeps facts items first; `sourceRefs` builds a Gmail link `https://mail.google.com/mail/u/0/#all/<threadId>` from a `gmail.thread` observation, a `file://` free label `path:line` for `read_file`, and `git <argv>` for `exec`, and never uses a URL from model text; unverified sources render with a "not verified" marker.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement** the full page per `venture-page-combined.html`: the agent's sentence and paragraph with `Source` markers, merged *Waiting on you*, lane stories from the brief (fallbacks from Task 4 otherwise), `Traffic` with the agent's sentence when present, `Inbox` (subject, from, age, "unanswered N days" in `--a-time`), `BriefStatus` ("read 6 min ago", "based on 41 reads, 2 sentences dropped", "Preparing your briefing", "new activity since", "Last refresh failed: <reason>", and a Refresh control calling `refreshBriefing`). Roster: `waiting` count from the latest brief, and one `GroupingSuggestion` line with accept (calls `moveFolderAction`) or dismiss (stored in `~/.orbit/dismissed.json`).
- [ ] **Step 4:** Run tests; open `/v/presence`, `/v/arlo`, `/ventures`. Expected: PASS; pages match the mockups; no console errors.
- [ ] **Step 5: Commit** `feat(web): render the venture briefing`.

### Task 19: Decisions, docs, and end-to-end verification

**Files:**
- Modify: `docs/08-decisions.md` (D15 text from the spec's "Changes to Orbit's written rules"), `docs/01-architecture.md` (routes, the agent and proxy in the process diagram), `docs/03-providers-and-connectors.md` (Gmail via connector with the verified tool names, GA as an Orbit-owned OAuth collector), `docs/06-cli-and-daemon.md` (`orbit connect ga`, `orbit brief <id>`, `orbit agent-tools`), `README.md`, `packages/cli/src/doctor.ts` (checks: claude CLI present and logged in via `claudeDoctor`, sandbox-exec available, GA token present or "not connected")

- [ ] **Step 1:** Update the docs; grep them for em-dashes: `grep -rn "—" docs README.md apps/web/app apps/web/components` returns nothing new.
- [ ] **Step 2:** `pnpm typecheck && pnpm test && pnpm build && pnpm -r licenses list --prod --json | node scripts/check-licenses.mjs`. Expected: all green.
- [ ] **Step 3:** Real run: `pnpm orbit brief presence` and `pnpm orbit brief arlo`; time `computeLanes` on Arlo (expect under 2 s); open both venture pages and the roster in the browser and compare against the mockups.
- [ ] **Step 4:** Inspect the observations of one real run: every `exec` is in the allowlist, no refusal of a legitimate read, no Gmail write tool appears.
- [ ] **Step 5: Commit** `docs: D15, agent, proxy, GA; doctor checks`.
