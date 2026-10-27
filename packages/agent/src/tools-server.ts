import { readFileSync, realpathSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join, resolve, sep } from "node:path"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"
import { redactSecrets } from "@orbit/collectors"
import { orbitHome, recordObservation, type DB } from "@orbit/db"
import { ALLOWED, runProxied } from "@orbit/proxy"
import { isHeadlessTranscript } from "./transcripts.ts"

// The only way a headless agent run can look at a venture. Two tools: exec, behind the
// command proxy, and read_file, with the same containment. Every call, refused or not,
// is recorded as an observation before the result goes back, and the result is
// prefixed with that observation's id so the briefing can cite exactly what was seen.
// The text after the prefix is byte for byte the observation's output, with any secret
// Orbit holds replaced by "[redacted]" in both.

const OUTPUT_CAP_BYTES = 200 * 1024
const DEFAULT_LIMIT = 400
// read_file loads the whole file to count and slice lines; past this, head and tail
// through exec are the right tools.
const MAX_FILE_BYTES = 20 * 1024 * 1024

export interface ToolsServerOptions {
  db: DB
  runId: string
  /** Absolute folders the run may read; the first is the default cwd. */
  roots: string[]
}

type ToolResult = { content: Array<{ type: "text"; text: string }> }

export function createToolsServer(opts: ToolsServerOptions): McpServer {
  const { db, runId, roots } = opts
  const server = new McpServer({ name: "orbit-agent-tools", version: "0.0.1" })

  const observe = (tool: string, input: unknown, output: string): ToolResult => {
    // Capped here as well as in recordObservation, so what the model reads is exactly
    // what was stored. Redacted before either: a root can hold a .env or a log that
    // repeats a token Orbit keeps, and neither the database nor the prompt may carry it.
    const text = capBytes(redactSecrets(output), OUTPUT_CAP_BYTES)
    const id = recordObservation(db, runId, tool, input, text)
    return { content: [{ type: "text", text: `[obs:${id}] ${text}` }] }
  }

  server.registerTool(
    "exec",
    {
      description:
        `Run one read-only command (${Object.keys(ALLOWED).join(", ")}) inside the venture's folders. ` +
        "No shell: pass argv as a list, pipes and globs mean nothing. Returns stdout, or why the command was refused or failed.",
      inputSchema: {
        argv: z.array(z.string()).describe("program and arguments, for example [\"git\", \"log\", \"-5\", \"--oneline\"]"),
        cwd: z.string().optional().describe(`absolute working directory inside the venture's folders; defaults to ${roots[0] ?? "the first folder"}`),
      },
    },
    async (args) => {
      const cwd = args.cwd ?? roots[0] ?? ""
      const r = await runProxied(args.argv, cwd, roots)
      return observe("exec", args, execText(r))
    },
  )

  server.registerTool(
    "read_file",
    {
      description:
        "Read a text file inside the venture's folders, as numbered lines. offset is the 1-based first line (default 1), " +
        `limit the number of lines (default ${DEFAULT_LIMIT}). Relative paths resolve against the first folder.`,
      inputSchema: {
        path: z.string().describe("file path, absolute or relative to the first folder"),
        offset: z.number().int().min(1).optional(),
        limit: z.number().int().min(1).optional(),
      },
    },
    async (args) => observe("read_file", args, readFileText(args.path, args.offset ?? 1, args.limit ?? DEFAULT_LIMIT, roots)),
  )

  return server
}

function execText(r: Awaited<ReturnType<typeof runProxied>>): string {
  if (r.refused !== undefined) return `refused: ${r.refused}`
  if (r.ok) return r.stdout
  const why = r.timed_out ? "timed out" : `exited ${r.exit ?? "abnormally"}`
  const parts = [`error: command ${why}`]
  if (r.stderr) parts.push(r.stderr.trimEnd())
  if (r.stdout) parts.push(r.stdout)
  return parts.join("\n")
}

function readFileText(path: string, offset: number, limit: number, roots: string[]): string {
  const v = checkRead(path, roots)
  if (!v.ok) return `refused: ${v.reason}`
  let buf: Buffer
  try {
    const st = statSync(v.real)
    if (st.isDirectory()) return `refused: "${path}" is a directory; list it with exec ["ls", "${path}"]`
    if (!st.isFile()) return `refused: "${path}" is not a regular file`
    if (st.size > MAX_FILE_BYTES) return `refused: "${path}" is ${st.size} bytes; use exec with head or tail for files over ${MAX_FILE_BYTES}`
    buf = readFileSync(v.real)
  } catch (e) {
    return `error: could not read "${path}" (${e instanceof Error ? e.message : String(e)})`
  }
  if (buf.subarray(0, 8192).includes(0)) return `refused: "${path}" looks binary`
  // A headless run's transcript (an earlier briefing, say) is not the founder's words, and
  // quoting it would pass an old run's unverified prose off as evidence.
  if (isHeadlessTranscript(v.real)) return `refused: "${path}" is a headless agent run's transcript, not the founder's session`

  const lines = buf.toString("utf8").split("\n")
  // A trailing newline ends the last line rather than starting an empty one.
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop()
  const total = lines.length
  if (offset > total) return `(file has ${total} lines; offset ${offset} is past the end)`
  const end = Math.min(total, offset - 1 + limit)
  const out = lines.slice(offset - 1, end).map((l, i) => `${String(offset + i).padStart(5)}\t${l}`)
  // Only a read that stops short says so, with where to pick up.
  if (end < total) out.push(`[lines ${offset}-${end} of ${total}; pass offset=${end + 1} for more]`)
  return out.join("\n")
}

/**
 * The same containment as the command proxy: the path is resolved with realpath (every
 * symlink followed) before it is compared with the real roots. Orbit's own secrets and
 * the founder's ssh keys are refused even when a root happens to contain them.
 */
function checkRead(path: string, roots: string[]): { ok: true; real: string } | { ok: false; reason: string } {
  if (typeof path !== "string" || path === "") return { ok: false, reason: "path is empty" }
  if (path.includes("\0")) return { ok: false, reason: "path may not contain NUL bytes" }
  if (path.startsWith("~")) return { ok: false, reason: `"${path}": ~ is not expanded; pass an absolute path inside the venture's folders` }
  const realRoots = roots.filter(isAbsolute).flatMap(realOrNone)
  if (realRoots.length === 0) return { ok: false, reason: "no allowed folders exist for this run" }
  const abs = isAbsolute(path) ? path : resolve(roots[0]!, path)
  const [real] = realOrNone(abs)
  if (real === undefined) return { ok: false, reason: `"${path}" does not exist (or goes through a broken symlink)` }
  if (!realRoots.some((r) => inside(real, r))) {
    return { ok: false, reason: `"${path}" resolves outside the venture's folders (${realRoots.join(", ")}); only paths inside them can be read` }
  }
  const denied = [join(orbitHome(), "secrets.env"), join(orbitHome(), "tokens"), join(homedir(), ".ssh")]
  for (const d of denied) {
    // Compared both as written and resolved, so neither a symlinked ~/.orbit nor a
    // symlink into it gets past.
    if (inside(abs, d) || realOrNone(d).some((rd) => inside(real, rd))) {
      return { ok: false, reason: `"${path}" holds secrets and is never readable` }
    }
  }
  return { ok: true, real }
}

function inside(p: string, root: string): boolean {
  return p === root || p.startsWith(root.endsWith(sep) ? root : root + sep)
}

function realOrNone(p: string): string[] {
  try {
    return [realpathSync.native(p)]
  } catch {
    return []
  }
}

/** Cut to at most `max` UTF-8 bytes without leaving a split character at the end. */
function capBytes(s: string, max: number): string {
  const buf = Buffer.from(s, "utf8")
  if (buf.length <= max) return s
  let end = max
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) end--
  return buf.subarray(0, end).toString("utf8")
}
