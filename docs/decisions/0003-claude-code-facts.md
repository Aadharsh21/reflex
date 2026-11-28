# 0003: Claude Code facts Reflex relies on (pinned)

- Date: 2026-11-27
- Status: accepted
- Claude Code version tested: 2.1.332 (`claude --version` in the build environment)

## Context

AGENT.md asks for every hook field, CLI flag and plugin key to be checked and pinned.

## What was verified, and how

| Fact | How it was checked |
| --- | --- |
| `claude plugin validate <dir>` exists and accepts `packages/plugin` and the repo-root marketplace | ran it: "Validation passed" (only an optional icon warning) |
| Command hooks support exec form (`command` plus `args`), available since v2.1.139; placeholders like `${CLAUDE_PLUGIN_ROOT}` are substituted in args | hooks reference and exec-form docs (Nov 2026) |
| `async: true` runs a hook in the background; its output is ignored | hooks reference |
| Hook events used: SessionStart, UserPromptSubmit, PostToolUse, PostToolUseFailure, Stop, SessionEnd | hooks reference event table |
| `claude -p --output-format json` returns `usage`, `total_cost_usd`, `is_error`, `result`, `session_id` | observed in a real (unauthenticated) call in this environment |
| `--bare` skips hooks and needs `ANTHROPIC_API_KEY` | `claude --help` text |
| `--json-schema`, `--tools ""`, `--strict-mcp-config`, `--disable-slash-commands`, `--no-session-persistence`, `--max-budget-usd`, `--system-prompt` exist; `--max-turns` does not appear | `claude --help` (ADR 0008) |
| Plugin skills in `skills/<name>/SKILL.md` with `disable-model-invocation`, `argument-hint`, `allowed-tools` frontmatter give `/reflex:<name>` | `claude plugin validate packages/plugin` passes |
| CI on GitHub Actions (Windows, macOS, Linux, Node 24) passes the full suite | first run after the M0 to M3 push |

## Verified in a real session (Windows, 2026-11-28)

On Aadharsh's laptop, with `claude --plugin-dir packages/plugin`: the hooks fired and wrote a journal, `rfx` was on the shell tool's PATH (the `.cmd`/`.ps1` launchers), and `/reflex:save` ran. The shell tool there was **PowerShell** (`tool_name: "PowerShell"`, `tool_input.command`), which led to ADR 0011. The exact `tool_response` shape of the PowerShell tool is still read defensively (`stdout`, `output`, or plain text).

## Originally not verified

The build environment has no Claude login, so a real session with the plugin loaded could not run. Before M1 is called done on real data: run `claude --plugin-dir packages/plugin`, do two tool calls, then `rfx sessions` and `rfx show <id>`. Payload field names the hook reads (`tool_input`, `tool_response`, `tool_use_id`, `duration_ms`, `last_assistant_message`, `error`) come from the docs and are read defensively: a missing field becomes empty, never a crash.

## Decision

Rely on the facts above; re-check this table when bumping the tested version.

## Consequences

If a field is renamed, capture still writes a line (with fewer details) and `rfx doctor` still passes; the first real-session test is what will catch it.
