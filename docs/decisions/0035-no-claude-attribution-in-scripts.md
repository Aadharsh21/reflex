# 0035: Scripts do not copy Claude's attribution into commits

- Date: 2026-12-22
- Status: accepted

## Context

Claude Code ends its commit messages with `Co-Authored-By: Claude <model> <noreply@anthropic.com>`, and depending on version and settings a "Generated with Claude Code" footer and a `Claude-Session` link. A compiled script repeats the recorded `git commit`, so every later run signed the commit with the model and session of the first one, although no model took part. All ten recorded release runs from the live evals have the line.

## Options

1. Take the lines out when the script runs. Scripts are plain files people read and edit, so the text would still be there and the runtime would change a command behind the reader's back.
2. Take them out of the recording. That loses what really happened.
3. Take them out of the copy of the episode that clustering and compiling work on.

## Decision

Option 3. `replayable()` in `normalize.ts` prepares every episode before clustering and compiling. The script, the reference the verifier compares it with, and the recorded shell calls all come from that copy, so verification still compares like with like. A run with the line and a run without it now also line up as the same steps.

Only shell commands that run `git commit` are changed, and only these lines: a co-author with the address `noreply@anthropic.com`, the footer, and the session link. Co-authors who are people stay. If the line is the only message a commit has, it stays, because without it git would open an editor.

## Consequences

- Scripts saved earlier keep the line until they are compiled again, or until it is deleted from their `script.ts`.
- Someone who wants the line in a script adds it to the script.
- Not covered: a message written to a file with the Write tool and committed with `git commit -F`, and pull request descriptions. Neither appears in the recorded eval runs.
