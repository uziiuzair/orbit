# 03 Providers and connectors

Two separate concepts:

- **Provider** = who runs the model. One of `claude-cli`, `codex-cli`, `anthropic`, `openai`. Set with `orbit provider use <name>`; overridable per task (`brief`, `narrate`, `classify`).
- **Connector** = how Orbit reaches a service (Gmail, Calendar, GitHub, Stripe ...). Three auth modes per `venture_source`: `provider-mcp` (the CLI's own connector auth), `orbit` (Orbit holds the key or OAuth token), `none` (public endpoint).

Rule from the founder: **native connectors authenticate through the CLI provider.** If the provider is Claude Code, Gmail is reached through Claude Code's registered Gmail MCP server; Orbit never sees a Google token. Same for Codex. Orbit-owned OAuth exists only as the fallback for API-key providers or services the CLI has no connector for.

## Provider interface

```ts
// packages/llm/src/provider.ts
export interface CompletionRequest {
  task: 'brief' | 'narrate' | 'classify' | 'collect';
  system: string;
  user: string;
  schema: z.ZodType;                // compiled to JSON schema for structured output
  model?: string;
  mcp?: McpServerRef[];             // only honoured by CLI providers
  allowedTools?: string[];          // CLI providers: restrict tool use; API providers: ignored
  cwd?: string;                     // CLI providers: run in this directory
  maxTurns?: number;                // default 1 for brief/narrate, up to 6 for 'collect'
}
export interface CompletionResult {
  json: unknown;                    // parsed, pre-validation
  raw: string;
  usage?: { input: number; output: number; cost_usd?: number };
  provider: ProviderName; model: string; duration_ms: number;
}
export interface Provider {
  name: ProviderName;
  supportsBatch: boolean;
  supportsMcp: boolean;
  complete(req: CompletionRequest): Promise<CompletionResult>;
  completeBatch?(reqs: CompletionRequest[]): Promise<CompletionResult[]>;
  doctor(): Promise<{ ok: boolean; detail: string }>;
}
```

## Adapters

### claude-cli (subscription auth, no key in Orbit)

```
claude -p "<user>" \
  --system-prompt-file <tmp> \
  --output-format json \
  --json-schema <tmp.schema.json> \
  --model <model> --max-turns <n> \
  --allowedTools "mcp__gmail__*,mcp__orbit__*" \
  --mcp-config ~/.orbit/mcp/claude.json \
  --permission-mode dontAsk
```

- Parse `structured_output` from the JSON envelope; fall back to extracting the final text block and `JSON.parse`.
- `--json-schema` and the exact envelope field names must be verified against the installed Claude Code version at build time (`claude --help`); treat them as the one unstable surface and wrap in `packages/llm/src/claude-cli.ts` only.
- Cost: `total_cost_usd` in the envelope is an API-equivalent estimate for subscription users; store as `cost_usd` with provenance `estimate`.
- No batch. Runs sequentially per venture; at 1 to 2 minutes per run this is fine for a nightly job.

### codex-cli (ChatGPT subscription or OPENAI_API_KEY via Codex's own login)

```
codex exec --json --output-schema <tmp.schema.json> \
  --sandbox read-only -C <cwd> --model <model> "<system + user>"
```

- Read JSONL events; take the final `item.completed` with the structured payload; `turn.completed.usage` gives tokens.
- `--output-schema` existence and the event names must be verified against the installed Codex version; wrap in `codex-cli.ts` only.
- MCP: servers registered with `codex mcp add` are available inside `codex exec`.

### anthropic (API key)

- Messages API with `output_config.format = { type: 'json_schema', schema }`.
- Message Batches for the nightly run (`supportsBatch = true`): submit all venture briefs plus narrations plus classifier items as one batch with `custom_id = <task>:<venture>:<date>`; poll until `processing_status == 'ended'`; fetch `results_url`.
- Default models: `claude-haiku-5-5` for classify and collect, `claude-sonnet-5-5` for brief and narrate. Configurable.
- MCP: not applicable; connectors must be `orbit` mode.

### openai (API key)

- Responses API with `text.format = { type: 'json_schema', strict: true, schema }`.
- Batch API for the nightly run (50% off, 24h window).
- Default models configurable; no default pinned in spec.
- MCP: not applicable; connectors must be `orbit` mode.

## Connector matrix

| Service | provider-mcp (claude-cli / codex-cli) | orbit mode (API providers) | none |
|---|---|---|---|
| Gmail | `claude mcp add --transport http gmail <url>` or Codex equivalent; Orbit runs an **agent collector** (see below) | Orbit OAuth client, `gmail.readonly`, one refresh token per account, `history.list` deltas | |
| Google Calendar | same pattern | Orbit OAuth, `events.list` + `syncToken` | |
| GitHub | optional | `GITHUB_TOKEN` (fine-grained PAT), GraphQL | public repos read without auth, low limits |
| Stripe / Paddle / Polar / Lemon Squeezy | optional for ad-hoc Q&A | restricted/read-only key in `secrets.env` | |
| Umami / Plausible / PostHog | no | API key | |
| Uptime Kuma / Gatus / Upptime | no | API key / none | status page endpoints are public |
| Vercel / Coolify / Dokploy | no | token | |
| Twenty / Chatwoot | no | API key | |
| Local git, coding-agent hooks, ccusage | n/a | n/a | filesystem |

Secrets never enter prompts. Collectors in `orbit` mode call HTTP directly from TypeScript; the model is not in the loop for numbers.

## Agent collectors (the provider-mcp path for email and calendar)

When a source is `provider-mcp`, Orbit cannot call the API itself, so the collector is a constrained model run whose only job is to **list, not judge**:

- `task: 'collect'`, `maxTurns: 6`, `allowedTools` limited to that connector's read tools.
- System prompt: "You are a data exporter. Return every message/event in the window as rows. Do not summarise, rank, or omit."
- Output schema: array of `{ id, thread_id, ts, from, to, subject, snippet(<=200), labels }` for mail; `{ id, ical_uid, ts, ts_end, title, attendees, organizer }` for calendar.
- Orbit ingests rows into `events` with `source = 'gmail://<account>'`, `source_ref = id`. From that point the pipeline is identical to orbit mode: the brief run later only sees ids that exist in the ledger, and the validator rejects any id the model invents.
- Cursor: the collector is asked for `newer_than:<last_run>`; `sync_state.cursor` stores the last `ts` seen, not a historyId.
- Known weakness: completeness depends on the connector's search tool and the model following instructions. Orbit records `rows_returned` per run and raises a `partial` status when the count hits the tool's page size, so a truncated export is visible rather than silent. Bodies are fetched only for threads the brief later marks `needs_you_today`, through a second constrained run.

## Orbit as an MCP server

`orbit mcp` serves over stdio, read-only, so any CLI can ask the cockpit questions:

| Tool | Returns |
|---|---|
| `ventures_list` | id, name, status, latest tier counts |
| `metrics_latest {venture}` | `venture_latest` rows |
| `metrics_series {venture, metric, days}` | daily series |
| `events_search {query, venture?, type?, since?, limit}` | FTS over ledger |
| `timeline {venture, days}` | the same collapsed window the narrator sees |
| `brief_get {venture?, date?}` | validated brief JSON |
| `review_queue {limit}` | unattributed events |

Register: `claude mcp add orbit -- orbit mcp` and `codex mcp add orbit -- orbit mcp`. Write tools are deliberately absent; attribution confirmations go through the UI or `orbit review`.

## MCP config files Orbit maintains

```
~/.orbit/mcp/claude.json   passed via --mcp-config; lists provider-mcp connectors + orbit itself
~/.orbit/mcp/codex.toml    snippet to merge into ~/.codex/config.toml
```

`orbit connect gmail --via claude` writes the entry and prints the exact `claude mcp add` command for the user to run once (OAuth happens in the CLI's own flow). Orbit does not automate the login.
