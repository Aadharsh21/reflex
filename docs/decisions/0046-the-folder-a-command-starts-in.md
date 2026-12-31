# 0046: The folder a command starts in

- Date: 2026-12-31
- Status: accepted

## Context

Claude's shell keeps its folder between commands. In a live run on Windows (1.2.2), Claude looked at the files with `cd src/locales && head ... && ls`, and a later step ran `node -e '...'` with file names relative to `src/locales`. Every step of a script starts at the repo, so the program did not find `en.json` and the task was refused. The advice said to commit files first, although everything was committed.

## Options considered

- One shell for the whole script. Steps would depend on each other in ways the script does not show, and resuming or healing a single step would need the folder anyway.
- A `cwd` option on each step. The effect classes, the sandbox check and the comparison of runs read the command, so each would have to learn about the option.
- Write the folder into the command as `cd <folder> &&`, a form all of them already handle.

## Decision

- The hook reports the shell's folder after each command. A command started in the folder of the line before it, also across requests (`segment.ts`).
- A command that started in a subfolder gets `cd <folder> &&` in front (`;` in PowerShell, and before a `&` list). A relative `cd` of its own is joined with it: `cd ../.. && git add -A`, run in `src/locales`, is `git add -A`. A `cd` to a full path stays as it is.
- Glob and Grep without a full path search from that folder too.
- A folder outside the repo is written out in full, so the sandbox refuses the step. The message then says that Claude used a folder outside the repo.
- For other steps that cannot be repeated, the advice says to commit a needed file only if it was not committed.

## Consequences

- Sessions opened in a subfolder of the repo are repeated in that subfolder.
- Tasks recorded before this version were read without the folder. They have to be done once more to be saved.
- When a request names `docs/faq.md` and Claude, inside `docs`, moves `faq.md`, the script can be saved but asks for the paths, because it does not work out the shorter path.
- Two commands that Claude runs at the same time, one with a relative `cd`, can be given the wrong folder. The check in the sandbox then refuses the task.
