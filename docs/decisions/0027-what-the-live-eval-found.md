# 0027: What the first live eval found

- Date: 2026-12-04
- Status: accepted

## Context

The first live run of `pnpm eval` (Windows, Claude Code 2.1.334, 2026-12-03) recorded each of the 12 tasks twice with real Claude Code. Six tasks compiled, and only one of those six (`rename-function`) got its held-out run right. The offline eval had reported 8 of 8. The offline stand-in replays a task's own `demo` steps, so both of its recordings always took the same path. Claude does not: from one run to the next it reads different files, edits with `sed` instead of `Edit`, chains commands with `;`, prefixes commands with `cd "<repo>" &&`, and runs PowerShell.

The 24 recorded runs are now test fixtures (`packages/compiler/test/fixtures/live-eval`, with the user name replaced). `eval/test/live-replay.test.ts` replays them step for step through the whole pipeline with the stand-in agent: hooks, ingest, suggest, accept, verify, and held-out routing through `rfx`. Each fix below was found by that replay and has a test that failed before it.

## Decisions

1. **The verifier never runs a command in the real repo (safety).** Recorded commands began with `cd "C:/.../repo" &&`. The literal replay that the verifier uses as its reference ran them in the developer's repo, not in the sandbox. That is why `release-version` reported "nothing to commit" and `fix-failing-test` saw the held-out bug. Nothing was damaged because the eval repo had nothing to commit, but `git add -A && git commit` did run there. Two guards now stop this:
   - Ingest and every compile entry point strip a leading `cd`, `Set-Location` or `pushd` into the repo (`withoutRootCd`), episodes stored by older versions included.
   - In verify mode, the runtime refuses any `sh` or `ps` command that names the recorded repo in any spelling (`confine`, `OutsideSandboxError`). The verdict is then inconclusive, and nothing runs.
2. **Runs with the same request are one task.** Prompts with the same words where only the values differ (`sameRequest`: five or more words, at most a quarter different) are linked as repeats even when their steps differ.
3. **A script per run, kept only if it reproduces the others.** When the runs' steps cannot be aligned, the compiler builds a script from each run and maps the other runs' values from their prompts (`promptValueFor`). The CLI then keeps the first script that the verifier accepts against every run (`pickVerified`), and refuses if none passes. Before this change, the harness fell back to saving the last run with hardcoded values.
4. **`outcome` comparison for a run that took other steps.** A script built from run A cannot take run B's exact steps, so for run B the verifier now compares results:
   - files must be identical;
   - commits made since the start must match by tree and subject;
   - branches and tags must point to the same trees;
   - external effects must be identical and in the same order.

   The run the script was built from is still held to the same steps. The verifier is not weaker for that run; the other runs used to be impossible to check at all. The mode is stored with each saved test, so healing re-checks the same way.
5. **Parameters only where runs differ.** A value typed the same way in every run stays literal. Before, it became a parameter and left reads on the literal while edits used the parameter. Words that differ between the prompts are parameters even when they are plain words (`email`/`title`, `users`/`posts`), including inside snake_case names (`0003_add_title.sql`). Text the user typed is never "derived" from a file that happens to contain it.
6. **New ways to get a value without a model call:**
   - The next number of a numbered name, one past the highest in an earlier listing (`ls migrations/`). Pruning keeps that listing.
   - A list written from an earlier output: each line, or fields of `|`-delimited lines, rearranged with a prefix (`- %h %s (%an)` from `git log --format='%h|%s|%an|%ad'`).
   - Whole lines found by position (the last line of a file, the last row of a table, the line before a closing `];`).
   - The last match of a pattern, not just the first (the newest route in a list).

   The anti-unifier now tries every rule that fits the first run until one fits all runs. Edits that only append after an anchor are compared on the appended text.
7. **Smaller fixes:**
   - Case parameters are re-keyed after the naming step renames them. Before, every renamed script failed verification with undefined parameters.
   - An Edit's echoed result is never a source of values (this gave `path3 is not defined`).
   - The inner value wins over a longer one that contains it (`1.2.1`, not `## 1.2.1`).
   - A read-only list of probes chained with `;` does not stop the run when one probe finds nothing (`.nothrow()`), as in the shell itself.
   - The sandbox drops tags on commits made after the run started. A clone has every later run's tags; a script reading `git tag` saw the next release.
8. **The harness no longer saves a single run when Reflex offers no repeat.** That script is checked only against itself and replays the run's values, which is how wrong scripts got saved in the live eval. The task now counts as not compiled.

## Consequences

- Replaying the 24 real runs end to end, 10 of the 11 mechanical tasks compile with zero AI holes, verify against both runs, and get their held-out run right. That holds on the Windows, macOS and Linux CI runners, all of which have PowerShell (the replay takes about 25 seconds). Before these fixes, the live eval got 1 of 6 right.
- Known gap, `release-version`: one run committed with a PowerShell here-string and `if ($?) { ... }`, which the PowerShell parser does not read. That step cannot be templated, and it counts as an unknown effect, so the verifier does not run it. The run built in bash checks a tag that the first release never had. The fix is here-strings and `$?` in the parser. The replay test lists the task as a known gap and still reports it.
- `fix-failing-test` is refused as judgment. It fixes a different bug each run, and a script that replays one fix would be wrong for the next bug. That is the honest answer.
- The live numbers in `docs/benchmarks.md` stay as measured until Aadharsh re-runs `pnpm eval --yes`. Nothing here is a live measurement.
