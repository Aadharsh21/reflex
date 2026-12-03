# 0023: Eval harness: Claude from scratch vs Reflex on a recurring-task suite

- Date: 2026-12-03
- Status: accepted. Built and tested offline on Linux (stand-in for `claude`). The live run is Aadharsh's, on Windows with the Pro plan.
- Claude Code version tested (flags): 2.1.335 (`claude --help`)

## Context

M10 (PLAN.md section 4, FEATURES.md F10) must measure, not estimate: token reduction against a fresh Claude run, replay success on held-out runs, router precision, with failures reported. Aadharsh is on the Claude Pro plan, so the live part has to fit a 5-hour usage window, or survive running out of one.

## Options considered

1. Replay recorded transcripts and estimate what Claude would have spent: cheap, but an estimate. Rejected: the plan asks for measured numbers.
2. A fresh Claude run for every variant, recordings and held-out (36 live sessions for 12 tasks): the cleanest baseline, about a third more usage.
3. Two live recordings per task (which Reflex needs anyway to compile a repeat), and the baseline for the held-out variant taken as the median of those two runs of the same task with other values; `--fresh-baseline` adds the third live run when there is usage to spare.

## Decision

Option 3, with the baseline method printed in benchmarks.md. Details:

- 12 tasks (`eval/tasks`), each a fixture repository built in code with a local bare remote, a prompt, two recording variants, one held-out variant and an automatic check. A test proves every check fails before the work and passes after it, for every variant. `fix-failing-test` is judgment work on purpose.
- Recordings: `claude -p --output-format json --plugin-dir packages/plugin --setting-sources project,local --strict-mcp-config --no-session-persistence --permission-mode acceptEdits --allowedTools Bash,PowerShell,Read,Edit,Write,Glob,Grep --max-budget-usd 1`, prompt on stdin, in the task's repo. The developer's own settings, plugins and MCP servers stay out; sessions are not saved, so eval runs stay out of their history and `rfx import`. Built-ins are off while recording so no nudge helps Claude.
- Tokens are input + output + cache reads + cache writes, from Claude Code's own `usage`. Every model call Reflex makes (naming, parameter fills, holes) goes through a meter set as `REFLEX_CLAUDE_BIN`, wherever in Reflex it starts.
- Compile like a user: `rfx suggest` + `rfx accept` for this repo's suggestion, else `rfx save`. Held-out: the prompt typed as `rfx <prompt>`; an offered script is accepted with the one-word yes and reported as such.
- A usage limit stops the eval cleanly: the half-done session is forgotten (`rfx forget`), the repo is reset, progress is saved, and the same command resumes.
- The report gives two medians: over tasks Reflex did (the plan's metric), and over all tasks with a task Reflex did not do counted as 0% (the honest whole-suite number), plus total tokens, pay-back runs for the one-time compile cost, and a "where Reflex does not help" section.
- `--stand-in` runs the whole pipeline with an offline stand-in that carries out each task's scripted steps and sends the real plugin hooks. Its numbers are fake and the report says so; its output is git-ignored.

## Consequences

- `pnpm eval` prints the plan (24 Claude Code runs, estimate); `pnpm eval --yes` runs; `pnpm eval:report` rebuilds `docs/benchmarks.md` and `docs/benchmarks/tokens.svg` from `eval/results/latest.json`. Healing comes from `pnpm eval:heal -- --yes` (now saved to `eval/results/heal.json`), hook latency from `bench:hooks`.
- The median-of-recordings baseline assumes Claude spends about the same on each variant of a task; a fresh baseline checks that when usage allows.
- Building the harness found four compiler gaps on realistic chores, fixed with tests (ADR 0024). Three more patterns stay refused offline (escaped sed patterns, next-number sequences, bulleted command output); they are left until the live run shows whether real Claude produces them, so the compiler is not tuned to guesses.
