"use client"

import { useRouter } from "next/navigation"
import { useState, useTransition } from "react"
import { startFix } from "../../app/v/[id]/actions"
import type { IssueView } from "../../lib/data"
import type { ActionCode, FixStarted } from "../../lib/issue-actions"
import { COPY_LINE, fixOutcome, trustFirstSentence } from "../../lib/issue-view"

type Outcome = { result: FixStarted; folder: string | null } | { error: string; code: ActionCode }

const PICK = "Pick a folder for this fix."

/**
 * A Fix started from a row lands here: the row calls runFix, then opens the panel,
 * which shows what happened. Kept in the tab, read once.
 */
const outcomes = new Map<string, Outcome>()

/** Start a Fix and remember how it went, for the panel to show. */
export async function runFix(ventureId: string, issueId: string, folder?: string): Promise<Outcome> {
  let outcome: Outcome
  try {
    const r = await startFix(ventureId, issueId, folder)
    outcome = r.ok ? { result: r, folder: folder ?? null } : { error: r.error, code: r.code }
  } catch {
    // The action itself never throws; this is the request not reaching the server.
    outcome = { error: "Orbit did not answer. Check that it is running, then try again.", code: "error" }
  }
  outcomes.set(issueId, outcome)
  return outcome
}

const name = (path: string) => path.replace(/\/+$/, "").split("/").at(-1) || path

/** An earlier hand-off, its time formatted on the server so the client renders the same text. */
export interface EarlierFix {
  id: string
  at: string
  when: string
  text: string
}

/**
 * The Fix section: one sentence saying exactly where Claude Code will open, the brief
 * it will start from (to read first), the button, what the last click did, and the
 * earlier hand-offs so a session already started is found rather than opened twice.
 */
export default function IssueFix({
  ventureId,
  issueId,
  plan,
  folders,
  handoffs,
}: {
  ventureId: string
  issueId: string
  plan: IssueView["fixPlan"]
  folders: string[]
  handoffs: EarlierFix[]
}) {
  const router = useRouter()
  const [outcome, setOutcome] = useState<Outcome | null>(() => {
    const o = outcomes.get(issueId) ?? null
    outcomes.delete(issueId)
    return o
  })
  const [folder, setFolder] = useState<string | null>(plan.repo)
  const [copied, setCopied] = useState(false)
  const [pending, startTransition] = useTransition()

  const asked = outcome !== null && "code" in outcome && outcome.code === "pick-folder"
  const picking = (plan.repo === null || asked) && folders.length > 1
  const shown = folder ?? (picking ? null : (folders[0] ?? null))
  // A trust-first open sends no brief, so the brief is not offered for reading.
  const trustFirst =
    (outcome !== null && "result" in outcome && outcome.result.outcome === "trust-first") || (shown !== null && plan.trustFirst.includes(shown))
  // No folder yet: only a sentence the plan gives without one (a preview that failed) is shown.
  const sentence = shown ? (plan.sentences[shown] ?? plan.sentence) : plan.sentence || null

  const fix = () => {
    setCopied(false)
    startTransition(async () => {
      setOutcome(await runFix(ventureId, issueId, folder ?? undefined))
      outcomes.delete(issueId)
      router.refresh()
    })
  }

  const copy = async (command: string) => {
    try {
      await navigator.clipboard.writeText(command)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  return (
    <section className="ip-section" aria-labelledby="issue-fix">
      <h3 className="v-label ip-head" id="issue-fix">
        Fix
      </h3>
      {picking && (
        <fieldset className="ip-pick">
          <legend>{PICK}</legend>
          {folders.map((f) => (
            <label key={f}>
              <input type="radio" name={`fix-folder-${issueId}`} value={f} checked={folder === f} onChange={() => setFolder(f)} />
              <span className="ip-pick-name">{name(f)}</span>
              <code>{f}</code>
            </label>
          ))}
        </fieldset>
      )}
      {sentence && <p className="ip-prose">{sentence}</p>}
      {plan.hint && <p className="ip-quiet">{plan.hint}</p>}
      {plan.brief && !trustFirst && (
        <details className="ip-brief">
          <summary>Read the hand-off brief first</summary>
          <pre>{plan.brief}</pre>
        </details>
      )}
      <p className="ip-actions">
        <button type="button" className="ghost" onClick={fix} disabled={pending || (picking && folder === null)}>
          {pending ? "Opening" : "Fix"}
        </button>
      </p>

      {outcome && "error" in outcome && !asked && (
        <p className="ip-alert" role="alert">
          {outcome.error}
        </p>
      )}
      {outcome && "result" in outcome && (
        <div className="ip-outcome" role="status">
          {outcome.result.outcome === "trust-first" && <p className="ip-prose">{trustFirstSentence(name(outcome.result.repo))}</p>}
          {outcome.result.target === "copy" ? (
            <>
              <p className="ip-prose">{COPY_LINE}</p>
              <pre className="ip-command">{outcome.result.command}</pre>
              <p className="ip-actions">
                <button type="button" className="ghost" onClick={() => copy(outcome.result.command)}>
                  {copied ? "Copied" : "Copy"}
                </button>
              </p>
            </>
          ) : outcome.result.outcome === "trust-first" ? null : (
            <p className="ip-prose">
              {fixOutcome(outcome.result.target, outcome.result.worktree, outcome.folder ?? shown ?? plan.repo ?? "")}
            </p>
          )}
          {outcome.result.hint && <p className="ip-quiet">{outcome.result.hint}</p>}
        </div>
      )}

      {handoffs.length > 0 && (
        <div className="ip-earlier">
          <h4 className="ip-subhead">Earlier hand-offs</h4>
          <ul className="ip-lines">
            {handoffs.map((h) => (
              <li key={h.id}>
                <time className="ip-when" dateTime={h.at}>
                  {h.when}
                </time>
                <span>{h.text}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}
