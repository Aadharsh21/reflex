# 0019: Healing failed runs

- Date: 2026-12-02
- Status: accepted. Live: 5/5 injected-drift cases healed on Windows (2026-12-02).

## Context

F7.3: when a script breaks because the world changed, Reflex should fix it without the user redoing the task, but a repair must never quietly change what the script does. AGENT.md forbids weakening the verifier to make a repair pass.

## Options considered

1. Ask Claude to redo the whole task in a session and re-record: always works, costs a full session of tokens each time.
2. Patch the failing step only, as a diff: small, but diffs from a model often fail to apply.
3. One capped call that returns the whole script, then the same checks a newly compiled script gets.

## Decision

Option 3, in `packages/healer` and `cli/src/heal.ts`, run after any failed live run (`--no-heal` or `REFLEX_NO_HEAL=1` turns it off):
- Classify the error first. Transient (network, rate limits, locks): retry by resuming, after 2 s and 8 s. Precondition (uncommitted work, not signed in, permissions, disk full): say what to do, change nothing. Drift (missing file, unknown flag, command not found) and logic (anything else): ask for a repair.
- One `claude -p` call (sonnet, capped at $0.25, recursion guard on) with the script, failing step, error, the last operations, and a view of the working tree now (the nearest existing folder of each missing path, the repo root, `git status --short`, the last commits), all as data blocks, returning `{source, explanation}`. A repair identical to the script is dropped without running.
- Static checks before running anything: same name, same parameters, no wider effects, no new imports, nothing like `eval` or `child_process`.
- If the script has recorded runs, the repair must reproduce every one of them in the sandbox (the same differential verifier, unchanged). A repair that changes what a recorded run did is rejected.
- The old script is kept as `versions/vN.ts`, then the failed run is resumed with the repair, so finished steps are not repeated. If it still fails, the old version is put back.
- If anything rejects the repair, the user is told to ask Claude to do the task this time and save it again.
- `rfx rollback <name>` puts back the newest kept version (the replaced one is kept as `versions/rolled-back-*.ts`).

## Consequences

- A repair is never kept unless it has both reproduced the past and finished the present.
- Scripts written by hand have no recorded runs, so for them the only check is that the run finishes; rollback covers mistakes.
- `pnpm eval:heal -- --yes` runs five injected-drift cases (renamed file, changed output format, moved directory, renamed npm script, new required flag) through the real `claude`: at most five sonnet calls. The 70% target is measured there, not here.

## Live results

- 2026-12-02, Windows, first run: 3/5 healed (output format, renamed npm script, new required flag). The two misses (renamed file, moved folder) had the same cause: the error says what is missing but not what replaced it, so Claude returned the script unchanged or guessed. Fix: the working-tree view above, and a no-change repair is now rejected before it is run. 
- 2026-12-02, Windows, after the fix: 5/5 healed (renamed file $0.0122, output format $0.0076, moved folder $0.0097, renamed npm script $0.0106, new required flag $0.0085; 3.7 to 7.5 s each; costs are the API-price estimate Claude Code reports, taken from the Pro allowance). Five cases is a small sample; M10's eval harness should grow it.
