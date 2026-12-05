// Turn a live eval's recordings into offline test fixtures (ADR 0028).
//
//   pnpm eval:fixtures [recordings folder] [set name]
//
// Reads eval/results/recordings (what `pnpm eval --yes` keeps: each run's hook journal and where
// it ran), segments every journal with the current ingest, and writes one episode per run to
// packages/compiler/test/fixtures/<set>/<task>-<run>.json, with the user name in paths replaced
// by `dev`. The compiler tests and eval/test/live-replay.test.ts pick up every fixture set.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { segment } from '../packages/compiler/src/segment.ts';
import type { JournalLine } from '../packages/core/src/journal.ts';

const ROOT = join(dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const from = process.argv[2] ?? join(ROOT, 'eval', 'results', 'recordings');
const fixtures = join(ROOT, 'packages', 'compiler', 'test', 'fixtures');
const set =
  process.argv[3] ??
  `live-eval-${readdirSync(fixtures).filter((d) => d.startsWith('live-eval')).length + 1}`;
const out = join(fixtures, set);
mkdirSync(out, { recursive: true });

/** `C:\Users\<name>\...` or `/Users/<name>/...` or `/home/<name>/...`: the name to hide. */
const userOf = (path: string) =>
  /(?:^[A-Za-z]:[\\/]Users|^\/Users|^\/home)[\\/]([^\\/]+)/i.exec(path)?.[1];

let written = 0;
for (const f of readdirSync(from)
  .filter((f) => f.endsWith('.json'))
  .sort()) {
  const meta = JSON.parse(readFileSync(join(from, f), 'utf8')) as {
    task: string;
    run: number;
    root: string;
  };
  const lines = readFileSync(join(from, f.replace(/\.json$/, '.jsonl')), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as JournalLine);
  const episode = segment(lines, { root: meta.root, markers: [] }).find(
    (e) => e.prompts.length > 0,
  );
  if (!episode) {
    console.error(`${f}: no task in this recording, skipped`);
    continue;
  }
  let text = JSON.stringify(episode, null, 2);
  const user = userOf(meta.root);
  if (user && user !== 'dev') text = text.split(user).join('dev');
  writeFileSync(join(out, `${meta.task}-${meta.run}.json`), `${text}\n`);
  written++;
}
writeFileSync(
  join(out, 'README.md'),
  `Episodes recorded by a live eval run (\`pnpm eval --yes\`), re-ingested from the hook journals\nwith \`pnpm eval:fixtures\`: each eval task done twice from scratch by Claude Code with\ndifferent values. The user name in paths is replaced with \`dev\`.\n`,
);
console.log(`Wrote ${written} fixtures to ${out}.`);
