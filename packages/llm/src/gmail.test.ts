import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { threadIdsIn, threadSummaries, type GmailCall } from "./gmail.ts"

const gmailSearch: GmailCall = {
  name: "mcp__claude_ai_Gmail__search_threads",
  output: JSON.stringify({ threads: [{ id: "thr-123", snippet: "Invoice for App is ready" }] }),
}
const gmailThread: GmailCall = {
  name: "mcp__claude_ai_Gmail__get_thread",
  output: JSON.stringify({ id: "thr-123", messages: [{ from: "billing@app.example", body: "Can you approve the invoice by Friday?" }] }),
}

const fixture = (name: string) =>
  JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "fixtures", name), "utf8")) as { tools: GmailCall[] }

describe("threadIdsIn", () => {
  it("takes thread ids from parsed Gmail output only", () => {
    expect(threadIdsIn(gmailSearch)).toEqual(["thr-123"])
    expect(threadIdsIn(gmailThread)).toEqual(["thr-123"])
    expect(threadIdsIn({ name: "mcp__claude_ai_Gmail__get_message", output: '{"id":"m1","threadId":"thr-7"}' })).toEqual(["thr-7"])
    expect(threadIdsIn({ name: "mcp__claude_ai_Gmail__search_threads", output: "not json at all" })).toEqual([])
  })

  it("never counts free text, the request, or an error result", () => {
    expect(threadIdsIn({ name: "mcp__claude_ai_Gmail__search_threads", output: "Thread ID: thr-55\nSubject: hi" })).toEqual([])
    expect(threadIdsIn(fixture("gmail-thread-id-in-body.json").tools[0]!)).toEqual(["thr-123"])
    expect(threadIdsIn({ name: "mcp__claude_ai_Gmail__get_thread", output: '{"error":"not found","threadId":"thr-fake"}' })).toEqual([])
    expect(threadIdsIn({ name: "mcp__claude_ai_Gmail__get_thread", output: "Error: Requested entity was not found." })).toEqual([])
  })

  it("reads Orbit's observation names the same as the connector's tool names", () => {
    expect(threadIdsIn({ name: "gmail.thread", output: gmailThread.output })).toEqual(["thr-123"])
  })
})

describe("threadSummaries", () => {
  // The connector's real get_thread shape (2026-10-27), trimmed.
  const real = JSON.stringify({
    id: "1a136e8bed3e794d",
    messages: [
      { date: "2026-10-13T20:16:24Z", id: "1a136e8bed3e794d", labelIds: ["INBOX"], sender: "noreply@notifications.polar.sh", subject: "Update on your appeal", snippet: "Update on your Milega.pk appeal", threadId: "1a136e8bed3e794d" },
    ],
  })

  it("summarises a fetched thread", () => {
    expect(threadSummaries({ name: "gmail.thread", output: real })).toEqual([
      {
        id: "1a136e8bed3e794d",
        subject: "Update on your appeal",
        from: "noreply@notifications.polar.sh",
        last_at: "2026-10-13T20:16:24Z",
        labels: ["INBOX"],
        sent: false,
        snippet: "Update on your Milega.pk appeal",
      },
    ])
  })

  it("marks a thread the founder answered last", () => {
    const out = JSON.stringify({ id: "t", messages: [{ sender: "a@b.c", date: "2026-10-20T00:00:00Z" }, { date: "2026-10-21T00:00:00Z", labelIds: ["SENT"] }] })
    expect(threadSummaries({ name: "gmail.thread", output: out })[0]).toMatchObject({ sent: true, last_at: "2026-10-21T00:00:00Z", from: "a@b.c" })
  })

  it("lists a search's threads with their snippets", () => {
    expect(threadSummaries(gmailSearch)).toMatchObject([{ id: "thr-123", snippet: "Invoice for App is ready" }])
  })

  it("keys a fetched message by its thread, not its own id", () => {
    const out = JSON.stringify({ id: "msg-1", threadId: "thr-7", subject: "Hello", sender: "x@y.z" })
    expect(threadSummaries({ name: "gmail.message", output: out })).toMatchObject([{ id: "thr-7", subject: "Hello" }])
  })

  it("returns nothing for an error, free text, or an id only the request named", () => {
    expect(threadSummaries({ name: "gmail.thread", output: '{"error":"not found","id":"thr-fake"}' })).toEqual([])
    expect(threadSummaries({ name: "gmail.thread", output: "Thread thr-1" })).toEqual([])
    expect(threadSummaries({ name: "gmail.thread", output: '{"messages":[]}' })).toEqual([])
  })
})
