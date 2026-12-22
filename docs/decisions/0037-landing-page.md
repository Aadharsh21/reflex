# 0037: Landing page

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
- **Orange and black, dark only.** Aadharsh did not like the first version, which used the dashboard's lagoon blue and pink with a pinned scroll scene. The page is now black and warm white with one orange, and orange fills the two sections that make a claim (numbers, install). The dashboard keeps its own palette for now.
- **The hero is a wall of the product's own material**, after a portfolio he sent as a reference: dimmed tall tiles, one very wide wordmark, a short intro. `src/Tiles.tsx` draws the tiles from the 24 recorded runs in `live-eval-5`, the script compiled from two of them, and the eval's token counts. `vite.config.ts` passes only the timing and kind of each call to the page.
- **Trying it replaces watching it.** A visitor names a route and the page replays what the compiled `add-api-route` script does with it. It is labelled as a replay. Its one token figure is fixed to the 2026-12-07 eval, because the recording is.
- **Phone first.** The page is shorter, nothing important depends on scroll position, Install stays in the top bar, and a phone can send the install commands to a computer through its share sheet.
- **No React Bits code.** The hero wordmark, which tightens near the pointer, uses the same idea as its Variable Proximity, written here in 80 lines. React Bits is MIT plus Commons Clause, which would sit awkwardly in an FSL repository.
- **Prerendered.** The build writes the page into `index.html`, so it reads without JavaScript and paints early.
- **Vercel**, with `apps/site` as the root directory. `apps/site/dist` is not committed.

## Consequences

- A new eval result reaches the page on the next build with no edit.
- The demo recording (`apps/site/src/media/demo.mp4`) is a video, not a GIF, so that people can pause it and nothing downloads until they press play.
- `public/og.png` is a picture of the hero and has to be retaken if the hero changes.
