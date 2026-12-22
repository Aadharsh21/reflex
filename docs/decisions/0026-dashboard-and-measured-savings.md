# 0026: The dashboard (`rfx ui`) and savings measured from Claude Code transcripts

- Date: 2026-12-03
- Status: accepted; its design (decision 6) is replaced by ADR 0038. Tested on Linux with a seeded home (data, server security, end to end through the bundle, axe on every page in both themes, screenshots at 1360 and 390 px). CI runs the same tests on macOS and Windows. Not yet opened on Aadharsh's machine.

## Context

M9 asks for a local dashboard of tokens and dollars saved. Every episode's token baseline was a zero placeholder (F1.6 was deferred), so there was nothing honest to show. The plan also names Hono for the server and Vite + React + TanStack Query for the UI.

## Decisions

1. **Baselines come from Claude Code's own transcript.** The capture hook already keeps `transcript_path` at session start (and `rfx import` now keeps the file it read). At ingest, every assistant message's `usage` is summed into the episode whose window `[its prompt, the next prompt)` holds it, de-duplicated by message and request id (Claude Code writes one line per content block with the same usage), synthetic messages skipped, subagent transcripts in `<session>/subagents/` included. A window with no messages stays unmeasured. Tokens are all four kinds, as the eval harness counts them.
2. **Prices are pinned** in `core/usage.ts` from the official pricing page, dated (`PRICES_AS_OF`), with 5-minute and 1-hour cache writes, per-model cache-read multipliers, Haiku 5.5's long-prompt tier and fast mode. Unknown models get no dollar figure rather than a guess. The UI says the date.
3. **Savings per run** = the median measured baseline of the recorded tasks a script was built from (its regression cases), minus what that run's AI holes spent (from the run journal). Only finished live runs count. Built-ins and scripts with no measured source task show "not measured", never an estimate.
4. **Server: `node:http`, not Hono.** About ten routes; no dependency keeps the CLI bundle self-contained and small. Security: bound to 127.0.0.1, random port, 192-bit per-launch key. The key in the printed link is traded once for an `HttpOnly; SameSite=Strict` cookie named for the port (cookies are not port-scoped) and stripped from the URL. Every request needs a `Host` naming this server (DNS rebinding). Writes also need a same-origin `Origin` and the key in an `X-Reflex-Token` header, which the page gets from a meta tag the server fills in. Strict CSP (`script-src 'self'`, `frame-ancestors 'none'`), `nosniff`, no referrer, path traversal refused. Writes are limited to what the CLI already does without a model call: pause or resume capture, switch built-ins, dismiss a suggestion. Accepting a suggestion stays a copyable `rfx accept <id>`, because it can call Claude and should run where the user sees it.
5. **UI: Vite + React + TanStack Query, built into `packages/plugin/dist/ui`** and committed like the other bundles (`pnpm bundle` builds it; CI checks it is current). Types are imported from the server's data module, so the two cannot drift. A 40-line history router instead of a routing library.
6. **Design** (Operate mode, Impeccable; Emil Kowalski's design engineering and Apple design skills; Hallmark sweep; no-vibe-code-tells; ux-motion). Two quiet colors and one loud: lagoon blue (the rail, and the "from scratch" bar), cloud white, bubblegum pink kept for one job, what Reflex spent. The signature is the collapse bar: a lagoon track for what Claude spent doing the task, a pink sliver for what the script spent. It is the one authored animation (clip-path, 520 ms, only on detail views; table rows never animate). Instrument Sans with tabular figures for everything, Geist Mono only for commands and ids, both self-hosted (fontsource, OFL). Light and dark follow the system, with a persisted override. Overview leads with a sentence, not a tile row.
7. **Accessibility.** axe (WCAG 2.1 AA plus best practices): 0 violations on all eight views in both themes. The day chart is one tab stop (a slider; arrow keys read each day). Tap targets 44 px, focus rings themed, reduced motion and higher contrast honored, phone layout turns the rail into a top bar and tables into stacked rows.
8. **Lint.** The dashboard's CSS turns off Biome's `noDescendingSpecificity` and `noImportantStyles` (a component stylesheet and the reduced-motion override need them); everything else is on.

## Consequences

- Savings are real numbers from the user's own sessions, with their basis shown. Older sessions recorded before this change get baselines on their next re-ingest only if their transcript still exists.
- The plugin grows by about 450 KB (the UI and its fonts).
- Hallmark's sloplint: 0 FAIL; four contrast WARNs are false readings of theme variables (axe measures the rendered pages and passes) or the disabled button (exempt).
