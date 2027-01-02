import { createRequire as __reflexCreateRequire } from 'node:module'; const require = __reflexCreateRequire(import.meta.url);
import {
  addJsonEntry,
  allCommands,
  argv,
  canonicalCommand,
  canonicalPowerShell,
  classifyPowerShell,
  classifyShell,
  createdRef,
  folderAliases,
  inlineCode,
  maxEffect,
  needsConfirmation,
  newId,
  parsePowerShell,
  powerShellUsesNetwork,
  quoteArg,
  quotePs,
  readCode,
  sha256,
  tryParseBash,
  usesNetwork,
  withoutKeywords
} from "./rfx-shared3.mjs";

// ../verifier/src/sandbox.ts
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";

// ../core/src/remove-dir.ts
import { rmSync } from "node:fs";
function removeDir(dir, ms, rm2 = (d) => rmSync(d, { recursive: true, force: true })) {
  const end = Date.now() + ms;
  for (; ; ) {
    try {
      rm2(dir);
      return true;
    } catch {
      if (Date.now() >= end) return false;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

// ../verifier/src/sandbox.ts
var MAX_FILES = 2e4;
var MAX_BYTES = 200 * 1024 * 1024;
var DISABLED_REMOTE = "reflex-sandbox-disabled:/no-network";
function git(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true
  }).trim();
}
function tryGit(cwd, args) {
  try {
    return git(cwd, args);
  } catch {
    return null;
  }
}
function linkNodeModules(root, dir) {
  const src = join(root, "node_modules");
  const dest = join(dir, "node_modules");
  if (existsSync(src) && !existsSync(dest)) {
    symlinkSync(src, dest, process.platform === "win32" ? "junction" : "dir");
  }
}
function listFiles(root) {
  const viaGit = tryGit(root, ["ls-files", "-co", "--exclude-standard", "-z"]);
  if (viaGit !== null) return viaGit.split("\0").filter(Boolean);
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === ".git" || e.name === "node_modules") continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out.push(relative(root, p).split(sep).join("/"));
      if (out.length > MAX_FILES)
        throw new Error(`Too many files to copy for verification (over ${MAX_FILES}).`);
    }
  };
  walk(root);
  return out;
}
function createSandbox(root, head, created = { tags: [], branches: [] }) {
  const base = mkdtempSync(join(tmpdir(), "reflex-verify-"));
  const dir = join(base, "repo");
  const cleanup = () => {
    removeDir(base, 3e3);
  };
  try {
    const isRepo = tryGit(root, ["rev-parse", "--is-inside-work-tree"]) === "true";
    const commit = isRepo && head ? tryGit(root, ["rev-parse", "--verify", "--quiet", `${head}^{commit}`]) : null;
    if (commit) {
      git(base, ["clone", "--quiet", "--shared", "--no-checkout", root, dir]);
      for (const key of ["core.autocrlf", "core.eol", "core.safecrlf"]) {
        const v = tryGit(root, ["config", "--get", key]);
        if (v) git(dir, ["config", key, v]);
      }
      git(dir, ["checkout", "--quiet", "--detach", commit]);
      for (const remote of (tryGit(dir, ["remote"]) ?? "").split("\n").filter(Boolean))
        git(dir, ["remote", "remove", remote]);
      for (const remote of (tryGit(root, ["remote"]) ?? "").split("\n").filter(Boolean))
        git(dir, ["remote", "add", remote, DISABLED_REMOTE]);
      for (const key of ["user.name", "user.email"]) {
        const v = tryGit(root, ["config", "--get", key]);
        if (v) git(dir, ["config", key, v]);
      }
      for (const t of created.tags) tryGit(dir, ["tag", "-d", t]);
      const list = (args) => (tryGit(dir, args) ?? "").split("\n").filter(Boolean);
      const atStart = new Set(list(["tag", "--points-at", commit]));
      for (const t of list(["tag", "--contains", commit]))
        if (!atStart.has(t)) tryGit(dir, ["tag", "-d", t]);
      for (const b of created.branches) tryGit(dir, ["branch", "-D", b]);
      git(dir, ["config", "commit.gpgsign", "false"]);
      git(dir, ["config", "tag.gpgsign", "false"]);
      linkNodeModules(root, dir);
      return { dir, kind: "clone", cleanup };
    }
    let bytes = 0;
    for (const f of listFiles(root)) {
      const src = join(root, f);
      if (!existsSync(src) || !lstatSync(src).isFile()) continue;
      bytes += lstatSync(src).size;
      if (bytes > MAX_BYTES)
        throw new Error("The repository is too large to copy for verification (over 200 MB).");
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      copyFileSync(src, join(dir, f));
    }
    mkdirSync(dir, { recursive: true });
    linkNodeModules(root, dir);
    return { dir, kind: "copy", cleanup };
  } catch (err) {
    cleanup();
    throw err;
  }
}
function treeDigest(dir) {
  const out = /* @__PURE__ */ new Map();
  const autocrlf = existsSync(join(dir, ".git")) ? tryGit(dir, ["config", "--get", "core.autocrlf"]) : null;
  const gitDropsCr = autocrlf === "true" || autocrlf === "input";
  const content = (p) => {
    const raw = readFileSync(p);
    if (!gitDropsCr || !raw.includes("\r\n") || raw.includes(0)) return raw;
    const text = raw.toString("latin1");
    return /\r(?!\n)/.test(text) ? raw : Buffer.from(text.replaceAll("\r\n", "\n"), "latin1");
  };
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === ".git" || e.name === "node_modules") continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out.set(relative(dir, p).split(sep).join("/"), sha256(content(p)));
    }
  };
  walk(dir);
  return out;
}
function gitDigest(dir, since) {
  if (tryGit(dir, ["rev-parse", "--is-inside-work-tree"]) !== "true") return [];
  const commits = since ? tryGit(dir, ["log", "--format=commit %T %s", `${since}..HEAD`]) ?? "" : "";
  const refs = tryGit(dir, ["for-each-ref", "--format=%(refname) %(*tree)%(tree)"]) ?? "";
  return [...commits.split("\n"), ...refs.split("\n")].filter(Boolean);
}
function diffDigests(a, b) {
  const out = [];
  for (const [k, v] of a) if (b.get(k) !== v) out.push(b.has(k) ? `${k} differs` : `${k} missing`);
  for (const k of b.keys()) if (!a.has(k)) out.push(`${k} unexpected`);
  return out.sort();
}

// ../runtime/src/runner.ts
import { AsyncLocalStorage } from "node:async_hooks";
import { spawnSync as spawnSync2 } from "node:child_process";
import { appendFileSync, existsSync as existsSync3, mkdirSync as mkdirSync2 } from "node:fs";
import { cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname as dirname3, isAbsolute, relative as relative2, resolve, sep as sep2 } from "node:path";

// ../core/src/glob.ts
function escapeRegex(ch) {
  return /[\\^$.+(){}|]/.test(ch) ? `\\${ch}` : ch;
}
function compileGlob(pattern) {
  let p = pattern.trim();
  let negated = false;
  if (p.startsWith("!")) {
    negated = true;
    p = p.slice(1);
  }
  const dirOnly = p.endsWith("/");
  if (dirOnly) p = p.slice(0, -1);
  const anchored = p.includes("/");
  if (p.startsWith("/")) p = p.slice(1);
  let re = "";
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === "*") {
      if (p[i + 1] === "*") {
        const atSegStart = i === 0 || p[i - 1] === "/";
        const atSegEnd = i + 2 === p.length || p[i + 2] === "/";
        if (atSegStart && atSegEnd) {
          if (i + 2 === p.length) {
            re += ".*";
          } else {
            re += "(?:.*/)?";
            i++;
          }
          i++;
          continue;
        }
      }
      re += "[^/]*";
    } else if (c === "?") {
      re += "[^/]";
    } else if (c === "[") {
      const end = p.indexOf("]", i + 1);
      if (end === -1) {
        re += "\\[";
      } else {
        let cls = p.slice(i + 1, end).replace(/\\/g, "\\\\");
        if (cls.startsWith("!")) cls = `^${cls.slice(1)}`;
        re += `[${cls}]`;
        i = end;
      }
    } else {
      re += escapeRegex(c);
    }
  }
  const prefix = anchored ? "^" : "^(?:.*/)?";
  const suffix = dirOnly ? "/.*$" : "(?:/.*)?$";
  return { source: pattern, negated, regex: new RegExp(prefix + re + suffix) };
}
function compileGlobs(patterns) {
  return patterns.map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith("#")).map(compileGlob);
}
function matchesAny(path, globs) {
  const norm = path.replace(/\\/g, "/").replace(/^\.\//, "");
  let matched = false;
  for (const g of globs) {
    if (g.regex.test(norm)) matched = !g.negated;
  }
  return matched;
}

// ../core/src/path-args.ts
var TAKES_NAMES = /^(?:xargs|parallel|read|mapfile|readarray|eval|source|\.|cpio|tar|rsync|pax)$/;
var value = (text) => ({ text });
function textPositions(args, optionText, takesValue) {
  const out = /* @__PURE__ */ new Set();
  let i = 1;
  let given = false;
  let operand = -1;
  for (; i < args.length; i++) {
    const a = args[i];
    if (optionText.test(a)) {
      given = true;
      out.add(++i);
    } else if (takesValue?.test(a)) i++;
    else if (a === "--") {
      if (operand === -1) operand = i + 1;
      break;
    } else if (!a.startsWith("-") && a !== "" && operand === -1) operand = i;
  }
  if (!given && takesValue && operand !== -1) out.add(operand);
  return out;
}
function sedWrites(script) {
  return script.split(/[\n;]/).flatMap((s) => [
    /^\s*(?:[\d,$~+! ]|\/[^/]*\/|\{)*[wW]\s+(\S+)/.exec(s)?.[1],
    /s([/|#,@:!]).*?\1.*?\1[gpiIm0-9]*w\s+(\S+)/.exec(s)?.[2]
  ]).filter((f) => f !== void 0);
}
function ofCommand(args, printsText) {
  const all = (skip) => args.filter((_, i) => !skip.has(i)).map(value);
  const name = args[0] ?? "";
  if (name === "echo" || name === "printf") return printsText ? [] : args.map(value);
  if (/^(?:[ef]?grep|rg)$/.test(name))
    return all(
      textPositions(args, /^(?:-[a-zA-Z]*e|--regexp)$/, /^(?:-[ABCmgtf]|--(?:glob|type|file))$/)
    );
  if (name === "git" && args[1] === "grep")
    return all(new Set([...textPositions(args.slice(1), /^-e$/, /^-[ABC]$/)].map((i) => i + 1)));
  if (name === "git" && (args[1] === "commit" || args[1] === "tag"))
    return all(textPositions(args, /^(?:-[a-zA-Z]*m|--message)$/, null));
  if (name === "sed") {
    const text = textPositions(args, /^(?:-[nErsuz]*e|--expression)$/, /^(?:-f|-l|--file)$/);
    return [...all(text), ...[...text].flatMap((i) => sedWrites(args[i] ?? "")).map(value)];
  }
  if (name === "awk") {
    const text = textPositions(args, /^$/, /^(?:-F|-v|-f)$/);
    return [...text].some((i) => /[<>]|getline/.test(args[i] ?? "")) ? args.map(value) : all(text);
  }
  if (name === "jq") {
    const text = args.flatMap((a, i) => /^--arg(?:json)?$/.test(a) ? [i + 1, i + 2] : []);
    return all(new Set(text));
  }
  const code = inlineCode(args);
  const reading = code?.code ? readCode(code.code, code.language) : null;
  if (reading)
    return [
      ...all(/* @__PURE__ */ new Set([code.index])),
      ...reading.absolute.map((a) => a.used ? { text: a.text } : { text: a.text, maybe: true })
    ];
  return args.map(value);
}
function ofList(list, names) {
  return list.items.flatMap(
    ({ pipeline }) => pipeline.commands.flatMap((cmd, i) => {
      const after = pipeline.commands.slice(i + 1);
      const piped = after.some(
        (c) => c.type !== "command" || !/^(?:tee|cat)$/.test(argv(c)[0] ?? "")
      );
      const redirects = cmd.redirects.flatMap((r) => [value(r.target.value)]);
      if (cmd.type !== "command") return [...ofList(cmd.body, names || piped), ...redirects];
      return [...ofSimple(cmd, !names && !piped), ...redirects];
    })
  );
}
function ofSimple(cmd, printsText) {
  const inner = [...cmd.assignments, ...cmd.words, ...cmd.redirects.map((r) => r.target)].flatMap(
    (w) => w.substitutions.flatMap((s) => ofList(s, true))
  );
  const heredoc = cmd.redirects.find((r) => r.heredoc)?.heredoc;
  const args = withoutKeywords(argv(cmd)) ?? argv(cmd);
  const code = heredoc ? inlineCode(args) : null;
  const reading = code && code.code === null ? readCode(heredoc.body, code.language) : null;
  return [
    ...cmd.assignments.map((w) => value(w.value.replace(/^\w+=/, ""))),
    ...ofCommand(args, printsText),
    ...(reading?.absolute ?? []).map(
      (a) => a.used ? { text: a.text } : { text: a.text, maybe: true }
    ),
    ...inner
  ];
}
function commandNames(list) {
  return list.items.flatMap(
    ({ pipeline }) => pipeline.commands.flatMap(
      (c) => c.type === "command" ? [(withoutKeywords(argv(c)) ?? [])[0] ?? ""] : commandNames(c.body)
    )
  );
}
var PS_WRITES_TEXT = /^(?:add-content|ac|set-content|sc)$/i;
var PS_PRINTS = /^(?:write-output|echo|write|write-host)$/i;
function ofPowerShell(args, last) {
  const name = args[0] ?? "";
  if (PS_PRINTS.test(name)) return last ? [] : args.map(value);
  if (!PS_WRITES_TEXT.test(name)) return args.map(value);
  const named = args.findIndex((a) => /^-value$/i.test(a));
  if (named !== -1) return args.filter((_, i) => i !== named + 1).map(value);
  const free = [];
  let path = false;
  for (let i = 1; i < args.length; i++) {
    if (/^-(?:path|literalpath)$/i.test(args[i])) path = true;
    if (/^-(?:nonewline|force|passthru)$/i.test(args[i])) continue;
    if (/^-[a-z]/i.test(args[i])) i++;
    else free.push(i);
  }
  const text = free[path ? 0 : 1];
  return args.filter((_, i) => i !== text).map(value);
}
function pathArgs(command, shell = "bash") {
  if (shell === "powershell") {
    const list2 = parsePowerShell(command);
    if (list2)
      return list2.items.flatMap(
        (i) => i.commands.flatMap((c, k) => [
          ...ofPowerShell(
            c.words.map((w) => w.value),
            k === i.commands.length - 1
          ),
          ...c.redirects.flatMap((r) => r.target ? [value(r.target.value)] : [])
        ])
      );
    const q = `'(?:[^']|'')*'`;
    const swaps = new RegExp(`(-[ci]?replace\\s+|\\.Replace\\(\\s*)${q}\\s*,\\s*${q}`, "gi");
    const rest = command.replace(swaps, "$1");
    return [...rest.matchAll(/(?:^|[\s'"(,])([^\s'"();,|&]+)/g)].map((m) => value(m[1]));
  }
  const list = tryParseBash(command);
  if (!list)
    return [...command.matchAll(/(?:^|[\s'"(>])([^\s'";|&()<>]+)/g)].map((m) => value(m[1]));
  return ofList(
    list,
    commandNames(list).some((n) => TAKES_NAMES.test(n))
  );
}

// ../runtime/src/runner.ts
import { z } from "./runtime.mjs";

// ../runtime/src/errors.ts
var ReflexError = class extends Error {
  constructor(message) {
    super(message);
    this.name = new.target.name;
  }
};
var AbortError = class extends ReflexError {
};
var AssertionFailedError = class extends ReflexError {
};
var UndeclaredEffectError = class extends ReflexError {
  effect;
  detail;
  constructor(effect, detail) {
    super(
      `Undeclared ${effect} effect: ${detail}. Add '${effect}' to the script's effects to allow it.`
    );
    this.effect = effect;
    this.detail = detail;
  }
};
var ConfirmationRequiredError = class extends ReflexError {
  preview;
  denied;
  constructor(preview, denied) {
    super(denied ? `Declined: ${preview}` : `Needs confirmation: ${preview}`);
    this.preview = preview;
    this.denied = denied;
  }
};
var ShellError = class extends ReflexError {
  result;
  constructor(result) {
    const tail = (result.stderr || result.stdout).trim().split("\n").slice(-5).join("\n");
    super(
      `Command failed with exit code ${result.exitCode}: ${result.command}${tail ? `
${tail}` : ""}`
    );
    this.result = result;
  }
};
var EditMismatchError = class extends ReflexError {
  path;
  search;
  constructor(path, search) {
    super(`Edit target not found in ${path}: ${JSON.stringify(search.slice(0, 80))}`);
    this.path = path;
    this.search = search;
  }
};
var HoleUnavailableError = class extends ReflexError {
};
var HoleAnswerError = class extends ReflexError {
};
var MissingRecordingError = class extends ReflexError {
};
var OutsideSandboxError = class extends ReflexError {
};

// ../runtime/src/shell.ts
import { spawn, spawnSync } from "node:child_process";
import { existsSync as existsSync2 } from "node:fs";
import { delimiter, dirname as dirname2, join as join2 } from "node:path";
var cachedBash;
function onPath(exe) {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    const p = join2(dir, exe);
    if (existsSync2(p)) return p;
  }
  return null;
}
function findBash(env = process.env, platform = process.platform) {
  if (cachedBash !== void 0 && env === process.env && platform === process.platform)
    return cachedBash;
  let found = null;
  const override = env.CLAUDE_CODE_GIT_BASH_PATH ?? env.REFLEX_BASH;
  if (override && existsSync2(override)) found = override;
  else if (platform === "win32") {
    const candidates = [];
    const git2 = onPath("git.exe");
    if (git2)
      candidates.push(
        join2(dirname2(git2), "..", "bin", "bash.exe"),
        join2(dirname2(git2), "..", "..", "bin", "bash.exe")
      );
    for (const base of [
      env.ProgramFiles,
      env["ProgramFiles(x86)"],
      env.LOCALAPPDATA && join2(env.LOCALAPPDATA, "Programs")
    ]) {
      if (base) candidates.push(join2(base, "Git", "bin", "bash.exe"));
    }
    found = candidates.find((c) => existsSync2(c)) ?? null;
  } else {
    found = ["/bin/bash", "/usr/bin/bash", "/usr/local/bin/bash", "/opt/homebrew/bin/bash"].find(
      (c) => existsSync2(c)
    ) ?? onPath("bash");
  }
  if (env === process.env && platform === process.platform) cachedBash = found;
  return found;
}
function toShellWords(value2) {
  if (Array.isArray(value2)) return value2.map((v) => toShellWords(v)).join(" ");
  if (value2 === null || value2 === void 0) {
    throw new TypeError("sh: cannot interpolate null or undefined");
  }
  if (typeof value2 === "object" && "stdout" in value2 && typeof value2.stdout === "string") {
    return quoteArg(value2.stdout.trim());
  }
  return quoteArg(String(value2));
}
function buildCommand(strings, values) {
  let cmd = strings[0] ?? "";
  values.forEach((v, i) => {
    cmd += toShellWords(v) + (strings[i + 1] ?? "");
  });
  return cmd;
}
function bashArgs(bash, command, platform = process.platform) {
  if (platform !== "win32") return { args: ["-c", command], options: {} };
  return {
    args: ["-c", `"${command.replace(/[\\"]/g, "\\$&")}"`],
    options: { argv0: `"${bash}"`, windowsVerbatimArguments: true }
  };
}
function execBash(command, opts) {
  const bash = findBash();
  if (!bash) {
    return Promise.reject(
      new Error(
        process.platform === "win32" ? "Git Bash was not found. Install Git for Windows or set CLAUDE_CODE_GIT_BASH_PATH (see `rfx doctor`)." : "bash was not found on PATH."
      )
    );
  }
  return new Promise((resolve2, reject) => {
    const { args, options } = bashArgs(bash, command);
    const child = spawn(bash, args, {
      ...options,
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"]
    });
    const out = [];
    const err = [];
    let timer;
    if (opts.timeoutMs) {
      timer = setTimeout(() => child.kill("SIGKILL"), opts.timeoutMs);
    }
    child.stdout.on("data", (b) => out.push(b));
    child.stderr.on("data", (b) => err.push(b));
    child.on("error", reject);
    child.on("close", (code, signal) => {
      if (timer) clearTimeout(timer);
      resolve2({
        command,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8") + (signal ? `
[killed by ${signal}]` : ""),
        exitCode: code ?? (signal ? 137 : 1)
      });
    });
    child.stdin.on("error", () => {
    });
    child.stdin.end(opts.input ?? "");
  });
}
var cachedPs;
function findPowerShell(env = process.env, platform = process.platform) {
  if (cachedPs !== void 0 && env === process.env && platform === process.platform)
    return cachedPs;
  let found = null;
  if (env.REFLEX_POWERSHELL && existsSync2(env.REFLEX_POWERSHELL)) found = env.REFLEX_POWERSHELL;
  else if (platform === "win32") {
    found = onPath("pwsh.exe") ?? [
      env.ProgramFiles && join2(env.ProgramFiles, "PowerShell", "7", "pwsh.exe"),
      join2(
        env.SystemRoot ?? "C:\\Windows",
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe"
      )
    ].find((c) => typeof c === "string" && existsSync2(c)) ?? null;
  } else {
    found = onPath("pwsh") ?? ["/usr/local/bin/pwsh", "/opt/microsoft/powershell/7/pwsh", "/usr/bin/pwsh"].find(
      (c) => existsSync2(c)
    ) ?? null;
  }
  if (env === process.env && platform === process.platform) cachedPs = found;
  return found;
}
function toPowerShellWords(value2) {
  if (Array.isArray(value2)) return value2.map((v) => toPowerShellWords(v)).join(" ");
  if (value2 === null || value2 === void 0)
    throw new TypeError("ps: cannot interpolate null or undefined");
  if (typeof value2 === "object" && "stdout" in value2 && typeof value2.stdout === "string") {
    return quotePs(value2.stdout.trim());
  }
  return quotePs(String(value2));
}
function buildPowerShell(strings, values) {
  let cmd = strings[0] ?? "";
  values.forEach((v, i) => {
    cmd += toPowerShellWords(v) + (strings[i + 1] ?? "");
  });
  return cmd;
}
function execPowerShell(command, opts) {
  const ps = findPowerShell();
  if (!ps) {
    return Promise.reject(
      new Error(
        "PowerShell was not found. On macOS or Linux install PowerShell 7 (pwsh) to run scripts recorded on Windows."
      )
    );
  }
  const wrapped = [
    "$ProgressPreference = 'SilentlyContinue'",
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    "$global:LASTEXITCODE = 0",
    command,
    // Always explicit, as Claude Code records it: without it, PowerShell exits with 1 when the
    // last cmdlet reported an error the command had silenced.
    "exit $LASTEXITCODE"
  ].join("\n");
  const encoded = Buffer.from(wrapped, "utf16le").toString("base64");
  return new Promise((resolve2, reject) => {
    const child = spawn(
      ps,
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
      {
        cwd: opts.cwd,
        env: { ...process.env, ...opts.env },
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"]
      }
    );
    const out = [];
    const err = [];
    let timer;
    if (opts.timeoutMs) timer = setTimeout(() => child.kill("SIGKILL"), opts.timeoutMs);
    child.stdout.on("data", (b) => out.push(b));
    child.stderr.on("data", (b) => err.push(b));
    child.on("error", reject);
    child.on("close", (code, signal) => {
      if (timer) clearTimeout(timer);
      resolve2({
        command,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8") + (signal ? `
[killed by ${signal}]` : ""),
        exitCode: code ?? (signal ? 137 : 1)
      });
    });
    child.stdin.on("error", () => {
    });
    child.stdin.end(opts.input ?? "");
  });
}

// ../runtime/src/runner.ts
function emptyCassette() {
  return { version: 1, sh: [], http: [], holes: [] };
}
var DEFAULT_EFFECTS = ["read", "local-write"];
var BASH = {
  kind: "sh",
  shell: "bash",
  classify: classifyShell,
  canonical: canonicalCommand,
  build: buildCommand,
  exec: execBash
};
var POWERSHELL = {
  kind: "ps",
  shell: "powershell",
  classify: classifyPowerShell,
  canonical: canonicalPowerShell,
  build: buildPowerShell,
  exec: execPowerShell
};
function jsonSafe(v) {
  try {
    return v === void 0 ? null : JSON.parse(JSON.stringify(v));
  } catch {
    return { __unserializable: true };
  }
}
function localDate(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function errText(e) {
  return e instanceof Error ? e.message : String(e);
}
function parseRunJournal(text) {
  const out = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
    }
  }
  return out;
}
async function runScript(def, opts) {
  const mode = opts.mode ?? "live";
  const runId = opts.runId ?? newId("run_");
  const cwd = resolve(opts.cwd);
  const declared = new Set(def.effects ?? DEFAULT_EFFECTS);
  const started = performance.now();
  const steps = [];
  const ops = [];
  const recorded = mode === "record" ? emptyCassette() : void 0;
  const cassette = opts.cassette;
  const used = { sh: /* @__PURE__ */ new Set(), http: /* @__PURE__ */ new Set(), holes: /* @__PURE__ */ new Set() };
  const stepScope = new AsyncLocalStorage();
  const fixedNow = mode === "verify" && cassette?.now !== void 0 ? cassette.now : void 0;
  if (recorded) recorded.now = Date.now();
  if (opts.journalFile) mkdirSync2(dirname3(opts.journalFile), { recursive: true });
  const emit = (e) => {
    if (e.t === "op") ops.push(e);
    if (e.t === "step") steps.push(e);
    if (opts.journalFile) appendFileSync(opts.journalFile, `${JSON.stringify(e)}
`);
    opts.onEvent?.(e);
  };
  const done = /* @__PURE__ */ new Map();
  for (const e of opts.resumeFrom ?? []) {
    if (e.t === "step" && e.status === "ok" && !e.output?.__unserializable) {
      done.set(`${e.index}:${e.name}`, e.output);
    }
  }
  const allows = (effect) => {
    if (effect === "pure") return true;
    if (declared.has(effect)) return true;
    if (effect === "read") return declared.has("local-write");
    if (effect === "unknown") return declared.has("external");
    return false;
  };
  const confirmExternal = async (preview, effect, rest) => {
    if (opts.allowExternal) return;
    if (!opts.confirm) throw new ConfirmationRequiredError(preview, false);
    const asked = rest ? `${preview} (and the rest of "${rest}")` : preview;
    if (!await opts.confirm(asked, effect)) throw new ConfirmationRequiredError(preview, true);
  };
  const gate = async (effect, detail, kind) => {
    if (!allows(effect)) throw new UndeclaredEffectError(effect, detail);
    if (mode === "dry-run") return effect === "pure" || effect === "read" ? "ran" : "stubbed";
    if (mode === "verify") {
      if (kind === "http" || kind === "hole") return "replayed";
      if ((kind === "sh" || kind === "ps") && namesConfined(detail, opts.confine))
        throw new OutsideSandboxError(
          `"${detail}" names the folder it was recorded in, outside the sandbox; it was not run.`
        );
      if ((kind === "sh" || kind === "ps") && effect === "local-write") {
        const outside = pathsOutside(detail, cwd, kind === "ps" ? "powershell" : "bash");
        if (outside.length > 0)
          throw new OutsideSandboxError(
            `"${detail}" names ${outside[0]}, outside the sandbox; it was not run.`
          );
      }
      if (needsConfirmation(effect) || kind === "sh" && usesNetwork(detail) || kind === "ps" && powerShellUsesNetwork(detail))
        return "replayed";
      return "ran";
    }
    const scope = stepScope.getStore();
    if (needsConfirmation(effect) && !scope?.approved) {
      await confirmExternal(detail, effect, scope?.name);
      if (scope) scope.approved = true;
    }
    return "ran";
  };
  const op = (e) => {
    const s = stepScope.getStore();
    const ev = { t: "op", ...e };
    if (s) ev.step = s.index;
    emit(ev);
  };
  const makeSh = (base2, override, dialect = BASH) => {
    const create = (command) => {
      let nothrow = false;
      let quiet = false;
      let promise = null;
      const exec = async () => {
        const effect = override ?? dialect.classify(command).effect;
        const t0 = performance.now();
        const outcome = await gate(effect, command, dialect.kind);
        let result2;
        if (outcome === "stubbed") {
          result2 = { command, stdout: "", stderr: "", exitCode: 0, stubbed: true };
        } else if (outcome === "replayed") {
          const key = dialect.canonical(command);
          const i = cassette?.sh.findIndex(
            (r, k) => !used.sh.has(k) && (r.shell ?? "bash") === dialect.shell && dialect.canonical(r.command) === key
          ) ?? -1;
          if (i >= 0) {
            used.sh.add(i);
            result2 = { ...cassette.sh[i].result, command, stubbed: true };
          } else {
            result2 = { command, stdout: "", stderr: "", exitCode: 0, stubbed: true };
          }
        } else {
          const execOpts = {
            cwd: base2.cwd ? resolve(cwd, base2.cwd) : cwd
          };
          const env2 = { ...opts.env, ...base2.env };
          if (Object.keys(env2).length) execOpts.env = env2;
          if (base2.timeoutMs) execOpts.timeoutMs = base2.timeoutMs;
          if (base2.input !== void 0) execOpts.input = base2.input;
          result2 = await dialect.exec(command, execOpts);
          recorded?.sh.push(
            dialect.shell === "bash" ? { command, result: result2 } : { command, result: result2, shell: dialect.shell }
          );
        }
        op({
          kind: dialect.kind,
          effect,
          detail: command,
          outcome,
          durationMs: performance.now() - t0,
          exitCode: result2.exitCode,
          quiet
        });
        if (result2.exitCode !== 0 && !nothrow) throw new ShellError(result2);
        return result2;
      };
      const cmd = {
        nothrow() {
          nothrow = true;
          return cmd;
        },
        quiet() {
          quiet = true;
          return cmd;
        },
        // biome-ignore lint/suspicious/noThenProperty: a lazy thenable is the point: commands run when awaited
        then(onFulfilled, onRejected) {
          promise ??= exec();
          return promise.then(onFulfilled, onRejected);
        }
      };
      return cmd;
    };
    const sh2 = ((strings, ...values) => create(dialect.build(strings, values)));
    sh2.raw = (command) => create(command);
    sh2.as = (effect) => makeSh(base2, effect, dialect);
    sh2.with = (more) => makeSh({ ...base2, ...more, env: { ...base2.env, ...more.env } }, override, dialect);
    return sh2;
  };
  const sh = makeSh({});
  const ps = makeSh({}, void 0, POWERSHELL);
  const abs = (p) => isAbsolute(p) ? p : resolve(cwd, p);
  const inside = (p) => {
    const a = abs(p);
    return a === cwd || a.startsWith(cwd.endsWith(sep2) ? cwd : cwd + sep2);
  };
  const writeEffect = (p) => inside(p) ? "local-write" : "unknown";
  const fsOp = async (effect, detail, fn, stub) => {
    const t0 = performance.now();
    let outcome = await gate(effect, detail, "fs");
    if (outcome === "replayed") outcome = "stubbed";
    const r = outcome === "ran" ? await fn() : stub;
    op({ kind: "fs", effect, detail, outcome, durationMs: performance.now() - t0 });
    return r;
  };
  const applyEdits = (path, text, edits) => {
    let out = text;
    for (const spec of edits) {
      let e = spec;
      let count = e.old === "" ? 0 : out.split(e.old).length - 1;
      if (count === 0 && e.old.includes("\n") && !e.old.includes("\r") && out.includes("\r\n")) {
        const crlf = (t) => t.replace(/\r?\n/g, "\r\n");
        e = { ...e, old: crlf(e.old), new: crlf(e.new) };
        count = out.split(e.old).length - 1;
      }
      if (count === 0 || count > 1 && !e.replaceAll) throw new EditMismatchError(path, spec.old);
      const { old, new: replacement } = e;
      out = e.replaceAll ? out.split(old).join(replacement) : out.replace(old, () => replacement);
    }
    return out;
  };
  const walk = async (dir, out) => {
    for (const ent of await readdir(dir, { withFileTypes: true })) {
      if (ent.name === ".git" || ent.name === "node_modules") continue;
      const p = resolve(dir, ent.name);
      if (ent.isDirectory()) await walk(p, out);
      else out.push(relative2(cwd, p).split(sep2).join("/"));
    }
  };
  const fs = {
    read: (p) => fsOp("read", `read ${p}`, () => readFile(abs(p), "utf8"), ""),
    readJson: async (p) => JSON.parse(await fs.read(p)),
    exists: (p) => fsOp(
      "read",
      `exists ${p}`,
      () => stat(abs(p)).then(
        () => true,
        () => false
      ),
      false
    ),
    stat: (p) => fsOp(
      "read",
      `stat ${p}`,
      () => stat(abs(p)).then(
        (st) => ({ size: st.size, mtimeMs: st.mtimeMs, isDirectory: st.isDirectory() }),
        () => null
      ),
      null
    ),
    list: (p) => fsOp(
      "read",
      `list ${p}`,
      async () => (await readdir(abs(p), { withFileTypes: true })).map((d) => ({ name: d.name, isDirectory: d.isDirectory() })).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
      []
    ),
    move: (from, to, opts2 = {}) => {
      const effect = maxEffect(writeEffect(from), writeEffect(to));
      return fsOp(
        effect,
        `move ${from} -> ${to}`,
        async () => {
          const src = abs(from);
          const dest = abs(to);
          await stat(src);
          if (!opts2.overwrite && await stat(dest).then(
            () => true,
            () => false
          ))
            throw new ReflexError(`Not moving ${from}: ${to} already exists`);
          await mkdir(dirname3(dest), { recursive: true });
          try {
            await rename(src, dest);
          } catch (e) {
            if (e.code !== "EXDEV") throw e;
            await cp(src, dest, {
              recursive: true,
              force: !!opts2.overwrite,
              errorOnExist: !opts2.overwrite
            });
            await rm(src, { recursive: true, force: true });
          }
        },
        void 0
      );
    },
    glob: (pattern) => fsOp(
      "read",
      `glob ${pattern}`,
      async () => {
        const re = compileGlob(pattern.includes("/") ? pattern : `/${pattern}`).regex;
        const files = [];
        await walk(cwd, files);
        return files.filter((f) => re.test(f)).sort();
      },
      []
    ),
    grep: (pattern, opts2 = {}) => fsOp(
      "read",
      `grep ${pattern}${opts2.path ? ` in ${opts2.path}` : ""}`,
      async () => {
        const re = new RegExp(pattern, opts2.ignoreCase ? "i" : "");
        const globRe = opts2.glob ? compileGlob(opts2.glob.includes("/") ? opts2.glob : `/${opts2.glob}`).regex : null;
        const only = globRe ? (f) => globRe.test(opts2.glob.includes("/") ? f : f.split("/").pop()) : null;
        const base2 = opts2.path ? abs(opts2.path) : cwd;
        const files = [];
        const info = await stat(base2).catch(() => null);
        if (info?.isFile()) files.push(relative2(cwd, base2).split(sep2).join("/"));
        else if (info) {
          const under = relative2(cwd, base2).split(sep2).join("/");
          const listed = gitFiles(cwd);
          const all = [];
          if (listed) all.push(...listed.filter((f) => !under || f.startsWith(`${under}/`)));
          else await walk(base2, all);
          files.push(...all.filter((f) => !f.split("/").some((part) => part.startsWith("."))));
        }
        const out = [];
        for (const f of files.sort()) {
          if (only && !only(f)) continue;
          let text;
          try {
            text = await readFile(abs(f), "utf8");
          } catch {
            continue;
          }
          if (text.includes("\0")) continue;
          const lines = text.split(/\r?\n/);
          if (lines.at(-1) === "") lines.pop();
          const hits = lines.flatMap((l, i) => re.test(l) ? [`${f}:${i + 1}:${l}`] : []);
          if (hits.length === 0) continue;
          if (opts2.mode === "files") out.push(f);
          else if (opts2.mode === "count") out.push(`${f}:${hits.length}`);
          else out.push(...hits);
        }
        return out.join("\n");
      },
      ""
    ),
    write: (p, content) => fsOp(
      writeEffect(p),
      `write ${p}`,
      async () => {
        await mkdir(dirname3(abs(p)), { recursive: true });
        await writeFile(abs(p), content);
      },
      void 0
    ),
    writeJson: (p, value2) => fs.write(p, `${JSON.stringify(value2, null, 2)}
`),
    append: (p, content) => fsOp(
      writeEffect(p),
      `append ${p}`,
      async () => {
        await mkdir(dirname3(abs(p)), { recursive: true });
        await writeFile(abs(p), content, { flag: "a" });
      },
      void 0
    ),
    prepend: (p, content) => fsOp(
      writeEffect(p),
      `prepend ${p}`,
      async () => {
        const old = await readFile(abs(p), "utf8").catch(() => "");
        await writeFile(abs(p), content + old);
      },
      void 0
    ),
    edit: async (p, ...edits) => {
      const current = await readFile(abs(p), "utf8");
      const next = applyEdits(p, current, edits);
      return fsOp(
        writeEffect(p),
        `edit ${p} (${edits.length} change${edits.length === 1 ? "" : "s"})`,
        () => writeFile(abs(p), next),
        void 0
      );
    },
    addJsonEntry: async (p, key, value2) => {
      const current = await readFile(abs(p), "utf8");
      let next;
      try {
        next = addJsonEntry(current, String(key), String(value2));
      } catch (err) {
        throw new Error(`Could not add "${key}" to ${p}: ${err.message}`);
      }
      return fsOp(writeEffect(p), `add "${key}" to ${p}`, () => writeFile(abs(p), next), void 0);
    },
    remove: (p) => fsOp(
      writeEffect(p),
      `remove ${p}`,
      () => rm(abs(p), { recursive: true, force: true }),
      void 0
    ),
    mkdir: (p) => fsOp(
      writeEffect(p),
      `mkdir ${p}`,
      () => mkdir(abs(p), { recursive: true }).then(() => void 0),
      void 0
    )
  };
  const response = (status2, headers, text) => ({
    status: status2,
    headers,
    text,
    json: () => JSON.parse(text)
  });
  const request = async (url, init = {}) => {
    const method = (init.method ?? "GET").toUpperCase();
    const effect = method === "GET" || method === "HEAD" || method === "OPTIONS" ? "read" : "external";
    const detail = `${method} ${url}`;
    const t0 = performance.now();
    const outcome = await gate(effect, detail, "http");
    let res;
    if (outcome === "stubbed") {
      res = response(0, {}, "");
    } else if (outcome === "replayed") {
      const i = cassette?.http.findIndex(
        (r, k) => !used.http.has(k) && r.method === method && r.url === url
      ) ?? -1;
      if (i >= 0) {
        used.http.add(i);
        const r = cassette.http[i];
        res = response(r.status, r.headers, r.text);
      } else if (effect === "read") {
        throw new MissingRecordingError(`No recording for ${detail}; verification runs offline.`);
      } else {
        res = response(0, {}, "");
      }
    } else {
      const headers = { ...init.headers };
      let body;
      if (init.body !== void 0) {
        body = typeof init.body === "string" ? init.body : JSON.stringify(init.body);
        if (typeof init.body !== "string") headers["content-type"] ??= "application/json";
      }
      const r = await fetch(url, { method, headers, ...body === void 0 ? {} : { body } });
      const text = await r.text();
      const h = {};
      r.headers.forEach((v, k) => {
        h[k] = v;
      });
      res = response(r.status, h, text);
      recorded?.http.push({ method, url, status: r.status, headers: h, text });
    }
    op({ kind: "http", effect, detail, outcome, durationMs: performance.now() - t0 });
    return res;
  };
  const http = {
    request,
    get: (url, headers) => request(url, headers ? { headers } : {}),
    post: (url, body, headers) => request(url, { method: "POST", body, ...headers ? { headers } : {} })
  };
  const callHole = async (req) => {
    const { kind, name } = req;
    const t0 = performance.now();
    let answer;
    let outcome = "ran";
    let reply;
    if (mode === "verify") {
      const i = cassette?.holes.findIndex((h, k) => !used.holes.has(k) && h.name === name) ?? -1;
      if (i < 0) throw new MissingRecordingError(`No recorded answer for hole "${name}".`);
      used.holes.add(i);
      answer = cassette.holes[i].answer;
      outcome = "replayed";
    } else if (mode === "dry-run" && !opts.holes) {
      answer = kind === "judge" ? { answer: true, reason: "dry run" } : kind === "choose" ? req.options?.[0] : `<${name}>`;
      outcome = "stubbed";
    } else if (opts.holes) {
      reply = await opts.holes(req);
      answer = reply.answer;
    } else {
      throw new HoleUnavailableError(
        `AI hole "${name}" needs the hole backend, which is not configured.`
      );
    }
    recorded?.holes.push({ name, answer: jsonSafe(answer) });
    op({
      kind: "hole",
      effect: "pure",
      detail: `${kind} ${name}`,
      outcome,
      durationMs: performance.now() - t0,
      ...reply?.usage ? { usage: reply.usage } : {},
      ...reply?.cached ? { cached: true } : {},
      ...reply?.learned ? { learned: true } : {}
    });
    return answer;
  };
  const base = (kind, name, o) => ({
    kind,
    name,
    ...o?.input !== void 0 ? { input: jsonSafe(o.input) } : {},
    ...o?.instructions ? { instructions: o.instructions } : {},
    ...o?.model ? { model: o.model } : {},
    ...o?.maxOutputTokens ? { maxOutputTokens: o.maxOutputTokens } : {}
  });
  const hole = {
    write: async (name, o) => String(await callHole(base("write", name, o))),
    choose: async (name, options, o) => {
      const answer = await callHole({ ...base("choose", name, o), options: [...options] });
      if (!options.includes(answer))
        throw new HoleAnswerError(
          `Hole "${name}" chose "${String(answer)}", not one of ${options.join(", ")}.`
        );
      return answer;
    },
    judge: async (name, o) => {
      const a = await callHole(base("judge", name, o));
      return { answer: a?.answer === true, reason: typeof a?.reason === "string" ? a.reason : "" };
    },
    extract: async (name, schema, o) => {
      const answer = await callHole({
        ...base("extract", name, o),
        schema: z.toJSONSchema(schema, { unrepresentable: "any" })
      });
      if (mode === "dry-run" && !opts.holes) return {};
      return schema.parse(answer);
    },
    fix: async (name, o) => String(await callHole(base("fix", name, o)))
  };
  let stepCounter = 0;
  const runStep = async (name, fn, external) => {
    const index = stepCounter++;
    const key = `${index}:${name}`;
    if (done.has(key)) {
      const output = done.get(key);
      emit({ t: "step", index, name, status: "ok", durationMs: 0, replayed: true, output });
      return output;
    }
    const parent = stepScope.getStore();
    let approved = parent?.approved ?? false;
    if (external) {
      if (!allows("external")) throw new UndeclaredEffectError("external", `step "${name}"`);
      if ((mode === "live" || mode === "record") && !approved) {
        await confirmExternal(name, "external");
        approved = true;
      }
    }
    emit({ t: "step-start", index, name, external });
    const t0 = performance.now();
    try {
      const out = await stepScope.run({ index, name, approved }, async () => fn());
      emit({
        t: "step",
        index,
        name,
        status: "ok",
        durationMs: performance.now() - t0,
        output: jsonSafe(out)
      });
      return out;
    } catch (err) {
      emit({
        t: "step",
        index,
        name,
        status: "error",
        durationMs: performance.now() - t0,
        error: errText(err)
      });
      throw err;
    }
  };
  const step = ((name, fn) => runStep(name, fn, false));
  step.external = (name, fn) => runStep(name, fn, true);
  const readSh = sh.as("read");
  const git2 = {
    root: async () => (await readSh`git rev-parse --show-toplevel`.quiet()).stdout.trim(),
    head: async () => (await readSh`git rev-parse HEAD`.quiet()).stdout.trim(),
    branch: async () => (await readSh`git rev-parse --abbrev-ref HEAD`.quiet()).stdout.trim(),
    isClean: async () => (await readSh`git status --porcelain`.quiet()).stdout.trim() === "",
    lastTag: async () => {
      const r = await readSh`git describe --tags --abbrev=0`.nothrow().quiet();
      return r.exitCode === 0 ? r.stdout.trim() : null;
    }
  };
  const now = () => new Date(fixedNow ?? Date.now());
  const env = {
    get: (name) => opts.env?.[name] ?? process.env[name],
    cwd,
    invokedFrom: opts.invokedFrom ? resolve(cwd, opts.invokedFrom) : cwd,
    os: process.platform,
    now,
    today: () => localDate(now())
  };
  let parsedParams;
  emit({
    t: "start",
    runId,
    script: def.name,
    mode,
    params: jsonSafe(opts.params ?? {}),
    cwd,
    ...opts.sourceHash ? { sourceHash: opts.sourceHash } : {},
    at: Date.now()
  });
  let status = "ok";
  let error;
  let errorName;
  let returned;
  try {
    if (def.params) {
      const r = def.params.safeParse(opts.params ?? {});
      if (!r.success) throw new TypeError(`Invalid params:
${z.prettifyError(r.error)}`);
      parsedParams = r.data;
    } else {
      parsedParams = opts.params ?? {};
    }
    const ctx = {
      params: parsedParams,
      mode,
      sh,
      ps,
      fs,
      http,
      hole,
      step,
      git: git2,
      env,
      log: (message) => emit({ t: "log", message }),
      abort: (message) => {
        throw new AbortError(message);
      },
      assert: (condition, message) => {
        if (!condition) throw new AssertionFailedError(message);
      },
      call: async (name, params = {}) => {
        if (!opts.call) throw new ReflexError(`call("${name}") needs the rfx CLI to find scripts.`);
        return opts.call(name, params);
      }
    };
    returned = await def.run(ctx);
    if (def.output && mode !== "dry-run") {
      const r = def.output.safeParse(returned);
      if (!r.success)
        throw new AssertionFailedError(
          `The script returned the wrong shape:
${z.prettifyError(r.error)}`
        );
      returned = r.data;
    }
  } catch (err) {
    error = errText(err);
    errorName = err instanceof Error ? err.name : "Error";
    if (err instanceof AbortError) status = "aborted";
    else if (err instanceof ConfirmationRequiredError) status = err.denied ? "aborted" : "held";
    else status = "failed";
  }
  const durationMs = performance.now() - started;
  const end = { t: "end", status, durationMs };
  if (error !== void 0) end.error = error;
  if (errorName !== void 0) end.errorName = errorName;
  emit(end);
  const result = { runId, status, durationMs, steps, ops };
  if (error !== void 0) result.error = error;
  if (errorName !== void 0) result.errorName = errorName;
  if (returned !== void 0) result.returned = jsonSafe(returned);
  if (recorded) result.cassette = recorded;
  return result;
}
function folderSpellings(folder) {
  return folderAliases(folder).flatMap((alias) => {
    const f = alias.replace(/[\\/]+$/, "");
    const fwd = f.replace(/\\/g, "/");
    const out = [f, fwd];
    const drive = /^([A-Za-z]):\//.exec(fwd);
    if (drive) out.push(`/${drive[1].toLowerCase()}${fwd.slice(2)}`);
    return out.filter((s) => s.length > 1).map((s) => s.toLowerCase());
  });
}
function namesConfined(command, folders) {
  if (!folders?.length) return false;
  const c = command.toLowerCase();
  const cf = c.replace(/\\/g, "/");
  return folders.some(
    (f) => folderSpellings(f).some((s) => {
      for (const text of [c, cf]) {
        for (let i = text.indexOf(s); i !== -1; i = text.indexOf(s, i + 1)) {
          const next = text[i + s.length] ?? "";
          if (next === "" || /[\\/"'\s;&|)]/.test(next)) return true;
        }
      }
      return false;
    })
  );
}
var SYSTEM_FOLDER = /^(?:bin|boot|dev|etc|lib|lib64|mnt|opt|private|proc|root|sbin|sys|tmp|usr|var|Library|System|Users|Volumes|Windows)$/i;
function pathsOutside(command, root, shell = "bash") {
  const inside = folderSpellings(root).map((r) => r.replace(/\\/g, "/"));
  const absolute = /^(?:[A-Za-z]:[\\/]|\/|~(?:[\\/]|$)|\$HOME(?:[\\/]|$)|\$env:\w+[\\/])/;
  const out = [];
  for (const { text: a, maybe } of pathArgs(command, shell)) {
    if (!absolute.test(a)) continue;
    const top = /^\/([^/]+)/.exec(a)?.[1];
    if (maybe && top && !SYSTEM_FOLDER.test(top) && !existsSync3(`/${top}`)) continue;
    const p = a.toLowerCase().replace(/\\/g, "/");
    if (/^\/dev\/(?:null|stdout|stderr|stdin|tty)$/.test(p)) continue;
    if (inside.some((r) => p === r || p.startsWith(`${r}/`))) continue;
    out.push(a);
  }
  return out;
}
function gitFiles(dir) {
  const r = spawnSync2("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
    cwd: dir,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024
  });
  if (r.status !== 0) return null;
  return [...new Set(r.stdout.split("\0").filter(Boolean))].sort();
}

// ../verifier/src/verify.ts
var WRITE_OP = /^(?:write|append|prepend|edit|remove|mkdir) /;
function effectTrace(ops) {
  return ops.flatMap((o) => {
    if (o.effect === "read" || o.effect === "pure") return [];
    if (o.kind === "sh") return [`sh ${canonicalCommand(o.detail)}`];
    if (o.kind === "ps") return [`ps ${canonicalPowerShell(o.detail)}`];
    if (o.kind === "fs" && WRITE_OP.test(o.detail)) return [`fs ${o.detail}`];
    if (o.kind === "http" && !/^(?:GET|HEAD|OPTIONS) /.test(o.detail)) return [`http ${o.detail}`];
    return [];
  });
}
function shown(sig) {
  if (!sig.startsWith("sh ")) return sig;
  try {
    const items = JSON.parse(sig.slice(3));
    return `sh ${items.map((i) => i[1].map((c) => (c.w ?? []).join(" ")).join(" | ")).join(" ; ")}`;
  } catch {
    return sig;
  }
}
function compareTraces(expected, actual) {
  const out = [];
  const n = Math.max(expected.length, actual.length);
  for (let i = 0; i < n; i++) {
    if (expected[i] === actual[i]) continue;
    if (expected[i] === void 0) out.push(`extra step: ${shown(actual[i])}`);
    else if (actual[i] === void 0) out.push(`missing step: ${shown(expected[i])}`);
    else
      out.push(`step ${i + 1} differs: expected ${shown(expected[i])}, got ${shown(actual[i])}`);
    if (out.length >= 5) break;
  }
  return out;
}
function extendsTrace(expected, actual) {
  const added = [];
  let i = 0;
  for (const a of actual) {
    if (i < expected.length && a === expected[i]) i++;
    else added.push(a);
  }
  return { missing: expected.slice(i), added };
}
function refsCreatedBy(commands) {
  const out = { tags: [], branches: [] };
  for (const entry of commands) {
    const { command, shell } = typeof entry === "string" ? { command: entry, shell: "bash" } : entry;
    let argvs = [];
    if (shell === "powershell") {
      argvs = parsePowerShell(command)?.items.flatMap(
        (i) => i.commands.map((c) => c.words.map((w) => w.value))
      ) ?? [];
    } else {
      const list = tryParseBash(command);
      argvs = list ? allCommands(list).map(argv) : [];
    }
    for (const a of argvs) {
      if (a[0] !== "git") continue;
      const rest = a.slice(2);
      if (a[1] === "tag" || a[1] === "branch") {
        const name = createdRef(a[1], rest);
        if (name) (a[1] === "tag" ? out.tags : out.branches).push(name);
      }
      const b = rest.findIndex((x) => x === "-b" || x === "-B" || x === "-c" || x === "-C");
      if ((a[1] === "checkout" || a[1] === "switch") && b >= 0 && rest[b + 1])
        out.branches.push(rest[b + 1]);
    }
  }
  return out;
}
var externalRan = (r) => r.ops.filter((o) => (o.effect === "external" || o.effect === "unknown") && o.outcome === "ran").length;
async function verify(input) {
  const t0 = performance.now();
  const created = refsCreatedBy(input.cassette.sh);
  const a = createSandbox(input.root, input.head, created);
  let b = null;
  try {
    b = createSandbox(input.root, input.head, created);
    const ref = await runScript(input.reference, {
      cwd: a.dir,
      mode: "verify",
      cassette: input.cassette,
      confine: [input.root]
    });
    const finish = (status, mismatches2, external2, verified) => {
      const ms = Math.round(performance.now() - t0);
      const head = status === "verified" ? `verified ${verified}/1 episodes` : status === "rejected" ? `rejected (${mismatches2.length} mismatch${mismatches2.length === 1 ? "" : "es"})` : "inconclusive";
      return {
        status,
        episodes: 1,
        verifiedEpisodes: verified,
        externalExecuted: external2,
        durationMs: ms,
        mismatches: mismatches2,
        summary: `${head}, ${external2} external effects executed, ${ms} ms`,
        sandbox: a.kind
      };
    };
    const notRun = (o) => `the run cannot be reproduced in the sandbox: \`${o.detail.slice(0, 120)}\` was replayed from its recording, not run (Reflex cannot tell what it does), so its result is unknown`;
    if (ref.status !== "ok") {
      const cause = ref.ops.find((o) => o.outcome === "replayed" && o.effect === "unknown");
      if (cause) return finish("inconclusive", [notRun(cause)], externalRan(ref), 0);
      return finish(
        "inconclusive",
        [`the recorded steps do not replay from the start commit: ${ref.error ?? ref.status}`],
        externalRan(ref),
        0
      );
    }
    if (input.compare === "outcome") {
      const unreproduced = ref.ops.find(
        (o) => (o.kind === "sh" || o.kind === "ps") && o.outcome === "replayed" && o.effect !== "external"
      );
      if (unreproduced) return finish("inconclusive", [notRun(unreproduced)], externalRan(ref), 0);
    }
    const cand = await runScript(input.candidate, {
      cwd: b.dir,
      mode: "verify",
      cassette: input.cassette,
      params: input.params,
      confine: [input.root]
    });
    const external = externalRan(ref) + externalRan(cand);
    const mismatches = [];
    if (cand.status !== "ok") mismatches.push(`script ${cand.status}: ${cand.error ?? ""}`.trim());
    const files = diffDigests(treeDigest(a.dir), treeDigest(b.dir));
    let added;
    if (input.compare === "extends") {
      const t = extendsTrace(effectTrace(ref.ops), effectTrace(cand.ops));
      mismatches.push(...t.missing.slice(0, 5).map((m) => `no longer does: ${shown(m)}`));
      mismatches.push(...files.filter((f) => !f.endsWith(" unexpected")).map((d) => `file ${d}`));
      added = [
        ...t.added.map(shown),
        ...files.filter((f) => f.endsWith(" unexpected")).map((f) => `file ${f.replace(/ unexpected$/, "")}`)
      ];
    } else if (input.compare === "outcome") {
      const outside = (ops) => effectTrace(ops.filter((o) => o.effect === "external"));
      mismatches.push(...compareTraces(outside(ref.ops), outside(cand.ops)));
      mismatches.push(...files.map((d) => `file ${d}`));
      const ga = gitDigest(a.dir, input.head);
      const gb = gitDigest(b.dir, input.head);
      for (const g of ga) if (!gb.includes(g)) mismatches.push(`git: missing ${g}`);
      for (const g of gb) if (!ga.includes(g)) mismatches.push(`git: unexpected ${g}`);
    } else {
      mismatches.push(...compareTraces(effectTrace(ref.ops), effectTrace(cand.ops)));
      mismatches.push(...files.map((d) => `file ${d}`));
    }
    if (external > 0) mismatches.push(`${external} external effects executed (must be 0)`);
    const v = mismatches.length === 0 ? finish("verified", [], external, 1) : finish("rejected", mismatches, external, 0);
    return added ? { ...v, added } : v;
  } finally {
    a.cleanup();
    b?.cleanup();
  }
}
async function verifyAll(input) {
  const t0 = performance.now();
  const verdicts = [];
  for (const e of input.episodes) {
    verdicts.push(
      await verify({
        candidate: input.candidate,
        reference: e.reference,
        params: e.params,
        cassette: e.cassette,
        root: e.root,
        head: e.head,
        ...e.compare ?? input.compare ? { compare: e.compare ?? input.compare } : {}
      })
    );
  }
  const ok = verdicts.filter((v) => v.status === "verified").length;
  const external = verdicts.reduce((n, v) => n + v.externalExecuted, 0);
  const ms = Math.round(performance.now() - t0);
  const status = ok === verdicts.length ? "verified" : verdicts.some((v) => v.status === "rejected") ? "rejected" : "inconclusive";
  const mismatches = verdicts.flatMap((v, i) => v.mismatches.map((m) => `run ${i + 1}: ${m}`));
  const word = status === "verified" ? "verified" : status;
  return {
    status,
    episodes: verdicts.length,
    verifiedEpisodes: ok,
    externalExecuted: external,
    durationMs: ms,
    mismatches,
    summary: `${word} ${ok}/${verdicts.length} episodes, ${external} external effects executed, ${ms} ms`,
    sandbox: verdicts[0]?.sandbox ?? "copy",
    ...input.compare === "extends" ? { added: [...new Set(verdicts.flatMap((v) => v.added ?? []))] } : {}
  };
}

export {
  ConfirmationRequiredError,
  compileGlob,
  compileGlobs,
  matchesAny,
  findBash,
  parseRunJournal,
  runScript,
  createSandbox,
  treeDigest,
  gitDigest,
  diffDigests,
  effectTrace,
  compareTraces,
  extendsTrace,
  refsCreatedBy,
  verify,
  verifyAll
};
