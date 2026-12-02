# 0021: Chains, triggers and next-step suggestions

- Date: 2026-12-02
- Status: accepted. Tested end to end; not yet tried live.

## Chains (F8.1)

- A chain is an ordinary script made by `rfx chain <name> <a> <b> <c>`: each step is `call("<script>", params)`, a new runtime function the CLI provides (it finds the script, runs it with its own effects policy, and returns what it returns).
- Scripts can declare `output` (a zod schema); the runtime checks every run's return value against it.
- When the chain is made, each script's parameters are wired by name to earlier outputs, and types are checked (an enum fits a string; a number does not fit a string). Anything not supplied by an earlier output becomes a chain parameter. Mismatches are errors at `rfx chain`, and nothing is written.
- Steps of a chain are steps, so `rfx resume` skips finished scripts. A held external step inside any script holds the whole chain. Nesting is capped at 5.

## Triggers (F8.2)

Options for schedules: the OS scheduler (Task Scheduler, launchd, cron) or a Reflex process. The OS route needs per-platform installers and admin-style changes on the user's machine; a foreground `rfx watch` is simple, visible, and the same on every OS. Decision: `rfx watch` for file and schedule triggers now; OS scheduler integration can come later behind the same trigger list.

- Triggers live in the repo, in `.reflex/triggers.json`: `rfx on <event> run <script> [--param value]`, `rfx off <id>`, `rfx triggers`.
- `git:<hook>` (post-commit, post-merge, post-checkout, post-rewrite, pre-commit, pre-push): `rfx on` adds a marked block to the hook (keeping anything already there) that starts `rfx trigger` in the background and never blocks or fails git. `rfx off` removes only that block.
- `file:<glob>`: `rfx watch` uses Node's recursive `fs.watch`, ignores .git, node_modules and .reflex, debounces bursts, and ignores changes while a triggered script runs (so a script cannot trigger itself).
- `schedule:<cron>`: five-field cron in local time, checked by `rfx watch` (every 20 s), firing at most once per minute.
- `claude:stop`: the async Stop hook starts `rfx trigger claude:stop` in the background when the repo has such a trigger.
- Triggered runs are unattended: no confirmation prompt even with a terminal, no healing (it would spend usage nobody asked for). An external effect holds the run; it is listed by `rfx triggers` and mentioned once at the end of the next Claude Code turn with the `rfx resume <id> --yes` command. Every triggered run is logged in `~/.reflex/triggers.log`.

## Next-step suggestions (F8.3)

- From run history: after a successful live run of A, if B started within 30 minutes of A ending (and before A ran again) after at least 3 of A's last 20 runs, and at least half of them, Reflex prints "You usually run B next". Also shown after `rfx <task>` prompts.
- `rfx dismiss-next A B` stops it for good.

## Consequences

- Chains are only as typed as their scripts: scripts without `output` can still be chained, but nothing downstream can take their values.
- File and schedule triggers only fire while `rfx watch` runs; that is stated when the trigger is made.
