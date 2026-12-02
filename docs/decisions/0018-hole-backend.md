# 0018: AI hole backend through `claude -p`

- Date: 2026-12-02
- Status: accepted. Measured live on Windows with Claude Code 2.1.334.

## Context

F7.1 and F7.2: every hole type must work live, each hole is one typed, budgeted call, and the overhead per call must be measured. Holes run on the user's Claude subscription through `claude -p` (no API key).

## Decision

- The runtime builds a typed request per hole (`HoleRequest`), turning an `extract` zod schema into JSON Schema itself, and checks answers: a `choose` answer must be one of the options and an `extract` answer must parse with the script's schema.
- `llm/src/holes.ts` makes one call per hole: `claude -p --output-format json --model haiku --tools "" --strict-mcp-config --disable-slash-commands --no-session-persistence --system-prompt <hole prompt> --json-schema <shape> --max-budget-usd 0.05`, with `REFLEX_INTERNAL=1` (recursion guard) and the input wrapped in a data block.
- Answers are cached by script version, hole, input, instructions, options, schema and model; a cached answer costs nothing.
- Transient errors (overloaded, rate limits, timeouts, 5xx) are retried twice with 1 s and 3 s backoff; others fail at once.
- Caps: $0.05 per hole, $0.50 per run (`REFLEX_HOLE_BUDGET_USD`); a call that could pass the run cap is not made.
- Every live run prints each hole's tokens and cost, or "cached, no tokens".
- On Windows, `claude` is found on PATH, then in the installer folders (`~/.local/bin` and others), then through `where.exe`.

## Measured (`rfx doctor --holes`, 2026-12-02, Windows, haiku)

| Hole | In | Out | Overhead | Cost |
|---|---|---|---|---|
| write | 1213 | 143 | 1115 | $0.0003 |
| choose | 1226 | 176 | 1123 | $0.0002 |
| judge | 1252 | 167 | 1126 | $0.0002 |
| extract | 1236 | 63 | 1124 | $0.0002 |
| fix | 1221 | 169 | 1115 | $0.0003 |

All five answered correctly. Total for the five calls: $0.0013. Overhead (input tokens beyond the question, at about 4 characters per token) is about 1,120 tokens per call: Claude Code's own fixed context, even with tools, MCP and slash commands off and a replaced system prompt.

## Consequences

- A hole costs a fraction of a cent, so the per-hole cap of $0.05 is far above normal use and only stops a runaway.
- The fixed overhead dominates small holes. Scripts should use few, well-scoped holes; batching several small questions into one `extract` is cheaper than several `write` calls. M7's hole learning (F7.4) removes repeated calls entirely.
- If a later Claude Code version adds flags that shrink this context, the overhead column in `rfx doctor --holes` shows the change.
