# 0013: The verifier's effect trace leaves out reads

- Date: 2026-11-28
- Status: accepted

## Context

The verifier compares the effect trace of a literal replay (the reference) with the candidate script's trace (ADR 0009). Branch inference (ADR 0012) can put back a read the recording pruned as exploration, so the script now looks at something the reference does not. Including reads in the trace made such a correct script fail.

## Options considered

1. Keep reads in the trace and also put pruned reads into the reference: the reference stops being "what the recording did that mattered", and every exploration read becomes a step to match.
2. Trace only operations that change something (`local-write`, `unknown`, `external`); reads and pure operations are left out.

## Decision

Option 2. A read changes nothing; whether the script read the right thing shows up in what it writes, runs and pushes next, which is still compared, along with the full file tree.

## Consequences

- A script that reads more or less than the recording, but does the same work, verifies.
- A script that reads the wrong file and still writes the same result also verifies. That is the right answer: the result is what the user asked for.
- Not a weakening of the verifier's checks on writes, commands or external effects; those are unchanged.
