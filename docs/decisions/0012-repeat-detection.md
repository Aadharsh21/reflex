# 0012: Repeat detection, alignment and anti-unification

- Date: 2026-11-28
- Status: accepted

## Context

M5 turns a task Claude did two or more times into one script without anyone running `rfx save`. Three parts: find repeats among episodes, line their actions up, and decide which differences are parameters, derived values, dates or judgment.

## Options considered

1. Embedding similarity of prompts only: misses repeats with different wording, merges unrelated tasks that sound alike, and needs a model call or a local model (M6 territory).
2. Structural fingerprint plus lexical intent, clustered with fixed thresholds.
3. Exact match on command sequences: misses runs that differ by one flag or an extra look.

## Decision

Option 2, all deterministic and offline.
- **Fingerprint** (`compiler/src/fingerprint.ts`): each useful action becomes a skeleton (tool, subcommand, flags, and type tokens such as `<ver>`, `<num>`, `<path>`, `<str>` for literals). 128-hash MinHash over 1 to 3-gram shingles of the skeleton sequence. Intent is the Jaccard of prompt words after stop words and a small synonym map (`tag`/`release`, `bump`/`increment`).
- **Clustering** (`cluster.ts`): two episodes are similar when structure >= 0.55 and intent >= 0.3, or structure >= 0.85 and intent >= 0.15 (same steps, terse prompt). Union-find over eligible episodes: failed runs, runs of `/reflex:save` or `rfx` itself, and episodes that changed nothing are left out.
- **Alignment** (`unify.ts`): Needleman-Wunsch over action skeletons, then token-level LCS anti-unification of each aligned argument. Each changed slot is explained in order of preference: a value from each run's prompt (param), today's date (env), a transform of a param (case, version bump), a value read from an earlier step's output (derived), and only then a judgment hole, one per changed text slot rather than one per word.
- **Branches**: when every run's steps are a subsequence of the longest run, a step only some runs did gets a condition. Reflex looks for a token that appears in an earlier read's output in every run that did the step and in none that skipped it (for example `package.json` in `git log --stat` before `npm install`). That earlier read may have been pruned as exploration; it is put back as a step because the branch depends on it. If no token separates the runs, the condition is a `hole.judge` question, replayed from the cassette during verification.
- The result is verified against every episode in the cluster (`verifyAll`), each with its own params and cassette. Any failure means no suggestion.

## Results (from tests, not estimates)

- Seeded dataset of mixed repeated and one-off tasks: 100% precision and 96.3% recall on seeds 1 to 5 (tuning), 100% precision and 93.7% recall on held-out seeds.
- Anti-unification property test: 1,000 generated clusters recover the planted parameters.
- Real recorded runs: "tag and push" twice, a weekly report twice, and the `npm install` branch all verify 2/2; a hardcoded script is rejected.

## Consequences

- Thresholds are constants in `DEFAULT_THRESHOLDS`; M6 can add embedding intent without changing the structure side.
- Runs whose step order really differs (not a subsequence) are left out of the script, with a note naming them, rather than guessed at.
