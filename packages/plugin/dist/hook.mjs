import { createRequire as __reflexCreateRequire } from 'node:module'; const require = __reflexCreateRequire(import.meta.url);

// ../capture/src/hook.ts
import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync as appendFileSync3,
  existsSync as existsSync8,
  mkdirSync as mkdirSync4,
  readFileSync as readFileSync7,
  statSync as statSync5,
  writeFileSync as writeFileSync3
} from "node:fs";
import { delimiter as delimiter2, join as join9, resolve as resolve2 } from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";

// ../core/src/home.ts
import { homedir } from "node:os";
import { join } from "node:path";
var INTERNAL_ENV = "REFLEX_INTERNAL";
function isInternal(env = process.env) {
  const v = env[INTERNAL_ENV];
  return v !== void 0 && v !== "" && v !== "0";
}
function reflexHome(env = process.env) {
  const override = env.REFLEX_HOME;
  return override && override.trim() !== "" ? override : join(homedir(), ".reflex");
}
function homePaths(env = process.env) {
  const root = reflexHome(env);
  return {
    root,
    journal: join(root, "journal"),
    db: join(root, "reflex.db"),
    library: join(root, "library"),
    globalScripts: join(root, "library", "global"),
    cache: join(root, "cache"),
    runs: join(root, "runs"),
    pausedFlag: join(root, "paused"),
    daemon: join(root, "daemon.json")
  };
}
function safeFileName(id) {
  const cleaned = id.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 128);
  return cleaned === "" || cleaned === "." || cleaned === ".." ? "_" : cleaned;
}

// ../core/src/paths.ts
import { existsSync, realpathSync } from "node:fs";
import { dirname, join as join2 } from "node:path";
function findRepoRoot(start) {
  let dir = start;
  for (let i = 0; i < 64; i++) {
    if (existsSync(join2(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return start;
}

// ../router/src/card.ts
import { createHash } from "node:crypto";
import { existsSync as existsSync3, readdirSync as readdirSync2, readFileSync as readFileSync2, statSync as statSync2 } from "node:fs";
import { join as join4 } from "node:path";

// ../core/src/builtins.ts
import { existsSync as existsSync2, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { delimiter, dirname as dirname2, join as join3 } from "node:path";
import { fileURLToPath } from "node:url";
function builtinRoot(env = process.env) {
  if (env.REFLEX_NO_BUILTINS === "1") return null;
  if (env.REFLEX_LIBRARY_DIR)
    return existsSync2(env.REFLEX_LIBRARY_DIR) ? env.REFLEX_LIBRARY_DIR : null;
  for (const rel of ["../library", "../../plugin/library"]) {
    const p = fileURLToPath(new URL(rel, import.meta.url));
    if (existsSync2(p)) return p;
  }
  return null;
}
function settingsFile(env) {
  return join3(reflexHome(env), "builtins.json");
}
function builtinSettings(env = process.env) {
  try {
    const s = JSON.parse(readFileSync(settingsFile(env), "utf8"));
    return {
      off: s.off === true,
      disabled: Array.isArray(s.disabled) ? s.disabled.filter((x) => typeof x === "string") : []
    };
  } catch {
    return { off: false, disabled: [] };
  }
}
function builtinEnabled(name, s) {
  return !s.off && !s.disabled.includes(name);
}
var pathCache = /* @__PURE__ */ new Map();
function onPath(bin, env = process.env) {
  const key = `${bin}\0${env.PATH ?? env.Path ?? ""}`;
  const hit = pathCache.get(key);
  if (hit !== void 0) return hit;
  const dirs = (env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean);
  const exts = process.platform === "win32" ? ["", ...(env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").map((e) => e.toLowerCase())] : [""];
  let found = false;
  outer: for (const d of dirs) {
    for (const e of exts) {
      try {
        if (statSync(join3(d, bin + e)).isFile()) {
          found = true;
          break outer;
        }
      } catch {
      }
    }
  }
  pathCache.set(key, found);
  return found;
}
function unmetRequirements(requires, cwd, env = process.env) {
  if (!requires?.length) return [];
  const root = findRepoRoot(cwd);
  const one = (r) => {
    const [kind, ...rest] = r.split(":");
    const arg = rest.join(":");
    if (kind === "git") return existsSync2(join3(root, ".git"));
    if (kind === "file") {
      if (!arg.includes("*")) return existsSync2(join3(root, arg)) || existsSync2(join3(cwd, arg));
      const re = new RegExp(
        `^${arg.replace(/[.+^${}()[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`,
        "i"
      );
      try {
        return readdirSync(root).some((n) => re.test(n));
      } catch {
        return false;
      }
    }
    if (kind === "bin") return onPath(arg, env);
    return true;
  };
  return requires.filter((r) => !r.split("|").some((alt) => one(alt.trim())));
}

// ../router/src/card.ts
var CARD_FILE = "card.json";
var SCRIPT_FILES = ["script.ts", "script.mts", "script.mjs", "script.js"];
var NAME = /^[a-z0-9][a-z0-9-]*$/;
function sourceHash(text) {
  return createHash("sha256").update(text).digest("hex");
}
function staticDescription(source) {
  const m = /description:\s*(['"`])((?:\\.|(?!\1).)*)\1/s.exec(source);
  return m ? m[2].replace(/\\(.)/g, "$1") : "";
}
function scan(root, scope, out, seen) {
  if (!existsSync3(root)) return;
  for (const name of readdirSync2(root)) {
    if (!NAME.test(name) || seen.has(name)) continue;
    const dir = join4(root, name);
    const file = SCRIPT_FILES.map((f) => join4(dir, f)).find((f) => existsSync3(f));
    if (!file) continue;
    seen.add(name);
    let card = null;
    try {
      card = JSON.parse(readFileSync2(join4(dir, CARD_FILE), "utf8"));
    } catch {
    }
    const st = statSync2(file);
    if (card?.v === 1 && card.sourceSize === st.size && card.sourceMtimeMs === st.mtimeMs) {
      out.cards.push({ ...card, name, scope });
      continue;
    }
    const source = readFileSync2(file);
    const hash = sourceHash(source);
    if (card?.v === 1 && card.sourceHash === hash) {
      out.cards.push({ ...card, name, scope });
      continue;
    }
    out.stale.push(dir);
    out.cards.push({
      v: 1,
      name,
      scope,
      description: staticDescription(source.toString("utf8")),
      effects: card?.effects ?? [],
      params: card?.params ?? [],
      examples: card?.examples ?? [],
      aliases: card?.aliases ?? [],
      sourceHash: hash
    });
  }
}
function readCards(cwd, env = process.env) {
  const out = { cards: [], stale: [] };
  const seen = /* @__PURE__ */ new Set();
  scan(join4(findRepoRoot(cwd), ".reflex", "scripts"), "project", out, seen);
  scan(homePaths(env).globalScripts, "global", out, seen);
  const builtins = builtinRoot(env);
  if (builtins) {
    const settings = builtinSettings(env);
    const before = out.cards.length;
    scan(builtins, "builtin", out, seen);
    out.stale = out.stale.filter((d) => !d.startsWith(builtins));
    out.cards = [
      ...out.cards.slice(0, before),
      ...out.cards.slice(before).filter((c) => builtinEnabled(c.name, settings))
    ];
  }
  out.cards = out.cards.filter((c) => unmetRequirements(c.requires, cwd, env).length === 0);
  return out;
}

// ../core/src/words.ts
var STOP_WORDS = new Set(
  "a an the and or but to of in on at for with from by into it its this that these those my your our me you we us please can could would should will just then now also again do does did make get set use run some all any new one are was were been being have has had there here what which who when where why how about than too very out over each every off yet".split(
    " "
  )
);
var SYNONYMS = {
  upgrade: "update",
  bump: "update",
  increment: "update",
  create: "add",
  make: "add",
  scaffold: "add",
  generate: "add",
  build: "build",
  ship: "push",
  publish: "push",
  summarize: "report",
  summary: "report",
  delete: "remove",
  drop: "remove",
  prune: "remove",
  erase: "remove",
  prettify: "format",
  reformat: "format",
  autoformat: "format",
  autoformatter: "format",
  formatter: "format",
  linter: "lint",
  linting: "lint",
  pipeline: "ci",
  workflow: "ci",
  raise: "open"
};
function canonicalWord(w) {
  const stem = w.length > 4 ? w.replace(/(?:ing|ed|es|s)$/, "") : w;
  return SYNONYMS[w] ?? SYNONYMS[stem] ?? stem;
}
function contentWords(text) {
  const out = [];
  for (const m of text.toLowerCase().matchAll(/[a-z][a-z'-]*/g)) {
    const w = m[0].replace(/'s$/, "").replace(/-+$/, "");
    if (w.length < 3 || STOP_WORDS.has(w)) continue;
    out.push(canonicalWord(w));
  }
  return out;
}

// ../router/src/match.ts
var DEFAULT_MATCH = { run: 0.64, margin: 0.15, candidate: 0.3 };
function rawTokens(text) {
  return text.split(/\s+/).map((t) => t.replace(/^[("'`[]+|[)"'`\],.;:!?]+$/g, "")).filter(Boolean);
}
function valueStrings(params) {
  return Object.values(params).flatMap((v) => Array.isArray(v) ? v : [v]).filter((v) => typeof v === "string" || typeof v === "number").map((v) => String(v).toLowerCase()).filter((v) => v.length > 0);
}
var QUOTED = /"((?:[^"\\]|\\[^"]|\\"(?=[^"]*"))+)"(?=[\s.,;:!?)]|$)|"([^"]+)"|'([^']{2,})'|`([^`]+)`/g;
var VALUE_TOKEN = /^(v?\d+(\.\d+)+([-+][\w.]+)?|-?\d+(\.\d+)?(px|ms|s|kb|mb)?|https?:\/\/\S+|(\.{0,2}\/|~\/)?[\w.-]+([/\\][\w.@-]+)+\/?)$/i;
var NAME_TOKEN = /^(?:[\w-]+\.(?:[a-z]{1,4}\d?|gz|json|yaml|toml|lock)|[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)+|[a-z]+[A-Z][A-Za-z0-9]*|[A-Z][a-z0-9]+[A-Z][A-Za-z0-9]*|[a-z][a-z0-9]*_[a-z0-9_]+)$/;
function intentOf(text) {
  const unquoted = text.replace(QUOTED, " ").replace(/""/g, " ");
  return contentWords(
    rawTokens(unquoted).filter((t) => !VALUE_TOKEN.test(t) && !NAME_TOKEN.test(t) && !t.startsWith("-")).join(" ")
  );
}
function withoutValues(prompt, params) {
  const values = new Set(valueStrings(params));
  return rawTokens(prompt).filter((t) => !values.has(t.toLowerCase())).join(" ");
}
function nameWords(name) {
  return name.split("-").filter((w) => w.length >= 2 && !/^\d+$/.test(w)).map(canonicalWord);
}
function buildDoc(card) {
  const enums = new Set(card.params.filter((p) => p.type === "enum").map((p) => p.name));
  const freeValues = (params) => Object.fromEntries(Object.entries(params).filter(([k]) => !enums.has(k)));
  const named = [
    nameWords(card.name),
    ...card.aliases.map((a) => [...nameWords(a), ...contentWords(a)]),
    ...card.examples.map((e) => intentOf(withoutValues(e.prompt, freeValues(e.params))))
  ].filter((p) => p.length > 0);
  const phrases = [
    nameWords(card.name),
    contentWords(card.description),
    ...named.slice(1)
  ].filter((p) => p.length > 0);
  const words = /* @__PURE__ */ new Map();
  for (const p of phrases) for (const w of p) words.set(w, (words.get(w) ?? 0) + 1);
  for (const p of card.params)
    for (const w of nameWords(p.name)) if (!words.has(w)) words.set(w, 1);
  const values = new Set(
    card.params.flatMap((p) => (p.values ?? []).map((v) => canonicalWord(v.toLowerCase())))
  );
  return {
    card,
    words,
    length: [...words.values()].reduce((a, b) => a + b, 0),
    phrases: phrases.map((p) => new Set(p)),
    named: named.map((p) => new Set(p)),
    values
  };
}
var Index = class {
  docs;
  df = /* @__PURE__ */ new Map();
  avgLength;
  constructor(cards) {
    this.docs = cards.map(buildDoc);
    for (const d of this.docs)
      for (const w of d.words.keys()) this.df.set(w, (this.df.get(w) ?? 0) + 1);
    this.avgLength = this.docs.reduce((a, d) => a + d.length, 0) / Math.max(1, this.docs.length);
  }
  idf(w) {
    const n = this.docs.length;
    const df = this.df.get(w) ?? 0;
    return Math.log(1 + (n + 1) / (df + 0.5));
  }
  bm25(query, d) {
    const k1 = 1.2;
    const b = 0.75;
    let s = 0;
    for (const w of new Set(query)) {
      const tf = d.words.get(w) ?? 0;
      if (!tf) continue;
      s += this.idf(w) * tf * (k1 + 1) / (tf + k1 * (1 - b + b * d.length / this.avgLength));
    }
    return s;
  }
  weight(ws) {
    let s = 0;
    for (const w of ws) s += this.idf(w);
    return s;
  }
  /** Best weighted F1 between the prompt's words and one of the script's phrases. */
  fit(query, d) {
    const q = new Set(query.filter((w) => !d.values.has(w)));
    if (q.size === 0) return 0;
    const qWeight = this.weight(q);
    const explained = this.weight([...q].filter((w) => d.words.has(w)));
    const precision = explained / qWeight;
    let best = 0;
    for (const p of d.phrases) {
      const shared = this.weight([...p].filter((w) => q.has(w)));
      const recall = shared / this.weight(p);
      if (recall + precision === 0) continue;
      best = Math.max(best, 2 * precision * recall / (precision + recall));
    }
    return best;
  }
  /**
   * Phrase-only fit for built-in scripts: the prompt must match one of the script's own names,
   * aliases or example prompts closely (precision against that phrase, not the whole card).
   * Built-in cards describe broad chores in prose, so their whole vocabulary explains too much.
   */
  strictFit(query, d) {
    const q = new Set(query);
    if (q.size === 0) return 0;
    const qWeight = this.weight(q);
    let best = 0;
    for (const p of d.named) {
      const shared = this.weight([...p].filter((w) => q.has(w)));
      if (shared === 0) continue;
      const precision = shared / qWeight;
      const recall = shared / this.weight(p);
      best = Math.max(best, 2 * precision * recall / (precision + recall));
    }
    return best;
  }
  rank(query, strict) {
    const scored = this.docs.map((d) => ({
      card: d.card,
      fit: strict ? this.strictFit(query, d) : this.fit(query, d),
      bm25: this.bm25(query, d)
    }));
    const byFit = [...scored].sort((a, b) => b.fit - a.fit);
    const byBm25 = [...scored].sort((a, b) => b.bm25 - a.bm25);
    const rrf = /* @__PURE__ */ new Map();
    for (const list of [byFit, byBm25])
      list.forEach((c, i) => {
        rrf.set(c, (rrf.get(c) ?? 0) + 1 / (60 + i));
      });
    return scored.filter((c) => c.fit > 0 || c.bm25 > 0).sort((a, b) => rrf.get(b) - rrf.get(a) || b.fit - a.fit);
  }
};
var OWN_CLOSE = 0.55;
var BUILTIN_MATCH = { run: 0.8, margin: 0.15, candidate: 0.4 };
var QUESTION = /^\s*(?:(?:what|who|which)\s+(?:is|are|was|were)\b|(?:explain|describe|teach me|tell me about)\b|how\s+(?:do|does|can|could|should|would)\s+(?:i|you|we|one|it)\b)/i;
var Router = class {
  /** The user's own scripts (project and global): routed exactly as they always were. */
  own;
  /** Scripts that ship with Reflex: a separate index and a stricter match. */
  builtin;
  constructor(cards) {
    this.own = new Index(cards.filter((c) => c.scope !== "builtin"));
    this.builtin = new Index(cards.filter((c) => c.scope === "builtin"));
  }
  get docs() {
    return [...this.own.docs, ...this.builtin.docs];
  }
  /** Exact script name (or alias) at the start of the prompt: `tag-push v2.4.0`. */
  exact(text) {
    const first = rawTokens(text)[0]?.toLowerCase();
    if (!first) return null;
    const rest = text.trim().replace(/^\S+\s*/, "");
    for (const d of this.docs) {
      const names = [d.card.name, ...d.card.aliases.map((a) => a.toLowerCase())];
      if (!names.includes(first)) continue;
      if (d.card.scope === "builtin") {
        const params = new Set(d.card.params.flatMap((p) => nameWords(p.name)));
        if (!intentOf(rest).every((w) => d.values.has(w) || params.has(w))) continue;
      }
      return { card: d.card, rest };
    }
    return null;
  }
  /** Candidates from both collections, best fit first; the user's own first on a tie. */
  rank(text) {
    const query = intentOf(text);
    const own = this.own.rank(query, false);
    const builtin = this.builtin.rank(query, true);
    return [...own, ...builtin].sort(
      (a, b) => b.fit - a.fit || (a.card.scope === "builtin" ? 1 : 0) - (b.card.scope === "builtin" ? 1 : 0)
    );
  }
  route(text, t = DEFAULT_MATCH) {
    const query = intentOf(text);
    const own = this.own.rank(query, false);
    const top = own[0];
    const exact = this.exact(text);
    if (exact && (exact.card.scope !== "builtin" || (top?.fit ?? 0) < t.run))
      return { kind: "run", card: exact.card, fit: 1, exact: true, rest: exact.rest };
    if (top) {
      const bestOther = Math.max(0, ...own.slice(1).map((c) => c.fit));
      if (top.fit >= t.run && top.fit - bestOther >= t.margin)
        return { kind: "run", card: top.card, fit: top.fit, exact: false, rest: text };
    }
    const builtin = this.builtin.rank(query, true);
    const b = builtin[0];
    if (b && !QUESTION.test(text)) {
      const bt = BUILTIN_MATCH;
      const bOther = Math.max(0, ...builtin.slice(1).map((c) => c.fit));
      const ownClose = (top?.fit ?? 0) >= OWN_CLOSE;
      if (b.fit >= bt.run && b.fit - bOther >= bt.margin && !ownClose)
        return { kind: "run", card: b.card, fit: b.fit, exact: false, rest: text };
    }
    const candidates = [
      ...own.filter((c) => c.fit >= t.candidate),
      ...builtin.filter((c) => c.fit >= BUILTIN_MATCH.candidate)
    ].sort(
      (x, y) => y.fit - x.fit || (x.card.scope === "builtin" ? 1 : 0) - (y.card.scope === "builtin" ? 1 : 0)
    ).slice(0, 3);
    return candidates.length ? { kind: "ask", candidates } : { kind: "none" };
  }
};
function unusedValues(text, card, params) {
  const quoted = [];
  const rest = text.replace(QUOTED, (_, e, a, b, c) => {
    quoted.push(e !== void 0 ? e.replace(/\\"/g, '"') : a ?? b ?? c);
    return " ";
  });
  const named = rawTokens(rest).filter(
    (t) => VALUE_TOKEN.test(t) || NAME_TOKEN.test(t) || /^\.[a-z][\w-]*(?:\.[\w-]+)*$/i.test(t)
  );
  const known = [
    ...valueStrings(params),
    ...card.examples.map((e) => e.prompt.toLowerCase()),
    ...card.params.flatMap((p) => p.values ?? [])
  ];
  return [.../* @__PURE__ */ new Set([...named, ...quoted])].filter((v) => {
    const low = v.toLowerCase();
    const bare = low.replace(/^v(?=\d)|(?<=\d)(?:px|ms|s|kb|mb)$/g, "");
    return !known.some(
      (k) => k.includes(low) || k.includes(bare) || k.length > 2 && low.includes(k)
    );
  });
}
function decide(router, text, extract, t = DEFAULT_MATCH) {
  const d = router.route(text, t);
  if (d.kind !== "run" || d.exact) return d;
  const found = extract(d.rest, d.card);
  if (d.card.scope !== "builtin" && found.missing.length === 0 && d.card.examples.length > 0) {
    const values = unusedValues(d.rest, d.card, found.params);
    if (values.length > 0) return { kind: "fixed", card: d.card, values };
  }
  if (d.fit >= SURE && d.card.scope !== "builtin") return d;
  if (found.missing.length === 0) return d;
  return {
    kind: "ask",
    candidates: router.rank(text).filter((c) => c.fit >= t.candidate).slice(0, 3)
  };
}
var SURE = 0.8;

// ../router/src/params.ts
var VERSION = /^v?\d+(\.\d+){1,3}([-+][\w.]+)?$/i;
var NUMBER = /^-?\d+(\.\d+)?(px|ms|s|kb|mb|gb|%)?$/i;
var PATH = /^(\.{0,2}\/|~\/|[a-z]:\\)?[\w.-]+([/\\][\w.@-]+)+\/?$|^[\w-]+\.[a-z0-9]{1,5}$|^[a-z_][\w-]*(\.[a-z_][\w-]*)+$/i;
var URL_RE = /^https?:\/\/\S+$/i;
function shapeOf(v) {
  if (URL_RE.test(v)) return "url";
  if (VERSION.test(v)) return "version";
  if (NUMBER.test(v)) return "number";
  if (PATH.test(v)) return "path";
  return "word";
}
var camel = (s) => s.replace(/[-_]([a-z0-9])/g, (_, ch) => ch.toUpperCase());
function coerce(p, v) {
  if (p.type === "number" && NUMBER.test(v)) return Number.parseFloat(v);
  if (p.type === "boolean") return /^(true|yes|1|on)$/i.test(v);
  if (p.type === "array") return v.split(",").map((s) => s.trim());
  return v;
}
function fits(p, v, example) {
  if (p.type === "number") return NUMBER.test(v);
  if (p.type === "enum") return (p.values ?? []).includes(v.toLowerCase());
  if (typeof example === "string" && shapeOf(example) !== "word") return sameShape(v, example);
  return true;
}
function sameShape(v, example) {
  const folder = (s) => !/[^/\\]\.[^/\\]*$/.test(s);
  return shapeOf(v) === shapeOf(example) && !(folder(example) && !folder(v));
}
function tokensWithQuotes(text) {
  const quoted = [];
  const masked = text.replace(QUOTED, (_, e, a, b, c) => {
    quoted.push(e !== void 0 ? e.replace(/\\"/g, '"') : a ?? b ?? c);
    return ` \0${quoted.length - 1} `;
  });
  const tokens = rawTokens(masked).map(
    (t) => t.startsWith("\0") ? quoted[Number(t.slice(1))] ?? t : t
  );
  return { tokens, quoted };
}
function lcsPairs(a, b) {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--)
    for (let j = n - 1; j >= 0; j--)
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = [];
  for (let i = 0, j = 0; i < m && j < n; ) {
    if (a[i] === b[j]) {
      out.push([i, j]);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  return out;
}
function fromTemplate(tokens, used, example, card, out) {
  const tpl = tokensWithQuotes(example.prompt).tokens;
  const slotOf = /* @__PURE__ */ new Map();
  const exact = (a, b) => a === b;
  const alike = (a, b) => a.toLowerCase() === b.toLowerCase() || NUMBER.test(a) && NUMBER.test(b) && Number.parseFloat(a) === Number.parseFloat(b);
  const open = new Set(card.params.filter((p) => !(p.name in out.params)));
  for (const same of [exact, alike]) {
    for (const p of open) {
      const v = example.params[p.name];
      if (typeof v !== "string" && typeof v !== "number") continue;
      const vt = rawTokens(String(v));
      for (let i = 0; i + vt.length <= tpl.length; i++) {
        if (!vt.every((t, k) => !slotOf.has(i + k) && same(tpl[i + k], t))) continue;
        for (let k = 0; k < vt.length; k++) slotOf.set(i + k, p);
        open.delete(p);
        break;
      }
    }
  }
  if (slotOf.size === 0) return;
  const lower = (xs) => xs.map((x) => x.toLowerCase());
  const tplAnchors = tpl.map((t, i) => slotOf.has(i) ? "" : t.toLowerCase());
  const pairs = lcsPairs(tplAnchors, lower(tokens)).filter(([i]) => !slotOf.has(i));
  const filled = /* @__PURE__ */ new Map();
  for (const [i, p] of slotOf) {
    const before = pairs.filter(([ti]) => ti < i).at(-1);
    const after = pairs.find(([ti]) => ti > i);
    const lo = before ? before[1] + 1 : 0;
    const hi = after ? after[1] : tokens.length;
    if (hi <= lo) continue;
    if (!before && !after) continue;
    const span = [];
    for (let j = lo; j < hi; j++) if (!used.has(j)) span.push(tokens[j]);
    if (span.length === 0) continue;
    if (!filled.has(p)) filled.set(p, []);
    const recorded = example.params[p.name];
    const vt = rawTokens(String(recorded));
    let value;
    if (vt.length > 1) value = span.join(" ");
    else {
      const ok = span.filter((t) => fits(p, t, recorded) && !STOP_WORDS.has(t.toLowerCase()));
      const shaped = typeof recorded === "string" && shapeOf(recorded) !== "word";
      const atEnd = ![...Array(tpl.length - i - 1).keys()].some((k) => !slotOf.has(i + 1 + k));
      const atStart = ![...Array(i).keys()].some((k) => !slotOf.has(k));
      const bounded = before && after || !after && atEnd || !before && atStart;
      if (shaped) value = ok.length === 1 ? ok[0] : void 0;
      else if (ok.length === 1 && bounded) value = ok[0];
      else if (!after && atEnd) value = ok.at(-1);
      else if (!before && atStart) value = ok[0];
    }
    if (value !== void 0 && !filled.get(p).includes(value)) filled.get(p).push(value);
  }
  const taken = /* @__PURE__ */ new Map();
  for (const vals of filled.values()) for (const v of vals) taken.set(v, (taken.get(v) ?? 0) + 1);
  for (const [p, vals] of filled) {
    const v = vals[0];
    if ((taken.get(v) ?? 0) > 1) continue;
    if (vals.length !== 1 || !fits(p, v, example.params[p.name])) continue;
    if (STOP_WORDS.has(v.toLowerCase())) continue;
    out.params[p.name] = coerce(p, v);
    out.sources[p.name] = "template";
    tokens.forEach((t, j) => {
      if (t === v) used.add(j);
    });
  }
}
function extractParams(text, card) {
  const out = { params: {}, sources: {}, missing: [] };
  const { tokens, quoted } = tokensWithQuotes(text);
  const used = /* @__PURE__ */ new Set();
  const byName = /* @__PURE__ */ new Map();
  for (const p of card.params) {
    byName.set(p.name.toLowerCase(), p);
    byName.set(p.name.replace(/([A-Z])/g, "-$1").toLowerCase(), p);
  }
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    let m = /^--?([a-z][\w-]*)(?:=(.*))?$/i.exec(t);
    if (m) {
      const p2 = byName.get(m[1].toLowerCase()) ?? byName.get(camel(m[1]).toLowerCase());
      if (!p2) continue;
      let v = m[2];
      if (v === void 0) {
        const next = tokens[i + 1];
        if (p2.type === "boolean" && (next === void 0 || next.startsWith("-"))) v = "true";
        else if (next !== void 0) {
          v = next;
          used.add(i + 1);
        }
      }
      if (v === void 0) continue;
      used.add(i);
      out.params[p2.name] = coerce(p2, v);
      out.sources[p2.name] = "explicit";
      continue;
    }
    m = /^([a-z][\w-]*)(?:=|:)(.+)$/i.exec(t);
    const p = m ? byName.get(m[1].toLowerCase()) : void 0;
    if (m && p) {
      used.add(i);
      out.params[p.name] = coerce(p, m[2]);
      out.sources[p.name] = "explicit";
    }
  }
  for (const p of card.params) {
    if (p.name in out.params || p.type !== "enum" || !p.values?.length) continue;
    const hits = tokens.map((t, i) => [t.toLowerCase(), i]).filter(([t, i]) => !used.has(i) && p.values.includes(t));
    const distinct = new Set(hits.map(([t]) => t));
    if (distinct.size === 1) {
      out.params[p.name] = hits[0][0];
      out.sources[p.name] = "enum";
      for (const [, i] of hits) used.add(i);
    }
  }
  const stem = (w) => w.toLowerCase().replace(/(?:ing|ed|es|s)$/, "");
  const lower = tokens.map((t) => t.toLowerCase().replace(/[.,!?;:]+$/, ""));
  for (const p of card.params) {
    if (p.name in out.params || p.type !== "boolean") continue;
    const words = p.name.replace(/([a-z])([A-Z])/g, "$1 $2").split(/[\s_-]+/).map(stem).filter(Boolean);
    for (let i = 0; i + words.length <= lower.length; i++) {
      if (used.has(i) || !words.every((w, k) => stem(lower[i + k]) === w)) continue;
      const before = lower.slice(Math.max(0, i - 3), i);
      const negated = before.some(
        (w) => ["not", "no", "don't", "dont", "without", "never", "skip", "nor"].includes(w)
      ) || /^(?:no|non)-/.test(lower[i]);
      out.params[p.name] = !negated;
      out.sources[p.name] = "enum";
      for (let k = 0; k < words.length; k++) used.add(i + k);
      break;
    }
  }
  for (const ex of card.examples) {
    if (card.params.every((p) => p.name in out.params)) break;
    fromTemplate(tokens, used, ex, card, out);
  }
  const recorded = new Set(card.examples.flatMap((e) => Object.values(e.params).map(String)));
  const wording = new Set(
    card.examples.flatMap((e) => tokensWithQuotes(e.prompt).tokens).filter((t) => !recorded.has(t))
  );
  for (const p of card.params) {
    if (p.name in out.params) continue;
    const example = card.examples.map((e) => e.params[p.name]).find((v) => v !== void 0);
    const shape = typeof example === "string" ? shapeOf(example) : p.type === "number" ? "number" : "word";
    if (shape !== "word") {
      const hits = tokens.filter(
        (t, i) => !used.has(i) && !wording.has(t) && (typeof example === "string" ? sameShape(t, example) : shapeOf(t) === shape)
      );
      if (new Set(hits).size === 1) {
        out.params[p.name] = coerce(p, hits[0]);
        out.sources[p.name] = "shape";
        tokens.forEach((t, j) => {
          if (t === hits[0]) used.add(j);
        });
        continue;
      }
    }
    const unusedQuotes = quoted.filter((q) => !Object.values(out.params).includes(q));
    const stringMissing = card.params.filter(
      (x) => !(x.name in out.params) && (x.type === "string" || x.type === "other")
    );
    if (unusedQuotes.length === 1 && stringMissing.length === 1 && stringMissing[0] === p) {
      out.params[p.name] = unusedQuotes[0];
      out.sources[p.name] = "quoted";
    }
  }
  for (const p of card.params) {
    if (p.name in out.params) continue;
    if (p.default !== void 0) {
      out.params[p.name] = p.default;
      out.sources[p.name] = "default";
    } else if (p.required) out.missing.push(p.name);
  }
  return out;
}

// ../capture/src/capture.ts
import { appendFileSync, existsSync as existsSync5, mkdirSync as mkdirSync2, readFileSync as readFileSync4 } from "node:fs";
import { dirname as dirname3, isAbsolute as isAbsolute2, join as join6, relative } from "node:path";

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
  const norm2 = path.replace(/\\/g, "/").replace(/^\.\//, "");
  let matched = false;
  for (const g of globs) {
    if (g.regex.test(norm2)) matched = !g.negated;
  }
  return matched;
}

// ../core/src/hash.ts
import { createHash as createHash2, randomBytes } from "node:crypto";
function sha256(data) {
  return createHash2("sha256").update(data).digest("hex");
}
function shortHash(data, n = 8) {
  return sha256(data).slice(0, n);
}

// ../core/src/journal.ts
var HOOK_EVENTS = [
  "session-start",
  "user-prompt-submit",
  "post-tool-use",
  "post-tool-use-failure",
  "stop",
  "session-end"
];
var JOURNAL_VERSION = 1;

// ../core/src/redact.ts
import { basename } from "node:path";
var SECRET_NAME = String.raw`[A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?|AUTH)(?:_?\d+)?`;
var QUOTED_KEY = "password|passwd|secret|client[_-]?secret|token|access[_-]?token|auth[_-]?token|refresh[_-]?token|api[_-]?key|access[_-]?key|secret[_-]?key|private[_-]?key";
var RULES = [
  {
    id: "private_key",
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    group: 0
  },
  { id: "anthropic_key", re: /\bsk-ant-[a-z]{2,8}\d{2}-[A-Za-z0-9_-]{20,}/g, group: 0 },
  { id: "openai_key", re: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{32,}/g, group: 0 },
  { id: "github_token", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b/g, group: 0 },
  { id: "github_token", re: /\bgithub_pat_[A-Za-z0-9_]{50,}\b/g, group: 0 },
  { id: "aws_access_key", re: /\b(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}\b/g, group: 0 },
  {
    id: "aws_secret_key",
    re: /(aws_secret_access_key|aws_secret_key|secretaccesskey)(["']?\s*[:=]\s*["']?)([A-Za-z0-9/+=]{40})/gi,
    group: 3
  },
  { id: "stripe_key", re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g, group: 0 },
  { id: "stripe_webhook_secret", re: /\bwhsec_[A-Za-z0-9]{24,}\b/g, group: 0 },
  { id: "slack_token", re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g, group: 0 },
  {
    id: "slack_webhook",
    re: /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9]+\/[A-Za-z0-9]+\/[A-Za-z0-9]+/g,
    group: 0
  },
  { id: "google_api_key", re: /\bAIza[0-9A-Za-z_-]{35}\b/g, group: 0 },
  { id: "google_oauth_token", re: /\bya29\.[0-9A-Za-z_-]{20,}/g, group: 0 },
  { id: "google_client_secret", re: /\bGOCSPX-[0-9A-Za-z_-]{20,}/g, group: 0 },
  { id: "gitlab_token", re: /\bgl(?:pat|dt|rt|cbt|ptt)-[A-Za-z0-9_-]{20,}/g, group: 0 },
  { id: "huggingface_token", re: /\bhf_[A-Za-z0-9]{30,}\b/g, group: 0 },
  { id: "digitalocean_token", re: /\bdo[opr]_v1_[a-f0-9]{64}\b/g, group: 0 },
  { id: "sendgrid_key", re: /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{32,}/g, group: 0 },
  { id: "npm_token", re: /\bnpm_[A-Za-z0-9]{36}\b/g, group: 0 },
  {
    id: "jwt",
    re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
    group: 0
  },
  {
    id: "auth_header",
    re: /\b((?:proxy-)?authorization)(["']?\s*[:=]\s*["']?)((?:Bearer|Basic|Token|token|Digest)\s+)([A-Za-z0-9._~+/=-]{8,})/gi,
    group: 4
  },
  { id: "bearer_token", re: /\b(Bearer\s+)([A-Za-z0-9._~+/-]{16,}=*)/g, group: 2 },
  {
    id: "url_password",
    re: /\b([a-z][a-z0-9+.-]*:\/\/)([^\s:/@'"]+):([^\s@/'"]{3,})@/gi,
    group: 3
  },
  {
    id: "env_assignment",
    re: new RegExp(
      String.raw`(?<![A-Za-z0-9_])(${SECRET_NAME})(\s*[:=]\s*)(["']?)([^\s"'\`;&|$<>][^\s"'\`;&|]{3,})\3`,
      "g"
    ),
    group: 4
  },
  {
    id: "quoted_secret",
    re: new RegExp(
      String.raw`(?<![A-Za-z0-9_])(["']?)(${QUOTED_KEY})\1(\s*[:=]\s*)(["'])([^"'\n]{4,})\4`,
      "gi"
    ),
    group: 5
  },
  {
    // `--password hunter2`, `--api-key=abc`: the value of a secret-named flag.
    id: "flag_secret",
    re: new RegExp(
      String.raw`(?<![\w-])(--(?:[a-z]+-)?(?:${QUOTED_KEY}))(=|\s+)(["']?)([^\s"'\`;&|$<>-][^\s"'\`;&|]{3,})\3`,
      "gi"
    ),
    group: 4
  },
  {
    // `curl -u name:password`.
    id: "basic_auth",
    re: /\b(curl\b[^\n|;&]*?\s(?:-u|--user)[= ]?\s*["']?)([^\s:"'$]+):([^\s"'$]{3,})/g,
    group: 3
  },
  {
    // A YAML or config line that is only `password: value`. Types (`password: string`) are code.
    id: "config_secret",
    re: new RegExp(
      String.raw`^([ \t]*(?:- )?)(${QUOTED_KEY})(:[ \t]+)(?!(?:string|number|boolean|any|unknown|null|undefined|true|false|none|required|optional)\b)([^\s"'\`$<>{}()[\],;]{6,})[ \t]*$`,
      "gim"
    ),
    group: 4
  }
];
var PLACEHOLDER = /<secret:[a-z_]+:[0-9a-f]{8}>/;
var STRUCTURAL_KEY = /^(?:password|passwd|secret|token|api[_-]?key|apikey|access[_-]?token|accesstoken|refresh[_-]?token|client[_-]?secret|private[_-]?key|[a-z0-9_]*_(?:token|secret|password|api_key|access_key))$/i;
var ENV_SECRET_NAME = /(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH)/i;
var ENV_FILE = /^\.env(?:\..+)?$/;
var ENV_FILE_TEMPLATE = /\.(?:example|sample|template|dist|defaults)$/;
function shannonEntropy(s) {
  if (s.length === 0) return 0;
  const counts = /* @__PURE__ */ new Map();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const c of counts.values()) {
    const p = c / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}
function placeholder(kind, secret) {
  return `<secret:${kind}:${shortHash(secret)}>`;
}
function looksLikeSecretToken(tok, before) {
  if (PLACEHOLDER.test(tok)) return false;
  if (/^[0-9a-f]+$/i.test(tok)) return false;
  if (/^sha(?:1|256|384|512)-/i.test(tok)) return false;
  if (/sha(?:1|256|384|512)-$|sha(?:1|256|512):$/i.test(before)) return false;
  if (/data:[^\s]*$/.test(before)) return false;
  if ((tok.match(/\//g) ?? []).length > 2) return false;
  if (tok.includes("--") || tok.startsWith("-")) return false;
  if (!(/[a-z]/.test(tok) && /[A-Z]/.test(tok) && /[0-9]/.test(tok))) return false;
  return shannonEntropy(tok) >= 4.6;
}
var Redactor = class {
  /** Number of secrets replaced so far. */
  count = 0;
  envSecrets;
  constructor(opts = {}) {
    const env = opts.env ?? {};
    this.envSecrets = Object.entries(env).filter(([name, value]) => {
      if (!value || value.length < 8 || !ENV_SECRET_NAME.test(name)) return false;
      if (/^(?:[A-Za-z]:)?[\\/]/.test(value) || /^(?:true|false|\d+)$/i.test(value)) return false;
      return true;
    }).map(([name, value]) => ({ name: name.toLowerCase(), value })).sort((a, b) => b.value.length - a.value.length);
  }
  /** Redact secrets inside free text. `filePath` enables `.env`-file handling. */
  redactString(input, filePath) {
    let s = input;
    for (const { name, value } of this.envSecrets) {
      if (s.includes(value)) {
        const parts = s.split(value);
        this.count += parts.length - 1;
        s = parts.join(placeholder(`env_${name}`.replace(/[^a-z_]/g, "_").slice(0, 40), value));
      }
    }
    if (filePath && isEnvFile(filePath)) s = this.redactEnvFile(s);
    for (const rule of RULES) {
      rule.re.lastIndex = 0;
      s = s.replace(rule.re, (...m) => {
        const whole = m[0];
        const secret = (rule.group === 0 ? whole : m[rule.group]) ?? "";
        if (secret === "" || PLACEHOLDER.test(secret)) return whole;
        this.count++;
        if (rule.group === 0) return placeholder(rule.id, secret);
        const idx = whole.lastIndexOf(secret);
        return whole.slice(0, idx) + placeholder(rule.id, secret) + whole.slice(idx + secret.length);
      });
    }
    s = s.replace(/[A-Za-z0-9+/_=-]{40,}/g, (tok, offset, all) => {
      const prev = offset > 0 ? all[offset - 1] : "";
      if (/[A-Za-z0-9]/.test(prev)) return tok;
      const before = all.slice(Math.max(0, offset - 12), offset);
      if (!looksLikeSecretToken(tok, before)) return tok;
      this.count++;
      return placeholder("high_entropy", tok);
    });
    return s;
  }
  redactEnvFile(s) {
    return s.replace(
      /^(\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=\s*)(["']?)(.+?)\2\s*$/gm,
      (whole, lhs, q, value) => {
        if (value.trim() === "" || PLACEHOLDER.test(value)) return whole;
        this.count++;
        return `${lhs}${q}${placeholder("env_file_value", value)}${q}`;
      }
    );
  }
  /** Deep-redact any JSON-like value. Values under secret-named keys are always redacted. */
  redactValue(value, filePath) {
    if (typeof value === "string") return this.redactString(value, filePath);
    if (Array.isArray(value)) return value.map((v) => this.redactValue(v, filePath));
    if (value !== null && typeof value === "object") {
      const obj = value;
      const path = filePath ?? pickPath(obj);
      const out = {};
      for (const [k, v] of Object.entries(obj)) {
        if (typeof v === "string" && v !== "" && STRUCTURAL_KEY.test(k) && !PLACEHOLDER.test(v)) {
          this.count++;
          out[k] = placeholder("field_secret", v);
        } else {
          out[k] = this.redactValue(v, path);
        }
      }
      return out;
    }
    return value;
  }
};
function pickPath(obj) {
  for (const k of ["file_path", "filePath", "path", "notebook_path"]) {
    const v = obj[k];
    if (typeof v === "string") return v;
  }
  return void 0;
}
function isEnvFile(filePath) {
  const base = basename(filePath.replace(/\\/g, "/"));
  return ENV_FILE.test(base) && !ENV_FILE_TEMPLATE.test(base);
}

// ../capture/src/context.ts
import { existsSync as existsSync4, readFileSync as readFileSync3, statSync as statSync3 } from "node:fs";
import { isAbsolute, join as join5, resolve } from "node:path";
var CONTEXT_FILE = ".reflex/out/context.json";
var MAX_CHARS = 3e3;
var MAX_AGE_MS = 24 * 36e5;
function readText(path) {
  try {
    return readFileSync3(path, "utf8");
  } catch {
    return null;
  }
}
function gitDir(root) {
  const dotGit = join5(root, ".git");
  try {
    if (statSync3(dotGit).isDirectory()) return dotGit;
  } catch {
    return null;
  }
  const m = /^gitdir:\s*(.+)$/m.exec(readText(dotGit) ?? "");
  if (!m) return null;
  const p = m[1].trim();
  return isAbsolute(p) ? p : resolve(root, p);
}
function readHead(root) {
  const dir = gitDir(root);
  if (!dir) return { sha: null, branch: null };
  const head = (readText(join5(dir, "HEAD")) ?? "").trim();
  const ref = /^ref:\s*(\S+)$/.exec(head)?.[1];
  if (!ref) return { sha: /^[0-9a-f]{40,64}$/.test(head) ? head : null, branch: null };
  const branch = ref.replace(/^refs\/heads\//, "");
  const common = (readText(join5(dir, "commondir")) ?? "").trim();
  const dirs = [dir, ...common ? [isAbsolute(common) ? common : resolve(dir, common)] : []];
  for (const d of dirs) {
    const loose = (readText(join5(d, ref)) ?? "").trim();
    if (/^[0-9a-f]{40,64}$/.test(loose)) return { sha: loose, branch };
  }
  for (const d of dirs) {
    for (const line of (readText(join5(d, "packed-refs")) ?? "").split("\n")) {
      const [sha, name] = line.trim().split(" ");
      if (name === ref && sha && /^[0-9a-f]{40,64}$/.test(sha)) return { sha, branch };
    }
  }
  return { sha: null, branch };
}
function sessionContext(payload, opts = {}) {
  const env = opts.env ?? process.env;
  if (env.REFLEX_CONTEXT === "off" || payload.source === "resume") return null;
  const cwd = typeof payload.cwd === "string" ? payload.cwd : process.cwd();
  const root = findRepoRoot(cwd);
  const raw = readText(join5(root, CONTEXT_FILE));
  if (!raw) return null;
  let saved;
  try {
    saved = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof saved.summary !== "string" || !saved.summary.trim()) return null;
  const now = opts.now ?? Date.now();
  const at = typeof saved.at === "string" ? Date.parse(saved.at) : Number.NaN;
  const head = readHead(root);
  const moved = typeof saved.head === "string" && head.sha !== null && head.sha !== saved.head;
  const old = Number.isNaN(at) || now - at > MAX_AGE_MS;
  const lines = [saved.summary.trim()];
  if (head.branch)
    lines.push(`- Current branch: ${head.branch}${head.sha ? ` at ${head.sha.slice(0, 7)}` : ""}.`);
  if (moved)
    lines.push(
      "- The repository has new commits since this snapshot; a fresh one is being written to .reflex/out/context.md."
    );
  let text = lines.join("\n");
  if (text.length > MAX_CHARS) text = `${text.slice(0, MAX_CHARS - 1)}\u2026`;
  return { text, stale: moved || old, root };
}
function refreshedWithin(root, ms, now = Date.now()) {
  try {
    return now - statSync3(join5(root, ".reflex/out/context.refresh")).mtimeMs < ms;
  } catch {
    return false;
  }
}
function refreshScripts(root) {
  return ["context", ...existsSync4(join5(root, ".reflex/out/repo-map.md")) ? ["repo-map"] : []];
}

// ../capture/src/capture.ts
var DEFAULT_MAX_TEXT = 16 * 1024;
var HEAD = 4 * 1024;
var TAIL = 2 * 1024;
function isHookEvent(x) {
  return HOOK_EVENTS.includes(x);
}
function truncate(s, max) {
  if (s.length <= max) return s;
  return {
    truncated: true,
    sha256: sha256(s),
    bytes: Buffer.byteLength(s),
    head: s.slice(0, HEAD),
    tail: s.slice(-TAIL)
  };
}
function limitSize(value, max = DEFAULT_MAX_TEXT) {
  if (typeof value === "string") return truncate(value, max);
  if (Array.isArray(value)) return value.map((v) => limitSize(v, max));
  if (value !== null && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = limitSize(v, max);
    return out;
  }
  return value;
}
function loadIgnore(cwd) {
  let dir = cwd;
  for (let depth = 0; depth < 32; depth++) {
    const file = join6(dir, ".reflexignore");
    if (existsSync5(file)) {
      const lines = readFileSync4(file, "utf8").split(/\r?\n/);
      const all = lines.some((l) => ["*", "/", "**", "/*", "/**"].includes(l.trim()));
      const globs = compileGlobs(lines);
      const root = dir;
      return {
        root,
        all,
        match: (p) => {
          const rel = relative(root, isAbsolute2(p) ? p : join6(cwd, p));
          if (rel.startsWith("..")) return false;
          return matchesAny(rel.replace(/\\/g, "/"), globs);
        }
      };
    }
    if (existsSync5(join6(dir, ".git"))) return null;
    const parent = dirname3(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}
function pathsIn(input) {
  const out = [];
  for (const k of ["file_path", "path", "notebook_path"]) {
    const v = input[k];
    if (typeof v === "string") out.push(v);
  }
  const cmd = input.command;
  if (typeof cmd === "string") {
    for (const tok of cmd.split(/[\s"'=]+/)) if (/[\\/.]/.test(tok)) out.push(tok);
  }
  return out;
}
function readGitHead(cwd) {
  let dir = cwd;
  for (let i = 0; i < 32; i++) {
    if (existsSync5(join6(dir, ".git"))) return readHead(dir).sha;
    const parent = dirname3(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}
function str(v) {
  return typeof v === "string" ? v : void 0;
}
function eventData(event, p, head) {
  switch (event) {
    case "session-start":
      return {
        source: str(p.source),
        model: p.model,
        gitHead: head(),
        transcriptPath: str(p.transcript_path)
      };
    case "user-prompt-submit":
      return { prompt: str(p.prompt) ?? "", gitHead: head() };
    case "post-tool-use":
      return {
        tool: str(p.tool_name) ?? "unknown",
        toolUseId: str(p.tool_use_id),
        input: p.tool_input ?? {},
        response: p.tool_response ?? null,
        durationMs: typeof p.duration_ms === "number" ? p.duration_ms : void 0
      };
    case "post-tool-use-failure":
      return {
        tool: str(p.tool_name) ?? "unknown",
        toolUseId: str(p.tool_use_id),
        input: p.tool_input ?? {},
        error: p.error ?? p.tool_response ?? null,
        interrupted: p.is_interrupt === true ? true : void 0
      };
    case "stop":
      return {
        lastAssistantMessage: str(p.last_assistant_message),
        stopHookActive: p.stop_hook_active === true
      };
    case "session-end":
      return { reason: str(p.reason) };
  }
}
function capture(eventArg, raw, opts = {}) {
  const env = opts.env ?? process.env;
  if (isInternal(env)) return { status: "skipped", reason: "internal" };
  if (!isHookEvent(eventArg)) return { status: "skipped", reason: "unknown-event" };
  const paths = homePaths(env);
  if (existsSync5(paths.pausedFlag)) return { status: "skipped", reason: "paused" };
  let payload;
  try {
    const parsed = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error("not an object");
    payload = parsed;
  } catch {
    return { status: "skipped", reason: "bad-input" };
  }
  const session = str(payload.session_id) ?? "unknown-session";
  const cwd = str(payload.cwd) ?? process.cwd();
  const ignore = loadIgnore(cwd);
  if (ignore?.all) return { status: "skipped", reason: "ignored-repo" };
  let data = eventData(
    eventArg,
    payload,
    () => opts.gitHead !== void 0 ? opts.gitHead : readGitHead(cwd)
  );
  const input = data.input;
  if (ignore && input && typeof input === "object" && pathsIn(input).some(ignore.match)) {
    data = { tool: data.tool, toolUseId: data.toolUseId, ignored: true };
  }
  const redactor = new Redactor({ env });
  const filePath = input && typeof input === "object" ? str(input.file_path) : void 0;
  const redacted = redactor.redactValue(data, filePath);
  const limited = limitSize(redacted, opts.maxText);
  if (redactor.count > 0) limited.redactions = redactor.count;
  const line = {
    v: JOURNAL_VERSION,
    ts: opts.now ?? Date.now(),
    event: eventArg,
    session,
    cwd,
    data: limited
  };
  const file = join6(paths.journal, `${safeFileName(session)}.jsonl`);
  const text = `${JSON.stringify(line)}
`;
  try {
    appendFileSync(file, text);
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
    mkdirSync2(paths.journal, { recursive: true });
    appendFileSync(file, text);
  }
  return { status: "written", file, line };
}

// ../capture/src/notify.ts
import { appendFileSync as appendFileSync2, existsSync as existsSync6, readFileSync as readFileSync5, realpathSync as realpathSync2, statSync as statSync4 } from "node:fs";
import { basename as basename2, dirname as dirname4, join as join7 } from "node:path";
function suggestionPaths(env = process.env) {
  const root = homePaths(env).root;
  return { file: join7(root, "suggestions.json"), shown: join7(root, "suggestions-shown.log") };
}
function readSuggestionFile(env = process.env) {
  try {
    return JSON.parse(readFileSync5(suggestionPaths(env).file, "utf8"));
  } catch {
    return { updatedAt: 0, items: [] };
  }
}
function shownIds(env = process.env) {
  const p = suggestionPaths(env).shown;
  if (!existsSync6(p)) return /* @__PURE__ */ new Set();
  return new Set(readFileSync5(p, "utf8").split(/\r?\n/).filter(Boolean));
}
var norm = (p) => {
  let real = p;
  for (let head = p, tail = ""; ; ) {
    try {
      real = join7(realpathSync2.native(head), tail);
      break;
    } catch {
      const up = dirname4(head);
      if (up === head) break;
      tail = join7(basename2(head), tail);
      head = up;
    }
  }
  const s = real.replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? s.toLowerCase() : s;
};
function pendingSuggestion(cwd, env = process.env) {
  const shown = shownIds(env);
  const here = norm(cwd);
  for (const item of readSuggestionFile(env).items) {
    if (shown.has(item.id)) continue;
    const root = item.root === "*" ? "*" : norm(item.root);
    if (root === "*" || here === root || here.startsWith(`${root}/`)) return item;
  }
  return null;
}
function markShown(id, env = process.env) {
  appendFileSync2(suggestionPaths(env).shown, `${id}
`);
}
function suggestionLine(item) {
  const intent = item.intent.length > 60 ? `${item.intent.slice(0, 59)}\u2026` : item.intent;
  return `Reflex: you've done "${intent}" ${item.count} times. Save it as a script: rfx accept ${item.id} (or rfx dismiss ${item.id})`;
}
function refreshedRecently(ms, env = process.env) {
  try {
    return Date.now() - statSync4(suggestionPaths(env).file).mtimeMs < ms;
  } catch {
    return false;
  }
}
function pendingHeld(cwd, env = process.env) {
  const file = join7(homePaths(env).root, "held.jsonl");
  if (!existsSync6(file)) return [];
  const shown = shownIds(env);
  const here = norm(cwd);
  const out = [];
  for (const line of readFileSync5(file, "utf8").split(/\r?\n/)) {
    if (!line) continue;
    try {
      const h = JSON.parse(line);
      const root = norm(h.root);
      if (shown.has(h.runId) || Date.now() - h.at > 864e5) continue;
      if (here === root || here.startsWith(`${root}/`)) out.push(h);
    } catch {
    }
  }
  return out;
}
function heldLine(h) {
  return `Reflex: ${h.script} (from ${h.event}) is waiting to ${h.preview}. Finish it: rfx resume ${h.runId} --yes`;
}
function hasStopTrigger(root) {
  const file = join7(root, ".reflex", "triggers.json");
  if (!existsSync6(file)) return false;
  try {
    const t = JSON.parse(readFileSync5(file, "utf8"));
    return (t.triggers ?? []).some((x) => x.event === "claude:stop");
  } catch {
    return false;
  }
}

// ../capture/src/offer.ts
import { existsSync as existsSync7, mkdirSync as mkdirSync3, readdirSync as readdirSync3, readFileSync as readFileSync6, writeFileSync as writeFileSync2 } from "node:fs";
import { join as join8 } from "node:path";
var OFFER_IMPORT = true;
var MAX_SHOWN = 3;
var FRESH_SESSIONS = 3;
var stateFile = (env) => join8(homePaths(env).root, "import-offer.json");
function readState(env) {
  try {
    const s = JSON.parse(readFileSync6(stateFile(env), "utf8"));
    return { shown: Number(s.shown) || 0, ...s.answer ? { answer: s.answer } : {} };
  } catch {
    return null;
  }
}
function writeState(state, env) {
  mkdirSync3(homePaths(env).root, { recursive: true });
  writeFileSync2(stateFile(env), `${JSON.stringify(state)}
`);
}
function answerImportOffer(answer, env = process.env) {
  writeState({ shown: readState(env)?.shown ?? 0, answer }, env);
}
function importOffer(env = process.env) {
  if (!OFFER_IMPORT || env.REFLEX_IMPORT_OFFER === "off") return null;
  const paths = homePaths(env);
  if (existsSync7(paths.pausedFlag)) return null;
  const state = readState(env);
  if (state?.answer) return null;
  if (!state && existsSync7(paths.journal) && readdirSync3(paths.journal).length > FRESH_SESSIONS) {
    answerImportOffer("in-use", env);
    return null;
  }
  return "Reflex can look through your last 30 days of Claude Code sessions for tasks you repeat. It stays on this machine and calls no model.\nType `rfx import` to start, or `rfx import --never` to not be asked again.";
}
function sessionOffer(payload, env = process.env) {
  if (payload.source !== "startup" || env.CLAUDE_CODE_ENTRYPOINT?.startsWith("sdk")) return null;
  const text = importOffer(env);
  const shown = readState(env)?.shown ?? 0;
  if (!text || shown >= MAX_SHOWN) return null;
  writeState({ shown: shown + 1 }, env);
  return text;
}

// ../capture/src/hook.ts
var started = performance.now();
function readStdin() {
  try {
    return readFileSync7(0, "utf8");
  } catch {
    return "";
  }
}
function refreshInBackground() {
  if (process.env.REFLEX_NO_BACKGROUND === "1" || refreshedRecently(6e4)) return;
  const rfx = fileURLToPath2(new URL("./rfx.mjs", import.meta.url));
  if (!existsSync8(rfx)) return;
  const child = spawn(process.execPath, [rfx, "suggest", "--refresh", "--quiet"], {
    detached: true,
    stdio: "ignore",
    windowsHide: true
  });
  child.unref();
}
function notify(raw) {
  let cwd = process.cwd();
  try {
    const p = JSON.parse(raw);
    if (typeof p.cwd === "string") cwd = p.cwd;
  } catch {
    return;
  }
  const lines = [];
  for (const h of pendingHeld(cwd)) {
    markShown(h.runId);
    lines.push(heldLine(h));
  }
  const item = pendingSuggestion(cwd);
  if (item) {
    markShown(item.id);
    lines.push(suggestionLine(item));
  }
  if (lines.length) process.stdout.write(JSON.stringify({ systemMessage: lines.join("\n") }));
}
function stopTriggers(raw) {
  if (process.env.REFLEX_NO_BACKGROUND === "1") return;
  let cwd = "";
  try {
    const p = JSON.parse(raw);
    if (typeof p.cwd === "string") cwd = p.cwd;
  } catch {
    return;
  }
  if (!cwd) return;
  const root = findRepoRoot(cwd);
  if (!hasStopTrigger(root)) return;
  const rfx = fileURLToPath2(new URL("./rfx.mjs", import.meta.url));
  if (!existsSync8(rfx)) return;
  spawn(process.execPath, [rfx, "trigger", "claude:stop"], {
    cwd: root,
    detached: true,
    stdio: "ignore",
    windowsHide: true
  }).unref();
}
var RFX = () => fileURLToPath2(new URL("./rfx.mjs", import.meta.url));
function payloadOf(raw) {
  try {
    const p = JSON.parse(raw);
    return p && typeof p === "object" && !Array.isArray(p) ? p : null;
  } catch {
    return null;
  }
}
function route(text, p, event) {
  const cwd = typeof p.cwd === "string" ? p.cwd : process.cwd();
  const session = typeof p.session_id === "string" ? p.session_id : "unknown-session";
  const r = spawnSync(
    process.execPath,
    [RFX(), "prompt", "--session", session, "--", text || "help"],
    {
      cwd,
      encoding: "utf8",
      windowsHide: true,
      // Under the hook's 30 s timeout; long runs keep going in the background.
      timeout: 27e3,
      env: { ...process.env, NO_COLOR: "1", REFLEX_NO_TIPS: "1" }
    }
  );
  const out = `${r.stdout ?? ""}`.trim() || `${r.stderr ?? ""}`.trim() || "Reflex did not answer in time; `rfx runs` shows what ran.";
  const free = !/^(?:accept|save)\b/i.test(text.trim());
  const reason = `Reflex${free ? " (no tokens used)" : ""}
${out}`;
  const hookSpecificOutput = { hookEventName: event };
  if (event === "UserPromptSubmit") hookSpecificOutput.suppressOriginalPrompt = true;
  process.stdout.write(JSON.stringify({ decision: "block", reason, hookSpecificOutput }));
}
function indexInBackground() {
  const stamp = join9(homePaths().root, "index.stamp");
  try {
    if (Date.now() - statSync5(stamp).mtimeMs < 6e4) return;
  } catch {
  }
  if (process.env.REFLEX_NO_BACKGROUND === "1" || !existsSync8(RFX())) return;
  try {
    mkdirSync4(homePaths().root, { recursive: true });
    writeFileSync3(stamp, "");
  } catch {
  }
  spawn(process.execPath, [RFX(), "index", "--quiet"], {
    detached: true,
    stdio: "ignore",
    windowsHide: true
  }).unref();
}
function rfxCommand() {
  const bin = join9(homePaths().root, "bin");
  const launcher = join9(bin, "rfx.mjs");
  if (!existsSync8(launcher)) return `node "${RFX().replace(/\\/g, "/")}"`;
  const path = (process.env.PATH ?? process.env.Path ?? "").split(delimiter2);
  return path.some((d) => d && resolve2(d) === resolve2(bin)) ? "rfx" : `node "${launcher.replace(/\\/g, "/")}"`;
}
var quote = (v) => /^[\w./:@=+-]+$/.test(v) ? v : JSON.stringify(v);
function nudge(prompt, p) {
  if (process.env.REFLEX_NUDGE === "off") return;
  const cwd = typeof p.cwd === "string" ? p.cwd : process.cwd();
  const { cards, stale } = readCards(cwd);
  if (stale.length) indexInBackground();
  if (cards.length === 0) return;
  const d = decide(new Router(cards), prompt, extractParams);
  if (d.kind !== "run" || d.exact) return;
  const e = extractParams(d.rest, d.card);
  if (e.missing.length) return;
  const args = Object.entries(e.params).filter(([k]) => e.sources[k] !== "default").flatMap(([k, v]) => [`--${k}`, quote(Array.isArray(v) ? v.join(",") : String(v))]);
  const command = [rfxCommand(), "run", d.card.name, ...args].join(" ");
  const additionalContext = `Reflex: the verified script "${d.card.name}" does this task. Run \`${command}\` with your shell tool instead of doing the steps by hand; if it fails, do the task normally.`;
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext }
    })
  );
}
function startContext(raw) {
  const p = payloadOf(raw);
  if (!p) return;
  const c = sessionContext(p);
  const offer = sessionOffer(p);
  if (c || offer)
    process.stdout.write(
      JSON.stringify({
        ...offer ? { systemMessage: offer } : {},
        ...c ? { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: c.text } } : {}
      })
    );
  if (!c) return;
  if (!c.stale || process.env.REFLEX_NO_BACKGROUND === "1" || !existsSync8(RFX())) return;
  if (refreshedWithin(c.root, 5 * 6e4)) return;
  try {
    writeFileSync3(join9(c.root, ".reflex/out/context.refresh"), "");
  } catch {
  }
  for (const name of refreshScripts(c.root))
    spawn(process.execPath, [RFX(), "run", name, "--no-heal"], {
      cwd: c.root,
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: { ...process.env, NO_COLOR: "1", REFLEX_NO_TIPS: "1" }
    }).unref();
}
var PREFIX = /^\s*rfx(?:\s+|$)/i;
function main() {
  if (isInternal()) return;
  const event = process.argv[2] ?? "";
  try {
    if (event === "notify") {
      notify(readStdin());
      return;
    }
    const raw = readStdin();
    if (event === "session-context") {
      startContext(raw);
      return;
    }
    if (event === "user-prompt-expansion") {
      const p = payloadOf(raw);
      const name = typeof p?.command_name === "string" ? p.command_name : "";
      if (p && /^(reflex:)?run$/.test(name))
        route(typeof p.command_args === "string" ? p.command_args : "", p, "UserPromptExpansion");
      return;
    }
    const r = capture(event, raw);
    if (event === "user-prompt-submit" && process.env.REFLEX_ROUTER !== "off") {
      const p = payloadOf(raw);
      const prompt = typeof p?.prompt === "string" ? p.prompt : "";
      if (p && PREFIX.test(prompt)) route(prompt.replace(PREFIX, ""), p, "UserPromptSubmit");
      else if (p && prompt) nudge(prompt, p);
    }
    if (event === "stop" && r.status === "written") refreshInBackground();
    if (event === "stop") stopTriggers(raw);
  } catch (err) {
    try {
      const root = homePaths().root;
      mkdirSync4(root, { recursive: true });
      appendFileSync3(
        join9(root, "hook-errors.log"),
        `${(/* @__PURE__ */ new Date()).toISOString()} ${event} ${String(err?.stack ?? err)}
`
      );
    } catch {
    }
  }
}
main();
if (process.env.REFLEX_HOOK_TIMING) {
  process.stderr.write(`reflex-hook-ms=${(performance.now() - started).toFixed(3)}
`);
}
