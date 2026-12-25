# Reflex

> Claude Code does a chore twice. Reflex turns it into a verified script. The third time costs zero tokens.

Reflex is a Claude Code plugin. It records what Claude does in your repositories, notices when you ask for the same kind of task again, and compiles the recorded runs into a readable TypeScript script with typed parameters. Before a script is saved, Reflex replays it against the recorded runs in a sandbox and keeps it only if it does exactly what Claude did. After that, `rfx <the task in plain words>` runs the script straight from the prompt, with no model call. The few steps that really need judgment get a small, budgeted Claude call; pushes and other outside effects always ask first.

Already use Claude Code? Install Reflex and type `rfx import`. It looks through your last 30 days of sessions, on your machine and with no model call, and lists the chores you already repeat.

**[Try it in your browser](https://reflex-pi-jade.vercel.app)**, or [install it](#install).

![Claude Code bumps a version twice, Reflex saves the task as a script, and the third version bump runs in 0.6 seconds with zero tokens](docs/demo.gif)

*A real session on Windows. Claude's two runs took 194k and 120k tokens, most of them cached input; the replay took none. Waits are sped up where marked, and the replay is in real time.*

## Numbers

Measured 2026-12-07 with the eval harness in this repo (`pnpm eval`): 12 everyday chores, each in its own fixture repository. Claude Code did each chore twice from scratch, Reflex compiled the two runs into a script, then a third, held-out variant was run.

| What was measured | Result |
| --- | --- |
| Tokens for the held-out runs, whole suite | 148,654 with Reflex vs 991,025 with Claude alone (85% fewer) |
| Held-out runs done right, of compiled tasks | 10 of 10 |
| Held-out runs that used zero model tokens | 10 of 10 |
| Times the router ran the wrong script | 0 |
| Capture hook p95 / routing hook p95 | 3.54 ms / 85.28 ms |
| Tasks Reflex declined because they need fresh judgment | 2 of 12 |

Every task, the two it did not help with, and how to reproduce the run: [`docs/benchmarks.md`](docs/benchmarks.md).

## Install

You need [Claude Code](https://code.claude.com/docs), Node.js 24 (22.18 or newer in the 22 line also works), and on Windows [Git for Windows](https://git-scm.com/download/win) (scripts replay Bash commands through Git Bash, as Claude Code does).

In a terminal:

```sh
claude plugin marketplace add Aadharsh21/reflex
claude plugin install reflex@reflex
```

Or in one step inside a Claude Code session (2.1.275 or newer): `/plugin install reflex --marketplace Aadharsh21/reflex`. Restart Claude Code so the hooks load, then type this into the Claude Code prompt:

```text
rfx doctor
```

Every line should read pass. A warning comes with the fix to apply. Prompts that start with `rfx` are answered by Reflex itself, so they cost no tokens.

To update later: `claude plugin marketplace update reflex`, then restart Claude Code.

## Quick start: your first script in under 10 minutes

1. **Find what you already repeat.** Type this into the Claude Code prompt:

   ```text
   rfx import
   ```

   Reflex reads your Claude Code sessions from the last 30 days and lists the tasks you did more than once, each with an id. Nothing leaves your machine and no model is called. If nothing repeats yet, it shows a built-in script at work on your repository instead.
2. **Save one.** Type `rfx accept <id>`. Reflex compiles the recorded runs into a script and replays it in a sandbox. It saves the script only if it does what Claude did, and otherwise names the step that blocked it and what to try.
3. **Run it for zero tokens.** Next time, type the request with `rfx` in front:

   ```text
   rfx bump the version to 1.6.0
   ```

   The router picks the script, fills the parameters from your words and runs it. Claude is never called. A push or another outside effect stops and shows what it would do; `rfx yes` goes on, `rfx no` stops.

**Nothing found?** Reflex also records from now on. Ask Claude Code for something you do often, for example *"bump the version to 1.4.0 and add a changelog entry"*, and later for the same thing with a different value (*"the same with 1.5.0"* is enough). Reflex mentions the repeat at the end of a later turn; `rfx suggest` shows it right away. To keep a task you did only once, type `/reflex:save` right after it.

Scripts live in `.reflex/scripts/<name>/script.ts` in the repository (or in your global library with `-g`). They are plain TypeScript you can read and edit, and they type-check in your editor: Reflex writes `.reflex/tsconfig.json` and the runtime types next to them. Scripts that import `node:` modules also need `@types/node` in the repository.

Twenty built-in scripts also work from the first minute: type `rfx commit`, `rfx standup`, `rfx why did CI fail` or `rfx affected-tests`.

## How it works

```mermaid
flowchart LR
  A[Claude Code session] -->|hooks, secrets redacted| B[Local journal]
  B --> C[Episodes of actions]
  C -->|repeats found| D[Compiler]
  D --> E[Verifier: replay in a sandbox]
  E -->|same result as the recorded runs| F[Script library]
  G["rfx &lt;task&gt;"] --> H[Router]
  F --> H
  H -->|no model call| I[Run]
  I -.->|judgment step| J["Budgeted claude -p call"]
  I -.->|script broke| K[Heal and re-verify]
```

1. **Capture.** Plugin hooks record each tool call (commands, reads, edits, outputs) into a local journal, with secrets redacted before anything is written. Nothing leaves your machine.
2. **Compile.** Runs of the same task are aligned step by step. What stays the same becomes code; what changes becomes a typed parameter, a value read at run time, or, only when nothing else fits, a small AI step.
3. **Verify.** The script is replayed against every recorded run in a sandboxed clone with dead remotes. It is saved only if it changes the same files in the same way. External effects are never executed during verification.
4. **Route.** `rfx <task>` matches your words to a script (BM25 plus phrase matching, no embeddings) and runs it from the prompt hook, so the request never reaches the model.
5. **Heal.** If a script breaks because the repository changed, Reflex makes one capped repair, checks it against the recorded runs again, and rolls back if it still fails.

## Where it does not help

- Work that needs fresh judgment each time, such as a new bug or an open-ended review. Reflex declines those and leaves them to Claude.
- The first two runs of a chore cost full price. Savings start from the third, after a one-time compile of about 2,000 tokens.
- Tasks that use MCP servers or web tools are not compiled yet.

## Commands

All of these work in a terminal, and the everyday ones also work typed into the Claude Code prompt.

| Command | What it does |
| --- | --- |
| `rfx <task>` | run the script that does the task, with no model call; `rfx yes` confirms a push or other outside step |
| `/reflex:run <task>` | the same, as a slash command |
| `rfx suggest` / `rfx accept <id>` / `rfx dismiss <id>` | list repeated tasks Reflex can turn into a script, save one, or never offer it again |
| `rfx save [task]` or `/reflex:save [name]` | turn the task you just did into a verified script |
| `rfx save --merge <script>` / `rfx save --new` | fold a near-duplicate task into an existing script, or keep it separate |
| `rfx import` or `/reflex:import` | read your past Claude Code sessions on this machine (last 30 days) and suggest scripts for tasks you repeated |
| `rfx tweak <name> "also run the e2e tests"` | change a script in words; checked against its recorded runs and saved as a new version |
| `rfx chain <name> <a> <b> <c>` | one script that runs others in order, passing outputs on (type-checked when made) |
| `rfx on git:post-commit run <script>` | run a script on a git hook, a file change (`file:<glob>`), a schedule (`schedule:"0 9 * * 1"`) or when Claude finishes a turn (`claude:stop`); `rfx watch` runs file and schedule triggers |
| `rfx rollback <name>` | put back a script's previous version |
| `rfx ui` | local dashboard: tokens saved in your own sessions, scripts, runs step by step, AI step costs, suggestions and settings |
| `rfx builtins [on\|off] [name]` / `rfx eject <name>` | list or switch built-in scripts; copy one into your library to change it |
| `rfx new <name>` / `rfx run <name> --key value` | write a script by hand and run it (`--dry-run`, `--yes` to allow outside effects) |
| `rfx list`, `rfx edit`, `rfx rm`, `rfx runs`, `rfx resume <run-id>` | manage scripts and runs; resume a failed run from its failed step |
| `rfx sessions` / `rfx show <id>` / `rfx pause` / `rfx resume` / `rfx forget <id>` | see and control what is recorded |
| `rfx doctor` | check the setup (`--live` also tests a `claude -p` call, `--terminal` sets up `rfx` outside Claude Code) |

Built-in scripts: `context`, `repo-map`, `catch-up`, `affected-tests`, `check`, `format`, `commit`, `pr`, `sync`, `clean-branches`, `standup`, `changelog`, `release`, `ci-failure`, `rename-symbol`, `env-check`, `log-summary`, `csv-profile`, `dedupe-files`, `organize`. Eighteen never call a model; `commit` and `pr` make one small call on a compressed diff, and skip it when the answer is clear.

### `rfx` in a terminal

Inside Claude Code, `rfx` works in the prompt. To use it in a terminal as well, or in Claude Code's shell mode (`! rfx list`), type this once into the Claude Code prompt:

```
rfx doctor --terminal
```

It prints the command that adds `~/.reflex/bin` to your PATH. That folder always starts the installed version, so plugin updates need nothing more. If you added the plugin's own `bin` folder to PATH before, remove it: that folder no longer exists.

## Configuration

Environment variables, all optional:

| Variable | Effect |
| --- | --- |
| `REFLEX_HOME` | where Reflex keeps its journal, database and global scripts (default `~/.reflex`) |
| `REFLEX_HOLE_BUDGET_USD` | most a single run may spend on AI steps (default `0.50`; each step is capped at `0.05`) |
| `REFLEX_NO_LLM=1` | never call a model: no AI steps, naming, repairs or tweaks |
| `REFLEX_NO_HEAL=1` | report broken scripts instead of repairing them |
| `REFLEX_NO_LEARN=1` | always ask for AI-step answers instead of learning ones that never change |
| `REFLEX_NO_BUILTINS=1` | hide the built-in scripts |
| `REFLEX_IMPORT_OFFER=off` | do not offer `rfx import` after a fresh install (`rfx import --never` does the same) |
| `REFLEX_NUDGE=off` | do not hint at a matching script when a prompt has no `rfx` prefix |
| `REFLEX_CONTEXT=off` | do not hand Claude the saved project snapshot at session start |
| `REFLEX_BASH` / `REFLEX_POWERSHELL` | the shell to replay commands with, when it is not found on its own |

Per repository: a `.reflexignore` file (gitignore syntax) keeps paths out of the recordings; one line with `*` turns recording off for that repository. `rfx pause` stops recording everywhere until `rfx resume`.

## FAQ

**Does Reflex send my code anywhere?**
No. Recordings stay in `~/.reflex` on your machine, with secrets redacted before they are written. The only model calls are your own `claude -p` calls (for AI steps, the optional naming of a new script, and repairs), on your Claude subscription, with the recorded data wrapped as data. Details: [PRIVACY.md](PRIVACY.md).

**Do I need an API key?**
No. Reflex calls Claude through `claude -p`, the Claude Code you are already signed in to.

**What if a script does the wrong thing?**
It cannot be saved unless it reproduces every recorded run exactly. Pushes, publishes and network writes always stop for a `rfx yes`. `rfx run <name> --dry-run` shows every step without changing anything, and `rfx rollback <name>` puts back the previous version.

**Does it work on Windows?**
Yes. Windows is a first-class platform: tasks Claude did through PowerShell compile to PowerShell steps, and Bash steps run through Git Bash. CI runs on Windows and Linux on every push, and macOS weekly.

**How do I remove it?**
`claude plugin uninstall reflex@reflex`. Delete `~/.reflex` to remove the recordings, and `.reflex/` in a repository to remove its scripts.

## Build from source

```sh
pnpm install
pnpm build    # type-check, bundle the plugin, editor types and built-in script cards
pnpm test
claude --plugin-dir packages/plugin   # run Claude Code with this checkout's plugin
```

Plans, design and decisions live in [`docs/plan`](docs/plan) and [`docs/decisions`](docs/decisions). Bug reports and "it compiled the wrong thing" examples are very welcome as issues.

## Author

Built by [Aadharsh Arunn](https://github.com/Aadharsh21).

## Licence

[Functional Source License 1.1, Apache 2.0 future licence](LICENSE.md) (FSL-1.1-ALv2). Copyright 2026 Aadharsh Arunn. You can use, modify and share Reflex for any purpose except a competing commercial product. Each release becomes Apache 2.0 two years after it is published.
