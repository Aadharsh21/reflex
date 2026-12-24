import { createRequire as __reflexCreateRequire } from 'node:module'; const require = __reflexCreateRequire(import.meta.url);

// ../kit/src/conventional.ts
var HEADER = /^([A-Za-z][\w-]*)(?:\(([^()\r\n]*)\))?(!)?:[ \t]+(.+)$/;
var FOOTER = /^(BREAKING[ -]CHANGE|[A-Za-z][\w-]*)(?::[ \t]+| #)(.*)$/;
function parseCommit(raw) {
  const subject = raw.subject.trim();
  const body = (raw.body ?? "").replace(/\r\n/g, "\n").trim();
  const out = {
    ...raw,
    subject,
    type: null,
    scope: null,
    breaking: false,
    breakingNote: null,
    description: subject,
    footers: [],
    refs: [],
    reverts: null
  };
  const m = HEADER.exec(subject);
  if (m) {
    out.type = m[1].toLowerCase();
    out.scope = m[2]?.trim() || null;
    out.breaking = m[3] === "!";
    out.description = m[4].trim();
    if (out.breaking) out.breakingNote = out.description;
  }
  const paragraphs = body.split(/\n{2,}/);
  const last = paragraphs.length > 0 ? paragraphs[paragraphs.length - 1] : "";
  const lines = last.split("\n");
  if (lines.length > 0 && FOOTER.test(lines[0])) {
    for (const line of lines) {
      const f = FOOTER.exec(line);
      if (f) out.footers.push({ token: f[1], value: f[2].trim() });
      else if (out.footers.length > 0) {
        const prev = out.footers[out.footers.length - 1];
        prev.value = `${prev.value}
${line.trim()}`.trim();
      }
    }
  }
  for (const f of out.footers) {
    if (/^BREAKING[ -]CHANGE$/.test(f.token)) {
      out.breaking = true;
      out.breakingNote = f.value || out.breakingNote;
    }
  }
  const refs = /* @__PURE__ */ new Set();
  for (const r of `${subject}
${body}`.matchAll(/(?:^|[\s(,])(?:[\w.-]+\/[\w.-]+)?#(\d+)\b/g))
    refs.add(r[1]);
  out.refs = [...refs];
  const sha = /This reverts commit ([0-9a-f]{7,40})/i.exec(body)?.[1];
  const gitRevert = /^Revert "(.+)"$/.exec(subject);
  if (out.type === "revert" || gitRevert) {
    out.type = "revert";
    out.reverts = {};
    if (sha) out.reverts.hash = sha.toLowerCase();
    const header = gitRevert ? gitRevert[1] : out.description.replace(/^"(.+)"$/, "$1");
    if (header) out.reverts.header = header;
  }
  return out;
}
function isNoise(c) {
  const s = c.subject;
  return /^Merge (?:pull request|branch|remote-tracking branch|tag)\b/.test(s) || /^(?:fixup|squash|amend)! /.test(s) || /^wip\b/i.test(s) || isReleaseCommit(c);
}
function isReleaseCommit(c) {
  const s = c.subject.trim();
  if (c.type === "release" || c.type === "chore" && c.scope === "release") return true;
  return /^v?\d+\.\d+\.\d+(?:[-+][\w.]+)?$/.test(s) || /^(?:release|bump version|version bump|prepare release)\b.*\d+\.\d+\.\d+/i.test(s);
}
function cancelReverts(commits) {
  const gone = /* @__PURE__ */ new Set();
  for (const r of commits) {
    if (gone.has(r) || !r.reverts) continue;
    const target = commits.find(
      (c) => c !== r && !gone.has(c) && (r.reverts.hash && c.hash.toLowerCase().startsWith(r.reverts.hash) || !r.reverts.hash && r.reverts.header === c.subject)
    );
    if (target) {
      gone.add(r);
      gone.add(target);
    }
  }
  return commits.filter((c) => !gone.has(c));
}
var SECTION_ORDER = {
  keepachangelog: ["Added", "Changed", "Deprecated", "Removed", "Fixed", "Security"],
  conventional: [
    "\u26A0 BREAKING CHANGES",
    "Features",
    "Bug Fixes",
    "Performance Improvements",
    "Reverts",
    "Documentation",
    "Code Refactoring",
    "Tests",
    "Build System",
    "Continuous Integration",
    "Miscellaneous Chores",
    "Styles",
    "Other Changes"
  ],
  flat: [""]
};
var MAINTENANCE = /* @__PURE__ */ new Set(["docs", "style", "refactor", "test", "tests", "build", "ci", "chore"]);
var CONVENTIONAL_TITLES = {
  feat: "Features",
  fix: "Bug Fixes",
  perf: "Performance Improvements",
  revert: "Reverts",
  docs: "Documentation",
  refactor: "Code Refactoring",
  test: "Tests",
  tests: "Tests",
  build: "Build System",
  ci: "Continuous Integration",
  chore: "Miscellaneous Chores",
  style: "Styles"
};
function keepSection(c) {
  const d = c.description.toLowerCase();
  if (/\b(?:security|vulnerab|cve-\d|xss|csrf|injection)\b/.test(d)) return "Security";
  if (/^(?:deprecate)/.test(d)) return "Deprecated";
  if (/^(?:remove|drop|delete)\b/.test(d)) return "Removed";
  if (c.type === "fix") return "Fixed";
  if (c.type === "feat") return "Added";
  return "Changed";
}
function sentence(text) {
  const t = text.trim().replace(/\s+/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
}
function linkRefs(text, web) {
  if (!web) return text;
  const issues = /gitlab/i.test(web) ? `${web}/-/issues` : `${web}/issues`;
  return text.replace(
    /(^|[\s(])#(\d+)\b/g,
    (_, pre, n) => `${pre}[#${n}](${issues}/${n})`
  );
}
function changelogEntries(commits, opts) {
  const includeOther = opts.includeOther ?? true;
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const c of cancelReverts(commits.filter((c2) => !isNoise(c2)))) {
    if (c.type === null && !includeOther) continue;
    if (c.type && MAINTENANCE.has(c.type) && !opts.includeMaintenance && !c.breaking) continue;
    if (c.type && !MAINTENANCE.has(c.type) && !CONVENTIONAL_TITLES[c.type] && !c.breaking) {
      if (!opts.includeMaintenance) continue;
    }
    let section;
    if (opts.dialect === "flat") section = "";
    else if (opts.dialect === "keepachangelog") section = keepSection(c);
    else if (c.breaking) section = "\u26A0 BREAKING CHANGES";
    else section = c.type ? CONVENTIONAL_TITLES[c.type] ?? "Other Changes" : "Other Changes";
    const text = c.breaking && c.breakingNote ? c.breakingNote : c.description;
    let line = sentence(text);
    if (c.scope) line = `**${c.scope}:** ${line}`;
    if (c.breaking && opts.dialect !== "conventional") line = `**Breaking:** ${line}`;
    line = linkRefs(line, opts.web);
    const key = normalizeEntry(line);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ section, text: line, breaking: c.breaking, hash: c.hash });
  }
  return out.sort((a, b) => Number(b.breaking) - Number(a.breaking));
}
function normalizeEntry(text) {
  return text.toLowerCase().replace(/\[(#\d+)\]\([^)]*\)/g, "$1").replace(/\(?#\d+\)?/g, "").replace(/[`*_.,:;!?()[\]"']/g, "").replace(/\s+/g, " ").trim();
}

// ../kit/src/changelog.ts
var RELEASE_HEADING = /^##\s+(?!#)/;
var VERSION_IN = /\[?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\]?/;
var LINK_DEF = /^\[[^\]]+\]:\s*\S+/;
function detectDialect(releases) {
  const titles = releases.flatMap((r) => [...r.groups.keys()]).filter(Boolean);
  if (titles.length === 0) {
    const anyBullets = releases.some((r) => (r.groups.get("")?.length ?? 0) > 0);
    return anyBullets ? "flat" : "keepachangelog";
  }
  const keep = new Set(SECTION_ORDER.keepachangelog);
  const keepHits = titles.filter((t) => keep.has(t)).length;
  return keepHits >= titles.length / 2 ? "keepachangelog" : "conventional";
}
function parseChangelog(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  const links = [];
  while (lines.length && (LINK_DEF.test(lines[lines.length - 1]) || lines[lines.length - 1] === "")) {
    const l = lines.pop();
    if (l) links.unshift(l);
  }
  const preamble = [];
  const releases = [];
  let cur = null;
  let group = null;
  let item = null;
  const flush = () => {
    if (cur && item && group !== null) cur.groups.get(group).push(item.join("\n"));
    item = null;
  };
  for (const line of lines) {
    if (RELEASE_HEADING.test(line)) {
      flush();
      const version = VERSION_IN.exec(line)?.[1] ?? null;
      cur = {
        heading: line,
        version,
        unreleased: /unreleased/i.test(line),
        intro: [],
        groups: /* @__PURE__ */ new Map(),
        outro: []
      };
      releases.push(cur);
      group = null;
      continue;
    }
    if (!cur) {
      preamble.push(line);
      continue;
    }
    const h3 = /^###\s+(.+?)\s*$/.exec(line);
    if (h3) {
      flush();
      group = h3[1];
      if (!cur.groups.has(group)) cur.groups.set(group, []);
      continue;
    }
    const bullet = /^[-*+]\s+/.test(line);
    if (bullet) {
      flush();
      if (group === null) {
        group = "";
        if (!cur.groups.has("")) cur.groups.set("", []);
      }
      item = [line.replace(/^[*+]\s+/, "- ")];
      continue;
    }
    if (item && /^\s+\S/.test(line)) {
      item.push(line);
      continue;
    }
    flush();
    if (line.trim() === "") continue;
    if (cur.groups.size === 0) cur.intro.push(line);
    else cur.outro.push(line);
  }
  flush();
  return { preamble, releases, links, dialect: detectDialect(releases) };
}
function renderRelease(r, dialect) {
  const out = [r.heading, ""];
  if (r.intro.length) out.push(...r.intro, "");
  const known = SECTION_ORDER[dialect];
  const titles = [...r.groups.keys()].filter((t) => (r.groups.get(t)?.length ?? 0) > 0);
  titles.sort((a, b) => {
    const ia = known.indexOf(a);
    const ib = known.indexOf(b);
    return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
  });
  for (const t of titles) {
    if (t) out.push(`### ${t}`, "");
    out.push(...r.groups.get(t), "");
  }
  if (r.outro.length) out.push(...r.outro, "");
  return out;
}
function renderChangelog(doc) {
  const out = [];
  const pre = [...doc.preamble];
  while (pre.length && pre[pre.length - 1] === "") pre.pop();
  if (pre.length) out.push(...pre, "");
  for (const r of doc.releases) out.push(...renderRelease(r, doc.dialect));
  while (out.length && out[out.length - 1] === "") out.pop();
  if (doc.links.length) out.push("", ...doc.links);
  return `${out.join("\n")}
`;
}
function newChangelog() {
  return {
    preamble: [
      "# Changelog",
      "",
      "Notable changes to this project, newest first. The format follows",
      "[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow",
      "[Semantic Versioning](https://semver.org/spec/v2.0.0.html)."
    ],
    releases: [],
    links: [],
    dialect: "keepachangelog"
  };
}
function unreleasedHeading(doc) {
  return doc.dialect === "keepachangelog" ? "## [Unreleased]" : "## Unreleased";
}
function unreleased(doc) {
  let r = doc.releases.find((x) => x.unreleased);
  if (!r) {
    r = {
      heading: unreleasedHeading(doc),
      version: null,
      unreleased: true,
      intro: [],
      groups: /* @__PURE__ */ new Map(),
      outro: []
    };
    doc.releases.unshift(r);
  }
  return r;
}
function writtenEntries(doc) {
  const s = /* @__PURE__ */ new Set();
  for (const r of doc.releases)
    for (const items of r.groups.values())
      for (const item of items) s.add(normalizeEntry(item.replace(/^-\s+/, "")));
  return s;
}
function addEntries(doc, entries) {
  const r = unreleased(doc);
  const written = writtenEntries(doc);
  const added = [];
  const fresh = entries.filter((e) => !written.has(normalizeEntry(e.text)));
  const bySection = /* @__PURE__ */ new Map();
  for (const e of fresh) {
    const section = doc.dialect === "flat" ? "" : e.section;
    if (!bySection.has(section)) bySection.set(section, []);
    bySection.get(section).push(`- ${e.text}`);
    written.add(normalizeEntry(e.text));
    added.push(e);
  }
  for (const [section, items] of bySection) {
    const existing = r.groups.get(section) ?? [];
    r.groups.set(section, [...items, ...existing]);
  }
  return added;
}
function isEmptyRelease(r) {
  return [...r.groups.values()].every((items) => items.length === 0);
}
function compareUrl(web, from, to) {
  if (!from) return /gitlab/i.test(web) ? `${web}/-/tags/${to}` : `${web}/releases/tag/${to}`;
  return /gitlab/i.test(web) ? `${web}/-/compare/${from}...${to}` : `${web}/compare/${from}...${to}`;
}
function releaseHeading(doc, info, unreleasedText) {
  const sample = doc.releases.find((r) => !r.unreleased && r.version);
  const url = info.web ? compareUrl(info.web, info.previousTag, info.tag) : null;
  if (sample) {
    let h = sample.heading.replace(sample.version, info.version);
    h = h.replace(/\d{4}-\d{2}-\d{2}/, info.date);
    h = h.replace(/\]\((https?:\/\/[^)]+)\)/, url ? `](${url})` : "]");
    return h;
  }
  if (unreleasedText && /\d+\.\d+\.\d+/.test(unreleasedText)) {
    return unreleasedText.replace(/\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/, info.version).replace(/unreleased/i, info.date);
  }
  if (doc.dialect === "conventional")
    return url ? `## [${info.version}](${url}) (${info.date})` : `## ${info.version} (${info.date})`;
  return `## [${info.version}] - ${info.date}`;
}
function cutRelease(doc, info) {
  const r = unreleased(doc);
  const old = r.heading;
  r.heading = releaseHeading(doc, info, old);
  r.unreleased = false;
  r.version = info.version;
  if (doc.dialect === "keepachangelog") {
    const i = doc.releases.indexOf(r);
    doc.releases.splice(i, 0, {
      heading: /^##\s+\[/.test(old) ? old : "## [Unreleased]",
      version: null,
      unreleased: true,
      intro: [],
      groups: /* @__PURE__ */ new Map(),
      outro: []
    });
  }
  const usesRefs = doc.links.length > 0 || /^##\s+\[[^\]]+\](?!\()/.test(r.heading);
  if (info.web && usesRefs) {
    const key = (l) => /^\[([^\]]+)\]:/.exec(l)?.[1]?.toLowerCase();
    const others = doc.links.filter(
      (l) => !["unreleased", info.version.toLowerCase()].includes(key(l) ?? "")
    );
    const unrel = doc.links.find((l) => key(l) === "unreleased");
    const fresh = [];
    if (unrel || doc.dialect === "keepachangelog")
      fresh.push(
        `[${unrel ? /^\[([^\]]+)\]/.exec(unrel)[1] : "Unreleased"}]: ${compareUrl(info.web, info.tag, "HEAD")}`
      );
    fresh.push(`[${info.version}]: ${compareUrl(info.web, info.previousTag, info.tag)}`);
    doc.links = [...fresh, ...others];
  }
  return r;
}
function releaseNotes(r, dialect) {
  const lines = renderRelease(r, dialect).slice(2);
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  return lines.join("\n").replace(/^### /gm, "## ");
}

// ../kit/src/text.ts
var ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-_]/g;
function stripAnsi(text) {
  return text.replace(ANSI, "");
}
function cleanLines(text) {
  return stripAnsi(text).replace(/\r\n/g, "\n").split("\n").map((line) => {
    const i = line.lastIndexOf("\r");
    return (i === -1 ? line : line.slice(i + 1)).replace(/\s+$/, "");
  });
}
function clip(text, max) {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}\u2026`;
}
function plural(n, word, many = `${word}s`) {
  return `${n} ${n === 1 ? word : many}`;
}
function formatBytes(n) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return `${u === 0 ? v : v.toFixed(v >= 10 ? 0 : 1)} ${units[u]}`;
}
function formatNumber(n) {
  if (!Number.isFinite(n)) return String(n);
  const rounded = Math.abs(n) >= 1e3 ? Math.round(n * 100) / 100 : Number(n.toPrecision(6));
  return rounded.toLocaleString("en-US", { maximumFractionDigits: 2 });
}
function textTable(rows, align = []) {
  if (rows.length === 0) return "";
  const widths = [];
  for (const r of rows)
    r.forEach((c, i) => {
      widths[i] = Math.max(widths[i] ?? 0, c.length);
    });
  return rows.map(
    (r) => r.map(
      (c, i) => i === r.length - 1 && align[i] !== "right" ? c : align[i] === "right" ? c.padStart(widths[i]) : c.padEnd(widths[i])
    ).join("  ").replace(/\s+$/, "")
  ).join("\n");
}
function markdownTable(header, rows) {
  const esc = (c) => c.replace(/\|/g, "\\|").replace(/\n/g, " ");
  return [
    `| ${header.map(esc).join(" | ")} |`,
    `| ${header.map(() => "---").join(" | ")} |`,
    ...rows.map((r) => `| ${r.map(esc).join(" | ")} |`)
  ].join("\n");
}
function posixPath(p) {
  return p.replace(/\\/g, "/").replace(/^\.\//, "");
}
function relativeTo(path, root) {
  const p = posixPath(path);
  const r = posixPath(root).replace(/\/+$/, "");
  if (!r) return p;
  const lowerP = p.toLowerCase();
  const lowerR = r.toLowerCase();
  const drive = /^[a-z]:\//.test(lowerR);
  if ((drive ? lowerP : p).startsWith(`${drive ? lowerR : r}/`)) return p.slice(r.length + 1);
  const bash = drive ? `/${lowerR[0]}${r.slice(2)}` : null;
  if (bash && p.toLowerCase().startsWith(`${bash.toLowerCase()}/`)) return p.slice(bash.length + 1);
  return p;
}
function seededRandom(seed = 2654435769) {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x / 4294967296;
  };
}
var OUT_DIR = ".reflex/out";
function reportFiles(name, markdown) {
  return [
    { path: `${OUT_DIR}/.gitignore`, content: "*\n" },
    {
      path: `${OUT_DIR}/${name}.md`,
      content: markdown.endsWith("\n") ? markdown : `${markdown}
`
    }
  ];
}

// ../kit/src/sketch.ts
function murmur3(text, seed = 0) {
  let h = seed >>> 0;
  const len = text.length;
  let i = 0;
  const c1 = 3432918353;
  const c2 = 461845907;
  while (i + 1 < len) {
    let k = text.charCodeAt(i) & 65535 | (text.charCodeAt(i + 1) & 65535) << 16;
    i += 2;
    k = Math.imul(k, c1);
    k = k << 15 | k >>> 17;
    k = Math.imul(k, c2);
    h ^= k;
    h = h << 13 | h >>> 19;
    h = Math.imul(h, 5) + 3864292196 | 0;
  }
  if (i < len) {
    let k = text.charCodeAt(i) & 65535;
    k = Math.imul(k, c1);
    k = k << 15 | k >>> 17;
    k = Math.imul(k, c2);
    h ^= k;
  }
  h ^= len;
  h ^= h >>> 16;
  h = Math.imul(h, 2246822507);
  h ^= h >>> 13;
  h = Math.imul(h, 3266489909);
  h ^= h >>> 16;
  return h >>> 0;
}
var HyperLogLog = class {
  p;
  m;
  registers;
  constructor(p = 14) {
    this.p = p;
    this.m = 1 << p;
    this.registers = new Uint8Array(this.m);
  }
  add(value) {
    const idx = murmur3(value, 1540483477) >>> 32 - this.p;
    const w = murmur3(value, 461845907);
    const rank = w === 0 ? 33 : Math.clz32(w) + 1;
    if (rank > this.registers[idx]) this.registers[idx] = rank;
  }
  estimate() {
    let sum = 0;
    let zeros = 0;
    for (let i = 0; i < this.m; i++) {
      sum += 2 ** -this.registers[i];
      if (this.registers[i] === 0) zeros++;
    }
    const alpha = 0.7213 / (1 + 1.079 / this.m);
    const raw = alpha * this.m * this.m / sum;
    if (raw <= 2.5 * this.m && zeros > 0) return Math.round(this.m * Math.log(this.m / zeros));
    return Math.round(raw);
  }
};
var DistinctCounter = class {
  exact = /* @__PURE__ */ new Set();
  hll = new HyperLogLog();
  exactLimit;
  constructor(exactLimit = 5e4) {
    this.exactLimit = exactLimit;
  }
  add(value) {
    this.hll.add(value);
    if (this.exact) {
      this.exact.add(value);
      if (this.exact.size > this.exactLimit) this.exact = null;
    }
  }
  get isExact() {
    return this.exact !== null;
  }
  count() {
    return this.exact ? this.exact.size : this.hll.estimate();
  }
};
var TopValues = class {
  counts = /* @__PURE__ */ new Map();
  errors = /* @__PURE__ */ new Map();
  exact = true;
  k;
  exactLimit;
  constructor(k = 64, exactLimit = 1e4) {
    this.k = k;
    this.exactLimit = exactLimit;
  }
  add(value) {
    const c = this.counts.get(value);
    if (c !== void 0) {
      this.counts.set(value, c + 1);
      return;
    }
    if (this.exact && this.counts.size < this.exactLimit) {
      this.counts.set(value, 1);
      return;
    }
    if (this.exact) this.shrink();
    let minKey = "";
    let min = Number.POSITIVE_INFINITY;
    for (const [k, v] of this.counts) {
      if (v < min) {
        min = v;
        minKey = k;
      }
    }
    this.counts.delete(minKey);
    this.errors.delete(minKey);
    this.counts.set(value, min + 1);
    this.errors.set(value, min);
  }
  /** Keep the top `k` counts when switching from exact counting to Space-Saving. */
  shrink() {
    this.exact = false;
    const top = [...this.counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, this.k);
    const floor = top.length ? top[top.length - 1][1] : 0;
    this.counts = new Map(top);
    this.errors = new Map(top.map(([k]) => [k, floor]));
  }
  get isExact() {
    return this.exact;
  }
  top(n) {
    return [...this.counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, n).map(([value, count]) => ({ value, count, error: this.errors.get(value) ?? 0 }));
  }
};
var RunningStats = class {
  count = 0;
  mean = 0;
  m2 = 0;
  min = Number.POSITIVE_INFINITY;
  max = Number.NEGATIVE_INFINITY;
  sum = 0;
  add(x) {
    this.count++;
    const d = x - this.mean;
    this.mean += d / this.count;
    this.m2 += d * (x - this.mean);
    if (x < this.min) this.min = x;
    if (x > this.max) this.max = x;
    this.sum += x;
  }
  /** Sample standard deviation. */
  stddev() {
    return this.count > 1 ? Math.sqrt(this.m2 / (this.count - 1)) : 0;
  }
};
var Reservoir = class {
  items = [];
  n = 0;
  rand;
  size;
  constructor(size = 1e4, seed = 42) {
    this.size = size;
    this.rand = seededRandom(seed);
  }
  add(x) {
    this.n++;
    if (this.items.length < this.size) {
      this.items.push(x);
      return;
    }
    const j = Math.floor(this.rand() * this.n);
    if (j < this.size) this.items[j] = x;
  }
  get isExact() {
    return this.n <= this.size;
  }
  /** Quantiles by linear interpolation between closest ranks. */
  quantiles(qs) {
    const s = [...this.items].sort((a, b) => a - b);
    if (s.length === 0) return qs.map(() => Number.NaN);
    return qs.map((q) => {
      const pos = (s.length - 1) * q;
      const lo = Math.floor(pos);
      const hi = Math.ceil(pos);
      return s[lo] + (s[hi] - s[lo]) * (pos - lo);
    });
  }
};

// ../kit/src/csv.ts
var CsvParser = class {
  field = "";
  row = [];
  quoted = false;
  /** Just saw a quote inside a quoted field (either an escape or the closing quote). */
  quote = false;
  started = false;
  pendingCR = false;
  delimiter;
  constructor(delimiter = ",") {
    this.delimiter = delimiter;
  }
  /** Parse a chunk; returns the rows it completed. */
  push(chunk, rows = []) {
    let text = chunk;
    if (!this.started) {
      this.started = true;
      if (text.charCodeAt(0) === 65279) text = text.slice(1);
    }
    const d = this.delimiter;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (this.pendingCR) {
        this.pendingCR = false;
        if (c === "\n") continue;
      }
      if (this.quoted) {
        if (this.quote) {
          this.quote = false;
          if (c === '"') {
            this.field += '"';
            continue;
          }
          this.quoted = false;
        } else if (c === '"') {
          this.quote = true;
          continue;
        } else {
          this.field += c;
          continue;
        }
      }
      if (c === '"' && this.field === "") {
        this.quoted = true;
        continue;
      }
      if (c === d) {
        this.row.push(this.field);
        this.field = "";
      } else if (c === "\n" || c === "\r") {
        this.row.push(this.field);
        this.field = "";
        rows.push(this.row);
        this.row = [];
        if (c === "\r") this.pendingCR = true;
      } else this.field += c;
    }
    return rows;
  }
  /** Finish: the last row if the text did not end with a newline. */
  end(rows = []) {
    if (this.quote) {
      this.quote = false;
      this.quoted = false;
    }
    if (this.field !== "" || this.row.length > 0 || this.quoted) {
      this.row.push(this.field);
      rows.push(this.row);
    }
    this.field = "";
    this.row = [];
    this.quoted = false;
    return rows;
  }
};
function parseCsv(text, delimiter = ",") {
  const p = new CsvParser(delimiter);
  const rows = p.push(text);
  p.end(rows);
  return rows.filter((r) => !(r.length === 1 && r[0] === ""));
}
function sniffDelimiter(sample, candidates = [",", ";", "	", "|"]) {
  let best = ",";
  let bestScore = -1;
  for (const d of candidates) {
    const rows = parseCsv(sample, d).slice(0, 50);
    if (rows.length === 0) continue;
    const counted = rows.length > 2 ? rows.slice(0, -1) : rows;
    const counts = /* @__PURE__ */ new Map();
    for (const r of counted) counts.set(r.length, (counts.get(r.length) ?? 0) + 1);
    const [mode, freq] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    if (mode < 2) continue;
    const score = freq / counted.length * Math.log2(mode + 1);
    if (score > bestScore) {
      bestScore = score;
      best = d;
    }
  }
  return best;
}
var NULLS = /* @__PURE__ */ new Set(["", "na", "n/a", "null", "none", "nan", "nil", "-", "#n/a", "undefined"]);
var BOOLS = /* @__PURE__ */ new Set(["true", "false", "yes", "no", "t", "f", "y", "n"]);
var INT = /^[+-]?\d+$/;
var INT_GROUPED = /^[+-]?\d{1,3}(?:,\d{3})+$/;
var NUM = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
var CURRENCY = /^[+-]?[$€£¥₹]\s?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$|^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\s?[$€£¥₹]$/;
var PERCENT = /^[+-]?(?:\d+\.?\d*|\.\d+)\s?%$/;
var ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
var SLASH_DATE = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/;
function typeOf(raw) {
  const v = raw.trim();
  if (NULLS.has(v.toLowerCase())) return { type: "empty" };
  if (INT.test(v) && v.replace(/^[+-]/, "").length <= 15) {
    if (/^[+-]?0\d/.test(v)) return { type: "string" };
    return { type: "integer", num: Number(v) };
  }
  if (INT_GROUPED.test(v)) return { type: "integer", num: Number(v.replace(/,/g, "")) };
  if (NUM.test(v)) return { type: "number", num: Number(v) };
  if (CURRENCY.test(v)) return { type: "number", num: Number(v.replace(/[^\d.+-]/g, "")) };
  if (PERCENT.test(v)) return { type: "number", num: Number(v.replace(/[%\s]/g, "")) };
  if (BOOLS.has(v.toLowerCase())) return { type: "boolean" };
  if (ISO_DATE.test(v)) {
    const t = Date.parse(v.length === 10 ? `${v}T00:00:00Z` : v.replace(" ", "T"));
    if (!Number.isNaN(t)) return { type: "date", time: t };
  }
  const s = SLASH_DATE.exec(v);
  if (s) {
    const a = Number(s[1]);
    const b = Number(s[2]);
    const [month, day] = a <= 12 ? [a, b] : [b, a];
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return { type: "date", time: Date.UTC(Number(s[3]), month - 1, day) };
    }
  }
  return { type: "string" };
}
var ColumnProfile = class {
  name;
  count = 0;
  empty = 0;
  types = {
    empty: 0,
    boolean: 0,
    integer: 0,
    number: 0,
    date: 0,
    string: 0
  };
  stats = new RunningStats();
  sample = new Reservoir(1e4);
  distinct = new DistinctCounter();
  top = new TopValues();
  minLength = Number.POSITIVE_INFINITY;
  maxLength = 0;
  minTime = Number.POSITIVE_INFINITY;
  maxTime = Number.NEGATIVE_INFINITY;
  trues = 0;
  constructor(name) {
    this.name = name;
  }
  add(raw) {
    this.count++;
    const t = typeOf(raw);
    this.types[t.type]++;
    if (t.type === "empty") {
      this.empty++;
      return;
    }
    const v = raw.trim();
    this.distinct.add(v);
    this.top.add(v);
    this.minLength = Math.min(this.minLength, v.length);
    this.maxLength = Math.max(this.maxLength, v.length);
    if (t.num !== void 0 && Number.isFinite(t.num)) {
      this.stats.add(t.num);
      this.sample.add(t.num);
    }
    if (t.time !== void 0) {
      this.minTime = Math.min(this.minTime, t.time);
      this.maxTime = Math.max(this.maxTime, t.time);
    }
    if (t.type === "boolean" && /^(?:true|yes|t|y)$/i.test(v)) this.trues++;
  }
  /** The column's type: the most specific one covering at least 95% of the non-empty values. */
  type() {
    const filled = this.count - this.empty;
    if (filled === 0) return "empty";
    const need = filled * 0.95;
    if (this.types.integer >= need) return "integer";
    if (this.types.integer + this.types.number >= need) return "number";
    if (this.types.boolean >= need) return "boolean";
    if (this.types.date >= need) return "date";
    return "string";
  }
  /** Values that do not fit the column's type (typos, stray text in a number column). */
  outliers() {
    const t = this.type();
    const filled = this.count - this.empty;
    if (t === "integer") return filled - this.types.integer;
    if (t === "number") return filled - this.types.integer - this.types.number;
    if (t === "boolean") return filled - this.types.boolean;
    if (t === "date") return filled - this.types.date;
    return 0;
  }
};
function looksLikeHeader(first, rest) {
  if (first.length === 0) return false;
  const firstTypes = first.map((v) => typeOf(v).type);
  if (firstTypes.some((t) => t !== "string")) return false;
  if (new Set(first.map((v) => v.trim().toLowerCase())).size !== first.length) return false;
  if (rest.length === 0) return true;
  for (let c = 0; c < first.length; c++) {
    const below = rest.map((r) => typeOf(r[c] ?? "").type).filter((t) => t !== "empty");
    if (below.length && below.filter((t) => t !== "string").length / below.length > 0.8)
      return true;
  }
  const avg = (xs) => xs.reduce((a, x) => a + x.length, 0) / Math.max(1, xs.length);
  const seen = new Set(rest.flat().map((v) => v.trim().toLowerCase()));
  return first.every((v) => !seen.has(v.trim().toLowerCase())) && avg(first) <= avg(rest.flat()) * 1.5;
}
var CsvProfiler = class {
  parser = null;
  delimiter;
  buffered = "";
  columns = [];
  header = null;
  rows = 0;
  ragged = 0;
  rowDistinct = new DistinctCounter(2e5);
  width = 0;
  headerOverride;
  constructor(opts = {}) {
    this.delimiter = opts.delimiter ?? null;
    this.headerOverride = opts.header;
  }
  push(chunk) {
    if (!this.parser) {
      this.buffered += chunk;
      if (this.buffered.length < 64 * 1024) return;
      this.start();
      return;
    }
    this.consume(this.parser.push(chunk));
  }
  start() {
    const sample = this.buffered;
    this.buffered = "";
    this.delimiter ??= sniffDelimiter(sample.slice(0, 64 * 1024));
    this.parser = new CsvParser(this.delimiter);
    this.consume(this.parser.push(sample));
  }
  pendingHead = [];
  consume(rows) {
    for (const r of rows) {
      if (r.length === 1 && r[0].trim() === "") continue;
      if (this.header === null) {
        this.pendingHead.push(r);
        if (this.pendingHead.length < 20) continue;
        this.decideHeader();
        continue;
      }
      this.addRow(r);
    }
  }
  decideHeader() {
    const [first, ...rest] = this.pendingHead;
    if (!first) return;
    this.header = this.headerOverride ?? looksLikeHeader(first, rest);
    this.width = first.length;
    const names = this.header ? first.map((n, i) => n.trim() || `column ${i + 1}`) : first.map((_, i) => `column ${i + 1}`);
    this.columns = names.map((n) => new ColumnProfile(n));
    const body = this.header ? rest : this.pendingHead;
    this.pendingHead = [];
    for (const r of body) this.addRow(r);
  }
  addRow(r) {
    this.rows++;
    if (r.length !== this.width) this.ragged++;
    this.rowDistinct.add(r.join(""));
    for (let i = 0; i < this.columns.length; i++) this.columns[i].add(r[i] ?? "");
  }
  finish() {
    if (!this.parser) this.start();
    this.consume(this.parser.end());
    if (this.header === null) this.decideHeader();
    const distinct = this.rowDistinct.count();
    return {
      delimiter: this.delimiter ?? ",",
      header: this.header ?? false,
      rows: this.rows,
      ragged: this.ragged,
      duplicates: Math.max(0, this.rows - distinct),
      duplicatesExact: this.rowDistinct.isExact,
      columns: this.columns
    };
  }
};
function profileCsv(text, opts = {}) {
  const p = new CsvProfiler(opts);
  p.push(text);
  return p.finish();
}
var iso = (t) => new Date(t).toISOString().slice(0, 10);
function formatProfile(p, name = "file") {
  const delim = p.delimiter === "	" ? "tab" : p.delimiter === "," ? "comma" : `"${p.delimiter}"`;
  const out = [
    `${name}: ${formatNumber(p.rows)} rows \xD7 ${p.columns.length} columns (${delim}-separated${p.header ? ", with a header" : ", no header"})`,
    ""
  ];
  const rows = p.columns.map((c) => {
    const t = c.type();
    const filled = c.count - c.empty;
    const nullPct = c.count ? Math.round(c.empty / c.count * 100) : 0;
    const distinct = `${c.distinct.isExact ? "" : "\u2248"}${formatNumber(c.distinct.count())}`;
    let summary = "";
    if ((t === "integer" || t === "number") && c.stats.count) {
      const [p50, p95] = c.sample.quantiles([0.5, 0.95]);
      const approx = c.sample.isExact ? "" : "\u2248";
      summary = `min ${formatNumber(c.stats.min)}, median ${approx}${formatNumber(p50)}, p95 ${approx}${formatNumber(p95)}, max ${formatNumber(c.stats.max)}, mean ${formatNumber(c.stats.mean)}`;
    } else if (t === "date" && Number.isFinite(c.minTime)) {
      summary = `${iso(c.minTime)} to ${iso(c.maxTime)}`;
    } else if (t === "boolean") {
      summary = `${Math.round(c.trues / Math.max(1, filled) * 100)}% true`;
    } else if (filled) {
      const top = c.top.top(3).map((x) => `${clip(x.value, 24)} (${c.top.isExact ? "" : "\u2248"}${formatNumber(x.count)})`);
      summary = `${c.distinct.count() === filled ? "all distinct; " : ""}top: ${top.join(", ")}`;
      if (c.maxLength > 40) summary += `; length ${c.minLength} to ${c.maxLength}`;
    }
    return [c.name, t, `${nullPct}%`, distinct, summary];
  });
  out.push(markdownTable(["column", "type", "empty", "distinct", "values"], rows));
  const notes = [];
  for (const c of p.columns) {
    const bad = c.outliers();
    if (bad > 0)
      notes.push(
        `${c.name}: ${plural(bad, "value")} that ${bad === 1 ? "is" : "are"} not ${c.type()}`
      );
    if (c.empty === c.count && c.count > 0) notes.push(`${c.name}: always empty`);
    else if (c.distinct.count() === 1 && c.count - c.empty > 1)
      notes.push(`${c.name}: the same value in every row`);
  }
  const keys = p.columns.filter(
    (c) => c.empty === 0 && c.distinct.isExact && c.distinct.count() === p.rows && p.rows > 1
  );
  if (keys.length) notes.push(`Possible unique key: ${keys.map((k) => k.name).join(", ")}`);
  if (p.ragged)
    notes.push(`${plural(p.ragged, "row")} with a different number of fields than the header`);
  if (p.duplicates)
    notes.push(`${p.duplicatesExact ? "" : "\u2248"}${plural(p.duplicates, "duplicate row")}`);
  if (notes.length) out.push("", "Notes:", ...notes.map((n) => `- ${n}`));
  return out.join("\n");
}

// ../kit/src/versionfiles.ts
function replaceSpans(text, spans, next) {
  let out = text;
  for (const s of [...spans].sort((a, b) => b.start - a.start))
    out = out.slice(0, s.start) + next + out.slice(s.end);
  return out;
}
function jsonStringSpans(text, paths) {
  const wanted = new Set(paths.map((p) => JSON.stringify(p)));
  const found = /* @__PURE__ */ new Map();
  let i = 0;
  const ws = () => {
    while (i < text.length && /\s/.test(text[i])) i++;
  };
  const str = () => {
    if (text[i] !== '"') throw new Error("string expected");
    const start = ++i;
    while (i < text.length && text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
    if (i >= text.length) throw new Error("unterminated string");
    const end = i++;
    return { start, end, value: JSON.parse(text.slice(start - 1, end + 1)) };
  };
  const value = (path) => {
    ws();
    const c = text[i];
    if (c === "{") {
      i++;
      ws();
      if (text[i] === "}") {
        i++;
        return;
      }
      for (; ; ) {
        ws();
        const key = str().value;
        ws();
        if (text[i++] !== ":") throw new Error(": expected");
        value([...path, key]);
        ws();
        if (text[i] === ",") {
          i++;
          continue;
        }
        if (text[i++] !== "}") throw new Error("} expected");
        return;
      }
    }
    if (c === "[") {
      i++;
      ws();
      if (text[i] === "]") {
        i++;
        return;
      }
      for (let k = 0; ; k++) {
        value([...path, k]);
        ws();
        if (text[i] === ",") {
          i++;
          continue;
        }
        if (text[i++] !== "]") throw new Error("] expected");
        return;
      }
    }
    if (c === '"') {
      const s = str();
      const key = JSON.stringify(path);
      if (wanted.has(key)) found.set(key, s);
      return;
    }
    const m = /^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(text.slice(i, i + 64));
    if (!m) throw new Error("value expected");
    i += m[0].length;
  };
  try {
    if (text.charCodeAt(0) === 65279) i = 1;
    value([]);
    ws();
    if (i !== text.length) return null;
    return found;
  } catch {
    return null;
  }
}
function jsonVersion(text, paths) {
  const spans = jsonStringSpans(text, paths);
  if (!spans || spans.size === 0) return null;
  const first = spans.get(JSON.stringify(paths[0])) ?? [...spans.values()][0];
  return {
    version: first.value,
    spans: [...spans.values()].filter((s) => s.value === first.value)
  };
}
function tomlLines(text) {
  const out = [];
  let table = "";
  let block = -1;
  let offset = 0;
  let blocks = 0;
  for (const line of text.split("\n")) {
    const arr = /^\s*\[\[\s*([^\]]+?)\s*\]\]/.exec(line);
    const tab = /^\s*\[\s*([^\]]+?)\s*\]/.exec(line);
    if (arr) {
      table = arr[1];
      block = blocks++;
    } else if (tab) {
      table = tab[1];
      block = -1;
    }
    out.push({ table, block, start: offset, text: line });
    offset += line.length + 1;
  }
  return out;
}
function tomlKeySpan(line, key) {
  const m = new RegExp(`^(\\s*${key.replace(/\./g, "\\.")}\\s*=\\s*)(["'])([^"'\\n]*)\\2`).exec(
    line.text
  );
  if (!m) return null;
  const start = line.start + m[1].length + 1;
  return { start, end: start + m[3].length, value: m[3] };
}
function tomlVersion(text, table) {
  for (const l of tomlLines(text)) {
    if (l.table !== table || l.block !== -1) continue;
    const s = tomlKeySpan(l, "version");
    if (s) return { version: s.value, spans: [s] };
  }
  return null;
}
function lockPackageVersion(text, name) {
  const lines = tomlLines(text).filter((l) => l.table === "package" && l.block >= 0);
  const byBlock = /* @__PURE__ */ new Map();
  for (const l of lines) byBlock.set(l.block, [...byBlock.get(l.block) ?? [], l]);
  for (const block of byBlock.values()) {
    const n = block.map((l) => tomlKeySpan(l, "name")).find(Boolean);
    if (n?.value !== name) continue;
    const sourceLine = block.find((l) => /^\s*source\s*=/.test(l.text));
    if (sourceLine && !/(?:editable|virtual)\s*=\s*"\."/.test(sourceLine.text)) continue;
    const v = block.map((l) => tomlKeySpan(l, "version")).find(Boolean);
    if (v) return { version: v.value, spans: [v] };
  }
  return null;
}
function tomlString(text, table, key) {
  for (const l of tomlLines(text)) {
    if (l.table !== table || l.block !== -1) continue;
    const s = tomlKeySpan(l, key);
    if (s) return s.value;
  }
  return null;
}
function regexVersion(text, re) {
  const m = re.exec(text);
  if (!m || m.index === void 0) return null;
  const v = m[2];
  const start = m.index + m[1].length;
  return { version: v, spans: [{ start, end: start + v.length }] };
}
function maskXml(text, tags) {
  let out = text;
  for (const t of tags) {
    out = out.replace(new RegExp(`<${t}\\b[\\s\\S]*?</${t}>`, "g"), (m) => " ".repeat(m.length));
  }
  return out;
}
function versionKind(path) {
  const name = path.replace(/\\/g, "/").split("/").pop() ?? "";
  if (name === "package.json") return "package.json";
  if (name === "package-lock.json" || name === "npm-shrinkwrap.json") return "package-lock.json";
  if (name === "pyproject.toml") return "pyproject.toml";
  if (name === "Cargo.toml") return "Cargo.toml";
  if (name === "Cargo.lock") return "Cargo.lock";
  if (name === "uv.lock") return "uv.lock";
  if (/\.(?:cs|fs|vb)proj$/.test(name) || name === "Directory.Build.props") return "csproj";
  if (name === "pom.xml") return "pom.xml";
  if (name === "build.gradle" || name === "build.gradle.kts") return "gradle";
  if (name === "gradle.properties") return "gradle.properties";
  if (name === "setup.cfg") return "setup.cfg";
  if (name === "setup.py") return "setup.py";
  if (name === "deno.json" || name === "deno.jsonc" || name === "jsr.json") return "deno.json";
  if (/^(?:VERSION|version)(?:\.txt)?$/.test(name)) return "VERSION";
  if (name.endsWith(".py")) return "python-module";
  return null;
}
function findVersion(path, text, packageName) {
  const kind = versionKind(path);
  switch (kind) {
    case "package.json":
    case "deno.json":
      return jsonVersion(text, [["version"]]);
    case "package-lock.json":
      return jsonVersion(text, [["version"], ["packages", "", "version"]]);
    case "pyproject.toml":
      return tomlVersion(text, "project") ?? tomlVersion(text, "tool.poetry");
    case "Cargo.toml":
      return tomlVersion(text, "package") ?? tomlVersion(text, "workspace.package");
    case "Cargo.lock":
    case "uv.lock":
      return packageName ? lockPackageVersion(text, packageName) : null;
    case "csproj":
      return regexVersion(text, /(<(?:Version|VersionPrefix)>\s*)([^<\s]+)/);
    case "pom.xml":
      return regexVersion(
        maskXml(text, [
          "parent",
          "dependencies",
          "dependencyManagement",
          "build",
          "profiles",
          "plugins",
          "reporting"
        ]),
        /(<version>\s*)([^<\s]+)/
      );
    case "gradle":
      return regexVersion(text, /(^version\s*=?\s*['"])([^'"\n]+)/m);
    case "gradle.properties":
      return regexVersion(text, /(^version\s*=\s*)(\S+)/m);
    case "setup.cfg": {
      const lines = tomlLines(text).filter((l) => l.table === "metadata");
      for (const l of lines) {
        const m = /^(\s*version\s*=\s*)(\S+)\s*$/.exec(l.text);
        if (m && !m[2].startsWith("attr:") && !m[2].startsWith("file:")) {
          const start = l.start + m[1].length;
          return { version: m[2], spans: [{ start, end: start + m[2].length }] };
        }
      }
      return null;
    }
    case "setup.py":
      return regexVersion(text, /(\bversion\s*=\s*['"])([^'"\n]+)/);
    case "python-module":
      return regexVersion(text, /(^__version__\s*(?::\s*str\s*)?=\s*['"])([^'"\n]+)/m);
    case "VERSION": {
      const m = /^(\s*)(\S+)\s*$/.exec(text);
      if (!m) return null;
      return { version: m[2], spans: [{ start: m[1].length, end: m[1].length + m[2].length }] };
    }
    default:
      return null;
  }
}
function isDynamicPythonVersion(pyproject) {
  const lines = tomlLines(pyproject).filter((l) => l.table === "project");
  const joined = lines.map((l) => l.text).join("\n");
  return /^\s*dynamic\s*=\s*\[[^\]]*["']version["']/m.test(joined);
}
function pythonVersionSource(pyproject) {
  const hatch = tomlString(pyproject, "tool.hatch.version", "path");
  if (hatch) return hatch;
  const lines = tomlLines(pyproject).filter((l) => l.table === "tool.setuptools.dynamic");
  for (const l of lines) {
    const m = /^\s*version\s*=\s*\{\s*attr\s*=\s*["']([\w.]+)\.__version__["']/.exec(l.text);
    if (m) return `${m[1].replace(/\./g, "/")}/__init__.py`;
  }
  return null;
}
var VERSION_MANIFESTS = [
  "package.json",
  "pyproject.toml",
  "Cargo.toml",
  "deno.json",
  "jsr.json",
  "pom.xml",
  "build.gradle.kts",
  "build.gradle",
  "gradle.properties",
  "Directory.Build.props",
  "setup.cfg",
  "setup.py",
  "VERSION",
  "version.txt"
];
var VERSION_LOCKFILES = [
  "package-lock.json",
  "npm-shrinkwrap.json",
  "Cargo.lock",
  "uv.lock"
];

// ../kit/src/deps.ts
function fromPackageJson(text) {
  const out = /* @__PURE__ */ new Map();
  try {
    const j = JSON.parse(text);
    for (const key of [
      "dependencies",
      "devDependencies",
      "peerDependencies",
      "optionalDependencies"
    ])
      for (const [k, v] of Object.entries(j[key] ?? {}))
        out.set(k, String(v));
  } catch {
  }
  return out;
}
function pep508(spec) {
  const m = /^\s*([A-Za-z0-9][\w.-]*)(?:\[[^\]]*\])?\s*([^;#]*)/.exec(spec);
  return m ? [m[1].toLowerCase().replace(/_/g, "-"), m[2].trim()] : null;
}
function fromRequirements(text) {
  const out = /* @__PURE__ */ new Map();
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(?:#|-|$)/.test(line)) continue;
    const d = pep508(line);
    if (d) out.set(d[0], d[1]);
  }
  return out;
}
function fromPyproject(text) {
  const out = /* @__PURE__ */ new Map();
  let table = "";
  let collecting = false;
  for (const line of text.split(/\r?\n/)) {
    const h = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (h && !collecting) {
      table = h[1].trim();
      continue;
    }
    if (collecting) {
      for (const s of line.matchAll(/["']([^"']+)["']/g)) {
        const d = pep508(s[1]);
        if (d) out.set(d[0], d[1]);
      }
      if (line.includes("]")) collecting = false;
      continue;
    }
    const arr = /^\s*([\w-]+)\s*=\s*\[(.*)$/.exec(line);
    if (arr && (table === "project" && arr[1] === "dependencies" || table === "project.optional-dependencies" || table === "dependency-groups")) {
      for (const s of arr[2].matchAll(/["']([^"']+)["']/g)) {
        const d = pep508(s[1]);
        if (d) out.set(d[0], d[1]);
      }
      collecting = !arr[2].includes("]");
      continue;
    }
    if (/^tool\.poetry\.(?:dev-|group\.[\w-]+\.)?dependencies$/.test(table)) {
      const m = /^\s*([A-Za-z0-9][\w.-]*)\s*=\s*(?:["']([^"']+)["']|\{[^}]*version\s*=\s*["']([^"']+)["'])/.exec(
        line
      );
      if (m && m[1] !== "python") out.set(m[1].toLowerCase(), m[2] ?? m[3] ?? "");
    }
  }
  return out;
}
function fromCargo(text) {
  const out = /* @__PURE__ */ new Map();
  let inDeps = false;
  for (const line of text.split(/\r?\n/)) {
    const h = /^\s*\[([^\]]+)\]/.exec(line);
    if (h) {
      inDeps = /(?:^|\.)(?:dev-|build-)?dependencies$/.test(h[1].trim());
      continue;
    }
    if (!inDeps) continue;
    const m = /^\s*([A-Za-z0-9][\w-]*)\s*=\s*(?:"([^"]+)"|\{[^}]*?version\s*=\s*"([^"]+)"[^}]*\}|\{[^}]*\})/.exec(
      line
    );
    if (m) out.set(m[1], m[2] ?? m[3] ?? "(path or git)");
  }
  return out;
}
function fromGoMod(text) {
  const out = /* @__PURE__ */ new Map();
  for (const m of text.matchAll(
    /^\s*(?:require\s+)?([\w.-]+\.[\w./-]+)\s+(v[\w.+-]+)(?:\s*\/\/\s*indirect)?\s*$/gm
  ))
    out.set(m[1], m[2]);
  return out;
}
function readDeps(path, text) {
  const name = path.split("/").pop() ?? "";
  if (name === "package.json") return fromPackageJson(text);
  if (/^requirements[\w.-]*\.txt$/.test(name)) return fromRequirements(text);
  if (versionKind(path) === "pyproject.toml") return fromPyproject(text);
  if (name === "Cargo.toml") return fromCargo(text);
  if (name === "go.mod") return fromGoMod(text);
  return null;
}
function isManifest(path) {
  return readDeps(path, "") !== null;
}
function diffDeps(before, after) {
  const added = [];
  const removed = [];
  const changed = [];
  for (const [k, v] of after) {
    if (!before.has(k)) added.push({ name: k, from: null, to: v });
    else if (before.get(k) !== v) changed.push({ name: k, from: before.get(k), to: v });
  }
  for (const [k, v] of before) if (!after.has(k)) removed.push({ name: k, from: v, to: null });
  const byName = (a, b) => a.name < b.name ? -1 : 1;
  return {
    added: added.sort(byName),
    removed: removed.sort(byName),
    changed: changed.sort(byName)
  };
}

// ../kit/src/diffsum.ts
var unquote = (p) => p.startsWith('"') ? JSON.parse(p) : p;
function parseDiff(text) {
  const files = [];
  let cur = null;
  let hunk = null;
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    if (line.startsWith("diff --git ")) {
      const m = /^diff --git ("?a\/.+?"?) ("?b\/.+"?)$/.exec(line);
      const b = m ? unquote(m[2]).replace(/^b\//, "") : line.slice(11);
      cur = {
        path: b,
        oldPath: null,
        status: "modified",
        binary: false,
        added: 0,
        removed: 0,
        hunks: []
      };
      files.push(cur);
      hunk = null;
      continue;
    }
    if (!cur) continue;
    if (hunk === null) {
      if (line.startsWith("new file mode")) cur.status = "added";
      else if (line.startsWith("deleted file mode")) cur.status = "deleted";
      else if (line.startsWith("rename from ")) {
        cur.status = "renamed";
        cur.oldPath = unquote(line.slice(12));
      } else if (line.startsWith("copy from ")) {
        cur.status = "copied";
        cur.oldPath = unquote(line.slice(10));
      } else if (line.startsWith("Binary files ") || line === "GIT binary patch") cur.binary = true;
      else if (line.startsWith("+++ ") && line !== "+++ /dev/null")
        cur.path = unquote(line.slice(4)).replace(/^b\//, "");
    }
    const h = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@ ?(.*)$/.exec(line);
    if (h) {
      hunk = { header: line, context: h[1].trim(), lines: [] };
      cur.hunks.push(hunk);
      continue;
    }
    if (!hunk) continue;
    if (line.startsWith("+")) {
      cur.added++;
      hunk.lines.push(line);
    } else if (line.startsWith("-")) {
      cur.removed++;
      hunk.lines.push(line);
    } else if (line.startsWith(" ") || line === "") hunk.lines.push(line);
  }
  for (const f of files) f.path = posixPath(f.path);
  return files;
}
var LOCKFILE = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|pdm\.lock|go\.sum|composer\.lock|Gemfile\.lock|mix\.lock|pubspec\.lock|packages\.lock\.json|flake\.lock)$/;
var GENERATED = /(?:^|\/)(?:dist|build|out|vendor|node_modules|\.next|coverage|__snapshots__|target|bin\/Release|obj)\/|\.(?:min\.(?:js|css)|map|snap|pb\.go|g\.dart|generated\.\w+)$|_pb2\.py$/;
var DOC = /(?:^|\/)(?:docs?|documentation)\/|\.(?:md|mdx|rst|adoc|txt)$|(?:^|\/)(?:README|CHANGELOG|CONTRIBUTING|LICENSE|NOTICE)(?:\.\w+)?$/i;
var TEST = /(?:^|\/)(?:tests?|__tests__|spec|specs|testdata|fixtures|e2e)\/|(?:\.|_)(?:test|spec)\.\w+$|(?:^|\/)test_[^/]+\.py$|_test\.go$|Tests?\.(?:cs|java|kt)$/;
var CI = /(?:^|\/)(?:\.github\/workflows|\.circleci|\.gitlab-ci\.yml|\.buildkite|azure-pipelines\.yml|Jenkinsfile|\.travis\.yml)/;
var BUILD = /(?:^|\/)(?:package\.json|pnpm-workspace\.yaml|tsconfig[\w.-]*\.json|vite\.config\.\w+|webpack\.config\.\w+|rollup\.config\.\w+|esbuild\.\w+|Dockerfile|docker-compose\.ya?ml|Makefile|justfile|pyproject\.toml|setup\.(?:py|cfg)|requirements[\w.-]*\.txt|Cargo\.toml|go\.mod|pom\.xml|build\.gradle(?:\.kts)?|\.nvmrc|\.node-version|\.tool-versions)$/;
function isLockfile(p) {
  return LOCKFILE.test(p);
}
function isGenerated(p) {
  return GENERATED.test(p);
}
function pathKind(p) {
  if (LOCKFILE.test(p)) return "lock";
  if (GENERATED.test(p)) return "generated";
  if (CI.test(p)) return "ci";
  if (TEST.test(p)) return "test";
  if (DOC.test(p)) return "doc";
  if (BUILD.test(p)) return "build";
  return "source";
}
var DECLS = [
  /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/,
  /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/,
  /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/,
  /^\s*(?:export\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/,
  /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/,
  /^\s*class\s+([A-Za-z_]\w*)\s*[(:]/,
  /^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/,
  /^\s*type\s+([A-Za-z_]\w*)\s+(?:struct|interface)\b/,
  /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:const\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)/,
  /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait|mod)\s+([A-Za-z_]\w*)/,
  /^\s*(?:public|private|protected|internal)\s+(?:static\s+|final\s+|abstract\s+|override\s+|virtual\s+|async\s+|sealed\s+)*(?:class|interface|enum|record|struct)\s+([A-Za-z_]\w*)/,
  /^\s*(?:public|private|protected|internal)\s+(?:static\s+|final\s+|abstract\s+|override\s+|virtual\s+|async\s+|synchronized\s+)*[\w<>[\],.?\s]+?\s+([A-Za-z_]\w*)\s*\([^;]*$/,
  /^\s*def\s+(?:self\.)?([A-Za-z_]\w*[?!]?)/
];
function declName(line) {
  for (const re of DECLS) {
    const m = re.exec(line);
    if (m?.[1] && !["if", "for", "while", "switch", "return", "new", "else"].includes(m[1]))
      return m[1];
  }
  return null;
}
function symbolChanges(file) {
  const plus = /* @__PURE__ */ new Set();
  const minus = /* @__PURE__ */ new Set();
  const touched = /* @__PURE__ */ new Set();
  for (const h of file.hunks) {
    if (h.context) {
      const name = declName(h.context) ?? h.context.replace(/[({].*$/, "").trim().split(/\s+/).pop();
      if (name && name.length <= 60) touched.add(name);
    }
    for (const l of h.lines) {
      if (l[0] !== "+" && l[0] !== "-") continue;
      const n = declName(l.slice(1));
      if (n) (l[0] === "+" ? plus : minus).add(n);
    }
  }
  const changed = [...plus].filter((n) => minus.has(n));
  return {
    added: [...plus].filter((n) => !minus.has(n)),
    removed: [...minus].filter((n) => !plus.has(n)),
    changed,
    touched: [...touched].filter((n) => !plus.has(n) && !minus.has(n))
  };
}
function weightOf(f) {
  if (f.binary) return 0;
  const k = pathKind(f.path);
  if (k === "lock" || k === "generated") return 0;
  if (k === "doc") return 0.6;
  if (k === "test") return 0.8;
  return 1;
}
function fairShares(demands, weights, budget) {
  const share = demands.map(() => 0);
  let left = budget;
  let open = demands.map((d, i) => d > 0 && (weights[i] ?? 0) > 0 ? i : -1).filter((i) => i >= 0);
  while (left > 1 && open.length) {
    const wsum = open.reduce((a, i) => a + weights[i], 0);
    let used = 0;
    const next = [];
    for (const i of open) {
      const give = Math.min(demands[i] - share[i], left * weights[i] / wsum);
      share[i] += give;
      used += give;
      if (share[i] < demands[i] - 0.5) next.push(i);
    }
    left -= used;
    if (used < 0.5) break;
    open = next;
  }
  return share.map((s) => Math.floor(s));
}
function statusWord(f) {
  if (f.status === "renamed") return `renamed from ${f.oldPath}`;
  if (f.status === "copied") return `copied from ${f.oldPath}`;
  return f.status === "modified" ? "" : f.status;
}
function summarizeDiff(files, opts = {}) {
  const budget = opts.budget ?? 6e3;
  const maxLine = opts.maxLine ?? 160;
  const out = [];
  const totalAdded = files.reduce((a, f) => a + f.added, 0);
  const totalRemoved = files.reduce((a, f) => a + f.removed, 0);
  out.push(
    `${files.length} file${files.length === 1 ? "" : "s"} changed, +${totalAdded} -${totalRemoved}`
  );
  for (const f of files) {
    const kind = pathKind(f.path);
    const tags = [
      statusWord(f),
      f.binary ? "binary" : "",
      kind === "lock" ? "lockfile" : "",
      kind === "generated" ? "generated" : ""
    ].filter(Boolean).join(", ");
    out.push(`  ${f.path}  +${f.added} -${f.removed}${tags ? `  (${tags})` : ""}`);
  }
  const symbols = [];
  for (const f of files) {
    if (weightOf(f) === 0) continue;
    const s = symbolChanges(f);
    const parts = [
      s.added.length ? `added ${s.added.slice(0, 8).join(", ")}` : "",
      s.removed.length ? `removed ${s.removed.slice(0, 8).join(", ")}` : "",
      s.changed.length ? `changed ${s.changed.slice(0, 8).join(", ")}` : "",
      s.touched.length ? `edited in ${s.touched.slice(0, 6).join(", ")}` : ""
    ].filter(Boolean);
    if (parts.length) symbols.push(`  ${f.path}: ${parts.join("; ")}`);
  }
  if (symbols.length) out.push("", "Symbols:", ...symbols);
  const bodies = files.map(
    (f) => f.hunks.map((h) => ({
      head: `@@ ${h.context}`.trimEnd(),
      lines: h.lines.filter((l) => (l[0] === "+" || l[0] === "-") && l.slice(1).trim() !== "").map((l) => l.length > maxLine ? `${l.slice(0, maxLine)}\u2026` : l)
    }))
  );
  const sizes = bodies.map(
    (hs) => hs.reduce((a, h) => a + h.head.length + 1 + h.lines.reduce((b, l) => b + l.length + 1, 0), 0)
  );
  const demand = sizes.map(
    (s) => Math.sqrt(s) * Math.sqrt(Math.max(1, budget / Math.max(1, files.length)))
  );
  const shares = fairShares(
    demand.map((d, i) => Math.min(d, sizes[i])),
    files.map(weightOf),
    budget
  );
  const leftover = budget - shares.reduce((a, b) => a + b, 0);
  let spare = leftover;
  for (let i = 0; i < files.length && spare > 0; i++) {
    if (weightOf(files[i]) === 0) continue;
    const want = sizes[i] - shares[i];
    if (want > 0) {
      const give = Math.min(want, spare);
      shares[i] += give;
      spare -= give;
    }
  }
  const body = [];
  files.forEach((f, i) => {
    let left = shares[i];
    if (left <= 0 || bodies[i].length === 0) return;
    const chunk = [`--- ${f.path}`];
    let shown = 0;
    let total = 0;
    for (const h of bodies[i]) {
      total += h.lines.length;
      if (left <= 0) continue;
      if (h.head !== "@@") chunk.push(h.head);
      for (const l of h.lines) {
        if (left - (l.length + 1) < 0) break;
        chunk.push(l);
        left -= l.length + 1;
        shown++;
      }
    }
    if (shown < total) chunk.push(`\u2026 ${total - shown} more changed lines`);
    if (shown > 0) body.push(...chunk);
  });
  if (body.length) out.push("", "Changes:", ...body);
  return out.join("\n");
}
var CC = /^([a-z]+)(?:\(([^)]+)\))?!?: (.+)$/;
function commitStyle(history) {
  const subjects = history.map((h) => h.subject.trim()).filter((s) => s && !/^Merge /.test(s));
  const n = Math.max(1, subjects.length);
  const cc = subjects.map((s) => CC.exec(s)).filter((m) => !!m);
  const texts = subjects.map((s) => CC.exec(s)?.[3] ?? s);
  const types = /* @__PURE__ */ new Map();
  for (const m of cc) types.set(m[1], (types.get(m[1]) ?? 0) + 1);
  const lengths = subjects.map((s) => s.length).sort((a, b) => a - b);
  return {
    conventional: cc.length / n,
    scoped: cc.length ? cc.filter((m) => m[2]).length / cc.length : 0,
    lowercase: texts.filter((t) => /^[a-z]/.test(t)).length / n,
    period: subjects.filter((s) => s.endsWith(".")).length / n,
    medianLength: lengths.length ? lengths[Math.floor(lengths.length / 2)] : 50,
    types: [...types.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t),
    examples: subjects.slice(0, 8)
  };
}
function typeFromPaths(paths, whitespaceOnly = false) {
  if (paths.length === 0) return null;
  if (whitespaceOnly) return "style";
  const kinds = new Set(paths.map(pathKind));
  const only = (...k) => [...kinds].every((x) => k.includes(x));
  if (only("doc")) return "docs";
  if (only("test")) return "test";
  if (only("ci")) return "ci";
  if (only("lock", "build") && kinds.has("lock")) return "build";
  return null;
}
var STRUCTURAL = /^(?:packages|apps|libs|services|crates|modules|plugins|cmd|internal|pkg|projects|components)\/([^/]+)\//;
function scopeFromPaths(paths, history) {
  if (paths.length === 0) return null;
  const votes = /* @__PURE__ */ new Map();
  for (const h of history) {
    const m = CC.exec(h.subject.trim());
    if (!m?.[2]) continue;
    const scope = m[2];
    for (const f of h.files) {
      const parts = posixPath(f).split("/");
      for (let d = 1; d <= Math.min(parts.length, 4); d++) {
        const key = parts.slice(0, d).join("/");
        const v = votes.get(key) ?? /* @__PURE__ */ new Map();
        v.set(scope, (v.get(scope) ?? 0) + 1);
        votes.set(key, v);
      }
    }
  }
  const picks = /* @__PURE__ */ new Map();
  let voters = 0;
  for (const p of paths) {
    const parts = posixPath(p).split("/");
    const minDepth = STRUCTURAL.test(posixPath(p)) ? 2 : 1;
    for (let d = Math.min(parts.length, 4); d >= minDepth; d--) {
      const v = votes.get(parts.slice(0, d).join("/"));
      if (!v) continue;
      const total = [...v.values()].reduce((a, b) => a + b, 0);
      const [scope, count] = [...v.entries()].sort((a, b) => b[1] - a[1])[0];
      if (count / total >= 0.5) {
        picks.set(scope, (picks.get(scope) ?? 0) + 1);
        voters++;
      }
      break;
    }
  }
  if (voters > 0) {
    const [best, count] = [...picks.entries()].sort((a, b) => b[1] - a[1])[0];
    if (count / paths.length >= 0.75) return best;
  }
  const structural = new Set(paths.map((p) => STRUCTURAL.exec(posixPath(p))?.[1] ?? null));
  if (structural.size === 1) {
    const only = [...structural][0];
    if (only) return only;
  }
  return null;
}

// ../kit/src/drain.ts
var LEVELS = [
  [/^(?:fatal|crit(?:ical)?|panic|emerg(?:ency)?|alert|severe)$/i, "fatal"],
  [/^(?:err(?:or)?|e)$/i, "error"],
  [/^(?:warn(?:ing)?|w)$/i, "warn"],
  [/^(?:info|information|notice|i)$/i, "info"],
  [/^(?:debug|dbg|d|fine)$/i, "debug"],
  [/^(?:trace|verbose|finer|finest|v)$/i, "trace"]
];
function levelOf(word) {
  if (typeof word === "number") {
    if (word >= 60) return "fatal";
    if (word >= 50) return "error";
    if (word >= 40) return "warn";
    if (word >= 30) return "info";
    if (word >= 20) return "debug";
    return "trace";
  }
  if (!word) return "unknown";
  for (const [re, l] of LEVELS) if (re.test(word)) return l;
  return "unknown";
}
var MASKS = [
  [/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?/g, "<TS>"],
  [/\b\d{2}:\d{2}:\d{2}(?:[.,]\d+)?\b/g, "<TIME>"],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<UUID>"],
  [/\bhttps?:\/\/[^\s"'<>]+/g, "<URL>"],
  [/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g, "<EMAIL>"],
  [/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g, "<IP>"],
  [/\b0x[0-9a-f]+\b/gi, "<HEX>"],
  [/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{12,}\b/gi, "<HEX>"],
  [/(?<![\w.])-?\d+(?:\.\d+)?(?:ms|s|m|h|kb|mb|gb|b|%)?\b/gi, "<NUM>"]
];
function mask(message) {
  let m = message;
  for (const [re, token] of MASKS) m = m.replace(re, token);
  return m;
}
var PREFIX_TIME = /^\[?(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)\]?\s*/;
var SYSLOG_TIME = /^([A-Z][a-z]{2}\s+\d{1,2}\s\d{2}:\d{2}:\d{2})\s+/;
var PREFIX_LEVEL = /^(?:\[\s*|<)?(FATAL|CRITICAL|CRIT|PANIC|SEVERE|ERROR|ERR|WARNING|WARN|NOTICE|INFO|DEBUG|TRACE|VERBOSE|[EWIDV])(?:\s*\]|>)?(?:\s*[:|-]\s*|\s+)/i;
function parseTime(s) {
  const t = Date.parse(s.replace(" ", "T").replace(",", "."));
  return Number.isNaN(t) ? null : t;
}
function parseLine(line) {
  const trimmed = line.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const o = JSON.parse(trimmed);
      const msg = o.msg ?? o.message ?? o.event ?? o.text ?? o.log;
      if (typeof msg === "string") {
        const lv = o.level ?? o.severity ?? o.lvl ?? o.levelname;
        const ts = o.time ?? o.timestamp ?? o.ts ?? o["@timestamp"] ?? o.date;
        const err = o.err ?? o.error;
        const errText = typeof err === "string" ? err : err?.message;
        return {
          raw: line,
          message: errText && !msg.includes(errText) ? `${msg}: ${errText}` : msg,
          level: levelOf(typeof lv === "string" ? lv : typeof lv === "number" ? lv : void 0),
          time: typeof ts === "number" ? ts > 1e12 ? ts : ts * 1e3 : typeof ts === "string" ? parseTime(ts) : null,
          extra: 0
        };
      }
    } catch {
    }
  }
  let rest = trimmed;
  let time = null;
  const t = PREFIX_TIME.exec(rest) ?? SYSLOG_TIME.exec(rest);
  if (t) {
    time = parseTime(t[1]);
    rest = rest.slice(t[0].length);
  }
  let level = "unknown";
  const l = PREFIX_LEVEL.exec(rest);
  if (l) {
    level = levelOf(l[1]);
    rest = rest.slice(l[0].length);
  } else {
    const kv = /\b(?:level|lvl|severity)[=:]\s*"?(\w+)/i.exec(rest.slice(0, 120));
    const word = /\b(FATAL|CRITICAL|ERROR|WARN(?:ING)?|INFO|DEBUG|TRACE)\b/.exec(rest.slice(0, 80));
    level = levelOf(kv?.[1] ?? word?.[1]);
  }
  return { raw: line, message: rest, level, time, extra: 0 };
}
function isContinuation(line) {
  return /^\s+\S/.test(line) || /^(?:Caused by:|Traceback \(most recent|\.\.\. \d+ more|During handling of the above)/.test(
    line
  ) || /^\s*at\s+\S/.test(line) || // A qualified exception name on its own line (Java, Kotlin, C#) belongs to the error above.
  /^(?:[a-z_][\w$]*\.)+[A-Z][\w$]*(?:Exception|Error|Throwable)\b/.test(line);
}
var WILD = "<*>";
var hasDigit = (s) => /\d/.test(s);
var Drain = class {
  root = { children: /* @__PURE__ */ new Map(), clusters: [] };
  depth;
  st;
  maxChildren;
  nextId = 1;
  all = [];
  constructor(opts = {}) {
    this.depth = opts.depth ?? 4;
    this.st = opts.similarity ?? 0.4;
    this.maxChildren = opts.maxChildren ?? 100;
  }
  tokens(message) {
    return mask(message).split(/\s+/).filter(Boolean);
  }
  leaf(tokens) {
    const lengthKey = String(tokens.length);
    let node2 = this.root.children.get(lengthKey) ?? { children: /* @__PURE__ */ new Map(), clusters: [] };
    this.root.children.set(lengthKey, node2);
    const prefix = Math.min(this.depth - 2, tokens.length);
    for (let i = 0; i < prefix; i++) {
      const tok = tokens[i];
      let key = hasDigit(tok) || tok.startsWith("<") ? WILD : tok;
      if (!node2.children.has(key) && node2.children.size >= this.maxChildren) key = WILD;
      let next = node2.children.get(key);
      if (!next) {
        next = { children: /* @__PURE__ */ new Map(), clusters: [] };
        node2.children.set(key, next);
      }
      node2 = next;
    }
    return node2;
  }
  similarity(template, tokens) {
    let same = 0;
    for (let i = 0; i < template.length; i++)
      if (template[i] === tokens[i] && template[i] !== WILD) same++;
    return same / template.length;
  }
  /** Add one entry and return its cluster. */
  add(entry) {
    const tokens = this.tokens(entry.message);
    if (tokens.length === 0) tokens.push("<EMPTY>");
    const node2 = this.leaf(tokens);
    let best = null;
    let bestSim = -1;
    for (const c of node2.clusters) {
      const s = this.similarity(c.template, tokens);
      const wild = c.template.filter((t) => t === WILD).length;
      if (s > bestSim || s === bestSim && best && wild > best.template.filter((t) => t === WILD).length) {
        best = c;
        bestSim = s;
      }
    }
    let cluster;
    if (best && bestSim >= this.st) {
      cluster = best;
      for (let i = 0; i < tokens.length; i++) {
        if (cluster.template[i] !== tokens[i] && cluster.template[i] !== WILD)
          cluster.template[i] = WILD;
      }
    } else {
      cluster = {
        id: this.nextId++,
        template: tokens,
        count: 0,
        levels: {},
        first: null,
        last: null,
        example: clip(entry.raw.trim(), 300),
        values: /* @__PURE__ */ new Map()
      };
      if (entry.firstExtra) cluster.exampleExtra = clip(entry.firstExtra.trim(), 200);
      node2.clusters.push(cluster);
      this.all.push(cluster);
    }
    cluster.count++;
    cluster.levels[entry.level] = (cluster.levels[entry.level] ?? 0) + 1;
    if (entry.time !== null) {
      cluster.first = cluster.first === null ? entry.time : Math.min(cluster.first, entry.time);
      cluster.last = cluster.last === null ? entry.time : Math.max(cluster.last, entry.time);
    }
    const words = entry.message.split(/\s+/).filter(Boolean);
    if (words.length === cluster.template.length) {
      cluster.template.forEach((t, i) => {
        if (t !== WILD && !t.startsWith("<")) return;
        const set = cluster.values.get(i) ?? /* @__PURE__ */ new Set();
        if (set.size < 5) set.add(clip(words[i], 40));
        cluster.values.set(i, set);
      });
    }
    return cluster;
  }
};
function summarizeLog(text, opts = {}) {
  const reader = new LogReader(opts);
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) reader.push(line);
  return reader.finish();
}
var LogReader = class {
  drain;
  pending = null;
  lines = 0;
  entries = 0;
  levels = {};
  first = null;
  last = null;
  constructor(opts = {}) {
    this.drain = new Drain(opts);
  }
  push(line) {
    this.lines++;
    if (line.trim() === "") return;
    if (this.pending && isContinuation(line)) {
      this.pending.extra++;
      if (this.pending.extra === 1) this.pending.firstExtra = line;
      return;
    }
    this.flush();
    this.pending = parseLine(line);
  }
  flush() {
    const e = this.pending;
    if (!e) return;
    this.pending = null;
    this.entries++;
    const level = e.level === "unknown" && e.extra > 0 && /error|exception|fail/i.test(e.message) ? "error" : e.level;
    this.levels[level] = (this.levels[level] ?? 0) + 1;
    if (e.time !== null) {
      this.first = this.first === null ? e.time : Math.min(this.first, e.time);
      this.last = this.last === null ? e.time : Math.max(this.last, e.time);
    }
    this.drain.add({ ...e, level });
  }
  finish() {
    this.flush();
    return {
      lines: this.lines,
      entries: this.entries,
      levels: this.levels,
      first: this.first,
      last: this.last,
      clusters: [...this.drain.all]
    };
  }
};
var SEVERITY = ["fatal", "error", "warn", "info", "debug", "trace", "unknown"];
function worstLevel(c) {
  return SEVERITY.find((l) => (c.levels[l] ?? 0) > 0) ?? "unknown";
}
function rankClusters(clusters) {
  return [...clusters].sort(
    (a, b) => SEVERITY.indexOf(worstLevel(a)) - SEVERITY.indexOf(worstLevel(b)) || b.count - a.count
  );
}
function templateText(c) {
  return c.template.join(" ");
}

// ../kit/src/envscan.ts
function envFileKeys(text) {
  const keys = [];
  const seen = /* @__PURE__ */ new Set();
  let inMultiline = null;
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    if (inMultiline) {
      if (line.includes(inMultiline)) inMultiline = null;
      continue;
    }
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const value = m[2].trim();
    const q = /^(["'`])/.exec(value)?.[1];
    if (q && (value.length === 1 || !value.slice(1).includes(q))) inMultiline = q;
    if (!seen.has(m[1])) {
      seen.add(m[1]);
      keys.push(m[1]);
    }
  }
  return keys;
}
var NAME = "([A-Z_][A-Z0-9_]*)";
var USAGE = [
  // JavaScript / TypeScript
  new RegExp(`process\\.env\\.${NAME}`, "g"),
  new RegExp(`process\\.env\\[\\s*['"\`]${NAME}['"\`]\\s*\\]`, "g"),
  new RegExp(`import\\.meta\\.env\\.${NAME}`, "g"),
  new RegExp(`Deno\\.env\\.get\\(\\s*['"\`]${NAME}['"\`]`, "g"),
  new RegExp(`Bun\\.env\\.${NAME}`, "g"),
  // Python
  new RegExp(`os\\.environ\\[\\s*['"]${NAME}['"]\\s*\\]`, "g"),
  new RegExp(`os\\.environ\\.get\\(\\s*['"]${NAME}['"]`, "g"),
  new RegExp(`os\\.getenv\\(\\s*['"]${NAME}['"]`, "g"),
  new RegExp(`env\\(\\s*['"]${NAME}['"]`, "g"),
  // django-environ, Laravel
  // Go, Rust, Java, C#, Ruby, PHP, Elixir
  new RegExp(`os\\.(?:Getenv|LookupEnv)\\(\\s*"${NAME}"`, "g"),
  new RegExp(`env::var(?:_os)?\\(\\s*"${NAME}"`, "g"),
  new RegExp(`env!\\(\\s*"${NAME}"`, "g"),
  new RegExp(`System\\.getenv\\(\\s*"${NAME}"`, "g"),
  new RegExp(`Environment\\.GetEnvironmentVariable\\(\\s*"${NAME}"`, "g"),
  new RegExp(`ENV\\[\\s*['"]${NAME}['"]\\s*\\]`, "g"),
  new RegExp(`ENV\\.fetch\\(\\s*['"]${NAME}['"]`, "g"),
  new RegExp(`getenv\\(\\s*['"]${NAME}['"]`, "g"),
  new RegExp(`\\$_(?:ENV|SERVER)\\[\\s*['"]${NAME}['"]\\s*\\]`, "g"),
  new RegExp(`System\\.get_env\\(\\s*"${NAME}"`, "g")
];
var INTERPOLATION = new RegExp(`\\$\\{${NAME}(?::?[-?=+][^}]*)?\\}`, "g");
var CODE_EXT = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|py|go|rs|java|kt|kts|scala|cs|rb|php|ex|exs|swift|dart)$/;
var CONFIG_FILE = /(?:^|\/)(?:docker-compose[\w.-]*\.ya?ml|compose[\w.-]*\.ya?ml)$/;
function scanTarget(path) {
  return CODE_EXT.test(path) || CONFIG_FILE.test(path);
}
function envUsages(path, text) {
  const out = /* @__PURE__ */ new Set();
  if (CODE_EXT.test(path))
    for (const re of USAGE) for (const m of text.matchAll(re)) out.add(m[1]);
  if (CONFIG_FILE.test(path)) for (const m of text.matchAll(INTERPOLATION)) out.add(m[1]);
  return out;
}
var PROVIDED = /* @__PURE__ */ new Set([
  "NODE_ENV",
  "PATH",
  "HOME",
  "USER",
  "PWD",
  "SHELL",
  "TMPDIR",
  "TEMP",
  "TMP",
  "CI",
  "PORT",
  "HOSTNAME",
  "LANG",
  "TERM",
  "TZ",
  "APPDATA",
  "LOCALAPPDATA",
  "USERPROFILE",
  "GITHUB_ACTIONS",
  "GITHUB_TOKEN",
  "VERCEL",
  "VERCEL_ENV",
  "VERCEL_URL",
  "NETLIFY",
  "DEV",
  "PROD",
  "MODE",
  "SSR",
  "BASE_URL",
  "DEBUG"
]);
var EXAMPLE_FILES = [
  ".env.example",
  ".env.sample",
  ".env.template",
  ".env.dist",
  ".env.defaults",
  "example.env",
  ".env.local.example"
];
var ENV_FILES = [".env", ".env.local", ".env.development", ".env.development.local"];

// ../kit/src/failures.ts
var num = (s) => s === void 0 ? void 0 : Number.parseInt(s, 10);
var PATH = String.raw`(?:[A-Za-z]:)?[^\s:()'"<>|*?]*?[\w-]\.[A-Za-z][\w]{0,9}`;
var tsc = (lines) => {
  const out = [];
  const a = new RegExp(
    String.raw`^(${PATH})\((\d+),(\d+)\): (error|warning) ([A-Z]+\d+): (.*?)(?: \[[^\]]*\])?$`
  );
  const b = new RegExp(String.raw`^(${PATH}):(\d+):(\d+) - (error|warning) (TS\d+): (.*)$`);
  for (const l of lines) {
    const m = a.exec(l) ?? b.exec(l);
    if (!m) continue;
    out.push({
      kind: m[4] === "warning" ? "warning" : "error",
      source: m[5].startsWith("TS") ? "tsc" : "compiler",
      file: m[1],
      line: num(m[2]),
      col: num(m[3]),
      code: m[5],
      message: m[6].trim(),
      detail: []
    });
  }
  return out;
};
var eslint = (lines) => {
  const out = [];
  let file = null;
  const fileLine = new RegExp(`^(${PATH})$`);
  const finding = /^\s+(\d+):(\d+)\s+(error|warning)\s+(.+?)(?:\s{2,}([@\w/-]+))?$/;
  for (const l of lines) {
    if (fileLine.test(l.trim()) && !l.startsWith(" ")) {
      file = l.trim();
      continue;
    }
    const m = finding.exec(l);
    if (m && file) {
      out.push({
        kind: m[3] === "warning" ? "warning" : "error",
        source: "eslint",
        file,
        line: num(m[1]),
        col: num(m[2]),
        code: m[5],
        message: m[4].trim(),
        detail: []
      });
    } else if (l.trim() === "") file = null;
  }
  return out;
};
var biome = (lines) => {
  const out = [];
  const head = new RegExp(String.raw`^(${PATH}):(\d+):(\d+) (\S+)(?: .*)?━+$`);
  for (let i = 0; i < lines.length; i++) {
    const m = head.exec(lines[i]);
    if (!m) continue;
    let message = "";
    let warn = false;
    for (let j = i + 1; j < Math.min(lines.length, i + 8); j++) {
      const t = lines[j].trim();
      const x = /^([×!ℹ])\s+(.+)$/.exec(t);
      if (x) {
        message = x[2];
        warn = x[1] === "!";
        break;
      }
    }
    out.push({
      kind: warn ? "warning" : "error",
      source: "biome",
      file: m[1],
      line: num(m[2]),
      col: num(m[3]),
      code: m[4],
      message: message || m[4],
      detail: []
    });
  }
  return out;
};
var colon = (lines) => {
  const out = [];
  const re = new RegExp(
    String.raw`^(${PATH}):(\d+):(?:(\d+):)?\s+(?:(error|warning|note|fatal error)\s*:\s*)?(.+)$`
  );
  for (const l of lines) {
    const m = re.exec(l);
    if (!m) continue;
    if (m[4] === "note") continue;
    let message = m[5].trim();
    if (message.startsWith("- ")) continue;
    const warning = m[4] === "warning" || /^\w*Warning\b/.test(message);
    let code;
    const ruff = /^([A-Z]{1,4}\d{2,4})\s+(?:\[\*\]\s+)?(.+)$/.exec(message);
    if (ruff) {
      code = ruff[1];
      message = ruff[2];
    }
    const mypy = /^(.+?)\s+\[([\w-]+)\]$/.exec(message);
    if (mypy) {
      message = mypy[1];
      code = mypy[2];
    }
    out.push({
      kind: warning ? "warning" : "error",
      source: "compiler",
      file: m[1].trim(),
      line: num(m[2]),
      col: num(m[3]),
      code,
      message,
      detail: []
    });
  }
  return out;
};
var pyright = (lines) => {
  const out = [];
  const re = new RegExp(
    String.raw`^\s*(${PATH}):(\d+):(\d+) - (error|warning): (.+?)(?: \((\w+)\))?$`
  );
  for (const l of lines) {
    const m = re.exec(l);
    if (m && !m[1].endsWith(".ts") && !m[1].endsWith(".tsx"))
      out.push({
        kind: m[4] === "warning" ? "warning" : "error",
        source: "pyright",
        file: m[1],
        line: num(m[2]),
        col: num(m[3]),
        code: m[6],
        message: m[5],
        detail: []
      });
  }
  return out;
};
var rust = (lines) => {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(error|warning)(?:\[(E\d+|[\w:]+)\])?: (.+)$/.exec(lines[i]);
    if (!m) continue;
    if (/^(?:could not compile|aborting due to|\d+ warnings? emitted|build failed)/.test(m[3]))
      continue;
    const loc = lines.slice(i + 1, i + 4).map((l) => /^\s*--> (.+?):(\d+):(\d+)$/.exec(l)).find(Boolean);
    if (!loc) continue;
    out.push({
      kind: m[1] === "warning" ? "warning" : "error",
      source: "rustc",
      file: loc[1],
      line: num(loc[2]),
      col: num(loc[3]),
      code: m[2],
      message: m[3],
      detail: []
    });
  }
  for (let i = 0; i < lines.length; i++) {
    const newer = /^thread '(.+?)' panicked at (.+?):(\d+):(\d+):$/.exec(lines[i]);
    const older = /^thread '(.+?)' panicked at '(.*)', (.+?):(\d+):(\d+)$/.exec(lines[i]);
    if (newer) {
      const detail = lines.slice(i + 1, i + 5).filter((l) => l.trim() && !/^note: /.test(l));
      out.push({
        kind: "test",
        source: "cargo test",
        test: newer[1],
        file: newer[2],
        line: num(newer[3]),
        col: num(newer[4]),
        message: detail[0]?.trim() ?? "panicked",
        detail: detail.slice(1, 4).map((l) => l.trim())
      });
    } else if (older) {
      out.push({
        kind: "test",
        source: "cargo test",
        test: older[1],
        file: older[3],
        line: num(older[4]),
        col: num(older[5]),
        message: older[2],
        detail: []
      });
    }
  }
  return out;
};
var goTest = (lines) => {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*--- FAIL: (\S+)/.exec(lines[i]);
    if (!m) continue;
    const detail = [];
    let file;
    let line;
    for (let j = i + 1; j < lines.length && j < i + 20; j++) {
      const l = lines[j];
      if (/^\s*--- (?:FAIL|PASS|SKIP):|^(?:FAIL|ok|PASS)\b|^=== RUN/.test(l)) break;
      const loc = /^\s+(\S+\.go):(\d+): (.*)$/.exec(l);
      if (loc && !file) {
        file = loc[1];
        line = num(loc[2]);
        detail.push(loc[3]);
      } else if (l.trim()) detail.push(l.trim());
    }
    out.push({
      kind: "test",
      source: "go test",
      test: m[1],
      file,
      line,
      message: detail[0] ?? "failed",
      detail: detail.slice(1, 5)
    });
  }
  for (let i = 0; i < lines.length; i++) {
    if (!/^panic: /.test(lines[i])) continue;
    const loc = lines.slice(i + 1, i + 30).map((l) => /^\s+(\S+\.go):(\d+)/.exec(l)).find((x) => x && !x[1].includes("/runtime/"));
    out.push({
      kind: "error",
      source: "go",
      file: loc?.[1],
      line: num(loc?.[2]),
      message: lines[i].trim(),
      detail: []
    });
  }
  return out;
};
var pytest = (lines) => {
  const out = [];
  const blocks = /* @__PURE__ */ new Map();
  for (let i = 0; i < lines.length; i++) {
    const h = /^_{3,} (.+?) _{3,}$/.exec(lines[i]);
    if (!h) continue;
    const detail = [];
    let file;
    let line;
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      if (/^_{3,} .+ _{3,}$/.test(l) || /^={3,}/.test(l)) break;
      const e = /^E\s+(.*)$/.exec(l);
      if (e && e[1].trim()) detail.push(e[1].trim());
      const loc = /^(\S+\.py):(\d+): (\w+)$/.exec(l);
      if (loc) {
        file = loc[1];
        line = num(loc[2]);
      }
    }
    blocks.set(h[1].replace(/^(?:ERROR (?:at|collecting) )/, ""), { detail, file, line });
  }
  for (const l of lines) {
    const f = /^(FAILED|ERROR) (\S+?)(?:::(\S+))?(?: - (.*))?$/.exec(l);
    if (!f) continue;
    const testName = f[3] ?? f[2];
    const short = testName.split("::").pop().replace(/\[.*\]$/, "");
    const block = blocks.get(testName.replace(/::/g, ".")) ?? blocks.get(short) ?? [...blocks.entries()].find(([k]) => k.endsWith(short))?.[1];
    out.push({
      kind: f[1] === "ERROR" ? "error" : "test",
      source: "pytest",
      test: f[3] ? `${f[2]}::${f[3]}` : f[2],
      file: block?.file ?? f[2],
      line: block?.line,
      message: (f[4] ?? block?.detail[0] ?? "failed").trim(),
      detail: (block?.detail ?? []).filter((d) => d !== f[4]).slice(0, 4)
    });
  }
  return out;
};
var INTERESTING = /error|expected|received|assert|to(?:Be|Equal|Match|Contain|Throw)|should|❯|^\s*at\s|\bdiff\b|^[-+] /i;
var jsTests = (lines) => {
  const out = [];
  let currentFile;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const fileHead = /^\s*FAIL\s+(\S+)\s*$/.exec(l);
    if (fileHead) currentFile = fileHead[1];
    const vit = /^\s*FAIL\s+(\S+?)\s+>\s+(.+)$/.exec(l);
    const jest = /^\s*● (?!Console\b)(.+)$/.exec(l);
    if (!vit && !jest) continue;
    const testName = vit ? vit[2].trim() : jest[1].replace(/ › /g, " > ");
    const file = vit ? vit[1] : currentFile;
    const detail = [];
    let loc;
    for (let j = i + 1; j < lines.length && j < i + 40; j++) {
      const x = lines[j];
      if (/^\s*FAIL\s|^\s*● |^ ?⎯{3,}|^\s*(?:Test Files|Tests|Test Suites):/.test(x)) break;
      const at = /(?:❯|at)\s+(?:.*?\()?((?:[A-Za-z]:)?[^\s()]+?\.[cm]?[jt]sx?):(\d+):(\d+)\)?\s*$/.exec(x);
      if (at && !loc && !/node_modules|node:internal/.test(at[1]))
        loc = { file: at[1], line: num(at[2]), col: num(at[3]) };
      const t = x.trim();
      if (t && INTERESTING.test(t) && !/node_modules|node:internal/.test(t) && !/^at\s/.test(t))
        detail.push(t);
    }
    out.push({
      kind: "test",
      source: vit ? "vitest" : "jest",
      test: testName,
      file: loc?.file ?? file,
      line: loc?.line,
      col: loc?.col,
      message: detail[0] ?? "failed",
      detail: detail.slice(1, 5)
    });
  }
  return out;
};
var traceback = (lines) => {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^Traceback \(most recent call last\):/.test(lines[i])) continue;
    let file;
    let line;
    let j = i + 1;
    for (; j < lines.length; j++) {
      const f = /^\s+File "(.+?)", line (\d+)/.exec(lines[j]);
      if (f) {
        if (!/site-packages|<frozen/.test(f[1])) {
          file = f[1];
          line = num(f[2]);
        }
        continue;
      }
      if (/^\S/.test(lines[j])) break;
    }
    const msg = lines[j]?.trim();
    if (msg) out.push({ kind: "error", source: "python", file, line, message: msg, detail: [] });
  }
  return out;
};
var jvm = (lines) => {
  const out = [];
  for (const l of lines) {
    const mvn = /^\[ERROR\] (.+?\.(?:java|kt|scala|groovy)):\[(\d+),(\d+)\] (.+)$/.exec(l);
    if (mvn) {
      out.push({
        kind: "error",
        source: "maven",
        file: mvn[1],
        line: num(mvn[2]),
        col: num(mvn[3]),
        message: mvn[4],
        detail: []
      });
      continue;
    }
    const kt = /^e: (?:file:\/\/)?(.+?\.kts?):(\d+):(\d+) (.+)$/.exec(l);
    if (kt) {
      out.push({
        kind: "error",
        source: "kotlin",
        file: kt[1],
        line: num(kt[2]),
        col: num(kt[3]),
        message: kt[4],
        detail: []
      });
      continue;
    }
    const test = /^\[ERROR\]\s+(?:Failures|Errors)?:?\s*([\w.$]+)\.(\w+):(\d+)\s+(.+)$/.exec(l);
    if (test)
      out.push({
        kind: "test",
        source: "maven",
        test: `${test[1]}.${test[2]}`,
        message: test[4],
        detail: []
      });
    const gradle = /^([\w.$]+) > (.+?) FAILED$/.exec(l.trim());
    if (gradle)
      out.push({
        kind: "test",
        source: "gradle",
        test: `${gradle[1]} > ${gradle[2]}`,
        message: "failed",
        detail: []
      });
  }
  return out;
};
var dotnetTest = (lines) => {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*Failed (\S+) \[/.exec(lines[i]);
    if (!m) continue;
    const detail = [];
    for (let j = i + 1; j < lines.length && j < i + 12; j++) {
      const t = lines[j].trim();
      if (/^(?:Failed|Passed) \S+ \[/.test(t)) break;
      if (t && t !== "Error Message:" && t !== "Stack Trace:") detail.push(t);
    }
    out.push({
      kind: "test",
      source: "dotnet",
      test: m[1],
      message: detail[0] ?? "failed",
      detail: detail.slice(1, 4)
    });
  }
  return out;
};
var annotations = (lines) => lines.map((l) => /^##\[(error|warning)\](.*)$/.exec(l.trim())).filter((m) => !!m).filter((m) => !/^Process completed with exit code/.test(m[2])).map((m) => ({
  kind: m[1] === "warning" ? "warning" : "error",
  source: "actions",
  message: m[2].trim(),
  detail: []
}));
var PARSERS = [
  tsc,
  eslint,
  biome,
  pyright,
  colon,
  rust,
  goTest,
  pytest,
  jsTests,
  traceback,
  jvm,
  dotnetTest,
  annotations
];
function generic(lines) {
  const out = [];
  const bad = /\b(?:error|failed|failure|fatal|exception|panic|cannot|could not|not found|denied|refused|timed? ?out)\b/i;
  const benign = /\b0 (?:errors?|failed|failures)\b|\bno errors?\b|warnings? as errors|--?\w*error/i;
  for (let i = 0; i < lines.length && out.length < 20; i++) {
    const l = lines[i].trim();
    if (!l || !bad.test(l) || benign.test(l)) continue;
    out.push({
      kind: "error",
      source: "output",
      message: clip(l, 240),
      detail: lines.slice(i + 1, i + 3).map((x) => x.trim()).filter(Boolean).map((x) => clip(x, 200))
    });
  }
  return out;
}
function extractFailures(output, opts = {}) {
  const lines = cleanLines(output);
  const seen = /* @__PURE__ */ new Set();
  const found = [];
  for (const p of PARSERS) {
    for (const f of p(lines)) {
      if (f.file) f.file = opts.root ? relativeTo(f.file, opts.root) : f.file.replace(/\\/g, "/");
      const key = `${f.kind}|${f.file ?? ""}|${f.line ?? ""}|${f.test ?? ""}|${f.message}`;
      const loose = `${f.file ?? ""}|${f.line ?? ""}|${f.message}`;
      if (seen.has(key) || f.source === "compiler" && seen.has(loose)) continue;
      seen.add(key);
      seen.add(loose);
      found.push(f);
    }
  }
  const testAt = new Set(
    found.filter((f) => f.kind === "test" && f.file && f.line).map((f) => `${f.file}|${f.line}`)
  );
  const result = found.filter(
    (f) => !(f.source === "compiler" && testAt.has(`${f.file}|${f.line}`))
  );
  return result.length ? result : generic(lines);
}
function tail(output, n = 15) {
  const lines = cleanLines(output).filter((l) => l.trim() !== "");
  return lines.slice(-n);
}
function formatFailures(failures, limits = {}) {
  const perFile = limits.perFile ?? 5;
  const total = limits.total ?? 40;
  const shown = failures.filter((f) => f.kind !== "warning" || limits.warnings);
  const out = [];
  let printed = 0;
  let noted = 0;
  const tests = shown.filter((f) => f.kind === "test");
  for (const t of tests) {
    if (printed >= total) break;
    const where = t.file ? `${t.file}${t.line ? `:${t.line}` : ""}` : "";
    out.push(`\u2717 ${t.test ?? "test"}${where ? `  (${where})` : ""}`);
    out.push(`    ${clip(t.message, 300)}`);
    for (const d of t.detail.slice(0, 3)) out.push(`    ${clip(d, 200)}`);
    printed++;
  }
  const byFile = /* @__PURE__ */ new Map();
  for (const f of shown.filter((x) => x.kind !== "test")) {
    const k = f.file ?? "";
    byFile.set(k, [...byFile.get(k) ?? [], f]);
  }
  for (const [file, list] of byFile) {
    if (printed >= total) break;
    if (file) out.push(file);
    for (const f of list.slice(0, perFile)) {
      if (printed >= total) break;
      const pos = f.line ? `${f.line}${f.col ? `:${f.col}` : ""}` : "";
      const label = [pos, f.kind === "warning" ? "warning" : "", f.code ?? ""].filter(Boolean).join("  ");
      out.push(`  ${label ? `${label}  ` : ""}${clip(f.message, 300)}`);
      for (const d of f.detail.slice(0, 2)) out.push(`      ${d}`);
      printed++;
    }
    if (list.length > perFile) {
      out.push(`  \u2026 ${list.length - perFile} more`);
      noted += list.length - perFile;
    }
  }
  const hidden = shown.length - printed - noted;
  if (hidden > 0) out.push(`\u2026 and ${hidden} more`);
  return out.join("\n");
}
function countLine(failures) {
  const e = failures.filter((f) => f.kind === "error").length;
  const t = failures.filter((f) => f.kind === "test").length;
  const w = failures.filter((f) => f.kind === "warning").length;
  const parts = [
    e ? plural(e, "error") : "",
    t ? plural(t, "failing test") : "",
    w ? plural(w, "warning") : ""
  ].filter(Boolean);
  return parts.join(", ") || "no failures found in the output";
}

// ../kit/src/git.ts
function parseRemote(url) {
  const u = url.trim();
  let host;
  let path;
  const scp = /^(?:[\w.-]+@)?([\w.-]+):(?!\/\/)(.+)$/.exec(u);
  const proto = /^(?:https?|ssh|git|git\+ssh):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/.exec(u);
  if (proto) {
    host = proto[1];
    path = proto[2];
  } else if (scp && !/^[A-Za-z]$/.test(scp[1])) {
    host = scp[1];
    path = scp[2];
  } else return null;
  const parts = path.replace(/\.git\/?$/, "").replace(/\/+$/, "").split("/").filter(Boolean);
  if (parts.length < 2) return null;
  const repo = parts.pop();
  const owner = parts.join("/");
  const webHost = host.replace(/^ssh\./, "");
  return { host: webHost, owner, repo, web: `https://${webHost}/${owner}/${repo}` };
}
function isGitHub(r) {
  return !!r && /(?:^|\.)github\.com$/i.test(r.host);
}
function parseStatusZ(text) {
  const parts = text.split("\0");
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.length < 4) continue;
    const e = { index: p[0], worktree: p[1], path: p.slice(3) };
    if (e.index === "R" || e.index === "C") e.from = parts[++i];
    out.push(e);
  }
  return out;
}
var LOG_FORMAT = "%x1e%H%x1f%s%x1f%an%x1f%ae%x1f%aI%x1f%D%x1f%b%x1f";
function parseLog(text) {
  const out = [];
  for (const chunk of text.split("")) {
    if (!chunk.trim()) continue;
    const f = chunk.split("");
    if (f.length < 8) continue;
    const files = (f[7] ?? "").split("\n").map((s) => s.trim()).filter(Boolean);
    out.push({
      hash: f[0].trim(),
      subject: f[1] ?? "",
      author: f[2] ?? "",
      email: f[3] ?? "",
      date: f[4] ?? "",
      refs: (f[5] ?? "").split(",").map((s) => s.trim()).filter(Boolean),
      body: (f[6] ?? "").trim(),
      files
    });
  }
  return out;
}
function tagStyle(tags) {
  const counts = /* @__PURE__ */ new Map();
  for (const t of tags) {
    const m = /^(.*?)(\d+\.\d+\.\d+(?:[-+][\w.]+)?)$/.exec(t.trim());
    if (m) counts.set(m[1], (counts.get(m[1]) ?? 0) + 1);
  }
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  return { prefix: best ? best[0] : "v" };
}
function versionFromTag(tag, style) {
  if (!tag.startsWith(style.prefix)) return null;
  const v = tag.slice(style.prefix.length);
  return /^\d+\.\d+\.\d+(?:[-+][\w.]+)?$/.test(v) ? v : null;
}
function parseCatFileBatch(stdout) {
  const buf = Buffer.from(stdout, "utf8");
  const out = [];
  let i = 0;
  while (i < buf.length) {
    const nl = buf.indexOf(10, i);
    if (nl === -1) break;
    const header = buf.subarray(i, nl).toString("utf8");
    i = nl + 1;
    const m = /^\S+ \S+ (\d+)$/.exec(header);
    if (!m) {
      if (header.trim()) out.push(null);
      continue;
    }
    const size = Number(m[1]);
    out.push(buf.subarray(i, i + size).toString("utf8"));
    i += size + 1;
  }
  return out;
}

// ../kit/src/imports.ts
var JS_EXT = /\.(?:[cm]?[jt]sx?|vue|svelte)$/;
function importSpecifiers(path, text) {
  const out = /* @__PURE__ */ new Set();
  if (JS_EXT.test(path)) {
    for (const m of text.matchAll(
      /(?:^|[\s;})])(?:import|export)\s+(?:type\s+)?(?:[^'"`;]*?\sfrom\s+)?['"]([^'"\n]+)['"]/g
    ))
      out.add(m[1]);
    for (const m of text.matchAll(/\b(?:require|import)\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g))
      out.add(m[1]);
    for (const m of text.matchAll(/\bvi\.mock\s*\(\s*['"]([^'"\n]+)['"]/g)) out.add(m[1]);
  } else if (/\.pyi?$/.test(path)) {
    for (const m of text.matchAll(/^\s*from\s+(\.*[\w.]*)\s+import\s+([^\n#]+)/gm)) {
      const base = m[1];
      if (/^\.+$/.test(base))
        for (const n of m[2].replace(/[()]/g, "").split(","))
          out.add(`${base}${n.trim().split(/\s+/)[0]}`);
      else out.add(base);
    }
    for (const m of text.matchAll(/^\s*import\s+([\w.]+(?:\s*,\s*[\w.]+)*)/gm))
      for (const n of m[1].split(",")) out.add(n.trim());
  } else if (path.endsWith(".go")) {
    for (const m of text.matchAll(/^import\s+(?:\w+\s+)?"([^"]+)"/gm)) out.add(m[1]);
    for (const block of text.matchAll(/^import\s*\(([\s\S]*?)\)/gm))
      for (const m of block[1].matchAll(/"([^"]+)"/g)) out.add(m[1]);
  }
  return [...out];
}
var JS_TRY = [
  "",
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".vue",
  ".svelte",
  "/index.ts",
  "/index.tsx",
  "/index.js",
  "/index.jsx",
  "/index.mjs"
];
function normalize(p) {
  const out = [];
  for (const seg of p.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return out.join("/");
}
var dirOf = (p) => p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
function tryJs(base, files) {
  const b = normalize(base);
  for (const ext of JS_TRY) {
    const c = (b + ext).replace(/^\//, "");
    if (c && files.has(c)) return c;
  }
  const m = /^(.*)\.(m|c)?jsx?$/.exec(b);
  if (m) {
    for (const ext of [`.${m[2] ?? ""}ts`, ".tsx"]) if (files.has(m[1] + ext)) return m[1] + ext;
  }
  return null;
}
function resolveImport(from, spec, ctx) {
  const { files } = ctx;
  if (JS_EXT.test(from)) {
    if (spec.startsWith(".")) {
      const hit = tryJs(`${dirOf(from)}/${spec}`, files);
      return hit ? [hit] : [];
    }
    for (const [alias, targets] of Object.entries(ctx.aliases ?? {})) {
      const star = alias.endsWith("*");
      const prefix = star ? alias.slice(0, -1) : alias;
      if (star ? !spec.startsWith(prefix) : spec !== alias) continue;
      const rest = star ? spec.slice(prefix.length) : "";
      for (const t of targets) {
        const hit = tryJs(t.replace("*", rest), files);
        if (hit) return [hit];
      }
    }
    for (const [name, dir] of Object.entries(ctx.packages ?? {})) {
      if (spec !== name && !spec.startsWith(`${name}/`)) continue;
      const sub = spec.slice(name.length).replace(/^\//, "");
      for (const base of sub ? [`${dir}/src/${sub}`, `${dir}/${sub}`] : [`${dir}/src/index`, `${dir}/index`, `${dir}/src/main`]) {
        const hit = tryJs(base, files);
        if (hit) return [hit];
      }
    }
    return [];
  }
  if (/\.pyi?$/.test(from)) {
    const dots = /^\.*/.exec(spec)[0].length;
    const mod = spec.slice(dots).replace(/\./g, "/");
    const bases = [];
    if (dots > 0) {
      let d = dirOf(from);
      for (let i = 1; i < dots; i++) d = dirOf(d);
      bases.push(d);
    } else bases.push("", "src", dirOf(from));
    for (const b of bases) {
      const p = normalize(b ? `${b}/${mod}` : mod);
      if (!p) continue;
      for (const cand of [`${p}.py`, `${p}/__init__.py`, `${p}.pyi`])
        if (files.has(cand)) return [cand];
    }
    return [];
  }
  if (from.endsWith(".go") && ctx.goModule && (spec === ctx.goModule || spec.startsWith(`${ctx.goModule}/`))) {
    const dir = spec.slice(ctx.goModule.length).replace(/^\//, "");
    return [...files].filter(
      (f) => f.endsWith(".go") && !f.endsWith("_test.go") && dirOf(f) === dir
    );
  }
  return [];
}
function buildImportGraph(sources, ctx) {
  const g = /* @__PURE__ */ new Map();
  for (const s of sources) {
    const deps = /* @__PURE__ */ new Set();
    for (const spec of importSpecifiers(s.path, s.text))
      for (const r of resolveImport(s.path, spec, ctx)) if (r !== s.path) deps.add(r);
    if (s.path.endsWith(".go")) {
      for (const f of ctx.files)
        if (f !== s.path && f.endsWith(".go") && !f.endsWith("_test.go") && dirOf(f) === dirOf(s.path))
          deps.add(f);
    }
    g.set(s.path, deps);
  }
  return g;
}
function dependents(graph, changed) {
  const reverse = /* @__PURE__ */ new Map();
  for (const [file, deps] of graph)
    for (const d of deps) {
      const s = reverse.get(d) ?? /* @__PURE__ */ new Set();
      s.add(file);
      reverse.set(d, s);
    }
  const seen = new Set(changed);
  const queue = [...changed];
  while (queue.length) {
    const f = queue.pop();
    for (const user of reverse.get(f) ?? []) {
      if (seen.has(user)) continue;
      seen.add(user);
      queue.push(user);
    }
  }
  return seen;
}
function tsconfigAliases(text) {
  try {
    const clean = text.replace(
      /("(?:\\.|[^"\\])*")|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
      (_, str) => str ?? ""
    ).replace(/,\s*([}\]])/g, "$1");
    const json = JSON.parse(clean);
    const base = (json.compilerOptions?.baseUrl ?? ".").replace(/^\.\/?/, "").replace(/\/$/, "");
    const out = {};
    for (const [k, v] of Object.entries(json.compilerOptions?.paths ?? {}))
      out[k] = v.map((t) => normalize(base ? `${base}/${t}` : t.replace(/^\.\//, "")));
    return out;
  } catch {
    return {};
  }
}
function workspacePackages(manifests) {
  const out = {};
  for (const m of manifests) {
    if (!m.path.endsWith("package.json") || m.path === "package.json" || m.path.includes("node_modules/"))
      continue;
    try {
      const name = JSON.parse(m.text).name;
      if (typeof name === "string" && name) out[name] = dirOf(m.path);
    } catch {
    }
  }
  return out;
}
function goModulePath(text) {
  return /^\s*module\s+(\S+)/m.exec(text)?.[1] ?? null;
}

// ../kit/src/lang.ts
var BY_EXT = {
  ts: "TypeScript",
  tsx: "TypeScript",
  mts: "TypeScript",
  cts: "TypeScript",
  js: "JavaScript",
  jsx: "JavaScript",
  mjs: "JavaScript",
  cjs: "JavaScript",
  vue: "Vue",
  svelte: "Svelte",
  astro: "Astro",
  py: "Python",
  pyi: "Python",
  go: "Go",
  rs: "Rust",
  java: "Java",
  kt: "Kotlin",
  kts: "Kotlin",
  scala: "Scala",
  cs: "C#",
  fs: "F#",
  rb: "Ruby",
  php: "PHP",
  swift: "Swift",
  m: "Objective-C",
  c: "C",
  h: "C",
  cc: "C++",
  cpp: "C++",
  cxx: "C++",
  hpp: "C++",
  dart: "Dart",
  ex: "Elixir",
  exs: "Elixir",
  erl: "Erlang",
  hs: "Haskell",
  lua: "Lua",
  r: "R",
  jl: "Julia",
  sql: "SQL",
  sh: "Shell",
  bash: "Shell",
  zsh: "Shell",
  ps1: "PowerShell",
  html: "HTML",
  css: "CSS",
  scss: "CSS",
  sass: "CSS",
  less: "CSS",
  md: "Markdown",
  mdx: "Markdown",
  json: "JSON",
  yaml: "YAML",
  yml: "YAML",
  toml: "TOML",
  ipynb: "Notebook"
};
var CODE = /* @__PURE__ */ new Set([
  "TypeScript",
  "JavaScript",
  "Vue",
  "Svelte",
  "Astro",
  "Python",
  "Go",
  "Rust",
  "Java",
  "Kotlin",
  "Scala",
  "C#",
  "F#",
  "Ruby",
  "PHP",
  "Swift",
  "Objective-C",
  "C",
  "C++",
  "Dart",
  "Elixir",
  "Erlang",
  "Haskell",
  "Lua",
  "R",
  "Julia",
  "SQL",
  "Shell",
  "PowerShell"
]);
function languageOf(path) {
  const m = /\.([A-Za-z0-9]+)$/.exec(path);
  if (!m) return /(?:^|\/)(?:Dockerfile|Makefile|justfile)$/.test(path) ? "Build" : null;
  return BY_EXT[m[1].toLowerCase()] ?? null;
}
function isCode(path) {
  const l = languageOf(path);
  return l !== null && CODE.has(l);
}
function areaOf(path) {
  const parts = path.replace(/\\/g, "/").split("/");
  if (parts.length === 1) return "(root)";
  if (/^(?:packages|apps|libs|services|crates|modules|plugins|cmd|internal|pkg|projects|components)$/.test(
    parts[0]
  ) && parts.length > 2)
    return `${parts[0]}/${parts[1]}`;
  return parts[0];
}

// ../kit/src/project.ts
var readJson = async (io, p) => {
  try {
    return JSON.parse(await io.read(p));
  } catch {
    return null;
  }
};
var readText = async (io, p) => await io.exists(p) ? io.read(p).catch(() => "") : "";
var any = async (io, paths) => {
  for (const p of paths) if (await io.exists(p)) return p;
  return null;
};
async function node(io) {
  const pkg = await readJson(io, "package.json");
  if (!pkg) return null;
  let pm = "npm";
  const declared = typeof pkg.packageManager === "string" ? /^(npm|pnpm|yarn|bun)@/.exec(pkg.packageManager)?.[1] : null;
  if (declared) pm = declared;
  else if (await io.exists("pnpm-lock.yaml")) pm = "pnpm";
  else if (await io.exists("yarn.lock")) pm = "yarn";
  else if (await io.exists("bun.lock") || await io.exists("bun.lockb")) pm = "bun";
  const scripts = pkg.scripts ?? {};
  const deps = {
    ...pkg.dependencies ?? {},
    ...pkg.devDependencies ?? {}
  };
  const has = (d) => d in deps;
  const run = (s) => `${pm} run ${s}`;
  const exec = (bin, args) => pm === "pnpm" ? `pnpm exec ${bin} ${args}` : pm === "yarn" ? `yarn ${bin} ${args}` : pm === "bun" ? `bunx ${bin} ${args}` : `npx --no-install ${bin} ${args}`;
  const script = (...names) => names.find((n) => typeof scripts[n] === "string" && scripts[n].trim() !== "");
  const cmds = [];
  const add = (task, label, command, via) => cmds.push({ task, ecosystem: "node", label, command, via });
  const fromScript = (task, ...names) => {
    const s = script(...names);
    if (s) add(task, `${pm} run ${s}`, run(s), "script");
    return !!s;
  };
  const biome2 = has("@biomejs/biome") || await any(io, ["biome.json", "biome.jsonc"]) !== null;
  const prettier = has("prettier") && (await any(io, [
    ".prettierrc",
    ".prettierrc.json",
    ".prettierrc.yaml",
    ".prettierrc.yml",
    ".prettierrc.js",
    ".prettierrc.cjs",
    ".prettierrc.mjs",
    "prettier.config.js",
    "prettier.config.mjs",
    "prettier.config.cjs",
    ".prettierrc.toml"
  ]) !== null || "prettier" in pkg);
  const eslint2 = has("eslint") && await any(io, [
    "eslint.config.js",
    "eslint.config.mjs",
    "eslint.config.cjs",
    "eslint.config.ts",
    ".eslintrc",
    ".eslintrc.js",
    ".eslintrc.cjs",
    ".eslintrc.json",
    ".eslintrc.yml",
    ".eslintrc.yaml"
  ]) !== null;
  if (!fromScript("format", "format", "fmt", "format:write", "prettier:write")) {
    if (biome2 && has("@biomejs/biome"))
      add("format", "biome format", exec("biome", "format --write ."), "tool");
    else if (prettier) add("format", "prettier", exec("prettier", "--write ."), "tool");
  }
  if (!fromScript(
    "format-check",
    "format:check",
    "fmt:check",
    "check:format",
    "prettier:check",
    "format-check"
  )) {
    if (biome2 && has("@biomejs/biome"))
      add("format-check", "biome format", exec("biome", "format ."), "tool");
    else if (prettier)
      add("format-check", "prettier --check", exec("prettier", "--check ."), "tool");
  }
  const lintScript = script("lint");
  if (lintScript) add("lint", `${pm} run lint`, run("lint"), "script");
  else if (biome2 && has("@biomejs/biome"))
    add("lint", "biome lint", exec("biome", "lint ."), "tool");
  else if (eslint2) add("lint", "eslint", exec("eslint", "."), "tool");
  if (!fromScript("lint-fix", "lint:fix", "lint-fix", "fix", "lint:write")) {
    const body = lintScript ? scripts[lintScript] : "";
    const extra = (s) => pm === "npm" ? ` -- ${s}` : ` ${s}`;
    if (/^\s*eslint\b/.test(body))
      add("lint-fix", `${pm} run lint --fix`, run("lint") + extra("--fix"), "script");
    else if (/^\s*biome\s+(?:lint|check)\b/.test(body))
      add("lint-fix", `${pm} run lint --write`, run("lint") + extra("--write"), "script");
    else if (biome2 && has("@biomejs/biome"))
      add("lint-fix", "biome lint --write", exec("biome", "lint --write ."), "tool");
    else if (eslint2) add("lint-fix", "eslint --fix", exec("eslint", ". --fix"), "tool");
  }
  if (!fromScript(
    "typecheck",
    "typecheck",
    "type-check",
    "types",
    "check-types",
    "check:types",
    "types:check",
    "tsc",
    "lint:types"
  )) {
    if (has("typescript") && await io.exists("tsconfig.json"))
      add("typecheck", "tsc --noEmit", exec("tsc", "--noEmit"), "tool");
  }
  const test = script("test");
  if (test && !/no test specified/.test(scripts.test ?? ""))
    add("test", `${pm} test`, pm === "npm" ? "npm test" : `${pm} test`, "script");
  fromScript("build", "build");
  add("install", `${pm} install`, `${pm} install`, "tool");
  return { pm, cmds };
}
async function python(io, platform) {
  const markers = await any(io, [
    "pyproject.toml",
    "setup.py",
    "setup.cfg",
    "requirements.txt",
    "Pipfile"
  ]);
  if (!markers) return null;
  const pyproject = await readText(io, "pyproject.toml");
  const text = [
    pyproject,
    await readText(io, "setup.cfg"),
    await readText(io, "requirements.txt"),
    await readText(io, "requirements-dev.txt"),
    await readText(io, "dev-requirements.txt"),
    await readText(io, "requirements/dev.txt"),
    await readText(io, "Pipfile")
  ].join("\n");
  const mentions = (name) => new RegExp(`(?:^|[\\s"'\\[,])${name}(?:[\\s"'<>=!~;\\[,\\]]|$)`, "m").test(text);
  let prefix = "";
  if (await io.exists("uv.lock")) prefix = "uv run ";
  else if (await io.exists("poetry.lock") || /\[tool\.poetry\]/.test(pyproject))
    prefix = "poetry run ";
  else if (await io.exists("pdm.lock")) prefix = "pdm run ";
  else if (await io.exists("Pipfile")) prefix = "pipenv run ";
  else if (await io.exists(".venv/bin")) prefix = ".venv/bin/";
  else if (await io.exists(".venv/Scripts")) prefix = ".venv/Scripts/";
  const py = platform === "win32" ? "python" : "python3";
  const mod = (m, args) => prefix && !prefix.startsWith(".venv") ? `${prefix}${m} ${args}` : prefix ? `${prefix}${m} ${args}` : `${py} -m ${m} ${args}`;
  const cmds = [];
  const add = (task, label, command) => cmds.push({ task, ecosystem: "python", label, command: command.trim(), via: "tool" });
  const ruff = mentions("ruff") || await any(io, ["ruff.toml", ".ruff.toml"]) !== null || /\[tool\.ruff/.test(pyproject);
  if (ruff) {
    add("format", "ruff format", mod("ruff", "format ."));
    add("format-check", "ruff format --check", mod("ruff", "format --check ."));
    add("lint", "ruff check", mod("ruff", "check ."));
    add("lint-fix", "ruff check --fix", mod("ruff", "check --fix ."));
  } else {
    if (mentions("black") || /\[tool\.black\]/.test(pyproject)) {
      add("format", "black", mod("black", "."));
      add("format-check", "black --check", mod("black", "--check ."));
    }
    if (mentions("flake8") || await io.exists(".flake8"))
      add("lint", "flake8", mod("flake8", "."));
  }
  const mypyConfigured = /\[tool\.mypy\]/.test(pyproject) || await io.exists("mypy.ini") || /\[mypy\]/.test(text);
  if (mypyConfigured || mentions("mypy")) {
    const files = /^\s*files\s*=/m.test(text) ? "" : await io.exists("src") ? "src" : ".";
    add("typecheck", "mypy", mod("mypy", files));
  } else if (await io.exists("pyrightconfig.json") || /\[tool\.pyright\]/.test(pyproject)) {
    add("typecheck", "pyright", `${prefix.startsWith(".venv") || !prefix ? "" : prefix}pyright`);
  }
  const pytest2 = mentions("pytest") || /\[tool\.pytest/.test(pyproject) || await any(io, ["pytest.ini", "conftest.py", "tests/conftest.py"]) !== null;
  if (pytest2) add("test", "pytest", mod("pytest", "-q"));
  else if (await io.exists("tests") || await io.exists("test"))
    add(
      "test",
      "unittest",
      `${prefix.startsWith(".venv") ? `${prefix}python` : py} -m unittest discover`
    );
  if (prefix === "uv run ") add("install", "uv sync", "uv sync");
  else if (prefix === "poetry run ") add("install", "poetry install", "poetry install");
  else if (await io.exists("requirements.txt"))
    add("install", "pip install", `${py} -m pip install -r requirements.txt`);
  return cmds;
}
async function rust2(io) {
  if (!await io.exists("Cargo.toml")) return null;
  const c = (task, label, command) => ({
    task,
    ecosystem: "rust",
    label,
    command,
    via: "tool"
  });
  return [
    c("format", "cargo fmt", "cargo fmt"),
    c("format-check", "cargo fmt --check", "cargo fmt --check"),
    c("lint", "cargo clippy", "cargo clippy --all-targets"),
    c(
      "lint-fix",
      "cargo clippy --fix",
      "cargo clippy --fix --allow-dirty --allow-staged --all-targets"
    ),
    c("test", "cargo test", "cargo test"),
    c("build", "cargo build", "cargo build")
  ];
}
async function go(io) {
  if (!await io.exists("go.mod")) return null;
  const c = (task, label, command, extra = {}) => ({ task, ecosystem: "go", label, command, via: "tool", ...extra });
  const out = [
    c("format", "go fmt", "go fmt ./..."),
    c("format-check", "gofmt -l", "gofmt -l .", {
      failWhenOutput: { ignore: "^(?:vendor|testdata)/" }
    }),
    c("lint", "go vet", "go vet ./..."),
    c("test", "go test", "go test ./..."),
    c("build", "go build", "go build ./...")
  ];
  if (await any(io, [".golangci.yml", ".golangci.yaml", ".golangci.toml", ".golangci.json"])) {
    out.push(c("lint", "golangci-lint", "golangci-lint run"));
    out.push(c("lint-fix", "golangci-lint --fix", "golangci-lint run --fix"));
  }
  return out;
}
async function deno(io) {
  if (!await any(io, ["deno.json", "deno.jsonc"]) || await io.exists("package.json"))
    return null;
  const c = (task, label, command) => ({
    task,
    ecosystem: "deno",
    label,
    command,
    via: "tool"
  });
  return [
    c("format", "deno fmt", "deno fmt"),
    c("format-check", "deno fmt --check", "deno fmt --check"),
    c("lint", "deno lint", "deno lint"),
    c("test", "deno test", "deno test")
  ];
}
async function jvm2(io) {
  const c = (eco, task, label, command) => ({
    task,
    ecosystem: eco,
    label,
    command,
    via: "tool"
  });
  if (await io.exists("pom.xml")) {
    const mvn = await io.exists("mvnw") ? "./mvnw" : "mvn";
    const pom = await readText(io, "pom.xml");
    const out = [
      c("maven", "test", "mvn test", `${mvn} -q -B test`),
      c("maven", "build", "mvn package", `${mvn} -q -B -DskipTests package`)
    ];
    if (/spotless-maven-plugin/.test(pom)) {
      out.push(c("maven", "format", "spotless:apply", `${mvn} -q -B spotless:apply`));
      out.push(c("maven", "format-check", "spotless:check", `${mvn} -q -B spotless:check`));
    }
    return out;
  }
  const build = await any(io, ["build.gradle.kts", "build.gradle"]);
  if (build) {
    const g = await io.exists("gradlew") ? "./gradlew" : "gradle";
    const text = await readText(io, build);
    const out = [
      c("gradle", "test", "gradle test", `${g} test`),
      c("gradle", "build", "gradle assemble", `${g} assemble`)
    ];
    if (/spotless/.test(text)) {
      out.push(c("gradle", "format", "spotlessApply", `${g} spotlessApply`));
      out.push(c("gradle", "format-check", "spotlessCheck", `${g} spotlessCheck`));
    }
    return out;
  }
  return null;
}
async function dotnet(io) {
  const root = await io.list(".").catch(() => []);
  if (!root.some((e) => /\.(?:sln|slnx|csproj|fsproj|vbproj)$/.test(e.name))) return null;
  const c = (task, label, command) => ({
    task,
    ecosystem: "dotnet",
    label,
    command,
    via: "tool"
  });
  return [
    c("format", "dotnet format", "dotnet format"),
    c("format-check", "dotnet format --verify-no-changes", "dotnet format --verify-no-changes"),
    c("build", "dotnet build", "dotnet build"),
    c("test", "dotnet test", "dotnet test")
  ];
}
async function ruby(io) {
  if (!await io.exists("Gemfile")) return null;
  const gems = `${await readText(io, "Gemfile")}
${await readText(io, "Gemfile.lock")}`;
  const c = (task, label, command) => ({
    task,
    ecosystem: "ruby",
    label,
    command,
    via: "tool"
  });
  const out = [];
  if (/\brubocop\b/.test(gems)) {
    out.push(c("lint", "rubocop", "bundle exec rubocop"));
    out.push(c("lint-fix", "rubocop -a", "bundle exec rubocop -a"));
  }
  if (await io.exists("spec") && /\brspec\b/.test(gems))
    out.push(c("test", "rspec", "bundle exec rspec"));
  else if (await io.exists("test")) out.push(c("test", "rake test", "bundle exec rake test"));
  out.push(c("install", "bundle install", "bundle install"));
  return out;
}
async function php(io) {
  const composer = await readJson(io, "composer.json");
  if (!composer) return null;
  const scripts = composer.scripts ?? {};
  const c = (task, label, command, via = "tool") => ({ task, ecosystem: "php", label, command, via });
  const out = [];
  if ("test" in scripts) out.push(c("test", "composer test", "composer test", "script"));
  else if (await any(io, ["phpunit.xml", "phpunit.xml.dist"]))
    out.push(c("test", "phpunit", "vendor/bin/phpunit"));
  if (await any(io, ["phpstan.neon", "phpstan.neon.dist"]))
    out.push(c("lint", "phpstan", "vendor/bin/phpstan analyse"));
  if (await any(io, [".php-cs-fixer.php", ".php-cs-fixer.dist.php"])) {
    out.push(c("format", "php-cs-fixer", "vendor/bin/php-cs-fixer fix"));
    out.push(
      c("format-check", "php-cs-fixer --dry-run", "vendor/bin/php-cs-fixer fix --dry-run --diff")
    );
  }
  out.push(c("install", "composer install", "composer install"));
  return out;
}
var RUNNER_TASKS = {
  test: "test",
  tests: "test",
  lint: "lint",
  fmt: "format",
  format: "format",
  typecheck: "typecheck",
  "type-check": "typecheck",
  build: "build"
};
function runnerTargets(text, kind) {
  const re = kind === "make" ? /^([A-Za-z0-9][\w.-]*)\s*:(?!=)/gm : /^@?([A-Za-z0-9][\w-]*)(?:\s+[^:\n]*)?:(?!=)/gm;
  return [...new Set([...text.matchAll(re)].map((m) => m[1]))];
}
async function runners(io) {
  const out = [];
  for (const [file, kind] of [
    ["Makefile", "make"],
    ["makefile", "make"],
    ["justfile", "just"],
    ["Justfile", "just"]
  ]) {
    if (!await io.exists(file)) continue;
    const targets = runnerTargets(await readText(io, file), kind);
    for (const t of targets) {
      const task = RUNNER_TASKS[t];
      if (task)
        out.push({
          task,
          ecosystem: kind,
          label: `${kind} ${t}`,
          command: `${kind} ${t}`,
          via: "runner"
        });
    }
    break;
  }
  return out;
}
async function detectProject(io, platform = "linux") {
  const ecosystems = [];
  const commands = [];
  let packageManager = null;
  const js = await node(io);
  if (js) {
    ecosystems.push("node");
    packageManager = js.pm;
    commands.push(...js.cmds);
  }
  for (const [name, found] of [
    ["deno", await deno(io)],
    ["python", await python(io, platform)],
    ["rust", await rust2(io)],
    ["go", await go(io)],
    ["jvm", await jvm2(io)],
    ["dotnet", await dotnet(io)],
    ["ruby", await ruby(io)],
    ["php", await php(io)]
  ]) {
    if (!found) continue;
    ecosystems.push(name);
    commands.push(...found);
  }
  const covered = new Set(commands.map((c) => c.task));
  for (const r of await runners(io)) {
    if (covered.has(r.task)) continue;
    commands.push(r);
    if (!ecosystems.includes(r.ecosystem)) ecosystems.push(r.ecosystem);
  }
  return { ecosystems, packageManager, commands };
}
function commandsFor(info, task) {
  return info.commands.filter((c) => c.task === task);
}
function looksMissing(output, exitCode) {
  if (exitCode === 0) return false;
  if (exitCode === 127) return true;
  return /: not found\s*$|command not found|is not recognized as an internal or external command|no such (?:command|subcommand)|not found in PATH|ENOENT|could not determine executable to run|Cannot find module ['"][^'"]*(?:biome|eslint|prettier|typescript|vitest|jest)|No module named (?:pytest|ruff|mypy|black|flake8)|error: no such command: `\w+`|executable file not found/i.test(
    output
  );
}

// ../kit/src/rename.ts
function splitWords(text) {
  return text.split(/[^A-Za-z0-9]+/).flatMap((part) => part.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/g) ?? []).filter(Boolean);
}
function styleOf(word) {
  if (/^[A-Z0-9]+$/.test(word) && /[A-Z]/.test(word) && word.length > 1) return "upper";
  if (/^[A-Z]/.test(word)) return "capital";
  return "lower";
}
function applyStyle(word, style) {
  if (style === "upper") return word.toUpperCase();
  if (style === "capital") return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
  return word.toLowerCase();
}
function pluralize(word) {
  const w = word.toLowerCase();
  if (/(?:s|x|z|ch|sh)$/.test(w)) return `${word}es`;
  if (/[^aeiou]y$/.test(w)) return `${word.slice(0, -1)}ies`;
  return `${word}s`;
}
function pieces(token) {
  const out = [];
  const re = /([_-]*)([A-Za-z0-9]+)/g;
  for (const part of token.matchAll(re)) {
    const words = part[2].match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/g) ?? [];
    words.forEach((w, i) => {
      out.push({ sep: i === 0 ? part[1] : "", word: w });
    });
  }
  return out;
}
function loneStyleFor(path) {
  if (/\.(?:py|pyi|rb|rs|ex|exs|sql|erl|lua)$/.test(path)) return "snake";
  if (/\.(?:css|scss|sass|less|styl)$/.test(path)) return "kebab";
  return void 0;
}
function renameRule(from, to, plurals = true) {
  const f = splitWords(from);
  const t = splitWords(to);
  if (f.length === 0 || t.length === 0)
    throw new Error("Both names need at least one letter or digit");
  return { from: f, to: t, plurals, toTyped: to };
}
function renameToken(token, rule) {
  const ps = pieces(token);
  const from = rule.from.map((w) => w.toLowerCase());
  const lastPlural = pluralize(from[from.length - 1]);
  const tokenUpper = /[A-Z]/.test(token) && !/[a-z]/.test(token);
  const tokenSep = ps.slice(1).find((p) => p.sep)?.sep ?? "";
  let changed = false;
  const out = [];
  for (let i = 0; i < ps.length; ) {
    let plural2 = false;
    const ok = i + from.length <= ps.length && from.every((w, k) => {
      const piece = ps[i + k];
      if (k > 0 && piece.sep !== ps[i + 1].sep) return false;
      const have = piece.word.toLowerCase();
      if (have === w) return true;
      if (k === from.length - 1 && rule.plurals !== false && have === lastPlural) {
        plural2 = true;
        return true;
      }
      return false;
    });
    if (!ok) {
      out.push(ps[i]);
      i++;
      continue;
    }
    changed = true;
    const matched = ps.slice(i, i + from.length);
    const styles = matched.map((p) => styleOf(p.word));
    const upper = tokenUpper || styles.every((st) => st === "upper");
    const whole = matched.length === ps.length;
    let words;
    let sep;
    if (upper) {
      words = rule.to.map((w) => w.toUpperCase());
      sep = (matched.length > 1 ? matched[1].sep : tokenSep) || "_";
    } else if (whole && from.length === 1 && rule.toTyped && styles[0] === "lower") {
      const lone = rule.loneStyle === "snake" ? "_" : rule.loneStyle === "kebab" ? "-" : null;
      const typed = lone ? rule.to.map((w, k) => ({ sep: k === 0 ? "" : lone, word: w.toLowerCase() })) : /\s/.test(rule.toTyped.trim()) ? rule.to.map((w, k) => ({ sep: "", word: k === 0 ? w : applyStyle(w, "capital") })) : pieces(rule.toTyped);
      words = typed.map((p, k) => k === 0 ? p.word.toLowerCase() : p.word);
      sep = "";
      const typedSeps = typed.map((p) => p.sep);
      if (plural2) words[words.length - 1] = pluralize(words[words.length - 1]);
      words.forEach((w, k) => {
        out.push({ sep: k === 0 ? matched[0].sep : typedSeps[k], word: w });
      });
      i += from.length;
      continue;
    } else {
      sep = matched.length > 1 ? matched[1].sep : tokenSep;
      words = rule.to.map((w, k) => {
        if (k === 0) return applyStyle(w, styles[0]);
        if (sep === "") return applyStyle(w, "capital");
        return applyStyle(w, styles[Math.min(k, styles.length - 1)]);
      });
    }
    if (plural2)
      words[words.length - 1] = upper ? pluralize(words[words.length - 1]).toUpperCase() : pluralize(words[words.length - 1]);
    words.forEach((w, k) => {
      out.push({ sep: k === 0 ? matched[0].sep : sep, word: w });
    });
    i += from.length;
  }
  if (!changed) return null;
  const lead = /^[_-]*/.exec(token)[0];
  const body = out.map((p, k) => k === 0 ? p.word : p.sep + p.word).join("");
  return lead + body;
}
var TOKEN = /[A-Za-z0-9]+(?:[_-]+[A-Za-z0-9]+)*/g;
function renameInText(text, rule) {
  const changes = /* @__PURE__ */ new Map();
  let count = 0;
  const first = rule.from[0].toLowerCase();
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
function renamePath(path, rule) {
  return path.split("/").map((seg) => {
    const dot = seg.indexOf(".", 1);
    const stem = dot === -1 ? seg : seg.slice(0, dot);
    const ext = dot === -1 ? "" : seg.slice(dot);
    return renameInText(stem, rule).text + ext;
  }).join("/");
}
function existingUses(text, rule) {
  const probe = { ...rule, from: rule.to, to: ["x"], toTyped: "x" };
  return renameInText(text, probe).count;
}

// ../kit/src/repomap.ts
var AUXILIARY = /(?:^|\/)(?:examples?|samples?|demos?|playgrounds?|fixtures?|benchmarks?|benchsuite|e2e)\//i;
function isAuxiliary(path) {
  return pathKind(path) === "test" || AUXILIARY.test(path);
}
var CONTROL = /* @__PURE__ */ new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "return",
  "new",
  "function",
  "else",
  "do",
  "try",
  "with",
  "await",
  "typeof",
  "super",
  "constructor"
]);
var indented = (m) => (m[1] ?? "").length > 0;
var JS = [
  {
    re: /^(\s*)(export\s+(?:default\s+)?)?(?:declare\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/,
    kind: "function",
    name: 3,
    exported: (m) => !!m[2]
  },
  {
    re: /^(\s*)(export\s+(?:default\s+)?)?(?:declare\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/,
    kind: "class",
    name: 3,
    exported: (m) => !!m[2]
  },
  {
    re: /^(\s*)(export\s+)?(?:declare\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/,
    kind: "type",
    name: 3,
    exported: (m) => !!m[2]
  },
  {
    re: /^(\s*)(export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>)/,
    kind: "function",
    name: 3,
    exported: (m) => !!m[2]
  },
  {
    // CommonJS: exports.name = ..., module.exports.name = ...
    re: /^()((?:module\.)?exports\.)([A-Za-z_$][\w$]*)\s*=(?!=)/,
    kind: "function",
    name: 3,
    exported: () => true
  },
  {
    // Methods assigned to an object or prototype: res.send = function send(...), Foo.prototype.x = ...
    re: /^()([A-Za-z_$][\w$]*(?:\.prototype)?)\.([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?function\b/,
    kind: "method",
    name: 3,
    exported: () => true,
    member: () => true
  },
  {
    re: /^(\s*)(export\s+)(?:const|let)\s+([A-Za-z_$][\w$]*)/,
    kind: "const",
    name: 3,
    exported: () => true
  },
  {
    re: /^(\s+)(?:(?:public|private|protected|static|readonly|async|override|get|set|abstract)\s+)*\*?([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\(([^)]*)\)\s*(?::\s*[^{;=]+)?\{\s*$/,
    kind: "method",
    name: 2,
    exported: (m) => !/^\s*(?:private|protected)\b/.test(m[0]),
    member: () => true
  }
];
var PY = [
  {
    re: /^(\s*)(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/,
    kind: "function",
    name: 2,
    exported: (_, n) => !n.startsWith("_"),
    member: indented
  },
  {
    re: /^(\s*)class\s+([A-Za-z_]\w*)/,
    kind: "class",
    name: 2,
    exported: (_, n) => !n.startsWith("_"),
    member: indented
  }
];
var GO = [
  {
    re: /^func\s+\((?:\w+\s+)?\*?(\w+)(?:\[[^\]]*\])?\)\s+([A-Za-z_]\w*)\s*[([]/,
    kind: "method",
    name: 2,
    exported: (_, n) => /^[A-Z]/.test(n),
    member: () => true
  },
  {
    re: /^func\s+([A-Za-z_]\w*)\s*[([]/,
    kind: "function",
    name: 1,
    exported: (_, n) => /^[A-Z]/.test(n)
  },
  {
    re: /^type\s+([A-Za-z_]\w*)\s+(?:struct|interface)\b/,
    kind: "type",
    name: 1,
    exported: (_, n) => /^[A-Z]/.test(n)
  }
];
var RUST = [
  {
    re: /^(\s*)(pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:const\s+)?(?:unsafe\s+)?(?:extern\s+"[^"]*"\s+)?fn\s+([A-Za-z_]\w*)/,
    kind: "function",
    name: 3,
    exported: (m) => !!m[2],
    member: indented
  },
  {
    re: /^(\s*)(pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait|union)\s+([A-Za-z_]\w*)/,
    kind: "type",
    name: 3,
    exported: (m) => !!m[2]
  },
  {
    re: /^(\s*)(pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_]\w*)\s*\{/,
    kind: "module",
    name: 3,
    exported: (m) => !!m[2]
  }
];
var JVM = [
  {
    re: /^(\s*)((?:public|internal|private|protected|abstract|final|static|sealed|data|open|partial|inner)\s+)*(?:class|interface|enum|record|struct|object)\s+([A-Za-z_]\w*)/,
    kind: "class",
    name: 3,
    exported: (m) => !/\bprivate\b/.test(m[0]),
    member: indented
  },
  {
    re: /^(\s*)((?:public|private|internal|protected|override|suspend|inline|open|abstract)\s+)*fun\s+(?:<[^>]*>\s*)?(?:[\w.]+\.)?([A-Za-z_]\w*)\s*\(/,
    kind: "function",
    name: 3,
    exported: (m) => !/\bprivate\b/.test(m[0]),
    member: indented
  },
  {
    re: /^(\s+)((?:public|private|protected|internal|static|final|abstract|override|virtual|async|synchronized)\s+)+[\w<>[\],.?\s]*?\b([A-Za-z_]\w*)\s*\([^;]*$/,
    kind: "method",
    name: 3,
    exported: (m) => /\b(?:public|internal)\b/.test(m[0]),
    member: () => true
  }
];
var RUBY = [
  {
    re: /^(\s*)def\s+(?:self\.)?([A-Za-z_]\w*[?!=]?)/,
    kind: "function",
    name: 2,
    exported: () => true,
    member: indented
  },
  { re: /^(\s*)(?:class|module)\s+([A-Z][\w:]*)/, kind: "class", name: 2, exported: () => true }
];
var PHP = [
  {
    re: /^(\s*)(?:(?:public|private|protected|static|final|abstract)\s+)*function\s+([A-Za-z_]\w*)/,
    kind: "function",
    name: 2,
    exported: (m) => !/\bprivate\b/.test(m[0]),
    member: indented
  },
  {
    re: /^(\s*)(?:(?:abstract|final)\s+)?(?:class|interface|trait|enum)\s+([A-Za-z_]\w*)/,
    kind: "class",
    name: 2,
    exported: () => true
  }
];
function patternsFor(path) {
  const ext = /\.([A-Za-z0-9]+)$/.exec(path)?.[1]?.toLowerCase() ?? "";
  if (["ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts", "vue", "svelte"].includes(ext))
    return JS;
  if (ext === "py" || ext === "pyi") return PY;
  if (ext === "go") return GO;
  if (ext === "rs") return RUST;
  if (["java", "kt", "kts", "cs", "scala"].includes(ext)) return JVM;
  if (ext === "rb") return RUBY;
  if (ext === "php") return PHP;
  return null;
}
function signatureOf(line) {
  return clip(
    line.trim().replace(/\s*\{\s*$/, "").replace(/\s*=>\s*\{?\s*$/, " =>").replace(/:\s*$/, "").replace(/\s+/g, " "),
    140
  );
}
function extractSymbols(path, text) {
  const idents = /* @__PURE__ */ new Map();
  for (const m of text.matchAll(/[A-Za-z_$][\w$]*/g)) idents.set(m[0], (idents.get(m[0]) ?? 0) + 1);
  const pats = patternsFor(path);
  const defs = [];
  const topLevel = /* @__PURE__ */ new Set();
  if (pats) {
    const lines = text.split(/\r?\n/);
    let inBlockComment = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (inBlockComment) {
        if (line.includes("*/")) inBlockComment = false;
        continue;
      }
      if (/^\s*\/\*/.test(line) && !line.includes("*/")) {
        inBlockComment = true;
        continue;
      }
      if (/^\s*(?:\/\/|#|\*)/.test(line) && !/^\s*#\[/.test(line)) continue;
      for (const p of pats) {
        const m = p.re.exec(line);
        if (!m) continue;
        const name = m[p.name];
        if (CONTROL.has(name)) break;
        if (!/^\s/.test(line)) topLevel.add(defs.length);
        defs.push({
          name,
          kind: p.kind,
          line: i + 1,
          signature: signatureOf(line),
          exported: p.exported(m, name),
          member: p.member?.(m) ?? false
        });
        break;
      }
    }
  }
  if (pats === JS && !/^\s*export\s/m.test(text) && /\b(?:module\.)?exports\b/.test(text))
    defs.forEach((d, i) => {
      if (topLevel.has(i) && !d.member) d.exported = true;
    });
  return { path, defs, idents };
}
var GENERIC = /* @__PURE__ */ new Set([
  "main",
  "init",
  "run",
  "get",
  "set",
  "test",
  "it",
  "describe",
  "setup",
  "teardown",
  "toString",
  "render",
  "handler",
  "default",
  "index",
  "config",
  "options",
  "props",
  "Props",
  "State",
  "Error",
  "value",
  "name",
  "data",
  "type",
  "id",
  "self",
  "this",
  "new",
  "call",
  "apply",
  "update",
  "create",
  "delete",
  "close",
  "open",
  "start",
  "stop",
  "load",
  "save",
  "parse",
  "format"
]);
function pageRank(nodes, edges, opts = {}) {
  const d = opts.damping ?? 0.85;
  const n = nodes.length;
  const rank = /* @__PURE__ */ new Map();
  if (n === 0) return rank;
  const focus = new Set((opts.focus ?? []).filter((f) => nodes.includes(f)));
  const restart = new Map(
    nodes.map((v) => [
      v,
      focus.size ? focus.has(v) ? 0.5 / focus.size + 0.5 / n : 0.5 / n : 1 / n
    ])
  );
  for (const v of nodes) rank.set(v, 1 / n);
  const outWeight = /* @__PURE__ */ new Map();
  for (const v of nodes) {
    let s = 0;
    for (const w of edges.get(v)?.values() ?? []) s += w;
    outWeight.set(v, s);
  }
  for (let it = 0; it < (opts.iterations ?? 40); it++) {
    let dangling = 0;
    for (const v of nodes) if (!outWeight.get(v)) dangling += rank.get(v);
    const next = new Map(nodes.map((v) => [v, (1 - d + d * dangling) * restart.get(v)]));
    for (const v of nodes) {
      const out = outWeight.get(v);
      if (!out) continue;
      const r = rank.get(v);
      for (const [u, w] of edges.get(v)) next.set(u, next.get(u) + d * r * w / out);
    }
    for (const v of nodes) rank.set(v, next.get(v));
  }
  return rank;
}
var dirOf2 = (p) => p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
function rankFiles(files, opts = {}) {
  const memberCount = /* @__PURE__ */ new Map();
  for (const f of files)
    for (const d of f.defs)
      if (d.member) memberCount.set(d.name, (memberCount.get(d.name) ?? 0) + 1);
  const definedIn = /* @__PURE__ */ new Map();
  for (const f of files)
    for (const d of f.defs) {
      if (d.name.length < 3 || GENERIC.has(d.name) || !d.exported) continue;
      if (d.member && (d.name.length < 5 || memberCount.get(d.name) > 1)) continue;
      const s = definedIn.get(d.name) ?? /* @__PURE__ */ new Set();
      s.add(f.path);
      definedIn.set(d.name, s);
    }
  for (const [name, where] of definedIn) if (where.size > 5) definedIn.delete(name);
  const goPackage = /* @__PURE__ */ new Map();
  for (const f of files)
    if (f.path.endsWith(".go"))
      for (const d of f.defs) {
        if (d.exported || d.name.length < 3 || GENERIC.has(d.name)) continue;
        const key = `${dirOf2(f.path)}\0${d.name}`;
        const s = goPackage.get(key) ?? /* @__PURE__ */ new Set();
        s.add(f.path);
        goPackage.set(key, s);
      }
  const edges = /* @__PURE__ */ new Map();
  const usedBy = /* @__PURE__ */ new Map();
  for (const f of files) {
    const out = /* @__PURE__ */ new Map();
    const isTest = isAuxiliary(f.path);
    const weight = isTest ? 0.25 : 1;
    for (const [ident, count] of f.idents) {
      const where = definedIn.get(ident) ?? (f.path.endsWith(".go") ? goPackage.get(`${dirOf2(f.path)}\0${ident}`) : void 0);
      if (!where) continue;
      for (const target of where) {
        if (target === f.path) continue;
        out.set(target, (out.get(target) ?? 0) + weight * Math.sqrt(count) / where.size);
        if (isTest) continue;
        const key = `${target}\0${ident}`;
        const u = usedBy.get(key) ?? /* @__PURE__ */ new Set();
        u.add(f.path);
        usedBy.set(key, u);
      }
    }
    edges.set(f.path, out);
  }
  const ranks = pageRank(
    files.map((f) => f.path),
    edges,
    opts
  );
  return files.map((f) => ({
    path: f.path,
    rank: ranks.get(f.path) ?? 0,
    defs: f.defs.map((def) => ({ def, usedBy: usedBy.get(`${f.path}\0${def.name}`)?.size ?? 0 }))
  })).sort((a, b) => b.rank - a.rank || (a.path < b.path ? -1 : 1));
}
function renderRepoMap(ranked, opts = {}) {
  const budget = opts.budget ?? 8e3;
  const perFile = opts.perFile ?? 10;
  const out = [];
  let used = 0;
  let files = 0;
  const listable = ranked.filter((r) => r.defs.length > 0 && (opts.tests || !isAuxiliary(r.path)));
  for (const r of listable) {
    const top = r.defs.filter((d) => !d.def.member && (d.def.exported || d.usedBy > 0)).sort((a, b) => b.usedBy - a.usedBy || a.def.line - b.def.line).slice(0, perFile);
    const members = r.defs.filter((d) => d.def.member && d.def.exported && d.usedBy > 0).sort((a, b) => b.usedBy - a.usedBy).slice(0, Math.max(0, perFile - top.length));
    const shown = [...top, ...members].sort((a, b) => a.def.line - b.def.line);
    if (shown.length === 0) continue;
    const block = [
      r.path,
      ...shown.map(
        (d) => `${d.def.member ? "    " : "  "}${d.def.signature}${d.usedBy > 1 ? `  (used in ${d.usedBy} files)` : ""}`
      )
    ];
    const size = block.reduce((a, l) => a + l.length + 1, 0);
    if (used + size > budget && files > 0) break;
    out.push(...block);
    used += size;
    files++;
  }
  return { text: out.join("\n"), files, omitted: listable.length - files };
}

// ../kit/src/semver.ts
var NUM2 = "0|[1-9]\\d*";
var ID = `(?:${NUM2}|\\d*[A-Za-z-][0-9A-Za-z-]*)`;
var SEMVER = new RegExp(
  `^v?(${NUM2})\\.(${NUM2})\\.(${NUM2})(?:-(${ID}(?:\\.${ID})*))?(?:\\+([0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*))?$`
);
function parseSemver(text) {
  const m = SEMVER.exec(text.trim());
  if (!m) return null;
  const n = (s) => Number.parseInt(s, 10);
  const parts = [n(m[1]), n(m[2]), n(m[3])];
  if (parts.some((p) => !Number.isSafeInteger(p))) return null;
  return {
    major: parts[0],
    minor: parts[1],
    patch: parts[2],
    prerelease: m[4] ? m[4].split(".").map((p) => /^\d+$/.test(p) ? n(p) : p) : [],
    build: m[5] ? m[5].split(".") : []
  };
}
function formatSemver(v) {
  let s = `${v.major}.${v.minor}.${v.patch}`;
  if (v.prerelease.length) s += `-${v.prerelease.join(".")}`;
  if (v.build.length) s += `+${v.build.join(".")}`;
  return s;
}
function compareSemver(a, b) {
  for (const k of ["major", "minor", "patch"]) if (a[k] !== b[k]) return a[k] - b[k];
  const pa = a.prerelease;
  const pb = b.prerelease;
  if (!pa.length || !pb.length) return pb.length - pa.length;
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i];
    const y = pb[i];
    if (x === void 0) return -1;
    if (y === void 0) return 1;
    if (x === y) continue;
    if (typeof x === "number" && typeof y === "number") return x - y;
    if (typeof x === "number") return -1;
    if (typeof y === "number") return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}
function bumpSemver(v, bump, pre) {
  const base = { major: v.major, minor: v.minor, patch: v.patch };
  const isPre = v.prerelease.length > 0;
  const covers = isPre && (bump === "patch" || bump === "minor" && v.patch === 0 || bump === "major" && v.minor === 0 && v.patch === 0);
  let next = { ...base };
  if (!covers) {
    if (bump === "major") next = { major: v.major + 1, minor: 0, patch: 0 };
    else if (bump === "minor") next = { major: v.major, minor: v.minor + 1, patch: 0 };
    else next = { major: v.major, minor: v.minor, patch: v.patch + 1 };
  }
  if (!pre) return { ...next, prerelease: [], build: [] };
  const samePre = covers && v.prerelease[0] === pre && typeof v.prerelease[1] === "number";
  const candidate = {
    ...next,
    prerelease: samePre ? [pre, v.prerelease[1] + 1] : [pre, 0],
    build: []
  };
  if (covers && compareSemver(candidate, v) <= 0)
    return bumpSemver({ ...v, prerelease: [], build: [] }, bump, pre);
  return candidate;
}
function inferBump(changes, current) {
  let best = null;
  const rank = { patch: 1, minor: 2, major: 3 };
  const raise = (b) => {
    if (!best || rank[b] > rank[best]) best = b;
  };
  for (const c of changes) {
    if (c.breaking) raise(current.major === 0 ? "minor" : "major");
    else if (c.type === "feat") raise("minor");
    else if (c.type === "fix" || c.type === "perf" || c.type === "revert" || c.type === null)
      raise("patch");
  }
  return best;
}

// ../kit/src/index.ts
var KIT_VERSION = "1.1.0";
export {
  ColumnProfile,
  CsvParser,
  CsvProfiler,
  DistinctCounter,
  Drain,
  ENV_FILES,
  EXAMPLE_FILES,
  HyperLogLog,
  KIT_VERSION,
  LOG_FORMAT,
  LogReader,
  OUT_DIR,
  PROVIDED,
  Reservoir,
  RunningStats,
  SECTION_ORDER,
  TopValues,
  VERSION_LOCKFILES,
  VERSION_MANIFESTS,
  addEntries,
  areaOf,
  buildImportGraph,
  bumpSemver,
  cancelReverts,
  changelogEntries,
  cleanLines,
  clip,
  commandsFor,
  commitStyle,
  compareSemver,
  countLine,
  cutRelease,
  dependents,
  detectProject,
  diffDeps,
  envFileKeys,
  envUsages,
  existingUses,
  extractFailures,
  extractSymbols,
  fairShares,
  findVersion,
  formatBytes,
  formatFailures,
  formatNumber,
  formatProfile,
  formatSemver,
  goModulePath,
  importSpecifiers,
  inferBump,
  isAuxiliary,
  isCode,
  isDynamicPythonVersion,
  isEmptyRelease,
  isGenerated,
  isGitHub,
  isLockfile,
  isManifest,
  isNoise,
  isReleaseCommit,
  jsonStringSpans,
  languageOf,
  levelOf,
  loneStyleFor,
  looksLikeHeader,
  looksMissing,
  markdownTable,
  mask,
  murmur3,
  newChangelog,
  normalizeEntry,
  pageRank,
  parseCatFileBatch,
  parseChangelog,
  parseCommit,
  parseCsv,
  parseDiff,
  parseLine,
  parseLog,
  parseRemote,
  parseSemver,
  parseStatusZ,
  pathKind,
  plural,
  pluralize,
  posixPath,
  profileCsv,
  pythonVersionSource,
  rankClusters,
  rankFiles,
  readDeps,
  relativeTo,
  releaseHeading,
  releaseNotes,
  renameInText,
  renamePath,
  renameRule,
  renameToken,
  renderChangelog,
  renderRepoMap,
  replaceSpans,
  reportFiles,
  resolveImport,
  runnerTargets,
  scanTarget,
  scopeFromPaths,
  seededRandom,
  sniffDelimiter,
  splitWords,
  stripAnsi,
  summarizeDiff,
  summarizeLog,
  symbolChanges,
  tagStyle,
  tail,
  templateText,
  textTable,
  tomlString,
  tsconfigAliases,
  typeFromPaths,
  typeOf,
  unreleased,
  versionFromTag,
  versionKind,
  workspacePackages,
  worstLevel
};
