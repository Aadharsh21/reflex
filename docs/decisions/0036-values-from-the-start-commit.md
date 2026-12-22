# 0036: Old values come from the files at the start commit

- Date: 2026-12-22
- Status: accepted

## Context

Recording the README demo ran the quick start for real four times (Windows, Claude Code 2.1.353, Opus 5.5): bump a version, bump it again, `rfx accept`. The save failed each time, first for these reasons:

1. Claude ran `git tag -n v1.3.0`. The verifier took that for creating the tag, deleted it from the sandbox, and the next recorded command failed.
2. Claude knew the current version and went straight to `sed -i 's/"version": "1.4.0"/.../' package.json`. No output showed `1.4.0`, so the script kept it as text and failed on the other run. The other run's script looked for the old version in the output of a `grep` for that same version.
3. `v1.3.0`, read from `git tag`, hid the bare `1.3.0` of package.json from the compiler. `rfx accept` was also killed by the prompt hook after 27 seconds, with no result.

A fourth take failed on Windows only: `Select-String -Path * ... -ErrorAction SilentlyContinue` was recorded with exit code 0 and replayed with 1, because the replay left the code to PowerShell.

## Options considered

- Ask Claude where a leftover value comes from: costs a call and can be wrong.
- Treat every leftover version as "whatever the file has now" with a pattern per file format: many formats, one at a time.
- Read the files a run changed as they were at its start commit, and use the existing extraction rules on them.

## Decision

- Files a run changed without reading act as reads made before its first step, with their content at the start commit (`git cat-file blob <head>:<path>`), at most 8 per run. They explain versions and values other runs left, nothing else. A read no value comes from is dropped, as before.
- A version found in a JSON file that was read or changed is taken from there first, bare; `v1.4.0` is then `v` plus that value.
- A search for the value itself (`grep "1\.4\.0"`) is never its source.
- `git tag -n`, `--contains`, `--points-at`, `--merged`, `-v` and the matching `git branch` forms are reads.
- PowerShell steps always end with `exit $LASTEXITCODE`: a native program's code, or 1 after a terminating error. Cmdlet errors that don't stop the command don't fail the step, in replay or in live runs, as in Claude Code.
- `rfx accept` and `rfx save` typed as prompts run in their own process. The reply waits up to 23 seconds; after that the same prompt picks up the result.

## Consequences

- A script made this way has an `fs.read` step Claude never took. The verifier still replays it against every recorded run.
- Compiling a run whose files were changed unread starts one short `git` process per file.
- A run that started with uncommitted changes sees the committed content. If they differ in a value that matters, verification rejects the script.
