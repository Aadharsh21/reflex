// Numbered names (`migrations/0003_add_title.sql`, `docs/decisions/0027-x.md`): a new one takes
// the number after the highest one an earlier listing shows.
import type { Extraction } from './plan.ts';

/** The number a file name starts with (`0003` in `migrations/0003_add_title.sql`), if any. */
export function numberedName(path: string): string | undefined {
  return /(?:^|[\\/])(\d{2,})[_.-][^\\/]*$/.exec(path)?.[1];
}

/** One past the highest number `how.source` finds in `output`, padded to `how.width`. */
export function nextNumber(how: { source: string; width: number }, output: string): string | null {
  let max = -1;
  for (const m of output.matchAll(new RegExp(how.source, 'gm'))) max = Math.max(max, Number(m[1]));
  return max < 0 ? null : String(max + 1).padStart(how.width, '0');
}

/**
 * A numbered name one past the highest number an earlier output lists (`0003` after a listing
 * with `0001_init.sql` and `0002_add_email.sql`). Only numbers that start a name and run into a
 * `_`, `-` or `.` count, so sizes and times in `ls -l` output are ignored.
 */
export function learnNext(output: string, value: string): Extraction | null {
  if (!/^\d+$/.test(value) || output.includes(value)) return null;
  const how = {
    type: 'next' as const,
    source: `(?:^|[\\\\/\\s])(\\d{${value.length}})(?=[_.-])`,
    width: value.length,
  };
  return nextNumber(how, output) === value ? how : null;
}

/** The items `how` lists in `output`, written one per line with its prefix; null when none. */
export function listLines(
  how: { source: string; until?: string; prefix: string; format?: string },
  output: string,
): string | null {
  const re = new RegExp(how.source);
  const items: string[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (how.until !== undefined && line.trim() === how.until) break;
    const m = re.exec(line);
    if (!m?.[1]) continue;
    items.push(
      how.prefix +
        (how.format === undefined
          ? m[1]
          : how.format.replace(/\$(\d)/g, (_, i) => m[Number(i)] ?? '')),
    );
  }
  return items.length ? items.join('\n') : null;
}

/** Line shapes a list item is usually taken from: the whole line, or after a short hash. */
const LINE_SHAPES = ['^(.+)$', '^[0-9a-f]{7,40} (.+)$', '^\\* (.+)$'];

/**
 * Learn how a block of written lines (`- fix: a`, `- feat: b`) lists an earlier output
 * (`fix: a`, `feat: b`, or `12dcfb4 fix: a` from `git log --oneline`). The block is at least
 * two lines with one shared prefix; the rule must give exactly the block back.
 */
export function learnLines(output: string, block: string): Extraction | null {
  const lines = block.split('\n');
  if (lines.length < 2) return null;
  const prefix = /^(?:[-*+] |\d+\. )?/.exec(lines[0]!)?.[0] ?? '';
  if (prefix && !lines.every((l) => l.startsWith(prefix))) return null;
  const outLines = output.split(/\r?\n/);
  // Fields of a delimited line rearranged (`- %h %s (%an)` from `%h|%s|%an|%ad`).
  for (const sep of ['|', '\t']) {
    for (let k = 0; k < outLines.length; k++) {
      const fields = outLines[k]!.split(sep);
      if (fields.length < 2) continue;
      const format = formatOf(lines[0]!, fields);
      if (format === null) continue;
      const cell = sep === '|' ? '([^|]*)' : '([^\\t]*)';
      const source = `^${Array(fields.length)
        .fill(cell)
        .join(sep === '|' ? '\\|' : '\\t')}$`;
      const after = outLines[k + lines.length];
      const how = {
        type: 'lines' as const,
        source,
        prefix: '',
        format,
        ...(after !== undefined && after.trim() !== '' ? { until: after.trim() } : {}),
      };
      if (outLines.slice(0, k).some((l) => new RegExp(source).test(l))) break;
      if (listLines(how, output) === block) return how;
      break;
    }
  }
  for (const source of LINE_SHAPES) {
    const re = new RegExp(source);
    // Stop at the first line after the items that the shape does not explain as an item.
    const first = outLines.findIndex((l) => re.exec(l)?.[1] === lines[0]!.slice(prefix.length));
    if (first < 0) continue;
    const after = outLines[first + lines.length];
    const until = after !== undefined && after.trim() !== '' ? after.trim() : undefined;
    const how = {
      type: 'lines' as const,
      source,
      prefix,
      ...(until !== undefined ? { until } : {}),
    };
    // Every line before the first item must be skipped by the shape, or the list starts early.
    if (outLines.slice(0, first).some((l) => re.test(l))) continue;
    if (listLines(how, output) === block) return how;
  }
  return null;
}

/**
 * `line` written from `fields` as a format with `$1`, `$2`...; null unless at least two fields
 * (of 2 or more characters) are used. Longer fields are placed first.
 */
function formatOf(line: string, fields: string[]): string | null {
  let parts: (string | number)[] = [line.replace(/\$/g, '$$$$')];
  let used = 0;
  const order = fields.map((f, i) => [f, i + 1] as const).sort((a, b) => b[0].length - a[0].length);
  for (const [field, n] of order) {
    if (field.length < 2) continue;
    const next: (string | number)[] = [];
    let hit = false;
    for (const p of parts) {
      const at = typeof p === 'string' && !hit ? p.indexOf(field) : -1;
      if (at < 0) {
        next.push(p);
        continue;
      }
      const s = p as string;
      next.push(s.slice(0, at), n, s.slice(at + field.length));
      hit = true;
    }
    if (hit) used++;
    parts = next;
  }
  return used >= 2 ? parts.map((p) => (typeof p === 'number' ? `$${p}` : p)).join('') : null;
}
