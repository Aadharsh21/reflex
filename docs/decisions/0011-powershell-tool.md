# 0011: Record and replay Claude Code's PowerShell tool

- Date: 2026-11-28
- Status: accepted

## Context

The first real session on Aadharsh's Windows laptop (Claude Code with Opus 5.5) ran `npm version minor --no-git-tag-version` through the **PowerShell** tool, not Bash. `/reflex:save` refused it ("uses a tool scripts cannot replay (PowerShell)"). On Windows, Git for Windows is optional, and without it every shell command goes through PowerShell, so Reflex must handle it to be useful on Windows at all. The tool's input is `tool_input.command`, like Bash.

## Options considered

1. Translate PowerShell commands to Bash: only works for plain native commands, breaks cmdlets, and needs Git Bash, which the user may not have.
2. Replay recorded PowerShell commands through PowerShell itself.

## Decision

Option 2.
- `packages/core/src/powershell.ts` reads simple PowerShell (native programs and cmdlets, quotes, backtick escapes, `;` `&&` `||`, pipes, redirects) and classifies effects with a cmdlet table plus the existing table for native programs (`git push` is external in either shell). Script blocks, subexpressions, here-strings and type literals are "not simple": the command is `unknown` and stays verbatim.
- The runtime gains `ps`, a tagged template like `sh`: values are single-quoted, the command is passed with `-EncodedCommand` (no quoting surprises), output is UTF-8, and the exit code is the last native program's code. It prefers `pwsh` and falls back to Windows PowerShell 5.1, as Claude Code does.
- The compiler emits `ps\`...\`` steps for PowerShell recordings; cassettes mark them `shell: 'powershell'`; the verifier compares them with a PowerShell-aware key.
- `/reflex:save` may run `rfx save` through either tool.

A related fix from the same session: flags typed in a prompt (`--no-git-tag-version`) are no longer mistaken for parameter values.

## Consequences

- A script recorded on Windows through PowerShell runs on macOS or Linux only where PowerShell 7 is installed; the error says so. Dry runs never need it for writes.
- PowerShell execution is tested in CI (GitHub's Windows, macOS and Linux runners include PowerShell 7). The build machine for this work has no PowerShell, and downloading one to run locally was not allowed, so those tests are skipped locally and required in CI.
