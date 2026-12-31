import { createRequire as __reflexCreateRequire } from 'node:module'; const require = __reflexCreateRequire(import.meta.url);

// ../core/src/paths.ts
import { existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
function toPosix(p) {
  let s = p.replace(/\\/g, "/");
  if (s.length > 1) s = s.replace(/\/+$/, "");
  return s.replace(/^\.\//, "");
}
function isWindowsAbs(p) {
  return /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("\\\\");
}
function isAbsoluteAny(p) {
  return p.startsWith("/") || isWindowsAbs(p);
}
function relativize(p, root) {
  const path = toPosix(p);
  if (!isAbsoluteAny(p)) return path === "" ? "." : path;
  const r = toPosix(root);
  const ci = isWindowsAbs(p) || isWindowsAbs(root);
  const a = ci ? path.toLowerCase() : path;
  const b = ci ? r.toLowerCase() : r;
  if (a === b) return ".";
  if (a.startsWith(`${b}/`)) return path.slice(r.length + 1);
  return path;
}
function findRepoRoot(start) {
  let dir = start;
  for (let i = 0; i < 64; i++) {
    if (existsSync(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return start;
}
function folderAliases(folder) {
  const out = /* @__PURE__ */ new Set([folder]);
  try {
    if (existsSync(folder)) out.add(realpathSync.native(folder));
  } catch {
  }
  for (const f of [...out]) {
    const posix = f.replace(/\\/g, "/");
    if (/^\/private\/(?:var|tmp|etc)(?:\/|$)/.test(posix)) out.add(posix.slice("/private".length));
    else if (/^\/(?:var|tmp|etc)(?:\/|$)/.test(posix)) out.add(`/private${posix}`);
  }
  return [...out];
}

// ../core/src/bash.ts
var BashParseError = class extends Error {
  pos;
  constructor(message, pos) {
    super(`${message} at ${pos}`);
    this.name = "BashParseError";
    this.pos = pos;
  }
};
var ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=/;
var META = /* @__PURE__ */ new Set([";", "&", "|", "<", ">", "(", ")", " ", "	", "\n"]);
var Parser = class _Parser {
  pos = 0;
  /** Where each item of the outermost list ends, before its operator. */
  ends = [];
  pending = [];
  src;
  constructor(src) {
    this.src = src;
  }
  peek(n = 0) {
    return this.src[this.pos + n] ?? "";
  }
  startsWith(s) {
    return this.src.startsWith(s, this.pos);
  }
  eof() {
    return this.pos >= this.src.length;
  }
  /** Skip spaces, tabs, line continuations and comments; optionally newlines too. */
  skipBlank(newlines) {
    for (; ; ) {
      const c = this.peek();
      if (c === " " || c === "	" || c === "\r") this.pos++;
      else if (c === "\\" && this.peek(1) === "\n") this.pos += 2;
      else if (c === "#") {
        while (!this.eof() && this.peek() !== "\n") this.pos++;
      } else if (c === "\n" && newlines) this.consumeNewline();
      else return;
    }
  }
  /** A newline ends the current line, so any heredoc bodies start right after it. */
  consumeNewline() {
    this.pos++;
    const docs = this.pending;
    this.pending = [];
    for (const r of docs) {
      const h = r.heredoc;
      const lines = [];
      for (; ; ) {
        if (this.eof()) break;
        let end = this.src.indexOf("\n", this.pos);
        if (end === -1) end = this.src.length;
        const raw = this.src.slice(this.pos, end);
        this.pos = Math.min(end + 1, this.src.length);
        const line = h.stripTabs ? raw.replace(/^\t+/, "") : raw;
        if (line.replace(/\r$/, "") === h.delimiter) break;
        lines.push(raw);
      }
      h.body = lines.length ? `${lines.join("\n")}
` : "";
    }
  }
  parseList(close) {
    const items = [];
    for (; ; ) {
      this.skipBlank(true);
      if (this.eof()) break;
      if (close && this.peek() === close) break;
      if (this.peek() === ";" || this.peek() === "&") {
        this.pos++;
        continue;
      }
      const pipeline = this.parsePipeline();
      if (close === null) this.ends.push(this.src.slice(0, this.pos).trimEnd().length);
      this.skipBlank(false);
      let op = null;
      if (this.startsWith("&&")) {
        op = "&&";
        this.pos += 2;
      } else if (this.startsWith("||")) {
        op = "||";
        this.pos += 2;
      } else if (this.startsWith(";;")) {
        throw new BashParseError("case statements are not supported", this.pos);
      } else if (this.peek() === ";") {
        op = ";";
        this.pos++;
      } else if (this.peek() === "&") {
        op = "&";
        this.pos++;
      } else if (this.peek() === "\n") {
        op = ";";
        this.consumeNewline();
      }
      items.push({ pipeline, op });
      if (op === null) {
        this.skipBlank(true);
        if (this.eof() || close && this.peek() === close) break;
      }
    }
    if (items.length > 0) {
      const last = items[items.length - 1];
      if (last.op === ";") last.op = null;
    }
    return { items };
  }
  parsePipeline() {
    let negated = false;
    if (this.peek() === "!" && (this.peek(1) === " " || this.peek(1) === "	")) {
      negated = true;
      this.pos++;
      this.skipBlank(false);
    }
    const commands = [this.parseCommand()];
    const pipes = [];
    for (; ; ) {
      this.skipBlank(false);
      if (this.peek() === "|" && this.peek(1) !== "|") {
        const op = this.peek(1) === "&" ? "|&" : "|";
        this.pos += op.length;
        pipes.push(op);
        this.skipBlank(true);
        commands.push(this.parseCommand());
      } else break;
    }
    return { negated, commands, pipes };
  }
  parseCommand() {
    this.skipBlank(false);
    if (this.peek() === "(") {
      this.pos++;
      const body = this.parseList(")");
      if (this.peek() !== ")") throw new BashParseError("unclosed (", this.pos);
      this.pos++;
      return { type: "subshell", body, redirects: this.parseTrailingRedirects() };
    }
    if (this.peek() === "{" && /[\s]/.test(this.peek(1))) {
      this.pos++;
      const body = this.parseList("}");
      if (this.peek() !== "}") throw new BashParseError("unclosed {", this.pos);
      this.pos++;
      return { type: "group", body, redirects: this.parseTrailingRedirects() };
    }
    const cmd = { type: "command", assignments: [], words: [], redirects: [] };
    for (; ; ) {
      this.skipBlank(false);
      if (this.eof()) break;
      const c = this.peek();
      if (c === "\n" || c === ";" || c === "|" || c === ")" || c === "&" && this.peek(1) !== ">") {
        break;
      }
      if (c === "}" && cmd.words.length === 0 && cmd.assignments.length === 0) break;
      const redirect = this.tryRedirect();
      if (redirect) {
        cmd.redirects.push(redirect);
        continue;
      }
      if (c === "(") throw new BashParseError("unexpected (", this.pos);
      const word = this.readWord();
      if (cmd.words.length === 0 && ASSIGN.test(word.text)) cmd.assignments.push(word);
      else cmd.words.push(word);
    }
    if (cmd.words.length === 0 && cmd.assignments.length === 0 && cmd.redirects.length === 0) {
      throw new BashParseError("expected a command", this.pos);
    }
    return cmd;
  }
  parseTrailingRedirects() {
    const out = [];
    for (; ; ) {
      this.skipBlank(false);
      const r = this.tryRedirect();
      if (!r) return out;
      out.push(r);
    }
  }
  tryRedirect() {
    const start = this.pos;
    let fd2 = null;
    const m = /^\d+(?=[<>])/.exec(this.src.slice(this.pos, this.pos + 4));
    if (m) {
      fd2 = Number(m[0]);
      this.pos += m[0].length;
    }
    const ops = ["&>>", "&>", "<<<", "<<-", "<<", "<>", ">>", ">|", ">&", "<&", ">", "<"];
    const op = ops.find((o) => this.startsWith(o));
    if (!op) {
      this.pos = start;
      return null;
    }
    this.pos += op.length;
    this.skipBlank(false);
    if (this.eof()) throw new BashParseError("missing redirect target", this.pos);
    const target = this.readWord();
    const r = { fd: fd2, op, target };
    if (op === "<<" || op === "<<-") {
      r.heredoc = {
        delimiter: target.value,
        quoted: target.quoted,
        stripTabs: op === "<<-",
        body: ""
      };
      this.pending.push(r);
    }
    return r;
  }
  /** Read one word, honoring quotes and nested expansions. */
  readWord() {
    const start = this.pos;
    let value = "";
    let quoted = false;
    let expands = false;
    const substitutions = [];
    while (!this.eof()) {
      const c = this.peek();
      if (META.has(c)) break;
      if (c === "\\") {
        if (this.peek(1) === "\n") {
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
      } else if (c === "$" && this.peek(1) === "'") {
        this.pos += 2;
        let s = "";
        while (!this.eof() && this.peek() !== "'") {
          if (this.peek() === "\\") {
            const e = this.peek(1);
            s += e === "n" ? "\n" : e === "t" ? "	" : e === "r" ? "\r" : e === "0" ? "\0" : e;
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
          if (d === "\\" && '"\\$`\n'.includes(this.peek(1))) {
            if (this.peek(1) !== "\n") value += this.peek(1);
            this.pos += 2;
          } else if (d === "$" || d === "`") {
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
      } else if (c === "$" || c === "`") {
        const x = this.readExpansion();
        value += x.text;
        if (x.text !== "$") expands = true;
        if (x.sub) substitutions.push(x.sub);
      } else if (c === "{" && this.pos === start && this.peek(1) === "}") {
        value += "{}";
        this.pos += 2;
      } else {
        value += c;
        this.pos++;
      }
    }
    if (this.pos === start) throw new BashParseError("expected a word", this.pos);
    return { text: this.src.slice(start, this.pos), value, quoted, expands, substitutions };
  }
  readExpansion() {
    const start = this.pos;
    if (this.peek() === "`") {
      let end = this.pos + 1;
      while (end < this.src.length && this.src[end] !== "`") end += this.src[end] === "\\" ? 2 : 1;
      if (end >= this.src.length) throw new BashParseError("unclosed `", start);
      const inner = this.src.slice(this.pos + 1, end).replace(/\\([`\\$])/g, "$1");
      this.pos = end + 1;
      return { text: this.src.slice(start, this.pos), sub: parseBash(inner) };
    }
    if (this.startsWith("$((")) {
      this.pos = this.matchClose(this.pos + 1, "(", ")");
      return { text: this.src.slice(start, this.pos) };
    }
    if (this.startsWith("$(")) {
      const sub2 = new _Parser(this.src);
      sub2.pos = this.pos + 2;
      const body = sub2.parseList(")");
      if (sub2.peek() !== ")") throw new BashParseError("unclosed $(", start);
      this.pos = sub2.pos + 1;
      return { text: this.src.slice(start, this.pos), sub: body };
    }
    if (this.startsWith("${")) {
      this.pos = this.matchClose(this.pos + 1, "{", "}");
      return { text: this.src.slice(start, this.pos) };
    }
    const m = /^\$(?:[A-Za-z_][A-Za-z0-9_]*|[0-9#?$!@*-])/.exec(this.src.slice(this.pos));
    if (m) {
      this.pos += m[0].length;
      return { text: m[0] };
    }
    this.pos++;
    return { text: "$" };
  }
  /** Position just after the bracket that closes the one at `open`. */
  matchClose(open, o, c) {
    let depth = 0;
    for (let i = open; i < this.src.length; i++) {
      const ch = this.src[i];
      if (ch === "\\") {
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
};
function parseBash(src) {
  const p = new Parser(src);
  const list = p.parseList(null);
  if (p.pos < src.length) throw new BashParseError("unexpected character", p.pos);
  return list;
}
function listEnds(src) {
  const p = new Parser(src);
  try {
    p.parseList(null);
  } catch {
    return null;
  }
  return p.pos < src.length ? null : p.ends;
}
function tryParseBash(src) {
  try {
    return parseBash(src);
  } catch {
    return null;
  }
}
function renderRedirect(r) {
  return `${r.fd ?? ""}${r.op}${r.op.startsWith("<<") && r.op !== "<<<" ? "" : " "}${r.target.text}`;
}
function heredocsOf(cmd) {
  return cmd.redirects.filter((r) => r.heredoc);
}
function renderCommand(cmd) {
  if (cmd.type === "command") {
    return [
      ...cmd.assignments.map((w) => w.text),
      ...cmd.words.map((w) => w.text),
      ...cmd.redirects.map(renderRedirect)
    ].join(" ");
  }
  const inner = render(cmd.body);
  const body = cmd.type === "subshell" ? `(${inner})` : `{ ${inner}; }`;
  return [body, ...cmd.redirects.map(renderRedirect)].join(" ");
}
function render(list) {
  let out = "";
  list.items.forEach((item, i) => {
    const p = item.pipeline;
    let line = p.negated ? "! " : "";
    p.commands.forEach((c, k) => {
      if (k > 0) line += ` ${p.pipes[k - 1]} `;
      line += renderCommand(c);
    });
    const docs = p.commands.flatMap(heredocsOf);
    out += line;
    if (docs.length > 0) {
      out += item.op && item.op !== ";" ? ` ${item.op}` : "";
      out += "\n";
      for (const d of docs) out += `${d.heredoc.body}${d.heredoc.delimiter}
`;
    } else if (item.op) {
      out += item.op === ";" ? "; " : item.op === "&" && i === list.items.length - 1 ? " &" : ` ${item.op} `;
    }
  });
  return out.replace(/\n$/, "").trimEnd();
}
function allCommands(list) {
  const out = [];
  const visitWord = (w) => {
    for (const s of w.substitutions) out.push(...allCommands(s));
  };
  for (const item of list.items) {
    for (const c of item.pipeline.commands) {
      if (c.type === "command") {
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
function argv(cmd) {
  return cmd.words.map((w) => w.value);
}
function quoteArg(value) {
  if (value === "") return "''";
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
function canonicalCommand(command) {
  const list = tryParseBash(command);
  if (!list) return `raw:${command.trim().replace(/\s+/g, " ")}`;
  const cmd = (c) => c.type === "command" ? {
    a: c.assignments.map((w) => w.value),
    w: c.words.map((w) => w.value),
    r: c.redirects.map((r) => [r.fd, r.op, r.target.value, r.heredoc?.body ?? null])
  } : {
    g: c.type,
    b: canonicalCommand(render(c.body)),
    r: c.redirects.map((r) => [r.fd, r.op, r.target.value])
  };
  return JSON.stringify(
    list.items.map((i) => [
      i.pipeline.negated,
      i.pipeline.commands.map(cmd),
      i.pipeline.pipes,
      i.op
    ])
  );
}

// ../core/src/inline-code.ts
var words = (s) => new Set(s.split(/\s+/).filter(Boolean));
var NODE_MODULES = words("fs path fs/promises");
var NODE_PROCESS = words("argv exit exitCode cwd stdout stderr platform");
var NODE_DENIED = words(`
  eval Function globalThis global self window this arguments module exports import WebAssembly
  fetch WebSocket WebSocketStream EventSource XMLHttpRequest Worker SharedWorker BroadcastChannel
  MessageChannel navigator localStorage sessionStorage Reflect Proxy Bun Deno
  async_hooks child_process cluster dgram diagnostics_channel dns domain http http2 https
  inspector net os perf_hooks process punycode querystring quic readline repl require sea sqlite
  stream test tls trace_events tty v8 vm wasi worker_threads zlib
  constructor prototype __proto__ __defineGetter__ __defineSetter__ __lookupGetter__ callee caller
  binding mainModule getBuiltinModule dlopen`);
var NODE_WRITES = /^(?:write|append|mkdir|mkdtemp|rm|unlink|rename|copy|cp|truncate|symlink|link|open|createWriteStream|l?chmod|l?chown|l?utimes|f(?:truncate|chmod|chown|utimes|write))/;
var PYTHON_MODULES = words(
  "json re glob pathlib io collections itertools functools string textwrap csv copy math typing unicodedata datetime tomllib os os.path sys shutil"
);
var PYTHON_OS = words(
  "path listdir scandir walk makedirs mkdir rename replace remove unlink rmdir sep linesep getcwd stat fspath"
);
var PYTHON_SYS = words("argv exit stdin stdout stderr");
var PYTHON_DENIED = words(`
  eval exec compile globals locals vars getattr setattr delattr breakpoint input
  subprocess socket importlib builtins ctypes codecs home expanduser expandvars`);
var PYTHON_WRITES = /^(?:write|dump$|remove|unlink|rename|replace$|mkdir|makedirs|rmdir|rmtree|touch|copy|move|symlink_to|hardlink_to|link_to|chmod|make_archive|unpack_archive)/;
var TEXT_CALLS = words(`
  push unshift append insert extend add set get has includes indexOf startsWith endsWith startswith
  endswith replace replaceAll split find count match test sub findall search log print concat`);
var BEFORE_REGEX = words("return typeof case in of delete void throw new else do await yield");
var ESCAPES = { n: "\n", t: "	", r: "\r", b: "\b", f: "\f", v: "\v" };
function unescaped(s) {
  return s.replace(
    /\\(?:x([0-9a-fA-F]{2})|u\{([0-9a-fA-F]{1,6})\}|u([0-9a-fA-F]{4})|(\r?\n)|([\s\S]))/g,
    (_, x, braced, u, line, ch) => {
      const hex = x ?? braced ?? u;
      if (hex) {
        const n = Number.parseInt(hex, 16);
        return n <= 1114111 ? String.fromCodePoint(n) : "";
      }
      return line ? "" : ESCAPES[ch] ?? ch;
    }
  );
}
function tokenize(src, language, spans, base = 0) {
  const js = language === "node";
  const out = [];
  const span = (kind, start, end) => spans?.push({ kind, start: base + start, end: base + end, value: src.slice(start, end) });
  let i = 0;
  const holeEnd = (text, from) => {
    let depth = 1;
    for (let k = from; k < text.length; k++) {
      const c = text[k];
      if (c === '"' || c === "'" || c === "`") {
        const end = text.indexOf(c, k + 1);
        if (end === -1) return -1;
        k = end;
      } else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) return k;
    }
    return -1;
  };
  const interpolated = (body, at, kind) => {
    let text = "";
    let from = 0;
    const flush = () => {
      if (text) out.push({ kind: "string", value: unescaped(text) });
      text = "";
    };
    out.push({ kind: "punct", value: "(" });
    for (let k = 0; k < body.length; k++) {
      if (body[k] === "\\") {
        text += body.slice(k, k + 2);
        k++;
      } else if (!js && (body.startsWith("{{", k) || body.startsWith("}}", k))) {
        text += body[k++];
      } else if (js ? body.startsWith("${", k) : body[k] === "{") {
        const start = k + (js ? 2 : 1);
        const end = holeEnd(body, start);
        const inside = spans && [];
        const inner = end === -1 ? null : tokenize(body.slice(start, end), language, inside, base + at + start);
        if (!inner) return false;
        for (const s of inside ?? [])
          spans.push(!js && s.kind === "string" ? { ...s, kind: "raw" } : s);
        span(kind, at + from, at + k);
        from = end + 1;
        flush();
        out.push({ kind: "punct", value: "+" }, ...inner, { kind: "punct", value: "+" });
        k = end;
      } else text += body[k];
    }
    flush();
    span(kind, at + from, at + body.length);
    out.push({ kind: "punct", value: ")" });
    return true;
  };
  while (i < src.length) {
    const rest = src.slice(i);
    const skip = (js ? /^(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)/ : /^(?:\s+|#[^\n]*|\\\r?\n)/).exec(
      rest
    );
    if (skip) {
      if (/^[#/]/.test(skip[0])) span("comment", i, i + skip[0].length);
      i += skip[0].length;
      continue;
    }
    if (!js) {
      const str = /^([rbfuRBFU]{0,2})('''|"""|'|")/.exec(rest);
      if (str) {
        const [open, prefix, q] = str;
        let end = i + open.length;
        while (end < src.length && !src.startsWith(q, end)) {
          if (q.length === 1 && src[end] === "\n") return null;
          end += src[end] === "\\" ? 2 : 1;
        }
        if (end >= src.length) return null;
        const body = src.slice(i + open.length, end);
        const raw = /[rb]/i.test(prefix);
        if (/f/i.test(prefix)) {
          if (!interpolated(body, i + open.length, raw ? "raw" : "format")) return null;
        } else {
          out.push({ kind: "string", value: /r/i.test(prefix) ? body : unescaped(body) });
          span(raw ? "raw" : "string", i + open.length, end);
        }
        i = end + q.length;
        continue;
      }
    } else if (rest[0] === "'" || rest[0] === '"') {
      const m = /^(['"])((?:\\[\s\S]|(?!\1)[^\\\n])*)\1/.exec(rest);
      if (!m) return null;
      out.push({ kind: "string", value: unescaped(m[2]) });
      span("string", i + 1, i + m[0].length - 1);
      i += m[0].length;
      continue;
    } else if (rest[0] === "`") {
      let end = i + 1;
      while (end < src.length && src[end] !== "`") {
        if (src[end] === "\\") end += 2;
        else if (src.startsWith("${", end)) {
          const close = holeEnd(src, end + 2);
          if (close === -1) return null;
          end = close + 1;
        } else end++;
      }
      const tagged = out.at(-1)?.kind === "name" && !BEFORE_REGEX.has(out.at(-1).value);
      if (end >= src.length || !interpolated(src.slice(i + 1, end), i + 1, tagged ? "raw" : "template"))
        return null;
      i = end + 1;
      continue;
    } else if (rest[0] === "/") {
      const prev = out.at(-1);
      const value = prev && (prev.kind === "punct" ? /^[)\]}]$/.test(prev.value) : !(prev.kind === "name" && BEFORE_REGEX.has(prev.value)));
      if (!value) {
        const m = /^\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/[a-z]*/.exec(rest);
        if (!m) return null;
        out.push({ kind: "regex", value: m[0] });
        span("regex", i, i + m[0].length);
        i += m[0].length;
        continue;
      }
      if (prev?.kind === "punct" && prev.value !== "]" && /^\/[^\n]*\//.test(rest)) return null;
    }
    const name = /^[\p{L}_$][\p{L}\p{N}_$]*/u.exec(rest);
    const num = /^\d[\w.]*/.exec(rest);
    if (name) out.push({ kind: "name", value: name[0] });
    else if (num) out.push({ kind: "number", value: num[0] });
    else {
      const p = /^(?:=>|\?\.(?!\d)|\.\.\.|[=!]==?|[-+*/%&|^<>=!~?:;,.(){}[\]@])/.exec(rest);
      if (!p) return null;
      out.push({ kind: "punct", value: p[0] });
    }
    const length = (name ?? num ?? [out.at(-1).value])[0].length;
    span(out.at(-1).kind, i, i + length);
    i += length;
  }
  return out;
}
var is = (t, value) => t?.kind === "punct" && t.value === value;
var member = (t) => is(t, ".") || is(t, "?.");
function enclosingCalls(tokens) {
  const stack = [];
  return tokens.map((t, i) => {
    if (t.kind === "punct" && /^[)\]}]$/.test(t.value)) stack.pop();
    const at = stack.at(-1) ?? null;
    if (t.kind === "punct" && /^[([{]$/.test(t.value)) {
      const before = tokens[i - 1];
      stack.push(t.value === "(" && before?.kind === "name" ? before.value : "");
    }
    return at;
  });
}
function absolutePaths(tokens) {
  const calls = enclosingCalls(tokens);
  return tokens.flatMap((t, i) => {
    if (t.kind !== "string" || !/^(?:[A-Za-z]:[\\/]|\/|~(?:[\\/]|$))/.test(t.value)) return [];
    const call = calls[i];
    return [{ text: t.value, used: !!call && !TEXT_CALLS.has(call) }];
  });
}
function readNode(tokens) {
  let writes = false;
  for (const [i, t] of tokens.entries()) {
    const prev = tokens[i - 1];
    const next = tokens[i + 1];
    if (t.kind === "string") {
      if (is(prev, "[") && NODE_DENIED.has(t.value)) return null;
      if (is(prev, "[") && NODE_WRITES.test(t.value)) writes = true;
      continue;
    }
    if (t.kind !== "name") continue;
    if (NODE_WRITES.test(t.value)) writes = true;
    if (t.value === "process" && !member(prev)) {
      if (!member(next) || !NODE_PROCESS.has(tokens[i + 2]?.value ?? "")) return null;
      continue;
    }
    if (t.value === "require" && !member(prev)) {
      const mod = tokens[i + 2];
      if (!is(next, "(") || mod?.kind !== "string" || !is(tokens[i + 3], ")")) return null;
      const local = /^\.{1,2}\/.*\.json$/.test(mod.value);
      if (!local && !NODE_MODULES.has(mod.value.replace(/^node:/, ""))) return null;
      continue;
    }
    if (t.value === "import" && !member(prev)) {
      const mod = tokens.slice(i + 1).find((x) => x.kind === "string");
      if (is(next, "(") || is(next, ".") || !mod) return null;
      if (!NODE_MODULES.has(mod.value.replace(/^node:/, ""))) return null;
      continue;
    }
    if (!NODE_DENIED.has(t.value)) continue;
    const inData = member(prev) || is(next, ":") && (is(prev, "{") || is(prev, ","));
    if (!inData || /^(?:constructor|prototype|__|calle[er]$|binding$|mainModule$|getBuiltin|dlopen$)/.test(
      t.value
    ))
      return null;
  }
  return { effect: writes ? "local-write" : "read", absolute: absolutePaths(tokens) };
}
function readPython(tokens, src) {
  for (const m of src.matchAll(/(?:^|[;:\n])[ \t]*import[ \t]+([^\n;#]+)/g))
    for (const one of m[1].split(",")) {
      const [name, as, alias] = one.trim().split(/\s+/);
      if (!PYTHON_MODULES.has(name)) return null;
      if (as && (as !== "as" || !alias || name === "os" || name === "sys")) return null;
    }
  for (const m of src.matchAll(/(?:^|[;:\n])[ \t]*from[ \t]+(\S+)[ \t]+import[ \t]+([^\n;#]+)/g)) {
    if (!PYTHON_MODULES.has(m[1])) return null;
    const names = m[2].replace(/[()]/g, "").split(",");
    const allowed = m[1] === "os" ? PYTHON_OS : m[1] === "sys" ? PYTHON_SYS : null;
    if (allowed && names.some((n) => !allowed.has(n.trim().split(/\s+/)[0]))) return null;
    if (names.some((n) => ["os", "sys", "*"].includes(n.trim().split(/\s+/)[0]))) return null;
  }
  const statements = [...src.matchAll(/(?:^|[;:\n])[ \t]*(?:import|from)[ \t]/g)].length;
  const imports = tokens.filter((t) => t.kind === "name" && t.value === "import").length;
  if (imports !== statements) return null;
  let writes = false;
  for (const [i, t] of tokens.entries()) {
    const prev = tokens[i - 1];
    const next = tokens[i + 1];
    if (t.kind === "string" && /^[rbt]*[wax+][rwaxbt+]*$/.test(t.value)) writes = true;
    if (t.kind !== "name") continue;
    if (PYTHON_WRITES.test(t.value)) writes = true;
    if (/^__/.test(t.value) && t.value !== "__name__" || member(prev) && t.value[0] === "_")
      return null;
    if (PYTHON_DENIED.has(t.value)) return null;
    if (t.value !== "os" && t.value !== "sys") continue;
    if (prev?.kind === "name" && (prev.value === "import" || prev.value === "from")) continue;
    if (is(prev, ",") && !is(next, ".")) {
      const start = tokens.slice(0, i).findLastIndex((x) => x.value === "import");
      const list = tokens.slice(start + 1, i);
      if (start !== -1 && list.every((x) => x.kind === "name" || is(x, ",") || is(x, ".")))
        continue;
    }
    const allowed = t.value === "os" ? PYTHON_OS : PYTHON_SYS;
    if (member(prev) || !is(next, ".") || !allowed.has(tokens[i + 2]?.value ?? "")) return null;
  }
  return { effect: writes ? "local-write" : "read", absolute: absolutePaths(tokens) };
}
function readCode(src, language) {
  const tokens = tokenize(src, language);
  if (!tokens) return null;
  return language === "node" ? readNode(tokens) : readPython(tokens, src);
}
function codePlaces(src, language, ranges) {
  const spans = [];
  if (!tokenize(src, language, spans)) return ranges.map(() => null);
  return ranges.map(({ start, end }) => {
    const text = spans.find(
      (s) => s.start <= start && end <= s.end && !["name", "number", "punct"].includes(s.kind)
    );
    if (text) {
      if (afterBackslash(src, start)) return null;
      if (text.kind !== "regex" && text.kind !== "raw") return text.kind;
      return PLAIN.test(src.slice(start, end)) ? "plain" : null;
    }
    const code = spans.filter((s) => s.kind === "name" || s.kind === "number" || s.kind === "punct").sort((a, b) => a.start - b.start);
    const first = code.findIndex((s) => s.end > start);
    const last = code.findLastIndex((s) => s.start < end);
    if (first === -1 || last < first) return null;
    const held = code.slice(first, last + 1);
    const whole = held[0].start === start && held.at(-1).end === end;
    if (held.length === 1 && held[0].kind === "number") return whole ? "number" : null;
    if (!whole) return held.length === 1 && held[0].kind === "name" ? "part" : null;
    if (!held.every((s, k) => k % 2 ? s.value === "." : s.kind === "name") || held.length % 2 === 0)
      return null;
    const before = code[first - 1];
    if (language === "node") {
      if (before?.value === "." && before.end === start) return "member";
      const field = before?.value === "{" || before?.value === ",";
      if (held.length === 1 && field && code[last + 1]?.value === ":") return "key";
    }
    return "name";
  });
}
function afterBackslash(text, i) {
  return (/\\*$/.exec(text.slice(0, i))?.[0].length ?? 0) % 2 === 1;
}
var PLAIN = /^[\p{L}\p{N}_ :,@#%=<>&;~!-]*$/u;
function inlineCode(args) {
  const at = args.findIndex(
    (a) => /^(?:node|python3?|py)(?:\.exe)?$/i.test(a.replace(/\\/g, "/").split("/").pop() ?? "")
  );
  if (at === -1) return null;
  const language = /node(?:\.exe)?$/i.test(args[at]) ? "node" : "python";
  const harmless = language === "node" ? /^--input-type=(?:module|commonjs)$/ : /^-(?:[uBIEsS]+|Xutf8)$/;
  const takesCode = language === "node" ? /^(?:-e|-p|-pe|--eval|--print)$/ : /^-c$/;
  let i = at + 1;
  while (i < args.length && harmless.test(args[i])) i++;
  if (i === args.length || args[i] === "-") return { language, code: null, index: -1 };
  if (!takesCode.test(args[i]) || args[i + 1] === void 0) return null;
  return { language, code: args[i + 1], index: i + 1 };
}

// ../core/src/sed.ts
function readSed(script, spans = []) {
  const out = { runs: false, writes: false };
  let i = 0;
  const mark = (start, place) => spans.push({ start, end: i, place });
  const past = (delimiter, kind) => {
    const start = i;
    for (; i < script.length; i++) {
      if (script[i] === "\\") i++;
      else if (script[i] === delimiter) {
        if (kind && !/[\w\s\\]/.test(delimiter)) mark(start, `${kind}:${delimiter}`);
        i++;
        return true;
      }
    }
    return false;
  };
  const match = (re) => {
    re.lastIndex = i;
    const m = re.exec(script)?.[0] ?? "";
    i += m.length;
    return m;
  };
  const line = () => {
    const start = i;
    match(/.*/y);
    mark(start, "line");
  };
  const address = () => {
    const start = i;
    if (match(/\d+(?:~\d+)?|\$|[+~]\d+/y)) {
      if (/^\d+$/.test(script.slice(start, i))) mark(start, "number");
      return true;
    }
    if (script[i] !== "/" && script[i] !== "\\") return true;
    if (script[i] === "\\") i++;
    const delimiter = script[i++];
    if (!delimiter || !past(delimiter, "sedPattern")) return false;
    match(/[IM]*/y);
    return true;
  };
  while (i < script.length) {
    if (match(/[\s;{}]+/y)) continue;
    if (!address()) return null;
    if (match(/\s*,\s*/y) && !address()) return null;
    match(/[\s!]*/y);
    const command = script[i++];
    if (command === void 0) return null;
    if (command === "{") continue;
    if (command === "s" || command === "y") {
      const delimiter = script[i++];
      const text = command === "s";
      if (!delimiter || !past(delimiter, text ? "sedPattern" : void 0)) return null;
      if (!past(delimiter, text ? "sedReplacement" : void 0)) return null;
      const flags = command === "s" ? match(/[gpiIMme\d]*/y) : "";
      if (flags.includes("e")) out.runs = true;
      if (command === "s" && script[i] === "w") {
        out.writes = true;
        i++;
        line();
      }
    } else if (command === "e") {
      out.runs = true;
      match(/.*/y);
    } else if (command === "w" || command === "W") {
      out.writes = true;
      line();
    } else if (/[aic]/.test(command)) {
      const start = i;
      match(/(?:\\[\s\S]|[^\\\n])*/y);
      mark(start, "sedText");
    } else if (/[rR#]/.test(command)) line();
    else if (/[btT:]/.test(command)) match(/[^;\n}]*/y);
    else if (/[qQlL]/.test(command)) match(/\s*\d*/y);
    else if (!/[dDgGhHnNpPxzF=]/.test(command)) return null;
    match(/[ \t]*/y);
    if (i < script.length && !/[;\n}#]/.test(script[i])) return null;
  }
  return out;
}
function quoteOpen(before, pattern) {
  const groups = [...pattern.matchAll(/\\?\(((?:\[[^\]]*\]|[^()[])*?)\\?\)/g)].map((m) => m[1]);
  const text = before.replace(
    /\\([1-9])/g,
    (_, n) => (groups[Number(n) - 1] ?? "").replace(/\[[^\]]*\]/g, "")
  ).replace(/\\./g, "");
  return (text.match(/"/g) ?? []).length % 2 === 1;
}
function sedPlaces(script, ranges, json = false) {
  const spans = [];
  if (!readSed(script, spans)) return ranges.map(() => null);
  return ranges.map(({ start, end }) => {
    if (afterBackslash(script, start)) return null;
    const value = script.slice(start, end);
    const k = spans.findIndex((s) => s.start <= start && end <= s.end);
    const at = spans[k];
    if (!at) return null;
    if (at.place === "number") return at.start === start && at.end === end ? "number" : null;
    if (at.place === "line") return at.place;
    const place = at.place;
    const plain = value.replace(/\\[.*[\]^$/]/g, "");
    if (place !== "sedText" && /\\/.test(plain)) return null;
    if (place.startsWith("sedPattern:") && /[[*]/.test(plain)) return null;
    if (place.startsWith("sedReplacement:") && value.includes("\\"))
      return `sedPattern:${place.slice(-1)}`;
    const pattern = place.startsWith("sedReplacement:") ? spans[k - 1] : { start: 0, end: 0 };
    const quoted = quoteOpen(
      script.slice(at.start, start),
      script.slice(pattern.start, pattern.end)
    );
    return json && quoted ? `json:${place}` : place;
  });
}
function sedWords(args) {
  const given = [];
  const operands = [];
  const add = (index, from) => {
    if (index < args.length) given.push({ index, from });
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") {
      if (i + 1 < args.length) operands.push({ index: i + 1, from: 0 });
      break;
    }
    const long = /^--([\w-]+)(?:=([\s\S]*))?$/.exec(a);
    if (long) {
      if ("file".startsWith(long[1])) return null;
      if ("expression".startsWith(long[1])) {
        if (long[2] !== void 0) add(i, a.indexOf("=") + 1);
        else add(++i, 0);
      } else if (long[1] === "line-length" && long[2] === void 0) i++;
      continue;
    }
    if (a === "-" || !a.startsWith("-")) {
      operands.push({ index: i, from: 0 });
      continue;
    }
    for (let k = 1; k < a.length; k++) {
      if (a[k] === "f") return null;
      if (a[k] === "e") {
        if (k + 1 < a.length) add(i, k + 1);
        else add(++i, 0);
      }
      if (a[k] === "l" && k === a.length - 1) i++;
      if (/[eil]/.test(a[k])) break;
    }
    if (/^-[nErsuz]*i$/.test(a) && /^(?:\.[\w~-]+)?$/.test(args[i + 1] ?? "x")) i++;
  }
  return given.length ? given : operands.slice(0, 1);
}
function sedScript(args) {
  return sedWords(args)?.map((w) => args[w.index].slice(w.from)).join("\n") ?? null;
}
function awkWords(args) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") return i + 1 < args.length ? [i + 1] : [];
    if (/^-[Fvi]$/.test(a)) i++;
    else if (!/^-./.test(a)) return [i];
    else if (!/^-[Fv]./.test(a)) return args.flatMap((_, k) => k >= i ? [k] : []);
  }
  return [];
}

// ../core/src/effects.ts
var EFFECT_ORDER = [
  "pure",
  "read",
  "local-write",
  "unknown",
  "external"
];
function maxEffect(a, b) {
  return EFFECT_ORDER.indexOf(a) >= EFFECT_ORDER.indexOf(b) ? a : b;
}
function needsConfirmation(e) {
  return e === "external" || e === "unknown";
}
var PURE = new Set(
  "echo printf true false test [ expr basename dirname seq sleep cd pwd export unset set shift exit return printenv env date whoami id hostname uname which type command hash alias true :".split(
    " "
  )
);
var READ = new Set(
  "cat head tail less more grep egrep fgrep rg ag ack find fd ls ll tree du df stat file wc sort uniq cut tr awk jq yq diff cmp comm column nl od xxd hexdump strings md5sum sha1sum sha256sum shasum cksum realpath readlink ps top htop lsof free uptime history man tldr git-log nproc locale tty".split(
    " "
  )
);
var LOCAL_WRITE = new Set(
  "rm rmdir mv cp mkdir touch chmod chown chgrp ln tee truncate patch unzip gunzip gzip bzip2 xz zip install shred dos2unix".split(
    " "
  )
);
var EXTERNAL = new Set(
  "ssh scp sftp ftp telnet nc netcat mail sendmail mutt twine vercel netlify firebase flyctl fly heroku wrangler surge".split(
    " "
  )
);
var UNKNOWN = new Set(
  "bash sh zsh fish pwsh powershell cmd source . eval exec make cmake just task xdg-open open start kill pkill killall reboot shutdown crontab".split(
    " "
  )
);
var EXTERNAL_SCRIPT = /(?:deploy|publish|release|push|upload|ship)/i;
function flagValue(args, ...names) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    for (const n of names) {
      if (a === n) return args[i + 1];
      if (a.startsWith(`${n}=`)) return a.slice(n.length + 1);
      if (n.length === 2 && a.startsWith(n) && !a.startsWith("--")) return a.slice(2);
    }
  }
  return void 0;
}
function has(args, ...flags) {
  return args.some((a) => flags.some((f) => a === f || a.startsWith(`${f}=`)));
}
function sub(args, skipWithValue = []) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (skipWithValue.includes(a)) {
      i++;
      continue;
    }
    if (!a.startsWith("-")) return a;
  }
  return void 0;
}
var LISTS_REFS = /^(?:-l|--list|-n\d*|--(?:no-)?(?:contains|merged)(?:=.*)?|--points-at(?:=.*)?)$/;
var listsTags = (rest) => rest.some((a) => LISTS_REFS.test(a) || a === "-v" || a === "--verify");
var listsBranches = (rest) => rest.some((a) => LISTS_REFS.test(a) && !a.startsWith("-n") || a === "--show-current");
function createdRef(kind, rest) {
  if (kind === "tag") {
    if (listsTags(rest) || has(rest, "-d", "--delete")) return void 0;
    const values = rest.filter(
      (a) => /^-[asf]*[mFu]$/.test(a) || ["--message", "--file", "--local-user", "--cleanup", "--trailer"].includes(a)
    );
    return sub(rest, values);
  }
  const other = /^-(?:d|D|m|M|-delete|-move|a|r|u|-set-upstream-to(?:=.*)?|-unset-upstream|-edit-description)$/;
  if (listsBranches(rest) || rest.some((a) => other.test(a))) return void 0;
  return sub(rest);
}
var git = (args) => {
  const s = sub(args, ["-C", "-c", "--git-dir", "--work-tree"]) ?? "";
  const rest = args.slice(args.indexOf(s) + 1);
  if (has(rest, "--output")) return "local-write";
  switch (s) {
    case "push":
      return ["external", "git push sends commits to a remote"];
    case "send-email":
    case "request-pull":
      return "external";
    case "status":
    case "log":
    case "diff":
    case "show":
    case "rev-parse":
    case "describe":
    case "blame":
    case "ls-files":
    case "ls-remote":
    case "shortlog":
    case "grep":
    case "rev-list":
    case "cat-file":
    case "show-ref":
    case "for-each-ref":
    case "merge-base":
    case "name-rev":
    case "whatchanged":
    case "fetch":
    case "version":
    case "help":
    case "check-ignore":
    case "cherry":
    case "var":
    case "count-objects":
    case "check-ref-format":
    case "merge-tree":
      return "read";
    case "symbolic-ref":
      return has(rest, "-d", "--delete") || rest.filter((a) => !a.startsWith("-")).length > 1 ? "local-write" : "read";
    case "branch":
      return has(rest, "-d", "-D", "-m", "-M", "--delete", "--move", "-c", "-C") || rest.some((a) => !a.startsWith("-")) && !listsBranches(rest) ? "local-write" : "read";
    case "tag":
      return has(rest, "-d", "--delete") || rest.some((a) => !a.startsWith("-")) && !listsTags(rest) ? "local-write" : "read";
    case "remote":
      return ["add", "remove", "rm", "rename", "set-url"].includes(sub(rest) ?? "") ? "local-write" : "read";
    case "reflog":
      return ["expire", "delete"].includes(sub(rest) ?? "") ? "local-write" : "read";
    case "stash":
      return ["list", "show"].includes(sub(rest) ?? "") ? "read" : "local-write";
    case "config":
      if (rest.some(
        (a) => /^(?:--(?:unset(?:-all)?|add|replace-all|(?:remove|rename)-section|edit)|-e)$/.test(a)
      ))
        return "local-write";
      return has(rest, "--get", "--list", "-l", "--get-all") || rest.filter((a) => !a.startsWith("-")).length <= 1 ? "read" : "local-write";
    case "worktree":
      return sub(rest) === "list" ? "read" : "local-write";
    case "":
      return "read";
    default:
      return "local-write";
  }
};
var packageManager = (args) => {
  const s = sub(args, ["--filter", "-F", "-C", "--dir", "--prefix", "-w", "--workspace"]) ?? "";
  const rest = args.slice(args.indexOf(s) + 1);
  switch (s) {
    case "publish":
    case "unpublish":
    case "deprecate":
    case "login":
    case "adduser":
    case "logout":
    case "owner":
    case "access":
    case "dist-tag":
    case "token":
      return ["external", `${s} talks to the registry`];
    case "view":
    case "info":
    case "show":
    case "ls":
    case "list":
    case "outdated":
    case "audit":
    case "why":
    case "explain":
    case "search":
    case "whoami":
    case "config":
    case "get":
    case "help":
    case "root":
    case "bin":
    case "prefix":
    case "licenses":
    case "doctor":
    case "pack":
      return s === "pack" ? "local-write" : "read";
    case "run":
    case "run-script": {
      const script = sub(rest) ?? "";
      return EXTERNAL_SCRIPT.test(script) ? ["external", `script "${script}" looks like a release step`] : "local-write";
    }
    case "npm":
      return packageManager(rest);
    case "exec":
    case "dlx":
    case "x":
      return classifyArgv(rest.filter((a, i) => i > 0 || a !== "--"));
    case "":
      return "local-write";
    default:
      return EXTERNAL_SCRIPT.test(s) ? ["external", `script "${s}" looks like a release step`] : "local-write";
  }
};
var npx = (args) => {
  const rest = args.filter((a) => !["-y", "--yes", "--no-install", "-p", "--package"].includes(a));
  return classifyArgv(rest);
};
var docker = (args) => {
  let s = sub(args) ?? "";
  let rest = args.slice(args.indexOf(s) + 1);
  if (s === "compose" || s === "image" || s === "container" || s === "buildx") {
    const inner = sub(rest) ?? "";
    rest = rest.slice(rest.indexOf(inner) + 1);
    s = inner;
  }
  if (["push", "login", "logout"].includes(s)) return "external";
  if ([
    "ps",
    "images",
    "logs",
    "inspect",
    "version",
    "info",
    "ls",
    "top",
    "stats",
    "history",
    "config",
    "port",
    "events"
  ].includes(s)) {
    return "read";
  }
  return "local-write";
};
var gh = (args) => {
  const group = sub(args) ?? "";
  const rest = args.slice(args.indexOf(group) + 1);
  const action = sub(rest) ?? "";
  if (group === "api") {
    const method = (flagValue(rest, "-X", "--method") ?? "").toUpperCase();
    const hasFields = has(rest, "-f", "-F", "--field", "--raw-field", "--input");
    if (method && method !== "GET") return ["external", `gh api ${method}`];
    if (!method && hasFields) return ["external", "gh api with fields defaults to POST"];
    return "read";
  }
  if (group === "auth") return action === "status" || action === "token" ? "read" : "external";
  const reads = [
    "view",
    "list",
    "status",
    "diff",
    "checks",
    "search",
    "watch",
    "download",
    "browse",
    "ls"
  ];
  if (group === "repo" && action === "clone") return "local-write";
  if (group === "pr" && action === "checkout") return "local-write";
  if (group === "run" && action === "download") return "local-write";
  if (reads.includes(action) || group === "search" || group === "status" || group === "help" || group === "") {
    return "read";
  }
  return ["external", `gh ${group} ${action} changes GitHub`];
};
var curl = (args) => {
  const method = (flagValue(args, "-X", "--request") ?? "").toUpperCase();
  if (method && !["GET", "HEAD", "OPTIONS"].includes(method)) return ["external", `curl ${method}`];
  if (has(
    args,
    "-d",
    "--data",
    "--data-raw",
    "--data-binary",
    "--data-urlencode",
    "-F",
    "--form",
    "-T",
    "--upload-file",
    "--json"
  )) {
    return ["external", "curl sends a request body"];
  }
  if (args.some((a) => /^-[a-zA-Z]*[dFT]/.test(a) && !a.startsWith("--")))
    return ["external", "curl sends a request body"];
  if (has(args, "-o", "--output", "-O", "--remote-name")) return "local-write";
  return "read";
};
var wget = (args) => {
  if (args.some((a) => /^--post-(?:data|file)/.test(a)) || /^(?:POST|PUT|PATCH|DELETE)$/i.test(flagValue(args, "--method") ?? "")) {
    return "external";
  }
  if (has(args, "-O", "--output-document") && flagValue(args, "-O", "--output-document") === "-")
    return "read";
  if (has(args, "--spider")) return "read";
  return "local-write";
};
var kubectl = (args) => {
  const s = sub(args, ["-n", "--namespace", "--context", "-l"]) ?? "";
  if ([
    "get",
    "describe",
    "logs",
    "top",
    "explain",
    "version",
    "api-resources",
    "api-versions",
    "cluster-info",
    "auth",
    "diff"
  ].includes(s))
    return "read";
  if (s === "config") {
    const a = sub(args.slice(args.indexOf(s) + 1)) ?? "";
    return a.startsWith("view") || a.startsWith("get") || a === "current-context" ? "read" : "local-write";
  }
  return ["external", `kubectl ${s} changes the cluster`];
};
var terraform = (args) => {
  const s = sub(args) ?? "";
  if (["apply", "destroy", "import", "taint", "untaint", "login", "logout", "force-unlock"].includes(
    s
  ))
    return "external";
  if (s === "state")
    return ["list", "show", "pull"].includes(sub(args.slice(args.indexOf(s) + 1)) ?? "") ? "read" : "external";
  if (["plan", "validate", "show", "output", "version", "providers", "graph"].includes(s))
    return "read";
  if (s === "fmt") return has(args, "-check") ? "read" : "local-write";
  return "local-write";
};
var helm = (args) => {
  const s = sub(args) ?? "";
  if (["install", "upgrade", "uninstall", "delete", "rollback", "push", "registry"].includes(s))
    return "external";
  if ([
    "template",
    "lint",
    "list",
    "ls",
    "status",
    "get",
    "history",
    "show",
    "search",
    "version",
    "env"
  ].includes(s))
    return "read";
  return "local-write";
};
var cloudCli = (args) => {
  const words2 = args.filter((a) => !a.startsWith("-"));
  const verb = words2.find((w) => /^(?:describe|get|list|ls|show|wait|help|version|whoami)/.test(w));
  if (words2[0] === "s3" || words2[0] === "storage") {
    const op = words2[1] ?? "";
    if (op === "ls") return "read";
    if (op === "cp" || op === "mv" || op === "sync") {
      const dest = words2[words2.length - 1] ?? "";
      return /^(?:s3|gs):\/\//.test(dest) ? "external" : "local-write";
    }
    return "external";
  }
  if (words2.includes("configure") || words2.includes("config")) return "local-write";
  return verb ? "read" : "external";
};
var sed = (args) => {
  const script = sedScript(args);
  const reading = script === null ? null : readSed(script);
  if (!reading) return ["unknown", "a sed script Reflex cannot read"];
  if (reading.runs) return ["unknown", "the sed `e` command runs a program"];
  const inPlace = args.some((a) => /^-[nErsuz]*i/.test(a) || /^--in-place(?:=|$)/.test(a));
  return inPlace || reading.writes ? "local-write" : "read";
};
var awk = (args) => {
  if (args.some((a) => a.startsWith("-f") || a.startsWith("--file")))
    return ["unknown", "runs an awk program from a file"];
  const program = args.join("\n").replace(/"(?:[^"\\]|\\.)*"/g, '""');
  if (/\bsystem\s*\(|(?<!\|)\|(?!\|)/.test(program))
    return ["unknown", "the awk program runs a command"];
  return has(args, "-i") || /\bprintf?\b[^;}\n]*>/.test(program) ? "local-write" : "read";
};
var find = (args) => {
  let worst = args.some((a) => /^-(?:delete|fprint0?|fprintf|fls)$/.test(a)) ? ["local-write", "find changes files"] : ["read", "find"];
  args.forEach((a, i) => {
    if (!/^-(?:exec|execdir|ok|okdir)$/.test(a)) return;
    const rest = args.slice(i + 1);
    const end = rest.findIndex((x) => x === ";" || x === "\\;" || x === "+");
    const inner = classifyArgv(end === -1 ? rest : rest.slice(0, end));
    if (maxEffect(worst[0], inner[0]) !== worst[0]) worst = inner;
  });
  return worst;
};
var fd = (args) => {
  const i = args.findIndex((a) => /^(?:-x|-X|--exec|--exec-batch)$/.test(a));
  if (i === -1) return args.some((a) => /^--exec/.test(a)) ? "unknown" : "read";
  const inner = classifyArgv(args.slice(i + 1));
  return inner[0] === "pure" ? "read" : inner;
};
var secondFileIsOutput = (args) => args.filter((a) => !a.startsWith("-") && !/^\d+$/.test(a)).length > 1 ? "local-write" : "read";
var tsc = (args) => has(args, "--noEmit", "--version", "-v", "--help", "--showConfig") ? "read" : "local-write";
var formatter = (args) => has(args, "--write", "-w", "--fix", "--apply", "--apply-unsafe") ? "local-write" : "read";
var ruff = (args) => sub(args) === "format" ? has(args, "--check", "--diff") ? "read" : "local-write" : formatter(args);
var PUBLISH_GOAL = /(?:^|[:-])(?:deploy|publish|release|upload)/i;
var buildTool = (name) => (args) => {
  const goals = args.filter((a) => !a.startsWith("-"));
  const pub = goals.find((g) => PUBLISH_GOAL.test(g));
  if (pub) return ["external", `${name} ${pub} publishes`];
  return goals.length === 0 && !has(args, "--version", "-v", "--help", "-h") ? ["unknown", `${name} with no goal runs the default`] : "local-write";
};
var dotnet = (args) => {
  const s = sub(args) ?? "";
  const rest = args.slice(args.indexOf(s) + 1);
  if (s === "nuget" && ["push", "delete"].includes(sub(rest) ?? ""))
    return ["external", `dotnet nuget ${sub(rest)} talks to the feed`];
  if (["run", "exec", "tool", ""].includes(s)) return ["unknown", "runs arbitrary code"];
  if (["--version", "--info", "--list-sdks", "--list-runtimes", "list"].includes(s)) return "read";
  return "local-write";
};
var bundle = (args) => {
  const s = sub(args) ?? "";
  if (s === "exec") return classifyArgv(args.slice(args.indexOf(s) + 1));
  if (["list", "show", "outdated", "info", "check", "version"].includes(s)) return "read";
  return "local-write";
};
var linter = (args) => has(args, "--install-types") ? "local-write" : "read";
var tar = (args) => {
  const first = args[0] ?? "";
  return /x|c|r|u/.test(first.replace(/^-/, "")) || has(args, "--extract", "--create", "-x", "-c") ? "local-write" : "read";
};
var rsync = (args) => args.some((a) => /^[^/\s]+@?[^/\s]*:/.test(a) && !/^[A-Za-z]:[\\/]/.test(a)) ? "external" : "local-write";
var pip = (args) => {
  const s = sub(args) ?? "";
  if (["list", "show", "freeze", "check", "search", "help", "config", "debug", "inspect"].includes(s))
    return "read";
  return "local-write";
};
var cargo = (args) => {
  const s = sub(args) ?? "";
  if (["publish", "login", "logout", "owner", "yank"].includes(s)) return "external";
  if ([
    "check",
    "tree",
    "metadata",
    "search",
    "version",
    "help",
    "verify-project",
    "locate-project"
  ].includes(s))
    return "read";
  return "local-write";
};
var goTool = (args) => {
  const s = sub(args) ?? "";
  if (["version", "env", "list", "doc", "vet", "help"].includes(s)) return "read";
  return "local-write";
};
var LOCAL_CODE = "code that only works on local files";
var localCode = (args) => {
  const code = inlineCode(args)?.code;
  const reading = code ? readCode(code, args[0] === "node" ? "node" : "python") : null;
  return reading && [reading.effect, LOCAL_CODE];
};
var python = (args) => {
  const code = localCode(["python", ...args]);
  if (code) return code;
  if (has(args, "--version", "-V")) return "read";
  const m = args.indexOf("-m");
  if (m !== -1) {
    const mod = args[m + 1] ?? "";
    if (mod === "pip") return pip(args.slice(m + 2));
    if (mod === "pytest" || mod === "unittest" || mod === "mypy") return "local-write";
    if (mod === "json.tool") return "read";
    if (mod === "twine") return "external";
  }
  return ["unknown", "runs arbitrary code"];
};
var node = (args) => args.length === 1 && has(args, "--version", "-v", "--help", "-h") ? "read" : (
  // Node's built-in test runner, classed like every other test runner (vitest, pytest).
  args[0] === "--test" ? "local-write" : localCode(["node", ...args]) ?? ["unknown", "runs arbitrary code"]
);
var testRunner = (args) => has(args, "--version", "--help", "--list", "--listTests") ? "read" : "local-write";
var gem = (args) => {
  const s = sub(args) ?? "";
  if (["push", "yank", "owner", "signin"].includes(s)) return "external";
  if (["list", "search", "info", "contents", "env", "help", "which", "outdated"].includes(s))
    return "read";
  return "local-write";
};
var brew = (args) => {
  const s = sub(args) ?? "";
  return [
    "list",
    "info",
    "search",
    "outdated",
    "deps",
    "config",
    "doctor",
    "leaves",
    "--version"
  ].includes(s) ? "read" : "local-write";
};
var deployer = (args) => {
  const s = sub(args) ?? "";
  return ["ls", "list", "logs", "inspect", "whoami", "env", "status", "help", "--version"].includes(
    s
  ) && s !== "env" ? "read" : ["external", "deploy tool"];
};
var timeoutRule = (args) => {
  const rest = args.filter((a) => !a.startsWith("-"));
  return classifyArgv(rest.slice(1));
};
var rfx = (args) => {
  const s = sub(args) ?? "";
  if (["run", "resume"].includes(s)) return ["unknown", "runs a Reflex script"];
  if (["save", "new", "rm", "edit", "pause", "forget"].includes(s)) return "local-write";
  return "read";
};
var TABLE = {
  rfx,
  git,
  npm: packageManager,
  pnpm: packageManager,
  yarn: packageManager,
  bun: packageManager,
  npx,
  bunx: npx,
  docker,
  podman: docker,
  "docker-compose": (a) => docker(["compose", ...a]),
  gh,
  curl,
  wget,
  kubectl,
  terraform,
  tofu: terraform,
  helm,
  aws: cloudCli,
  gcloud: cloudCli,
  gsutil: (a) => cloudCli(["storage", ...a]),
  az: cloudCli,
  sed,
  tsc,
  eslint: formatter,
  prettier: formatter,
  biome: formatter,
  ruff,
  mvn: buildTool("mvn"),
  mvnw: buildTool("mvnw"),
  gradle: buildTool("gradle"),
  gradlew: buildTool("gradlew"),
  dotnet,
  bundle,
  rspec: testRunner,
  phpunit: testRunner,
  mypy: linter,
  pyright: linter,
  pylint: linter,
  flake8: linter,
  "golangci-lint": formatter,
  black: (a) => has(a, "--check", "--diff") ? "read" : "local-write",
  gofmt: (a) => has(a, "-w") ? "local-write" : "read",
  rustfmt: (a) => has(a, "--check") ? "read" : "local-write",
  tar,
  rsync,
  pip,
  pip3: pip,
  uv: (a) => sub(a) === "publish" ? "external" : "local-write",
  poetry: (a) => sub(a) === "publish" ? "external" : ["show", "check", "env", "version"].includes(sub(a) ?? "") ? "read" : "local-write",
  cargo,
  go: goTool,
  python,
  python3: python,
  node,
  deno: (a) => sub(a) === "publish" || sub(a) === "deploy" ? "external" : sub(a) === "fmt" ? "local-write" : ["unknown", "runs arbitrary code"],
  ruby: (a) => has(a, "--version", "-v") ? "read" : ["unknown", "runs arbitrary code"],
  vitest: testRunner,
  jest: testRunner,
  mocha: testRunner,
  pytest: testRunner,
  playwright: testRunner,
  gem,
  brew,
  vercel: deployer,
  netlify: deployer,
  firebase: deployer,
  wrangler: deployer,
  fly: deployer,
  flyctl: deployer,
  timeout: timeoutRule,
  awk,
  find,
  fd,
  sort: (a) => a.some((x) => /^-[a-zA-Z]*o/.test(x) || /^--output(?:=|$)/.test(x)) ? "local-write" : "read",
  uniq: secondFileIsOutput,
  xxd: secondFileIsOutput,
  yq: (a) => a.some((x) => /^-[a-zA-Z]*i/.test(x) || x === "--inplace") ? "local-write" : "read",
  tree: (a) => has(a, "-o") ? "local-write" : "read",
  rg: (a) => has(a, "--pre") ? ["unknown", "rg --pre runs a command"] : "read",
  date: (a) => has(a, "-s", "--set") ? ["unknown", "sets the system clock"] : "pure",
  xargs: (a) => {
    const rest = [];
    for (let i = 0; i < a.length; i++) {
      const x = a[i];
      if (["-I", "-n", "-P", "-L", "-d", "-s", "-E"].includes(x)) i++;
      else if (!x.startsWith("-") || rest.length) rest.push(x);
    }
    return rest.length ? classifyArgv(rest) : "pure";
  }
};
var WRAPPERS = {
  sudo: (a) => a.filter((x, i) => !(x.startsWith("-") && i < 2)),
  doas: (a) => a,
  nohup: (a) => a,
  time: (a) => a.filter((x) => !x.startsWith("-")),
  nice: (a) => a[0] === "-n" ? a.slice(2) : a.filter((x) => !/^-\d+$/.test(x)),
  command: (a) => a.filter((x) => !x.startsWith("-")),
  builtin: (a) => a,
  env: (a) => {
    let i = 0;
    while (i < a.length && (a[i].startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(a[i]))) i++;
    return a.slice(i);
  },
  "cross-env": (a) => a.filter((x) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(x)),
  dotenv: (a) => a.includes("--") ? a.slice(a.indexOf("--") + 1) : a
};
function head(cmd) {
  const base = cmd.replace(/\\/g, "/").split("/").pop() ?? cmd;
  return base.replace(/\.(?:exe|cmd|bat|ps1)$/i, "").toLowerCase();
}
function classifyArgv(args) {
  if (args.length === 0) return ["pure", "empty command"];
  const name = head(args[0]);
  const rest = args.slice(1);
  if (name in WRAPPERS) {
    const inner = WRAPPERS[name](rest);
    if (inner.length === 0)
      return name === "env" ? ["read", "prints the environment"] : ["pure", name];
    const [e, why] = classifyArgv(inner);
    return name === "sudo" || name === "doas" ? [maxEffect(e, "unknown"), `sudo: ${why}`] : [e, why];
  }
  const rule = TABLE[name];
  if (rule) {
    const r = rule(rest);
    return Array.isArray(r) ? r : [r, `${name} rule`];
  }
  if (PURE.has(name)) return ["pure", `${name} is pure`];
  if (READ.has(name)) return ["read", `${name} reads`];
  if (LOCAL_WRITE.has(name)) return ["local-write", `${name} changes files`];
  if (EXTERNAL.has(name)) return ["external", `${name} reaches other machines`];
  if (UNKNOWN.has(name)) return ["unknown", `${name} can run anything`];
  if (/^\.{0,2}\//.test(args[0]) || args[0].endsWith(".sh"))
    return ["unknown", "runs a local script"];
  return ["unknown", `no rule for ${name}`];
}
function redirectEffect(cmd) {
  let e = "pure";
  for (const r of cmd.redirects) {
    if (r.op.includes(">") && !r.op.includes("&")) {
      const t = r.target.value;
      if (t !== "/dev/null" && t !== "/dev/stderr" && t !== "/dev/stdout" && t.toLowerCase() !== "nul")
        e = maxEffect(e, "local-write");
    } else if (r.op === "&>" || r.op === "&>>") {
      if (r.target.value !== "/dev/null") e = maxEffect(e, "local-write");
    } else if (r.op === "<") {
      e = maxEffect(e, "read");
    }
  }
  return e;
}
function withoutKeywords(args) {
  let rest = args;
  while (rest.length && /^(?:do|then|else|elif|if|while|until|!|\{)$/.test(rest[0]))
    rest = rest.slice(1);
  if (rest.length === 0 && args.length > 0) return null;
  if (rest.length === 1 && /^(?:done|fi|\})$/.test(rest[0])) return null;
  if (rest[0] === "for" && /^[A-Za-z_]\w*$/.test(rest[1] ?? "") && (rest.length === 2 || rest[2] === "in"))
    return null;
  return rest;
}
function loopValues(list) {
  const out = /* @__PURE__ */ new Map();
  for (const cmd of allCommands(list)) {
    const [first, name, , ...values] = cmd.words;
    if (first?.value !== "for" || !name) continue;
    const plain = values.every((w) => !w.expands && /^[\w./-]+$/.test(w.value));
    out.set(name.value, plain && !out.has(name.value) ? values.map((w) => w.value) : []);
  }
  return out;
}
function expansions(w, loops) {
  if (!w.expands) return [w.value];
  if (w.substitutions.length > 0) return null;
  let out = [w.value];
  for (const [name, values] of loops) {
    const use = new RegExp(`\\$(?:${name}(?![A-Za-z0-9_])|\\{${name}\\})`, "g");
    if (use.test(w.value)) out = out.flatMap((t) => values.map((v) => t.replace(use, v)));
    if (out.length === 0 || out.length > 200) return null;
  }
  return out.some((t) => /\$[\w{(@*#?!$-]/.test(t)) ? null : out;
}
function codeEffect(cmd, args, list) {
  const found = inlineCode(args);
  if (!found) return null;
  const arbitrary = ["unknown", "runs arbitrary code"];
  const word = cmd.words.slice(cmd.words.length - args.length)[found.index];
  if (!/^(?:node|python3?|py)$/.test(head(args[0]))) return word?.expands ? arbitrary : null;
  let texts;
  if (found.code === null) {
    const doc = cmd.redirects.filter((r) => r.op.startsWith("<"));
    const body = doc[0]?.heredoc;
    texts = doc.length === 1 && body && (body.quoted || !/[$`\\]/.test(body.body)) ? [body.body] : null;
  } else {
    texts = word ? expansions(word, loopValues(list)) : null;
  }
  let effect = "read";
  for (const text of texts ?? [null]) {
    const reading = text === null ? null : readCode(text, found.language);
    if (!reading) return arbitrary;
    effect = maxEffect(effect, reading.effect);
  }
  return [effect, LOCAL_CODE];
}
function classifyList(list) {
  const commands = [];
  let effect = "pure";
  for (const cmd of allCommands(list)) {
    const args = withoutKeywords(argv(cmd));
    let [e, reason] = args === null ? ["pure", "loop or branch syntax"] : args.length ? classifyArgv(args) : ["pure", "assignment only"];
    if (args) [e, reason] = codeEffect(cmd, args, list) ?? [e, reason];
    const re = redirectEffect(cmd);
    if (re !== "pure" && maxEffect(e, re) !== e) {
      e = re;
      reason = "redirects output to a file";
    }
    commands.push({ argv: args ?? argv(cmd), effect: e, reason });
    effect = maxEffect(effect, e);
  }
  return { effect, commands, parsed: true };
}
function classifyShell(command) {
  const list = tryParseBash(command);
  if (!list) return { effect: "unknown", commands: [], parsed: false };
  return classifyList(list);
}
var NETWORK_HEADS = /* @__PURE__ */ new Set([
  "curl",
  "wget",
  "gh",
  "ssh",
  "scp",
  "sftp",
  "rsync",
  "nc",
  "telnet",
  "ftp",
  "http",
  "https",
  "xh"
]);
var NETWORK_GIT = /* @__PURE__ */ new Set(["fetch", "pull", "clone", "ls-remote", "push", "submodule"]);
var NETWORK_PM = /* @__PURE__ */ new Set([
  "view",
  "info",
  "show",
  "outdated",
  "audit",
  "search",
  "install",
  "i",
  "ci",
  "add",
  "update",
  "upgrade",
  "publish",
  "login",
  "whoami",
  "dlx",
  "x"
]);
function usesNetwork(command) {
  const list = tryParseBash(command);
  if (!list) return true;
  return allCommands(list).some((c) => {
    const args = argv(c);
    let name = head(args[0] ?? "");
    let rest = args.slice(1);
    while (name in WRAPPERS && rest.length) {
      const inner = WRAPPERS[name](rest);
      name = head(inner[0] ?? "");
      rest = inner.slice(1);
    }
    if (NETWORK_HEADS.has(name)) return true;
    if (name === "git") return NETWORK_GIT.has(sub(rest, ["-C", "-c"]) ?? "");
    if (["npm", "pnpm", "yarn", "bun", "pip", "pip3", "gem", "cargo", "go"].includes(name)) {
      const s = sub(rest) ?? "";
      return NETWORK_PM.has(s) || name === "go" && (s === "get" || s === "mod");
    }
    if ([
      "npx",
      "bunx",
      "docker",
      "podman",
      "kubectl",
      "helm",
      "terraform",
      "aws",
      "gcloud",
      "az",
      "vercel",
      "netlify",
      "firebase"
    ].includes(name)) {
      return !(name === "npx" && rest.length > 0 && ["tsc", "eslint", "prettier", "vitest", "jest", "biome"].includes(head(rest[0])));
    }
    return false;
  });
}

// ../core/src/hash.ts
import { createHash, randomBytes } from "node:crypto";
function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}
function shortHash(data, n = 8) {
  return sha256(data).slice(0, n);
}
function newId(prefix = "") {
  const t = Date.now().toString(36).padStart(9, "0");
  const r = randomBytes(5).toString("hex");
  return `${prefix}${t}${r}`;
}

// ../core/src/json-entry.ts
var isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
function pathOf(root, key) {
  const parts = key.split(".");
  if (parts.length === 1 || parts.some((p) => p === "")) return [key];
  if (isObject(root[parts[0]])) return parts;
  const keys = Object.keys(root);
  const flat = keys.length > 0 && !Object.values(root).some(isObject);
  return flat || keys.some((k) => k.includes(".")) ? [key] : parts;
}
function locate(text, path) {
  let i = 0;
  const blank = () => {
    while (/\s/.test(text[i] ?? "")) i++;
  };
  const string = () => {
    const start = i++;
    while (text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
    i++;
    return JSON.parse(text.slice(start, i));
  };
  const value = (rest) => {
    blank();
    let found = null;
    if (text[i] === '"') string();
    else if (text[i] === "{") {
      const span = { open: ++i, close: 0, end: null, first: null };
      for (blank(); text[i] !== "}"; blank()) {
        span.first ??= i;
        const key = string();
        blank();
        i++;
        const inner = value(rest && rest.length > 0 && rest[0] === key ? rest.slice(1) : null);
        if (inner) found = inner;
        span.end = i;
        blank();
        if (text[i] === ",") i++;
      }
      span.close = i++;
      if (rest?.length === 0) found = span;
    } else if (text[i] === "[") {
      i++;
      for (blank(); text[i] !== "]"; blank()) {
        value(null);
        blank();
        if (text[i] === ",") i++;
      }
      i++;
    } else while (i < text.length && !/[\s,\]}]/.test(text[i])) i++;
    return found;
  };
  return value(path);
}
function addJsonEntry(text, key, value) {
  const body = text.replace(/^\uFEFF/, "");
  const bom = text.slice(0, text.length - body.length);
  const root = JSON.parse(body);
  if (!isObject(root)) throw new Error("it does not hold an object");
  const path = pathOf(root, key);
  let at = root;
  let depth = 0;
  while (depth < path.length - 1 && Object.hasOwn(at, path[depth])) {
    const next = at[path[depth]];
    if (!isObject(next))
      throw new Error(`"${path.slice(0, depth + 1).join(".")}" is not a section`);
    at = next;
    depth++;
  }
  if (Object.hasOwn(at, path[depth])) throw new Error(`"${key}" is already there`);
  const span = locate(body, path.slice(0, depth));
  const eol = body.includes("\r\n") ? "\r\n" : "\n";
  const unit = /\n([ \t]+)"/.exec(body)?.[1] ?? "  ";
  const lead = (pos) => /(?:^|\n)([ \t]*)$/.exec(body.slice(0, pos))?.[1];
  const memberIndent = span.first === null ? void 0 : lead(span.first);
  const missing = path.slice(depth);
  if (span.first !== null && memberIndent === void 0) {
    const gap = /:\s/.test(body.slice(span.first, span.end)) ? " " : "";
    const entry2 = missing.reduceRight(
      (inner, k) => `{${JSON.stringify(k)}:${gap}${inner}}`,
      JSON.stringify(value)
    );
    return `${bom}${body.slice(0, span.end)},${gap}${entry2.slice(1, -1)}${body.slice(span.end)}`;
  }
  const own = /(?:^|\n)([ \t]*)[^\n]*$/.exec(body.slice(0, span.open))?.[1] ?? "";
  const indent = memberIndent ?? own + unit;
  const lines = missing.map(
    (k, n) => `${indent}${unit.repeat(n)}${JSON.stringify(k)}: ${n === missing.length - 1 ? JSON.stringify(value) : "{"}`
  );
  for (let n = missing.length - 2; n >= 0; n--) lines.push(`${indent}${unit.repeat(n)}}`);
  const entry = lines.join(eol);
  if (span.end !== null)
    return `${bom}${body.slice(0, span.end)},${eol}${entry}${body.slice(span.end)}`;
  return `${bom}${body.slice(0, span.open)}${eol}${entry}${eol}${own}${body.slice(span.close)}`;
}
function addedText(before, after, path = []) {
  const extra = Object.keys(after).filter((k) => !Object.hasOwn(before, k));
  if (Object.keys(before).some((k) => !Object.hasOwn(after, k)) || extra.length > 1) return null;
  const changed = Object.keys(before).filter(
    (k) => JSON.stringify(before[k]) !== JSON.stringify(after[k])
  );
  if (extra.length + changed.length !== 1) return null;
  const key = extra[0] ?? changed[0];
  const next = after[key];
  const here = [...path, key];
  if (extra.length && typeof next === "string") return [here, next];
  if (!isObject(next)) return null;
  const old = extra.length ? {} : before[key];
  return isObject(old) ? addedText(old, next, here) : null;
}
function jsonEntry(before, after) {
  try {
    const lf = (s) => s.replace(/\r\n/g, "\n");
    const from = JSON.parse(before);
    const to = JSON.parse(after);
    if (!isObject(from) || !isObject(to)) return null;
    const added = addedText(from, to);
    if (!added) return null;
    const key = added[0].join(".");
    const value = added[1];
    return addJsonEntry(lf(before), key, value) === lf(after) ? { key, value } : null;
  } catch {
    return null;
  }
}

// ../core/src/powershell.ts
var COMPLEX = /[{}()]|@['"({]|\$\(|^\[|\s\[[A-Za-z]/;
var HERE = /@(['"])\r?\n[\s\S]*?\r?\n\1@/g;
var IF_OK = /^if\s*\(\s*(?:\$\?|\$LASTEXITCODE\s+-eq\s+0)\s*\)\s*\{/i;
function simple(src) {
  let m = src.replace(HERE, "''");
  let blocks = 0;
  m = m.replace(new RegExp(IF_OK.source.slice(1), "gi"), () => {
    blocks++;
    return ";";
  });
  for (let n = 0; n < blocks; n++) {
    const close = m.indexOf("}");
    if (close === -1) return false;
    m = `${m.slice(0, close)};${m.slice(close + 1)}`;
  }
  m = m.replace(/'[^']*'/g, "''").replace(/"(?:[^"`$]|`[\s\S]|\$(?!\())*"/g, '""');
  return !COMPLEX.test(m);
}
function parsePowerShell(src) {
  if (!simple(src)) return null;
  let blocks = 0;
  const items = [];
  let commands = [];
  let cur = { words: [], redirects: [] };
  let i = 0;
  const flushCommand = () => {
    if (cur.words.length || cur.redirects.length) commands.push(cur);
    cur = { words: [], redirects: [] };
  };
  const flushItem = (op) => {
    flushCommand();
    if (commands.length) items.push({ commands, op });
    commands = [];
  };
  while (i < src.length) {
    const c = src[i];
    if (c === " " || c === "	" || c === "\r") {
      i++;
    } else if (c === "#") {
      while (i < src.length && src[i] !== "\n") i++;
    } else if (c === "\n" || c === ";") {
      flushItem(";");
      i++;
    } else if (cur.words.length === 0 && IF_OK.test(src.slice(i))) {
      const prev = commands.length > 0 ? commands : items.at(-1)?.commands;
      if (commands.length > 0) flushItem("&&");
      else if (items.length > 0 && prev) items.at(-1).op = "&&";
      i += IF_OK.exec(src.slice(i))[0].length;
      blocks++;
    } else if (c === "}" && blocks > 0) {
      flushItem(";");
      blocks--;
      i++;
    } else if (src.startsWith("&&", i) || src.startsWith("||", i)) {
      flushItem(src.startsWith("&&", i) ? "&&" : "||");
      i += 2;
    } else if (c === "|") {
      flushCommand();
      i++;
    } else if (c === "&" && cur.words.length === 0) {
      i++;
    } else {
      const redirect = /^(?:[1-6*]?>>?(?:&[12])?|<)/.exec(src.slice(i));
      if (redirect && (cur.words.length > 0 || c === ">")) {
        i += redirect[0].length;
        if (/&[12]$/.test(redirect[0])) {
          cur.redirects.push({ op: redirect[0], target: null });
          continue;
        }
        while (src[i] === " " || src[i] === "	") i++;
        const w2 = readWord(src, i);
        if (!w2) return null;
        cur.redirects.push({ op: redirect[0], target: w2 });
        i = w2.end;
        continue;
      }
      const w = readWord(src, i);
      if (!w) return null;
      if (cur.words.length === 0 && /^@['"]/.test(w.text)) return null;
      cur.words.push(w);
      i = w.end;
    }
  }
  flushItem(null);
  const last = items.at(-1);
  if (last) last.op = null;
  return { items };
}
function readWord(src, start) {
  let i = start;
  let value = "";
  let expands = false;
  const here = /^@(['"])\r?\n([\s\S]*?)\r?\n\1@/.exec(src.slice(start));
  if (here) {
    const body = here[2];
    return {
      text: here[0],
      value: body,
      expands: here[1] === '"' && /\$[A-Za-z_{(]/.test(body),
      start,
      end: start + here[0].length
    };
  }
  while (i < src.length) {
    const c = src[i];
    if (" 	\r\n;|".includes(c) || src.startsWith("&&", i) || c === ">" && value !== "") break;
    const opensToken = i === start;
    if (c === "`") {
      const n = src[i + 1] ?? "";
      value += n === "n" ? "\n" : n === "t" ? "	" : n;
      i += 2;
    } else if (c === "'") {
      let j = i + 1;
      for (; ; ) {
        if (j >= src.length) return null;
        if (src[j] === "'" && src[j + 1] === "'") {
          value += "'";
          j += 2;
        } else if (src[j] === "'") break;
        else value += src[j++];
      }
      i = j + 1;
      if (opensToken) break;
    } else if (c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"') {
        if (src[j] === "`") {
          const n = src[j + 1] ?? "";
          value += n === "n" ? "\n" : n === "t" ? "	" : n;
          j += 2;
          continue;
        }
        if (src[j] === "$" && /[A-Za-z_{]/.test(src[j + 1] ?? "")) expands = true;
        value += src[j++];
      }
      if (j >= src.length) return null;
      i = j + 1;
      if (opensToken) break;
    } else {
      if (c === "$" && /[A-Za-z_{:]/.test(src[i + 1] ?? "")) expands = true;
      value += c;
      i++;
    }
  }
  if (i === start) return null;
  return { text: src.slice(start, i), value, expands, start, end: i };
}
function quotePs(value) {
  if (/^[A-Za-z][A-Za-z0-9_./\\:-]*$/.test(value)) return value;
  return `'${value.replace(/'/g, "''")}'`;
}
function canonicalPowerShell(command) {
  const list = parsePowerShell(command);
  if (!list) return `ps-raw:${command.trim().replace(/\s+/g, " ")}`;
  return JSON.stringify(
    list.items.map((i) => [
      i.commands.map((c) => [
        c.words.map((w) => w.value),
        c.redirects.map((r) => [r.op, r.target?.value ?? null])
      ]),
      i.op
    ])
  );
}
var PS_READ = new Set(
  "get-childitem gci ls dir get-content gc cat type get-item gi get-location gl pwd test-path select-string sls measure-object measure select-object select where-object where sort-object sort format-table ft format-list fl out-string convertto-json convertfrom-json resolve-path rvpa split-path join-path compare-object get-command gcm get-process gps ps get-date get-filehash get-help help get-member gm get-variable gv get-psdrive get-service gsv".split(
    " "
  )
);
var PS_PURE = new Set(
  "write-output echo write write-host write-verbose write-information set-location cd sl chdir push-location pushd pop-location popd start-sleep sleep out-null clear-host cls".split(
    " "
  )
);
var PS_LOCAL_WRITE = new Set(
  "set-content sc add-content ac out-file new-item ni mkdir md remove-item rm del erase rd rmdir ri copy-item cp copy cpi move-item mv move mi rename-item ren rni set-item si clear-content clc expand-archive compress-archive tee-object tee".split(
    " "
  )
);
var PS_UNKNOWN = new Set(
  "start-process saps start invoke-expression iex invoke-command icm stop-process kill spps set-executionpolicy invoke-item ii".split(
    " "
  )
);
var PS_WEB = /* @__PURE__ */ new Set(["invoke-webrequest", "iwr", "invoke-restmethod", "irm"]);
function psParam(args, ...names) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i].toLowerCase();
    for (const n of names) {
      if (a === n) return args[i + 1];
      if (a.startsWith(`${n}:`)) return args[i].slice(n.length + 1);
    }
  }
  return void 0;
}
function classifyPowerShellArgv(args) {
  if (args.length === 0) return ["pure", "empty command"];
  const name = (args[0].replace(/\\/g, "/").split("/").pop() ?? "").toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/, "");
  const rest = args.slice(1);
  if (PS_WEB.has(name)) {
    const method = (psParam(rest, "-method") ?? "get").toLowerCase();
    if (!["get", "head", "options"].includes(method) || psParam(rest, "-body", "-infile") !== void 0) {
      return ["external", `${name} sends a request`];
    }
    return psParam(rest, "-outfile") !== void 0 ? ["local-write", `${name} saves a file`] : ["read", `${name} GET`];
  }
  if (name === "send-mailmessage") return ["external", "sends mail"];
  if (PS_PURE.has(name)) return ["pure", `${name} is pure`];
  if (PS_READ.has(name)) return ["read", `${name} reads`];
  if (PS_LOCAL_WRITE.has(name)) return ["local-write", `${name} changes files`];
  if (PS_UNKNOWN.has(name)) return ["unknown", `${name} can run anything`];
  if (/^[a-z]+-[a-z]+$/.test(name)) {
    const verb = name.split("-")[0];
    if ([
      "get",
      "test",
      "find",
      "search",
      "measure",
      "select",
      "show",
      "read",
      "resolve",
      "compare",
      "format",
      "convertto",
      "convertfrom"
    ].includes(verb))
      return ["read", `${verb}- cmdlet`];
  }
  return classifyArgv(args);
}
var NET_READ = /^\[(?:System\.)?IO\.(?:File|Path|Directory)\]::(?:ReadAllText|ReadAllLines|ReadAllBytes|Exists|GetFileName|GetFileNameWithoutExtension|GetExtension|GetDirectoryName|Combine|GetFiles|GetDirectories)$/i;
var NET_WRITE = /^\[(?:System\.)?IO\.File\]::(?:WriteAllText|WriteAllLines|AppendAllText|AppendAllLines)$/i;
var STRING_METHODS = new Set(
  "replace trim trimend trimstart split contains tolower toupper startswith endswith substring indexof join length count".split(
    " "
  )
);
function classifyScript(src) {
  const code = src.replace(HERE, "''").replace(/'(?:[^']|'')*'/g, "''").replace(/"(?:[^"`$]|`[\s\S]|\$(?=[A-Za-z_]))*"/g, '""');
  if (/\$\(/.test(code) || code.replace(/""/g, "").includes('"')) return null;
  for (let i = code.indexOf("{"); i !== -1; i = code.indexOf("{", i + 1)) {
    const head2 = code.slice(0, i);
    if (!/(?:foreach\s*\([^()]*\)|(?:else)?if\s*\((?:[^()]|\([^()]*\))*\)|else|Where-Object|\?)\s*$/i.test(
      head2
    ))
      return null;
  }
  let effect = "pure";
  const commands = [];
  for (const raw of code.split(/[;\n{}]/)) {
    const st = raw.trim();
    if (st === "") continue;
    if (/^foreach\s*\(\s*\$\w+\s+in\s+[^()]*\)$/i.test(st)) continue;
    if (/^(?:if|elseif)\s*\(\s*(?:-not\s+)?\$[\w?]+(?:\s+-(?:eq|ne)\s+(?:\$\w+|\d+|''|""))?\s*\)$/i.test(
      st
    ))
      continue;
    if (/^else$/i.test(st)) continue;
    const expr = st.replace(/^\$\w+\s*=\s*/, "");
    if (/^(?:[[$]|''|""|\d)/.test(expr)) {
      let own = "pure";
      for (const m of expr.matchAll(/\[[\w.]+\]::\w+/g)) {
        if (NET_WRITE.test(m[0])) own = maxEffect(own, "local-write");
        else if (NET_READ.test(m[0])) own = maxEffect(own, "read");
        else return null;
      }
      for (const m of expr.matchAll(/\.(\w+)\s*\(/g))
        if (!STRING_METHODS.has(m[1].toLowerCase())) return null;
      if (/[[\]](?!::)/.test(expr.replace(/\[[\w.]+\]::\w+/g, ""))) return null;
      if (/\|/.test(expr)) return null;
      commands.push({ argv: [st], effect: own, reason: "script expression" });
      effect = maxEffect(effect, own);
      continue;
    }
    if (!parsePowerShell(expr)) return null;
    const inner = classifyPowerShell(expr);
    commands.push(...inner.commands);
    effect = maxEffect(effect, inner.effect);
  }
  return { effect, commands, parsed: false };
}
function classifyPowerShell(command) {
  const list = parsePowerShell(command);
  if (!list) return classifyScript(command) ?? { effect: "unknown", commands: [], parsed: false };
  const commands = [];
  let effect = "pure";
  for (const item of list.items) {
    for (const c of item.commands) {
      const argv2 = c.words.map((w) => w.value);
      let [e, reason] = argv2.length ? classifyPowerShellArgv(argv2) : ["pure", "empty"];
      const code = inlineCode(argv2);
      if (code && c.words[code.index]?.expands) [e, reason] = ["unknown", "runs arbitrary code"];
      for (const r of c.redirects) {
        const t = r.target?.value.toLowerCase();
        if (r.op.includes(">") && t && t !== "$null" && t !== "nul") {
          if (maxEffect(e, "local-write") !== e) reason = "redirects output to a file";
          e = maxEffect(e, "local-write");
        }
      }
      commands.push({ argv: argv2, effect: e, reason });
      effect = maxEffect(effect, e);
    }
  }
  return { effect, commands, parsed: true };
}
function powerShellUsesNetwork(command) {
  const list = parsePowerShell(command);
  if (!list) {
    const script = classifyScript(command);
    if (!script) return true;
    return script.commands.some(
      (c) => c.reason !== "script expression" && powerShellUsesNetwork(c.argv.map((a) => quotePs(a)).join(" "))
    );
  }
  return list.items.some(
    (i) => i.commands.some((c) => {
      const argv2 = c.words.map((w) => w.value);
      const name = (argv2[0] ?? "").toLowerCase();
      if (PS_WEB.has(name) || name === "send-mailmessage") return true;
      return usesNetwork(
        argv2.map((a) => /^[A-Za-z0-9_./:=@+-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`).join(" ")
      );
    })
  );
}

export {
  toPosix,
  isAbsoluteAny,
  relativize,
  findRepoRoot,
  folderAliases,
  parseBash,
  listEnds,
  tryParseBash,
  allCommands,
  argv,
  quoteArg,
  canonicalCommand,
  readCode,
  codePlaces,
  inlineCode,
  sedPlaces,
  sedWords,
  awkWords,
  EFFECT_ORDER,
  maxEffect,
  needsConfirmation,
  createdRef,
  withoutKeywords,
  classifyShell,
  usesNetwork,
  sha256,
  shortHash,
  newId,
  addJsonEntry,
  jsonEntry,
  parsePowerShell,
  quotePs,
  canonicalPowerShell,
  classifyScript,
  classifyPowerShell,
  powerShellUsesNetwork
};
