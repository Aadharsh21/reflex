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
  const words = args.filter((a) => !a.startsWith("-"));
  const verb = words.find((w) => /^(?:describe|get|list|ls|show|wait|help|version|whoami)/.test(w));
  if (words[0] === "s3" || words[0] === "storage") {
    const op = words[1] ?? "";
    if (op === "ls") return "read";
    if (op === "cp" || op === "mv" || op === "sync") {
      const dest = words[words.length - 1] ?? "";
      return /^(?:s3|gs):\/\//.test(dest) ? "external" : "local-write";
    }
    return "external";
  }
  if (words.includes("configure") || words.includes("config")) return "local-write";
  return verb ? "read" : "external";
};
var sed = (args) => {
  const scripts = args.filter((a) => !a.startsWith("-") || a.startsWith("-e"));
  if (scripts.some((a) => /s([/|#,@:!]).*?\1.*?\1[gpiIm0-9]*e[gpiIm0-9]*\s*$/.test(a)))
    return ["unknown", "the sed `e` flag runs a command"];
  const writes = (a) => /^(?:[\d,$~+! ]|\/[^/]*\/)*[wW]\s+\S/.test(a) || /s([/|#,@:!]).*?\1.*?\1[gpiIm0-9]*w\s+\S/.test(a);
  return args.some((a) => /^-[nErsuz]*i/.test(a) || /^--in-place(?:=|$)/.test(a)) || scripts.some(writes) ? "local-write" : "read";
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
var python = (args) => {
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
var node = (args) => has(args, "--version", "-v", "--help", "-h") ? "read" : (
  // Node's built-in test runner, classed like every other test runner (vitest, pytest).
  args[0] === "--test" ? "local-write" : ["unknown", "runs arbitrary code"]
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
  ruby: node,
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
function classifyList(list) {
  const commands = [];
  let effect = "pure";
  for (const cmd of allCommands(list)) {
    const args = withoutKeywords(argv(cmd));
    let [e, reason] = args === null ? ["pure", "loop or branch syntax"] : args.length ? classifyArgv(args) : ["pure", "assignment only"];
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
  relativize,
  findRepoRoot,
  folderAliases,
  parseBash,
  tryParseBash,
  allCommands,
  argv,
  quoteArg,
  canonicalCommand,
  EFFECT_ORDER,
  maxEffect,
  needsConfirmation,
  createdRef,
  classifyShell,
  usesNetwork,
  sha256,
  shortHash,
  newId,
  parsePowerShell,
  quotePs,
  canonicalPowerShell,
  classifyScript,
  classifyPowerShell,
  powerShellUsesNetwork
};
