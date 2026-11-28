# 0010: Single-episode compiler rules (M4)

- Date: 2026-11-28
- Status: accepted

## Context

ARCHITECTURE.md section 7.1 step 8 describes literal-to-source substitution plus one model call. These are the concrete rules.

## Decision

Sources for a varying literal, tried in this order (longest value first, whole words only):

1. **param**: the value appears in the prompt and in what Claude did. Plain lowercase words count only as standalone shell arguments (`minor` in `npm version minor`), never as command names or inside file content. Well-known file names (`package.json`, `CHANGELOG.md` ...) stay constant. `patch|minor|major` become an enum with the recorded default; everything else is required.
2. **case variants** of a param (`Card` typed, `card` used in a class name).
3. **env**: the task's local date becomes `env.today()`.
4. **derived**: a specific token (with a digit, capital or punctuation) found in an earlier step's output, with a learned extraction checked against the recording: a JSON path, a short anchored regex, or the trimmed output. A semantic version one bump past another binding becomes `bumpVersion(...)`. Paths that exist in the repo stay constant.
5. **judgment**: only for prose files (Markdown, text, CHANGELOG, README): content sharing at least 40% of its distinctive tokens with an earlier step's output, without copying it, becomes `hole.write` with that output as input and the recorded text as a format example.

Searches (Grep, Glob) are left out of scripts in v1: their results only told Claude which literal path to use. Tasks that need an MCP tool or web fetch are refused with a one-line reason, as are tasks with no changes and a long answer (open-ended review) or where holes would outnumber half the steps.

Names come from flags (`--retries 3` gives `retries`), then prompt context (`tag v2.3.0` gives `tag`, `a Card component` gives `componentName`), then the value's shape. The script name and description are the prompt with the parameter values removed (`tag <tag> and push the tag`). One optional `claude -p` call can propose better names (ADR 0008).

## Results (fixture suite, `packages/verifier/test/m4.test.ts`)

5 of 5 tasks recorded once compile, verify (`verified 1/1 episodes, 0 external effects executed`, about 160 to 520 ms each) and get the parameters a person would pick: version bump (`bump: minor`), tag and push (`tag`), weekly report (`since`, `outputPath`, one AI hole), scaffold a component (`componentName`), changelog entry (`version` plus `env.today()`). The acceptance bar was 4 of 5. Mutations (wrong command, wrong file, wrong file contents, missing step) are all rejected. An open-ended code review is refused.

## Consequences

The optional readability pass by Claude (F4.2) is not built yet: the deterministic output already has named steps, comments from Claude's own step descriptions, typed params and a header. It can be added later, followed by re-verification.
