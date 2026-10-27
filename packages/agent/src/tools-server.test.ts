import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { observations, open, startAgentRun, type DB } from "@orbit/db"
import type { VentureConfig } from "@orbit/attribute"
import { encodeClaudeProjectDir, rootsFor } from "./roots.ts"
import { createToolsServer } from "./tools-server.ts"

// Layout, built fresh in a mkdtemp dir:
//   products/app                      a git repo with one commit (the venture's folder)
//   products/app/.claude/worktrees/wt a linked worktree of it
//   projects/<encoded app>            Claude Code session dir for the main checkout
//   projects/<encoded wt>             and for the worktree
//   projects/<encoded other>          a session dir for a folder outside the venture
//   outside/secret.txt                a file outside every root
let base: string
let app: string
let wt: string
let projects: string
let outside: string
let db: DB

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { cwd, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" })

const venture = (folders: string[]): VentureConfig => ({
  id: "app",
  name: "App",
  status: "active",
  track: true,
  folders,
  repos: [],
  domains: [],
  aliases: [],
  calendar_prefixes: [],
  ga_properties: [],
})

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "orbit-agent-")))
  app = join(base, "products", "app")
  projects = join(base, "projects")
  outside = join(base, "outside")
  mkdirSync(app, { recursive: true })
  mkdirSync(outside)
  writeFileSync(join(outside, "secret.txt"), "TOP SECRET VALUE\n")
  git(app, "init", "-q", "-b", "main")
  writeFileSync(join(app, "notes.txt"), Array.from({ length: 1000 }, (_, i) => `line ${i + 1}`).join("\n") + "\n")
  git(app, "add", ".")
  git(app, "commit", "-qm", "first commit")
  wt = join(app, ".claude", "worktrees", "wt")
  git(app, "worktree", "add", "-q", "-b", "wt", wt)
  for (const p of [app, wt, join(base, "products", "other")]) mkdirSync(join(projects, encodeClaudeProjectDir(p)), { recursive: true })
  db = open(join(base, "orbit.sqlite"))
})

afterAll(() => {
  db.close()
  rmSync(base, { recursive: true, force: true })
})

describe("encodeClaudeProjectDir", () => {
  // Real names from ~/.claude/projects: every "/" and "." becomes "-", so a
  // dot-folder after a slash shows up as a double dash.
  it.each([
    ["/Users/uzairhayat/ooozzy/presence/.claude/worktrees/milega-mockup-c03b31", "-Users-uzairhayat-ooozzy-presence--claude-worktrees-milega-mockup-c03b31"],
    ["/Users/uzairhayat/ooozzy/arlo", "-Users-uzairhayat-ooozzy-arlo"],
    ["/Users/uzairhayat/ooozzy/Experiments/conduit-code/.claude/worktrees/wt-1019-0057", "-Users-uzairhayat-ooozzy-Experiments-conduit-code--claude-worktrees-wt-1019-0057"],
    ["/Users/uzairhayat/.paperclip/instances/default/workspaces/186f3944", "-Users-uzairhayat--paperclip-instances-default-workspaces-186f3944"],
  ])("%s", (path, name) => {
    expect(encodeClaudeProjectDir(path)).toBe(name)
  })
})

describe("rootsFor", () => {
  it("includes the repo folder, its worktrees, and the session dir of each", () => {
    const roots = rootsFor(venture([app]), projects)
    expect(roots).toEqual([
      app,
      wt,
      join(projects, encodeClaudeProjectDir(app)),
      join(projects, encodeClaudeProjectDir(wt)),
    ])
  })

  it("skips session dirs that do not exist and folders that are not repos", () => {
    rmSync(join(projects, encodeClaudeProjectDir(wt)), { recursive: true })
    try {
      expect(rootsFor(venture([app, join(base, "products", "nope")]), projects)).toEqual([app, wt, join(projects, encodeClaudeProjectDir(app))])
    } finally {
      mkdirSync(join(projects, encodeClaudeProjectDir(wt)))
    }
  })
})

// A session file as Claude Code writes it: a long first record (a headless run's prompt
// pushes the entrypoint key well past 4 KB), then records naming the entrypoint.
const transcript = (entrypoint: string) =>
  JSON.stringify({ type: "queue-operation", operation: "enqueue", content: `${"x".repeat(20_000)} "entrypoint":"cli"` }) +
  "\n" +
  JSON.stringify({ type: "user", entrypoint, message: { role: "user", content: "hello" } }) +
  "\n"

describe("rootsFor with headless transcripts", () => {
  it("leaves out a session dir holding only headless runs' transcripts, keeps a mixed one", () => {
    const home = mkdtempSync(join(tmpdir(), "orbit-agent-home-"))
    try {
      const proj = join(home, ".claude", "projects")
      const main = join(proj, encodeClaudeProjectDir(app))
      const live = join(proj, encodeClaudeProjectDir(wt))
      mkdirSync(main, { recursive: true })
      mkdirSync(live, { recursive: true })
      writeFileSync(join(main, "briefing.jsonl"), transcript("sdk-cli"))
      writeFileSync(join(live, "briefing.jsonl"), transcript("sdk-cli"))
      writeFileSync(join(live, "founder.jsonl"), transcript("cli"))
      expect(rootsFor(venture([app]), proj)).toEqual([app, wt, live])
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

describe("rootsFor with removed worktrees", () => {
  it("includes session dirs of removed worktrees and never a sibling folder's", () => {
    const home = mkdtempSync(join(tmpdir(), "orbit-agent-home-"))
    try {
      const proj = join(home, ".claude", "projects")
      const enc = encodeClaudeProjectDir(app)
      const removed = join(proj, `${enc}--claude-worktrees-merged-lane-1a2b3c`)
      const live = join(proj, encodeClaudeProjectDir(wt))
      for (const d of [join(proj, enc), live, removed, join(proj, `${enc}-desktop`), join(proj, `${enc}-desktop--claude-worktrees-x`)]) {
        mkdirSync(d, { recursive: true })
      }
      // A stray file with the prefix is not a session dir.
      writeFileSync(join(proj, `${enc}--claude-worktrees-file`), "")
      expect(rootsFor(venture([app]), proj)).toEqual([app, wt, join(proj, enc), live, removed])
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

async function connect(runId: string, roots: string[]) {
  const server = createToolsServer({ db, runId, roots })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: "test", version: "0.0.0" })
  await Promise.all([server.connect(serverSide), client.connect(clientSide)])
  const call = async (name: string, args: Record<string, unknown>) => {
    const res = await client.callTool({ name, arguments: args })
    const content = res.content as Array<{ type: string; text: string }>
    expect(content).toHaveLength(1)
    return content[0]!.text
  }
  return { call, close: () => client.close() }
}

/** Split "[obs:<id>] rest" into id and rest. */
function split(text: string): { id: string; rest: string } {
  const m = /^\[obs:([0-9A-Z]{26})\] ([\s\S]*)$/.exec(text)
  expect(m, `no observation prefix on: ${text.slice(0, 80)}`).not.toBeNull()
  return { id: m![1]!, rest: m![2]! }
}

describe("tools server", () => {
  it("lists exactly exec and read_file", async () => {
    const server = createToolsServer({ db, runId: startAgentRun(db, "app", "manual", "test"), roots: [app] })
    const [c, s] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: "test", version: "0.0.0" })
    await Promise.all([server.connect(s), client.connect(c)])
    const { tools } = await client.listTools()
    expect(tools.map((t) => t.name).sort()).toEqual(["exec", "read_file"])
    await client.close()
  })

  it("exec runs git log -1 and records one observation equal to the returned text", async () => {
    const runId = startAgentRun(db, "app", "manual", "test")
    const { call, close } = await connect(runId, [app, wt])
    const text = await call("exec", { argv: ["git", "log", "-1", "--format=%s"], cwd: app })
    const { id, rest } = split(text)
    expect(rest).toContain("first commit")
    const obs = observations(db, runId)
    expect(obs).toHaveLength(1)
    expect(obs[0]!.id).toBe(id)
    expect(obs[0]!.tool).toBe("exec")
    expect(obs[0]!.output).toBe(rest)
    expect(JSON.parse(obs[0]!.input)).toEqual({ argv: ["git", "log", "-1", "--format=%s"], cwd: app })
    await close()
  })

  it("exec defaults cwd to the first root", async () => {
    const runId = startAgentRun(db, "app", "manual", "test")
    const { call, close } = await connect(runId, [app])
    const { rest } = split(await call("exec", { argv: ["git", "log", "-1", "--format=%s"] }))
    expect(rest).toContain("first commit")
    await close()
  })

  it("a refused command records an observation carrying the refusal", async () => {
    const runId = startAgentRun(db, "app", "manual", "test")
    const { call, close } = await connect(runId, [app])
    const text = await call("exec", { argv: ["rm", "-rf", app], cwd: app })
    const { id, rest } = split(text)
    expect(rest).toMatch(/^refused: "rm" is not an allowed program/)
    const obs = observations(db, runId)
    expect(obs.map((o) => o.id)).toEqual([id])
    expect(obs[0]!.output).toBe(rest)
    await close()
  })

  it("exec reading outside the roots is refused and recorded", async () => {
    const runId = startAgentRun(db, "app", "manual", "test")
    const { call, close } = await connect(runId, [app])
    const { rest } = split(await call("exec", { argv: ["cat", join(outside, "secret.txt")], cwd: app }))
    expect(rest).toMatch(/^refused: /)
    expect(rest).not.toContain("TOP SECRET")
    expect(observations(db, runId)[0]!.output).toBe(rest)
    await close()
  })

  it("read_file returns numbered lines from offset with a default limit of 400", async () => {
    const runId = startAgentRun(db, "app", "manual", "test")
    const { call, close } = await connect(runId, [app])
    const { id, rest } = split(await call("read_file", { path: join(app, "notes.txt"), offset: 12 }))
    const lines = rest.split("\n")
    expect(lines[0]).toBe("   12\tline 12")
    expect(lines[399]).toBe("  411\tline 411")
    expect(lines[400]).toMatch(/lines 12-411 of 1000/)
    const obs = observations(db, runId)
    expect(obs.map((o) => o.id)).toEqual([id])
    expect(obs[0]!.tool).toBe("read_file")
    expect(obs[0]!.output).toBe(rest)
    await close()
  })

  it("read_file honours limit and resolves relative paths against the first root", async () => {
    const runId = startAgentRun(db, "app", "manual", "test")
    const { call, close } = await connect(runId, [app])
    const { rest } = split(await call("read_file", { path: "notes.txt", offset: 999, limit: 5 }))
    expect(rest).toBe("  999\tline 999\n 1000\tline 1000")
    await close()
  })

  it("read_file outside the roots returns a refusal and records it", async () => {
    const runId = startAgentRun(db, "app", "manual", "test")
    const { call, close } = await connect(runId, [app])
    const { id, rest } = split(await call("read_file", { path: join(outside, "secret.txt") }))
    expect(rest).toMatch(/^refused: /)
    expect(rest).not.toContain("TOP SECRET")
    const obs = observations(db, runId)
    expect(obs.map((o) => o.id)).toEqual([id])
    expect(obs[0]!.output).toBe(rest)
    await close()
  })

  it("read_file resolves symlinks before the containment check", async () => {
    const link = join(app, "escape.txt")
    symlinkSync(join(outside, "secret.txt"), link)
    try {
      const runId = startAgentRun(db, "app", "manual", "test")
      const { call, close } = await connect(runId, [app])
      for (const path of [link, join(app, "..", "..", "outside", "secret.txt")]) {
        const { rest } = split(await call("read_file", { path }))
        expect(rest).toMatch(/^refused: /)
        expect(rest).not.toContain("TOP SECRET")
      }
      await close()
    } finally {
      rmSync(link)
    }
  })

  it("read_file refuses Orbit's secrets and ssh keys even inside a root", async () => {
    const home = join(base, "home")
    const orbit = join(home, ".orbit")
    mkdirSync(join(orbit, "tokens"), { recursive: true })
    mkdirSync(join(home, ".ssh"))
    writeFileSync(join(orbit, "secrets.env"), "ORBIT_GA_CLIENT_SECRET=hunter2\n")
    writeFileSync(join(orbit, "tokens", "ga.json"), "{\"token\":\"hunter2\"}\n")
    writeFileSync(join(home, ".ssh", "id_ed25519"), "PRIVATE KEY hunter2\n")
    writeFileSync(join(orbit, "ventures.yml"), "ventures: {}\n")
    const prev = { HOME: process.env.HOME, ORBIT_HOME: process.env.ORBIT_HOME }
    process.env.HOME = home
    process.env.ORBIT_HOME = orbit
    try {
      const runId = startAgentRun(db, "app", "manual", "test")
      const { call, close } = await connect(runId, [home])
      for (const path of [join(orbit, "secrets.env"), join(orbit, "tokens", "ga.json"), join(home, ".ssh", "id_ed25519")]) {
        const { rest } = split(await call("read_file", { path }))
        expect(rest).toMatch(/^refused: /)
        expect(rest).not.toContain("hunter2")
      }
      // The rest of the root is still readable.
      expect(split(await call("read_file", { path: join(orbit, "ventures.yml") })).rest).toBe("    1\tventures: {}")
      expect(observations(db, runId)).toHaveLength(4)
      await close()
    } finally {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
  })

  it("read_file refuses a headless run's transcript but reads the founder's", async () => {
    const dir = join(base, "sessions")
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "briefing.jsonl"), transcript("sdk-cli"))
    writeFileSync(join(dir, "founder.jsonl"), transcript("cli"))
    const runId = startAgentRun(db, "app", "manual", "test")
    const { call, close } = await connect(runId, [dir])
    expect(split(await call("read_file", { path: join(dir, "briefing.jsonl") })).rest).toMatch(/^refused: .*headless agent run's transcript/)
    expect(split(await call("read_file", { path: join(dir, "founder.jsonl") })).rest).toContain('"entrypoint":"cli"')
    await close()
  })

  it("redacts Orbit's secrets from what it records and returns", async () => {
    const orbit = join(base, "redact-orbit")
    mkdirSync(join(orbit, "tokens"), { recursive: true })
    // Fake values, made up for this test.
    writeFileSync(join(orbit, "secrets.env"), "ORBIT_GA_CLIENT_SECRET=fake-client-secret-0001\n")
    writeFileSync(join(orbit, "tokens", "ga-acct.json"), JSON.stringify({ access_token: "ya29.fake-access-token-0002", account: "acct" }))
    writeFileSync(join(app, ".env.local"), "GA_SECRET=fake-client-secret-0001\nTOKEN=ya29.fake-access-token-0002\n")
    const prev = process.env.ORBIT_HOME
    process.env.ORBIT_HOME = orbit
    try {
      const runId = startAgentRun(db, "app", "manual", "test")
      const { call, close } = await connect(runId, [app])
      const read = split(await call("read_file", { path: join(app, ".env.local") }))
      expect(read.rest).toBe("    1\tGA_SECRET=[redacted]\n    2\tTOKEN=[redacted]")
      const cat = split(await call("exec", { argv: ["cat", ".env.local"], cwd: app }))
      expect(cat.rest).toBe("GA_SECRET=[redacted]\nTOKEN=[redacted]\n")
      const rows = observations(db, runId)
      expect(rows.map((r) => r.output)).toEqual([read.rest, cat.rest])
      for (const r of rows) expect(r.output).not.toMatch(/fake-client-secret|fake-access-token/)
      await close()
    } finally {
      if (prev === undefined) delete process.env.ORBIT_HOME
      else process.env.ORBIT_HOME = prev
      rmSync(join(app, ".env.local"))
    }
  })

  it("read_file refuses directories and missing files", async () => {
    const runId = startAgentRun(db, "app", "manual", "test")
    const { call, close } = await connect(runId, [app])
    expect(split(await call("read_file", { path: app })).rest).toMatch(/^refused: .*directory/)
    expect(split(await call("read_file", { path: join(app, "missing.txt") })).rest).toMatch(/^refused: .*does not exist/)
    expect(observations(db, runId)).toHaveLength(2)
    await close()
  })
})
