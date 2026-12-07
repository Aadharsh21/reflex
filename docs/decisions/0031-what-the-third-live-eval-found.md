# 0031: What the third live eval found

Status: accepted (2026-12-06)

## Context

The first live eval on Windows (Aadharsh's laptop, real PowerShell, `docs/benchmarks.md`) compiled 7 of 11 mechanical tasks, and all 7 held-out runs were right. The four that did not compile were replayed offline from the recordings (`fixtures/live-eval-3`). Each failed for its own reason:

| Task | What Claude did | Why it failed |
| --- | --- | --- |
| changelog-section | Edited `# Changelog\n\n` in one run; the other run's file was just `# Changelog\n` | The edit's anchor included a blank line the first file did not have |
| sort-dedupe | Read the file, then wrote it back sorted with Write | The script wrote the recorded run's lines; nothing knew the content was the read, sorted |
| commit-report | `git log ...; ls reports` exited 2 (no `reports/` yet) | Claude Code reports a non-zero exit as a failure and puts the output in the error text, so the log looked absent and the report looked made up |
| docs-version | Rewrote both files with `foreach` and `[IO.File]` | `"$PWD/$f"` made the script `unknown` (so verification was inconclusive), and versions inside the script's quoted strings were never parameters |

## Decision

- An insertion after blank lines is moved up to the line they follow (`X\n\n` after `# Changelog\n\n` is `\nX\n` after `# Changelog\n`), only when the file read before the edit holds the shorter anchor exactly once.
- New extraction `sorted`: a Write whose content is the lines of an earlier output, sorted (by code unit, or case-insensitively) and optionally deduplicated. The file read can now come from a parameter path.
- A read-only Bash or PowerShell command that exited non-zero keeps its output and is not a failure; its step runs with `.nothrow()`.
- `classifyScript` accepts double-quoted text that only expands plain variables (`"$PWD/$f"`); `$(...)` still makes a script unknown.
- In a script `classifyScript` accepts, values are spliced into single-quoted strings only, as raw text with quotes (including the curly ones PowerShell honours) doubled at run time. Nothing outside those strings changes, and the filled script must equal the recorded one.
- Lists can drop a middle column (`%h %ad %s (%an)` written as `- %h %s (%an)`).

Options not taken: an AI hole for the sorted file (costs tokens every run for a pure function); treating every non-zero exit as success (a failed write is still a failure).

## Consequences

- Offline replay of the third set: 10 of 11 mechanical tasks compile and their held-out runs are right; commit-report is marked unreplayable offline (its second recording lists a commit whose hash differs offline), and docs-version needs real PowerShell, so the Windows test run is its check.
- The benchmark numbers in `docs/benchmarks.md` are from the run before these fixes. The next live eval measures them.
