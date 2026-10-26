# orbit

Local-first founder cockpit. Read `README.md` then `docs/01` to `docs/08` before changing anything; the docs are the spec and the DDL in `docs/02` is authoritative.

## Rules for agents working here

- Stack is fixed: Node 22, TypeScript strict, ESM, Next.js 15 standalone, better-sqlite3, croner, zod, pino, MCP SDK. Do not add an ORM, a queue, a second database, or a process manager.
- The model never writes to the ledger and never sets a trust tier. If a change would let it, stop and ask.
- No source-available dependencies (Elastic, FSL, BSL, PolyForm). Check licence before adding a package.
- Secrets live only in `~/.orbit/secrets.env` and `~/.orbit/tokens/`. Never log them, never put them in prompts, never commit fixtures containing them.
- Worktrees go in `.claude/worktrees/<name>`. Temporary files go in your scratchpad, not here and not at `~/ooozzy` root.
- Unstable surfaces (Claude Code `-p` output envelope, Codex JSONL events, JSONL transcript formats) are wrapped in one adapter file each under `packages/llm` or `packages/collectors`; nothing else may parse them.
- Every collector is idempotent and writes its raw response to `~/.orbit/out/<date>/` before parsing.
- Tests: vitest. The validator and the attribution ladder must have fixtures for the failure cases (invented ids, unverifiable quotes, Sent-lane demotion, unknown venture).
- Prose in docs and UI copy: no em-dashes.
