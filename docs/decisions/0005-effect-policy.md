# 0005: Runtime effect policy details

- Date: 2026-11-27
- Status: accepted

## Context

FEATURES.md F3.2 says declared effects are checked at run time, undeclared ones throw, and `external` asks unless the script is allowed to run unattended. Some details were left open.

## Decision

- `pure` is always allowed. Declaring `local-write` implies `read`. Declaring `external` allows `unknown`. Default effects when a script declares none: `read` and `local-write`.
- `unknown` (commands with no rule, `node script.js`, writes outside the workspace) is confirmed like `external`.
- `step.external(name, fn)` asks once before the step; operations inside it do not ask again.
- No TTY and no `--yes`: an external effect holds the run (status `held`, exit code 3) instead of failing it. A declined confirmation aborts (exit 2). Failures exit 1.
- Dry runs execute reads (control flow needs them) and print every write and external effect as "would ...". `fs.edit` still checks its targets in a dry run, so drift shows up before anything changes.
- Verify mode runs reads and local writes in the sandbox and replays `external` and `unknown` commands, HTTP calls and AI holes from a cassette. A read with no recording fails instead of reaching the network.
- `ctx.assert` is typed `void`, not an assertion signature, so it can be destructured (TypeScript error TS2775 otherwise).

## Consequences

Policy decisions are covered by runtime and CLI tests, including an undeclared `git push` being blocked even with `--yes`.
