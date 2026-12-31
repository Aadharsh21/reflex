/**
 * A small Bash parser for the commands Claude Code runs through its Bash tool.
 *
 * It covers what real recorded commands use: simple commands, assignments, quoting (single,
 * double, ANSI-C), escapes, `&&` `||` `;` `&` lists, pipelines, subshells and brace groups,
 * redirects, heredocs, comments, `$(...)`, backticks and `${...}`. It does not evaluate
 * anything. Each word keeps its exact source text, so `render(parse(x))` re-parses to the same
 * tree, and a best-effort unquoted `value` for analysis.
 */

export interface Word {
  /** Exact source text, quotes included. */
  text: string;
  /** Unquoted value. Expansions (`$X`, `$(..)`) are kept verbatim. */
  value: string;
  /** True if any part was quoted. */
  quoted: boolean;
  /** True if the word contains a parameter, command or arithmetic expansion. */
  expands: boolean;
  /** Commands inside `$(...)` or backticks, parsed. */
  substitutions: CommandList[];
}

export interface Heredoc {
  delimiter: string;
  /** Quoted delimiter means the body is literal (no expansion). */
  quoted: boolean;
  stripTabs: boolean;
  body: string;
}

export interface Redirect {
  /** File descriptor written before the operator, e.g. the `2` in `2>file`. */
  fd: number | null;
  op: string;
  target: Word;
  heredoc?: Heredoc;
}

export interface SimpleCommand {
  type: 'command';
  assignments: Word[];
  words: Word[];
  redirects: Redirect[];
}

export interface Group {
  type: 'subshell' | 'group';
  body: CommandList;
  redirects: Redirect[];
}

export type Command = SimpleCommand | Group;

export interface Pipeline {
  negated: boolean;
  commands: Command[];
  /** Operators between commands: `|` or `|&`. */
  pipes: string[];
}

export interface ListItem {
  pipeline: Pipeline;
  /** Operator after this pipeline: `&&`, `||`, `;`, `&`, or null at the end. */
  op: '&&' | '||' | ';' | '&' | null;
}

export interface CommandList {
  items: ListItem[];
}

export class BashParseError extends Error {
  readonly pos: number;
  constructor(message: string, pos: number) {
    super(`${message} at ${pos}`);
    this.name = 'BashParseError';
    this.pos = pos;
  }
}

const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=/;
const META = new Set([';', '&', '|', '<', '>', '(', ')', ' ', '\t', '\n']);

class Parser {
  pos = 0;
  /** Where each item of the outermost list ends, before its operator. */
  readonly ends: number[] = [];
  private pending: Redirect[] = [];

  private readonly src: string;
  constructor(src: string) {
    this.src = src;
  }

  private peek(n = 0): string {
    return this.src[this.pos + n] ?? '';
  }

  private startsWith(s: string): boolean {
    return this.src.startsWith(s, this.pos);
  }

  private eof(): boolean {
    return this.pos >= this.src.length;
  }

  /** Skip spaces, tabs, line continuations and comments; optionally newlines too. */
  private skipBlank(newlines: boolean): void {
    for (;;) {
      const c = this.peek();
      if (c === ' ' || c === '\t' || c === '\r') this.pos++;
      else if (c === '\\' && this.peek(1) === '\n') this.pos += 2;
      else if (c === '#') {
        while (!this.eof() && this.peek() !== '\n') this.pos++;
      } else if (c === '\n' && newlines) this.consumeNewline();
      else return;
    }
  }

  /** A newline ends the current line, so any heredoc bodies start right after it. */
  private consumeNewline(): void {
    this.pos++;
    const docs = this.pending;
    this.pending = [];
    for (const r of docs) {
      const h = r.heredoc!;
      const lines: string[] = [];
      for (;;) {
        if (this.eof()) break;
        let end = this.src.indexOf('\n', this.pos);
        if (end === -1) end = this.src.length;
        const raw = this.src.slice(this.pos, end);
        this.pos = Math.min(end + 1, this.src.length);
        const line = h.stripTabs ? raw.replace(/^\t+/, '') : raw;
        if (line.replace(/\r$/, '') === h.delimiter) break;
        lines.push(raw);
      }
      h.body = lines.length ? `${lines.join('\n')}\n` : '';
    }
  }

  parseList(close: string | null): CommandList {
    const items: ListItem[] = [];
    for (;;) {
      this.skipBlank(true);
      if (this.eof()) break;
      if (close && this.peek() === close) break;
      if (this.peek() === ';' || this.peek() === '&') {
        // Stray separator (e.g. leading `;`): attach to previous item or skip.
        this.pos++;
        continue;
      }
      const pipeline = this.parsePipeline();
      if (close === null) this.ends.push(this.src.slice(0, this.pos).trimEnd().length);
      this.skipBlank(false);
      let op: ListItem['op'] = null;
      if (this.startsWith('&&')) {
        op = '&&';
        this.pos += 2;
      } else if (this.startsWith('||')) {
        op = '||';
        this.pos += 2;
      } else if (this.startsWith(';;')) {
        throw new BashParseError('case statements are not supported', this.pos);
      } else if (this.peek() === ';') {
        op = ';';
        this.pos++;
      } else if (this.peek() === '&') {
        op = '&';
        this.pos++;
      } else if (this.peek() === '\n') {
        op = ';';
        this.consumeNewline();
      }
      items.push({ pipeline, op });
      if (op === null) {
        this.skipBlank(true);
        if (this.eof() || (close && this.peek() === close)) break;
      }
    }
    if (items.length > 0) {
      const last = items[items.length - 1]!;
      if (last.op === ';') last.op = null;
    }
    return { items };
  }

  private parsePipeline(): Pipeline {
    let negated = false;
    if (this.peek() === '!' && (this.peek(1) === ' ' || this.peek(1) === '\t')) {
      negated = true;
      this.pos++;
      this.skipBlank(false);
    }
    const commands: Command[] = [this.parseCommand()];
    const pipes: string[] = [];
    for (;;) {
      this.skipBlank(false);
      if (this.peek() === '|' && this.peek(1) !== '|') {
        const op = this.peek(1) === '&' ? '|&' : '|';
        this.pos += op.length;
        pipes.push(op);
        this.skipBlank(true);
        commands.push(this.parseCommand());
      } else break;
    }
    return { negated, commands, pipes };
  }

  private parseCommand(): Command {
    this.skipBlank(false);
    if (this.peek() === '(') {
      this.pos++;
      const body = this.parseList(')');
      if (this.peek() !== ')') throw new BashParseError('unclosed (', this.pos);
      this.pos++;
      return { type: 'subshell', body, redirects: this.parseTrailingRedirects() };
    }
    if (this.peek() === '{' && /[\s]/.test(this.peek(1))) {
      this.pos++;
      const body = this.parseList('}');
      if (this.peek() !== '}') throw new BashParseError('unclosed {', this.pos);
      this.pos++;
      return { type: 'group', body, redirects: this.parseTrailingRedirects() };
    }
    const cmd: SimpleCommand = { type: 'command', assignments: [], words: [], redirects: [] };
    for (;;) {
      this.skipBlank(false);
      if (this.eof()) break;
      const c = this.peek();
      if (
        c === '\n' ||
        c === ';' ||
        c === '|' ||
        c === ')' ||
        (c === '&' && this.peek(1) !== '>')
      ) {
        break;
      }
      if (c === '}' && cmd.words.length === 0 && cmd.assignments.length === 0) break;
      const redirect = this.tryRedirect();
      if (redirect) {
        cmd.redirects.push(redirect);
        continue;
      }
      if (c === '(') throw new BashParseError('unexpected (', this.pos);
      const word = this.readWord();
      if (cmd.words.length === 0 && ASSIGN.test(word.text)) cmd.assignments.push(word);
      else cmd.words.push(word);
    }
    if (cmd.words.length === 0 && cmd.assignments.length === 0 && cmd.redirects.length === 0) {
      throw new BashParseError('expected a command', this.pos);
    }
    return cmd;
  }

  private parseTrailingRedirects(): Redirect[] {
    const out: Redirect[] = [];
    for (;;) {
      this.skipBlank(false);
      const r = this.tryRedirect();
      if (!r) return out;
      out.push(r);
    }
  }

  private tryRedirect(): Redirect | null {
    const start = this.pos;
    let fd: number | null = null;
    const m = /^\d+(?=[<>])/.exec(this.src.slice(this.pos, this.pos + 4));
    if (m) {
      fd = Number(m[0]);
      this.pos += m[0].length;
    }
    const ops = ['&>>', '&>', '<<<', '<<-', '<<', '<>', '>>', '>|', '>&', '<&', '>', '<'];
    const op = ops.find((o) => this.startsWith(o));
    if (!op) {
      this.pos = start;
      return null;
    }
    this.pos += op.length;
    this.skipBlank(false);
    if (this.eof()) throw new BashParseError('missing redirect target', this.pos);
    const target = this.readWord();
    const r: Redirect = { fd, op, target };
    if (op === '<<' || op === '<<-') {
      r.heredoc = {
        delimiter: target.value,
        quoted: target.quoted,
        stripTabs: op === '<<-',
        body: '',
      };
      this.pending.push(r);
    }
    return r;
  }

  /** Read one word, honoring quotes and nested expansions. */
  readWord(): Word {
    const start = this.pos;
    let value = '';
    let quoted = false;
    let expands = false;
    const substitutions: CommandList[] = [];

    while (!this.eof()) {
      const c = this.peek();
      if (META.has(c)) break;
      if (c === '\\') {
        if (this.peek(1) === '\n') {
          this.pos += 2;
          continue;
        }
        value += this.peek(1);
        quoted = true;
        this.pos += 2;
      } else if (c === "'") {
        const end = this.src.indexOf("'", this.pos + 1);
        if (end === -1) throw new BashParseError("unclosed '", this.pos);
        value += this.src.slice(this.pos + 1, end);
        quoted = true;
        this.pos = end + 1;
      } else if (c === '$' && this.peek(1) === "'") {
        this.pos += 2;
        let s = '';
        while (!this.eof() && this.peek() !== "'") {
          if (this.peek() === '\\') {
            const e = this.peek(1);
            s += e === 'n' ? '\n' : e === 't' ? '\t' : e === 'r' ? '\r' : e === '0' ? '\0' : e;
            this.pos += 2;
          } else s += this.src[this.pos++];
        }
        if (this.eof()) throw new BashParseError("unclosed $'", this.pos);
        this.pos++;
        value += s;
        quoted = true;
      } else if (c === '"') {
        quoted = true;
        this.pos++;
        while (!this.eof() && this.peek() !== '"') {
          const d = this.peek();
          if (d === '\\' && '"\\$`\n'.includes(this.peek(1))) {
            if (this.peek(1) !== '\n') value += this.peek(1);
            this.pos += 2;
          } else if (d === '$' || d === '`') {
            const x = this.readExpansion();
            value += x.text;
            expands = true;
            if (x.sub) substitutions.push(x.sub);
          } else {
            value += d;
            this.pos++;
          }
        }
        if (this.eof()) throw new BashParseError('unclosed "', start);
        this.pos++;
      } else if (c === '$' || c === '`') {
        const x = this.readExpansion();
        value += x.text;
        if (x.text !== '$') expands = true;
        if (x.sub) substitutions.push(x.sub);
      } else if (c === '{' && this.pos === start && this.peek(1) === '}') {
        value += '{}';
        this.pos += 2;
      } else {
        value += c;
        this.pos++;
      }
    }
    if (this.pos === start) throw new BashParseError('expected a word', this.pos);
    return { text: this.src.slice(start, this.pos), value, quoted, expands, substitutions };
  }

  private readExpansion(): { text: string; sub?: CommandList } {
    const start = this.pos;
    if (this.peek() === '`') {
      let end = this.pos + 1;
      while (end < this.src.length && this.src[end] !== '`') end += this.src[end] === '\\' ? 2 : 1;
      if (end >= this.src.length) throw new BashParseError('unclosed `', start);
      const inner = this.src.slice(this.pos + 1, end).replace(/\\([`\\$])/g, '$1');
      this.pos = end + 1;
      return { text: this.src.slice(start, this.pos), sub: parseBash(inner) };
    }
    if (this.startsWith('$((')) {
      this.pos = this.matchClose(this.pos + 1, '(', ')');
      return { text: this.src.slice(start, this.pos) };
    }
    if (this.startsWith('$(')) {
      const sub = new Parser(this.src);
      sub.pos = this.pos + 2;
      const body = sub.parseList(')');
      if (sub.peek() !== ')') throw new BashParseError('unclosed $(', start);
      this.pos = sub.pos + 1;
      return { text: this.src.slice(start, this.pos), sub: body };
    }
    if (this.startsWith('${')) {
      this.pos = this.matchClose(this.pos + 1, '{', '}');
      return { text: this.src.slice(start, this.pos) };
    }
    const m = /^\$(?:[A-Za-z_][A-Za-z0-9_]*|[0-9#?$!@*-])/.exec(this.src.slice(this.pos));
    if (m) {
      this.pos += m[0].length;
      return { text: m[0] };
    }
    this.pos++;
    return { text: '$' };
  }

  /** Position just after the bracket that closes the one at `open`. */
  private matchClose(open: number, o: string, c: string): number {
    let depth = 0;
    for (let i = open; i < this.src.length; i++) {
      const ch = this.src[i];
      if (ch === '\\') {
        i++;
      } else if (ch === "'") {
        const end = this.src.indexOf("'", i + 1);
        if (end === -1) break;
        i = end;
      } else if (ch === o) depth++;
      else if (ch === c) {
        depth--;
        if (depth === 0) return i + 1;
      }
    }
    throw new BashParseError(`unclosed ${o}`, open);
  }
}

/** Parse a Bash command string. Throws `BashParseError` on syntax it cannot handle. */
export function parseBash(src: string): CommandList {
  const p = new Parser(src);
  const list = p.parseList(null);
  if (p.pos < src.length) throw new BashParseError('unexpected character', p.pos);
  return list;
}

/** Where each item of `parseBash(src).items` ends in `src`, or null when it cannot be parsed. */
export function listEnds(src: string): number[] | null {
  const p = new Parser(src);
  try {
    p.parseList(null);
  } catch {
    return null;
  }
  return p.pos < src.length ? null : p.ends;
}

/** Parse, returning null instead of throwing. */
export function tryParseBash(src: string): CommandList | null {
  try {
    return parseBash(src);
  } catch {
    return null;
  }
}

function renderRedirect(r: Redirect): string {
  return `${r.fd ?? ''}${r.op}${r.op.startsWith('<<') && r.op !== '<<<' ? '' : ' '}${r.target.text}`;
}

function heredocsOf(cmd: Command): Redirect[] {
  return cmd.redirects.filter((r) => r.heredoc);
}

function renderCommand(cmd: Command): string {
  if (cmd.type === 'command') {
    return [
      ...cmd.assignments.map((w) => w.text),
      ...cmd.words.map((w) => w.text),
      ...cmd.redirects.map(renderRedirect),
    ].join(' ');
  }
  const inner = render(cmd.body);
  const body = cmd.type === 'subshell' ? `(${inner})` : `{ ${inner}; }`;
  return [body, ...cmd.redirects.map(renderRedirect)].join(' ');
}

/** Render a parsed list back to Bash. Heredoc bodies follow the line that opens them. */
export function render(list: CommandList): string {
  let out = '';
  list.items.forEach((item, i) => {
    const p = item.pipeline;
    let line = p.negated ? '! ' : '';
    p.commands.forEach((c, k) => {
      if (k > 0) line += ` ${p.pipes[k - 1]} `;
      line += renderCommand(c);
    });
    const docs = p.commands.flatMap(heredocsOf);
    out += line;
    if (docs.length > 0) {
      out += item.op && item.op !== ';' ? ` ${item.op}` : '';
      out += '\n';
      for (const d of docs) out += `${d.heredoc!.body}${d.heredoc!.delimiter}\n`;
    } else if (item.op) {
      out +=
        item.op === ';'
          ? '; '
          : item.op === '&' && i === list.items.length - 1
            ? ' &'
            : ` ${item.op} `;
    }
  });
  return out.replace(/\n$/, '').trimEnd();
}

/** Every simple command in the list, including those inside groups and substitutions. */
export function allCommands(list: CommandList): SimpleCommand[] {
  const out: SimpleCommand[] = [];
  const visitWord = (w: Word) => {
    for (const s of w.substitutions) out.push(...allCommands(s));
  };
  for (const item of list.items) {
    for (const c of item.pipeline.commands) {
      if (c.type === 'command') {
        out.push(c);
        c.words.forEach(visitWord);
        c.assignments.forEach(visitWord);
        for (const r of c.redirects) visitWord(r.target);
      } else {
        out.push(...allCommands(c.body));
      }
    }
  }
  return out;
}

/** argv values of a simple command. */
export function argv(cmd: SimpleCommand): string[] {
  return cmd.words.map((w) => w.value);
}

/** Quote a value so Bash reads it back as exactly one literal word. */
export function quoteArg(value: string): string {
  if (value === '') return "''";
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * A quoting-independent key for a command: `git commit -m "a b"` and `git commit -m 'a b'`
 * get the same key. Used to match replays and compare effect traces. Falls back to the
 * whitespace-normalized text when the command does not parse.
 */
export function canonicalCommand(command: string): string {
  const list = tryParseBash(command);
  if (!list) return `raw:${command.trim().replace(/\s+/g, ' ')}`;
  const cmd = (c: Command): unknown =>
    c.type === 'command'
      ? {
          a: c.assignments.map((w) => w.value),
          w: c.words.map((w) => w.value),
          r: c.redirects.map((r) => [r.fd, r.op, r.target.value, r.heredoc?.body ?? null]),
        }
      : {
          g: c.type,
          b: canonicalCommand(render(c.body)),
          r: c.redirects.map((r) => [r.fd, r.op, r.target.value]),
        };
  return JSON.stringify(
    list.items.map((i) => [
      i.pipeline.negated,
      i.pipeline.commands.map(cmd),
      i.pipeline.pipes,
      i.op,
    ]),
  );
}
