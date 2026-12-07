# 0030: PowerShell tokens that open with a quote

Status: accepted (2026-12-06)

## Context

The first full test run on Aadharsh's laptop with real Windows PowerShell replayed the live eval's release task and rejected it: the compiled step ran `git commit -q -m "chore(release): "'1.2.1'"..."`. PowerShell reads a token that opens with a quote only up to the closing quote, so that is three arguments, and git took `1.2.1` as a pathspec (PowerShell/PowerShell#15888; `about_Parsing`). Reflex's own PowerShell reader joined the pieces into one word, so the compiler's round-trip check passed a template that real PowerShell splits. On Linux the replay test uses a shim that runs PowerShell commands through Bash, which joins them, so it never showed.

## Options

1. Emit values inside a double-quoted string as `$(...)`. Needs the values always quoted (a bare `abc` would run as a command) and a reader that evaluates subexpressions.
2. Emit a parenthesized `+` expression. Same problems, and replay could no longer match commands by their words.
3. Read tokens the way PowerShell does, and make templates whose first piece is literal start unquoted: `c"hore(release): "'1.2.1'`, which PowerShell reads as one argument.

## Decision

Option 3. `parsePowerShell` ends a token that opens with `'` or `"` at its closing quote. `powerShellTemplate` moves the first letter of a quoted first piece outside the quotes. A template that would still open with a quote (a value first, or a first piece that starts with something other than a letter) now fails the round-trip check and the word stays literal, so verification decides instead of Windows.

## Consequences

- Compiled PowerShell steps pass one argument where the recording had one, on real PowerShell.
- Words that start with a value next to quoted text are no longer generalized; none appear in the live eval recordings.
- Tested in `core/test/powershell.test.ts` and `compiler/test/generalize.test.ts`; both tests failed before the change.
