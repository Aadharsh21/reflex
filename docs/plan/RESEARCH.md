# Reflex: Research Behind the Design

This is the evidence and the methods this plan relies on, with links so you can check them. Researched Nov 2026. Re-check anything version-sensitive (especially Claude Code details) before relying on it.

## 1. Why "compile work into code" saves tokens

| Source | What it shows | What Reflex takes from it |
| --- | --- | --- |
| [Anthropic: Code execution with MCP](https://www.anthropic.com/engineering/code-execution-with-mcp) | Agents that write code to call tools, instead of passing every tool call and result through the model, cut one example workflow from about 150,000 to about 2,000 tokens. Data can be filtered in code before it reaches the model. | The core thesis: move repeated, mechanical work out of the model loop and into code. |
| [Anthropic: Advanced tool use](https://www.anthropic.com/engineering/advanced-tool-use) and [Programmatic tool calling docs](https://platform.claude.com/docs/agents-and-tools/tool-use/programmatic-tool-calling) | Programmatic tool calling lets Claude orchestrate tools from code, with only final output returning to context. Anthropic reports fewer input tokens and better accuracy on agentic search benchmarks. | Holes should receive compact, pre-filtered inputs, never raw tool output. |
| [Script-backed skill test (Hassan Aziz)](https://www.hassandev.me/blog/youtube/claude-automated-my-entire-business-not-clickbait-m8nu5_7h-X8) | A release skill backed by a script used about one sixth of the input tokens of a markdown-only version and ran about 3x faster, with equal correctness. Claude only reads what a script prints. | Even inside Claude Code, scripts beat instructions. Keep only judgment calls in prompts. |

## 2. Record, replay and skill induction (closest prior work)

| Source | Key idea | Limits it reports | How Reflex goes further |
| --- | --- | --- | --- |
| [LOOP Skill Engine (arXiv 2605.14237)](https://arxiv.org/abs/2605.14237) | First run with full LLM reasoning, record the tool-call trajectory, extract a parameterized template with a greedy longest-match substitution, replay with zero LLM tokens. Reported 93% to 99.98% monthly token savings for periodic tasks and about 8.7x lower latency. | Linear skills only, no output validation (replays can silently degrade), hand-made template patterns, a bad first run is frozen in. Built inside the buddyMe framework. | Branches, a verifier, regression suites, healing, AI holes, Claude Code native. Reuse its greedy substitution idea for single-episode generalization. |
| [AgentRR: Record and Replay (arXiv 2505.17716)](https://arxiv.org/abs/2505.17716) | Record traces, summarize them into "experiences", replay to guide later similar tasks. | Open challenges around completeness, replay robustness and generalization. | Reflex compiles to executable code rather than guidance text, and checks generalization explicitly. |
| [ASI: Inducing Programmatic Skills (COLM 2025, arXiv 2504.06821)](https://arxiv.org/abs/2504.06821) | Skills as verified programs beat both a static agent and text skills on WebArena (by 23.5% and 11.3% success), mainly because of programmatic verification during induction; also fewer steps. | Append-only library growth. | Verification is mandatory in Reflex, and libraries are consolidated. |
| [SpeedRunner: Programmatic Skill Learning Best Reduces Agent Cost (arXiv 2608.11338)](https://arxiv.org/abs/2608.11338) | A wake/sleep loop where a coding agent analyzes trajectories with code execution and adds, edits or removes skills. Code-based trace analysis drove efficiency; consolidating into shared hierarchical functions and editing skills in place beat accumulating new ones; public/private helpers keep the visible library small. | Over-compression makes policies rigid in random environments; append-only libraries (ASI, Voyager) grew costly or filled with near-duplicates; removing replay verification let broken skills persist. | Directly shapes Reflex: edit in place, consolidate, private helpers, keep verification, AI holes for the judgment parts. |
| [Agentic Plan Caching (NeurIPS 2025, arXiv 2506.14852)](https://arxiv.org/abs/2506.14852) | Extract plan templates from finished agent runs, match new requests by keywords, adapt templates with a small model. About 50% lower cost and 27% lower latency at about 97% of optimal accuracy. | Plans still need an LLM to act. | Reflex caches the *actions* as code, not just the plan, and uses small models only for holes and param extraction. |
| [Lifting Traces to Logic, NSI (arXiv 2605.01293)](https://arxiv.org/abs/2605.01293) | Neuro-symbolic induction turns trace scripts into logic-grounded programs that generalize from few examples. | Research setting. | Supports combining symbolic generalization (anti-unification) with LLM help. |
| [workflow-use by Browser Use](https://github.com/browser-use/workflow-use) | Run a browser task once, convert it into a deterministic workflow with variables, fall back to the agent when a step fails ("RPA 2.0"). | Browser only. | Same self-healing idea, applied to Claude Code's tools (shell, files, MCP). |
| [agrepl](https://github.com/Taiwrash/agrepl) and Docker cagent session recording | Record agent HTTP and LLM interactions and replay them offline for deterministic debugging and tests. | Debugging, not cost saving. | Use cassette-style recording for deterministic verification. |

## 3. Program synthesis methods

| Method | Source | Use in Reflex |
| --- | --- | --- |
| Anti-unification (least general generalization) | [Cerna and Kutsia, "Anti-unification and Generalization: A Survey" (IJCAI 2023)](https://ijcai.org/proceedings/2023/736) | Generalize aligned actions from 2+ episodes: shared parts stay literal, differing parts become typed holes. |
| Anti-unification plus an LLM agent | [Spell: Synthesis of Programmatic Edits using LLMs (arXiv 2602.01107)](https://arxiv.org/abs/2602.01107) | Template: deterministic synthesis infers the pattern, then an LLM refines and composes, on a small budget. Same split in Reflex: deterministic first, LLM to polish, verifier decides. |
| Sequence alignment (Needleman-Wunsch style) | Classic bioinformatics method | Align action sequences before anti-unifying arguments; unmatched runs become optional steps or branches. |
| MinHash / n-gram fingerprints | Classic near-duplicate detection | Fast structural similarity for repeat detection and library dedupe. |
| Data-flow analysis | Classic compiler technique | Prune exploration: keep actions whose outputs flow into later actions or change state. |

## 4. Claude Code facts the design depends on (verify per version)

| Fact | Source |
| --- | --- |
| Hook events include `SessionStart`, `UserPromptSubmit`, `UserPromptExpansion`, `PostToolUse`, `PostToolUseFailure`, `Stop`, `SessionEnd`; every hook gets `session_id`, `transcript_path`, `cwd`. `transcript_path` is written asynchronously and can lag. | [Hooks reference](https://code.claude.com/docs/en/hooks) |
| `UserPromptSubmit` with `decision: "block"` stops the prompt before it reaches Claude; the model never sees it; `reason` is shown to the user and not added to context; `suppressOriginalPrompt` exists. This is Reflex's zero-token path. | [Hooks reference](https://code.claude.com/docs/en/hooks) |
| `PostToolUse` input has `tool_name`, `tool_input`, `tool_use_id`, `tool_response` (shape depends on the tool; Bash returns stdout, stderr, interrupted), optional `duration_ms`. File paths are absolute (backslashes on Windows). | [Hooks reference](https://code.claude.com/docs/en/hooks) |
| `async: true` hooks run in the background without blocking. Exit code 2 blocks; other non-zero codes do not. Hooks run on Windows through Git Bash or PowerShell; exec form (`args`) needs a real `.exe`. | [Hooks reference](https://code.claude.com/docs/en/hooks) |
| Plugins: `.claude-plugin/plugin.json`, `hooks/hooks.json`, `skills/`, `bin/` (on the Bash tool's PATH), `${CLAUDE_PLUGIN_ROOT}` (changes on update, no state there), `${CLAUDE_PLUGIN_DATA}` (persistent). Names starting with `claude-` are reserved. `claude plugin validate` checks manifests. | [Plugin manifest reference](https://code.claude.com/docs/en/plugins-reference) |
| Skills with `disable-model-invocation: true` are left out of the skill listing (zero listing cost). Bundled scripts are executed, not loaded into context. | [Skills docs](https://code.claude.com/docs/en/skills) |
| `claude -p` supports `--output-format json` (includes usage and `total_cost_usd`), `--json-schema` (result in `structured_output`), `--model`, `--max-turns`, `--max-budget-usd`, `--tools`, `--strict-mcp-config`, `--disable-slash-commands`, `--no-session-persistence`, `--system-prompt`, and a `__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__` line to keep a static prompt prefix cached. | [Headless docs](https://code.claude.com/docs/en/headless), [CLI reference](https://code.claude.com/docs/en/cli-reference) |
| `--bare` is recommended for scripts but skips OAuth and needs an API key, so it does not work on a subscription login. | [Headless docs](https://code.claude.com/docs/en/headless) |
| Transcripts live at `~/.claude/projects/<project>/<session-id>.jsonl`; the entry format is internal and changes between versions; default retention 30 days (`cleanupPeriodDays`). | [Sessions docs](https://code.claude.com/docs/en/sessions) |
| Commit and PR attribution is controlled by the `attribution` settings key (`includeCoAuthoredBy` is deprecated). | [Settings reference](https://code.claude.com/docs/en/settings-reference) |

## 5. Building blocks

| Need | Choice | Source and notes |
| --- | --- | --- |
| Local storage | `node:sqlite` | Built into Node, release candidate in Node 24.15+, no native compile. [Node docs](https://nodejs.org/api/sqlite.html) |
| Semantic routing | Hybrid BM25 + embeddings, brute force | The Chrome team's local search rewrite found brute-force scans of about 200 vectors take under 1 ms, recommends combining keyword and semantic search, warns that hard similarity cutoffs caused empty results to spike, and moved to precomputed static vectors for near-instant queries. [Chrome for Developers, Nov 2026](https://developer.chrome.com/blog/mwg-technical-deep-dive) |
| Local embeddings | Transformers.js v4 (`@huggingface/transformers`) | Runs ONNX models in Node with no API key. Keep it out of hook processes (cold load is slow); use a daemon or static vectors. |
| HTTP record and replay | `@mswjs/interceptors` | Low-level interception of http, https, fetch, undici and sockets in Node; vcr-test shows the cassette pattern on top of it. [GitHub](https://github.com/mswjs/interceptors) |
| OS sandbox (optional) | `@anthropic-ai/sandbox-runtime` (srt) | Seatbelt on macOS, bubblewrap on Linux, Windows in alpha with an admin install. Claude Code's own Bash sandbox does not support native Windows. Use as an optional extra layer; the core verifier relies on disposable workspaces and stubbed external effects, which work everywhere. [GitHub](https://github.com/anthropic-experimental/sandbox-runtime), [Claude Code sandboxing](https://code.claude.com/docs/en/sandboxing) |
| UI design | Emil Kowalski's skills | 19 design engineering skills including `emil-design-eng`, `apple-design`, `animate`, `choreograph`, `review-animations`, `break-ui`, `mobile-native`. Install with `npx skills@latest add emilkowalski/skills`. [GitHub](https://github.com/emilkowalski/skills) |

## 6. Competitive landscape (Nov 2026)

| Tool | What it does | Why Reflex is different |
| --- | --- | --- |
| rtk | Compresses shell output before Claude reads it (hook rewrites Bash commands) | Saves per turn; Reflex removes whole turns |
| caveman, claude-token-efficient | Shorter outputs, leaner CLAUDE.md | Same: per-turn savings |
| Serena, code-review-graph, Codedict | Smarter code retrieval so Claude reads less | Context reduction, not task replay |
| claude-code-router | Routes requests to cheaper models | Cheaper tokens, still all the tokens |
| skill-spotter, transcript-mining skill generators | Detect repeated prompts and save them as markdown skills | Claude still executes skills with tokens; Reflex compiles to verified code |
| LOOP Skill Engine (buddyMe) | Record once, replay deterministically | Linear, unvalidated, not Claude Code |
| workflow-use | Deterministic self-healing browser workflows | Browser only |

Reflex's position: **the only Claude Code tool that compiles repeated work into verified, branching, self-healing code with typed AI holes, and measures the savings.** Keep this sentence honest by re-checking the landscape before launch (M11).
