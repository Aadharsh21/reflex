# Reflex

> Claude Code does a chore twice. Reflex turns it into a verified script. The third time costs zero tokens.

Inside Claude Code:

```text
/plugin marketplace add Aadharsh21/reflex
/plugin install reflex@reflex
```

Then keep working as usual. After a task you have done more than once, run `rfx suggest`, or type `/reflex:save` right after the task.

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

Full tables, and the two tasks it did not help with: [`docs/benchmarks.md`](docs/benchmarks.md).

## How it works

1. Work in Claude Code as usual. The plugin records what Claude did (commands, edits, outputs), locally, with secrets redacted.
2. `rfx suggest` (or `/reflex:save`) finds a task you did more than once and compiles it into a readable TypeScript script with typed parameters.
3. The script is verified by replaying it against the recorded runs before it is saved.
4. Next time, type `rfx <the task in plain words>` in Claude Code. The router picks the script and runs it with no model call. Small judgment steps get a budgeted `claude -p` call, and pushes or other external steps ask first.

Twenty built-in scripts work from day one (`commit`, `pr`, `changelog`, `release`, `ci-failure`, `affected-tests`, `standup` and more), and `rfx ui` opens a local dashboard of the tokens you saved in your own sessions.

## Where it does not help

- Work that needs fresh judgment each time, such as a new bug or an open-ended review. Reflex declines those and leaves them to Claude.
- The first two runs of a chore cost full price; savings start from the third, after a one-time compile of about 2,000 tokens.

Status: early (v0.1). See `docs/plan/STATUS.md`. Bug reports and "it compiled the wrong thing" examples are very welcome as issues.

## Try it from a clone

```bash
pnpm install
pnpm build            # typecheck and bundle the plugin
pnpm test

# Record sessions with the plugin loaded
claude --plugin-dir packages/plugin

# Then, from any repo
node <path-to-reflex>/packages/plugin/dist/rfx.mjs sessions
```

Inside Claude Code the plugin puts `rfx` on the Bash tool's PATH. Outside it, add `packages/plugin/bin` to your PATH (it has `rfx`, `rfx.cmd` and `rfx.ps1`).

## Commands so far

| Command | What it does |
| --- | --- |
| `rfx sessions` / `rfx show <id>` | list captured sessions, print one as episodes and actions |
| `rfx pause` / `rfx resume` / `rfx forget <id>` | control and delete capture |
| `rfx doctor` | check the setup (`--live` also tests `claude -p`) |
| `rfx save [task]` or `/reflex:save [name]` | turn the last task you did with Claude into a verified script |
| `rfx save --merge <script>` / `rfx save --new` | fold a near-duplicate task into an existing script, or keep it separate |
| `rfx suggest` | list tasks you did more than once that Reflex can turn into one script (also shown once at the end of a turn) |
| `rfx <task>` typed in Claude Code (or a terminal) | run the script that does the task, with no model call; `rfx yes` confirms a push or other external step |
| `/reflex:run <task>` | the same, as a slash command |
| `rfx tweak <name> "also run the e2e tests"` | change a script in words; checked against its recorded runs and saved as a new version |
| `rfx chain <name> <a> <b> <c>` | make one script that runs others in order, passing outputs on (type-checked when made) |
| `rfx on git:post-commit run <script>` | run a script on a git hook, a file change (`file:<glob>`), a schedule (`schedule:"0 9 * * 1"`) or when Claude finishes a turn (`claude:stop`); `rfx watch` runs file and schedule triggers |
| `rfx rollback <name>` | put back a script's previous version (after a repair or merge) |
| `rfx import` or `/reflex:import` | read past Claude Code sessions on this machine (last 30 days) and suggest scripts for tasks you repeated (`--here`, `--days N`, `--dry-run`) |
| `rfx accept <id>` / `rfx dismiss <id>` | save a suggested repeat as a verified script, or never offer it again |
| `rfx commit`, `rfx check`, `rfx release minor` ... | 20 built-in scripts work from day one: `context`, `repo-map`, `catch-up`, `affected-tests`, `check`, `format`, `commit`, `pr`, `sync`, `clean-branches`, `standup`, `changelog`, `release`, `ci-failure`, `rename-symbol`, `env-check`, `log-summary`, `csv-profile`, `dedupe-files`, `organize`. Plain words work too (`rfx why did CI fail`) |
| `rfx ui` | the dashboard: savings measured from your own sessions, scripts, runs step by step, AI step costs, suggestions and settings (local, opens only from the link it prints) |
| `rfx builtins [on\|off] [name]` / `rfx eject <name>` | list or switch the built-in scripts; copy one into your library to change it (your own script of the same name always wins) |
| `rfx new <name>` | scaffold `.reflex/scripts/<name>/script.ts` (`-g` for the global library) |
| `rfx run <name> --key value` | run a script (`--dry-run`, `--yes` to allow external effects) |
| `rfx list`, `rfx edit`, `rfx rm`, `rfx runs` | manage scripts and runs |
| `rfx resume <run-id>` | continue a failed or killed run from its failed step |

## Requirements

Node.js 24 or newer. On Windows, Git for Windows (scripts replay Bash commands through Git Bash, as Claude Code does).

## Licence

[Functional Source License 1.1, Apache 2.0 future licence](LICENSE.md) (FSL-1.1-ALv2). Copyright 2026 Aadharsh Arunn. You can use, modify and share Reflex for any purpose except a competing commercial product. Each release becomes Apache 2.0 two years after it is published.
