# Reflex: Features and Acceptance Criteria

Each feature lists what "done" means. Tick them off in `STATUS.md`. You may add features; if you cut or change one, write an ADR saying why.

Priority: **P0** = v1 cannot ship without it. **P1** = should ship in v1. **P2** = nice to have.

---

## M0 Foundation

### F0.1 Monorepo and tooling (P0)
- pnpm workspaces with the package layout in ARCHITECTURE.md section 2.
- TypeScript strict, ESM, shared `tsconfig.base.json`.
- Lint and format (Biome, or ESLint plus Prettier), Vitest, coverage reporting.
- Every `package.json` has `"author": "Aadharsh Arunn"`, `"private": true`, `"license": "UNLICENSED"`.
- **Done when:** `pnpm i && pnpm build && pnpm test` passes on a clean clone on Windows, macOS and Linux.

### F0.2 CI (P0)
- GitHub Actions matrix: `windows-latest`, `macos-latest`, `ubuntu-latest`, Node 24, plus Node 22.18 (ADR 0041).
- Jobs: lint, typecheck, test, build, plugin validate (`claude plugin validate` if the CLI is available in CI, otherwise a schema check of `plugin.json`).
- **Done when:** a PR shows all checks green on all three OSes.

### F0.3 CLI skeleton (P0)
- `rfx --version`, `rfx --help`, global `--json` output flag for scripting.
- **Done when:** `rfx --version` prints the version on all OSes.

---

## M1 Capture

### F1.1 Plugin hooks (P0)
- Plugin at `packages/plugin` with `.claude-plugin/plugin.json` (name `reflex`, author Aadharsh Arunn) and `hooks/hooks.json` registering the events in ARCHITECTURE.md section 5.1, in exec form.
- Hook entrypoint bundled into one dependency-free file.
- **Done when:** after `claude --plugin-dir packages/plugin`, a short session produces a journal file with one line per tool call; measured p95 added latency under 50 ms.

### F1.2 Redaction (P0)
- Secret detection rules for common providers (GitHub, OpenAI, Anthropic, AWS, Stripe, Slack, Google, npm), generic high-entropy strings, auth headers, `.env` contents, env var values by name pattern.
- Typed placeholders keep the fact that a secret was used.
- **Done when:** a test corpus of fake secrets in commands, outputs and file bodies is 100% redacted with zero false positives on a corpus of normal code and logs.

### F1.3 Recursion guard (P0)
- `REFLEX_INTERNAL=1` makes every hook exit immediately.
- **Done when:** a test spawns a hole call and confirms nothing is journaled or routed.

### F1.4 Session commands (P0)
- `rfx sessions` lists captured sessions (repo, time, prompts, action count).
- `rfx show <session>` prints its episodes and actions.
- `rfx pause` / `rfx resume`, `.reflexignore`, `rfx forget <session>`.
- **Done when:** each command works and has tests.

### F1.5 Doctor (P0)
- `rfx doctor` checks: Node version, Claude Code installed and version, plugin enabled, hooks firing (writes a test event), Git Bash on Windows, `REFLEX_HOME` writable, daemon status, `claude -p` usable for holes.
- **Done when:** every check prints a clear pass, warn or fail line with a fix.

### F1.6 Token baseline adapter (P1)
- Versioned transcript reader for usage fields with graceful failure and an "estimated" flag.
- **Done when:** on the current Claude Code version, baselines are read for a recorded session; on an unknown format it degrades to an estimate without crashing.

---

## M2 IR and episodes

### F2.1 Ingestion (P0)
- Journals ingested into SQLite (idempotent, safe to run twice).
- **Done when:** ingesting the same journal twice produces no duplicates.

### F2.2 Segmentation (P0)
- Sessions split into episodes by prompt boundaries, `Stop` events and intent shifts.
- **Done when:** on a labeled set of 20 sessions, segmentation matches the labels for 90% or more of boundaries.

### F2.3 Normalization (P0)
- Paths relative and POSIX; Bash parsed into command lists; edits as structured patches; MCP and web calls as generic actions.
- **Done when:** round-trip tests (normalize then render) pass for a corpus of real commands including pipes, `&&`, quotes, heredocs and Windows paths.

### F2.4 Effect classification (P0)
- Rule table for common CLIs (git, npm, pnpm, yarn, docker, gh, curl, wget, kubectl, terraform, rm, mv, cp...). Unknown defaults to `unknown`.
- **Done when:** a table-driven test covers 100+ commands, and `git push`, `npm publish`, `gh pr create`, `curl -X POST` are all `external`.

### F2.5 Exploration pruning (P0)
- Data-flow analysis marks actions whose outputs were never used and failed-then-corrected attempts.
- **Done when:** on labeled episodes, pruning removes exploration with 90% or more precision (it must not remove useful steps).

---

## M3 Runtime and manual scripts

### F3.1 Runtime SDK (P0)
- `defineReflex`, `sh`, `fs`, `http`, `hole` (stub until M7), `step`, `step.external`, `param`, `env`, `git`, `assert`, `abort`.
- Modes: live, dry-run, verify, record.
- **Done when:** the example script in ARCHITECTURE.md section 8 runs in all modes against a fixture repo, and dry-run performs zero writes.

### F3.2 Effect policy (P0)
- Declared effects checked at run time; undeclared effect throws. `external` requires confirmation unless the script is allowed to run unattended.
- **Done when:** tests show an undeclared `external` call is blocked.

### F3.3 Run journal and resume (P1)
- Every step's inputs and outputs journaled; `rfx resume <run-id>` continues from the failed step.
- **Done when:** a run killed mid-way resumes and finishes without repeating completed steps.

### F3.4 Library commands (P0)
- `rfx new <name>` scaffolds a script; `rfx run <name>`; `rfx list`; `rfx edit <name>`; `rfx rm <name>`.
- Project scripts in `.reflex/scripts/`, global in `~/.reflex/library/global/`.
- **Done when:** a hand-written script can be created, listed, run and removed.

---

## M4 Compiler v1 (single episode)

### F4.1 `/reflex:save` (P0)
- Inside Claude Code, `/reflex:save [name]` compiles the most recent episode (or a chosen one with `rfx save <episode>`).
- Literal-to-source substitution plus one `claude -p` call for parameter proposals, checked deterministically.
- **Done when:** on 5 fixture tasks recorded once, it produces runnable scripts with sensible params for at least 4.

### F4.2 Synthesis (P0)
- Deterministic code generation from the template; optional readability pass by Claude followed by re-verification.
- Generated code passes the repo's lint and typecheck.
- **Done when:** generated scripts are readable (named steps, comments where useful) and type-check.

### F4.3 Verifier v1 (P0)
- Sandbox workspace (git worktree or temp copy), cassette replay for GETs, stubbed external effects, recorded hole answers, effect-trace and file-diff comparison.
- **Done when:** a correct script verifies; deliberately broken scripts (wrong command, wrong file, missing step) are rejected in tests.

### F4.4 Refusal (P1)
- Compiler declines mostly-judgment tasks with a one-line reason.
- **Done when:** a test episode of open-ended code review is refused.

---

## M5 Compiler v2 (repeats)

### F5.1 Repeat detection (P0)
- Structural MinHash fingerprints plus intent embeddings; clusters of 2+ become suggestions.
- **Done when:** on a seeded dataset with known repeats and distractors, detection reaches 90% or more precision and 80% or more recall.

### F5.2 Alignment and anti-unification (P0)
- Sequence alignment of actions; anti-unification of argument trees; hole classification into param, derived, env and judgment.
- Property-based tests: for any two episodes generated from the same template with different parameter values, the inferred template reproduces both.
- **Done when:** property tests pass for 1,000+ generated cases, and real fixture pairs produce the expected params.

### F5.3 Branch inference (P1)
- Divergences become `if/else` on an observed condition, else a choose hole.
- **Done when:** a fixture task that sometimes needs `npm install` (when `package.json` changed) compiles into a script with that branch.

### F5.4 Consolidation (P1)
- New compilations that overlap an existing script propose a merge instead of a duplicate.
- **Done when:** compiling a near-duplicate task yields a merge proposal, not a second script.

### F5.5 Suggestions UX (P0)
- After a session with a detected repeat, Reflex suggests compiling it at most once per cluster (a single short line, through a `Stop` hook `systemMessage` or the next `rfx` invocation).
- **Done when:** suggestions appear once and can be accepted with one command or dismissed permanently.

---

## M6 Router and zero-token runs

### F6.1 Prefix interception (P0)
- `UserPromptSubmit` hook intercepts prompts starting with `rfx ` and runs the script, returning `decision: "block"` with the result as `reason` and `suppressOriginalPrompt: true`.
- Long runs detach and report a run id.
- **Done when:** an eval run confirms zero model tokens were used for a script without holes (compare usage before and after).

### F6.2 Slash command path (P1)
- `/reflex:run <name>` as a skill with `disable-model-invocation: true`, intercepted via `UserPromptExpansion`.
- **Done when:** the slash path runs scripts with zero model tokens, or an ADR explains why the prefix path was kept instead.

### F6.3 Hybrid matching (P0)
- Exact, then BM25 plus embeddings with rank fusion; precision-first thresholds; candidate list when unsure.
- **Done when:** on a labeled query set of 100+ prompts, precision is 99% or more at the chosen threshold, and the rest get a candidate list.

### F6.4 Warm routing (P1)
- `rfx daemon` keeps the embedding model warm; hooks call it with a short timeout and fall back to lexical.
- Or static word vectors (decide by measurement, ADR).
- **Done when:** p95 routing latency in the hook is under 150 ms.

### F6.5 Parameter extraction (P0)
- Deterministic extraction first, then a `--json-schema` hole call for missing params, cached.
- **Done when:** 95% or more of labeled prompts get correct params; the rest ask the user.

### F6.6 Nudge mode (P1)
- High-confidence matches on un-prefixed prompts add a short `additionalContext` hint (under 100 tokens).
- **Done when:** a measured eval shows nudged tasks use far fewer tokens than un-nudged ones, and the hint is never added below the confidence threshold.

### F6.7 External-effect preview (P0)
- One-line preview and confirmation before `external` effects, per policy.
- **Done when:** a script with `git push` always previews unless explicitly allowed.

---

## M7 AI holes, healing, learning

### F7.1 Hole types (P0)
- `choose`, `extract`, `write`, `judge`, `fix` with zod-typed outputs via `--json-schema`.
- Per-hole model, budget, cache; usage and cost recorded.
- **Done when:** each hole type has tests (with a mocked backend) and one live smoke test.

### F7.2 Hole backend hardening (P0)
- Minimal flags (ARCHITECTURE.md section 10), recursion guard, timeouts, retries on `api_retry` style transient errors, hard budget cap.
- **Done when:** a hole call's overhead (tokens beyond the actual question) is measured and documented, and reduced as far as the CLI allows.

### F7.3 Healing (P0)
- Failure classification, patch loop, regression suite acceptance, versioning, rollback, clean fallback to a normal Claude run.
- **Done when:** on an injected-drift suite (renamed file, changed command output format, new required flag), 70% or more heal automatically, and every failure falls back cleanly.

### F7.4 Hole learning (P1)
- Constant folding and simple learned rules after N consistent answers, verified before adoption, with the hole kept as fallback.
- **Done when:** a fixture hole that always returns the same branch is folded after N runs and its token cost drops to zero.

### F7.5 Variant editing (P1)
- `rfx tweak <name> "also run the e2e tests"` asks Claude for a minimal diff to the script, verifies, saves as a new version.
- **Done when:** a tweak produces a verified new version without re-recording.

---

## M8 Chaining, triggers, suggestions

### F8.1 Chains (P1)
- Compose scripts with typed outputs to params; a chain is itself a script.
- **Done when:** a 3-step chain runs and type errors between steps are caught at definition time.

### F8.2 Triggers (P1)
- git hooks, file globs, schedules (OS scheduler or daemon), Claude `Stop`.
- External effects in unattended runs are held for confirmation.
- **Done when:** each trigger type fires a script in a test, and an unattended external effect is held, not executed.

### F8.3 Next-step suggestions (P2)
- Learned from run history; offered after runs; dismissible.
- **Done when:** after a seeded history, the expected suggestion appears.

---

## M9 Dashboard

### F9.1 Server and security (P0)
- `rfx ui` opens the dashboard; localhost only, random port, per-launch token, Host check.
- **Done when:** requests without the token or with a foreign Host header are rejected (tests).

### F9.2 Pages (P0)
- Overview, Library, Run detail, Holes, Suggestions, Settings (see ARCHITECTURE.md section 14).
- **Done when:** every page renders real data from a seeded database, handles empty states, huge numbers and long names (use the `break-ui` skill), and passes an accessibility check (keyboard navigation, contrast).

### F9.3 Polish (P1)
- Motion and interaction quality per AGENT.md section 6.
- **Done when:** a `review-animations` pass reports no blocking issues and `prefers-reduced-motion` is respected.

---

## M10 Eval harness

### F10.1 Task suite (P0)
- 12 to 20 realistic recurring developer tasks across small fixture repos (for example: release patch, changelog from commits, dependency bump plus test fix, scaffold a React component with test, rename a symbol across files, weekly git report, lint fix, docs sync, add an API route with a test, migrate a config key).
- **Done when:** each task has a prompt, a fixture repo, and an automatic success check.

### F10.2 Measurement (P0)
- Baseline: fresh `claude -p --output-format json` runs (usage and `total_cost_usd`).
- Reflex: compile from recorded runs, then run held-out variants with different params.
- Metrics from PLAN.md section 4, plus per-task tables.
- **Done when:** `pnpm eval` reproduces `docs/benchmarks.md` (numbers and charts) from scratch, with the budget for live runs printed up front.

### F10.3 Honesty checks (P0)
- Report failures, refusals and tasks where Reflex did not help.
- **Done when:** benchmarks.md includes a "where Reflex does not help" section.

---

## M11 Landing page

### F11.1 Site (P0)
- `apps/site` per ARCHITECTURE.md section 15, with real numbers from benchmarks.md.
- **Done when:** Lighthouse performance 90+, accessibility 95+, works on mobile, motion respects reduced-motion, and it passes a "no vibe-code tells" review.

### F11.2 Deploy (P1)
- Ask Aadharsh for the host (Netlify or Vercel) and domain before deploying.
- **Done when:** the site is live at the chosen URL.

---

## M12 Polish and v1.0

### F12.1 README (P0)
- What it is, a demo GIF or short video, install (private marketplace), quick start, how it works diagram, benchmarks summary, configuration, FAQ, author Aadharsh Arunn.
- **Done when:** a fresh reader can install and run their first compiled script in under 10 minutes.

### F12.2 Private marketplace (P0)
- `.claude-plugin/marketplace.json` at the repo root so Aadharsh can run `claude plugin marketplace add Aadharsh21/Reflex` and install `reflex`.
- **Done when:** install from the marketplace works on Windows.

### F12.3 Release (P0)
- Tag `v1.0.0`, changelog, GitHub release notes.
- **Done when:** the release exists and CI is green on the tag.
