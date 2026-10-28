# Orbit on npm Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `npm pack` produces an `@ooozzy/orbit` tarball that installs globally on a clean machine, where `orbit init`, `orbit add <any folder>`, `orbit doctor` and `orbit start --foreground` work without a checkout, pnpm or tsx.

**Architecture:** One `packageRoot()`/`assetPath()` pair resolves shipped files for both runtimes (CLI bundle and Next standalone server). esbuild bundles the CLI to `dist/cli.js`; a build script assembles `dist/` with migrations, the sandbox profile and the Next standalone server, pruning its native better-sqlite3 copy. Projects can be added from any absolute path.

**Tech Stack:** Node 22, TypeScript strict ESM, esbuild (MIT, already in the tree via tsx; becomes a root devDependency), Next 15 standalone, better-sqlite3, vitest.

**Spec:** `docs/superpowers/specs/2026-10-28-npm-release-design.md` (read the "Settled after the builder check" section; it is binding).

## Global Constraints

- Package name `@ooozzy/orbit`, bin `orbit` -> `dist/cli.js`, `engines.node >=22`, licence MIT.
- Never run `npm publish`. Packing and installing into temp dirs only.
- Stack fixed (CLAUDE.md): no ORM, queue, second DB, process manager. New devDependency allowed: `esbuild` (pin the version already in the lockfile, 0.28.x). No new runtime dependencies beyond what the bundle externalises (`better-sqlite3`).
- No source-available deps (scripts/check-licenses.mjs must pass on the packed tarball's production tree).
- No `new URL(..., import.meta.url)` (apps/web/lib/bundle-paths.test.ts guards it).
- Secrets stay in `~/.orbit/secrets.env` and `~/.orbit/tokens/`; never shipped, never logged.
- Tests run under vitest.setup.ts (temp HOME and ORBIT_HOME); pack checks use temp prefix and temp HOME; never touch the real `~/.orbit`.
- No em-dashes in docs or UI copy. Dayline editorial UI (no cards).
- Checkout behaviour (`pnpm orbit ...`, `pnpm dev`) must keep working exactly as today.

## Review Focus

1. The Next standalone server (not just the CLI) runs a briefing from an installed tarball: migrations, sandbox.sb and the agent-tools self-spawn all resolve (Task 1 tests + Task 5 pack check starts the server and hits a page that opens the DB).
2. A folder path with spaces, `~`, a trailing slash or a symlink is stored once, absolute and normalised; adding the same folder twice or a folder another venture already claims errors clearly (Task 2 test).
3. `orbit init` on a machine with no `~/ooozzy` succeeds and writes an empty ventures.yml (Task 2 test).
4. The tarball contains no `.env`, `secrets.env`, `~/.orbit` data, `.superpowers/`, `.claude/`, test files or fixtures with tokens (Task 5 test lists tarball contents and asserts an allowlist).
5. An existing install whose config has `ooozzyRoot` keeps its Ventures suggestions (Task 2 test).

---

### Task 1: `packageRoot()` and `assetPath()` for both runtimes

**Files:**
- Create: `packages/db/src/package-root.ts`, `packages/db/src/package-root.test.ts`
- Modify: `packages/db/src/index.ts` (export), `packages/db/src/open.ts` (migrations via `assetPath`), `packages/proxy/src/exec.ts` (sandbox.sb via `assetPath`), `packages/agent/src/run.ts` (`repoRoot` and `mcpConfig` use `packageRoot`), `packages/daemon/src/daemon.ts` (web dir via `packageRoot`; set `ORBIT_PKG` in the web child's env)

**Interfaces:**
- Produces (from `@orbit/db`):
  - `export type PackageLayout = { root: string; kind: "installed" | "checkout" }`
  - `export function packageRoot(from?: string): PackageLayout` — order: `process.env.ORBIT_PKG` (installed), nearest ancestor `package.json` with `"name": "@ooozzy/orbit"` that has a sibling `dist/cli.js` (installed), `process.env.ORBIT_REPO` or nearest ancestor with `pnpm-workspace.yaml` (checkout); throws `Error("Orbit could not find its own files. Reinstall with npm i -g @ooozzy/orbit.")` otherwise. `from` defaults to `process.argv[1]`'s directory, then `process.cwd()`; never `new URL(..., import.meta.url)`.
  - `export function assetPath(name: "migrations" | "sandbox.sb" | "web"): string` — installed: `<root>/dist/migrations`, `<root>/dist/sandbox.sb`, `<root>/dist/web` (the standalone dir containing `server.js`); checkout: `<root>/packages/db/migrations`, `<root>/packages/proxy/src/sandbox.sb`, `<root>/apps/web`.
- `mcpConfig(runId, ventureId, folder?)` in run.ts: installed -> `{ command: process.execPath, args: [<root>/dist/cli.js, "agent-tools", ...] }`; checkout -> unchanged (tsx path).
- daemon: installed -> spawn `process.execPath <assetPath("web")>/server.js` with `PORT`, `HOSTNAME=127.0.0.1`, `ORBIT_PKG=<root>`; checkout -> today's logic.

- [ ] **Step 1: Failing tests** in package-root.test.ts with temp dirs: installed layout found from a nested path; `ORBIT_PKG` wins; checkout layout via `pnpm-workspace.yaml`; neither -> the exact error; `assetPath` for each name in both layouts. In run.test.ts: `mcpConfig` installed form when a fake root with `dist/cli.js` is given via `ORBIT_PKG`, unchanged checkout form otherwise.
- [ ] **Step 2:** `pnpm vitest run packages/db packages/agent` — FAIL.
- [ ] **Step 3:** Implement; replace the four call sites.
- [ ] **Step 4:** Full `pnpm vitest run` and `pnpm typecheck` PASS; `pnpm orbit doctor` still works from the checkout.
- [ ] **Step 5: Commit** `feat: one package root for the CLI bundle and the web server`

### Task 2: Projects from any folder

**Files:**
- Modify: `packages/daemon/src/config.ts` (`projectsRoot: z.string().nullable().default(null)`; keep `ooozzyRoot` optional with no default; helper `projectsRoot(config): string | null` returning `projectsRoot ?? ooozzyRoot ?? null`)
- Modify: `packages/cli/src/init.ts` (no root read unless `--root` or a configured root exists; empty `ventures.yml` with a comment pointing at `orbit add`; never ENOENT)
- Create: `packages/attribute/src/add-folder.ts` + test (`addFolder(text, folder, opts: { venture?: string; name?: string }): string`, pure over ventures.yml text, using existing `addVenture`/edit helpers)
- Modify: `packages/cli/src/cli.ts` (`orbit add <folder> [--venture <id>] [--name <name>]`: resolve `~`, make absolute, `realpath`, must be a directory, warn (stderr) without `.git`, then `editVentures(addFolder)`; prints what it did)
- Modify: `apps/web/app/ventures/actions.ts` (`addFolderAction(path, venture?)` returning `{ ok } | ActionFailure` like the venture page actions), `apps/web/components/ventures/Roster.tsx` (an "Add a folder" path field, always shown; the unclaimed list only when a root is set), `apps/web/lib/data.ts` (`readRoster` uses `projectsRoot(config)`, null -> no unclaimed list)
- Modify: `docs/06-cli-and-daemon.md` (document `orbit add`, `projectsRoot`; mark hooks as future work)

**Interfaces:**
- Produces: `addFolder` (errors: `folder already belongs to <id>`, `venture <id> already exists` for an id clash without `--venture`, `unknown venture <id>`), id slug = lowercase ASCII alnum and hyphens from the folder basename.

- [ ] **Step 1: Failing tests:** addFolder new venture, attach with `--venture`, folder already claimed, id clash, unknown venture; CLI-level helper normalises `~/x/`, a spaced path and a symlink to one absolute realpath; init with HOME lacking `~/ooozzy` succeeds and writes the comment-only ventures.yml; config with only `ooozzyRoot` still yields a root; roster without a root has no unclaimed list.
- [ ] **Step 2:** run them — FAIL.
- [ ] **Step 3:** Implement. UI copy: field label "Add a folder", placeholder "/path/to/project", button "Add"; errors shown inline. Editorial, no cards.
- [ ] **Step 4:** Full suite + typecheck PASS.
- [ ] **Step 5: Commit** `feat: add projects from any folder`

### Task 3: Build the publishable `dist/`

**Files:**
- Create: `scripts/build-dist.mjs`
- Modify: root `package.json` (`"private": false`, `"bin": { "orbit": "dist/cli.js" }`, `"files": ["dist/", "README.md", "LICENSE"]`, `"dependencies": { "better-sqlite3": "<same range as packages/db>" }`, devDependency `esbuild`, scripts `"build:dist": "node scripts/build-dist.mjs"`, `"prepack": "node scripts/build-dist.mjs"`), `.gitignore` (`dist/`)
- Modify: `packages/cli/src/doctor.ts` (rebuild hint: installed -> `npm rebuild -g better-sqlite3`, checkout -> today's pnpm hint)

**Interfaces:**
- `build-dist.mjs` steps: clean `dist/`; `pnpm --filter @orbit/web build`; esbuild `packages/cli/src/cli.ts` -> `dist/cli.js` (bundle, platform node, format esm, target node22, banner `#!/usr/bin/env node` plus a `createRequire` shim, external `better-sqlite3`), chmod 755; copy `packages/db/migrations` -> `dist/migrations`, `packages/proxy/src/sandbox.sb` -> `dist/sandbox.sb`; copy `apps/web/.next/standalone` -> `dist/web-root`, then `apps/web/.next/static` -> `<standalone app dir>/.next/static` and `apps/web/public` -> `<standalone app dir>/public`; symlink-free copy; set `dist/web` to the standalone app dir containing `server.js` (copy so `dist/web/server.js` exists); delete every `node_modules/better-sqlite3` under `dist/web*`; write `dist/BUILD_INFO.json` (version, git sha, date).
- The bundled CLI must not require tsx or any workspace `.ts` at runtime.

- [ ] **Step 1: Failing test** `scripts/build-dist.test.ts`: a full build is too slow for a unit test, so the script exports a pure `planDist(paths)` returning its copy/delete operations, and the test asserts: better-sqlite3 pruned from the standalone tree, migrations and sandbox.sb copied, static and public copied beside `server.js`, bin path `dist/cli.js`.
- [ ] **Step 2:** FAIL. **Step 3:** implement. 
- [ ] **Step 4:** `pnpm build:dist`; then `node dist/cli.js --help` lists `init`, `add`, `doctor`, `start`; `node dist/cli.js doctor` from a temp HOME runs (claude check may fail; better-sqlite3 loads); `ls dist/web/server.js dist/migrations dist/sandbox.sb`.
- [ ] **Step 5: Commit** `build: bundle the CLI and assemble dist for npm`

### Task 4: Installed web server path

**Files:**
- Modify: `apps/web/next.config.ts` only if needed for standalone tracing of workspace assets (prefer `assetPath` over tracing)
- Modify: anything the installed server needs found in Task 3's smoke run

- [ ] **Step 1:** In a temp prefix: `npm pack` then `npm i -g --prefix <tmp> <tarball>`; `HOME=<tmp-home> <tmp>/bin/orbit init`; `HOME=... <tmp>/bin/orbit add <a temp git repo>`; `HOME=... <tmp>/bin/orbit start --foreground` on a free port (set via config); `curl` `/`, `/ventures`, `/v/<id>` -> 200, and the server log has no "path" or "Cannot find module" errors. Record findings.
- [ ] **Step 2:** Fix each finding at its root (no special-casing the test), adding a unit test where the cause is testable.
- [ ] **Step 3:** Repeat Step 1 until clean. Do not run a real briefing in CI-like checks; one manual `orbit brief` from the installed CLI against the temp venture is allowed locally if `claude` is logged in (cost about $0.30) and proves the agent-tools self-spawn.
- [ ] **Step 4: Commit** `fix: the installed web server finds its files`

### Task 5: Pack check script and CI job

**Files:**
- Create: `scripts/pack-check.mjs` (the Task 4 Step 1 sequence as a script: temp prefix, temp HOME, stub `claude` on PATH that prints a logged-in `auth status` and exits 0, init, add, doctor (must exit 0), start on a free port, fetch three pages, kill, assert tarball contents against an allowlist: `package.json`, `README.md`, `LICENSE`, `dist/**`; nothing matching `\.env|secrets|\.superpowers|\.claude/|\.test\.|fixtures`)
- Modify: `.github/workflows/ci.yml` (job `pack` on macos-latest and ubuntu-latest: install, `pnpm build:dist`, `node scripts/pack-check.mjs`), `package.json` script `"pack:check": "node scripts/pack-check.mjs"`
- Modify: `scripts/check-licenses.mjs` usage in the pack check (run it against the installed tarball's production tree)

- [ ] **Step 1:** Write the script; run `pnpm pack:check` locally: PASS.
- [ ] **Step 2: Commit** `ci: pack the tarball, install it clean and run doctor`

### Task 6: Docs

**Files:** `README.md` (Install: `npm i -g @ooozzy/orbit`, `orbit init`, `orbit add <folder>`, `orbit doctor`, `orbit start --foreground`; requirements: Node 22+, git, Claude Code logged in; macOS for the sandbox), `docs/06-cli-and-daemon.md` (files list matches the real tarball; hooks future), `docs/07-build-plan.md` (phase 0 distribution: done criteria met), `docs/08-decisions.md` (D-entry: npm packaging, `packageRoot`, any-folder projects), `CHANGELOG.md` if the repo has one. No em-dashes.

- [ ] **Step 1:** Write; **Step 2: Commit** `docs: install from npm`
