# 0016: Router matching without embeddings

- Date: 2026-11-28
- Status: accepted

## Context

F6.3 asks for hybrid matching (BM25 plus embeddings with rank fusion) with 99% precision at the run threshold on 100+ labeled prompts, and F6.4 for routing under 150 ms. The prompt hook runs on every prompt, synchronously. A local embedding model means downloading model weights and a runtime (or a daemon to keep it warm), which AGENT.md asks to avoid without a clear need, and a model call per prompt would cost the tokens Reflex exists to save.

## Options considered

1. BM25 plus a local embedding model, fused: best recall on loose paraphrases; a 30 to 100 MB download, slower start, harder on Windows.
2. BM25 plus a second lexical ranker that knows the script's recorded prompts, fused; measure, and add embeddings only if the bar is missed.
3. Ask `claude -p` to route: costs tokens and seconds on every prompt.

## Decision

Option 2 (`packages/router`).
- Each script has a card (`card.json`, written by `rfx` when it saves or indexes a script): description, parameters, aliases, and the prompts of the runs it was verified against, with their parameter values.
- Ranker 1: BM25 over the card's words. Ranker 2: phrase fit, the best IDF-weighted F1 between the prompt and one phrase of the card (name, description, or a recorded prompt with its values removed). Values in the prompt (quoted text, versions, numbers, paths, URLs) are not intent and are left out. Reciprocal rank fusion orders candidates.
- Run only when the phrase fit is at least 0.64 and 0.15 above every other script; an exact script name always runs. A match that leaves a required parameter unfilled, below a fit of 0.8, becomes a question instead (every recorded prompt named a value, so one without is weaker evidence).
- Otherwise show up to three candidates with their commands; nothing runs.
- Parameters are extracted deterministically (ADR text in `params.ts`): explicit flags, enum options, alignment with recorded prompts, then a single token of the right shape. A `claude -p` call fills the rest only in `rfx` (never in the per-prompt hook), and its answer is accepted only if the value appears in the prompt.

## Results (209 labeled prompts, from `packages/router/test`)

- Tuning set (152 prompts: 107 should run, 45 must not): 102 runs, 0 wrong. The 5 not run got a candidate list containing the right script.
- Held-out set (57 prompts, written after the thresholds were chosen): first scored at 1 wrong run in 36 ("write release notes guidelines for the team"), which led to the required-parameter rule above; now 35 runs, 0 wrong, the remaining one asked with the right candidate. Because the rule came after seeing that case, the held-out set is no longer fully blind; the next labeled prompts should come from real use.
- Parameters: 95% or more of labeled prompts with parameters are extracted correctly; the rest report what is missing, never a guessed value.
- Speed: under 5 ms per route in process; the prompt hook with 100 scripts has an in-process p95 of 27 ms on Linux (`pnpm bench:hooks`, which fails CI past 150 ms).

## Consequences

- No download, no daemon, nothing to warm up; the same code runs in the hook and the CLI.
- Loose paraphrases with no word in common with a script ("ship it" for a script recorded as "deploy") need an alias or a second recorded run. Embeddings stay an option behind the same `Router` interface if real use shows the gap.
