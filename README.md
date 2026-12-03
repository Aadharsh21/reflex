# Reflex

Reflex turns work Claude Code has already done into verified scripts that replay for near-zero tokens. Claude is only asked about small, budgeted judgment calls.

Status: early development (M0 to M10 of 12, plus a built-in library; the eval's live run is next). See `docs/plan/STATUS.md`.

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

Author: Aadharsh Arunn. Private and unlicensed.
