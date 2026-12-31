/**
 * Adding one text to a JSON file by its key (`cart.promo`), leaving the rest of the file as it
 * is written. A script that stores the lines around the new entry instead can only ever add that
 * one key, in that one place.
 */

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * The path a dotted key stands for in this file. Files that keep their keys flat
 * (`"cart.empty": "..."`) get a flat key; the others get one level per dot.
 */
function pathOf(root: Json, key: string): string[] {
  const parts = key.split('.');
  if (parts.length === 1 || parts.some((p) => p === '')) return [key];
  if (isObject(root[parts[0]!])) return parts;
  const keys = Object.keys(root);
  const flat = keys.length > 0 && !Object.values(root).some(isObject);
  return flat || keys.some((k) => k.includes('.')) ? [key] : parts;
}

interface Span {
  /** Just after `{`. */
  open: number;
  /** At `}`. */
  close: number;
  /** Just after the last value, or null for an empty object. */
  end: number | null;
  /** Where the first key starts, or null for an empty object. */
  first: number | null;
}

/** Where the object at `path` sits in valid JSON text. */
function locate(text: string, path: string[]): Span | null {
  let i = 0;
  const blank = () => {
    while (/\s/.test(text[i] ?? '')) i++;
  };
  const string = (): string => {
    const start = i++;
    while (text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
    i++;
    return JSON.parse(text.slice(start, i)) as string;
  };
  const value = (rest: string[] | null): Span | null => {
    blank();
    let found: Span | null = null;
    if (text[i] === '"') string();
    else if (text[i] === '{') {
      const span: Span = { open: ++i, close: 0, end: null, first: null };
      for (blank(); text[i] !== '}'; blank()) {
        span.first ??= i;
        const key = string();
        blank();
        i++; // the colon
        const inner = value(rest && rest.length > 0 && rest[0] === key ? rest.slice(1) : null);
        if (inner) found = inner;
        span.end = i;
        blank();
        if (text[i] === ',') i++;
      }
      span.close = i++;
      if (rest?.length === 0) found = span;
    } else if (text[i] === '[') {
      i++;
      for (blank(); text[i] !== ']'; blank()) {
        value(null);
        blank();
        if (text[i] === ',') i++;
      }
      i++;
    } else while (i < text.length && !/[\s,\]}]/.test(text[i]!)) i++;
    return found;
  };
  return value(path);
}

/**
 * `text` with `value` added under `key`, after the last entry of its section. Throws when the
 * key is already there, or when part of its path holds something other than a section.
 */
export function addJsonEntry(text: string, key: string, value: string): string {
  const body = text.replace(/^\uFEFF/, '');
  const bom = text.slice(0, text.length - body.length);
  const root: unknown = JSON.parse(body);
  if (!isObject(root)) throw new Error('it does not hold an object');
  const path = pathOf(root, key);
  let at = root;
  let depth = 0;
  while (depth < path.length - 1 && Object.hasOwn(at, path[depth]!)) {
    const next = at[path[depth]!];
    if (!isObject(next))
      throw new Error(`"${path.slice(0, depth + 1).join('.')}" is not a section`);
    at = next;
    depth++;
  }
  if (Object.hasOwn(at, path[depth]!)) throw new Error(`"${key}" is already there`);

  const span = locate(body, path.slice(0, depth))!;
  const eol = body.includes('\r\n') ? '\r\n' : '\n';
  const unit = /\n([ \t]+)"/.exec(body)?.[1] ?? '  ';
  const lead = (pos: number) => /(?:^|\n)([ \t]*)$/.exec(body.slice(0, pos))?.[1];
  const memberIndent = span.first === null ? undefined : lead(span.first);
  const missing = path.slice(depth);

  if (span.first !== null && memberIndent === undefined) {
    // An object written on one line stays on one line.
    const gap = /:\s/.test(body.slice(span.first, span.end!)) ? ' ' : '';
    const entry = missing.reduceRight(
      (inner, k) => `{${JSON.stringify(k)}:${gap}${inner}}`,
      JSON.stringify(value),
    );
    return `${bom}${body.slice(0, span.end!)},${gap}${entry.slice(1, -1)}${body.slice(span.end!)}`;
  }
  const own = /(?:^|\n)([ \t]*)[^\n]*$/.exec(body.slice(0, span.open))?.[1] ?? '';
  const indent = memberIndent ?? own + unit;
  const lines = missing.map(
    (k, n) =>
      `${indent}${unit.repeat(n)}${JSON.stringify(k)}: ${n === missing.length - 1 ? JSON.stringify(value) : '{'}`,
  );
  for (let n = missing.length - 2; n >= 0; n--) lines.push(`${indent}${unit.repeat(n)}}`);
  const entry = lines.join(eol);
  if (span.end !== null)
    return `${bom}${body.slice(0, span.end)},${eol}${entry}${body.slice(span.end)}`;
  return `${bom}${body.slice(0, span.open)}${eol}${entry}${eol}${own}${body.slice(span.close)}`;
}

/** The one text `after` adds to `before`, or null when they differ in any other way. */
function addedText(before: Json, after: Json, path: string[] = []): [string[], string] | null {
  const extra = Object.keys(after).filter((k) => !Object.hasOwn(before, k));
  if (Object.keys(before).some((k) => !Object.hasOwn(after, k)) || extra.length > 1) return null;
  const changed = Object.keys(before).filter(
    (k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]),
  );
  if (extra.length + changed.length !== 1) return null;
  const key = (extra[0] ?? changed[0])!;
  const next = after[key];
  const here = [...path, key];
  if (extra.length && typeof next === 'string') return [here, next];
  if (!isObject(next)) return null;
  const old = extra.length ? {} : before[key];
  return isObject(old) ? addedText(old, next, here) : null;
}

/**
 * The key and text a recorded change added to a JSON file, when `addJsonEntry` makes exactly the
 * same change; null for every other change.
 */
export function jsonEntry(before: string, after: string): { key: string; value: string } | null {
  try {
    const lf = (s: string) => s.replace(/\r\n/g, '\n');
    const from: unknown = JSON.parse(before);
    const to: unknown = JSON.parse(after);
    if (!isObject(from) || !isObject(to)) return null;
    const added = addedText(from, to);
    if (!added) return null;
    const key = added[0].join('.');
    const value = added[1];
    return addJsonEntry(lf(before), key, value) === lf(after) ? { key, value } : null;
  } catch {
    return null;
  }
}
