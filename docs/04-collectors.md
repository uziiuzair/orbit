# 04 Collectors

One module per source under `packages/collectors/src/<provider>.ts`. Each exports:

```ts
export interface Collector {
  provider: string;
  kinds: SourceKind[];
  collect(src: VentureSource, ctx: RunContext): Promise<CollectResult>;  // events[] and/or snapshots[]
  backfill?(src: VentureSource, days: number): Promise<CollectResult>;
  doctor(src: VentureSource): Promise<DoctorResult>;
}
```

Rules: idempotent, cursor in `sync_state`, raw response written to `out/<date>/<provider>-<venture>.json` before parsing, never throws past the runner (returns `partial` with `last_error`).

## Code lane

### git (local)
- Enumerate `venture.folder_glob` directories that contain `.git` (including `.claude/worktrees/*`).
- `git log --all --since=<cursor> --pretty='%H%x1f%an%x1f%ae%x1f%aI%x1f%cI%x1f%s%x1f%b%x1e'`, every author (D19).
- Event: `type=git.commit`, `source=git://<folder>`, `source_ref=<sha>`, `subject=<folder>`, `title=<subject line>`, `actor` = `me` when the author's name or email matches the repo's `user.name` or `user.email` (case aside; every commit when neither is set), else the author's name (email if no name). Authors with `[bot]` in the name or email are skipped.
- Trailer `Venture: <id>` read with `git interpret-trailers --parse` becomes `rule:trailer` at 1.0.
- Attribution otherwise `rule:path` at 1.0 from the folder glob.

### github (GraphQL, one query per repo)
- Fields: `defaultBranchRef.target.history(since,until){oid messageHeadline committedDate additions deletions associatedPullRequests}`, `pullRequests(states:[MERGED,OPEN], first:30, orderBy UPDATED_AT){number title state isDraft merged mergedAt reviewDecision additions deletions headRefName mergeCommit{oid} statusCheckRollup{state}}`, `deployments(last:10){environment state createdAt commit{oid} latestStatus{state environmentUrl}}`.
- Events: `github.pr.opened`, `github.pr.merged`, `github.check.completed` (per PR head), `deploy.succeeded|failed`.
- Snapshots: `commits_1d`, `prs_merged_1d`.
- `statusCheckRollup.state` enum must be checked against a live repo at build time (not confirmed from docs).
- Do not use the Events API (300 events, 30 days, hours of latency).

### claude-code (hooks, real time)
Installed by `orbit init --hooks` into `~/.claude/settings.json`:
- `Stop` and `SessionEnd` (`async: true`) -> `hooks/claude-stop.mjs` posts `{session_id, cwd, git_branch, last_assistant_message}` to `POST /api/ingest/agent`.
- `PostToolUse` matcher `Edit|Write|MultiEdit|NotebookEdit` -> posts `{session_id, cwd, file_path}` as `agent.file_edit`.
- Read `last_assistant_message` on Stop, never the transcript (Anthropic: transcript lags and its format is internal).
- Backfill once from `~/.claude/projects/<encoded-cwd>/*.jsonl` keyed by `sessionId` (first/last `timestamp`, `cwd`, `gitBranch`); best-effort parser, isolated in `claude-code-backfill.ts`.
- `claude agents --json --all` (if present) -> live board: `state` in `working|blocked|done|failed|stopped`, `waitingFor` -> the "needs you" lane.

### codex (hooks or notify)
- Prefer `~/.codex/hooks.json` (`features.hooks = true`) with `Stop` (`last_assistant_message`, `turn_id`) and `PostToolUse`.
- Fallback `notify = ["node", "~/.orbit/hooks/codex-notify.mjs"]` in `config.toml`; receives one JSON arg with `thread-id`, `cwd`, `last-assistant-message`.
- Backfill from `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl(.zst)`: `session_meta.cwd`, `turn_context`, `event_msg.token_count`. Field nesting unverified; isolate.

### cursor (hooks)
- `~/.cursor/hooks.json` `stop` -> `{conversation_id, workspace_roots, status}`; `afterFileEdit` -> `{file_path}`.

### ccusage (nightly enrichment)
- `ccusage daily --instances --json --since <d> --until <d>` -> `projects{<encoded cwd>: [{date,totalCost,totalTokens,modelBreakdowns}]}`; decode cwd, map via folder glob, write `agent_cost_usd` snapshot per venture and fill `agent_session.cost_usd` by session where possible.
- `ccusage codex daily --json` for Codex (experimental).
- Label provenance `definition: "ccusage API-equivalent estimate"`.

## Numbers lane

| Provider | Call | Snapshot metrics | source_kind |
|---|---|---|---|
| stripe (preview Analytics) | `POST /v2/data/analytics/metric_query`, `Stripe-Version: 2026-04-22.preview`, metrics `revenue.mrr`, `revenue.arr`, `revenue_growth.mrr` by `change_type`, `trial_conversion.rate`; `granularity: day`, max 92 days/call | `mrr_cents`, `arr_cents`, `mrr_new_cents`, `mrr_churn_cents`, `trial_conv_rate` | provider_metric |
| stripe (fallback) | `GET /v1/subscriptions?status=active` + `status=past_due`, expand price; normalise month = amount/interval_count, year = /12, week = *52/12, day = *365/12; trials excluded | `mrr_cents`, `active_subs` | computed, `definition: polar-normalised, discounts ignored` |
| paddle | `GET /metrics/monthly-recurring-revenue?from&to` (`metrics.read`) | `mrr_cents` daily | provider_metric |
| polar | `GET /v1/metrics/?start_date&end_date&interval=day` (`metrics:read`) | `mrr_cents`, `active_subs`, `churn_rate`, `ltv_cents` | provider_metric |
| lemonsqueezy | `GET /v1/subscriptions?filter[store_id]&filter[status]=active` + price lookup; `cancelled` bills until `ends_at` | `mrr_cents`, `active_subs` | computed |
| dodo / creem / gumroad | `GET /subscriptions?status=active`; `GET /v1/subscriptions/search?status=active`; `GET /v2/sales` | `mrr_cents` | computed; Gumroad fields unverified |
| plausible | `POST /api/v2/query {site_id, date_range, metrics:[visitors,events], dimensions:[time:day]}` | `visitors_1d`, `signups_1d` | provider_metric; CE Stats API availability unconfirmed |
| umami | `GET /api/websites/{id}/pageviews?startAt&endAt&unit=day`, `/events/series` | `visitors_1d`, `pageviews_1d`, `signups_1d` | provider_metric |
| posthog | `POST /api/projects/:id/query/` HogQL | `visitors_1d`, `signups_1d` | provider_metric |
| uptime_kuma | `GET /metrics` (API key) -> `monitor_uptime{window}`, `monitor_status`; or `GET /api/status-page/heartbeat/:slug` | `uptime_30d`, `status` | provider_metric |
| gatus / upptime | `GET /api/v1/endpoints/statuses`; `history/summary.json` from raw GitHub | `uptime_30d` | provider_metric |
| vercel | `GET /v7/deployments?projectId&target=production&limit=5` -> `readyState` | `deploy_state`, `deploy_age_s`; events `deploy.*` | provider_metric |
| coolify / dokploy | `GET /api/v1/applications`; `GET /api/project.all` | `deploy_state` | provider_metric |
| twenty | `GET /rest/opportunities?fields=id,amount,stage,closeDate&limit=200` | `pipeline_cents` by stage | computed |
| chatwoot | `GET /api/v2/accounts/{id}/reports/summary?type=account&since&until` | `open_conversations`, `avg_first_response_s` | provider_metric |

Backfill on first run wherever the provider returns a daily series (Stripe, Paddle, Polar, Plausible, Umami) so sparklines have 90 days on day one.

## Communication lane

### gmail (orbit mode)
- One OAuth client, Internal audience if on own Workspace (External + Testing expires refresh tokens in 7 days).
- Per account: `history.list(startHistoryId, historyTypes=messageAdded, labelId=INBOX, maxResults=500)`; new ids -> `messages.get(format=metadata)`; `format=full` only for threads that pass a cheap prefilter.
- HTTP 404 on history -> full `messages.list` resync.
- Sent lane: label `SENT`, `email.sent` events keyed by `threadId`, used by the validator for demotion.
- No Pub/Sub.

### gmail (provider-mcp mode)
- Agent collector per 03. Same event shape, `source_ref = message id`.

### gcal (both modes)
- `events.list` with `syncToken`, `showDeleted=true`; store `iCalUID`, `status`, `attendees[].email`, `organizer.email`; `extendedProperties.private.venture` wins attribution at 1.0.

## Attribution ladder (`packages/attribute`)

Evaluated top to bottom, first match wins:

| Rule | Confidence | Source of truth |
|---|---|---|
| explicit tag: git trailer, calendar `extendedProperties.private.venture`, Gmail label `venture/<id>` | 1.0 | source system |
| folder glob / repo / Stripe account / deploy project id | 1.0 | ventures.yml |
| email domain or plus-alias | 0.95 | ventures.yml |
| thread inheritance from an attributed `threadId` | 0.9 | ledger |
| calendar prefix (`[Arlo]`) / attendee domain | 0.9 / 0.8 | ventures.yml |
| model classifier over `title + body + actor` | stored probability, `method = llm:<model>` | provider |
| below `llm_threshold` (0.7) | `venture_id = 'unknown'` -> review queue | |

Corrections insert a new `event_ventures` row and set `superseded_by` on the old one. Confirmed attributions are written back to the source where possible (Gmail label, calendar property, commit trailer via `prepare-commit-msg`), so rule one covers more over time.

```yaml
# ~/.orbit/ventures.yml
ventures:
  arlo:
    name: Arlo
    folders: ["~/ooozzy/arlo*", "~/ooozzy/persona", "~/ooozzy/baby-arlo"]
    repos: ["uziiuzair/arlo*"]
    domains: ["arlo.fyi"]
    aliases: ["business+arlo@uziiuzair.com"]
    calendar_prefixes: ["[Arlo]"]
  presence:
    folders: ["~/ooozzy/presence*"]
  founders-circle:
    folders: ["~/ooozzy/founders-circle*"]
  hobbyist:
    folders: ["~/ooozzy/hobbyist"]
    domains: ["hobbyist.sh"]
  conduit:
    folders: ["~/ooozzy/conduit*"]
defaults:
  personal_domains: ["gmail.com"]
  llm_threshold: 0.7
```

`orbit init` scaffolds this from the folder names in `~/ooozzy`; the founder edits it.
