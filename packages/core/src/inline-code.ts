/**
 * A small reader for code typed into a command: `node -e '...'`, `python3 -c '...'`, or either
 * with the code in a heredoc. Claude uses these for edits a shell is bad at, such as adding a
 * key to every JSON file in a folder.
 *
 * Code can do anything, so it stays `unknown` unless everything it names is known to stay on
 * this machine: file, path and text work, with no network, no other programs, no `eval` and no
 * way back to them. It reads names, strings and calls, and evaluates nothing. It is meant for
 * code that is what it looks like. Like the rest of the effect policy, it does not try to see
 * through code written to hide what it does.
 */

export type Language = 'node' | 'python';

interface Token {
  kind: 'name' | 'string' | 'number' | 'regex' | 'punct';
  value: string;
}

export interface CodeReading {
  effect: 'read' | 'local-write';
  /** Text that starts like an absolute path. `used`: it is handed straight to a call. */
  absolute: { text: string; used: boolean }[];
}

const words = (s: string) => new Set(s.split(/\s+/).filter(Boolean));

const NODE_MODULES = words('fs path fs/promises');
/** What `process` may be asked for. */
const NODE_PROCESS = words('argv exit exitCode cwd stdout stderr platform');
/** Names that reach the network, other programs, or code made from text. */
const NODE_DENIED = words(`
  eval Function globalThis global self window this arguments module exports import WebAssembly
  fetch WebSocket WebSocketStream EventSource XMLHttpRequest Worker SharedWorker BroadcastChannel
  MessageChannel navigator localStorage sessionStorage Reflect Proxy Bun Deno
  async_hooks child_process cluster dgram diagnostics_channel dns domain http http2 https
  inspector net os perf_hooks process punycode querystring quic readline repl require sea sqlite
  stream test tls trace_events tty v8 vm wasi worker_threads zlib
  constructor prototype __proto__ __defineGetter__ __defineSetter__ __lookupGetter__ callee caller
  binding mainModule getBuiltinModule dlopen`);
const NODE_WRITES =
  /^(?:write|append|mkdir|mkdtemp|rm|unlink|rename|copy|cp|truncate|symlink|link|open|createWriteStream|l?chmod|l?chown|l?utimes|f(?:truncate|chmod|chown|utimes|write))/;

const PYTHON_MODULES = words(
  'json re glob pathlib io collections itertools functools string textwrap csv copy math typing unicodedata datetime tomllib os os.path sys shutil',
);
const PYTHON_OS = words(
  'path listdir scandir walk makedirs mkdir rename replace remove unlink rmdir sep linesep getcwd stat fspath',
);
const PYTHON_SYS = words('argv exit stdin stdout stderr');
const PYTHON_DENIED = words(`
  eval exec compile globals locals vars getattr setattr delattr breakpoint input
  subprocess socket importlib builtins ctypes codecs home expanduser expandvars`);
const PYTHON_WRITES =
  /^(?:write|dump$|remove|unlink|rename|replace$|mkdir|makedirs|rmdir|rmtree|touch|copy|move|symlink_to|hardlink_to|link_to|chmod|make_archive|unpack_archive)/;

/** Calls that take text, not a path: `list.push('/api')`, `line.replace('/api', '/v2')`. */
const TEXT_CALLS = words(`
  push unshift append insert extend add set get has includes indexOf startsWith endsWith startswith
  endswith replace replaceAll split find count match test sub findall search log print concat`);

/** A `/` after one of these starts a regular expression, not a division. */
const BEFORE_REGEX = words('return typeof case in of delete void throw new else do await yield');

const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v' };

/** The text of a string literal, so `'\x63onstructor'` cannot pass for another word. */
function unescaped(s: string): string {
  return s.replace(
    /\\(?:x([0-9a-fA-F]{2})|u\{([0-9a-fA-F]{1,6})\}|u([0-9a-fA-F]{4})|(\r?\n)|([\s\S]))/g,
    (_, x, braced, u, line, ch) => {
      const hex = x ?? braced ?? u;
      if (hex) {
        const n = Number.parseInt(hex, 16);
        return n <= 0x10ffff ? String.fromCodePoint(n) : '';
      }
      return line ? '' : (ESCAPES[ch] ?? ch);
    },
  );
}

/** Where a piece of the code stands. `raw`: a string whose escapes this reader does not track. */
interface Span {
  kind: Token['kind'] | 'template' | 'format' | 'raw' | 'comment';
  start: number;
  end: number;
  value: string;
}

/**
 * Tokens of the code, or null when it holds something this reader does not take. With `spans`,
 * also where each piece is; `base` is where `src` starts in the whole code.
 */
function tokenize(src: string, language: Language, spans?: Span[], base = 0): Token[] | null {
  const js = language === 'node';
  const out: Token[] = [];
  const span = (kind: Span['kind'], start: number, end: number) =>
    spans?.push({ kind, start: base + start, end: base + end, value: src.slice(start, end) });
  let i = 0;
  /** End of the `{...}` that opens just before `from`: the code between is read as usual. */
  const holeEnd = (text: string, from: number): number => {
    let depth = 1;
    for (let k = from; k < text.length; k++) {
      const c = text[k]!;
      if (c === '"' || c === "'" || c === '`') {
        const end = text.indexOf(c, k + 1);
        if (end === -1) return -1;
        k = end;
      } else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) return k;
    }
    return -1;
  };
  /** Text with code in it: a template literal (`${x}`) or an f-string (`{x}`). */
  const interpolated = (body: string, at: number, kind: Span['kind']): boolean => {
    let text = '';
    let from = 0;
    const flush = () => {
      if (text) out.push({ kind: 'string', value: unescaped(text) });
      text = '';
    };
    out.push({ kind: 'punct', value: '(' });
    for (let k = 0; k < body.length; k++) {
      if (body[k] === '\\') {
        text += body.slice(k, k + 2);
        k++;
      } else if (!js && (body.startsWith('{{', k) || body.startsWith('}}', k))) {
        text += body[k++];
      } else if (js ? body.startsWith('${', k) : body[k] === '{') {
        const start = k + (js ? 2 : 1);
        const end = holeEnd(body, start);
        // Strings inside an f-string cannot always hold a backslash.
        const inside: Span[] | undefined = spans && [];
        const inner =
          end === -1 ? null : tokenize(body.slice(start, end), language, inside, base + at + start);
        if (!inner) return false;
        for (const s of inside ?? [])
          spans!.push(!js && s.kind === 'string' ? { ...s, kind: 'raw' } : s);
        span(kind, at + from, at + k);
        from = end + 1;
        flush();
        out.push({ kind: 'punct', value: '+' }, ...inner, { kind: 'punct', value: '+' });
        k = end;
      } else text += body[k];
    }
    flush();
    span(kind, at + from, at + body.length);
    out.push({ kind: 'punct', value: ')' });
    return true;
  };
  while (i < src.length) {
    const rest = src.slice(i);
    const skip = (js ? /^(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)/ : /^(?:\s+|#[^\n]*|\\\r?\n)/).exec(
      rest,
    );
    if (skip) {
      if (/^[#/]/.test(skip[0])) span('comment', i, i + skip[0].length);
      i += skip[0].length;
      continue;
    }
    if (!js) {
      const str = /^([rbfuRBFU]{0,2})('''|"""|'|")/.exec(rest);
      if (str) {
        const [open, prefix, q] = str as unknown as [string, string, string];
        let end = i + open.length;
        while (end < src.length && !src.startsWith(q, end)) {
          if (q.length === 1 && src[end] === '\n') return null;
          end += src[end] === '\\' ? 2 : 1;
        }
        if (end >= src.length) return null;
        const body = src.slice(i + open.length, end);
        const raw = /[rb]/i.test(prefix);
        if (/f/i.test(prefix)) {
          if (!interpolated(body, i + open.length, raw ? 'raw' : 'format')) return null;
        } else {
          out.push({ kind: 'string', value: /r/i.test(prefix) ? body : unescaped(body) });
          span(raw ? 'raw' : 'string', i + open.length, end);
        }
        i = end + q.length;
        continue;
      }
    } else if (rest[0] === "'" || rest[0] === '"') {
      const m = /^(['"])((?:\\[\s\S]|(?!\1)[^\\\n])*)\1/.exec(rest);
      if (!m) return null;
      out.push({ kind: 'string', value: unescaped(m[2]!) });
      span('string', i + 1, i + m[0].length - 1);
      i += m[0].length;
      continue;
    } else if (rest[0] === '`') {
      let end = i + 1;
      while (end < src.length && src[end] !== '`') {
        if (src[end] === '\\') end += 2;
        else if (src.startsWith('${', end)) {
          const close = holeEnd(src, end + 2);
          if (close === -1) return null;
          end = close + 1;
        } else end++;
      }
      // A tag (`String.raw`) reads the text before its escapes are undone.
      const tagged = out.at(-1)?.kind === 'name' && !BEFORE_REGEX.has(out.at(-1)!.value);
      if (
        end >= src.length ||
        !interpolated(src.slice(i + 1, end), i + 1, tagged ? 'raw' : 'template')
      )
        return null;
      i = end + 1;
      continue;
    } else if (rest[0] === '/') {
      const prev = out.at(-1);
      const value =
        prev &&
        (prev.kind === 'punct'
          ? /^[)\]}]$/.test(prev.value)
          : !(prev.kind === 'name' && BEFORE_REGEX.has(prev.value)));
      if (!value) {
        const m = /^\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/[a-z]*/.exec(rest);
        if (!m) return null;
        out.push({ kind: 'regex', value: m[0] });
        span('regex', i, i + m[0].length);
        i += m[0].length;
        continue;
      }
      // After `)` or `}` a slash can be either, and a wrong guess could hide what follows.
      if (prev?.kind === 'punct' && prev.value !== ']' && /^\/[^\n]*\//.test(rest)) return null;
    }
    const name = /^[\p{L}_$][\p{L}\p{N}_$]*/u.exec(rest);
    const num = /^\d[\w.]*/.exec(rest);
    if (name) out.push({ kind: 'name', value: name[0] });
    else if (num) out.push({ kind: 'number', value: num[0] });
    else {
      const p = /^(?:=>|\?\.(?!\d)|\.\.\.|[=!]==?|[-+*/%&|^<>=!~?:;,.(){}[\]@])/.exec(rest);
      if (!p) return null;
      out.push({ kind: 'punct', value: p[0] });
    }
    const length = (name ?? num ?? [out.at(-1)!.value])[0]!.length;
    span(out.at(-1)!.kind, i, i + length);
    i += length;
  }
  return out;
}

const is = (t: Token | undefined, value: string) => t?.kind === 'punct' && t.value === value;
const member = (t: Token | undefined) => is(t, '.') || is(t, '?.');

/** The name of the call each token is an argument of (`''` for any other bracket). */
function enclosingCalls(tokens: Token[]): (string | null)[] {
  const stack: (string | null)[] = [];
  return tokens.map((t, i) => {
    if (t.kind === 'punct' && /^[)\]}]$/.test(t.value)) stack.pop();
    const at = stack.at(-1) ?? null;
    if (t.kind === 'punct' && /^[([{]$/.test(t.value)) {
      const before = tokens[i - 1];
      stack.push(t.value === '(' && before?.kind === 'name' ? before.value : '');
    }
    return at;
  });
}

function absolutePaths(tokens: Token[]): CodeReading['absolute'] {
  const calls = enclosingCalls(tokens);
  return tokens.flatMap((t, i) => {
    if (t.kind !== 'string' || !/^(?:[A-Za-z]:[\\/]|\/|~(?:[\\/]|$))/.test(t.value)) return [];
    const call = calls[i];
    return [{ text: t.value, used: !!call && !TEXT_CALLS.has(call) }];
  });
}

function readNode(tokens: Token[]): CodeReading | null {
  let writes = false;
  for (const [i, t] of tokens.entries()) {
    const prev = tokens[i - 1];
    const next = tokens[i + 1];
    if (t.kind === 'string') {
      // `x['constructor']` is `x.constructor`; the same word in a sentence is only text.
      if (is(prev, '[') && NODE_DENIED.has(t.value)) return null;
      if (is(prev, '[') && NODE_WRITES.test(t.value)) writes = true;
      continue;
    }
    if (t.kind !== 'name') continue;
    if (NODE_WRITES.test(t.value)) writes = true;
    if (t.value === 'process' && !member(prev)) {
      if (!member(next) || !NODE_PROCESS.has(tokens[i + 2]?.value ?? '')) return null;
      continue;
    }
    if (t.value === 'require' && !member(prev)) {
      const mod = tokens[i + 2];
      if (!is(next, '(') || mod?.kind !== 'string' || !is(tokens[i + 3], ')')) return null;
      const local = /^\.{1,2}\/.*\.json$/.test(mod.value);
      if (!local && !NODE_MODULES.has(mod.value.replace(/^node:/, ''))) return null;
      continue;
    }
    if (t.value === 'import' && !member(prev)) {
      // `import fs from 'node:fs'`: the first string after it is the module.
      const mod = tokens.slice(i + 1).find((x) => x.kind === 'string');
      if (is(next, '(') || is(next, '.') || !mod) return null;
      if (!NODE_MODULES.has(mod.value.replace(/^node:/, ''))) return null;
      continue;
    }
    if (!NODE_DENIED.has(t.value)) continue;
    // `{ test: 1 }` and `data.http` are names in the data. The ones that lead out of any
    // object (`constructor`) are refused wherever they stand.
    const inData = member(prev) || (is(next, ':') && (is(prev, '{') || is(prev, ',')));
    if (
      !inData ||
      /^(?:constructor|prototype|__|calle[er]$|binding$|mainModule$|getBuiltin|dlopen$)/.test(
        t.value,
      )
    )
      return null;
  }
  return { effect: writes ? 'local-write' : 'read', absolute: absolutePaths(tokens) };
}

function readPython(tokens: Token[], src: string): CodeReading | null {
  // Imports are whole statements, so they are read from the lines.
  for (const m of src.matchAll(/(?:^|[;:\n])[ \t]*import[ \t]+([^\n;#]+)/g))
    for (const one of m[1]!.split(',')) {
      const [name, as, alias] = one.trim().split(/\s+/);
      if (!PYTHON_MODULES.has(name!)) return null;
      if (as && (as !== 'as' || !alias || name === 'os' || name === 'sys')) return null;
    }
  for (const m of src.matchAll(/(?:^|[;:\n])[ \t]*from[ \t]+(\S+)[ \t]+import[ \t]+([^\n;#]+)/g)) {
    if (!PYTHON_MODULES.has(m[1]!)) return null;
    const names = m[2]!.replace(/[()]/g, '').split(',');
    const allowed = m[1] === 'os' ? PYTHON_OS : m[1] === 'sys' ? PYTHON_SYS : null;
    if (allowed && names.some((n) => !allowed.has(n.trim().split(/\s+/)[0]!))) return null;
    if (names.some((n) => ['os', 'sys', '*'].includes(n.trim().split(/\s+/)[0]!))) return null;
  }
  const statements = [...src.matchAll(/(?:^|[;:\n])[ \t]*(?:import|from)[ \t]/g)].length;
  const imports = tokens.filter((t) => t.kind === 'name' && t.value === 'import').length;
  if (imports !== statements) return null;

  let writes = false;
  for (const [i, t] of tokens.entries()) {
    const prev = tokens[i - 1];
    const next = tokens[i + 1];
    // `open(p, 'w')`, `p.open(mode='a')`
    if (t.kind === 'string' && /^[rbt]*[wax+][rwaxbt+]*$/.test(t.value)) writes = true;
    if (t.kind !== 'name') continue;
    if (PYTHON_WRITES.test(t.value)) writes = true;
    // `x.__class__`, and modules' own private names (`glob._os`).
    if ((/^__/.test(t.value) && t.value !== '__name__') || (member(prev) && t.value[0] === '_'))
      return null;
    if (PYTHON_DENIED.has(t.value)) return null;
    if (t.value !== 'os' && t.value !== 'sys') continue;
    if (prev?.kind === 'name' && (prev.value === 'import' || prev.value === 'from')) continue;
    if (is(prev, ',') && !is(next, '.')) {
      // `import json, os`: anywhere else a bare `os` could be handed on.
      const start = tokens.slice(0, i).findLastIndex((x) => x.value === 'import');
      const list = tokens.slice(start + 1, i);
      if (start !== -1 && list.every((x) => x.kind === 'name' || is(x, ',') || is(x, '.')))
        continue;
    }
    const allowed = t.value === 'os' ? PYTHON_OS : PYTHON_SYS;
    if (member(prev) || !is(next, '.') || !allowed.has(tokens[i + 2]?.value ?? '')) return null;
  }
  return { effect: writes ? 'local-write' : 'read', absolute: absolutePaths(tokens) };
}

/** What the code can do, or null when that is not certain. */
export function readCode(src: string, language: Language): CodeReading | null {
  const tokens = tokenize(src, language);
  if (!tokens) return null;
  return language === 'node' ? readNode(tokens) : readPython(tokens, src);
}

/**
 * What a piece of code is, which decides how another value can take its place and stay a value:
 * - `string`, `template`, `format` (an f-string): text between quotes, each with its own escapes;
 * - `comment`;
 * - `member`: `cart.promo` in `json.cart.promo`, dot included. Any text can be written there;
 * - `key`: `promo` in `{ promo: 1 }`. Any text can be written there too;
 * - `name`, `part`: a (dotted) name anywhere else, or a piece of one;
 * - `number`;
 * - `plain`: inside text whose escapes are not tracked, so only letters, digits and the like;
 * - `line`: the rest of a line (a file name in a `sed` script);
 * - `awk`: anywhere in an `awk` program;
 * - `sedPattern:/`, `sedReplacement:/`, `sedText`: in a `sed` script, with the sign that ends it;
 *   with `json:` in front, between the double quotes of a JSON file.
 */
export type CodePlace =
  | 'string'
  | 'template'
  | 'format'
  | 'comment'
  | 'member'
  | 'key'
  | 'name'
  | 'part'
  | 'number'
  | 'plain'
  | 'line'
  | 'awk'
  | SedPlace
  | `json:${SedPlace}`;

export type SedPlace = 'sedText' | `sedPattern:${string}` | `sedReplacement:${string}`;

/** The place of each `[start, end)` range of the code; null where a value would not be safe. */
export function codePlaces(
  src: string,
  language: Language,
  ranges: { start: number; end: number }[],
): (CodePlace | null)[] {
  const spans: Span[] = [];
  if (!tokenize(src, language, spans)) return ranges.map(() => null);
  return ranges.map(({ start, end }) => {
    const text = spans.find(
      (s) => s.start <= start && end <= s.end && !['name', 'number', 'punct'].includes(s.kind),
    );
    if (text) {
      // `\\«n»`: the backslash would undo the first escape of the new value.
      if (afterBackslash(src, start)) return null;
      if (text.kind !== 'regex' && text.kind !== 'raw') return text.kind as CodePlace;
      return PLAIN.test(src.slice(start, end)) ? 'plain' : null;
    }
    const code = spans
      .filter((s) => s.kind === 'name' || s.kind === 'number' || s.kind === 'punct')
      .sort((a, b) => a.start - b.start);
    const first = code.findIndex((s) => s.end > start);
    const last = code.findLastIndex((s) => s.start < end);
    if (first === -1 || last < first) return null;
    const held = code.slice(first, last + 1);
    const whole = held[0]!.start === start && held.at(-1)!.end === end;
    if (held.length === 1 && held[0]!.kind === 'number') return whole ? 'number' : null;
    if (!whole) return held.length === 1 && held[0]!.kind === 'name' ? 'part' : null;
    if (
      !held.every((s, k) => (k % 2 ? s.value === '.' : s.kind === 'name')) ||
      held.length % 2 === 0
    )
      return null;
    const before = code[first - 1];
    if (language === 'node') {
      if (before?.value === '.' && before.end === start) return 'member';
      const field = before?.value === '{' || before?.value === ',';
      if (held.length === 1 && field && code[last + 1]?.value === ':') return 'key';
    }
    return 'name';
  });
}

/** Whether the character at `i` is escaped by a backslash before it. */
export function afterBackslash(text: string, i: number): boolean {
  return (/\\*$/.exec(text.slice(0, i))?.[0].length ?? 0) % 2 === 1;
}

/** Text that means the same in every kind of string and in a regular expression. */
const PLAIN = /^[\p{L}\p{N}_ :,@#%=<>&;~!-]*$/u;

export interface InlineCode {
  language: Language;
  /** The code, or null when it comes from standard input. */
  code: string | null;
  /** Its position in the arguments (-1 for standard input). */
  index: number;
}

/**
 * The code in `node -e <code>` or `python3 -c <code>`, wherever the program stands in `args`
 * (`timeout 5 node -e ...`). Null for anything else, and with options that load more code.
 */
export function inlineCode(args: string[]): InlineCode | null {
  const at = args.findIndex((a) =>
    /^(?:node|python3?|py)(?:\.exe)?$/i.test(a.replace(/\\/g, '/').split('/').pop() ?? ''),
  );
  if (at === -1) return null;
  const language: Language = /node(?:\.exe)?$/i.test(args[at]!) ? 'node' : 'python';
  const harmless =
    language === 'node' ? /^--input-type=(?:module|commonjs)$/ : /^-(?:[uBIEsS]+|Xutf8)$/;
  const takesCode = language === 'node' ? /^(?:-e|-p|-pe|--eval|--print)$/ : /^-c$/;
  let i = at + 1;
  while (i < args.length && harmless.test(args[i]!)) i++;
  if (i === args.length || args[i] === '-') return { language, code: null, index: -1 };
  if (!takesCode.test(args[i]!) || args[i + 1] === undefined) return null;
  return { language, code: args[i + 1]!, index: i + 1 };
}
