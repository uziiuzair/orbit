import { z } from "zod"

// The briefing the agent returns. Every sentence carries sources, and every source names
// a recorded observation and quotes it verbatim, so code can check the claim against
// what was actually read (validate.ts). The shape stays flat and strict on purpose: it is
// handed to Claude Code as --json-schema, which wants additionalProperties false
// everywhere, no recursion, no numeric bounds, and no unions beyond null.

export const Source = z.strictObject({
  observation_id: z.string().describe("id from the [obs:<id>] prefix of a tool result"),
  quote: z.string().describe("verbatim text copied from that tool result, without the [obs:<id>] prefix"),
})

const sources = z.array(Source)

export const WaitingKind = z.enum(["decide", "approve", "push", "reply", "risk"])

export const Briefing = z.strictObject({
  headline: z.strictObject({
    text: z.string().describe("where the venture stands: one short sentence, at most 14 words"),
    hot: z.string().describe("the phrase inside text to emphasise, copied exactly from text"),
    waiting_count: z.number().describe("ignored: code recounts waiting_on_you"),
    sources,
  }),
  paragraph: z.array(z.strictObject({ text: z.string(), sources })),
  waiting_on_you: z.array(
    z.strictObject({
      title: z.string(),
      context: z.string(),
      kind: WaitingKind,
      issue_id: z
        .string()
        .nullable()
        .describe("id of an open issue from the list given to you when this is the same issue; null when new"),
      sources,
    }),
  ),
  lanes: z.array(
    z.strictObject({
      lane_id: z.string().describe("one of the lane ids code supplied"),
      headline: z.string(),
      story: z.string(),
      waiting: z.string().optional(),
      sources,
    }),
  ),
  inbox: z.array(
    z.strictObject({
      thread_id: z.string().describe("a Gmail thread id seen in a recorded Gmail observation"),
      why: z.string(),
      sources,
    }),
  ),
  left_off: z
    .strictObject({
      did: z.strictObject({
        text: z.string().describe("what the founder did on their last working day here: at most two short sentences"),
        sources,
      }),
      next: z
        .strictObject({ text: z.string().describe("the one thing to pick up next: one short sentence"), sources })
        .nullable(),
    })
    .nullable()
    .describe("where the founder left off, for the home page; null when nothing recent can be supported"),
  traffic: z.strictObject({ text: z.string(), sources }).nullable(),
  grouping_suggestions: z.array(
    z.strictObject({
      folder: z.string(),
      venture: z.string(),
      reason: z.string(),
      sources,
    }),
  ),
})

export type RawBriefing = z.infer<typeof Briefing>

// Without "$schema": Claude Code's validator refuses the draft 2020-12 URI zod writes
// ("no schema with key or ref"), and nothing in the schema needs a newer draft.
const { $schema: _draft, ...jsonSchema } = z.toJSONSchema(Briefing)
export const briefingJsonSchema: object = jsonSchema

export interface ValidSource {
  observation_id: string
  quote: string
  verified: boolean
}

// The briefing after validation: same shape, every source carrying whether its quote was
// found in the recorded output.
export type WithValidSources<T> = T extends { observation_id: string; quote: string }
  ? ValidSource
  : T extends Array<infer U>
    ? Array<WithValidSources<U>>
    : T extends object
      ? { [K in keyof T]: WithValidSources<T[K]> }
      : T

export type ValidBriefing = WithValidSources<RawBriefing>

// A Dig: one issue looked into by a short, read-only run. Same citation rules as a
// briefing; the validator turns an unsupported status into "unclear".
export const DigResult = z.strictObject({
  status: z.enum(["open", "looks_done", "unclear"]),
  status_line: z.strictObject({
    text: z.string().describe("where the issue stands: one short sentence"),
    sources,
  }),
  latest: z
    .array(z.strictObject({ text: z.string().describe("one short paragraph on what happened lately"), sources }))
    .max(4)
    .describe("at most 4 short paragraphs, newest first"),
  next_step: z
    .strictObject({ text: z.string().describe("the one next step: one short sentence"), sources })
    .nullable(),
})

export type RawDig = z.infer<typeof DigResult>

const { $schema: _digDraft, ...digSchema } = z.toJSONSchema(DigResult)
export const digJsonSchema: object = digSchema

export type ValidDig = WithValidSources<RawDig>
