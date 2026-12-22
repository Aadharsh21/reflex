# 0035: Landing page

- Date: 2026-12-22
- Status: accepted

## Context

M11 asks for a public page with real numbers, a transcript-to-script motion piece, Lighthouse performance 90+ and accessibility 95+. The eval gets rerun, so any number typed into the page would go stale.

## Options considered

1. Type the numbers into the page. Simple, but wrong after the next eval run. Rejected.
2. An invented example for the demo. Easier to make pretty, but the page should show what happened. Rejected.
3. Read the numbers from `docs/benchmarks.md` and show a recorded eval task. Chosen.

## Decision

- **Numbers come from the report.** `apps/site/vite.config.ts` parses `docs/benchmarks.md` at build time (`src/bench.ts`, tested). If the report changes shape the build fails instead of showing an old result.
- **The demo is a real recording.** The hero and the scroll scene show `add-api-route` from the 2026-12-07 live eval: the steps and their timing from `live-eval-5`, and the script the compiler makes from them, shortened. `src/recording.ts` says where each piece is from. This one task's figure is fixed to that eval, because the recording is.
- **One big moment.** On wide screens the scene pins while two recordings close into one script (GSAP ScrollTrigger). On phones, short windows and with reduced motion, the same markup stacks as four plain steps.
- **Palette and code font from the dashboard**, with Mona Sans in place of Instrument Sans: its width axis gives the headline a voice and drives the footer wordmark, which tightens near the pointer.
- **No React Bits code.** The wordmark uses the same idea as its Variable Proximity, written here in 80 lines. React Bits is MIT plus Commons Clause, which would sit awkwardly in an FSL repository.
- **Prerendered.** The build writes the page into `index.html`, so it reads without JavaScript and paints early.
- **Vercel**, with `apps/site` as the root directory. `apps/site/dist` is not committed.

## Consequences

- A new eval result reaches the page on the next build with no edit.
- A demo recording appears when `apps/site/src/media/demo.mp4` (or `.webm`) exists. It has to be a video, not a GIF, so that people can pause it.
- `public/og.png` is a picture of the hero and has to be retaken if the hero changes.
