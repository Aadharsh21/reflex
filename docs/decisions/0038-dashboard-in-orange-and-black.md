# 0038: The dashboard wears the landing page's design

- Date: 2026-12-22
- Status: accepted. Replaces decision 6 (design) of ADR 0026 and the line about the dashboard's palette in ADR 0037.

## Context

Aadharsh liked the landing page's orange and black and asked for the dashboard to match. The dashboard was lagoon blue, cloud white and pink, set in Instrument Sans, and followed the system's light or dark setting.

## Options considered

1. Swap the color tokens only. Cheap, but the two would share a palette and nothing else. Rejected.
2. Share one stylesheet between the site and the dashboard. They have few parts in common, and a change to a marketing page should not move an app screen. Rejected.
3. Same tokens, type and rules, applied to a working screen. Chosen.

## Decision

- **Same world.** The site's black, warm white and `#ff6a13`, Mona Sans with its width axis, the wide wordmark, square blocks without borders, tables ruled with hairlines, and the site's favicon.
- **One orange block.** The Overview opens with the savings figure and the 30-day chart on full orange, like the site's numbers section. On it, black is what was saved and white is what Reflex spent. Everywhere else orange means only what Reflex spent, a link, or something that needs a look (the suggestions count, recording on).
- **States stay quiet.** "Done" is plain text, so a failed run (rose) or one waiting for a yes (yellow) stands out. Switches that are on are white, because twenty orange ones in Settings drowned the page.
- **Black by default.** It no longer follows the system, since a light system would open a page that does not match the site. A warm light theme is one click away in the rail and is remembered.
- **Phones get names, not icons.** The pages are a labelled row that scrolls sideways and keeps the current page in view.

## Consequences

- Checked on all pages with normal, worst-case and empty data in both themes at 1360 and 390 px, plus worst-case data at 320 px: axe finds 0 violations and nothing scrolls sideways.
- Fixed on the way, with tests: the picked option of the Dollars/Tokens and status controls was never highlighted, and a run that spent nothing still showed a sliver of spend.
- Also fixed: long AI step names spilled out of a script's details, and Settings and script details were wider than a phone.
- The plugin's UI fonts grow, because the width axis is part of Mona Sans.
- Colors are copied, not shared. A palette change has to be made in `apps/site/src/styles.css` and `apps/dashboard/src/styles.css`.
