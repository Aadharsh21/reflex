# 0008: How Reflex calls Claude (`claude -p`)

- Date: 2026-11-28
- Status: accepted
- Claude Code version tested: 2.1.332

## Context

M4 makes the first model call: one naming proposal per saved script. AI holes (M7) will reuse the same client.

## Decision

`packages/llm` spawns `claude -p --output-format json --model haiku --tools "" --strict-mcp-config --disable-slash-commands --no-session-persistence --max-budget-usd <cap> --system-prompt <short prompt> [--json-schema <schema>]`, with the prompt on stdin and `REFLEX_INTERNAL=1` in the child environment. Every flag above appears in `claude --help` for 2.1.332. `--max-turns`, which ARCHITECTURE.md lists, does not appear in that help output, so it is not used; with no tools a call is a single turn anyway.

Captured data goes into prompts only inside `<data label="...">` blocks, with the system prompt saying to treat it as data. The parser reads `result`, `structured_output`, `usage` and `total_cost_usd`, and turns `is_error` into an error.

## Consequences

- Naming is optional and checked: a proposal is used only if it is a valid identifier, not a reserved name, and unique; otherwise the deterministic name stays. If the call fails (not signed in, offline), saving still works with generated names.
- `rfx save --no-llm` or `REFLEX_NO_LLM=1` skips the call entirely.
