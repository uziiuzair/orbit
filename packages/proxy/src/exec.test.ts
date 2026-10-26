import * as cp from "node:child_process"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { createServer, type Server } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { runProxied, sandboxed } from "./exec.ts"
import { ALLOWED, proxyEnv } from "./policy.ts"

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
const TEST_ALLOWED = { ...ALLOWED, env: {}, touch: {}, sleep: {}, sh: {}, nc: {}, "orbit-no-such-program": {} }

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
    // sh prints its background child's pid, then waits. The script text is a positional
    // the override's containment check reads as a (harmless, relative) path.
    const r = await runProxied(["sh", "-c", "sleep 30 & echo $!; wait"], repo, roots, { timeoutMs: 500 }, TEST_ALLOWED)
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
    expect(args).toContain("-f")
    expect(args[args.indexOf("-f") + 1]).toMatch(/sandbox\.sb$/)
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

  it.runIf(process.platform === "darwin")("contains the driver's command if it ever ran: the sandbox stops its write", async () => {
    // Runs the driver's own command under the proxy, standing in for a filter that
    // slipped past the overrides (a config include edited between the check and the run).
    const r = await runProxied(["sh", "-c", `touch ${marker}`], frepo, roots, undefined, TEST_ALLOWED)
    expect(r.ok).toBe(false)
    expect(existsSync(marker)).toBe(false)
  })
})
