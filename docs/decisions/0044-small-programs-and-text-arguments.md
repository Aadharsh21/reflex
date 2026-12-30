# 0044: Small programs that only edit files, and arguments that are only text

- Date: 2026-12-30
- Status: accepted

## Context

Two chores could not be saved in 1.2.0: adding a translation key to every language file, and moving a docs page with a redirect. Each was tried in the ways Claude may do it (Edit, `sed`, `jq`, `node -e`, Python, PowerShell; 22 variants, made-up repositories, no live sessions). There were four causes:

1. `node -e` and `python3 -c` were always `unknown`, so the verifier did not run them, and the commit after them found nothing to commit. The message then blamed uncommitted files.
2. The sandbox check took any argument that starts with `/` for a path. `echo '/api /reference/api 301' >> _redirects` was refused.
3. "The key cancel with the text Cancel" holds two values that differ by one capital letter. The router put both in the first place, so the saved script asked for a value that was in the request.
4. For "move docs/api.md to docs/reference/api.md", the script also asked for the folder and the page's address.

## Options considered

For small programs:

1. Treat `node -e` as a local write. It can do anything, so this would weaken the effect policy.
2. Run it under Node's permission model. It has no switch for the network in Node 22 and 24, and Python has nothing like it.
3. Read the code, and class it as local only when everything it names is known to stay on the machine. PowerShell scripts are already read this way (`classifyScript`).

For paths: drop the check for `echo` altogether, or name the arguments that are text, per program.

## Decision

- **Small programs** (`core/src/inline-code.ts`): option 3. Allowed are the file and path modules, JSON and text work. Network, other programs, `eval`, the environment, other modules and dynamic imports keep the command `unknown`. So does code the shell fills in, unless it is a loop variable whose values are all written out. A script file (`node build.mjs`) is still `unknown`.
- The command is read again on every run, with the values filled in. Values go into the code through `inCode()`, which escapes quotes, so `Don't` works and a value cannot become code.
- **Text arguments** (`core/src/path-args.ts`): what `echo` and `printf` print, a `grep` pattern, a `sed` or `awk` program, a commit message, `jq --arg`, the value of `Add-Content`. Redirect targets and files a `sed` program writes are still checked. Printed text counts as paths when the command also has something that takes names from text (`xargs`, `read`, `$(...)`).
- An absolute path inside a small program is refused when it is handed straight to a call that is not a text call, or when its first folder is a system folder (`/etc`) or exists on the machine.
- **Router**: exact spelling is matched before spelling that ignores case.
- **Paths**: the folder, the address and the bare name of a typed path are worked out from it.
- When a step that was not run is followed by a failure, the message names that step.

## Consequences

- All 22 variants save, and do the right thing with a value they had not seen. The live eval has not been run again.
- Reading code is meant for code that is what it looks like. Code written to hide what it does (names put together from pieces) could pass. The effect policy has the same limit for shell commands.
- `echo /etc/x > list` in one step and `xargs rm < list` in a later step is no longer stopped at the first step. A list already in the repository was never stopped.
- A read-only `node -p "require('./package.json').version"` now runs in a dry run and without a question.
