// The release check (docs/06): pack the tarball, install it clean into a temp prefix and
// prove the installed Orbit works, without a checkout, a real ~/.orbit or a model call.
// Run `pnpm build:dist` first; this packs the dist/ that is there (no prepack rebuild).
//
//   1. the tarball holds only package.json, README.md, LICENSE and dist/**, and nothing
//      that looks like a secret, an env file, agent state, a test or a fixture; it has
//      dist/THIRD_PARTY_NOTICES, and no file in it holds the builder's repo root or home
//      folder (build-dist rewrites Next's absolute paths)
//   2. `npm i -g --prefix <temp>` installs it; HOME is a temp folder for every command
//   3. a stub `claude` on PATH answers `--version` and a logged-in `auth status`, and
//      refuses anything else, so no model ever runs
//   4. `orbit --version` is package.json's (baked into the bundle), then `orbit init`,
//      `orbit add <temp git repo>`, `orbit doctor` (exit 0, no FAIL line, on every OS)
//   4b. with better-sqlite3's prebuilt binaries hidden, doctor fails with a rebuild hint;
//      running that hint compiles the nested better-sqlite3 and doctor passes again
//   5. no source-available licence in the installed production tree
//   6. `orbit brief` fails at the stub, after writing the run's MCP config; the agent-tools
//      server it names is spawned and must answer an MCP `initialize` (no tsx involved)
//   7. `orbit start --foreground` on a free port; /, /ventures and /v/<id> answer 200, the
//      venture page records its git facts through the web server's own migrating open(),
//      and the server log has no missing file or module
//   8. with ORBIT_PACK_OUT set, the checked tarball is copied there (the file to publish)

import { execFileSync, spawn } from "node:child_process"
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { createServer } from "node:net"
import { homedir, tmpdir } from "node:os"
import { basename, delimiter, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const ALLOWED_FILES = (p) => ["package.json", "README.md", "LICENSE"].includes(p) || p.startsWith("dist/")
const FORBIDDEN_FILES = /\.env|secrets|\.superpowers|\.claude\/|\.test\.|\.spec\.|__tests__|fixtures/i
const BAD_LOG = /Cannot find module|ENOENT|could not record|no such file/i

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "orbit-pack-")))
const home = join(tmp, "home")
const prefix = join(tmp, "prefix")
const stubDir = join(tmp, "stub")
// A space in the name: the folder is stored, slugged and read back as one path.
const repo = join(tmp, "pack venture")
/** @type {import("node:child_process").ChildProcess[]} */
const children = []
/** Children spawned as process group leaders, killed with their group. */
const groupLeaders = new WeakSet()

const env = { ...process.env, HOME: home, PATH: `${stubDir}${delimiter}${process.env.PATH}` }
for (const k of ["ORBIT_HOME", "ORBIT_PKG", "ORBIT_REPO", "PORT", "HOSTNAME"]) delete env[k]

function step(name) {
  console.log(`\n== ${name}`)
}

function fail(message) {
  throw new Error(message)
}

/** Run to completion; returns { code, out } with stdout and stderr together. */
function run(cmd, args, opts = {}) {
  try {
    const out = execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env, ...opts })
    return { code: 0, out }
  } catch (e) {
    if (typeof e.status !== "number") throw e
    return { code: e.status, out: `${e.stdout ?? ""}${e.stderr ?? ""}` }
  }
}

function must(cmd, args, opts) {
  const r = run(cmd, args, opts)
  if (r.code !== 0) fail(`${cmd} ${args.join(" ")} exited ${r.code}:\n${r.out}`)
  return r.out
}

function freePort() {
  return new Promise((ok, no) => {
    const s = createServer()
    s.on("error", no)
    s.listen(0, "127.0.0.1", () => {
      const { port } = /** @type {import("node:net").AddressInfo} */ (s.address())
      s.close(() => ok(port))
    })
  })
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function packTarball() {
  step("pack")
  const packDir = join(tmp, "pack")
  mkdirSync(packDir)
  const json = must("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", packDir], { cwd: root, env: process.env })
  const [info] = JSON.parse(json)
  const files = info.files.map((f) => f.path)
  const bad = files.filter((p) => !ALLOWED_FILES(p) || FORBIDDEN_FILES.test(p))
  if (bad.length) fail(`the tarball holds files outside the allowlist:\n  ${bad.join("\n  ")}`)
  for (const need of ["package.json", "dist/cli.js", "dist/sandbox.sb", "dist/web/server.js", "dist/THIRD_PARTY_NOTICES"]) {
    if (!files.includes(need)) fail(`the tarball is missing ${need}`)
  }
  if (!files.some((p) => p.startsWith("dist/migrations/"))) fail("the tarball has no dist/migrations/")
  console.log(`${info.filename}: ${files.length} files, ${(info.size / 1e6).toFixed(1)} MB, all within the allowlist`)
  const tarball = join(packDir, info.filename)
  noBuilderPaths(tarball)
  return tarball
}

/** Unpack the tarball and fail if any file in it holds the repo root or the home folder. */
function noBuilderPaths(tarball) {
  const unpacked = join(tmp, "unpacked")
  mkdirSync(unpacked)
  must("tar", ["-xzf", tarball, "-C", unpacked], { env: process.env })
  const needles = [...new Set([root, homedir()])].filter((n) => n.length > 1)
  const leaks = []
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else {
        const buf = readFileSync(p)
        const hit = needles.find((n) => buf.includes(n))
        if (hit) leaks.push(`${p.slice(unpacked.length + 1)} (holds ${hit})`)
      }
    }
  }
  walk(unpacked)
  if (leaks.length) fail(`the tarball ships the builder's paths; rebuild with \`pnpm build:dist\`:\n  ${leaks.join("\n  ")}`)
  const cli = readFileSync(join(unpacked, "package", "dist", "cli.js"), "utf8")
  if (cli.includes("__ORBIT_VERSION__")) fail("dist/cli.js has no baked-in version (__ORBIT_VERSION__ was not defined)")
  console.log("no file holds the repo root or the home folder; the version is baked into dist/cli.js")
}

function writeStubClaude() {
  mkdirSync(stubDir)
  const stub = join(stubDir, "claude")
  writeFileSync(
    stub,
    [
      "#!/bin/sh",
      "# The pack check's claude: logged in, and never runs a model.",
      'case "$1 $2" in',
      '  "--version "*) echo "0.0.0 (pack-check stub)"; exit 0 ;;',
      '  "auth status") echo \'{"loggedIn":true,"authMethod":"pack-check stub"}\'; exit 0 ;;',
      "esac",
      'echo "pack-check stub: no model runs here" >&2',
      "exit 1",
      "",
    ].join("\n"),
  )
  chmodSync(stub, 0o755)
}

function makeRepo() {
  mkdirSync(repo)
  const git = (...args) => must("git", ["-C", repo, "-c", "user.name=pack-check", "-c", "user.email=pack-check@localhost", ...args])
  git("init", "-q")
  writeFileSync(join(repo, "README.md"), "pack check\n")
  git("add", "README.md")
  git("commit", "-q", "-m", "first commit")
}

function doctor(orbit) {
  step("orbit doctor")
  const r = run(orbit, ["doctor"])
  console.log(r.out.trimEnd())
  const failed = r.out.split("\n").filter((l) => l.startsWith("FAIL"))
  if (failed.length || r.code !== 0) fail(`orbit doctor failed (exit ${r.code})`)
}

/**
 * Doctor's rebuild hint, end to end: hide the nested better-sqlite3's prebuilt binaries,
 * take the command from doctor's FAIL line, run it, and doctor must pass on the binary it
 * compiled. The prebuilds go back afterwards so the rest of the check runs as installed.
 */
function rebuildHintWorks(orbit, pkg) {
  step("doctor's rebuild hint")
  const native = join(pkg, "node_modules", "better-sqlite3")
  const prebuilds = join(native, "prebuilds")
  if (!existsSync(prebuilds)) fail(`no ${prebuilds}; better-sqlite3's layout changed, recheck doctor's rebuild hint`)
  renameSync(prebuilds, `${prebuilds}.off`)
  try {
    const broken = run(orbit, ["doctor"])
    const line = broken.out.split("\n").find((l) => l.startsWith("FAIL") && l.includes("better-sqlite3"))
    const hint = line && /rebuild with: (.+)$/.exec(line)?.[1]
    if (!hint) fail(`doctor without a native binary should fail with a rebuild hint:\n${broken.out}`)
    console.log(hint)
    must("sh", ["-c", hint])
    const binding = join(native, "build", "Release", "better_sqlite3.node")
    if (!existsSync(binding)) fail(`the rebuild hint left no ${binding}`)
    const again = run(orbit, ["doctor"])
    if (again.code !== 0 || again.out.split("\n").some((l) => l.startsWith("FAIL"))) fail(`doctor still fails after the rebuild hint:\n${again.out}`)
    console.log("the hint compiled better-sqlite3 and doctor passes on it")
  } finally {
    rmSync(join(native, "build"), { recursive: true, force: true })
    renameSync(`${prebuilds}.off`, prebuilds)
  }
}

/** The MCP config `orbit brief` wrote before calling claude, in ~/.orbit/out/<date>/. */
function writtenMcpConfig() {
  const out = join(home, ".orbit", "out")
  for (const date of existsSync(out) ? readdirSync(out) : []) {
    const f = readdirSync(join(out, date)).find((n) => /^mcp-.+\.json$/.test(n))
    if (f) return JSON.parse(readFileSync(join(out, date, f), "utf8"))
  }
  return fail(`orbit brief wrote no mcp-<run>.json under ${out}`)
}

/** Spawn the agent-tools server exactly as the MCP config says and wait for `initialize`. */
async function agentTools(pkg) {
  step("agent-tools self-spawn")
  const { command, args } = writtenMcpConfig().mcpServers.orbit
  console.log(`${command} ${args.join(" ")}`)
  if (args[0] !== join(pkg, "dist", "cli.js")) fail(`agent-tools should run the installed dist/cli.js, not ${args[0]}`)
  if (args.some((a) => /tsx/.test(a))) fail("agent-tools must not need tsx when installed")
  const child = spawn(command, args, { env, stdio: ["pipe", "pipe", "pipe"] })
  children.push(child)
  let out = ""
  let err = ""
  child.stdout.setEncoding("utf8").on("data", (d) => (out += d))
  child.stderr.setEncoding("utf8").on("data", (d) => (err += d))
  child.stdin.write(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "pack-check", version: "0" } },
    }) + "\n",
  )
  for (let waited = 0; waited < 20_000; waited += 100) {
    const line = out.split("\n").find((l) => l.includes('"id":1'))
    if (line) {
      const name = JSON.parse(line).result?.serverInfo?.name
      child.kill("SIGTERM")
      if (!name) fail(`agent-tools answered initialize without a server name: ${line}`)
      console.log(`initialize answered by ${name}`)
      return
    }
    if (child.exitCode !== null) break
    await sleep(100)
  }
  child.kill("SIGKILL")
  fail(`agent-tools did not answer initialize\nstdout: ${out}\nstderr: ${err}`)
}

/** Latest last_seen of the venture's git-fact issues, read with the installed better-sqlite3. */
function factsLastSeen(pkg, venture) {
  const Database = createRequire(join(pkg, "package.json"))("better-sqlite3")
  const db = new Database(join(home, ".orbit", "orbit.sqlite"), { readonly: true })
  try {
    return db.prepare("SELECT max(last_seen) FROM issue WHERE venture_id = ? AND origin = 'facts'").pluck().get(venture) ?? null
  } finally {
    db.close()
  }
}

async function serve(orbit, pkg, venture) {
  step("orbit start --foreground")
  const port = await freePort()
  const configFile = join(home, ".orbit", "config.json")
  writeFileSync(configFile, JSON.stringify({ ...JSON.parse(readFileSync(configFile, "utf8")), port }, null, 2) + "\n")
  const before = factsLastSeen(pkg, venture)
  const startedAt = new Date().toISOString().slice(0, 19) + "Z"
  // Its own process group, so the daemon and its web child stop together.
  const daemon = spawn(orbit, ["start", "--foreground"], { env, stdio: ["ignore", "pipe", "pipe"], detached: true })
  children.push(daemon)
  groupLeaders.add(daemon)
  let log = ""
  daemon.stdout.setEncoding("utf8").on("data", (d) => (log += d))
  daemon.stderr.setEncoding("utf8").on("data", (d) => (log += d))
  const base = `http://127.0.0.1:${port}`
  try {
    let up = false
    for (let waited = 0; waited < 60_000 && !up; waited += 250) {
      if (daemon.exitCode !== null) fail(`orbit start exited ${daemon.exitCode}:\n${log}`)
      up = await fetch(`${base}/`).then((r) => r.ok, () => false)
      if (!up) await sleep(250)
    }
    if (!up) fail(`the web server did not answer on ${base} within 60 s:\n${log}`)
    for (const path of ["/", "/ventures", `/v/${encodeURIComponent(venture)}`]) {
      const res = await fetch(`${base}${path}`)
      const body = await res.text()
      console.log(`GET ${path} -> ${res.status}`)
      if (res.status !== 200) fail(`GET ${path} answered ${res.status}:\n${body.slice(0, 500)}\n${log}`)
    }
    const after = factsLastSeen(pkg, venture)
    if (after === null || after < startedAt) {
      fail(`the venture page did not record its git facts (last_seen ${before} -> ${after}); the web server could not open the database:\n${log}`)
    }
    console.log(`venture page recorded git facts through the server's open() (last_seen ${after})`)
    await sleep(500)
    const bad = log.split("\n").filter((l) => BAD_LOG.test(l))
    if (bad.length) fail(`the server log reports missing files:\n  ${bad.join("\n  ")}`)
    console.log("server log clean")
  } finally {
    await stopGroup(daemon)
    // The web child may outlive a daemon that died early; nothing in the group survives.
    killGroup(daemon.pid)
  }
  console.log("--- server log ---\n" + log.trimEnd())
}

/** SIGKILL a process group, ignoring one that is already gone. */
function killGroup(pid) {
  if (pid === undefined) return
  try {
    process.kill(-pid, "SIGKILL")
  } catch (e) {
    if (e.code !== "ESRCH") throw e
  }
}

/** SIGTERM the daemon's process group (it stops its web child), SIGKILL it after 10 s. */
async function stopGroup(child, signal = "SIGTERM") {
  if (child.exitCode !== null || child.pid === undefined) return
  const exited = new Promise((r) => child.once("exit", r))
  try {
    process.kill(-child.pid, signal)
  } catch {
    return // already gone
  }
  const done = await Promise.race([exited.then(() => true), sleep(10_000).then(() => false)])
  if (!done && signal !== "SIGKILL") await stopGroup(child, "SIGKILL")
}

/**
 * The check certifies a build of this commit, not whatever dist/ happens to hold:
 * dist/BUILD_INFO.json must carry HEAD's sha. Uncommitted changes only warn, since
 * the build may or may not include them.
 */
function distMatchesHead() {
  const info = join(root, "dist", "BUILD_INFO.json")
  if (!existsSync(join(root, "dist", "cli.js")) || !existsSync(join(root, "dist", "web", "server.js")) || !existsSync(info)) {
    fail("dist/ is not built; run `pnpm build:dist` first")
  }
  const { sha } = JSON.parse(readFileSync(info, "utf8"))
  const head = must("git", ["rev-parse", "HEAD"], { cwd: root, env: process.env }).trim()
  if (sha !== head) fail(`dist/ was built from ${sha ?? "an unknown commit"}, not HEAD ${head}; run \`pnpm build:dist\` again`)
  const dirty = must("git", ["status", "--porcelain", "--untracked-files=no"], { cwd: root, env: process.env }).trim()
  if (dirty) console.error(`warning: the working tree has uncommitted changes; dist/ may not match HEAD exactly:\n${dirty}`)
}

async function main() {
  distMatchesHead()
  console.log(`temp: ${tmp}`)
  const tarball = packTarball()

  step("install into a temp prefix")
  mkdirSync(home)
  must("npm", ["i", "-g", "--prefix", prefix, "--no-audit", "--no-fund", tarball])
  const orbit = join(prefix, "bin", "orbit")
  const pkg = join(prefix, "lib", "node_modules", "@ooozzy", "orbit")
  if (!existsSync(orbit) || !existsSync(join(pkg, "dist", "cli.js"))) fail(`the install has no ${orbit} or ${pkg}`)
  console.log(`installed ${pkg}`)
  writeStubClaude()
  makeRepo()

  step("orbit --version")
  const want = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version
  const got = must(orbit, ["--version"]).trim()
  console.log(got)
  if (got !== want) fail(`orbit --version says ${got}, package.json says ${want}`)

  step("orbit init")
  console.log(must(orbit, ["init"]).trimEnd())
  step("orbit add")
  const added = must(orbit, ["add", repo])
  console.log(added.trimEnd())
  const venture = /as venture (\S+)/.exec(added)?.[1] ?? fail("orbit add did not name the venture it created")

  doctor(orbit)
  rebuildHintWorks(orbit, pkg)

  step("licences of the installed production tree")
  console.log(must(process.execPath, [join(root, "scripts", "check-licenses.mjs"), pkg]).trimEnd())

  step("orbit brief (stops at the stub claude)")
  const brief = run(orbit, ["brief", venture])
  console.log(brief.out.trimEnd())
  if (!/pack-check stub/.test(brief.out)) fail("orbit brief should have reached the stub claude and failed there")
  await agentTools(pkg)

  await serve(orbit, pkg, venture)
  // The checked bytes, kept for publishing (CI uploads them as an artifact).
  const keep = process.env.ORBIT_PACK_OUT
  if (keep) {
    mkdirSync(keep, { recursive: true })
    copyFileSync(tarball, join(keep, basename(tarball)))
    console.log(`kept the checked tarball: ${join(keep, basename(tarball))}`)
  }
  console.log("\npack check PASS")
}

/** Remove the temp folder; a process still writing there gets one short retry. Never throws. */
function removeTemp() {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      rmSync(tmp, { recursive: true, force: true })
      return
    } catch (e) {
      if (attempt === 1) console.error(`cleanup: could not remove ${tmp}: ${e instanceof Error ? e.message : e}`)
      else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500)
    }
  }
}

let failed = false
try {
  await main()
} catch (e) {
  failed = true
  console.error(`\npack check FAIL: ${e instanceof Error ? e.message : e}`)
} finally {
  for (const c of children) {
    try {
      if (groupLeaders.has(c)) killGroup(c.pid)
      else if (c.exitCode === null) c.kill("SIGKILL")
    } catch (e) {
      console.error(`cleanup: could not stop pid ${c.pid}: ${e instanceof Error ? e.message : e}`)
    }
  }
  if (failed && process.env.ORBIT_PACK_KEEP) console.error(`kept ${tmp}`)
  else removeTemp()
}
process.exit(failed ? 1 : 0)
