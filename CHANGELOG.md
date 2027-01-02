# Changelog

## 1.2.5 (2027-01-01)

- **Security (Windows):** a value with a backslash and a quote could still run as code in some saved tasks with a small program, because Git Bash drops every second backslash of a command. Commands now reach Git Bash unchanged. Tasks do not have to be saved again for this.
- On Windows, a text with backslashes (`C:\new`) is written as you typed it, also when it ends in one.

## 1.2.4 (2026-12-31)

- In tasks that change a JSON file with `sed`, a text with double quotes or a backslash (`Don't "wait"`) is escaped for JSON. Before, it left an invalid file and Reflex still showed ✓. Tasks with `sed` have to be saved again for this.

## 1.2.3 (2026-12-31)

- **Security:** a value you give is always treated as text, also in tasks saved with a small program (`node -e`, `python3 -c`) or a `sed` or `awk` command. Before, a crafted value could run as code in some of these scripts and change local files or run another program. Save these tasks again: those with a `sed` or `awk` command from any earlier version, and those with a small program from 1.2.1 or 1.2.2.
- Keys such as `cart.free-shipping` work in scripts that write `json.cart.promo = ...`.
- A text with `/`, `&` or a backslash works in scripts that use `sed`.
- A `sed` script that runs another program (its `e` command) now always asks first.
- Tasks where Claude changes folder in one step and relies on it in a later one can be saved. Before, Reflex ran the later step in the main folder and refused to save.
- When a recorded step cannot be repeated, the advice no longer says that files were not committed when they were. A step that used a folder outside the repo is named as the cause.

## 1.2.2 (2026-12-31)

- When Claude adds a key to JSON files with the Edit tool, the script takes the key and the text from your request. Before, it could add the recorded key a second time and report success.
- Reflex does not run a script that has no parameter for a value in your request. It names the value instead.
- Fixed: `rfx accept` stopped with a syntax error when a value came from a nested part of a JSON file.
- A step stops when its `node`, `python`, `perl` or `sed` command fails. Before, a later command in the same step could hide it.
- Tasks where Claude first went to a folder by its full path (`cd /c/work/repo/src && ...`) can be saved.
- Dotted names such as `cart.shipping` are read as values, so they no longer lead to "Not sure which script you mean".
- Quotes inside a quoted value (`"Say \"hi\""`) are kept.

## 1.2.1 (2026-12-30)

- Tasks that edit files with a small program (`node -e`, `python3 -c`, or either with a heredoc) can be saved, such as adding a translation key to every language file. The program must only work on local files; anything else still asks first.
- Tasks that write site addresses can be saved, such as moving a docs page and adding `/api /reference/api 301` to `_redirects`. Reflex took the address for a file outside your project.
- A request with two values that differ only by a capital letter ("the key cancel with the text Cancel") fills in both.
- When you move a file, the script works out its folder and page address from the path you type.
- On Windows, PowerShell steps that write text starting with one of your values can be saved.
- When Reflex can't tell what a step does, it names that step. It used to blame the commit after it.

## 1.2.0 (2026-12-25)

- After a fresh install, Reflex offers to look for tasks you already repeat, at the start of up to three sessions and in `rfx doctor`. It reads nothing until you type `rfx import`. `rfx import --never` or `REFLEX_IMPORT_OFFER=off` ends the offer.
- `rfx import` leads with the task you did most often. When it finds nothing to save, it shows your recent work from the built-in `standup` and names built-ins that work in the folder you are in.
- `rfx import` typed in Claude Code goes on in the background when your history takes longer to read than the prompt may wait. Before, it was cut off after 27 seconds with no answer.
- When a task can't be saved, Reflex names the step that blocked it and what to try. If your runs don't fit one script but one of them works alone, it gives you the command that saves that one.
- Fixed: `rfx accept` crashed with "must export default defineReflex" when one of the runs used an MCP or web tool.

## 1.1.0 (2026-12-24)

- Reflex runs on Node.js 22.18 and newer 22.x versions as well as on 24. `rfx doctor` no longer fails there.
- The README starts with `rfx import`, which finds the tasks you already repeat.
- The plugin's code is no longer minified, so you can read what you install. Each file stays under 256 KiB.
- The plugin folder has its own README and an icon, as Anthropic's plugin directory asks.
- Reflex can be installed from claude.ai and in Cowork: the plugin no longer has a `bin` folder, which they refuse. Typing `rfx ...` in the prompt and the slash commands work as before. To use `rfx` in a shell, run `rfx doctor --terminal` once.
- `rfx doctor` recognizes a plugin that was added on claude.ai.
- [PRIVACY.md](PRIVACY.md) says what is recorded, where it is kept and how to delete it.
- `z.locales` in scripts now has English only.

## 1.0.1 (2026-12-22)

Safety:

- `rfx --dry-run` no longer runs some commands that change things. `find -delete`, `find -exec <command>`, `fd -x`, `awk` and `sed` that write files or run commands, `sort -o`, `yq -i`, `git diff --output`, `git config --unset` and `git reflog expire` were treated as reads; they are now classified by what they do. A push hidden in `find -exec` asks first, like any other push.
- More secrets are removed from recordings: GitLab, Hugging Face, DigitalOcean and SendGrid tokens, `--password <value>` flags, `curl -u user:password`, and `password: <value>` lines in config files.

Repeats:

- "The same with 1.5.0" after a finished task counts as a repeat of it, so Reflex can offer a script.
- A run in which Claude first looked at an existing tag or branch (`git tag -n v1.3.0`, `git branch --contains main`) can be saved. Verification used to take the look for creating it, removed the tag from its sandbox, and answered "Not saved: inconclusive".
- A version bump compiles when Claude changed a file without reading it first, or found the old version by searching for it. The old version is read from the file each time; before, it stayed fixed in the script and the save was rejected.
- On Windows, runs of one task can be saved when one used `sed` and the other edits. The two leave different line endings on disk, which git treats as the same file; verification now does too, only where git is set to (`core.autocrlf`).
- PowerShell steps end with the same exit code Claude Code records. A command whose last cmdlet had a silenced error (`-ErrorAction SilentlyContinue`) used to count as failed on replay, so the runs could not be saved.
- Step names no longer keep the version of the recorded run ("tag v1.5.0").
- `rfx accept` and `rfx save` typed in Claude Code go on in the background when checking takes longer than the prompt may wait. Send the same line again to see the result. Before, they were cut off after 27 seconds and nothing was saved.
- The reply to `rfx accept` no longer says "no tokens used": naming a new script may take one small Claude call.
- Compiled scripts that insert text stop with "Already done with these values" when their changes are already there. Scripts saved before 1.0.1 get this when they are compiled again.
- Typing the same `rfx` request again within 10 minutes of a successful run asks for `rfx yes` first.
- If a prompt has several `rfx` lines, the first one runs and the reply lists the others as not run.
- Compiled scripts no longer copy Claude's co-author line, "Generated with Claude Code" footer or session link from the recorded commit into yours. Co-authors who are people stay. Scripts saved before 1.0.1 keep the lines until they are compiled again.
- File names Claude used in every recorded run stay as they are in the script. Before, Reflex could look them up in a search result in a way that only worked for one run's values, so a repeat done with `sed` once and PowerShell once was not saved.
- A version you type is always the `--version` parameter, never `--version2` or `--andName`.

Setup:

- `rfx doctor --terminal` sets up `rfx` for your own terminal in a folder that stays the same across plugin updates. `rfx doctor` warns when a terminal would start a different version.
- Git hooks made with `rfx on git:...` keep working after a plugin update. Turn older ones off and on once.
- The recorded commit is right in git worktrees and in repositories with packed refs.

Dashboard:

- `rfx ui` has the look of the landing page: orange and black, with a light theme behind a toggle. It no longer follows the system setting.
- Long AI step names, Settings and script details fit on a phone, and the chosen Dollars/Tokens and status options are highlighted.

## 1.0.0 (2026-12-21)

First public release.

- Install from the plugin marketplace: `claude plugin marketplace add Aadharsh21/reflex`, then `claude plugin install reflex@reflex`. The README has a quick start from install to a first zero-token script.
- Scripts type-check in your editor. When Reflex writes a script it puts the runtime and kit types, and a `tsconfig.json` that points at them, next to your script library (`.reflex/` in a repository). Nothing to install; a `tsconfig.json` you changed is left alone.

- Words Claude wrote the same way in every run (like `ADD COLUMN` in a migration) stay as plain text in the script. Before, Reflex could read them from a file only one run had, so the script failed on the next run.
- Verification no longer passes a check it couldn't actually make. If a recorded run had a step Reflex couldn't reproduce in its sandbox, the result counts as inconclusive, not as a match.
- Verification never writes outside its sandbox. A recorded command that would change files at an absolute path elsewhere (for example `~/Desktop` or `C:\Windows`) is stopped and not run.
- Scripts can search like Claude does. `fs.grep` (runtime API 1.2.0) and `fs.glob` steps replay Claude's Grep and Glob calls, and values come from what they find, such as the current version or the next migration number.
- Bash `for` loops, `if` branches and `while` loops are classified by the commands inside them, so a read-only loop (`for f in migrations/*; do cat "$f"; done`) is a read, not an unknown step that can only be replayed.
- A command that starts with `cd <subfolder> &&` keeps its `cd`. Before, Reflex could drop it on Windows, so the step looked for files in the wrong folder and the task did not compile.
- More tasks compile from real Windows sessions:
  - a file Claude read and wrote back sorted (and deduplicated) is sorted at run time;
  - a section added under a heading still applies when the file has no blank line after it;
  - output of a read-only command that exited non-zero (`ls` of a folder not made yet) is used, not ignored;
  - values inside the quoted strings of small PowerShell scripts (`foreach` with `[IO.File]`) become parameters;
  - a list written from `git log` can leave out a column, such as the date.
- Compiled PowerShell steps that put a value inside a quoted message (for example `git commit -m "chore(release): 1.2.1"`) now pass it as one argument. Before, real PowerShell split it into several and the command failed.
- Better PowerShell support on Windows:
  - here-string commit messages and `if ($?) { ... }`;
  - quoted text with brackets;
  - small `foreach` / `[IO.File]` scripts, which can now be verified.
- New things Reflex compiles:
  - edits anchored on what the previous run added, read as the newest entry;
  - `sed` patterns with escaped versions;
  - a full-file write that only added to the file, which becomes an insert.
- `pnpm eval` keeps each run's recording, and `pnpm eval:fixtures` turns a live eval into offline test fixtures.

- Repeated tasks compile far more often when Claude takes different steps each time:
  - Runs of the same request with different values count as one task.
  - Reflex builds a script from each run and keeps the one that reproduces the others.
  - It finds the next migration number from a folder listing.
  - It writes "- hash subject (author)" lists straight from `git log`, with no AI.
  - It finds the place to append in a file or table even when that place moved between runs.
- Verification never runs a recorded command in your real repository. Commands Claude prefixed with `cd "<your repo>" &&` used to do that during verification.
- Scripts no longer fail verification after Reflex renames their parameters.

- `rfx ui`: a local dashboard of what Reflex saved you, measured from your own Claude Code sessions (what Claude spent on a task, from its transcript, against what the script spent), with your scripts, every run step by step, what AI steps cost, suggestions and settings. It opens only from the link it prints, and only on this machine.
- Four more built-in scripts that answer the questions a new session spends tokens on: `rfx context` (tools, versions, exact test, lint and build commands, layout and languages), `rfx repo-map` (the files the rest of the code uses most, with their functions and types, in about 2,000 tokens), `rfx catch-up` (what landed on main since you last looked: pull requests, features, fixes, breaking changes, tags and dependency changes) and `rfx affected-tests` (runs only the tests your changes can reach).
- After you run `rfx context` once in a repo, Claude gets a short project snapshot at the start of each session there, and it refreshes itself when the repo changes. `REFLEX_CONTEXT=off` turns it off.
- `pnpm eval`: measures Claude Code doing 12 everyday chores from scratch against Reflex replaying them, and writes `docs/benchmarks.md` with the results, a chart, and where Reflex does not help. It prints how many Claude Code runs it will make before running, and stops and resumes cleanly at a usage limit.
- More repeated tasks compile without AI: values next to regex escapes (`sed 's/\bold\b/new/'`), values inside heredocs (`cat >> file <<'EOF'`, multi-line commit messages), files that paste a command's output (a report of `git log`), and runs whose `echo` lines differ only in what they print are all handled now.
- Windows: scripts that edit files saved with Windows line endings now replay, and verification no longer depends on the machine's git line-ending setting.
- 16 built-in scripts work from the first day, no recording needed: `rfx check` runs your project's own format, lint, type and test commands and shows only what failed; `rfx format` formats and applies safe lint fixes; `rfx commit` writes the message in your repository's style from a compact summary of the diff (no AI at all for formatting-only changes or dependency bumps); `rfx pr` writes the pull request and opens it after you say yes; `rfx sync`, `rfx clean-branches` (also squash-merged branches, with restore commands), `rfx standup`, `rfx changelog`, `rfx release` (next version from your commits, version files, changelog, tag, then push and GitHub release after a yes), `rfx ci-failure` (just the errors from the failed GitHub Actions run), `rfx rename-symbol` (every case style, plurals and file names), `rfx env-check` (names only, never values), `rfx log-summary` and `rfx csv-profile` (files of any size), `rfx dedupe-files` and `rfx organize` (with undo). Reports for Claude to read later go to `.reflex/out/`.
- `rfx builtins` lists them and switches them on or off; `rfx eject <name>` copies one into your library so you can change it. A script of your own with the same name always wins.
- When `rfx <task>` is not sure but one script clearly fits, it asks "Did you mean ...?" and `rfx yes` runs it.
- Scripts can declare what they need (a git repository, a file, a program); they are not offered where it is missing, and `rfx run` says what is missing.
- Moving many files outside the working folder asks once per step instead of once per file.
- `ruff format` is now known to change files, and Maven, Gradle and dotnet commands no longer ask for confirmation unless they publish.
- Claude Code plugin that records sessions locally with secrets redacted (`.reflexignore` and `rfx pause` to opt out).
- `rfx sessions`, `rfx show`, `rfx forget`, `rfx doctor`.
- Sessions split into episodes of normalized actions, each with an effect class; exploration steps marked.
- Runtime SDK for scripts (`defineReflex`, `sh`, `fs`, `http`, `step`) with dry runs, an effect policy that asks before anything external, and resumable runs.
- `rfx save` and `/reflex:save`: compile the task you just did into a script, verified in a sandbox before it is saved. Parameters come from what you typed; prose written from earlier output becomes an AI hole.
- Windows: tasks Claude ran through its PowerShell tool can be saved and replayed (scripts use `ps` steps).
- `rfx new`, `rfx run`, `rfx list`, `rfx edit`, `rfx rm`, `rfx runs`, `rfx resume <run-id>`.
- Repeats: a task you do twice is offered once, at the end of a turn, as one script. `rfx suggest`, `rfx accept <id>`, `rfx dismiss <id>`. What changed between the runs becomes parameters, dates, values read from earlier output, or AI holes; a step only some runs needed becomes an `if`. The script is verified against every run before it is offered.
- `rfx chain`: combine scripts into one that runs them in order, passing each one's output to the next. Wiring mistakes are caught when you make the chain.
- Triggers: run a script after a commit, when files change, on a schedule, or when Claude finishes a turn (`rfx on ...`, `rfx watch`). Anything external in a triggered run waits for you.
- After a run, Reflex mentions the script you usually run next.
- `rfx tweak <name> "<change>"`: describe a change and Reflex makes it, shows the diff, checks that the script still does everything it did, and saves it as a new version.
- AI decisions that always come out the same are learned: after a few runs they stop calling Claude ("learned, no tokens"), with an occasional re-check.
- Scripts repair themselves: when a run fails because something changed (a renamed file, a new flag), Reflex asks Claude once for a small fix, keeps it only if it still reproduces the recorded runs and finishes the run, and otherwise leaves the script as it was. Temporary errors are retried; things only you can fix (uncommitted work, sign-in) are explained instead. `rfx rollback <name>` undoes a fix; `--no-heal` turns it off for a run.
- AI holes in scripts now run: each one is a small, cached `claude -p` call on your subscription with a hard budget, and every run shows what it cost. `rfx doctor --holes` tests all five kinds live.
- Step names show the value used ("Bump patch version"), not a placeholder.
- Type `rfx <task>` in Claude Code, like `rfx tag v2.5.0 and push it`: Reflex runs the matching script and shows the result without calling the model. Before a push or other external step it shows the command and waits for `rfx yes`. Unclear requests get a short list of likely scripts instead of a guess. `rfx list` and other commands work as prompts too.
- When an ordinary prompt clearly matches a script, Claude gets a one-line hint to run it instead of redoing the steps.
- `rfx <task>` works in a terminal as well.
- `rfx import` and `/reflex:import`: look through past Claude Code sessions on this machine (even from before Reflex was installed) for tasks you repeated, and suggest them as scripts. History stays local and goes through the same redaction and ignore rules.
- `rfx save` notices when a task matches a script you already have and offers `--merge` (one script for both, old version kept) or `--new`.
- Fixed: a command that exits without reading its input no longer crashes a script run.
- Fixed: running `rfx` while another `rfx` is busy no longer fails with "database is locked".
