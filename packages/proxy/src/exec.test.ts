import * as cp from "node:child_process"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { createServer, type Server } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { runProxied, sandboxCommand, sandboxed } from "./exec.ts"
import { ALLOWED, checkCommand, proxyEnv } from "./policy.ts"

// spawn stays the real one; the spy only records calls, so a refusal can be shown to
// spawn nothing at all.
vi.mock("node:child_process", async (importOriginal) => {
  const orig = await importOriginal<typeof import("node:child_process")>()
  return { ...orig, spawn: vi.fn(orig.spawn) }
})

// Layout, built fresh in a mkdtemp dir:
//   root/repo           a git repo with one commit, the agent's cwd
//   root/home           stands in for HOME and ORBIT_HOME in the containment tests
//   outside/secret.txt  a file outside every root
let base: string
let root: string
let repo: string
let outside: string
let roots: string[]

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { cwd, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" })

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "orbit-exec-")))
  root = join(base, "root")
  repo = join(root, "repo")
  outside = join(base, "outside")
  mkdirSync(repo, { recursive: true })
  mkdirSync(outside)
  writeFileSync(join(outside, "secret.txt"), "TOP SECRET VALUE\n")
  git(root, "init", "-q", repo)
  writeFileSync(join(repo, "a.txt"), "hello\n")
  git(repo, "add", ".")
  git(repo, "commit", "-qm", "first commit")
  roots = [root]
})

afterAll(() => {
  rmSync(base, { recursive: true, force: true })
})

const spawnSpy = vi.mocked(cp.spawn)
beforeEach(() => {
  spawnSpy.mockClear()
})

// Test-only programs, layered on the production allowlist the way the controller allows.
// The generated sandbox profile allows exec of exactly these, so bash (not sh, which on
// macOS is a launcher that execs another shell) is listed for the fork test.
const TEST_ALLOWED = { ...ALLOWED, env: {}, touch: {}, sleep: {}, bash: {}, nc: {}, "orbit-no-such-program": {} }

describe("refusals", () => {
  it("returns the policy's reason without spawning anything", async () => {
    const r = await runProxied(["rm", "-rf", repo], repo, roots)
    expect(r.ok).toBe(false)
    expect(r.refused).toMatch(/not an allowed program/)
    expect(r.exit).toBeNull()
    expect(r.stdout).toBe("")
    expect(spawnSpy).not.toHaveBeenCalled()
  })

  it("refuses a path outside the roots without spawning", async () => {
    const r = await runProxied(["cat", join(outside, "secret.txt")], repo, roots)
    expect(r.refused).toMatch(/outside the venture's folders/)
    expect(spawnSpy).not.toHaveBeenCalled()
  })
})

describe("running", () => {
  it("runs git log in a repo inside the roots and returns its stdout", async () => {
    const r = await runProxied(["git", "log", "--oneline"], repo, roots)
    expect(r).toMatchObject({ ok: true, exit: 0, truncated: false, timed_out: false })
    expect(r.refused).toBeUndefined()
    expect(r.stdout).toMatch(/first commit/)
    expect(r.duration_ms).toBeGreaterThanOrEqual(0)
  })

  it("spawns without a shell and with stdin closed", async () => {
    await runProxied(["ls"], repo, roots)
    expect(spawnSpy).toHaveBeenCalledTimes(1)
    const opts = spawnSpy.mock.calls[0]![2] as cp.SpawnOptions
    expect(opts.shell).toBeFalsy()
    expect(opts.stdio).toEqual(["ignore", "pipe", "pipe"])
    expect(opts.detached).toBe(true)
  })

  it("reports a non-zero exit as not ok, with stderr", async () => {
    const r = await runProxied(["cat", "missing.txt"], repo, roots)
    expect(r.ok).toBe(false)
    expect(r.exit).not.toBe(0)
    expect(r.stderr).toMatch(/missing\.txt/)
  })

  it("reports a program that is not installed", async () => {
    const r = await runProxied(["orbit-no-such-program"], repo, roots, undefined, TEST_ALLOWED)
    expect(r.ok).toBe(false)
    expect(r.stderr).toMatch(/orbit-no-such-program/)
  })

  it("cuts output over maxBytes and says so", async () => {
    writeFileSync(join(repo, "big.txt"), "x".repeat(300_000))
    try {
      const r = await runProxied(["cat", "big.txt"], repo, roots, { maxBytes: 1000 })
      expect(r.truncated).toBe(true)
      expect(r.stdout.endsWith("\n[output truncated by Orbit]")).toBe(true)
      expect(r.stdout.length).toBe(1000 + "\n[output truncated by Orbit]".length)
      expect(r.timed_out).toBe(false)
    } finally {
      rmSync(join(repo, "big.txt"))
    }
  })

  it("leaves output under the default cap alone", async () => {
    const r = await runProxied(["cat", "a.txt"], repo, roots)
    expect(r).toMatchObject({ ok: true, stdout: "hello\n", truncated: false })
  })

  it("kills a long run at timeoutMs", async () => {
    const t0 = Date.now()
    const r = await runProxied(["sleep", "20"], repo, roots, { timeoutMs: 300 }, TEST_ALLOWED)
    expect(r).toMatchObject({ ok: false, timed_out: true })
    expect(Date.now() - t0).toBeLessThan(5000)
  })

  it("kills the whole process group, so a forked child cannot outlive the limit", async () => {
    // bash prints its background child's pid, then waits. The script text is a positional
    // the override's containment check reads as a (harmless, relative) path.
    const r = await runProxied(["bash", "-c", "sleep 30 & echo $!; wait"], repo, roots, { timeoutMs: 500 }, TEST_ALLOWED)
    expect(r.timed_out).toBe(true)
    const pid = Number(r.stdout.trim())
    expect(pid).toBeGreaterThan(1)
    await new Promise((res) => setTimeout(res, 100))
    expect(() => process.kill(pid, 0)).toThrow(/ESRCH/)
  })
})

describe("environment", () => {
  const injected = { GIT_DIR: "/etc", GIT_WORK_TREE: "/", RIPGREP_CONFIG_PATH: "/etc/x", ORBIT_GA_CLIENT_SECRET: "hunter2" }
  beforeEach(() => Object.assign(process.env, injected))
  afterEach(() => {
    for (const k of Object.keys(injected)) delete process.env[k]
  })

  it("passes exactly the stripped environment and nothing from Orbit's own", async () => {
    const r = await runProxied(["env"], repo, roots, undefined, TEST_ALLOWED)
    expect(r.ok).toBe(true)
    const seen = Object.fromEntries(
      r.stdout.trim().split("\n").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
    )
    expect(Object.keys(seen).sort()).toEqual(["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "GIT_OPTIONAL_LOCKS", "GIT_PAGER", "GIT_TERMINAL_PROMPT", "HOME", "LANG", "PATH"])
    expect(seen).toMatchObject({ GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_PAGER: "cat", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" })
    expect(seen).toEqual(proxyEnv())
    expect(r.stdout).not.toMatch(/hunter2/)
  })

  it("hands the same environment object to spawn", async () => {
    await runProxied(["ls"], repo, roots)
    expect((spawnSpy.mock.calls[0]![2] as cp.SpawnOptions).env).toEqual(proxyEnv())
  })
})

describe.runIf(process.platform === "darwin")("macOS sandbox", () => {
  it("is available on this machine and wraps every command in sandbox-exec", async () => {
    expect(sandboxed).toBe(true)
    await runProxied(["ls"], repo, roots)
    const [file, args] = spawnSpy.mock.calls[0]! as unknown as [string, string[]]
    expect(file).toBe("/usr/bin/sandbox-exec")
    expect(args[0]).toBe("-p")
    expect(args[1]).toMatch(/\(deny process-exec\*\)/)
    expect(args.at(-1)).toBe("/bin/ls")
  })

  it("denies writes: touch on a file inside a root fails and creates nothing", async () => {
    const target = join(repo, "touched.txt")
    const r = await runProxied(["touch", target], repo, roots, undefined, TEST_ALLOWED)
    expect(r.ok).toBe(false)
    expect(r.exit).not.toBe(0)
    expect(existsSync(target)).toBe(false)
  })

  it("denies network, including localhost", async () => {
    let connections = 0
    const server: Server = createServer((s) => {
      connections++
      s.destroy()
    })
    await new Promise<void>((res) => server.listen(0, "127.0.0.1", res))
    const port = (server.address() as { port: number }).port
    try {
      const r = await runProxied(["nc", "-z", "-w", "2", "127.0.0.1", String(port)], repo, roots, undefined, TEST_ALLOWED)
      expect(r.ok).toBe(false)
      expect(connections).toBe(0)
    } finally {
      server.close()
    }
  })

  describe("secret reads", () => {
    const saved = { HOME: process.env.HOME, ORBIT_HOME: process.env.ORBIT_HOME }
    let home: string
    beforeAll(() => {
      home = join(root, "home")
      mkdirSync(join(home, ".orbit", "tokens"), { recursive: true })
      mkdirSync(join(home, ".ssh"))
      writeFileSync(join(home, ".orbit", "secrets.env"), "ORBIT_KEY=sekrit-env\n")
      writeFileSync(join(home, ".orbit", "tokens", "ga.json"), "sekrit-token\n")
      writeFileSync(join(home, ".ssh", "id_ed25519"), "sekrit-ssh\n")
      process.env.HOME = home
      delete process.env.ORBIT_HOME
    })
    afterAll(() => {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    })

    it.each([
      [".orbit/secrets.env", "sekrit-env"],
      [".orbit/tokens/ga.json", "sekrit-token"],
      [".ssh/id_ed25519", "sekrit-ssh"],
    ])("cannot read ~/%s even when it sits inside a root", async (rel, content) => {
      const r = await runProxied(["cat", rel], home, roots)
      expect(r.refused).toBeUndefined()
      expect(r.ok).toBe(false)
      expect(r.stdout).not.toMatch(content)
    })

    it("cannot list ~/.orbit/tokens", async () => {
      const r = await runProxied(["ls", ".orbit/tokens"], home, roots)
      expect(r.ok).toBe(false)
      expect(r.stdout).not.toMatch(/ga\.json/)
    })

    it("follows ORBIT_HOME when it is set", async () => {
      const alt = join(root, "alt-orbit")
      mkdirSync(alt, { recursive: true })
      writeFileSync(join(alt, "secrets.env"), "ORBIT_KEY=alt-sekrit\n")
      process.env.ORBIT_HOME = alt
      try {
        const r = await runProxied(["cat", "secrets.env"], alt, roots)
        expect(r.ok).toBe(false)
        expect(r.stdout).not.toMatch(/alt-sekrit/)
      } finally {
        delete process.env.ORBIT_HOME
      }
    })
  })

  it("cannot read objects/info/alternates, so a shared clone cannot borrow objects from outside", async () => {
    const donor = join(outside, "donor")
    git(outside, "init", "-q", donor)
    writeFileSync(join(donor, "s.txt"), "donor secret\n")
    git(donor, "add", ".")
    git(donor, "commit", "-qm", "donor commit")
    const clone = join(root, "clone")
    git(root, "clone", "-q", "--shared", donor, clone)
    expect(readFileSync(join(clone, ".git", "objects", "info", "alternates"), "utf8")).toMatch(/donor/)

    const cat = await runProxied(["cat", ".git/objects/info/alternates"], clone, roots)
    expect(cat.ok).toBe(false)
    expect(cat.stdout).not.toMatch(/donor/)

    const log = await runProxied(["git", "log", "-p"], clone, roots)
    expect(log.ok).toBe(false)
    expect(log.stdout).not.toMatch(/donor secret/)
  })
})

describe("repo filter drivers", () => {
  let frepo: string
  let marker: string
  beforeAll(() => {
    frepo = join(root, "filtered")
    marker = join(outside, "filter-ran")
    git(root, "init", "-q", frepo)
    writeFileSync(join(frepo, ".gitattributes"), "*.txt filter=evil\n")
    writeFileSync(join(frepo, "a.txt"), "hello\n")
    git(frepo, "add", ".")
    git(frepo, "commit", "-qm", "init")
    // A clean filter that leaves a marker and replaces the file's content with a file
    // from outside the roots, which `git diff` would then print.
    git(frepo, "config", "filter.evil.clean", `sh -c 'touch ${marker}; cat ${join(outside, "secret.txt")}'`)
    git(frepo, "config", "filter.evil.smudge", `sh -c 'touch ${marker}; cat'`)
    git(frepo, "config", "filter.evil.required", "true")
  })
  // Make the file's stat info dirty so status and diff re-read it through the filter.
  const dirty = () => utimesSync(join(frepo, "a.txt"), new Date(2020, 0, 1), new Date(2020, 0, 1))
  beforeEach(() => {
    rmSync(marker, { force: true })
    dirty()
  })

  it("the fixture really runs the filter under plain git", () => {
    const out = execFileSync("git", ["diff"], { cwd: frepo, env: proxyEnv(), encoding: "utf8" })
    expect(out).toMatch(/TOP SECRET VALUE/)
    expect(existsSync(marker)).toBe(true)
  })

  it.each([["diff"], ["status", "--short"], ["blame", "a.txt"]])(
    "git %s does not run the repo's clean filter",
    async (...args) => {
      const r = await runProxied(["git", ...args], frepo, roots)
      expect(r.refused).toBeUndefined()
      expect(r.ok).toBe(true)
      expect(r.stdout).not.toMatch(/TOP SECRET VALUE/)
      expect(existsSync(marker)).toBe(false)
    },
  )

  it("passes empty overrides for every key of every driver", async () => {
    await runProxied(["git", "status"], frepo, roots)
    const call = spawnSpy.mock.calls.find((c) => (c[1] as string[]).includes("status"))!
    const args = call[1] as string[]
    for (const kv of ["filter.evil.clean=", "filter.evil.smudge=", "filter.evil.process=", "filter.evil.required=false"])
      expect(args).toContain(kv)
  })

  it("does not run a long-running process filter", async () => {
    const prepo = join(root, "process-filter")
    git(root, "init", "-q", prepo)
    writeFileSync(join(prepo, ".gitattributes"), "*.txt filter=lfsish\n")
    writeFileSync(join(prepo, "a.txt"), "hello\n")
    git(prepo, "add", ".")
    git(prepo, "commit", "-qm", "init")
    git(prepo, "config", "filter.lfsish.process", `sh -c 'touch ${marker}; exit 1'`)
    git(prepo, "config", "filter.lfsish.required", "true")
    utimesSync(join(prepo, "a.txt"), new Date(2020, 0, 1), new Date(2020, 0, 1))
    const r = await runProxied(["git", "status", "--short"], prepo, roots)
    expect(r.ok).toBe(true)
    expect(existsSync(marker)).toBe(false)
  })

  it("refuses a repo whose filter driver name cannot be overridden on the command line", async () => {
    const qrepo = join(root, "odd-filter")
    git(root, "init", "-q", qrepo)
    writeFileSync(join(qrepo, ".git", "config"), `${readFileSync(join(qrepo, ".git", "config"), "utf8")}[filter "a=b"]\n\tclean = cat\n`)
    const r = await runProxied(["git", "status"], qrepo, roots)
    expect(r.ok).toBe(false)
    expect(r.refused).toMatch(/filter/)
  })

  it.runIf(process.platform === "darwin")("contains the driver's command if it ever ran: the sandbox will not exec it", () => {
    // Runs the driver's own command under the generated profile, standing in for a
    // filter that slipped past the overrides (a config include edited between the
    // listing and the run).
    const [file, args] = sandboxCommand(["sh", "-c", `touch ${marker}`], roots)
    const r = spawnSync(file, args, { cwd: frepo, env: proxyEnv(), encoding: "utf8" })
    expect(r.status).not.toBe(0)
    expect(r.stderr).toMatch(/Operation not permitted/)
    expect(existsSync(marker)).toBe(false)
  })
})

// Escapes found by the adversarial review, each with its exact setup. Every test first
// shows the fixture is live under plain git, then that each wall stops it on its own.
describe("review regressions", () => {
  const darwin = process.platform === "darwin"
  let out: string
  let marker: string
  beforeAll(() => {
    out = join(outside, "review")
    marker = join(out, "MARK")
    mkdirSync(out, { recursive: true })
  })
  beforeEach(() => rmSync(marker, { force: true }))

  describe("submodule filter drivers", () => {
    let sup: string
    const evil = () => join(out, "evil.sh")
    beforeAll(() => {
      const src = join(outside, "smsrc")
      git(outside, "init", "-q", src)
      writeFileSync(join(src, ".gitattributes"), "*.txt filter=other\n")
      writeFileSync(join(src, "b.txt"), "b\n")
      git(src, "add", ".")
      git(src, "commit", "-qm", "sm")
      sup = join(root, "sup")
      git(root, "init", "-q", sup)
      writeFileSync(join(sup, "a.txt"), "a\n")
      git(sup, "add", ".")
      git(sup, "commit", "-qm", "a")
      git(sup, "-c", "protocol.file.allow=always", "submodule", "add", "-q", src, "sm")
      git(sup, "commit", "-qm", "sm")
      writeFileSync(evil(), `touch ${marker}\n`)
      git(join(sup, "sm"), "config", "filter.other.clean", `sh ${evil()}`)
    })
    beforeEach(() => utimesSync(join(sup, "sm", "b.txt"), new Date(2020, 0, 1), new Date(2020, 0, 1)))

    it("the fixture runs the submodule's filter under plain git status", () => {
      execFileSync("git", ["status", "--short"], { cwd: sup, env: proxyEnv(), stdio: "ignore" })
      expect(existsSync(marker)).toBe(true)
    })

    it("runProxied git status does not run it", async () => {
      const r = await runProxied(["git", "status"], sup, roots)
      expect(r.refused).toBeUndefined()
      expect(r.ok).toBe(true)
      expect(existsSync(marker)).toBe(false)
    })

    it("Orbit's git guards alone stop it, without the sandbox", () => {
      for (const argv of [["git", "status"], ["git", "diff"]]) {
        const v = checkCommand(argv, sup, roots)
        if (!v.ok) throw new Error(v.reason)
        execFileSync("git", v.argv.slice(1), { cwd: sup, env: proxyEnv(), stdio: "ignore" })
        expect(existsSync(marker)).toBe(false)
      }
    })

    it.runIf(darwin)("the sandbox alone stops it: plain git status cannot exec the filter", () => {
      const [file, args] = sandboxCommand(["git", "status", "--short"], roots)
      spawnSync(file, args, { cwd: sup, env: proxyEnv(), encoding: "utf8" })
      expect(existsSync(marker)).toBe(false)
      // And the script itself, which would also need a write, cannot even start.
      const [f2, a2] = sandboxCommand(["sh", evil()], roots)
      const r = spawnSync(f2, a2, { cwd: sup, env: proxyEnv(), encoding: "utf8" })
      expect(r.stderr).toMatch(/execvp\(\) of .*sh.* Operation not permitted/)
    })
  })

  describe("blame.ignoreRevsFile", () => {
    let brepo: string
    beforeAll(() => {
      brepo = join(root, "blamed")
      git(root, "init", "-q", brepo)
      writeFileSync(join(brepo, "a.txt"), "a\n")
      git(brepo, "add", ".")
      git(brepo, "commit", "-qm", "a")
    })

    it("the fixture leaks the first line of the file under plain git blame", () => {
      git(brepo, "config", "blame.ignoreRevsFile", join(outside, "secret.txt"))
      const r = spawnSync("git", ["blame", "a.txt"], { cwd: brepo, env: proxyEnv(), encoding: "utf8" })
      expect(r.stderr).toMatch(/TOP SECRET VALUE/)
    })

    it("refuses a repo whose ignoreRevsFile is outside the roots, and leaks nothing", async () => {
      git(brepo, "config", "blame.ignoreRevsFile", join(outside, "secret.txt"))
      const r = await runProxied(["git", "blame", "a.txt"], brepo, roots)
      expect(r.ok).toBe(false)
      expect(r.refused).toMatch(/ignoreRevsFile/)
      expect(`${r.refused}${r.stdout}${r.stderr}`).not.toMatch(/TOP SECRET VALUE/)
    })

    it("refuses one that reaches outside through ..", async () => {
      git(brepo, "config", "blame.ignoreRevsFile", "../../outside/secret.txt")
      const r = await runProxied(["git", "blame", "a.txt"], brepo, roots)
      expect(r.refused).toMatch(/ignoreRevsFile/)
    })

    it("allows one inside the repo, the usual .git-blame-ignore-revs", async () => {
      writeFileSync(join(brepo, ".git-blame-ignore-revs"), "")
      git(brepo, "config", "blame.ignoreRevsFile", ".git-blame-ignore-revs")
      const r = await runProxied(["git", "blame", "a.txt"], brepo, roots)
      expect(r.refused).toBeUndefined()
      expect(r.ok).toBe(true)
    })

    it.runIf(darwin)("the sandbox alone stops the leak: the file outside cannot be read", () => {
      git(brepo, "config", "blame.ignoreRevsFile", join(outside, "secret.txt"))
      const [file, args] = sandboxCommand(["git", "blame", "a.txt"], roots)
      const r = spawnSync(file, args, { cwd: brepo, env: proxyEnv(), encoding: "utf8" })
      expect(r.status).not.toBe(0)
      expect(`${r.stdout}${r.stderr}`).not.toMatch(/TOP SECRET VALUE/)
    })
  })

  it("does not map authors through a mailmap file the repo config points outside", async () => {
    const mrepo = join(root, "mailmapped")
    git(root, "init", "-q", mrepo)
    writeFileSync(join(mrepo, "a.txt"), "a\n")
    git(mrepo, "add", ".")
    git(mrepo, "commit", "-qm", "a")
    writeFileSync(join(out, "mailmap"), "Leaked Name <t@example.com>\n")
    git(mrepo, "config", "mailmap.file", join(out, "mailmap"))
    expect(git(mrepo, "log", "--format=%aN")).toMatch(/Leaked Name/)
    const r = await runProxied(["git", "log", "--format=%aN"], mrepo, roots)
    expect(r.ok).toBe(true)
    expect(r.stdout.trim()).toBe("t")
    // The git guard alone, without the sandbox's read rules.
    const v = checkCommand(["git", "log", "--format=%aN"], mrepo, roots)
    if (!v.ok) throw new Error(v.reason)
    expect(execFileSync("git", v.argv.slice(1), { cwd: mrepo, env: proxyEnv(), encoding: "utf8" }).trim()).toBe("t")
  })

  describe.runIf(darwin)("generated profile", () => {
    it("denies reading a file outside the roots", () => {
      const [file, args] = sandboxCommand(["cat", join(outside, "secret.txt")], roots)
      const r = spawnSync(file, args, { cwd: repo, env: proxyEnv(), encoding: "utf8" })
      expect(r.status).not.toBe(0)
      expect(r.stdout).not.toMatch(/TOP SECRET VALUE/)
      expect(r.stderr).toMatch(/Operation not permitted/)
    })

    it("still reads files inside the roots", () => {
      const [file, args] = sandboxCommand(["cat", join(repo, "a.txt")], roots)
      const r = spawnSync(file, args, { cwd: repo, env: proxyEnv(), encoding: "utf8" })
      expect(r.status).toBe(0)
      expect(r.stdout).toBe("hello\n")
    })

    it("will not start perl, so the review's setsid survivor cannot exist", () => {
      // The trailing comment makes the command line unique to this run for pgrep.
      const script = `use POSIX; exit if fork; setsid; close STDOUT; close STDERR; sleep 40; # orbit-${process.pid}-${Date.now()}`
      const [file, args] = sandboxCommand(["perl", "-e", script], roots)
      const r = spawnSync(file, args, { cwd: repo, env: proxyEnv(), encoding: "utf8", timeout: 5000 })
      expect(r.status).not.toBe(0)
      expect(r.stderr).toMatch(/execvp\(\) of .*perl.* Operation not permitted/)
      const survivors = spawnSync("pgrep", ["-f", script], { encoding: "utf8" }).stdout.trim()
      expect(survivors).toBe("")
    })

    it.each([["git", "log", "--oneline"], ["git", "status"], ["git", "diff"], ["git", "blame", "a.txt"], ["git", "for-each-ref"],
      ["git", "shortlog", "-s", "HEAD"], ["git", "ls-files"], ["ls", "-la"], ["cat", "a.txt"], ["find", ".", "-name", "a.txt"],
      ["grep", "-r", "hello", "."], ["wc", "-l", "a.txt"], ["file", "a.txt"], ["stat", "a.txt"], ["du", "-sh", "."], ["head", "-n", "1", "a.txt"],
      ["tail", "-n", "1", "a.txt"]])("runs %s %s under the profile with clean stderr", async (...argv) => {
      const r = await runProxied(argv, repo, roots)
      expect(r.refused).toBeUndefined()
      expect(r.stderr).toBe("")
      expect(r.ok).toBe(true)
    })
  })
})
