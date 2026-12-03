/** Small text helpers shared by the kit modules. All pure. */

// CSI sequences (colors, cursor moves), OSC sequences (titles, hyperlinks) and lone escapes.
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-_]/g;

/** Remove terminal color and cursor codes. */
export function stripAnsi(text: string): string {
  return text.replace(ANSI, '');
}

/**
 * Turn raw terminal output into the lines a person saw: CRLF becomes LF, and a line rewritten
 * with carriage returns (progress bars, spinners) keeps only its last version.
 */
export function cleanLines(text: string): string[] {
  return stripAnsi(text)
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => {
      const i = line.lastIndexOf('\r');
      return (i === -1 ? line : line.slice(i + 1)).replace(/\s+$/, '');
    });
}

/** Shorten to `max` characters, marking the cut. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}…`;
}

/** "1 file", "3 files". */
export function plural(n: number, word: string, many = `${word}s`): string {
  return `${n} ${n === 1 ? word : many}`;
}

/** 1536 → "1.5 KB". */
export function formatBytes(n: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return `${u === 0 ? v : v.toFixed(v >= 10 ? 0 : 1)} ${units[u]}`;
}

/** 12345.678 → "12,345.68" (two decimals at most, none for integers). */
export function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  const rounded = Math.abs(n) >= 1000 ? Math.round(n * 100) / 100 : Number(n.toPrecision(6));
  return rounded.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

/** A plain-text table with aligned columns (no borders), for terminal output. */
export function textTable(rows: string[][], align: ('left' | 'right')[] = []): string {
  if (rows.length === 0) return '';
  const widths: number[] = [];
  for (const r of rows)
    r.forEach((c, i) => {
      widths[i] = Math.max(widths[i] ?? 0, c.length);
    });
  return rows
    .map((r) =>
      r
        .map((c, i) =>
          i === r.length - 1 && align[i] !== 'right'
            ? c
            : align[i] === 'right'
              ? c.padStart(widths[i]!)
              : c.padEnd(widths[i]!),
        )
        .join('  ')
        .replace(/\s+$/, ''),
    )
    .join('\n');
}

/** A Markdown table. Pipes inside cells are escaped. */
export function markdownTable(header: string[], rows: string[][]): string {
  const esc = (c: string) => c.replace(/\|/g, '\\|').replace(/\n/g, ' ');
  return [
    `| ${header.map(esc).join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...rows.map((r) => `| ${r.map(esc).join(' | ')} |`),
  ].join('\n');
}

/** Forward slashes, no leading "./". */
export function posixPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\//, '');
}

/**
 * A path as the user would write it relative to `root`: absolute paths inside the root lose
 * the prefix (any slash style, any drive-letter case); everything else is returned as is.
 */
export function relativeTo(path: string, root: string): string {
  const p = posixPath(path);
  const r = posixPath(root).replace(/\/+$/, '');
  if (!r) return p;
  const lowerP = p.toLowerCase();
  const lowerR = r.toLowerCase();
  const drive = /^[a-z]:\//.test(lowerR);
  if ((drive ? lowerP : p).startsWith(`${drive ? lowerR : r}/`)) return p.slice(r.length + 1);
  // Git Bash spells C:\x as /c/x.
  const bash = drive ? `/${lowerR[0]}${r.slice(2)}` : null;
  if (bash && p.toLowerCase().startsWith(`${bash.toLowerCase()}/`)) return p.slice(bash.length + 1);
  return p;
}

/** A deterministic pseudo-random generator (xorshift32), so sampled output is repeatable. */
export function seededRandom(seed = 0x9e3779b9): () => number {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x / 0x1_0000_0000;
  };
}

/** Folder (inside the repository) where scripts leave reports for you or Claude to read. */
export const OUT_DIR = '.reflex/out';

/**
 * The files a script writes to leave a report: the report itself and a `.gitignore` that keeps
 * the folder out of commits. Write them with the script's `fs` so the writes are tracked.
 */
export function reportFiles(name: string, markdown: string): { path: string; content: string }[] {
  return [
    { path: `${OUT_DIR}/.gitignore`, content: '*\n' },
    {
      path: `${OUT_DIR}/${name}.md`,
      content: markdown.endsWith('\n') ? markdown : `${markdown}\n`,
    },
  ];
}
