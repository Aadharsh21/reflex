import { createHash } from 'node:crypto';
import { closeSync, createReadStream, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { formatBytes } from '@aadharsh21/reflex/kit';
import { defineReflex, z } from '@aadharsh21/reflex/runtime';

interface Item {
  path: string;
  size: number;
  mtimeMs: number;
  inode: string;
}

const SKIP_DIRS = new Set(['.git', 'node_modules', '.duplicates', '.venv', '__pycache__']);
/** Names that look like copies: "a (1).jpg", "a copy.jpg", "Copy of a.jpg", "a - Copy.jpg". */
const COPY = /\(\d+\)(?=\.[^.]*$|$)| copy(?: \d+)?(?=\.[^.]*$|$)|^copy of |- copy(?=\.[^.]*$|$)/i;

function walk(dir: string, hidden: boolean, out: Item[]): void {
  let entries: import('node:fs').Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (!hidden && e.name.startsWith('.')) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walk(p, hidden, out);
    } else if (e.isFile()) {
      try {
        const st = statSync(p, { bigint: true });
        out.push({
          path: p,
          size: Number(st.size),
          mtimeMs: Number(st.mtimeMs),
          inode: `${st.dev}:${st.ino}`,
        });
      } catch {}
    }
  }
}

/**
 * Hash of the first and last 64 KB (the whole file when it is at most 128 KB): cheap, and
 * different files almost always differ there.
 */
function quickHash(path: string, size: number): string {
  const h = createHash('sha256');
  const fd = openSync(path, 'r');
  try {
    const chunk = 65_536;
    if (size <= 2 * chunk) {
      const buf = Buffer.alloc(size);
      readSync(fd, buf, 0, size, 0);
      h.update(buf);
    } else {
      const buf = Buffer.alloc(chunk);
      readSync(fd, buf, 0, chunk, 0);
      h.update(buf);
      readSync(fd, buf, 0, chunk, size - chunk);
      h.update(buf);
    }
  } finally {
    closeSync(fd);
  }
  return h.digest('hex');
}

function fullHash(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(path)
      .on('data', (d) => h.update(d))
      .on('end', () => resolve(h.digest('hex')))
      .on('error', reject);
  });
}

function groupBy<T>(items: T[], key: (t: T) => string): T[][] {
  const m = new Map<string, T[]>();
  for (const i of items) {
    const k = key(i);
    m.set(k, [...(m.get(k) ?? []), i]);
  }
  return [...m.values()].filter((g) => g.length > 1);
}

export default defineReflex({
  name: 'dedupe-files',
  description:
    'Find files with identical contents in a folder (size, then partial hash, then full hash), and optionally move the extra copies aside',
  aliases: ['find-duplicates', 'duplicate-files', 'dedupe'],
  examples: [
    'find duplicate files',
    { prompt: 'find duplicate photos in ~/Pictures', params: { dir: '~/Pictures' } },
    { prompt: 'find duplicates in downloads', params: { dir: 'downloads' } },
    { prompt: 'move duplicate files out of the way', params: { move: true } },
    'look for duplicates',
  ],
  params: z.object({
    dir: z.string().default('.').describe('Folder to search (all subfolders too)'),
    move: z
      .boolean()
      .default(false)
      .describe('Move each extra copy into .duplicates/ inside the folder (nothing is deleted)'),
    minSize: z
      .number()
      .int()
      .nonnegative()
      .default(1)
      .describe('Ignore files smaller than this many bytes'),
    hidden: z.boolean().default(false).describe('Include hidden files and folders'),
  }),
  // Moving files in a folder outside the working directory is an unknown effect: it asks first.
  effects: ['read', 'local-write', 'unknown'],
  output: z.object({
    sets: z.number(),
    extraCopies: z.number(),
    wastedBytes: z.number(),
    moved: z.number(),
  }),

  async run({ params, fs, step, log, abort, env }) {
    const home = env.get('HOME') ?? env.get('USERPROFILE') ?? '';
    const typed = params.dir.replace(/^~(?=$|[\\/])/, home);
    const root = isAbsolute(typed) ? typed : join(env.invokedFrom, typed);
    const st = await fs.stat(root);
    if (!st?.isDirectory) abort(`No folder at ${params.dir}.`);

    const sets = await step('compare file contents', async () => {
      const items: Item[] = [];
      walk(root, params.hidden, items);
      // Hard links are one file under two names, not duplicates.
      const unique = [
        ...new Map(items.map((i) => [i.inode === '0:0' ? i.path : i.inode, i])).values(),
      ];
      const sized = groupBy(
        unique.filter((i) => i.size >= params.minSize),
        (i) => String(i.size),
      );
      const out: Item[][] = [];
      for (const g of sized) {
        for (const q of groupBy(g, (i) => quickHash(i.path, i.size))) {
          const hashed = await Promise.all(
            q.map(async (i) => ({ i, h: q[0]!.size <= 131_072 ? 'same' : await fullHash(i.path) })),
          );
          for (const f of groupBy(hashed, (x) => x.h)) out.push(f.map((x) => x.i));
        }
      }
      // The copy to keep: not named like a copy, then the shallowest path, then the oldest.
      const rank = (i: Item) =>
        [
          COPY.test(i.path.split(sep).pop() ?? '') ? 1 : 0,
          i.path.split(sep).length,
          i.mtimeMs,
          i.path,
        ] as const;
      for (const s of out)
        s.sort((a, b) => {
          const x = rank(a);
          const y = rank(b);
          for (let k = 0; k < x.length; k++) if (x[k] !== y[k]) return x[k]! < y[k]! ? -1 : 1;
          return 0;
        });
      return out.sort((a, b) => b[0]!.size * (b.length - 1) - a[0]!.size * (a.length - 1));
    });

    const extra = sets.reduce((a, s) => a + s.length - 1, 0);
    const wasted = sets.reduce((a, s) => a + s[0]!.size * (s.length - 1), 0);
    if (sets.length === 0) {
      log(`No duplicate files in ${params.dir}.`);
      return { sets: 0, extraCopies: 0, wastedBytes: 0, moved: 0 };
    }
    const rel = (p: string) => relative(root, p).split(sep).join('/');
    const lines = [
      `${sets.length} set${sets.length === 1 ? '' : 's'} of identical files: ${extra} extra cop${extra === 1 ? 'y' : 'ies'} using ${formatBytes(wasted)}.`,
    ];
    for (const s of sets.slice(0, 15)) {
      lines.push(`  keep ${rel(s[0]!.path)}  (${formatBytes(s[0]!.size)})`);
      for (const d of s.slice(1, 6)) lines.push(`    same: ${rel(d.path)}`);
      if (s.length > 6) lines.push(`    … ${s.length - 6} more`);
    }
    if (sets.length > 15) lines.push(`  … ${sets.length - 15} more sets`);
    log(lines.join('\n'));

    let moved = 0;
    if (params.move) {
      await step(
        `move ${extra} extra cop${extra === 1 ? 'y' : 'ies'} into .duplicates`,
        async () => {
          const manifest: { from: string; to: string; keep: string }[] = [];
          for (const s of sets)
            for (const d of s.slice(1)) {
              const to = join(root, '.duplicates', relative(root, d.path));
              await fs.move(d.path, to);
              manifest.push({ from: rel(d.path), to: rel(to), keep: rel(s[0]!.path) });
              moved++;
            }
          await fs.write(
            join(root, '.duplicates', 'manifest.json'),
            `${JSON.stringify(manifest, null, 2)}\n`,
          );
        },
      );
      log(
        `Moved ${moved} file${moved === 1 ? '' : 's'} into ${rel(join(root, '.duplicates')) || '.duplicates'}/ (see manifest.json). Delete that folder when you are sure.`,
      );
    } else log('Nothing was moved. Run with --move to put the extra copies in .duplicates/.');
    return { sets: sets.length, extraCopies: extra, wastedBytes: wasted, moved };
  },
});
