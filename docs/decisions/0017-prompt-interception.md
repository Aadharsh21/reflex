# 0017: Running scripts from a Claude Code prompt

- Date: 2026-11-28
- Status: accepted. Both the prefix and the `/reflex:run` expansion paths verified live on Windows with Claude Code 2.1.332 (2026-11-28): `/cost` showed 0 input and 0 output tokens after four routed prompts.

## Context

F6.1: `rfx <task>` typed into Claude Code should run the script and show the result with zero model tokens. F6.7: preview and confirm external effects. F6.6: nudge Claude toward a script for clear matches without the prefix.

The hooks reference (code.claude.com/docs/en/hooks, checked 2026-11-28) says a `UserPromptSubmit` hook that returns `decision: "block"` stops the prompt before the model sees it and shows `reason` to the user, and `hookSpecificOutput.suppressOriginalPrompt: true` also keeps the prompt out of the transcript. `additionalContext` adds text the model sees. Command hooks time out after 30 s by default. `UserPromptExpansion` fires when a slash command expands, with `command_name` and `command_args`, and can block the same way.

## Decision

- The prompt hook (sync, timeout 30 s) matches `^rfx ` and runs `rfx prompt --session <id> -- <rest>`, then returns `decision: block` with the output as `reason` and `suppressOriginalPrompt`. The model is never called.
- `rfx prompt` starts the run detached (`rfx run <name> --run-id <id>`) and waits up to 20 s (`REFLEX_PROMPT_WAIT_MS`) for its journal to end. Within the wait it reports steps, logs and the result; past it, the run keeps going and the reply says how to follow it.
- External effects: the run holds at the first external operation (the runtime's existing gate, ADR 0005), and the reply shows that exact command. `rfx yes` in the same session within 15 minutes resumes it with `--yes` (finished steps are not repeated); `rfx no` drops it. Another session cannot confirm.
- `rfx list`, `rfx suggest`, `rfx accept` and the other read-mostly commands typed as prompts run directly and show their output, so they cost no tokens either. `rfx edit` is sent back to the terminal.
- Nudge: for other prompts, the hook routes in process; only a decision to run (the same bar as above) with every required parameter found adds one sentence of `additionalContext` naming the command. Nothing is added below the bar. `REFLEX_NUDGE=off` turns it off; `REFLEX_ROUTER=off` turns routing off.
- `/reflex:run <task>` is a skill with `disable-model-invocation`; the `UserPromptExpansion` hook blocks it and runs the task the same way. If a Claude Code version does not fire that hook, the skill's own text asks Claude to run one `rfx prompt` command, which still works but uses a few tokens.
- In a terminal, any first word that is not an `rfx` command is a task: `rfx tag v2.5.0 and push it` routes and runs in the foreground, with the normal TTY confirmation.

## Consequences

- Zero tokens for routed prompts is a property of the block decision; the live check is to run `rfx <task>` and see no model turn (`/cost` unchanged).
- Local steps before the first external effect run before the confirmation. The preview names the next external command, not every one in the script.
- Every prompt now pays the router's cost in the hook (27 ms p95 with 100 scripts, ADR 0016).
