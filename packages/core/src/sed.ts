import { afterBackslash, type CodePlace, type SedPlace } from './inline-code.ts';

/**
 * Reads a `sed` script far enough to know whether it runs a program (GNU sed's `e` command and
 * the `e` flag of `s`) or writes a file (`w`, `W`). A value typed into `s#old#<value>#` can hold
 * the end of that command and the start of another, so the whole script is read, not only its end.
 */
export interface SedReading {
  runs: boolean;
  writes: boolean;
}

interface Span {
  start: number;
  end: number;
  place: CodePlace;
}

/** What the script does, or null when it is not one this reader knows. */
export function readSed(script: string, spans: Span[] = []): SedReading | null {
  const out: SedReading = { runs: false, writes: false };
  let i = 0;
  const mark = (start: number, place: CodePlace) => spans.push({ start, end: i, place });
  /** Past the next unescaped `delimiter`, or false at the end of the script. */
  const past = (delimiter: string, kind?: 'sedPattern' | 'sedReplacement'): boolean => {
    const start = i;
    for (; i < script.length; i++) {
      if (script[i] === '\\') i++;
      else if (script[i] === delimiter) {
        // Letters and digits mean something else after a backslash.
        if (kind && !/[\w\s\\]/.test(delimiter)) mark(start, `${kind}:${delimiter}`);
        i++;
        return true;
      }
    }
    return false;
  };
  const match = (re: RegExp): string => {
    re.lastIndex = i;
    const m = re.exec(script)?.[0] ?? '';
    i += m.length;
    return m;
  };
  /** The rest of the line. */
  const line = () => {
    const start = i;
    match(/.*/y);
    mark(start, 'line');
  };
  /** One address, when there is one. False for a pattern that never ends. */
  const address = (): boolean => {
    const start = i;
    if (match(/\d+(?:~\d+)?|\$|[+~]\d+/y)) {
      if (/^\d+$/.test(script.slice(start, i))) mark(start, 'number');
      return true;
    }
    if (script[i] !== '/' && script[i] !== '\\') return true;
    if (script[i] === '\\') i++;
    const delimiter = script[i++];
    if (!delimiter || !past(delimiter, 'sedPattern')) return false;
    match(/[IM]*/y);
    return true;
  };
  while (i < script.length) {
    if (match(/[\s;{}]+/y)) continue;
    if (!address()) return null;
    if (match(/\s*,\s*/y) && !address()) return null;
    match(/[\s!]*/y);
    const command = script[i++];
    if (command === undefined) return null;
    if (command === '{') continue;
    if (command === 's' || command === 'y') {
      const delimiter = script[i++];
      const text = command === 's';
      if (!delimiter || !past(delimiter, text ? 'sedPattern' : undefined)) return null;
      if (!past(delimiter, text ? 'sedReplacement' : undefined)) return null;
      const flags = command === 's' ? match(/[gpiIMme\d]*/y) : '';
      if (flags.includes('e')) out.runs = true;
      if (command === 's' && script[i] === 'w') {
        out.writes = true;
        i++;
        line();
      }
    } else if (command === 'e') {
      out.runs = true;
      match(/.*/y);
    } else if (command === 'w' || command === 'W') {
      out.writes = true;
      line();
    } else if (/[aic]/.test(command)) {
      // Text to the end of the line; a backslash there carries it to the next one.
      const start = i;
      match(/(?:\\[\s\S]|[^\\\n])*/y);
      mark(start, 'sedText');
    } else if (/[rR#]/.test(command)) line();
    else if (/[btT:]/.test(command)) match(/[^;\n}]*/y);
    else if (/[qQlL]/.test(command)) match(/\s*\d*/y);
    else if (!/[dDgGhHnNpPxzF=]/.test(command)) return null;
    // Only a separator may follow; anything else is a script this reader does not know.
    match(/[ \t]*/y);
    if (i < script.length && !/[;\n}#]/.test(script[i]!)) return null;
  }
  return out;
}

/** Whether the text before a value leaves a double quote open. `\1` stands for its group. */
function quoteOpen(before: string, pattern: string): boolean {
  const groups = [...pattern.matchAll(/\\?\(((?:\[[^\]]*\]|[^()[])*?)\\?\)/g)].map((m) => m[1]!);
  const text = before
    .replace(/\\([1-9])/g, (_, n: string) =>
      (groups[Number(n) - 1] ?? '').replace(/\[[^\]]*\]/g, ''),
    )
    .replace(/\\./g, '');
  return (text.match(/"/g) ?? []).length % 2 === 1;
}

/**
 * The place of each `[start, end)` range of the script; null where a value would not be safe.
 * `json`: the script changes JSON files, where a value between double quotes has its own escapes.
 */
export function sedPlaces(
  script: string,
  ranges: { start: number; end: number }[],
  json = false,
): (CodePlace | null)[] {
  const spans: Span[] = [];
  if (!readSed(script, spans)) return ranges.map(() => null);
  return ranges.map(({ start, end }): CodePlace | null => {
    if (afterBackslash(script, start)) return null;
    const value = script.slice(start, end);
    const k = spans.findIndex((s) => s.start <= start && end <= s.end);
    const at = spans[k];
    if (!at) return null;
    if (at.place === 'number') return at.start === start && at.end === end ? 'number' : null;
    if (at.place === 'line') return at.place;
    const place = at.place as SedPlace;
    // Escapes other than those of signs, or a pattern the value itself holds (`v[0-9]*`), cannot
    // also be kept as text.
    const plain = value.replace(/\\[.*[\]^$/]/g, '');
    if (place !== 'sedText' && /\\/.test(plain)) return null;
    if (place.startsWith('sedPattern:') && /[[*]/.test(plain)) return null;
    // Written with its escapes already (`1\.4\.0`): they stay as they are.
    if (place.startsWith('sedReplacement:') && value.includes('\\'))
      return `sedPattern:${place.slice(-1)}`;
    const pattern = place.startsWith('sedReplacement:') ? spans[k - 1]! : { start: 0, end: 0 };
    const quoted = quoteOpen(
      script.slice(at.start, start),
      script.slice(pattern.start, pattern.end),
    );
    return json && quoted ? `json:${place}` : place;
  });
}

/** One `sed` script argument: its position, and where in the word the script starts. */
export interface SedWord {
  index: number;
  from: number;
}

/** The script arguments in what follows `sed`, or null when the script is in a file. */
export function sedWords(args: string[]): SedWord[] | null {
  const given: SedWord[] = [];
  const operands: SedWord[] = [];
  const add = (index: number, from: number) => {
    if (index < args.length) given.push({ index, from });
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--') {
      if (i + 1 < args.length) operands.push({ index: i + 1, from: 0 });
      break;
    }
    const long = /^--([\w-]+)(?:=([\s\S]*))?$/.exec(a);
    if (long) {
      if ('file'.startsWith(long[1]!)) return null;
      if ('expression'.startsWith(long[1]!)) {
        if (long[2] !== undefined) add(i, a.indexOf('=') + 1);
        else add(++i, 0);
      } else if (long[1] === 'line-length' && long[2] === undefined) i++;
      continue;
    }
    if (a === '-' || !a.startsWith('-')) {
      operands.push({ index: i, from: 0 });
      continue;
    }
    for (let k = 1; k < a.length; k++) {
      if (a[k] === 'f') return null;
      if (a[k] === 'e') {
        if (k + 1 < a.length) add(i, k + 1);
        else add(++i, 0);
      }
      if (a[k] === 'l' && k === a.length - 1) i++;
      if (/[eil]/.test(a[k]!)) break;
    }
    // macOS: the word after `-i` is a suffix (`-i ''`, `-i .bak`).
    if (/^-[nErsuz]*i$/.test(a) && /^(?:\.[\w~-]+)?$/.test(args[i + 1] ?? 'x')) i++;
  }
  return given.length ? given : operands.slice(0, 1);
}

/** The whole script in what follows `sed` (`-e` ones joined as sed does), or null for a file. */
export function sedScript(args: string[]): string | null {
  return (
    sedWords(args)
      ?.map((w) => args[w.index]!.slice(w.from))
      .join('\n') ?? null
  );
}

/** The positions of the words in what follows `awk` that are, or may be, its program. */
export function awkWords(args: string[]): number[] {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--') return i + 1 < args.length ? [i + 1] : [];
    if (/^-[Fvi]$/.test(a)) i++;
    else if (!/^-./.test(a)) return [i];
    // An option this reader does not know: any later word may be the program.
    else if (!/^-[Fv]./.test(a)) return args.flatMap((_, k) => (k >= i ? [k] : []));
  }
  return [];
}
