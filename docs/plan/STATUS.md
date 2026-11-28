# Reflex: Status

Last updated: 2026-11-28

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

Milestone order: M0 to M12 as in PLAN.md section 6. Nothing blocks the work.

## Current milestone

M0 to M4 are built and tested; CI passes on Windows, macOS and Linux. Next: M5 (repeat detection, alignment, anti-unification).

## Done

### M0 Foundation
- [x] F0.1 pnpm monorepo, TypeScript strict (erasable syntax only), Biome, Vitest + fast-check, coverage. `pnpm i && pnpm build && pnpm test` passes on Linux.
- [x] F0.2 CI matrix (ubuntu, macos, windows; Node 24): lint, typecheck, bundle freshness, manifest validation, tests with coverage, hook latency budget. Not yet run on GitHub (see open questions).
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

Coverage (lines): compiler 95.0%, verifier 96.3%, runtime 93.9%, store 95.3%, core 90.6%, llm 88.2%, capture 84.3% (its entry file is tested through the bundle in a child process, which v8 coverage does not see). The CLI is covered by end-to-end tests against the built bundle.

## Next (M5 plan)

1. Fingerprints per episode: action-kind sequence plus command skeletons (literals replaced by type tokens) as n-gram MinHash, plus intent similarity (lexical until M6 brings embeddings).
2. Cluster episodes; a cluster of 2 or more becomes a suggestion surfaced at Stop (`systemMessage`) and in `rfx suggestions`.
3. Needleman-Wunsch alignment over actions; anti-unification of aligned arguments into params, derived, env and judgment holes, verified against every episode in the cluster.
4. Branch inference where episodes diverge; consolidation against existing scripts.

## Assumptions made

- `rfx resume` with no argument resumes capture; with a run id it resumes that run (FEATURES.md uses the name for both).
- Commits use `Aadharsh21@users.noreply.github.com`. If GitHub does not link that address to the account, rewrite with the command in the open questions.
- The token baseline adapter (F1.6, P1) is deferred to M10, where savings are first measured.

## Risks

- First real session (Windows) confirmed hooks, journals and `rfx` on PATH, and showed Claude used the PowerShell tool; PowerShell support was added (ADR 0011). Next real check: save the same task again and paste `rfx show <session>` so the PowerShell tool's output shape is confirmed.
- Scripts in a user's repo do not type-check in their editor yet: the runtime ships no `.d.ts`. They run fine; editor types are planned with M7's runtime hardening.
- A task that started from uncommitted changes verifies as "inconclusive" (ADR 0009); the draft is kept for review.

## Open questions for Aadharsh

1. Commit email: is `Aadharsh21@users.noreply.github.com` right, or do you want your `ID+Aadharsh21@users.noreply.github.com` address? To switch later: `git rebase --root --exec 'git commit --amend --no-edit --reset-author'` after setting `git config user.email`.
