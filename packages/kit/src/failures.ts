/**
 * Pull the failures out of tool output: compiler and type errors, lint findings and failing
 * tests, from the formats common tools print (tsc, ESLint, Biome, Ruff, mypy, pyright, pytest,
 * Vitest, Jest, go test, cargo, Maven, Gradle, dotnet, GitHub Actions annotations), with a
 * generic fallback. The result is short enough to read at a glance and to hand to a model.
 */

import { cleanLines, clip, plural, relativeTo } from './text.ts';

export interface Failure {
  kind: 'error' | 'warning' | 'test';
  /** Which parser found it (`tsc`, `pytest`, ...). */
  source: string;
  file?: string;
  line?: number;
  col?: number;
  /** Rule or error code (`TS2322`, `no-unused-vars`, `F401`, `E0425`). */
  code?: string;
  /** For tests: the test's name. */
  test?: string;
  message: string;
  /** A few lines that explain it (expected/received, the assertion, the location). */
  detail: string[];
}

type Parser = (lines: string[]) => Failure[];

const num = (s: string | undefined) => (s === undefined ? undefined : Number.parseInt(s, 10));

/** Paths only: no spaces, an extension, not a URL or a time of day. */
const PATH = String.raw`(?:[A-Za-z]:)?[^\s:()'"<>|*?]*?[\w-]\.[A-Za-z][\w]{0,9}`;

const tsc: Parser = (lines) => {
  const out: Failure[] = [];
  const a = new RegExp(
    String.raw`^(${PATH})\((\d+),(\d+)\): (error|warning) ([A-Z]+\d+): (.*?)(?: \[[^\]]*\])?$`,
  );
  const b = new RegExp(String.raw`^(${PATH}):(\d+):(\d+) - (error|warning) (TS\d+): (.*)$`);
  for (const l of lines) {
    const m = a.exec(l) ?? b.exec(l);
    if (!m) continue;
    out.push({
      kind: m[4] === 'warning' ? 'warning' : 'error',
      source: m[5]!.startsWith('TS') ? 'tsc' : 'compiler',
      file: m[1],
      line: num(m[2]),
      col: num(m[3]),
      code: m[5],
      message: m[6]!.trim(),
      detail: [],
    });
  }
  return out;
};

const eslint: Parser = (lines) => {
  const out: Failure[] = [];
  let file: string | null = null;
  const fileLine = new RegExp(`^(${PATH})$`);
  const finding = /^\s+(\d+):(\d+)\s+(error|warning)\s+(.+?)(?:\s{2,}([@\w/-]+))?$/;
  for (const l of lines) {
    if (fileLine.test(l.trim()) && !l.startsWith(' ')) {
      file = l.trim();
      continue;
    }
    const m = finding.exec(l);
    if (m && file) {
      out.push({
        kind: m[3] === 'warning' ? 'warning' : 'error',
        source: 'eslint',
        file,
        line: num(m[1]),
        col: num(m[2]),
        code: m[5],
        message: m[4]!.trim(),
        detail: [],
      });
    } else if (l.trim() === '') file = null;
  }
  return out;
};

const biome: Parser = (lines) => {
  const out: Failure[] = [];
  const head = new RegExp(String.raw`^(${PATH}):(\d+):(\d+) (\S+)(?: .*)?━+$`);
  for (let i = 0; i < lines.length; i++) {
    const m = head.exec(lines[i]!);
    if (!m) continue;
    let message = '';
    let warn = false;
    for (let j = i + 1; j < Math.min(lines.length, i + 8); j++) {
      const t = lines[j]!.trim();
      const x = /^([×!ℹ])\s+(.+)$/.exec(t);
      if (x) {
        message = x[2]!;
        warn = x[1] === '!';
        break;
      }
    }
    out.push({
      kind: warn ? 'warning' : 'error',
      source: 'biome',
      file: m[1],
      line: num(m[2]),
      col: num(m[3]),
      code: m[4],
      message: message || m[4]!,
      detail: [],
    });
  }
  return out;
};

/** `file:line:col: message` and `file:line: error: message` (gcc, ruff, mypy, go, flake8...). */
const colon: Parser = (lines) => {
  const out: Failure[] = [];
  // Column 0 only: indented `file:line:` lines are details inside another tool's report.
  const re = new RegExp(
    String.raw`^(${PATH}):(\d+):(?:(\d+):)?\s+(?:(error|warning|note|fatal error)\s*:\s*)?(.+)$`,
  );
  for (const l of lines) {
    const m = re.exec(l);
    if (!m) continue;
    if (m[4] === 'note') continue;
    let message = m[5]!.trim();
    // tsc's and pyright's own formats ("- error TS2322: ...") belong to their parsers.
    if (message.startsWith('- ')) continue;
    const warning = m[4] === 'warning' || /^\w*Warning\b/.test(message);
    let code: string | undefined;
    // ruff/flake8: "F401 [*] `os` imported but unused"; mypy: "message  [code]"
    const ruff = /^([A-Z]{1,4}\d{2,4})\s+(?:\[\*\]\s+)?(.+)$/.exec(message);
    if (ruff) {
      code = ruff[1];
      message = ruff[2]!;
    }
    const mypy = /^(.+?)\s+\[([\w-]+)\]$/.exec(message);
    if (mypy) {
      message = mypy[1]!;
      code = mypy[2];
    }
    out.push({
      kind: warning ? 'warning' : 'error',
      source: 'compiler',
      file: m[1]!.trim(),
      line: num(m[2]),
      col: num(m[3]),
      code,
      message,
      detail: [],
    });
  }
  return out;
};

/** pyright: `  /abs/path.py:12:5 - error: message (reportX)` */
const pyright: Parser = (lines) => {
  const out: Failure[] = [];
  const re = new RegExp(
    String.raw`^\s*(${PATH}):(\d+):(\d+) - (error|warning): (.+?)(?: \((\w+)\))?$`,
  );
  for (const l of lines) {
    const m = re.exec(l);
    if (m && !m[1]!.endsWith('.ts') && !m[1]!.endsWith('.tsx'))
      out.push({
        kind: m[4] === 'warning' ? 'warning' : 'error',
        source: 'pyright',
        file: m[1],
        line: num(m[2]),
        col: num(m[3]),
        code: m[6],
        message: m[5]!,
        detail: [],
      });
  }
  return out;
};

const rust: Parser = (lines) => {
  const out: Failure[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(error|warning)(?:\[(E\d+|[\w:]+)\])?: (.+)$/.exec(lines[i]!);
    if (!m) continue;
    if (/^(?:could not compile|aborting due to|\d+ warnings? emitted|build failed)/.test(m[3]!))
      continue;
    const loc = lines
      .slice(i + 1, i + 4)
      .map((l) => /^\s*--> (.+?):(\d+):(\d+)$/.exec(l))
      .find(Boolean);
    if (!loc) continue;
    out.push({
      kind: m[1] === 'warning' ? 'warning' : 'error',
      source: 'rustc',
      file: loc[1],
      line: num(loc[2]),
      col: num(loc[3]),
      code: m[2],
      message: m[3]!,
      detail: [],
    });
  }
  // Test panics: "thread 'tests::adds' panicked at src/lib.rs:10:5:" then the message.
  for (let i = 0; i < lines.length; i++) {
    const newer = /^thread '(.+?)' panicked at (.+?):(\d+):(\d+):$/.exec(lines[i]!);
    const older = /^thread '(.+?)' panicked at '(.*)', (.+?):(\d+):(\d+)$/.exec(lines[i]!);
    if (newer) {
      const detail = lines.slice(i + 1, i + 5).filter((l) => l.trim() && !/^note: /.test(l));
      out.push({
        kind: 'test',
        source: 'cargo test',
        test: newer[1],
        file: newer[2],
        line: num(newer[3]),
        col: num(newer[4]),
        message: detail[0]?.trim() ?? 'panicked',
        detail: detail.slice(1, 4).map((l) => l.trim()),
      });
    } else if (older) {
      out.push({
        kind: 'test',
        source: 'cargo test',
        test: older[1],
        file: older[3],
        line: num(older[4]),
        col: num(older[5]),
        message: older[2]!,
        detail: [],
      });
    }
  }
  return out;
};

const goTest: Parser = (lines) => {
  const out: Failure[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*--- FAIL: (\S+)/.exec(lines[i]!);
    if (!m) continue;
    const detail: string[] = [];
    let file: string | undefined;
    let line: number | undefined;
    for (let j = i + 1; j < lines.length && j < i + 20; j++) {
      const l = lines[j]!;
      if (/^\s*--- (?:FAIL|PASS|SKIP):|^(?:FAIL|ok|PASS)\b|^=== RUN/.test(l)) break;
      const loc = /^\s+(\S+\.go):(\d+): (.*)$/.exec(l);
      if (loc && !file) {
        file = loc[1];
        line = num(loc[2]);
        detail.push(loc[3]!);
      } else if (l.trim()) detail.push(l.trim());
    }
    out.push({
      kind: 'test',
      source: 'go test',
      test: m[1],
      file,
      line,
      message: detail[0] ?? 'failed',
      detail: detail.slice(1, 5),
    });
  }
  for (let i = 0; i < lines.length; i++) {
    if (!/^panic: /.test(lines[i]!)) continue;
    const loc = lines
      .slice(i + 1, i + 30)
      .map((l) => /^\s+(\S+\.go):(\d+)/.exec(l))
      .find((x) => x && !x[1]!.includes('/runtime/'));
    out.push({
      kind: 'error',
      source: 'go',
      file: loc?.[1],
      line: num(loc?.[2]),
      message: lines[i]!.trim(),
      detail: [],
    });
  }
  return out;
};

const pytest: Parser = (lines) => {
  const out: Failure[] = [];
  const blocks = new Map<string, { detail: string[]; file?: string; line?: number }>();
  for (let i = 0; i < lines.length; i++) {
    const h = /^_{3,} (.+?) _{3,}$/.exec(lines[i]!);
    if (!h) continue;
    const detail: string[] = [];
    let file: string | undefined;
    let line: number | undefined;
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j]!;
      if (/^_{3,} .+ _{3,}$/.test(l) || /^={3,}/.test(l)) break;
      const e = /^E\s+(.*)$/.exec(l);
      if (e && e[1]!.trim()) detail.push(e[1]!.trim());
      const loc = /^(\S+\.py):(\d+): (\w+)$/.exec(l);
      if (loc) {
        file = loc[1];
        line = num(loc[2]);
      }
    }
    blocks.set(h[1]!.replace(/^(?:ERROR (?:at|collecting) )/, ''), { detail, file, line });
  }
  for (const l of lines) {
    const f = /^(FAILED|ERROR) (\S+?)(?:::(\S+))?(?: - (.*))?$/.exec(l);
    if (!f) continue;
    const testName = f[3] ?? f[2]!;
    const short = testName
      .split('::')
      .pop()!
      .replace(/\[.*\]$/, '');
    const block =
      blocks.get(testName.replace(/::/g, '.')) ??
      blocks.get(short) ??
      [...blocks.entries()].find(([k]) => k.endsWith(short))?.[1];
    out.push({
      kind: f[1] === 'ERROR' ? 'error' : 'test',
      source: 'pytest',
      test: f[3] ? `${f[2]}::${f[3]}` : f[2],
      file: block?.file ?? f[2],
      line: block?.line,
      message: (f[4] ?? block?.detail[0] ?? 'failed').trim(),
      detail: (block?.detail ?? []).filter((d) => d !== f[4]).slice(0, 4),
    });
  }
  return out;
};

const INTERESTING =
  /error|expected|received|assert|to(?:Be|Equal|Match|Contain|Throw)|should|❯|^\s*at\s|\bdiff\b|^[-+] /i;

/** Vitest and Jest: `FAIL file > suite > test` / `● suite › test`, then the assertion. */
const jsTests: Parser = (lines) => {
  const out: Failure[] = [];
  let currentFile: string | undefined;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const fileHead = /^\s*FAIL\s+(\S+)\s*$/.exec(l);
    if (fileHead) currentFile = fileHead[1];
    const vit = /^\s*FAIL\s+(\S+?)\s+>\s+(.+)$/.exec(l);
    const jest = /^\s*● (?!Console\b)(.+)$/.exec(l);
    if (!vit && !jest) continue;
    const testName = vit ? vit[2]!.trim() : jest![1]!.replace(/ › /g, ' > ');
    const file = vit ? vit[1] : currentFile;
    const detail: string[] = [];
    let loc: { file: string; line: number; col: number } | undefined;
    for (let j = i + 1; j < lines.length && j < i + 40; j++) {
      const x = lines[j]!;
      if (/^\s*FAIL\s|^\s*● |^ ?⎯{3,}|^\s*(?:Test Files|Tests|Test Suites):/.test(x)) break;
      const at =
        /(?:❯|at)\s+(?:.*?\()?((?:[A-Za-z]:)?[^\s()]+?\.[cm]?[jt]sx?):(\d+):(\d+)\)?\s*$/.exec(x);
      if (at && !loc && !/node_modules|node:internal/.test(at[1]!))
        loc = { file: at[1]!, line: num(at[2])!, col: num(at[3])! };
      const t = x.trim();
      if (t && INTERESTING.test(t) && !/node_modules|node:internal/.test(t) && !/^at\s/.test(t))
        detail.push(t);
    }
    out.push({
      kind: 'test',
      source: vit ? 'vitest' : 'jest',
      test: testName,
      file: loc?.file ?? file,
      line: loc?.line,
      col: loc?.col,
      message: detail[0] ?? 'failed',
      detail: detail.slice(1, 5),
    });
  }
  return out;
};

const traceback: Parser = (lines) => {
  const out: Failure[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^Traceback \(most recent call last\):/.test(lines[i]!)) continue;
    let file: string | undefined;
    let line: number | undefined;
    let j = i + 1;
    for (; j < lines.length; j++) {
      const f = /^\s+File "(.+?)", line (\d+)/.exec(lines[j]!);
      if (f) {
        if (!/site-packages|<frozen/.test(f[1]!)) {
          file = f[1];
          line = num(f[2]);
        }
        continue;
      }
      if (/^\S/.test(lines[j]!)) break;
    }
    const msg = lines[j]?.trim();
    if (msg) out.push({ kind: 'error', source: 'python', file, line, message: msg, detail: [] });
  }
  return out;
};

const jvm: Parser = (lines) => {
  const out: Failure[] = [];
  for (const l of lines) {
    const mvn = /^\[ERROR\] (.+?\.(?:java|kt|scala|groovy)):\[(\d+),(\d+)\] (.+)$/.exec(l);
    if (mvn) {
      out.push({
        kind: 'error',
        source: 'maven',
        file: mvn[1],
        line: num(mvn[2]),
        col: num(mvn[3]),
        message: mvn[4]!,
        detail: [],
      });
      continue;
    }
    const kt = /^e: (?:file:\/\/)?(.+?\.kts?):(\d+):(\d+) (.+)$/.exec(l);
    if (kt) {
      out.push({
        kind: 'error',
        source: 'kotlin',
        file: kt[1],
        line: num(kt[2]),
        col: num(kt[3]),
        message: kt[4]!,
        detail: [],
      });
      continue;
    }
    const test = /^\[ERROR\]\s+(?:Failures|Errors)?:?\s*([\w.$]+)\.(\w+):(\d+)\s+(.+)$/.exec(l);
    if (test)
      out.push({
        kind: 'test',
        source: 'maven',
        test: `${test[1]}.${test[2]}`,
        message: test[4]!,
        detail: [],
      });
    const gradle = /^([\w.$]+) > (.+?) FAILED$/.exec(l.trim());
    if (gradle)
      out.push({
        kind: 'test',
        source: 'gradle',
        test: `${gradle[1]} > ${gradle[2]}`,
        message: 'failed',
        detail: [],
      });
  }
  return out;
};

const dotnetTest: Parser = (lines) => {
  const out: Failure[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*Failed (\S+) \[/.exec(lines[i]!);
    if (!m) continue;
    const detail: string[] = [];
    for (let j = i + 1; j < lines.length && j < i + 12; j++) {
      const t = lines[j]!.trim();
      if (/^(?:Failed|Passed) \S+ \[/.test(t)) break;
      if (t && t !== 'Error Message:' && t !== 'Stack Trace:') detail.push(t);
    }
    out.push({
      kind: 'test',
      source: 'dotnet',
      test: m[1],
      message: detail[0] ?? 'failed',
      detail: detail.slice(1, 4),
    });
  }
  return out;
};

const annotations: Parser = (lines) =>
  lines
    .map((l) => /^##\[(error|warning)\](.*)$/.exec(l.trim()))
    .filter((m): m is RegExpExecArray => !!m)
    .filter((m) => !/^Process completed with exit code/.test(m[2]!))
    .map((m) => ({
      kind: m[1] === 'warning' ? ('warning' as const) : ('error' as const),
      source: 'actions',
      message: m[2]!.trim(),
      detail: [],
    }));

const PARSERS: Parser[] = [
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
  annotations,
];

/** Lines that say something went wrong, with the next line or two, for unknown formats. */
function generic(lines: string[]): Failure[] {
  const out: Failure[] = [];
  const bad =
    /\b(?:error|failed|failure|fatal|exception|panic|cannot|could not|not found|denied|refused|timed? ?out)\b/i;
  const benign =
    /\b0 (?:errors?|failed|failures)\b|\bno errors?\b|warnings? as errors|--?\w*error/i;
  for (let i = 0; i < lines.length && out.length < 20; i++) {
    const l = lines[i]!.trim();
    if (!l || !bad.test(l) || benign.test(l)) continue;
    out.push({
      kind: 'error',
      source: 'output',
      message: clip(l, 240),
      detail: lines
        .slice(i + 1, i + 3)
        .map((x) => x.trim())
        .filter(Boolean)
        .map((x) => clip(x, 200)),
    });
  }
  return out;
}

export interface ExtractOptions {
  /** Repository root, so absolute paths come out relative. */
  root?: string;
}

/** Every failure in some tool output, deduplicated, in the order they were printed. */
export function extractFailures(output: string, opts: ExtractOptions = {}): Failure[] {
  const lines = cleanLines(output);
  const seen = new Set<string>();
  const found: Failure[] = [];
  for (const p of PARSERS) {
    for (const f of p(lines)) {
      if (f.file) f.file = opts.root ? relativeTo(f.file, opts.root) : f.file.replace(/\\/g, '/');
      const key = `${f.kind}|${f.file ?? ''}|${f.line ?? ''}|${f.test ?? ''}|${f.message}`;
      // A colon-style match on a line another parser understood better is the same failure.
      const loose = `${f.file ?? ''}|${f.line ?? ''}|${f.message}`;
      if (seen.has(key) || (f.source === 'compiler' && seen.has(loose))) continue;
      seen.add(key);
      seen.add(loose);
      found.push(f);
    }
  }
  // pytest prints `file:line: AssertionError` under each failure; that is the test, not another error.
  const testAt = new Set(
    found.filter((f) => f.kind === 'test' && f.file && f.line).map((f) => `${f.file}|${f.line}`),
  );
  const result = found.filter(
    (f) => !(f.source === 'compiler' && testAt.has(`${f.file}|${f.line}`)),
  );
  return result.length ? result : generic(lines);
}

/** The last `n` meaningful lines of output (where most tools print their summary). */
export function tail(output: string, n = 15): string[] {
  const lines = cleanLines(output).filter((l) => l.trim() !== '');
  return lines.slice(-n);
}

export interface SummaryLimits {
  /** Most failures shown per file. */
  perFile?: number;
  /** Most failures shown in all. */
  total?: number;
  /** Include warnings (errors and failing tests are always shown). */
  warnings?: boolean;
}

/** A short, grouped report: failing tests first, then errors by file, then warnings. */
export function formatFailures(failures: Failure[], limits: SummaryLimits = {}): string {
  const perFile = limits.perFile ?? 5;
  const total = limits.total ?? 40;
  const shown = failures.filter((f) => f.kind !== 'warning' || limits.warnings);
  const out: string[] = [];
  let printed = 0;
  let noted = 0;
  const tests = shown.filter((f) => f.kind === 'test');
  for (const t of tests) {
    if (printed >= total) break;
    const where = t.file ? `${t.file}${t.line ? `:${t.line}` : ''}` : '';
    out.push(`✗ ${t.test ?? 'test'}${where ? `  (${where})` : ''}`);
    out.push(`    ${clip(t.message, 300)}`);
    for (const d of t.detail.slice(0, 3)) out.push(`    ${clip(d, 200)}`);
    printed++;
  }
  const byFile = new Map<string, Failure[]>();
  for (const f of shown.filter((x) => x.kind !== 'test')) {
    const k = f.file ?? '';
    byFile.set(k, [...(byFile.get(k) ?? []), f]);
  }
  for (const [file, list] of byFile) {
    if (printed >= total) break;
    if (file) out.push(file);
    for (const f of list.slice(0, perFile)) {
      if (printed >= total) break;
      const pos = f.line ? `${f.line}${f.col ? `:${f.col}` : ''}` : '';
      const label = [pos, f.kind === 'warning' ? 'warning' : '', f.code ?? '']
        .filter(Boolean)
        .join('  ');
      out.push(`  ${label ? `${label}  ` : ''}${clip(f.message, 300)}`);
      for (const d of f.detail.slice(0, 2)) out.push(`      ${d}`);
      printed++;
    }
    if (list.length > perFile) {
      out.push(`  … ${list.length - perFile} more`);
      noted += list.length - perFile;
    }
  }
  const hidden = shown.length - printed - noted;
  if (hidden > 0) out.push(`… and ${hidden} more`);
  return out.join('\n');
}

/** "3 errors, 2 failing tests, 1 warning". */
export function countLine(failures: Failure[]): string {
  const e = failures.filter((f) => f.kind === 'error').length;
  const t = failures.filter((f) => f.kind === 'test').length;
  const w = failures.filter((f) => f.kind === 'warning').length;
  const parts = [
    e ? plural(e, 'error') : '',
    t ? plural(t, 'failing test') : '',
    w ? plural(w, 'warning') : '',
  ].filter(Boolean);
  return parts.join(', ') || 'no failures found in the output';
}
