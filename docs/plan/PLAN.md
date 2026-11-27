# Reflex: Build Plan

## 1. One-line pitch

**Reflex turns Claude's work into reflexes.** The first time Claude Code does a task, it thinks. Reflex records what it did, compiles it into a verified, parameterized script, and from then on the task runs as a script for near-zero tokens. Claude is only asked about small, budgeted judgment calls ("AI holes"), and when a script breaks, Claude patches the script instead of redoing the whole task.

## 2. The problem

- Developers repeat the same multi-step chores with Claude Code every day: cutting a release, bumping a dependency and fixing what breaks, writing a weekly report from git history, scaffolding a component, syncing docs, running a deploy checklist.
- Every repeat costs the full price: Claude rereads files, re-plans, re-runs the same commands and re-reads the same outputs. On a subscription this burns usage limits; on the API it burns money.
- Existing tools attack the wrong layer for this problem:
  - Output compressors and context tools (rtk, caveman, Serena, code graphs) make each turn cheaper but still run every turn.
  - Skill detectors (skill-spotter, transcript miners) turn repeats into markdown skills, which Claude must still read and execute with tokens.
  - Record-and-replay research (the LOOP Skill Engine, AgentRR) proves 93% to 99.98% savings but is linear, has no output validation, and is not built for Claude Code.
  - workflow-use does self-healing deterministic workflows, but only for browser tasks.
- Anthropic's own engineering results show the direction is right: moving work from tool-call round trips into code cut one workflow from 150,000 tokens to 2,000.

**The gap Reflex fills:** a Claude Code native system that compiles repeated work into *verified, branching, self-healing scripts* with *typed AI holes*, and proves its savings with real numbers.

## 3. Goals

### Product goals

1. **Record without friction.** Installing the plugin is enough. Reflex captures every Claude Code session through documented hooks, locally, with secrets redacted.
2. **Compile repeats into real code.** Detect tasks done 2+ times (or that the user marks once with `/reflex:save`), and compile them into readable TypeScript scripts with parameters and branches.
3. **Never trust an unverified script.** Every script is replayed in a sandboxed copy of the workspace and must reproduce the recorded effects before it is promoted.
4. **Run for zero tokens inside Claude Code.** `rfx <task>` typed in Claude Code runs the script through a prompt hook that blocks the prompt before it reaches the model.
5. **Stay dynamic.** Smart parameters, AI holes, intent routing, chaining, variant editing, triggers, suggestions.
6. **Get cheaper over time.** AI holes that always produce the same answer are learned and hardcoded; healed scripts get regression tests.
7. **Show the savings.** A local dashboard shows tokens and API-equivalent dollars saved per script, per hole, per day.

### Engineering goals

- Works on Windows, macOS and Linux (Windows is the owner's main machine and is a first-class target, not an afterthought).
- Hooks never slow Claude Code down (p95 added latency under 50 ms for capture hooks; capture runs async).
- No native compilation in the core install path (no node-gyp), so installs do not break on Windows.
- Local-first: no telemetry, no data leaves the machine except the AI-hole calls the user's own Claude makes.
- Clean, tested, typed code a hiring manager would enjoy reading.

### Resume goals (what this project should let Aadharsh say)

- "Built Reflex, a trace-to-program compiler for Claude Code that cut token use by X% across N recurring developer tasks, with Y% verified replay success."
- Touches compilers and program synthesis (anti-unification), agents, systems (hooks, sandboxes, durable execution), local ML (embeddings), and full-stack product (dashboard, landing page).

## 4. Success metrics (measured by the eval harness, milestone M10)

| Metric | Target |
| --- | --- |
| Token reduction on a compiled task vs a fresh Claude run of the same task | 90% or more (median across the eval suite) |
| Verified replay success on held-out runs of compiled tasks | 95% or more |
| Router precision (never runs the wrong script) | 99% or more; ask the user when unsure |
| Healing success (broken script patched and re-verified without a full re-run) | 70% or more on the injected-drift suite |
| Capture hook overhead | under 50 ms p95 |
| Zero-token path | 0 model tokens for `rfx <task>` with no AI holes |

Report honest numbers. If a target is missed, say so in `docs/benchmarks.md` and explain why. Never tune the eval to flatter the result.

## 5. Scope

### In scope (v1)

- Claude Code plugin (`reflex`): hooks, slash commands, `bin/rfx` on Claude's PATH.
- `rfx` CLI.
- Runtime SDK that compiled scripts import.
- Compiler: capture, segment, normalize, detect, generalize, synthesize, verify.
- Router, AI holes, healing, hole learning, chaining, triggers, suggestions.
- Local dashboard (`rfx ui`).
- Public landing page (static site).
- Internal eval harness and `docs/benchmarks.md`.

### Out of scope for v1 (good stretch ideas, see section 9)

- Other agents (Codex, Cursor, Gemini CLI). Design the capture layer behind an adapter interface so they can be added later.
- Cloud sync or team sharing.
- Public npm publish or a public plugin marketplace (repo is private; ship a private `marketplace.json` so Aadharsh can install from his own repo).

## 6. Milestones

Each milestone ends with: green CI on `windows-latest`, `macos-latest` and `ubuntu-latest`, updated `docs/plan/STATUS.md`, an ADR for any design change, and a short progress update to Aadharsh. Do them in order; within a milestone, order is your call.

| # | Milestone | Outcome |
| --- | --- | --- |
| M0 | Foundation | pnpm monorepo, TypeScript strict, lint/format, Vitest, CI matrix, release scripts, git identity configured, `rfx --version` works |
| M1 | Capture | Plugin hooks write redacted session journals; `rfx sessions` lists them; `rfx doctor` checks the setup |
| M2 | IR and episodes | Journals become episodes made of normalized actions (shell, read, write, edit, MCP, web); Bash commands parsed; effects classified |
| M3 | Runtime and manual scripts | Runtime SDK (`sh`, `fs`, `http`, `hole`, `param`, `assert`), journaled steps, dry run, effect policy; `rfx new`, `rfx run` work on hand-written scripts |
| M4 | Compiler v1 (single episode) | `/reflex:save` compiles the last task into a script with Claude's help; verifier replays it in a sandbox and promotes it only if it matches |
| M5 | Compiler v2 (repeats) | Automatic repeat detection; multi-episode alignment and anti-unification produce parameters and branches without the LLM where possible |
| M6 | Router and zero-token runs | `rfx <task>` inside Claude Code runs scripts with zero model tokens; natural-language matching; parameter extraction; nudge mode |
| M7 | AI holes, healing, learning | Typed holes with budgets and caching; self-healing with regression suites; hole answers learned and hardcoded; script versions and rollback |
| M8 | Chaining, triggers, suggestions | Scripts compose into pipelines; run on git, file, schedule or command events; "you usually run X next" suggestions |
| M9 | Dashboard | `rfx ui`: overview, library, run timeline, holes, suggestions, settings |
| M10 | Eval harness | Fixture repos and task suite; baseline vs Reflex; `docs/benchmarks.md` with honest numbers and charts |
| M11 | Landing page | Public site with motion, live demo, real benchmark numbers |
| M12 | Polish and v1.0 | README, demo GIF or video, docs site pages, private marketplace install, tagged release |

Rough effort split: M0 to M3 about 30%, M4 to M7 about 40% (this is the heart, spend your best thinking here), M8 to M12 about 30%.

## 7. Definition of done (whole project)

- A fresh Windows machine can install Reflex from the private repo marketplace in under 5 minutes following the README.
- In a real repo, Aadharsh can do a task twice with Claude Code, accept Reflex's suggestion, and the third time type `rfx <task>` and watch it run for zero or near-zero tokens.
- When he changes something that breaks the script, Reflex heals it or falls back cleanly, and tells him what happened in one or two lines.
- The dashboard shows real savings from his own usage.
- `docs/benchmarks.md` shows the eval results.
- The landing page is live (deployment target chosen with Aadharsh) and shows the same numbers.
- Test coverage of core packages (compiler, runtime, router, verifier) is 85% or more, and the compiler has property-based tests.

## 8. Key risks and how the plan handles them

| Risk | Mitigation |
| --- | --- |
| Claude Code's transcript format is internal and changes between versions | Capture through documented hooks; treat transcripts only as an optional, versioned adapter for token-usage baselines |
| A script does something destructive or external (push, deploy, email) during replay or verification | Effect classes, sandboxed verification, external effects stubbed during verification and gated by policy at run time |
| Router runs the wrong script | Precision-first thresholds, explicit `rfx` prefix by default, confirmation when uncertain, parameter preview |
| Over-compression: scripts too rigid for tasks that need judgment | AI holes for judgment points; the compiler refuses to compile tasks that are mostly judgment and says why |
| Library bloat (many near-duplicate scripts) | Consolidate and edit in place; merge variants as parameters or branches; dedupe by structural fingerprint |
| Hook cold-start latency (a model load per hook call is too slow) | Capture hooks are async and dependency-free; semantic routing uses a warm local daemon or precomputed static vectors with a lexical fallback |
| Anthropic ships something similar | Reflex's differentiators are verification, holes, healing and measured savings; keep the core agent-agnostic |
| Subscription `claude -p` cannot use `--bare` (bare mode needs an API key) | Minimize hole-call overhead with replaced system prompt, no tools, small model, `--json-schema`, and a recursion guard; support an optional API-key backend later |

## 9. Freedom zone: ideas the builder may pursue after v1 scope is solid

You are encouraged to add, improve and experiment. Some directions worth considering (not required):

- **Mutation-tested verifiers:** mutate a compiled script and check the verifier catches it, to measure verifier strength.
- **Static word-vector router** (the Chrome team's 7-line loop approach) for instant semantic routing without loading a model.
- **Program repair via search:** when healing, generate several candidate patches cheaply and pick the one that passes the regression suite.
- **Cost-aware scheduling of holes:** batch several holes into one `claude -p` call when they share context.
- **Agent adapters:** Codex CLI or Gemini CLI capture.
- **Script sharing:** export a script plus its regression suite as a single file.
- **Reflex for Reflex:** use Reflex on its own repo's chores and report those savings too.

Log each experiment in an ADR with what you tried and what you learned, even if it failed.
