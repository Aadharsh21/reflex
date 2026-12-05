# 0028: What the second live eval found

- Date: 2026-12-04
- Status: accepted

## Context

After the fixes in ADR 0027, Aadharsh re-ran `pnpm eval --yes` on Windows (Claude Code 2.1.334). Six tasks compiled, and 5 of those 6 got their held-out run right; the first live run got 1 of 6. The 24 new runs are the second fixture set (`packages/compiler/test/fixtures/live-eval-2`). Both sets are re-ingested from the raw hook journals with the current code and replayed end to end offline by `eval/test/live-replay.test.ts`.

Claude did several things in this run that the first set never showed:

- searched with Grep and Glob, and took values from the results;
- wrote a value regex-escaped in a `sed` pattern (`1\.4\.0`);
- committed with a PowerShell here-string and `if ($?) { git tag ... }`;
- replaced text in two files with a PowerShell `foreach` and `[IO.File]`;
- anchored edits on what the previous run had left (`'health' }) },`);
- rewrote a whole file where the other run made an edit.

## Decisions

1. **The verifier no longer passes a check it could not make (safety of the claim, not of the machine).**
   - The saved docs-version script hardcoded the old version and still "verified 2/2". The other run's step was a PowerShell script Reflex could not read, so it was replayed from its recording instead of run, on both sides. Neither side changed any file, so "same result" was trivially true.
   - In `outcome` comparison, a reference run with any local step that was replayed instead of run is now **inconclusive**: its result is unknown. A test covers it and fails without the fix.
   - Found while checking this work, and older than it: a recorded command that changes files runs for real in the sandbox. If it named an absolute path outside (`cp notes.md ~/Desktop/`, `Set-Content C:\Windows\x`), verification wrote there.
   - In verify mode, such a command is now refused (`OutsideSandboxError`) and the check is inconclusive. Only whole arguments and redirect targets count, read by the Bash and PowerShell parsers, so a commit message that mentions `/api/users` is not a path. Null devices are allowed.
2. **Grep output is captured.** Grep in content mode answers `{ content, filenames: [] }`. Ingest took the empty `filenames` and dropped every content search, so values Claude found by searching had no source.
3. **Grep and Glob become script steps.**
   - New runtime API 1.2.0 (additive): `fs.grep(pattern, { path, glob, ignoreCase, mode })`. It returns `path:line:text` lines like Claude Code's Grep, and is a read.
   - Glob compiles to `fs.glob`.
   - A useful search is kept by pruning and becomes a step, so its output can feed values (the current version, the next migration number).
   - Grep calls with options `fs.grep` does not have (context lines, file types, multiline) stay unreplayable.
   - Like ripgrep, `fs.grep` skips hidden files and folders and whatever git ignores. Found by the held-out replay: searching `.reflex/scripts/*/tests/*.json`, which holds recorded output, gave a held-out run the old version, so the script changed nothing.
4. **Regex-escaped values.** A value written as `1\.4\.0` in a command is found as `1.4.0` (a parameter, or read from an earlier output). The command uses a `regex-escape` transform of it. Pruning counts the unescaped form as a use.
5. **PowerShell.**
   - The reader takes here-strings (`@'...'@`, and `@"..."@`, which expands like `"`).
   - It takes `if ($?) { ... }` and `if ($LASTEXITCODE -eq 0) { ... }`, read as `&&`.
   - Double-quoted text without `$(` no longer counts as code (`"fix(api): ..."`).
   - Values spliced into a quoted word get double-quoted literal pieces. `'a''b'` is one string with a quote in it, not two strings.
   - A small-script classifier covers `foreach`/`if` blocks, variables, string methods, `[IO.File]` reads and writes, and plain commands. It gives the most a script can do. Anything it does not know (`iex`, `& $x`, `[Net.WebClient]`, `ForEach-Object`, `-ScriptBlock`, other .NET calls) stays `unknown`. A known script can then run in the verification sandbox.
6. **Anchors left by another run.**
   - A value another run asked for (`health`) found in this run's edits is state that the other run left in the repo.
   - It is read from the file, as the newest entry (the last match), at the place where the same text follows it (`'health' })`, not `/health'`).
   - Values typed the same way in every run are still literal (ADR 0027).
7. **A write that keeps and adds is an insertion.** Claude read `# Changelog\n` and wrote it back with a new section. That is an edit after that text, which still works once the file has grown. A rewrite would erase the other run's sections.
8. **Same steps, different anchors.**
   - Two runs that took the same steps but anchored their edits differently (`"retries": 3` against `"timeoutMs"`) used to come out as "mostly judgment".
   - Reflex now also builds a script from each run, as for runs with different steps, and the verifier picks.
   - Not when every run had the identical request but wrote different things (a different bug fixed each time): nothing in the request explains that, so it stays judgment.
9. **Smaller fixes:**
   - When a script edits a file, the current value is read from that file first, not from a nearby `git tag` listing.
   - Step names show values read during the run as placeholders ("Replace version `<version2>`"), so they do not describe one run's numbers.
10. **The eval keeps its recordings.**
    - Each live recording's hook journal and its repo path go to `eval/results/recordings/` (gitignored: it holds local paths).
    - `pnpm eval:fixtures` turns them into a new fixture set, with the user name replaced. It reproduces the hand-made set 2 exactly.
    - The replay's stand-in agent now performs Grep and Glob calls and reports them as Claude Code does, and decodes PowerShell for its replays.

## Consequences

- Offline, both recording sets give 11 of 11 mechanical tasks compiled with zero AI holes, verified against both runs, and right on held-out. `fix-failing-test` is refused as judgment in both sets.
- The replay on Linux used a debug-only translator for the PowerShell steps (not committed). The Windows, macOS and Linux CI runners have real PowerShell and replay them for real.
- `RUNTIME_API_VERSION` is 1.2.0. Scripts that use `fs.grep` need this runtime or newer.
- These are replays of recorded runs, not live measurements. `docs/benchmarks.md` changes only with the next `pnpm eval --yes`.
