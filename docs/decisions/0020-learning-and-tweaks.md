# 0020: Hole learning and tweaks

- Date: 2026-12-02
- Status: accepted. Tested end to end with a stand-in `claude`; not yet measured live.

## Context

F7.4: a hole that always gives the same answer should stop costing tokens. F7.5: a user should be able to change a script in words ("also run the e2e tests") and get a checked new version without re-recording.

## Hole learning (F7.4)

Options: learn general rules from inputs (a small classifier), or fold constants. Rules need many examples and are hard to check; constants are simple, safe and cover the common case (a `judge` that is always yes for this repo).

Decision: constant folding for decision holes only (`choose`, `judge`), kept in `~/.reflex/learned.json` per script version and hole:
- After 5 equal decisions from at least 3 different inputs (cache hits do not count), the answer is folded. For `judge` only the yes/no must match; the reason may differ.
- A folded hole answers with no call and the run shows "learned, no tokens".
- Every 20th use still asks; a different answer unlearns it and learning starts again. The hole stays in the script as the fallback.
- `write`, `fix` and `extract` are never folded: their answers depend on their input.
- `REFLEX_NO_LEARN=1` turns it off. A changed script (new version hash) learns from scratch.

## Tweaks (F7.5)

Decision: `rfx tweak <name> <change...>`, one capped sonnet call with the script as data and the user's words as the instruction, returning the whole file:
- Static checks as for repairs, except a tweak may add optional parameters. A tweak that widens the declared effects is shown and needs `--yes`.
- The verifier gains an `extends` comparison: every recorded run must still do everything it did, in order, with the same files; added steps and files are allowed and listed ("adds: ..."). Additions with external or unknown effects are stubbed in the sandbox, as always.
- Saved as a new version (`versions/vN.ts`), with a line diff shown; `rfx rollback` undoes it.

## Consequences

- Learning makes repeated decisions free without changing the script, and can only ever be wrong for up to 19 uses before a check catches it. Scripts whose decision really matters every time can turn it off.
- A tweak never silently drops recorded behavior, but what it adds is only as checked as the sandbox can check it: new local steps run there, new external steps do not.
