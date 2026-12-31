# Reflex: Status

Last updated: 2026-12-31

## Understanding (10 lines)

1. Reflex records Claude Code sessions through plugin hooks, locally and with secrets redacted.
2. Journals become episodes of normalized actions (shell, read, write, edit, search, MCP, web) with effect classes.
3. Repeated or saved episodes compile into readable TypeScript scripts against a small runtime SDK.
4. A verifier replays each script in a sandbox before it is trusted; external effects are never executed there.
5. `rfx <task>` inside Claude Code runs scripts through a prompt hook for zero model tokens.
6. Judgment calls become typed, budgeted AI holes through `claude -p` on Aadharsh's subscription.
7. Broken scripts heal by patching, then re-verifying against a regression suite.
8. A local dashboard and a landing page show measured savings; numbers come only from the eval harness.
9. Windows is first-class; installs are a folder copy with no native compilation.
10. Public repo, source-available under FSL-1.1-ALv2, every commit and file authored by Aadharsh Arunn.

Milestone order: M0 to M12 as in PLAN.md section 6, except that M10 (eval harness) now comes before M9 (dashboard), so the dashboard shows measured savings (ADR 0022). Nothing blocks the work.

## Current milestone

1.0.0 is released (tag `v1.0.0` on 2026-12-21, GitHub release on 2026-12-22). 1.0.1 (2026-12-22) is a fix release from a full audit and a new live eval. Notes: `docs/releases/v1.0.1.md`. M11 (landing page) is live at https://reflex-pi-jade.vercel.app, and pushes to main deploy it.

Plan as written before building M12:
1. Types: emit runtime and kit declarations with tsc, ship them with zod's declarations in the plugin, copy them next to each script library with a tsconfig that maps the imports. Prove with tsc on compiled, scaffolded, chained and built-in scripts.
2. README: what it is, measured numbers, install from the marketplace, quick start, how it works (diagram), where it does not help, commands, configuration, FAQ, author. Every command checked against the current Claude Code plugin docs.
3. Versions to 1.0.0 in every package.json, plugin.json and marketplace.json; changelog and release notes.

1.1.0 (published 2026-12-28) adds Node.js 22.18 support (ADR 0041), a privacy page and a plugin folder that passes the plugin directory's checks (ADR 0042). Aadharsh chose to drop the plugin's `bin/` folder, which stopped claude.ai and Cowork from installing Reflex. Notes: `docs/releases/v1.1.0.md`. 1.2.0 improves the first run (ADR 0043) and is published too. Notes: `docs/releases/v1.2.0.md`. 1.2.1 fixes two chores that could not be saved (ADR 0044). Notes: `docs/releases/v1.2.1.md`. 1.2.2 fixes what a live run of the translation key chore found (ADR 0045). Notes: `docs/releases/v1.2.2.md`. 1.2.3 saves tasks where a step relies on the folder an earlier one went to (ADR 0046) and keeps values in small programs from running as code (ADR 0047). Notes: `docs/releases/v1.2.3.md`. 1.2.4 keeps JSON files valid when a `sed` task gets a text with quotes. Notes: `docs/releases/v1.2.4.md`.

## Done

### M0 Foundation
- [x] F0.1 pnpm monorepo, TypeScript strict (erasable syntax only), Biome, Vitest + fast-check, coverage. `pnpm i && pnpm build && pnpm test` passes on Linux.
- [x] F0.2 CI matrix (ubuntu, macos, windows; Node 24): lint, typecheck, bundle freshness, manifest validation, tests with coverage, hook latency budget. Runs on GitHub on every push; green on all three OSes at `5f6f4d7` (2026-12-03, the M10 harness). The red runs before it on 2026-12-02 were real Windows bugs, each fixed in a later commit (repo paths spelled differently on Windows, folders on another drive, `sync` picking up Git for Windows' system `pull.rebase`), plus one lint failure.
- [x] F0.3 `rfx --version`, `rfx --help`, global `--json`.

### M1 Capture
- [x] F1.1 Plugin with exec-form hooks for six events; hook bundle is 11 KB with only `node:` imports; in-process p95 about 8 ms (ADR 0006). `claude plugin validate` passes.
- [x] F1.2 Redaction: 23 fake-secret cases (GitHub, OpenAI, Anthropic, AWS, Stripe, Slack, Google, npm, JWT, auth headers, URL passwords, env assignments, quoted secrets, private keys, high entropy) all redacted; 31 normal code and log lines untouched; secret-named env var values and `.env` files handled.
- [x] F1.3 Recursion guard: `REFLEX_INTERNAL=1` makes the hook exit before reading input (tested on the real bundle).
- [x] F1.4 `rfx sessions`, `show`, `pause`, `resume`, `forget`, `.reflexignore` (paths and whole repo).
- [x] F1.5 `rfx doctor` with pass/warn/fail and a fix for: Node, Claude Code, plugin enabled, hooks (fires a real test event), Git Bash or bash, REFLEX_HOME, daemon, `claude -p` (only with `--live`, since it costs a call).
- [x] F1.6 Token baseline adapter: episode baselines are read from Claude Code's transcript at ingest (ADR 0026).

### M2 IR and episodes
- [x] F2.1 Idempotent ingestion into `node:sqlite` (partial last lines left for later).
- [x] F2.2 Segmentation: 95.1% of labeled boundaries on 20 sessions (ADR 0004).
- [x] F2.3 Normalization: repo-relative POSIX paths (Windows drive letters handled), own Bash parser with round-trip tests (37 real-world commands plus 2,000 generated cases), edits as hunks with base hashes, MCP and web as generic actions.
- [x] F2.4 Effect classification: 201-command table test; `git push`, `npm publish`, `gh pr create`, `curl -X POST` are external.
- [x] F2.5 Pruning: 100% precision, zero useful steps removed, on 10 labeled episodes.

### M3 Runtime and manual scripts
- [x] F3.1 Runtime SDK: `defineReflex`, `sh` (lazy, quoted, Git Bash on Windows), `fs`, `http`, `hole` (stub with cassette replay), `step`, `step.external`, `git`, `env`, `log`, `assert`, `abort`; modes live, dry-run, verify, record. The ARCHITECTURE.md example runs in all four against a fixture repo with a local bare remote; dry run performs zero writes.
- [x] F3.2 Effect policy (ADR 0005); undeclared `git push` blocked even with `--yes`.
- [x] F3.3 Run journal and `rfx resume <run-id>`: a run killed mid-step resumes without repeating finished steps (end-to-end test with SIGKILL).
- [x] F3.4 `rfx new`, `run`, `list`, `edit`, `rm`, plus `rfx runs`.

### M4 Compiler v1 (single episode)
- [x] F4.1 `rfx save [episode]` and `/reflex:save [name]` (plugin skill). Literal-to-source substitution plus one optional `claude -p` naming call whose proposals are checked (ADR 0008, 0010). 5 of 5 fixture tasks recorded once produce verified scripts with the expected params (bar: 4 of 5).
- [x] F4.2 Deterministic synthesis: named steps, Claude's step descriptions as comments, typed zod params with descriptions, `step.external` for anything external, helpers only when used. Generated scripts pass `tsc` strict and `biome lint` in tests. The optional Claude readability pass is not built (see ADR 0010).
- [x] F4.3 Verifier v1: shared-clone sandbox with its own refs and dead remotes (ADR 0009), literal replay as the reference, offline replay of external, unknown and network commands and holes, effect-trace plus full file comparison. Wrong command, wrong file, wrong contents and missing step are all rejected; 0 external effects executed, checked against a local bare remote.
- [x] Windows: tasks Claude runs through its PowerShell tool compile to `ps` steps and verify (ADR 0011).
- [x] F4.4 Refusal: open-ended code review, tasks with MCP or web tools, and hole-heavy tasks get a one-line reason.

### M5 Compiler v2 (repeats)
- [x] F5.1 Repeat detection: MinHash over action skeletons plus lexical intent, union-find clusters (ADR 0012). Seeded dataset: 100% precision, 96.3% recall on tuning seeds; 100% and 93.7% on held-out seeds.
- [x] F5.2 Needleman-Wunsch alignment and token-level anti-unification into params, env, transforms, derived values and judgment holes; property test with 1,000 cases; the cluster script is verified against every episode (`verifyAll`).
- [x] F5.3 Branch inference: a fixture that runs `npm install` only when `package.json` changed compiles into `if (gitLog.stdout.includes('package.json'))` and verifies 2/2. The deciding read is put back even if it was pruned; `hole.judge` is the fallback. The verifier trace now compares only state changes (ADR 0013).
- [x] F5.4 Consolidation: a near-duplicate of an existing script gives a merge proposal; `--merge` verifies the combined script against old and new episodes (3/3 in the e2e test) and keeps the old version in `versions/` (ADR 0014).
- [x] F5.5 Suggestions UX: shown once through a Stop hook `systemMessage`, `rfx accept <id>`, `rfx dismiss <id>` (permanent); background refresh at most once a minute (ADR 0014).
- [x] Fix: scripts no longer crash with EPIPE when a command exits without reading stdin (test failed before the fix).
- [x] Fix: several `rfx` processes at once (the background refresh plus a command in a terminal) no longer fail with "database is locked" or "table already exists"; migrations run under a write lock (test with 8 parallel processes failed before the fix).

### Extra: history import (Aadharsh's request)
- [x] `rfx import` and `/reflex:import` read past Claude Code transcripts on this machine through the same capture path, so repeats from before install become suggestions (ADR 0015). End-to-end: two past sessions give one suggestion that verifies 2/2; a second import skips both.

### M6 Router
- [x] F6.1 Prefix interception: `rfx <task>` in Claude Code runs the script from the prompt hook and blocks the prompt (`decision: block` plus `suppressOriginalPrompt`), so the model is not called (ADR 0017). Runs start in the background and report within 20 s.
- [x] F6.2 Slash path: `/reflex:run <task>` through the `UserPromptExpansion` hook, with a one-command skill fallback (needs a live check).
- [x] F6.3 Matching: BM25 plus recorded-prompt phrase fit with rank fusion, no embeddings (ADR 0016). 209 labeled prompts: 137 runs, 0 wrong; every prompt not run got a candidate list with the right script.
- [x] F6.4 Fast routing with no daemon: hook in-process p95 27 ms with 100 scripts (budget 150 ms, enforced by `pnpm bench:hooks`).
- [x] F6.5 Parameters: flags, enum options, alignment with recorded prompts, shapes; 95%+ correct on labeled prompts, the rest say what is missing. A `claude -p` fill (only in `rfx`) is accepted only for values present in the prompt, and cached.
- [x] F6.6 Nudge: a one-sentence `additionalContext` hint for clear matches without the prefix, never below the run bar. The token saving needs a live measurement.
- [x] F6.7 External preview: the run holds at the first external effect and shows it; `rfx yes` resumes without repeating steps, `rfx no` stops.
- [x] Also: `rfx <task>` in a terminal routes too; `rfx index` refreshes script cards.

### M7 AI holes, healing, learning
- [x] F7.1 Hole types: `write`, `choose`, `judge`, `extract`, `fix` send typed requests (zod schema turned into JSON Schema inside the runtime); answers outside the options or the schema fail the run. Tests with a fake backend, plus an end-to-end run through a stand-in `claude` (`test/fixtures/fake-claude.mjs`).
- [x] F7.2 Backend (`llm/src/holes.ts`): one `claude -p` call per hole with `--json-schema`, input wrapped as data, recursion guard, cache by script version and inputs, 2 retries with backoff on transient errors only, $0.05 per hole and $0.50 per run (`REFLEX_HOLE_BUDGET_USD`). Each run shows what every hole cost.
- [x] F7.1/F7.2 live: `rfx doctor --holes` on Windows (Claude Code 2.1.334): all five hole types answered correctly for $0.0013 in total, about 1,120 tokens of fixed overhead per call (ADR 0018). Windows lookup now also checks `~/.local/bin` and `where.exe`.
- [x] F7.3 Healing (ADR 0019): failures classified (transient retried, precondition explained, drift and logic repaired); one capped sonnet repair returning the whole script; static checks; the regression suite must still verify; the failed run is resumed and the old version restored if it still fails; `rfx rollback`. Tested end to end with a stand-in `claude` (repair kept, renamed script rejected, regression break rejected, failed repair rolled back, precondition left alone).
- [x] F7.3 live: `pnpm eval:heal -- --yes` on Windows healed 5/5 injected-drift cases (target 70%) after the repair was shown the working tree; the first run was 3/5 (ADR 0019).
- [x] F7.4 Hole learning (ADR 0020): `choose` and `judge` holes that give the same decision 5 times from 3+ different inputs are folded into a constant (no call, "learned, no tokens"), rechecked every 20th use and unlearned on a different answer. End-to-end: the 6th run of a fixture costs nothing.
- [x] F7.5 `rfx tweak <name> <change...>` (ADR 0020): one capped call, static checks, the recorded runs must still do everything they did (new `extends` comparison in the verifier, additions listed), saved as a new version with a diff; widening effects needs `--yes`.

### M8 Chaining, triggers, suggestions
- [x] F8.1 Chains (ADR 0021): `rfx chain <name> <scripts...>` makes a script that calls each in order, wiring outputs to parameters by name; scripts declare `output` (zod) and the runtime checks it. A 3-step chain runs end to end; a number-for-string mismatch is caught when the chain is made. External steps hold the whole chain.
- [x] F8.2 Triggers (ADR 0021): `rfx on git:<hook>|file:<glob>|schedule:<cron>|claude:stop run <script>`, `rfx off`, `rfx triggers`, `rfx watch`. Each type fires a script in a test; an unattended `git push` is held (remote unchanged), listed by `rfx triggers`, and mentioned once at the next Stop.
- [x] F8.3 Next-step suggestions (ADR 0021): "You usually run B next" after a run when B followed A at least 3 of A's last 20 runs and at least half; `rfx dismiss-next`. Seeded-history test and an end-to-end test.

### Extra: built-in script library (Aadharsh's request, ADR 0022)
- [x] 16 built-ins ship in the plugin: `check`, `format`, `commit`, `pr`, `sync`, `clean-branches`, `standup`, `changelog`, `release`, `ci-failure`, `rename-symbol`, `env-check`, `log-summary`, `csv-profile`, `dedupe-files`, `organize`. 14 never call a model; `commit` and `pr` make one haiku call on a compressed diff, and skip it when the answer is deterministic.
- [x] Read-only built-in scope after project and global; `rfx builtins [on|off] [name]`, `rfx eject <name>`; tweaks eject first, healing never edits a built-in.
- [x] Pure helper kit (`@aadharsh21/reflex/kit`, 118 tests including property tests): project detection across 10 ecosystems, Conventional Commits and changelog dialects, semver, in-place version edits, diff summaries, failure extraction for 15 tools, case-preserving renames, Drain, streaming CSV sketches.
- [x] Runtime API 1.1.0: `fs.stat`, `fs.list`, `fs.move`, `env.invokedFrom`, `examples` and `requires` on scripts.
- [x] Router: built-ins in their own index with a strict phrase match (run at 0.8, no definition questions, user scripts win). 58 labeled requests: 79% run, 8 more offered for a one-word `rfx yes`, 0 wrong. Held-out 25: 5 run, 12 offered, 0 wrong. Earlier user-library results unchanged.
- [x] Each built-in tested on fixture repositories (37 tests), plus end-to-end through the bundles (hook blocks and holds before a push, `rfx yes`, shadowing, eject, off, requirements).
- [x] Hook latency with 100 user scripts and the built-ins: in-process p95 about 32 ms (budget 150).

### Extra: context scripts (Aadharsh's request, ADR 0025)
- [x] `context`, `repo-map`, `catch-up`, `affected-tests` built in (20 built-ins now); none calls a model.
- [x] Synchronous SessionStart hook hands Claude the saved snapshot (only after `rfx run context` has run once in the repo), reads HEAD without spawning git (about 3 ms), and refreshes the snapshot in the background when the repo moved on.
- [x] Kit 1.1.0: languages, symbol extraction for 8 language families, PageRank repo maps, import graphs (relative, tsconfig paths, workspaces, Python, Go), dependency diffs for 5 manifest kinds. New code coverage 90 to 100%.
- [x] Router: 70 labeled built-in requests, 80% run, 9 offered, 0 wrong; held-out 31, 0 wrong.
- [ ] Try the session snapshot live in Claude Code on Windows; measure tokens saved at session start with the eval harness.

Coverage (lines): kit 94.5%, router 100%, compiler 95.0%, verifier 94.8%, runtime 88.9%, store 83.3%, core 91.6%, llm 91.7%, capture 76.7% (its entry file runs through the bundle in a child process, which v8 coverage does not see). The CLI is covered by end-to-end tests against the built bundle.

### M9 Dashboard (ADR 0026)
- [x] Savings data: token baselines per task from Claude Code transcripts (subagents included, de-duplicated by message), priced from a pinned table (API prices as of 2026-12-03). Savings per run = median baseline of the script's source tasks minus what its AI holes spent; unmeasured scripts say so.
- [x] F9.1 `rfx ui`: `node:http` on 127.0.0.1, random port, per-launch key traded for a port-named HttpOnly cookie, Host check, Origin plus header key for writes, strict CSP, no traversal. 8 security tests plus an end-to-end test through the bundle.
- [x] F9.2 Pages: Overview, Library (sortable, filter, inline detail), Runs and Run detail (step waterfall, ops, holes, errors), AI steps, Suggestions (dismiss with optimistic update; accept as a copyable command), Settings (recording, built-ins, triggers, data size). Seeded-database tests for empty, normal and worst-case data (64-character names, 12.9B tokens, 1,250 runs, a script never run). axe: 0 violations on all views, light and dark. Checked at 1360 and 390 px.
- [x] F9.3 Motion: one authored moment (the collapse bar), press feedback, 150 to 250 ms state transitions, reduced motion honored. Hallmark sloplint 0 FAIL.
- [x] Restyled to match the landing page (ADR 0038): black, warm white and one orange, Mona Sans, savings on one orange block, black by default with a light theme. Fixed the picked option of segmented controls never being highlighted.
- [ ] Open it on Windows with real sessions and look at the numbers with Aadharsh.

### M10 Eval harness (in progress, ADR 0023)
- [x] F10.1 12 tasks with fixture repos built in code, prompts, two recording variants, a held-out variant and automatic checks; a test proves every check fails before the work and passes after it. One judgment task on purpose.
- [x] F10.2 harness: recordings through `claude -p --output-format json` with the plugin, compile with `rfx suggest`/`accept` (or `save`), held-out through `rfx <prompt>`, every Reflex model call metered, resumable at a usage limit, plan and estimate printed first; `pnpm eval`, `pnpm eval --yes`, `pnpm eval:report`. 20 tests, including an end-to-end run with a stand-in for claude that resumes after a simulated limit.
- [x] F10.3 report: two medians (tasks Reflex did; all tasks with misses as 0%), totals, pay-back runs, "where Reflex does not help"; chart as SVG.
- [x] Four compiler gaps and two Windows line-ending bugs found by the harness, fixed with tests (ADR 0024). Offline: 8 of 11 everyday tasks compile, and all 8 replay right (one after a yes for a `perl -pi` step); the judgment task is refused. The end-to-end harness test passes on Windows, macOS and Linux CI.
- [x] First live run (Windows, Claude Code 2.1.334, 2026-12-03): 1 of 6 compiled tasks right on held-out, 6 not compiled; capture p95 3.27 ms, routing p95 83 ms. Real runs take different steps each time, which the stand-in never did.
- [x] Its 24 runs are fixtures (`packages/compiler/test/fixtures/live-eval`) and an end-to-end replay test (`eval/test/live-replay.test.ts`). Fixes from them, with tests (ADR 0027), include a safety fix: recorded `cd "<repo>" &&` prefixes made the verifier's reference replay run in the real repo; now stripped, and the verifier refuses any command naming the real repo. Replay result on Windows, macOS and Linux CI: 10 of 11 mechanical tasks compile with zero AI holes, verify against both runs and get the held-out run right. Known gap: release-version (one run committed with a PowerShell here-string, which the parser does not read yet). fix-failing-test is refused as judgment. The harness no longer saves a single run when no repeat is offered.
- [x] Second live run (2026-12-04): 6 compiled, 5 of 6 right on held-out. It exposed a verifier hole (a run whose PowerShell step could not run in the sandbox made "same result" trivially true; such a run is now inconclusive), lost Grep output, and new paths Claude takes (Grep/Glob, escaped sed values, PowerShell here-strings and `foreach` scripts, anchors left by the previous run, a keep-and-add Write). Fixed with tests (ADR 0028); runtime API 1.2.0 adds `fs.grep`. The eval now keeps its recordings, and `pnpm eval:fixtures` turns them into a fixture set.
- [x] Full suite on Aadharsh's laptop (2026-12-06): 890 of 904 passed; all 14 failures had one cause. The eval tests, the e2e tests and the offline stand-in for Claude ran a bare `bash`, which is not on PATH in a default Git for Windows install (CI's Windows runner has it, so CI never saw it). They now find Git Bash the way replay does (`findBash`), and the stand-in uses `findPowerShell`. Reproduced here with a PATH that has no bash: 11 failures before, none after.
- [x] Second laptop run (2026-12-06): the Bash fix worked, and real PowerShell found a compiler bug the Linux shim hid. A value spliced into a quoted PowerShell message became several arguments (ADR 0030), fixed with tests. The same run had 120 timeouts; the laptop ran 3 to 8 times slower than in the first run (even pure-CPU tests), so they need a rerun on a quiet, plugged-in machine before they count.
- [x] Third laptop run (2026-12-06, plugged in): all 906 tests pass on real Windows PowerShell in 410 s, including the offline replay of both live recording sets. The earlier timeouts were the machine, not the code.
- [x] Live eval on Windows (2026-12-06): 7 of 11 mechanical tasks compiled, 7/7 held-out runs right, median token reduction 100% where Reflex did the task (`docs/benchmarks.md`). The four misses are fixed per ADR 0031 and pass offline; the recordings are fixture set `live-eval-3`.
- [x] Windows test run after ADR 0031 (2026-12-06): 937/937, including the offline replay of `live-eval-3` with real PowerShell (docs-version included).
- [x] Live eval on Windows after ADR 0031 (2026-12-06): 10 of 11 mechanical tasks compiled, 10/10 held-out runs right, all with zero model tokens; whole suite 137,340 tokens with Reflex vs 966,797 with Claude alone (`docs/benchmarks.md`). The miss (rename-function) was a dropped `cd src &&`: the hook's cwd is the folder after the command, and a relative cd target was resolved against the process's folder. Fixed with a test; recordings are fixture set `live-eval-4`.
- [x] Third Windows live eval (2026-12-06): 10/11 compiled again, 10/10 right, all zero-token; rename-function now compiles. The miss moved to sql-migration: Claude listed the files with a `for` loop, which was classified `unknown`, so verification could only replay it (inconclusive). Loops and branches are now classified by their body; recordings are fixture set `live-eval-5`.
- [x] Fixed (2026-12-10): a script built from one run could read a file only that run had (sql-migration's run 2 read `0002_add_email.sql` to find the word COLUMN). Words every run wrote the same way, that some run never saw in any output, now stay literal (`ownWords`); tests cover it on every live-eval set. Offline replay of all five sets passes.
- [ ] Next live eval to confirm 11/11.
- [x] CI trimmed to fit the free Actions allowance (ADR 0029): Linux and Windows on every push, macOS weekly or by hand; docs-only changes skip CI. GitHub stopped CI on 2026-12-05 when the month's allowance ran out; it has run again since the repository went public on 2026-12-14.

## M10 plan (as written before building)

Aadharsh is on the Claude Pro plan, so the live run is sized to fit: 12 tasks, 2 recorded Claude Code runs each (24 `claude -p` sessions), plus small naming calls and any holes. He runs it on Windows; it stops cleanly at a usage limit and resumes.

1. `eval/tasks`: 12 recurring tasks, each with a fixture repo built in code (local bare remote, no network), a prompt template, two recording variants, one held-out variant, and an automatic success check. One task (fixing a failing test) is judgment work on purpose, for the "where Reflex does not help" section.
2. `eval/harness` (TypeScript, run directly with Node 24): per task, two `claude -p --output-format json --plugin-dir packages/plugin` runs in the task's repo (usage and `total_cost_usd` from the JSON), then `rfx suggest` + `rfx accept` (or `rfx save` when the two runs differ), then the held-out prompt through `rfx <task>`, then the check. Every model call Reflex makes goes through a metering wrapper (`REFLEX_CLAUDE_BIN`), so compile, parameter fills and holes are all counted.
3. Baseline for the held-out variant: the median of the task's two recorded runs (same task, other parameters). `--fresh-baseline` adds a third live run on the held-out prompt; it is off by default to save his Pro usage. benchmarks.md says which one was used.
4. Isolation: separate `REFLEX_HOME`, `--setting-sources project,local`, `--strict-mcp-config`, `--no-session-persistence` (eval runs stay out of his history and `rfx import`), built-ins off during recording, `--max-budget-usd` per run.
5. `pnpm eval` prints the plan and estimate; `pnpm eval --yes` runs; `pnpm eval:report` rewrites `docs/benchmarks.md` and its SVG charts from `eval/results/latest.json`. Hook latency comes from `bench:hooks`, healing from `eval:heal` results.
6. Tested offline end to end with a stand-in `claude` that does each task's scripted steps and sends the real plugin hooks.

### M12 Polish and v1.0 (in progress)
- [x] F12.1 README: install, quick start (first script in under 10 minutes), how it works with a diagram, measured numbers, where it does not help, commands, configuration, FAQ, author. Marketplace commands checked against the Claude Code plugin docs (2026-12-10). Demo GIF recorded from a real session on Windows (2026-12-22, Claude Code 2.1.353).
- [x] Editor types (ADR 0032): `packages/plugin/types` built by `pnpm build`; `rfx new/save/accept/eject/chain` copy them next to the library with a tsconfig. tsc passes on a compiled-style script, the `rfx new` template, a chain and all 20 built-ins, and reports a wrong property.
- [x] Versions 1.0.0 (all package.json, plugin.json, marketplace.json); CHANGELOG 1.0.0; release notes in `docs/releases/v1.0.0.md`.
- [x] F12.2 Windows checks: installed from the marketplace and all five checks below passed (2026-12-21).
- [x] F12.3 Tag `v1.0.0` (2026-12-21) and GitHub release (2026-12-22).
- [x] Demo GIF for the README (`docs/demo.gif`), recorded from a real session on Windows on 2026-12-22. Waits are sped up where marked; the home folder and Claude Code's account notices are hidden.

### 1.0.1 audit fixes (2026-12-22)
- [x] Effect classification: `find -delete/-exec`, `fd -x`, `awk` and `sed` writes, `sort -o`, `yq -i`, `git --output` and others were reads, so `--dry-run` would have run them. Table tests added.
- [x] Redaction: 7 more kinds of secret, with normal-text cases.
- [x] HEAD capture follows worktrees and packed refs.
- [x] "The same with X" is a repeat; scripts are safe to run twice; several `rfx` lines say which ran (ADR 0033).
- [x] A launcher that follows plugin updates, for terminals and git hooks (ADR 0034).
- [x] Windows CI: the runs on 2026-12-14 and 2026-12-21 failed on timeouts only (30 s test, 10 s hook). Limits on Windows are now 90 s and 60 s. The bundle check now covers `packages/plugin/types`.
- [x] Full suite on Linux: 1,045 passed, 4 skipped. Hook routing p95 29 ms with 100 scripts.
- [x] Compiled scripts leave Claude's attribution out of commit messages (ADR 0035). Full suite on Linux with PowerShell 7.5: 1,078 passed, none skipped.
- [x] `rename-function` gap from the sixth live eval: file names every run used stay in the script (ADR 0040). Offline replay of the recordings compiles 11 of 11; the live figure is still 10 of 11.
- [x] Merged with CI green on Linux and Windows. Released as `v1.0.1` (2026-12-22).

### First run (Aadharsh's request, 2026-12-24, ADR 0043)
- [x] A fresh install offers `rfx import`, up to three times, and reads nothing before the user types it. Seen in the terminal UI of Claude Code 2.1.358. The VS Code extension does not show SessionStart messages, so there the offer appears in `rfx doctor` only.
- [x] An import that finds nothing shows the built-in `standup` (as a dry run) and built-ins that fit the folder. A long import goes on in the background.
- [x] A task that can't be saved gets the blocking step and a fix. A single run is offered only after it verified in the sandbox.

### Two chores that could not be saved (Aadharsh's request, 2026-12-30, ADR 0044)
- [x] Translation keys and docs redirects: 22 ways Claude may do them were recorded offline with made-up repositories. All save, and give the right result on a value they had not seen.
- [ ] Not checked with live Claude Code sessions.

### M11 Landing page (ADR 0037)
- [x] F11.1 `apps/site`: Vite, React, GSAP ScrollTrigger and Lenis, prerendered. Redesigned on 2026-12-22 in orange and black, phone first, after Aadharsh's feedback. Numbers are read from `docs/benchmarks.md` and the hero art from the live-eval-5 recordings at build time. Lighthouse on the local build: 100 in all four categories on mobile and desktop. Checked at 320, 390, 430, 768, 1024, 1440 and 1920 px, reduced motion, no JavaScript and 150% text.
- [x] F11.2 Deploy: Vercel, https://reflex-pi-jade.vercel.app (Aadharsh chose the free address, 2026-12-22). A custom domain can be added later.
- [x] Demo recording: a real release done twice by Claude Code and once by Reflex, on Windows.

## Windows checks for v1.0.0 (Aadharsh)

1. `claude plugin marketplace add Aadharsh21/reflex`, `claude plugin install reflex@reflex`, restart Claude Code, then `rfx doctor` in the prompt: all pass.
2. In a scratch repo, do one chore twice, `rfx suggest`, `rfx accept <id>`, then `rfx <task>` with a new value: runs with no model turn.
3. Open `.reflex/scripts/<name>/script.ts` in VS Code: no red squiggles on the imports, hover shows types for `sh`, `step`, `params`. Rename a param use to a wrong name and see it flagged.
4. `rfx eject commit`, open it in VS Code: types resolve (its `node:` imports need `@types/node` in that repo).
5. Terminal PATH: add the plugin's `bin` folder (`installPath` in `~/.claude/plugins/installed_plugins.json`) and run `rfx --version` in PowerShell: 1.0.0.

## Next

- Aadharsh: merge the 1.2.4 pull request and publish the GitHub releases `v1.2.3` and `v1.2.4`. Submit `packages/plugin` to the plugin directory. Update the plugin on your own machine, then run `rfx doctor --terminal`.
- Work out a path inside the folder a step runs in (`faq.md` from `docs/faq.md`), so such a script does not ask for it.
- A typed value that ends in a backslash loses it on the way through Git Bash to `node -e`.
- Live eval on Windows to confirm 11/11 (about 24 Claude sessions).
- Pull request descriptions in compiled scripts still copy a "Generated with Claude Code" footer if the recorded run had one (ADR 0035 covers commits only).
- The Stop hook mentions a repeat one turn late: the search runs in the background after the second run ends, at most once a minute.
- `rfx watch` can leave a file change waiting while a script is still running.
- `verifyAndPromote` numbers versions by counting files, so a deleted old version could lead to an overwrite.

## Assumptions made

- `rfx resume` with no argument resumes capture; with a run id it resumes that run (FEATURES.md uses the name for both).
- Commits use `Aadharsh21@users.noreply.github.com` (decided 2026-12-03). GitHub links it to the Aadharsh21 account (the commits API shows him as the author), so no history rewrite is needed.
- The token baseline adapter (F1.6, P1) is deferred to M10, where savings are first measured. The eval uses `claude -p` JSON usage instead (ARCHITECTURE.md 5.3 option 1), so the transcript adapter is only needed for the dashboard's real-usage savings (M9).
- Eval baseline: the median of each task's two recorded runs, not a third fresh run, to fit the Pro plan (ADR 0023). `--fresh-baseline` measures the other way.

## Risks

- Real Windows sessions confirmed hooks, `rfx` on PATH, PowerShell capture and a verified saved script (ADR 0011). Next real check: do one task twice in Claude Code and confirm the end-of-turn suggestion and `rfx accept` on Windows. CI passes on all three OSes at the latest commit (see F0.2).
- M6 live check passed on Windows (Claude Code 2.1.332, 2026-11-28): `rfx bump the minor version` was blocked by the hook, ran `bump-version-npm` in 0.6 to 0.7 s and showed the result with no model turn. Claude Code labels it "UserPromptSubmit operation blocked by hook"; that prefix is Claude Code's and cannot be changed. `/reflex:run <task>` was blocked by the expansion hook too, and `/cost` stayed at 0 input and 0 output tokens ($0.0000) across four routed prompts. Both M6 live checks for zero tokens passed. Still to measure: how many tokens a nudged prompt saves (M10 eval).
- Built-ins have not been run live yet; `rfx commit` and `rfx pr` need a live check of their AI call, and `ci-failure` of real `gh` output on Windows.
- Built-in routing prefers asking to guessing on phrasing it has not seen (20% run on the held-out set, 68% with the one-word offer); more examples from real use will raise it.
- Editor types (ADR 0032) are tested with tsc on Linux; checked in VS Code on Windows on 2026-12-21.
- A task that started from uncommitted changes verifies as "inconclusive" (ADR 0009); the draft is kept for review.

- A script whose recorded run did everything in one shell line (`sed ... && git commit`) has no already-done guard (ADR 0033).

## Open questions for Aadharsh

- Does Anthropic's plugin directory allow `rfx import`, which reads past sessions? If not, set `OFFER_IMPORT` to `false` in `packages/capture/src/offer.ts` to take the offer out of a build. The command itself is separate.

Nothing else right now. (Commit email settled on 2026-12-03, see Assumptions.)
