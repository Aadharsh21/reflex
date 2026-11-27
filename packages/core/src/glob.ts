/**
 * Small gitignore-style glob matcher shared by `.reflexignore`, file triggers and `fs.glob`.
 * Supports `*`, `**`, `?`, character classes, leading `/` (anchored), trailing `/` (directory),
 * and `!` negation in pattern lists. Paths are POSIX and relative.
 */

export interface CompiledGlob {
  source: string;
  negated: boolean;
  regex: RegExp;
}

function escapeRegex(ch: string): string {
  return /[\\^$.+(){}|]/.test(ch) ? `\\${ch}` : ch;
}

/** Compile one glob into a regex that matches a relative POSIX path. */
export function compileGlob(pattern: string): CompiledGlob {
  let p = pattern.trim();
  let negated = false;
  if (p.startsWith('!')) {
    negated = true;
    p = p.slice(1);
  }
  const dirOnly = p.endsWith('/');
  if (dirOnly) p = p.slice(0, -1);
  const anchored = p.includes('/');
  if (p.startsWith('/')) p = p.slice(1);

  let re = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i]!;
    if (c === '*') {
      if (p[i + 1] === '*') {
        const atSegStart = i === 0 || p[i - 1] === '/';
        const atSegEnd = i + 2 === p.length || p[i + 2] === '/';
        if (atSegStart && atSegEnd) {
          if (i + 2 === p.length) {
            re += '.*';
          } else {
            re += '(?:.*/)?';
            i++; // skip the slash after **
          }
          i++;
          continue;
        }
      }
      re += '[^/]*';
    } else if (c === '?') {
      re += '[^/]';
    } else if (c === '[') {
      const end = p.indexOf(']', i + 1);
      if (end === -1) {
        re += '\\[';
      } else {
        let cls = p.slice(i + 1, end).replace(/\\/g, '\\\\');
        if (cls.startsWith('!')) cls = `^${cls.slice(1)}`;
        re += `[${cls}]`;
        i = end;
      }
    } else {
      re += escapeRegex(c);
    }
  }
  const prefix = anchored ? '^' : '^(?:.*/)?';
  // A pattern matches the path itself or anything beneath it (gitignore semantics).
  const suffix = dirOnly ? '/.*$' : '(?:/.*)?$';
  return { source: pattern, negated, regex: new RegExp(prefix + re + suffix) };
}

/** Compile a list of patterns (blank lines and `#` comments are skipped). */
export function compileGlobs(patterns: readonly string[]): CompiledGlob[] {
  return patterns
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('#'))
    .map(compileGlob);
}

/** Last matching pattern wins, like gitignore. */
export function matchesAny(path: string, globs: readonly CompiledGlob[]): boolean {
  const norm = path.replace(/\\/g, '/').replace(/^\.\//, '');
  let matched = false;
  for (const g of globs) {
    if (g.regex.test(norm)) matched = !g.negated;
  }
  return matched;
}
