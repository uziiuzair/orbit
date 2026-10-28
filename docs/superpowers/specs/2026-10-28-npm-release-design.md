# Orbit on npm

Status: draft, 2026-10-28. Requested by the founder: "Next time we talk, this should be ready for npm", and "we should be able to add any projects from any folder".

## Intent

Anyone with Node 22+, git and a logged-in `claude` CLI can install Orbit with one command and point it at their own projects, wherever those live. "Ready" means: `npm pack` produces a tarball that installs globally on a clean machine, `orbit init` and `orbit doctor` pass, and `orbit start --foreground` serves the dashboard with live collection and briefings. Publishing (`npm publish --access public`) stays the founder's step.

## Decided already (docs/06, docs/07, README)

- Package `@ooozzy/orbit`, command `orbit` (`orbit` and `orbit-cli` are taken on npm).
- Ships compiled JS plus the Next standalone server; done when `npm pack` installs globally on a clean machine and `orbit doctor` passes.
- Licence MIT; no source-available dependencies (scripts/check-licenses.mjs).

## Goals

1. One published package; the workspace packages stay private and are bundled in.
2. No tsx, pnpm or checkout at runtime. The agent's MCP self-spawn runs the installed CLI.
3. Nothing assumes `~/ooozzy`: `orbit init` works with no projects root; projects are added by absolute path from the CLI (`orbit add <folder>`) and from the Ventures page; scanning a root is optional (`orbit init --root <dir>` or a setting).
4. Paths that today resolve relative to source (migrations, sandbox.sb, the web app) resolve from the installed package.
5. CI gains a pack-and-install job that runs `orbit doctor` from the tarball.

## Non-goals

- Publishing. The launchd/background service (`orbit start` without `--foreground`) unless it falls out cheaply. Windows support for the sandboxed proxy. Codex/Anthropic/OpenAI providers.

## Shape (my calls)

- Build with esbuild (already in the tree via tsx; MIT) into `dist/cli.js` (ESM, node22 target), external: better-sqlite3 and Next. Copy `packages/db/migrations`, `packages/proxy/src/sandbox.sb` and Next's `.next/standalone` + `.next/static` + `public` into `dist/`.
- One `assetPath(name)` helper resolves shipped files from the bundle's own location, used by migrations, sandbox and the daemon's web launcher.
- `mcpConfig()` spawns `process.execPath <dist/cli.js> agent-tools ...` when running from the bundle, and keeps today's tsx path in the checkout.
- better-sqlite3 is a real dependency of the published package so npm installs its prebuilt binary; `orbit doctor` checks it loads and prints an npm-flavoured rebuild hint.
- `orbit init` stops reading a root unless one is given; `ventures.yml` starts empty with a comment on `orbit add`.

## Testing

- Pack job: build, `npm pack`, install into a temp prefix with a temp HOME, run `orbit init`, `orbit doctor`, start the server on a free port and fetch `/`.
- Unit tests for `assetPath`, the bundled `mcpConfig`, `orbit add` (any absolute folder, refuses a missing folder or one already claimed), and init without a root.

## Settled after the builder check (my calls)

1. **Both runtimes.** The installed CLI and the Next standalone server (live collection, briefing queue, Dig, Fix, venture edits) must both find shipped files. One `packageRoot()` resolves, in order: `ORBIT_PKG` (set by the daemon for its web child), the nearest `package.json` named `@ooozzy/orbit` walking up from the caller, then the checkout (`ORBIT_REPO` / `pnpm-workspace.yaml`). `assetPath()` builds on it. `mcpConfig()` runs `node <root>/dist/cli.js agent-tools ...` when `dist/cli.js` exists, else today's tsx path. No `new URL(..., import.meta.url)` anywhere (bundle-paths guard).
2. **Platforms.** One tarball for macOS arm64/x64 and Linux. The build removes `better-sqlite3` from `.next/standalone/node_modules` so the server resolves the package's own install, which npm builds for the user's platform. Linux is "should work, untested": the proxy sandbox is macOS only.
3. **CI doctor.** The pack job puts a stub `claude` on PATH that answers `auth status`; no product flag.
4. **`orbit add <folder> [--venture <id>] [--name <name>]`.** Without `--venture` it creates a venture whose id is slugged from the folder name and errors on an id clash; with `--venture` it attaches the folder to that venture. The folder must exist and be a directory; no `.git` prints a warning, not an error. Stored as an absolute path. `orbit venture add <id>` (docs/06) stays as the id-first form.
5. **Config.** New `projectsRoot: string | null` (default null); `ooozzyRoot` is still read as a fallback so existing installs keep their Ventures suggestions. The Ventures page always shows an "Add a folder" path field; the unclaimed list appears only when a root is set.
6. **Hooks** (`orbit init --hooks`, `hooks/` in files) are out of scope for this release; docs/06 marks them as future work.
