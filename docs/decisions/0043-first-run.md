# 0043: The first run offers an import, never dead-ends, and explains failed saves

- Date: 2026-12-24
- Status: accepted

## Context

A new user had to know to type `rfx import`. If it found nothing, the output ended there. A failed save printed the verifier's own words ("inconclusive 1/2 episodes"), which say neither what blocked it nor what to do. Reading past sessions needs the user's agreement, and it is an open question whether Anthropic's plugin directory accepts it.

## Options considered

1. Import automatically after install: the fastest result, but it reads history nobody agreed to share.
2. Count past sessions first and offer with a number ("148 sessions found"): more convincing, but it already looks at the history folder.
3. Offer without looking, and read only after `rfx import`.

## Decision

Option 3.

- **Offer.** `capture/src/offer.ts` decides everything about it. The synchronous SessionStart hook shows it as a `systemMessage` in at most three new sessions, and `rfx doctor` ends with it. Any import, `rfx import --never`, `REFLEX_IMPORT_OFFER=off` or a pause ends it. Machines with more than three recorded sessions at the first look already use Reflex and never see it. `claude -p` and Agent SDK sessions (`CLAUDE_CODE_ENTRYPOINT=sdk-*`) do not count. The constant `OFFER_IMPORT` removes it from a build.
- **Nothing found.** Reflex runs the built-in `standup` for the last week, or month, as a dry run, so nothing is written to the repository. Without commits by the user it names up to three built-ins whose requirements are met there.
- **Long history.** `rfx import` joins `accept` and `save` as a command that goes on in the background when the prompt's wait ends.
- **Failed saves.** The compiler's refusals carry a cause and the blocking step. `cli/src/explain.ts` turns those and the verifier's mismatches into "Blocked by" and "Try" lines, and `--json` has them as `step` and `fix`. The verifier's text stays below as details. For `rfx accept`, up to three runs are compiled alone and verified; the first that passes becomes the suggested command.
- Runs that cannot be replayed no longer reach the verifier through the one-run fallback in `unify.ts`, which crashed on them.

Checked with Claude Code 2.1.358: `systemMessage` from SessionStart appears in the terminal UI, `source` is `startup` for a new session, and `claude -p` sets `CLAUDE_CODE_ENTRYPOINT` to `sdk-cli`. That variable is not in the hooks reference, so if it changes, the only effect is that a headless run can use up one of the three offers.

## Consequences

- The VS Code extension does not show SessionStart messages, so its users see the offer only in `rfx doctor`.
- A failed `rfx accept` takes a few seconds longer, because it checks single runs before suggesting one.
