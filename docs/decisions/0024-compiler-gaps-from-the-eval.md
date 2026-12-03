# 0024: Compiler gaps the eval found

- Date: 2026-12-03
- Status: accepted

## Context

Running the eval task suite offline (ADR 0023) showed realistic chores that Reflex refused or compiled wrong. Each fix below came with a test that failed before it; repeat detection still reaches 100% precision and 96.3% recall on the tuning seeds (100% and 93.7% held out), unchanged.

## Decisions

1. **Backslash escapes are word boundaries.** In `sed 's/\bgetUser\b/fetchUser/g'` the parameter was found but never substituted, because the `b` of `\b` looked like part of the word. A letter right after a backslash now counts as an escape, not as part of the value's word.
2. **Values inside quoted heredoc bodies.** Any command with `<<` used to stay literal, so `cat >> test.js <<'EOF' ... EOF` (and the `git commit -m "$(cat <<'EOF' ...)"` form Claude uses for messages) replayed the first run's text. Bodies of quoted heredocs are plain text to Bash, so values there are now spliced in as-is (a `raw` template reference, rendered as `sh.raw(...)`). Words outside the bodies, and unquoted heredocs (which expand `$`), stay literal; the template must rebuild the recorded command exactly or it is not used.
3. **Free text is not structure.** Repeat detection read `echo "REDIS_URL=redis://..."` as a path and `echo "LOG_LEVEL=info"` as a string, so two runs of the same three-step task looked different. Arguments of `echo` and `printf` are now one `<text>` token, and `NAME=value` is `<kv>`.
4. **Pasted command output.** A report written as a heading plus the whole output of `git log` became an AI hole ("written fresh"). New file text that contains an earlier step's whole output (trimmed, at least 12 characters, different across runs) now binds that output as a derived value, so only the text around it is compared. No model call at run time.

5. **Windows line endings in the verifier.** The sandbox clone took the machine's `core.autocrlf` (true on Git for Windows) instead of the repository's, so files there could have different line endings from the developer's working tree, and a recorded multi-line edit no longer matched ("inconclusive"). The clone now copies `core.autocrlf`, `core.eol` and `core.safecrlf` from the repository before checkout. Found by the eval's end-to-end test on the Windows CI runner.
6. **Edits on CRLF files.** Claude Code applies an Edit whose text uses `\n` to a file saved with `\r\n`; `fs.edit` needed the exact text. When the exact text is missing and the file uses `\r\n`, `fs.edit` now tries the edit with `\r\n` and keeps the file's line endings.

## Consequences

- More of the common chore shapes compile with zero AI holes. Offline, every compiled task in the suite replays right on its held-out variant (8 of 8).
- Not done yet, on purpose: sed patterns holding an escaped old value (`1\.4\.0`), next-number sequences (`0003_add_title.sql`), and bulleted output (`- ` before each line). The live eval decides whether they are worth it.
