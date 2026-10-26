import type { spawn } from "node:child_process"
import { EventEmitter } from "node:events"
import { readFileSync } from "node:fs"
import { PassThrough } from "node:stream"
import { afterEach, describe, expect, it, vi } from "vitest"
import { claudeDoctor, parseStream, runClaudeAgent, type AgentRunRequest } from "./claude-cli.ts"

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8").split("\n").filter((l) => l.trim() !== "")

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
  allowedTools: ["mcp__orbit__exec", "mcp__claude_ai_Gmail__search_threads"],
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
    expect(after("--tools")).toBe("")
    expect(after("--allowedTools")).toBe("mcp__orbit__exec,mcp__claude_ai_Gmail__search_threads")
    expect(after("--disallowedTools")).toBe("mcp__claude_ai_Gmail__send_message,mcp__claude_ai_Notion")
    expect(JSON.parse(after("--json-schema")!)).toEqual(req.schema)
    expect(after("--mcp-config")).toBe("/tmp/orbit-mcp.json")
    expect(after("--system-prompt")).toBe("You brief one venture.")
    expect(after("--permission-mode")).toBe("dontAsk")
    expect(JSON.parse(after("--settings")!)).toEqual({ disableAllHooks: true })
    expect(args).not.toContain("--strict-mcp-config")
    expect(after("--max-budget-usd")).toBe("0.5")
    expect(opts.cwd).toBe("/tmp/venture")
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
