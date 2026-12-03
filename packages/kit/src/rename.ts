/**
 * Rename a name everywhere it appears, in every case style at once: renaming `user profile`
 * to `account` turns `userProfile` into `account`, `UserProfileCard` into `AccountCard`,
 * `USER_PROFILE_ID` into `ACCOUNT_ID` and `user-profile.css` into `account.css`. Matching is by
 * whole subwords, so `username` (one word) is left alone, and plurals follow (`users` becomes
 * `accounts`).
 */

/** Words of an identifier or phrase: camelCase, PascalCase, snake_case, kebab-case, spaces. */
export function splitWords(text: string): string[] {
  return text
    .split(/[^A-Za-z0-9]+/)
    .flatMap((part) => part.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/g) ?? [])
    .filter(Boolean);
}

type Style = 'lower' | 'upper' | 'capital';

function styleOf(word: string): Style {
  if (/^[A-Z0-9]+$/.test(word) && /[A-Z]/.test(word) && word.length > 1) return 'upper';
  if (/^[A-Z]/.test(word)) return 'capital';
  return 'lower';
}

function applyStyle(word: string, style: Style): string {
  if (style === 'upper') return word.toUpperCase();
  if (style === 'capital') return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
  return word.toLowerCase();
}

/** English plural, good enough for identifiers. */
export function pluralize(word: string): string {
  const w = word.toLowerCase();
  if (/(?:s|x|z|ch|sh)$/.test(w)) return `${word}es`;
  if (/[^aeiou]y$/.test(w)) return `${word.slice(0, -1)}ies`;
  return `${word}s`;
}

interface Piece {
  /** Separator before this word inside the token (`_`, `-`, or '' for a case change). */
  sep: string;
  word: string;
}

function pieces(token: string): Piece[] {
  const out: Piece[] = [];
  const re = /([_-]*)([A-Za-z0-9]+)/g;
  for (const part of token.matchAll(re)) {
    const words = part[2]!.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/g) ?? [];
    words.forEach((w, i) => {
      out.push({ sep: i === 0 ? part[1]! : '', word: w });
    });
  }
  return out;
}

export interface RenameRule {
  from: string[];
  to: string[];
  /** Also rename plurals (`users` → `accounts`). Default true. */
  plurals?: boolean;
  /** `to` as the user typed it, used for a token that is exactly the old name. */
  toTyped?: string;
  /**
   * How a lone lowercase name grows into several words in this file: `snake` for languages
   * that use snake_case (Python, Ruby, Rust), `kebab` for stylesheets, else as typed.
   */
  loneStyle?: 'snake' | 'kebab';
}

/** The lone-name style a file's language uses, from its extension. */
export function loneStyleFor(path: string): RenameRule['loneStyle'] {
  if (/\.(?:py|pyi|rb|rs|ex|exs|sql|erl|lua)$/.test(path)) return 'snake';
  if (/\.(?:css|scss|sass|less|styl)$/.test(path)) return 'kebab';
  return undefined;
}

export function renameRule(from: string, to: string, plurals = true): RenameRule {
  const f = splitWords(from);
  const t = splitWords(to);
  if (f.length === 0 || t.length === 0)
    throw new Error('Both names need at least one letter or digit');
  return { from: f, to: t, plurals, toTyped: to };
}

/** The new spelling of one token, or null if the old name is not in it. */
export function renameToken(token: string, rule: RenameRule): string | null {
  const ps = pieces(token);
  const from = rule.from.map((w) => w.toLowerCase());
  const lastPlural = pluralize(from[from.length - 1]!);
  const tokenUpper = /[A-Z]/.test(token) && !/[a-z]/.test(token);
  const tokenSep = ps.slice(1).find((p) => p.sep)?.sep ?? '';
  let changed = false;
  const out: Piece[] = [];
  for (let i = 0; i < ps.length; ) {
    let plural = false;
    const ok =
      i + from.length <= ps.length &&
      from.every((w, k) => {
        const piece = ps[i + k]!;
        if (k > 0 && piece.sep !== ps[i + 1]!.sep) return false;
        const have = piece.word.toLowerCase();
        if (have === w) return true;
        if (k === from.length - 1 && rule.plurals !== false && have === lastPlural) {
          plural = true;
          return true;
        }
        return false;
      });
    if (!ok) {
      out.push(ps[i]!);
      i++;
      continue;
    }
    changed = true;
    const matched = ps.slice(i, i + from.length);
    const styles = matched.map((p) => styleOf(p.word));
    const upper = tokenUpper || styles.every((st) => st === 'upper');
    const whole = matched.length === ps.length;
    let words: string[];
    let sep: string;
    if (upper) {
      // SCREAMING_SNAKE (or whatever separator the token uses).
      words = rule.to.map((w) => w.toUpperCase());
      sep = (matched.length > 1 ? matched[1]!.sep : tokenSep) || '_';
    } else if (whole && from.length === 1 && rule.toTyped && styles[0] === 'lower') {
      // A lone lowercase word (a variable, a file name): the new name as typed, lowercase first.
      // Typed with spaces ("account holder") means no particular style: use camelCase.
      const lone = rule.loneStyle === 'snake' ? '_' : rule.loneStyle === 'kebab' ? '-' : null;
      const typed = lone
        ? rule.to.map((w, k) => ({ sep: k === 0 ? '' : lone, word: w.toLowerCase() }))
        : /\s/.test(rule.toTyped.trim())
          ? rule.to.map((w, k) => ({ sep: '', word: k === 0 ? w : applyStyle(w, 'capital') }))
          : pieces(rule.toTyped);
      words = typed.map((p, k) => (k === 0 ? p.word.toLowerCase() : p.word));
      sep = '';
      const typedSeps = typed.map((p) => p.sep);
      if (plural) words[words.length - 1] = pluralize(words[words.length - 1]!);
      words.forEach((w, k) => {
        out.push({ sep: k === 0 ? matched[0]!.sep : typedSeps[k]!, word: w });
      });
      i += from.length;
      continue;
    } else {
      sep = matched.length > 1 ? matched[1]!.sep : tokenSep;
      words = rule.to.map((w, k) => {
        if (k === 0) return applyStyle(w, styles[0]!);
        // After the first word: camelCase and PascalCase capitalize; separated words copy the
        // case of the matched words (snake_case stays lower, Title-Case stays capital).
        if (sep === '') return applyStyle(w, 'capital');
        return applyStyle(w, styles[Math.min(k, styles.length - 1)]!);
      });
    }
    if (plural)
      words[words.length - 1] = upper
        ? pluralize(words[words.length - 1]!).toUpperCase()
        : pluralize(words[words.length - 1]!);
    words.forEach((w, k) => {
      out.push({ sep: k === 0 ? matched[0]!.sep : sep, word: w });
    });
    i += from.length;
  }
  if (!changed) return null;
  const lead = /^[_-]*/.exec(token)![0];
  const body = out.map((p, k) => (k === 0 ? p.word : p.sep + p.word)).join('');
  return lead + body;
}

const TOKEN = /[A-Za-z0-9]+(?:[_-]+[A-Za-z0-9]+)*/g;

export interface TextRename {
  text: string;
  count: number;
  /** old token → new token, with how often. */
  changes: Map<string, { to: string; count: number }>;
}

/** Rename in a whole text. Tokens are runs of letters and digits joined by `_` or `-`. */
export function renameInText(text: string, rule: RenameRule): TextRename {
  const changes = new Map<string, { to: string; count: number }>();
  let count = 0;
  const first = rule.from[0]!.toLowerCase();
  // Cheap prefilter: most files do not mention the name at all.
  if (!text.toLowerCase().includes(first)) return { text, count, changes };
  const out = text.replace(TOKEN, (tok) => {
    if (!tok.toLowerCase().includes(first)) return tok;
    const next = renameToken(tok, rule);
    if (next === null || next === tok) return tok;
    count++;
    const c = changes.get(tok);
    if (c) c.count++;
    else changes.set(tok, { to: next, count: 1 });
    return next;
  });
  return { text: out, count, changes };
}

/** Rename the name inside a path's segments (folders and file name, extension kept). */
export function renamePath(path: string, rule: RenameRule): string {
  return path
    .split('/')
    .map((seg) => {
      const dot = seg.indexOf('.', 1);
      const stem = dot === -1 ? seg : seg.slice(0, dot);
      const ext = dot === -1 ? '' : seg.slice(dot);
      return renameInText(stem, rule).text + ext;
    })
    .join('/');
}

/** How often the new name already appears: renaming into an existing name merges two things. */
export function existingUses(text: string, rule: RenameRule): number {
  const probe = { ...rule, from: rule.to, to: ['x'], toTyped: 'x' };
  return renameInText(text, probe).count;
}
