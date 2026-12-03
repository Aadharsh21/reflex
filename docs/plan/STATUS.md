# Reflex: Status

Last updated: 2026-12-03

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
10. Private repo, UNLICENSED, every commit and file authored by Aadharsh Arunn.

Milestone order: M0 to M12 as in PLAN.md section 6, except that M10 (eval harness) now comes before M9 (dashboard), so the dashboard shows measured savings (ADR 0022). Nothing blocks the work.

## Current milestone

M0 to M8 are built and tested, plus a built-in library of 16 scripts (ADR 0022). Next: M10 (eval harness), then M9 (dashboard).

## Done

### M0 Foundation
- [x] F0.1 pnpm monorepo, TypeScript strict (erasable syntax only), Biome, Vitest + fast-check, coverage. `pnpm i && pnpm build && pnpm test` passes on Linux.
- [x] F0.2 CI matrix (ubuntu, macos, windows; Node 24): lint, typecheck, bundle freshness, manifest validation, tests with coverage, hook latency budget. Runs on GitHub on every push; green on all three OSes at `ba8d75c` (2026-12-03, the end of M8 and the built-in library). The red runs before it on 2026-12-02 were real Windows bugs, each fixed in a later commit (repo paths spelled differently on Windows, folders on another drive, `sync` picking up Git for Windows' system `pull.rebase`), plus one lint failure.
- [x] F0.3 `rfx --version`, `rfx --help`, global `--json`.

### M1 Capture
- [x] F1.1 Plugin with exec-form hooks for six events; hook bundle is 11 KB with only `node:` imports; in-process p95 about 8 ms (ADR 0006). `claude plugin validate` passes.
- [x] F1.2 Redaction: 23 fake-secret cases (GitHub, OpenAI, Anthropic, AWS, Stripe, Slack, Google, npm, JWT, auth headers, URL passwords, env assignments, quoted secrets, private keys, high entropy) all redacted; 31 normal code and log lines untouched; secret-named env var values and `.env` files handled.
- [x] F1.3 Recursion guard: `REFLEX_INTERNAL=1` makes the hook exit before reading input (tested on the real bundle).
- [x] F1.4 `rfx sessions`, `show`, `pause`, `resume`, `forget`, `.reflexignore` (paths and whole repo).
- [x] F1.5 `rfx doctor` with pass/warn/fail and a fix for: Node, Claude Code, plugin enabled, hooks (fires a real test event), Git Bash or bash, REFLEX_HOME, daemon, `claude -p` (only with `--live`, since it costs a call).
- [ ] F1.6 Token baseline adapter (P1): episodes carry an `estimated` baseline placeholder; transcript adapter moves to M10 where it is first needed.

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

Coverage (lines): kit 94.5%, router 100%, compiler 95.0%, verifier 94.8%, runtime 88.9%, store 83.3%, core 91.6%, llm 91.7%, capture 76.7% (its entry file runs through the bundle in a child process, which v8 coverage does not see). The CLI is covered by end-to-end tests against the built bundle.

## Next (M10 plan, before M9)

1. Re-read the M10 sections of PLAN.md, ARCHITECTURE.md and FEATURES.md and write the plan here.
2. Measure token use of a fresh Claude Code run against the script run for the same task (transcript usage and OTel), starting with the built-ins (commit, check, ci-failure, log-summary, csv-profile), and write `docs/benchmarks.md` from the harness only.
3. Then M9: install and use Emil Kowalski's design skills before building UI (AGENT.md section 6), and propose the palette with a swatch.

## Assumptions made

- `rfx resume` with no argument resumes capture; with a run id it resumes that run (FEATURES.md uses the name for both).
- Commits use `Aadharsh21@users.noreply.github.com` (decided 2026-12-03). GitHub links it to the Aadharsh21 account (the commits API shows him as the author), so no history rewrite is needed.
- The token baseline adapter (F1.6, P1) is deferred to M10, where savings are first measured.

## Risks

- Real Windows sessions confirmed hooks, `rfx` on PATH, PowerShell capture and a verified saved script (ADR 0011). Next real check: do one task twice in Claude Code and confirm the end-of-turn suggestion and `rfx accept` on Windows. CI passes on all three OSes at the latest commit (see F0.2).
- M6 live check passed on Windows (Claude Code 2.1.332, 2026-11-28): `rfx bump the minor version` was blocked by the hook, ran `bump-version-npm` in 0.6 to 0.7 s and showed the result with no model turn. Claude Code labels it "UserPromptSubmit operation blocked by hook"; that prefix is Claude Code's and cannot be changed. `/reflex:run <task>` was blocked by the expansion hook too, and `/cost` stayed at 0 input and 0 output tokens ($0.0000) across four routed prompts. Both M6 live checks for zero tokens passed. Still to measure: how many tokens a nudged prompt saves (M10 eval).
- Built-ins have not been run live yet; `rfx commit` and `rfx pr` need a live check of their AI call, and `ci-failure` of real `gh` output on Windows.
- Built-in routing prefers asking to guessing on phrasing it has not seen (20% run on the held-out set, 68% with the one-word offer); more examples from real use will raise it.
- Scripts in a user's repo do not type-check in their editor yet: the runtime ships no `.d.ts`. They run fine; editor types are planned with M7's runtime hardening.
- A task that started from uncommitted changes verifies as "inconclusive" (ADR 0009); the draft is kept for review.

## Open questions for Aadharsh

None right now. (Commit email settled on 2026-12-03, see Assumptions.)
