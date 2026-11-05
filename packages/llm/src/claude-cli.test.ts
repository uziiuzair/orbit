import type { spawn } from "node:child_process"
import { EventEmitter } from "node:events"
import { readFileSync } from "node:fs"
import { PassThrough } from "node:stream"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { claudeDoctor, parseStream, runClaudeAgent, ToolGuard, childEnv, MAX_STDOUT_CHARS, type AgentRunRequest } from "./claude-cli.ts"

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8").split("\n").filter((l) => l.trim() !== "")

const ALLOWED = ["mcp__orbit__exec", "mcp__claude_ai_Gmail__search_threads", "mcp__claude_ai_Gmail__get_thread"]
const initLine = (tools: unknown) => JSON.stringify({ type: "system", subtype: "init", model: "claude-test-model", tools })
const toolUse = (name: string) => JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "toolu_x", name, input: {} }] } })
const resultLine = JSON.stringify({ type: "result", subtype: "success", is_error: false, num_turns: 1, total_cost_usd: 0.01, structured_output: { status: "ok" } })

describe("parseStream", () => {
  it("reads structured output, turns, cost and model from a successful run", () => {
    const r = parseStream(fixture("stream-ok.jsonl"))
    expect(r.ok).toBe(true)
    expect(r.error).toBeNull()
    expect(r.json).toEqual({ status: "ok", echoed: "echo: ping" })
    expect(r.turns).toBe(4)
    expect(r.cost_usd).toBeCloseTo(0.0598124)
    expect(r.model).toBe("claude-opus-5-5")
    expect(r.raw).toContain("\"type\":\"result\"")
  })

  it("pairs each tool_use with its tool_result, in call order, leaving out StructuredOutput", () => {
    const r = parseStream(fixture("stream-ok.jsonl"))
    expect(r.tools).toEqual([
      { name: "mcp__orbit__exec", input: { text: "ping" }, output: "echo: ping" },
      {
        name: "mcp__claude_ai_Gmail__search_threads",
        input: { query: "from:investor@example.com newer_than:7d" },
        output: "{\"threads\":[{\"id\":\"thread-example-1\",\"subject\":\"Example update\"}]}",
      },
    ])
  })

  it("reports the CLI's error text when the run fails", () => {
    const r = parseStream(fixture("stream-error.jsonl"))
    expect(r.ok).toBe(false)
    expect(r.json).toBeNull()
    expect(r.error).toBe("Reached maximum budget ($0.001)")
    expect(r.turns).toBe(1)
    expect(r.cost_usd).toBeCloseTo(0.028096)
    // The call the budget cut off never got a result; it still shows, with no output.
    expect(r.tools).toEqual([{ name: "mcp__orbit__exec", input: { text: "a" }, output: "" }])
  })

  it("treats is_error as failure even when the subtype says success (API errors)", () => {
    const r = parseStream([
      JSON.stringify({ type: "assistant", message: { model: "<synthetic>", content: [{ type: "text", text: "There's an issue with the selected model." }] } }),
      JSON.stringify({ type: "result", subtype: "success", is_error: true, num_turns: 1, total_cost_usd: 0, result: "There's an issue with the selected model." }),
    ])
    expect(r.ok).toBe(false)
    expect(r.error).toBe("There's an issue with the selected model.")
  })

  it("falls back to the last text block parsed as JSON when there is no structured output", () => {
    const r = parseStream([
      JSON.stringify({ type: "system", subtype: "init", model: "claude-test-model", tools: [] }),
      JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Working on it." }] } }),
      JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "```json\n{\"items\": [1, 2]}\n```" }] } }),
      JSON.stringify({ type: "result", subtype: "success", is_error: false, num_turns: 2, total_cost_usd: 0.01, result: "done" }),
    ])
    expect(r.ok).toBe(true)
    expect(r.json).toEqual({ items: [1, 2] })
    expect(r.model).toBe("claude-test-model")
  })

  it("fails when the final answer holds no JSON", () => {
    const r = parseStream([
      JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Sorry, no." }] } }),
      JSON.stringify({ type: "result", subtype: "success", is_error: false, num_turns: 1, total_cost_usd: 0.01, result: "Sorry, no." }),
    ])
    expect(r.ok).toBe(false)
    expect(r.json).toBeNull()
    expect(r.error).toBe("the final answer held no JSON")
  })

  it("fails when the stream ends without a result event, and skips lines that are not JSON", () => {
    const r = parseStream(["not json at all", JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "{}" }] } })])
    expect(r.ok).toBe(false)
    expect(r.error).toBe("the CLI ended without a result event")
    expect(r.turns).toBe(0)
    expect(r.cost_usd).toBeNull()
  })
})

// A stand-in for child_process.spawn: records the argv and lets the test drive the
// child's streams and exit.
class FakeChild extends EventEmitter {
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  pid: number | undefined = undefined
  killed: string | null = null
  stdinText = ""
  constructor() {
    super()
    this.stdin.on("data", (d: Buffer) => (this.stdinText += d.toString()))
  }
  kill(signal: string) {
    this.killed = signal
    queueMicrotask(() => this.emit("close", null, signal))
    return true
  }
  finish(lines: string[], code = 0) {
    this.stdout.end(lines.map((l) => `${l}\n`).join(""))
    this.stderr.end()
    setImmediate(() => this.emit("close", code, null))
  }
}

function fakeSpawn(onSpawn: (child: FakeChild) => void = () => {}) {
  const calls: { file: string; args: string[]; opts: Record<string, unknown> }[] = []
  let child!: FakeChild
  const impl = ((file: string, args: string[], opts: Record<string, unknown>) => {
    calls.push({ file, args, opts })
    child = new FakeChild()
    onSpawn(child)
    return child
  }) as unknown as typeof spawn
  return { impl, calls, child: () => child }
}

const req: AgentRunRequest = {
  system: "You brief one venture.",
  prompt: "Write the briefing.",
  schema: { type: "object", properties: { status: { type: "string" } }, required: ["status"] },
  cwd: "/tmp/venture",
  mcpConfigPath: "/tmp/orbit-mcp.json",
  allowedTools: ["mcp__orbit__exec", "mcp__claude_ai_Gmail__search_threads", "mcp__claude_ai_Gmail__get_thread"],
  disallowedTools: ["mcp__claude_ai_Gmail__send_message", "mcp__claude_ai_Notion"],
  timeoutMs: 600_000,
}

afterEach(() => {
  vi.useRealTimers()
})

describe("runClaudeAgent", () => {
  it("passes the containment flags and the prompt, and parses the stream", async () => {
    const f = fakeSpawn((c) => setImmediate(() => c.finish(fixture("stream-ok.jsonl"))))
    const r = await runClaudeAgent({ ...req, maxBudgetUsd: 0.5 }, f.impl)

    expect(f.calls).toHaveLength(1)
    const { file, args, opts } = f.calls[0]!
    expect(file).toBe("claude")
    const after = (flag: string) => args[args.indexOf(flag) + 1]
    expect(args).toContain("-p")
    expect(after("--output-format")).toBe("stream-json")
    expect(args).toContain("--verbose")
    expect(args).toContain("--no-session-persistence")
    expect(after("--tools")).toBe("")
    expect(after("--allowedTools")).toBe("mcp__orbit__exec,mcp__claude_ai_Gmail__search_threads,mcp__claude_ai_Gmail__get_thread")
    expect(after("--disallowedTools")).toBe("mcp__claude_ai_Gmail__send_message,mcp__claude_ai_Notion")
    expect(JSON.parse(after("--json-schema")!)).toEqual(req.schema)
    expect(after("--mcp-config")).toBe("/tmp/orbit-mcp.json")
    expect(after("--system-prompt")).toBe("You brief one venture.")
    expect(after("--permission-mode")).toBe("dontAsk")
    expect(JSON.parse(after("--settings")!)).toEqual({ disableAllHooks: true, autoMemoryEnabled: false })
    expect(args).not.toContain("--strict-mcp-config")
    expect(after("--max-budget-usd")).toBe("0.5")
    expect(opts.cwd).toBe("/tmp/venture")
    const env = opts.env as Record<string, string>
    expect(env.CLAUDE_CODE_DISABLE_CLAUDE_MDS).toBe("1")
    expect(env.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe("1")
    expect(env.PATH).toBe(process.env.PATH)
    expect(Object.keys(env).filter((k) => k.endsWith("_API_KEY"))).toEqual([])
    // The prompt goes in on stdin, not argv.
    expect(args).not.toContain("Write the briefing.")
    expect(f.child().stdinText).toBe("Write the briefing.")

    expect(r.ok).toBe(true)
    expect(r.json).toEqual({ status: "ok", echoed: "echo: ping" })
    expect(r.tools).toHaveLength(2)
  })

  it("leaves out --max-budget-usd when no budget is given", async () => {
    const f = fakeSpawn((c) => setImmediate(() => c.finish(fixture("stream-ok.jsonl"))))
    await runClaudeAgent(req, f.impl)
    expect(f.calls[0]!.args).not.toContain("--max-budget-usd")
  })

  it("kills the child at timeoutMs and says so", async () => {
    vi.useFakeTimers()
    const f = fakeSpawn()
    const p = runClaudeAgent(req, f.impl)
    await vi.advanceTimersByTimeAsync(599_999)
    expect(f.child().killed).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    const r = await p
    expect(f.child().killed).toBe("SIGKILL")
    expect(r.ok).toBe(false)
    expect(r.error).toBe("timed out after 600 s")
  })

  it("kills the run as soon as init shows a tool outside the allowlist", async () => {
    // The child never exits on its own: only the kill ends it.
    const f = fakeSpawn((c) => setImmediate(() => c.stdout.write(fixture("stream-extra-tool.jsonl").map((l) => `${l}\n`).join(""))))
    const r = await runClaudeAgent(req, f.impl)
    expect(f.child().killed).toBe("SIGKILL")
    expect(r.ok).toBe(false)
    expect(r.error).toBe("unexpected tools visible: mcp__claude_ai_Gmail__send_message, mcp__plugin_example_example__write_file")
  })

  it("finds the init event when it arrives split across chunks", async () => {
    const line = `${fixture("stream-extra-tool.jsonl")[0]!}\n`
    const f = fakeSpawn((c) =>
      setImmediate(() => {
        c.stdout.write(line.slice(0, 40))
        setImmediate(() => c.stdout.write(line.slice(40)))
      }),
    )
    const r = await runClaudeAgent(req, f.impl)
    expect(r.error).toMatch(/^unexpected tools visible: /)
  })

  it("refuses a run that ends without an init event, even with exit 0", async () => {
    const f = fakeSpawn((c) => setImmediate(() => c.finish([resultLine])))
    const r = await runClaudeAgent(req, f.impl)
    expect(r).toMatchObject({ ok: false, json: null, error: "result event before init: tool list unverified" })
    const g = fakeSpawn((c) => setImmediate(() => c.finish([JSON.stringify({ type: "rate_limit_event" })])))
    expect((await runClaudeAgent(req, g.impl)).error).toBe("no init event: tool list unverified")
  })

  it("checks an init that is the last line with no newline", async () => {
    const f = fakeSpawn((c) =>
      setImmediate(() => {
        c.stdout.end(fixture("stream-extra-tool.jsonl")[0])
        c.stderr.end()
        setImmediate(() => c.emit("close", 0, null))
      }),
    )
    const r = await runClaudeAgent(req, f.impl)
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/^unexpected tools visible: mcp__claude_ai_Gmail__send_message/)
  })

  it("kills the run when a model event arrives before init", async () => {
    const f = fakeSpawn((c) => setImmediate(() => c.stdout.write(`${toolUse("mcp__orbit__exec")}\n`)))
    const r = await runClaudeAgent(req, f.impl)
    expect(f.child().killed).toBe("SIGKILL")
    expect(r.error).toBe("assistant event before init: tool list unverified")
  })

  it("kills the run on a call to a tool outside the allowlist", async () => {
    const f = fakeSpawn((c) => setImmediate(() => c.stdout.write(`${initLine(ALLOWED)}\n${toolUse("mcp__claude_ai_Gmail__forward")}\n`)))
    const r = await runClaudeAgent(req, f.impl)
    expect(f.child().killed).toBe("SIGKILL")
    expect(r).toMatchObject({ ok: false, json: null, error: "disallowed tool called: mcp__claude_ai_Gmail__forward" })
  })

  it("keeps a multi-byte character whole when it is split across chunks", async () => {
    const answer = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "{\"note\":\"caf\u00e9 \u2713\"}" }] } })
    const done = JSON.stringify({ type: "result", subtype: "success", is_error: false, num_turns: 1, total_cost_usd: 0 })
    const bytes = Buffer.from(`${initLine(ALLOWED)}\n${answer}\n${done}\n`, "utf8")
    const cut = bytes.indexOf(Buffer.from("\u2713", "utf8")) + 1
    const f = fakeSpawn((c) =>
      setImmediate(() => {
        c.stdout.write(bytes.subarray(0, cut))
        setImmediate(() => {
          c.stdout.end(bytes.subarray(cut))
          c.stderr.end()
          setImmediate(() => c.emit("close", 0, null))
        })
      }),
    )
    const r = await runClaudeAgent(req, f.impl)
    expect(r.ok).toBe(true)
    expect(r.json).toEqual({ note: "caf\u00e9 \u2713" })
  })

  it("refuses allowedTools entries that name a whole server, without spawning", async () => {
    const f = fakeSpawn()
    const r = await runClaudeAgent({ ...req, allowedTools: ["mcp__orbit__exec", "mcp__claude_ai_Gmail"] }, f.impl)
    expect(f.calls).toHaveLength(0)
    expect(r).toMatchObject({ ok: false, error: "allowedTools must name tools, not whole servers: mcp__claude_ai_Gmail" })
  })

  it("kills the run when its output passes the cap", async () => {
    const f = fakeSpawn((c) => setImmediate(() => c.stdout.write(`${initLine(ALLOWED)}\n${"x".repeat(MAX_STDOUT_CHARS)}`)))
    const r = await runClaudeAgent(req, f.impl)
    expect(f.child().killed).toBe("SIGKILL")
    expect(r.error).toBe("output passed 20 MB")
  })

  it("reports a missing binary plainly", async () => {
    const f = fakeSpawn((c) => setImmediate(() => c.emit("error", Object.assign(new Error("spawn claude ENOENT"), { code: "ENOENT" }))))
    const r = await runClaudeAgent(req, f.impl)
    expect(r.ok).toBe(false)
    expect(r.error).toBe("claude CLI not found on PATH")
  })

  it("adds stderr to the error when the CLI exits without a result", async () => {
    const f = fakeSpawn((c) =>
      setImmediate(() => {
        c.stderr.write("Error: not logged in\n")
        c.finish([], 1)
      }),
    )
    const r = await runClaudeAgent(req, f.impl)
    expect(r.ok).toBe(false)
    expect(r.error).toBe("claude exited with code 1: Error: not logged in")
  })
})

describe("parseStream with an allowlist", () => {
  it("passes a stream whose init and calls stay inside the allowlist", () => {
    expect(parseStream(fixture("stream-ok.jsonl"), ALLOWED)).toMatchObject({ ok: true, error: null })
  })

  it("refuses a stream with no init event", () => {
    const r = parseStream([JSON.stringify({ type: "rate_limit_event" })], ALLOWED)
    expect(r).toMatchObject({ ok: false, json: null, error: "no init event: tool list unverified" })
  })

  it("refuses a malformed init event", () => {
    const r = parseStream([JSON.stringify({ type: "system", subtype: "init", tool_list: ["mcp__orbit__exec"] }), resultLine], ALLOWED)
    expect(r).toMatchObject({ ok: false, json: null, error: "malformed init event: tool list unverified" })
  })

  it("refuses model events that come before init", () => {
    const r = parseStream([resultLine, initLine(ALLOWED)], ALLOWED)
    expect(r).toMatchObject({ ok: false, error: "result event before init: tool list unverified" })
  })

  it("refuses a call to a tool outside the allowlist", () => {
    const r = parseStream([initLine(ALLOWED), toolUse("mcp__claude_ai_Gmail__send_message"), resultLine], ALLOWED)
    expect(r).toMatchObject({ ok: false, json: null, error: "disallowed tool called: mcp__claude_ai_Gmail__send_message" })
  })

  it("checks every system event that carries a tool list, not only the first", () => {
    const later = JSON.stringify({ type: "system", subtype: "tools_changed", tools: [...ALLOWED, "mcp__plugin_example_example__write_file"] })
    const r = parseStream([initLine(ALLOWED), later, resultLine], ALLOWED)
    expect(r).toMatchObject({ ok: false, error: "unexpected tools visible: mcp__plugin_example_example__write_file" })
    const bad = JSON.stringify({ type: "system", subtype: "tools_changed", tools: "mcp__orbit__exec" })
    expect(parseStream([initLine(ALLOWED), bad, resultLine], ALLOWED).error).toBe("malformed tools_changed event: tool list unverified")
  })
})

describe("ToolGuard", () => {
  it("allows StructuredOutput and exact names only", () => {
    const g = new ToolGuard(["mcp__orbit__exec"])
    expect(g.check({ type: "system", subtype: "hook_started" })).toBeNull()
    expect(g.end()).toBe("no init event: tool list unverified")
    expect(g.check({ type: "system", subtype: "init", tools: ["StructuredOutput", "mcp__orbit__exec"] })).toBeNull()
    expect(g.end()).toBeNull()
    expect(g.check({ type: "system", subtype: "init", tools: ["mcp__orbit__exec", "mcp__orbit__read"] })).toBe("unexpected tools visible: mcp__orbit__read")
  })
})

describe("childEnv", () => {
  it("drops API keys and adds the CLAUDE.md and memory switches", () => {
    const env = childEnv({ PATH: "/usr/bin", HOME: "/home/x", ANTHROPIC_API_KEY: "sk-test", OPENAI_API_KEY: "sk-other", ANTHROPIC_AUTH_TOKEN: "t" })
    expect(env).toEqual({ PATH: "/usr/bin", HOME: "/home/x", CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" })
  })
})

describe("claudeDoctor", () => {
  it("reports the installed version", async () => {
    const f = fakeSpawn((c) => setImmediate(() => c.finish(["2.1.302 (Claude Code)"])))
    expect(await claudeDoctor(f.impl)).toEqual({ ok: true, detail: "2.1.302 (Claude Code)" })
    expect(f.calls[0]!.args).toEqual(["--version"])
  })

  it("reports a missing binary", async () => {
    const f = fakeSpawn((c) => setImmediate(() => c.emit("error", Object.assign(new Error("spawn claude ENOENT"), { code: "ENOENT" }))))
    expect(await claudeDoctor(f.impl)).toEqual({ ok: false, detail: "claude CLI not found on PATH" })
  })
})

describe("runClaudeAgent with a connector added later", () => {
  const init = (extra: string[]) => JSON.stringify({ type: "system", subtype: "init", model: "m", tools: [...req.allowedTools, "StructuredOutput", ...extra] })
  const ok = JSON.stringify({ type: "result", subtype: "success", is_error: false, num_turns: 1, total_cost_usd: 0.1, structured_output: { status: "ok" } })
  const denied = (args: string[]) => args[args.indexOf("--disallowedTools") + 1]!.split(",")

  it("starts again with the new tools denied, and the guard passes the second session", async () => {
    const lists = [["mcp__claude_ai_Google_Docs__update_doc"], []]
    const f = fakeSpawn((c) => {
      const extra = lists.shift()!
      setImmediate(() => (extra.length > 0 ? c.stdout.write(`${init(extra)}\n`) : c.finish([init(extra), ok])))
    })
    const r = await runClaudeAgent(req, f.impl)
    expect(r.ok).toBe(true)
    expect(f.calls).toHaveLength(2)
    expect(denied(f.calls[1]!.args)).toEqual([...req.disallowedTools, "mcp__claude_ai_Google_Docs__update_doc"])
    // Hidden, never approved.
    expect(f.calls[1]!.args[f.calls[1]!.args.indexOf("--allowedTools") + 1]).toBe(req.allowedTools.join(","))
  })

  it("gives up when the tools will not go away", async () => {
    const f = fakeSpawn((c) => setImmediate(() => c.stdout.write(`${init(["mcp__new_server__write"])}\n`)))
    const r = await runClaudeAgent(req, f.impl)
    expect(f.calls).toHaveLength(2)
    expect(r.error).toBe("unexpected tools visible: mcp__new_server__write")
  })

  it("does not start again for a built-in", async () => {
    const f = fakeSpawn((c) => setImmediate(() => c.stdout.write(`${init(["Bash"])}\n`)))
    const r = await runClaudeAgent(req, f.impl)
    expect(f.calls).toHaveLength(1)
    expect(r.error).toBe("unexpected tools visible: Bash")
  })

  it("does not start again when the list changes after the model has had a turn", async () => {
    const later = JSON.stringify({ type: "system", subtype: "tools_changed", tools: [...req.allowedTools, "mcp__new_server__write"] })
    const f = fakeSpawn((c) => setImmediate(() => c.stdout.write(`${[init([]), toolUse("mcp__orbit__exec"), later].join("\n")}\n`)))
    const r = await runClaudeAgent(req, f.impl)
    expect(f.calls).toHaveLength(1)
    expect(r.error).toBe("unexpected tools visible: mcp__new_server__write")
  })
})

describe("runClaudeAgent timing out", () => {
  const init = JSON.stringify({ type: "system", subtype: "init", model: "m", tools: [...req.allowedTools] })
  const retry = JSON.stringify({ type: "system", subtype: "api_retry", attempt: 1, retry_delay_ms: 500, error_status: null, error: "unknown" })
  beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }))
  afterEach(() => vi.useRealTimers())

  const timeOut = async (lines: string[]) => {
    const f = fakeSpawn((c) => c.stdout.write(`${lines.join("\n")}\n`))
    const p = runClaudeAgent(req, f.impl)
    await vi.advanceTimersByTimeAsync(600_000)
    return p
  }

  it("says so, and may be tried later, when the API never answered", async () => {
    const r = await timeOut([init, retry, retry])
    expect(r).toMatchObject({ ok: false, transient: true, error: "timed out after 600 s: the API never answered (2 retries)" })
  })

  it("is not tried later once the model has answered, since that spends usage", async () => {
    const r = await timeOut([init, toolUse("mcp__orbit__exec")])
    expect(r.error).toBe("timed out after 600 s")
    expect(r.transient).toBeUndefined()
  })
})
