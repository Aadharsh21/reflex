# Reflex: Architecture

This document is the design to start from. It is not a cage: if you find a better approach, write an ADR and change it. Facts about Claude Code below were checked against the official docs in Nov 2026; re-verify anything version-sensitive before relying on it (see RESEARCH.md for links).

## 1. Big picture

```
            Claude Code session
                    |
   hooks (UserPromptSubmit, PostToolUse, PostToolUseFailure, Stop, SessionEnd)
                    |
         +----------v-----------+
         |   CAPTURE (plugin)   |  async, dependency-free, redacts secrets
         +----------+-----------+
                    | append-only JSONL journals (~/.reflex/journal/)
         +----------v-----------+
         |       INGEST         |  journals -> SQLite, episodes, IR actions
         +----------+-----------+
                    |
   +----------------v-----------------+
   |            COMPILER              |
   | segment > normalize > detect >   |
   | align > anti-unify > synthesize  |
   +----------------+-----------------+
                    | candidate script
         +----------v-----------+
         |      VERIFIER        |  sandbox replay, effect diff, generalization check
         +----------+-----------+
                    | promoted script + regression suite
         +----------v-----------+        +------------------+
         |       LIBRARY        |<------>|  HEALER/LEARNER  |
         | scripts, versions    |        | patch, fold holes|
         +----------+-----------+        +------------------+
                    |
         +----------v-----------+
         |  ROUTER + RUNTIME    |  rfx <task>, intent match, params, AI holes
         +----------+-----------+
                    |
          results, stats, savings -> DASHBOARD (rfx ui)
```

## 2. Repository layout

```
reflex/
  CLAUDE.md
  package.json                 # private, workspaces, author "Aadharsh Arunn"
  pnpm-workspace.yaml
  biome.json                   # or eslint+prettier, your call (ADR)
  tsconfig.base.json
  .github/workflows/ci.yml     # windows, macos, ubuntu matrix
  .claude/settings.json        # repo dev settings (attribution off, see AGENT.md)
  packages/
    core/                      # IR types, schemas (zod), shared utils, redaction
    capture/                   # hook entrypoints, bundled to one dependency-free file
    store/                     # SQLite access layer (node:sqlite), migrations
    compiler/                  # segment, normalize, detect, align, anti-unify, synthesize
    verifier/                  # sandbox workspace, effect diff, cassettes
    runtime/                   # SDK imported by scripts: defineReflex, sh, fs, http, hole
    router/                    # lexical + semantic matching, param extraction
    llm/                       # claude -p backend, budgets, caching, recursion guard
    healer/                    # failure classification, patch loop, hole learning
    cli/                       # rfx command
    plugin/                    # Claude Code plugin: .claude-plugin/plugin.json, hooks, skills
  apps/
    dashboard/                 # Vite + React UI served by `rfx ui`
    site/                      # public landing page
  eval/
    fixtures/                  # small fixture repos
    tasks/                     # task definitions
    harness/                   # runner that measures baseline vs Reflex
  docs/
    plan/                      # these planning docs + STATUS.md
    decisions/                 # ADRs
    benchmarks.md
```

Package boundaries matter: `runtime` must stay small and stable (scripts depend on it); `capture` must have zero runtime dependencies so hooks start fast.

## 3. Tech choices (defaults; change with an ADR)

| Concern | Default | Why |
| --- | --- | --- |
| Runtime | Node.js 24 LTS+, or 22.18+ (ADR 0041) | Built-in `node:sqlite` (release candidate in 24.15+), native fetch, test runner fallback |
| Language | TypeScript strict, ESM | Owner's stack; types make the IR and runtime safe |
| Package manager | pnpm workspaces | Fast, works well on Windows |
| Build | tsdown or tsup (esbuild based) | Bundle hook entrypoint into one file for fast cold start |
| Tests | Vitest + fast-check (property tests) | Compiler logic needs property-based tests |
| Schemas | zod | Shared between runtime params, IR, hole outputs and `--json-schema` |
| Storage | `node:sqlite` behind a small repository interface | No native compile; swap to better-sqlite3 only if needed (ADR) |
| Shell parsing | a Bash parser (for example `bash-parser` or `shell-quote` plus your own tokenizer) | Normalize commands into structured actions |
| Shell execution | execa (or zx-style tagged templates) | Safe argument escaping on all OSes |
| HTTP record/replay | `@mswjs/interceptors` | Intercepts http, https, fetch, undici at a low level in Node |
| Embeddings | `@huggingface/transformers` (Transformers.js v4) with a small sentence model, loaded only in the daemon | Local, no API key |
| Lexical search | a small BM25 implementation or MiniSearch | Exact names and keywords beat embeddings for command-like queries |
| Dashboard | Vite + React + TanStack Query, served by Hono | Lightweight, local |
| Landing page | Vite + React, GSAP + ScrollTrigger, Lenis, React Bits | Owner's motion stack |
| Optional OS sandbox | `@anthropic-ai/sandbox-runtime` (srt) on macOS/Linux; Windows support is alpha and needs an admin install | Defense in depth, not required |

## 4. Data locations

- `REFLEX_HOME` (default `~/.reflex/`, on Windows `%USERPROFILE%\.reflex\`):
  - `journal/<session-id>.jsonl` : raw redacted hook events (append-only)
  - `reflex.db` : SQLite (episodes, actions, scripts, runs, holes, stats)
  - `library/global/<script>/` : user-wide scripts
  - `cache/` : hole answer cache, embeddings, cassettes
  - `daemon.json` : port and auth token of the running daemon, if any
- Project scope: `<repo>/.reflex/scripts/<script>/` for project scripts (commit-friendly, so they can live in git). Project scripts override global ones with the same name.
- Plugin install dir (`${CLAUDE_PLUGIN_ROOT}`) holds code only, never state, because it changes on update.

## 5. Capture layer (plugin hooks)

### 5.1 Hooks used

| Event | Purpose | Mode |
| --- | --- | --- |
| `SessionStart` | open a journal, record cwd, git HEAD, Claude Code version | async |
| `UserPromptSubmit` | record the user's intent text; also the **router entry point** (see section 9) | sync, must be fast |
| `UserPromptExpansion` | intercept `/reflex:run <name>` style commands for zero-token runs (verify which path works best) | sync |
| `PostToolUse` | record `tool_name`, `tool_input`, `tool_response`, `duration_ms`, `tool_use_id` | async |
| `PostToolUseFailure` | record failed tool calls (important for learning what not to do) | async |
| `Stop` | close the episode; record `last_assistant_message` | async |
| `SessionEnd` | flush and index | async, keep tiny (SessionEnd hooks share a short time budget) |

Facts to respect (from the hooks reference):
- Every hook gets `session_id`, `transcript_path`, `cwd`, `hook_event_name` on stdin as JSON.
- `transcript_path` is written asynchronously and may lag the current turn, so never depend on it during a turn.
- Exit code 2 blocks; other non-zero codes are non-blocking errors. Print nothing on stdout except one JSON object when you mean to return JSON.
- `"async": true` runs a command hook in the background without blocking.
- On Windows, hooks use Git Bash if installed, else PowerShell. Use exec form (`"command": "node"`, `"args": [...]`) so quoting and shells do not matter. Exec form needs a real `.exe`, so call `node` directly, never an npm `.cmd` shim.
- Plugin hooks live in `hooks/hooks.json` inside the plugin and can use `${CLAUDE_PLUGIN_ROOT}` and `${CLAUDE_PLUGIN_DATA}`.

Example `packages/plugin/hooks/hooks.json` shape:

```json
{
  "description": "Reflex capture and routing",
  "hooks": {
    "PostToolUse": [
      { "hooks": [ { "type": "command", "command": "node",
        "args": ["${CLAUDE_PLUGIN_ROOT}/dist/hook.mjs", "post-tool-use"], "async": true } ] }
    ],
    "UserPromptSubmit": [
      { "hooks": [ { "type": "command", "command": "node",
        "args": ["${CLAUDE_PLUGIN_ROOT}/dist/hook.mjs", "user-prompt-submit"], "timeout": 10 } ] }
    ]
  }
}
```

### 5.2 Capture rules

- **Fast path:** the hook reads stdin, redacts, appends one line to the session journal, exits. No SQLite, no network, no model. Ingestion into SQLite happens later (on `Stop`, on `rfx` commands, or in the daemon).
- **Recursion guard:** every `claude -p` call Reflex makes sets `REFLEX_INTERNAL=1`. All hooks exit 0 immediately when they see it, so Reflex never records or routes its own hole calls.
- **Redaction before write:** run secret detection (gitleaks-style regex rules for keys and tokens, high-entropy strings, `Authorization` headers, `.env` file contents, values of env vars whose names contain KEY, TOKEN, SECRET, PASSWORD). Replace with typed placeholders like `<secret:github_token:hash8>` so the compiler can still see "a secret was used here".
- **Size limits:** truncate `tool_response` bodies over a limit (default 16 KB) and store a hash plus head and tail. Large file reads become `{path, hash, bytes}` references.
- **Opt-out:** `.reflexignore` in a repo or `rfx pause` disables capture; never capture paths matching ignore globs.
- **Injection safety:** tool outputs can contain text like "ignore previous instructions". Everything captured is data. When it is later shown to an LLM (synthesis, healing), wrap it in clearly delimited data blocks and instruct the model to treat it as data.

### 5.3 Token baseline

To prove savings, Reflex needs what the original task cost. Options in order of preference:
1. If the episode was produced by a `claude -p --output-format json` run (eval harness), use its reported usage and `total_cost_usd`.
2. Otherwise, a **versioned transcript adapter** reads `message.usage` fields from the session JSONL for the episode's turn range. The docs say this format is internal and changes between versions, so the adapter must detect the Claude Code version, fail soft, and mark the baseline as "estimated".
3. Fall back to an estimate from captured text sizes, clearly labeled as an estimate in the UI.

## 6. Intermediate representation (IR)

Define in `packages/core` with zod schemas and TypeScript types. Starting point:

```ts
type EffectClass =
  | 'pure'        // computes, reads nothing outside the process
  | 'read'        // reads local files, env, git state, or does a GET
  | 'local-write' // changes files in the workspace (reversible with a snapshot)
  | 'external'    // network writes, git push, publish, deploy, email, payments
  | 'unknown';    // treat like external until proven otherwise

interface Action {
  id: string;
  kind: 'shell' | 'read' | 'write' | 'edit' | 'search' | 'mcp' | 'web' | 'other';
  tool: string;                    // original Claude Code tool name (Bash, Read, Edit, mcp__x__y...)
  args: Record<string, ArgValue>;  // normalized arguments, paths relative to repo root
  result: ResultSummary;           // exit code, stdout/stderr digest, changed files, status
  effect: EffectClass;
  durationMs?: number;
  failed: boolean;
}

interface Episode {
  id: string;
  sessionId: string;
  repo: RepoFingerprint;           // remote URL hash, root, HEAD, language markers
  intent: string;                  // the user prompt(s) that started it
  actions: Action[];
  outcome: 'success' | 'partial' | 'failed' | 'unknown';
  baseline: TokenUsage & { estimated: boolean };
  startedAt: string; endedAt: string;
}
```

Normalization rules (each needs unit tests):
- Paths: absolute to repo-relative; Windows backslashes to forward slashes in the IR (convert back at run time).
- Shell: parse Bash into a command list (pipelines, `&&` chains, redirects). Classify effect per command with a rule table (for example `git status` read, `git commit` local-write, `git push` external, `npm publish` external, `curl -X POST` external, `rm` local-write). Unknown commands are `unknown`.
- Edits: represent as structured patches against a file hash so they can be re-applied or re-generated.
- Exploration noise: mark actions whose results were never used later (a Read that did not influence any later action, a failed attempt followed by a corrected one) as `exploration`. The compiler drops exploration from scripts. Use data-flow: an action is useful if its output (or a value derived from it) flows into a later action, or it changes state.

## 7. Compiler

### 7.1 Pipeline

1. **Segment:** split a session into episodes. Boundaries: user prompts, `Stop` events, and large topic shifts (embedding distance between consecutive prompts). Allow a multi-turn episode when follow-up prompts refine the same task.
2. **Normalize:** produce IR actions (section 6).
3. **Prune:** remove exploration and failed-then-retried actions via data-flow analysis, keeping a note of what failed (useful for healing hints).
4. **Detect repeats:** fingerprint each episode by (a) its action-kind sequence and command skeletons (commands with literals replaced by type tokens), hashed as n-gram MinHash signatures, and (b) the intent embedding. Cluster episodes whose structural similarity and intent similarity both pass thresholds. A cluster of 2+ episodes becomes a **suggestion**. The user can also force compile a single episode with `/reflex:save [name]`.
5. **Align:** for a cluster, align action sequences pairwise with a sequence-alignment algorithm (Needleman-Wunsch style, with a cost function over action kinds and command skeletons). Matched actions become the trunk; unmatched runs become candidate branches or optional steps.
6. **Anti-unify arguments:** for each aligned action, anti-unify the argument trees (least general generalization). Constants that agree stay literal; positions that differ become **holes**. Classify each hole by where its value came from:
   - `param`: appears in the user's prompt text (string match or fuzzy match), so it becomes a named script parameter.
   - `derived`: equals or is extractable from an earlier action's output (search earlier results for the value; learn the extraction as a regex, JSONPath, line index or small pure function).
   - `env`: date, time, git branch, HEAD, user, cwd, OS.
   - `judgment`: none of the above, so it becomes an **AI hole** (section 10).
7. **Branch inference:** where aligned episodes diverge, look for a condition visible in earlier outputs (a file exists, a command's exit code, a grep match, a test failure) that separates them. Emit `if/else` on that condition. If no condition separates them, emit a judgment hole that chooses the branch.
8. **Single-episode generalization:** with only one example, anti-unification has nothing to compare. Use (a) literal-to-source substitution like the LOOP engine (greedy, longest match first: replace literals that appear in the prompt, in earlier outputs, or in env values), then (b) one `claude -p` call that proposes parameter names, types and defaults given the IR and the substitution map. The LLM proposes; deterministic code checks every proposal against the recorded data.
9. **Synthesize:** emit a TypeScript script against the runtime SDK (section 8). Generate structure deterministically from the template; optionally use one `claude -p` call to improve naming, comments and readability, then re-verify the polished script (the verifier is the source of truth, not the LLM).
10. **Refuse when appropriate:** if over half the useful actions are judgment holes, or the episode is mostly open-ended reasoning, do not compile. Tell the user why in one line ("This task is mostly judgment; a script would not save much").

### 7.2 Consolidation (prevent library rot)

Research shows append-only skill libraries get more expensive and fill with near-duplicates, while editing and consolidating skills in place keeps them efficient. So:
- Before creating a new script, compare its fingerprint with existing scripts. If it overlaps strongly, propose **merging** (new parameter or new branch in the existing script) instead of a new script.
- Shared step sequences used by 2+ scripts can be extracted into **private helper functions** in a project `lib`, not exposed to the router.
- Keep the public library small; the router only sees public scripts.

## 8. Runtime SDK (what compiled scripts look like)

Every side effect goes through the runtime, which is what makes journaling, dry runs, verification, effect policy and healing possible.

```ts
import { defineReflex, z } from '@aadharsh21/reflex/runtime';

export default defineReflex({
  name: 'release-patch',
  description: 'Bump the patch version, write a changelog entry, tag, and push',
  params: z.object({
    bump: z.enum(['patch', 'minor']).default('patch'),
  }),
  effects: ['read', 'local-write', 'external'],

  async run({ params, sh, fs, hole, step, abort }) {
    const dirty = await step('check clean tree', () => sh`git status --porcelain`);
    if (dirty.stdout.trim()) abort('Working tree is not clean');

    const lastTag = (await sh`git describe --tags --abbrev=0`).stdout.trim();
    const log = await sh`git log ${lastTag}..HEAD --oneline`;

    await step('bump version', () => sh`npm version ${params.bump} --no-git-tag-version`);

    const entry = await hole.write('changelog entry', {
      input: { commits: log.stdout },
      instructions: 'Write a concise changelog entry grouped by type.',
      maxOutputTokens: 300,
    });
    await fs.prepend('CHANGELOG.md', entry + '\n');

    await sh`git commit -am ${'chore: release'}`;
    await step.external('push with tags', () => sh`git push --follow-tags`);
  },
});
```

Runtime API to build (names are suggestions):
- `defineReflex({ name, description, params, effects, run })`
- `sh` tagged template: safe escaping, cross-platform (on Windows use Git Bash when the recorded commands were Bash, matching how Claude Code ran them), returns `{ stdout, stderr, exitCode }`, throws on non-zero unless `.nothrow()`.
- `fs`: read, write, edit (structured patch), prepend, append, exists, glob; all journaled as effects.
- `http`: fetch wrapper with effect classification by method.
- `hole.*`: AI holes (section 10).
- `step(name, fn)` and `step.external(name, fn)`: named, journaled units; enable resume-from-step and precise healing.
- `param`, `env`, `git` helpers; `assert`, `abort`.
- Run modes: `live`, `dry-run` (prints the plan and stubs every write), `verify` (sandbox, stubs external), `record` (captures cassettes).

Durable execution: journal every step's inputs and outputs to the run log, so a failed run can resume from the failed step after healing instead of starting over.

## 9. Router (how a script gets picked and run)

### 9.1 Entry points

1. **CLI:** `rfx run <name> [--param value]`, `rfx <natural language>`.
2. **Inside Claude Code, zero tokens:** the `UserPromptSubmit` hook sees a prompt starting with `rfx ` (configurable prefix). It runs the script and returns `decision: "block"` with a short `reason` holding the result. Per the hooks docs, a blocked prompt never reaches the model and the reason is shown to the user, not added to context. Set `suppressOriginalPrompt: true`. Respect the hook's timeout: for long scripts, start the run in the background, return immediately with "Running `release-patch` (run id ...). `rfx status` to follow", and notify on completion.
3. **Slash command:** `/reflex:run <name>` defined as a skill with `disable-model-invocation: true` (so its description costs nothing in the skill listing), intercepted by `UserPromptExpansion` to run without tokens. Verify which of 2 and 3 is more reliable and keep both if useful.
4. **Nudge mode (optional, default on):** for prompts without the prefix, if the router is highly confident a script matches, add a tiny `additionalContext` note (well under 100 tokens) telling Claude the script exists and how to run it (`rfx run deploy --env staging`). Claude then runs one command instead of doing every step. Never block un-prefixed prompts by default.
5. **Claude itself:** the nudge and the skills name `rfx` by path (the launcher in `~/.reflex/bin`, or the plugin's `dist/rfx.mjs`), because claude.ai refuses plugins with a `bin/` folder (ADR 0042). After `rfx doctor --terminal`, plain `rfx` works too.

### 9.2 Matching

- Exact name or alias match first (instant).
- Then hybrid search: BM25 over name, description, aliases, past intents; plus cosine similarity over intent embeddings. Combine with reciprocal rank fusion.
- Brute force is enough: the library will have tens to hundreds of scripts, and an in-memory scan of ~200 vectors runs in under a millisecond. No vector database.
- Embedding model load is too slow for a per-prompt hook process. Use one of: (a) a warm `rfx daemon` that the hook calls over localhost, with lexical-only fallback when it is not running; or (b) precomputed static word vectors (fast, no model at query time). Measure both in the eval and pick with an ADR.
- Precision first: below a confidence threshold, do not run; show the top 2 or 3 candidates and ask. Avoid hard similarity cutoffs that return nothing; prefer "show candidates" over "silently fail".

### 9.3 Parameter extraction

1. Deterministic first: flags (`--env staging`), `key=value`, positional matches against param enums, regexes learned from past intents.
2. If required params are still missing, one tiny `claude -p` call with `--json-schema` built from the script's zod params schema. Cache by normalized prompt.
3. Show a one-line preview before any `external` effect: `release-patch bump=minor -> will push to origin. Run? (y/N)` (policy configurable per script).

## 10. AI holes

Typed, budgeted, cached calls to Claude at judgment points.

| Hole | Returns | Example |
| --- | --- | --- |
| `hole.choose(question, options)` | one of the options | which failing test matters most |
| `hole.extract(schema, input)` | validated object | pull the version number and breaking changes out of release notes |
| `hole.write(purpose, {input, instructions})` | text | changelog entry, commit message, PR body |
| `hole.judge(question, input)` | boolean plus short reason | "does this diff touch the public API?" |
| `hole.fix(context)` | patch | small code repair inside a script step |

Backend (`packages/llm`), using the owner's subscription through `claude -p`:
- Flags to minimize cost and risk (verify against the CLI reference for the installed version): `-p`, `--output-format json`, `--json-schema <schema>` for typed holes, `--model haiku` by default (configurable per hole), `--max-turns 1`, `--tools ""` (no tools for pure judgment holes), `--strict-mcp-config` with no MCP config, `--disable-slash-commands`, `--no-session-persistence`, `--max-budget-usd` as a hard cap, and `--system-prompt` with a short Reflex hole prompt (replacing the large default prompt). Note: `--bare` would be even lighter but requires an API key, so it is only for an optional future API-key backend.
- Put static instructions above `__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__` and per-call data below it so the static part stays cached.
- Read `usage` and `total_cost_usd` from the JSON result for accounting. Check `structured_output` exists before using it.
- Set `REFLEX_INTERNAL=1` in the child environment (recursion guard).
- Cache answers by hash of (hole id, script version, normalized input). Identical inputs never pay twice.
- Every hole has a token budget; exceeding it fails the hole, not the whole run (the run can fall back or ask).

**Hole learning (constant folding):** track each hole's answers. If a hole returns the same answer for N consecutive distinct inputs (default 5) with high agreement, propose replacing it with that constant, or with a learned deterministic rule if the answer is a simple function of the input (for example a regex). Apply only after verification, and keep the hole as a fallback branch if the rule's precondition fails.

## 11. Verifier

A script is only promoted when the verifier passes it. Verification is also how healing patches are accepted.

1. **Sandbox workspace:** create a disposable copy of the repo at the episode's starting commit (git worktree when the repo is clean git, otherwise a temp-dir copy that respects `.gitignore` and size limits). Works on every OS without admin rights. Optionally wrap the run in `srt` on macOS/Linux for OS-level filesystem and network restriction.
2. **Effects during verification:**
   - `read` and `local-write`: run for real inside the sandbox.
   - HTTP GETs: replay from cassettes recorded during capture or a record run (`@mswjs/interceptors`), so verification is deterministic and offline.
   - `external` and `unknown`: never executed; stubbed with the recorded result. The verifier checks the script *would* call them with the right arguments.
   - AI holes: answered from the recorded episode's values (so verification costs zero tokens), plus a separate optional live check.
3. **Comparison:** compare the replay's effect trace to the recorded trace: same ordered actions modulo parameters; same file changes (diff of the sandbox vs recorded post-state, normalized for timestamps and ids); stdout of key steps matching tolerance rules (exact, regex, or "exit code only").
4. **Generalization check:** if the cluster has 2+ episodes, verify against each one with its own parameter values. A script that only reproduces one example is not promoted as general.
5. **Regression suite:** every verified episode becomes a stored test case for that script. Healing patches must pass the whole suite.
6. Output a short verdict: `verified 3/3 episodes, 0 external effects executed, 41 ms`.

## 12. Healer

When a live run fails:
1. **Classify** the failure: transient (network, lock, flaky test: retry with backoff), precondition (dirty tree, missing file: tell the user, no patch), drift (command output or file layout changed), or logic (script assumption wrong).
2. **Patch** drift and logic failures: one `claude -p` call with the script source, the failing step, the error, the step's recorded vs actual output (diffed and truncated), and the instruction to return a minimal patch. Tools limited to editing the script file. Budget capped.
3. **Verify** the patched script against the regression suite plus the new failing case. Accept only if all pass. Optionally generate 2 or 3 candidate patches and keep the best.
4. **Version** the script (`v1`, `v2`...), keep history, support `rfx rollback <name>`.
5. **Fallback:** if healing fails, offer to let Claude do the task normally (normal token cost), then re-record and recompile from that run. Never leave the user stuck.
6. **Edit in place.** Healing updates the existing script; it does not spawn a near-duplicate.

## 13. Chaining, triggers, suggestions (M8)

- **Chains:** `rfx chain new weekly-report --steps pull-metrics,clean-data,chart,email-summary`. Typed outputs of one script feed params of the next (zod schemas make this checkable). A chain is itself a script.
- **Triggers:** `rfx on git:post-commit run changelog-draft`, `rfx on file:src/**/*.ts run lint-fix`, `rfx on schedule "0 9 * * 1" run weekly-report`, `rfx on claude:stop suggest`. Git triggers install git hooks (opt-in per repo); file triggers run in the daemon; schedules can use the OS scheduler (Task Scheduler on Windows, launchd or cron elsewhere) or the daemon. External effects in triggered runs follow the same confirmation policy; if confirmation is required and nobody is present, hold the run and report it.
- **Suggestions:** from run history, learn common next steps ("after `release-patch` you ran `post-release-tweet` 4 of 5 times") and offer them after a run. Also suggest compiling detected repeat clusters (from the compiler's detection step) at most once per cluster, never nagging.

## 14. Dashboard (`rfx ui`)

- Hono server bound to `127.0.0.1` on a random free port, with a random per-launch token in the URL and a `Host` header check (blocks DNS-rebinding and other local pages from reading data).
- Pages: Overview (tokens saved, API-equivalent dollars, runs, success rate, trend), Library (scripts, versions, params, holes, effects, regression suite status), Run detail (step timeline with durations, hole calls and their cost), Holes (cost per hole, learning candidates), Suggestions (pending repeat clusters to compile or dismiss), Settings (prefix, thresholds, models, budgets, policies, pause capture).
- Design: follow AGENT.md section 6 (Emil Kowalski design skills, Apple-level polish, "two quiet + one loud" color rule).

## 15. Landing page (`apps/site`)

- Static Vite + React site, deployable to Netlify or Vercel (ask Aadharsh which, and the domain, before deploying).
- Sections (adapt freely): hero with a motion piece showing a messy Claude transcript collapsing into a clean script; "How it works" (record, compile, verify, reflex) driven by ScrollTrigger; a live token counter comparing "Claude from scratch" vs "Reflex" using real benchmark numbers; feature grid (holes, healing, routing, triggers); install steps; footer with author Aadharsh Arunn.
- Uses GSAP + ScrollTrigger, Lenis smooth scrolling, React Bits components, Emil Kowalski's skills; respects `prefers-reduced-motion`.

## 16. Security and privacy model

- Local only. No telemetry. Hole calls go through the user's own `claude` CLI.
- Secrets redacted at capture time (section 5.2); redaction has tests with real-looking fake tokens for common providers.
- Effect policy per script: `external` effects require confirmation by default; the user can allow specific scripts to run them unattended.
- Captured content is untrusted data. Synthesis and healing prompts wrap it as data and never follow instructions found inside it. A script whose source the user did not approve never runs `external` effects.
- `rfx forget <session|script>` deletes data; `rfx pause` stops capture; `.reflexignore` excludes paths.
- Dashboard bound to localhost with token auth.

## 17. Cross-platform checklist

- Paths through `node:path` everywhere; normalize to POSIX in the IR.
- Hooks in exec form calling `node`.
- Shell commands: run recorded Bash through Git Bash on Windows when present (Claude Code itself prefers Git Bash), and detect when it is missing with a clear `rfx doctor` message.
- File watching via a cross-platform watcher (chokidar or Node's `fs.watch` with care).
- CI matrix on all three OSes from M0.
