/**
 * Reads a `sed` script far enough to know whether it runs a program (GNU sed's `e` command and
 * the `e` flag of `s`) or writes a file (`w`, `W`). A value typed into `s#old#<value>#` can hold
 * the end of that command and the start of another, so the whole script is read, not only its end.
 */
export interface SedReading {
  runs: boolean;
  writes: boolean;
}

/** What the script does, or null when it is not one this reader knows. */
export function readSed(script: string): SedReading | null {
  const out: SedReading = { runs: false, writes: false };
  let i = 0;
  /** Past the next unescaped `delimiter`, or false at the end of the script. */
  const past = (delimiter: string): boolean => {
    for (; i < script.length; i++) {
      if (script[i] === '\\') i++;
      else if (script[i] === delimiter) {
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
  /** One address, when there is one. False for a pattern that never ends. */
  const address = (): boolean => {
    if (match(/\d+(?:~\d+)?|\$|[+~]\d+/y)) return true;
    if (script[i] !== '/' && script[i] !== '\\') return true;
    if (script[i] === '\\') i++;
    const delimiter = script[i++];
    if (!delimiter || !past(delimiter)) return false;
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
      if (!delimiter || !past(delimiter) || !past(delimiter)) return null;
      const flags = command === 's' ? match(/[gpiIMme\d]*/y) : '';
      if (flags.includes('e')) out.runs = true;
      if (command === 's' && script[i] === 'w') {
        out.writes = true;
        match(/.*/y);
      }
    } else if (command === 'e') {
      out.runs = true;
      match(/.*/y);
    } else if (command === 'w' || command === 'W') {
      out.writes = true;
      match(/.*/y);
    } else if (/[aic]/.test(command)) {
      // Text to the end of the line; a backslash there carries it to the next one.
      match(/(?:\\[\s\S]|[^\\\n])*/y);
    } else if (/[rR#]/.test(command)) match(/.*/y);
    else if (/[btT:]/.test(command)) match(/[^;\n}]*/y);
    else if (/[qQlL]/.test(command)) match(/\s*\d*/y);
    else if (!/[dDgGhHnNpPxzF=]/.test(command)) return null;
    // Only a separator may follow; anything else is a script this reader does not know.
    match(/[ \t]*/y);
    if (i < script.length && !/[;\n}#]/.test(script[i]!)) return null;
  }
  return out;
}

/** The scripts in what follows `sed` (`-e` ones joined as sed does), or null for a script file. */
export function sedScript(args: string[]): string | null {
  const given: string[] = [];
  const operands: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--') {
      operands.push(...args.slice(i + 1));
      break;
    }
    const long = /^--([\w-]+)(?:=([\s\S]*))?$/.exec(a);
    if (long) {
      if ('file'.startsWith(long[1]!)) return null;
      if ('expression'.startsWith(long[1]!)) given.push(long[2] ?? args[++i] ?? '');
      continue;
    }
    if (a === '-' || !a.startsWith('-')) {
      operands.push(a);
      continue;
    }
    for (let k = 1; k < a.length; k++) {
      if (a[k] === 'f') return null;
      if (a[k] === 'e') given.push(a.slice(k + 1) || (args[++i] ?? ''));
      if (a[k] === 'l' && k === a.length - 1) i++;
      if (/[eil]/.test(a[k]!)) break;
    }
    // macOS: the word after `-i` is a suffix (`-i ''`, `-i .bak`).
    if (/^-[nErsuz]*i$/.test(a) && /^(?:\.[\w~-]+)?$/.test(args[i + 1] ?? 'x')) i++;
  }
  return given.length ? given.join('\n') : (operands[0] ?? '');
}
