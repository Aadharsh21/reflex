import { AsyncLocalStorage } from 'node:async_hooks';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { canonicalCommand } from '@reflex/core/bash';
import {
  classifyShell,
  type EffectClass,
  maxEffect,
  needsConfirmation,
  usesNetwork,
} from '@reflex/core/effects';
import { compileGlob } from '@reflex/core/glob';
import { newId } from '@reflex/core/hash';
import { addJsonEntry } from '@reflex/core/json-entry';
import { pathArgs } from '@reflex/core/path-args';
import { folderAliases } from '@reflex/core/paths';
import {
  canonicalPowerShell,
  classifyPowerShell,
  powerShellUsesNetwork,
} from '@reflex/core/powershell';
import { z } from 'zod';
import type {
  DefinedReflex,
  EditSpec,
  GitHelpers,
  HoleOptions,
  Holes,
  HttpRequest,
  HttpResponse,
  ReflexFs,
  ReflexHttp,
  RunContext,
  RunMode,
  Sh,
  ShellCommand,
  ShellOptions,
  StepFn,
} from './define.ts';
import {
  AbortError,
  AssertionFailedError,
  ConfirmationRequiredError,
  EditMismatchError,
  HoleAnswerError,
  HoleUnavailableError,
  MissingRecordingError,
  OutsideSandboxError,
  ReflexError,
  ShellError,
  UndeclaredEffectError,
} from './errors.ts';
import {
  buildCommand,
  buildPowerShell,
  type ExecOptions,
  execBash,
  execPowerShell,
  type ShResult,
} from './shell.ts';

/** Recorded results that make verification deterministic and offline. */
export interface Cassette {
  version: 1;
  now?: number;
  sh: { command: string; result: ShResult; shell?: 'bash' | 'powershell' }[];
  http: {
    method: string;
    url: string;
    status: number;
    headers: Record<string, string>;
    text: string;
  }[];
  holes: { name: string; answer: unknown }[];
}

export function emptyCassette(): Cassette {
  return { version: 1, sh: [], http: [], holes: [] };
}

export type RunStatus = 'ok' | 'failed' | 'aborted' | 'held';

export type RunEvent =
  | {
      t: 'start';
      runId: string;
      script: string;
      mode: RunMode;
      params: unknown;
      cwd: string;
      sourceHash?: string;
      at: number;
    }
  | { t: 'step-start'; index: number; name: string; external: boolean }
  | {
      t: 'step';
      index: number;
      name: string;
      status: 'ok' | 'error';
      durationMs: number;
      replayed?: boolean;
      output?: unknown;
      error?: string;
    }
  | {
      t: 'op';
      kind: 'sh' | 'ps' | 'fs' | 'http' | 'hole';
      effect: EffectClass;
      detail: string;
      outcome: 'ran' | 'stubbed' | 'replayed';
      durationMs: number;
      exitCode?: number;
      quiet?: boolean;
      step?: number;
      /** Hole calls: what the answer cost (zero when cached or replayed). */
      usage?: HoleUsage;
      cached?: boolean;
      /** Answered from a learned constant: no model call. */
      learned?: boolean;
    }
  | { t: 'log'; message: string }
  | { t: 'end'; status: RunStatus; error?: string; errorName?: string; durationMs: number };

export type OpEvent = Extract<RunEvent, { t: 'op' }>;
export type StepEvent = Extract<RunEvent, { t: 'step' }>;

export interface HoleUsage {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

/** One AI hole call, as the runtime hands it to the backend. */
export interface HoleRequest {
  kind: keyof Holes;
  name: string;
  input?: unknown;
  instructions?: string;
  model?: string;
  maxOutputTokens?: number;
  /** `choose` only: the allowed answers. */
  options?: readonly string[];
  /** `extract` only: JSON Schema of the answer, built from the script's zod schema. */
  schema?: Record<string, unknown>;
}

export interface HoleReply {
  answer: unknown;
  cached?: boolean;
  learned?: boolean;
  usage?: HoleUsage;
}

/** Answers AI holes during live runs (the CLI wires `claude -p`; tests pass a fake). */
export type HoleHandler = (req: HoleRequest) => Promise<HoleReply>;

export interface RunOptions {
  cwd: string;
  mode?: RunMode;
  /** Raw parameters; validated with the script's zod schema. */
  params?: unknown;
  runId?: string;
  sourceHash?: string;
  /** Append every event to this JSONL file (the run journal used by `rfx resume`). */
  journalFile?: string;
  /** Ask the user before an external effect. Without it, external effects hold the run. */
  confirm?: (preview: string, effect: EffectClass) => Promise<boolean>;
  /** The user allowed this script to run external effects unattended. */
  allowExternal?: boolean;
  /** Recordings to replay in verify mode. */
  cassette?: Cassette;
  /**
   * Verify mode: folders outside the sandbox (the real repo the run was recorded in). A shell
   * command that names one stops the run with `OutsideSandboxError` instead of running there.
   */
  confine?: string[];
  /** The folder the user started the run from, when it differs from `cwd` (a subfolder). */
  invokedFrom?: string;
  /** Runs another script for `ctx.call` (the CLI provides it; absent, `call` fails). */
  call?: (name: string, params: Record<string, unknown>) => Promise<unknown>;
  /** Events of an earlier run; its completed steps are skipped and their outputs reused. */
  resumeFrom?: RunEvent[];
  holes?: HoleHandler;
  env?: Record<string, string | undefined>;
  onEvent?: (e: RunEvent) => void;
}

export interface RunResult {
  runId: string;
  status: RunStatus;
  error?: string;
  errorName?: string;
  durationMs: number;
  steps: StepEvent[];
  ops: OpEvent[];
  returned?: unknown;
  /** Filled in record mode. */
  cassette?: Cassette;
}

const DEFAULT_EFFECTS: EffectClass[] = ['read', 'local-write'];

/** What differs between `sh` (Bash) and `ps` (PowerShell). */
interface Dialect {
  kind: 'sh' | 'ps';
  shell: 'bash' | 'powershell';
  classify: (command: string) => { effect: EffectClass };
  canonical: (command: string) => string;
  build: (strings: TemplateStringsArray, values: unknown[]) => string;
  exec: (command: string, opts: ExecOptions) => Promise<ShResult>;
}

const BASH: Dialect = {
  kind: 'sh',
  shell: 'bash',
  classify: classifyShell,
  canonical: canonicalCommand,
  build: buildCommand,
  exec: execBash,
};
const POWERSHELL: Dialect = {
  kind: 'ps',
  shell: 'powershell',
  classify: classifyPowerShell,
  canonical: canonicalPowerShell,
  build: buildPowerShell,
  exec: execPowerShell,
};

function jsonSafe(v: unknown): unknown {
  try {
    return v === undefined ? null : JSON.parse(JSON.stringify(v));
  } catch {
    return { __unserializable: true };
  }
}

/** YYYY-MM-DD in the machine's local time zone (what a user means by "today"). */
export function localDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Read a run journal back into events (skipping torn lines from a killed process). */
export function parseRunJournal(text: string): RunEvent[] {
  const out: RunEvent[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as RunEvent);
    } catch {
      // a line cut short by a crash
    }
  }
  return out;
}

/** Execute a script definition under the chosen mode and policy. */
export async function runScript(def: DefinedReflex, opts: RunOptions): Promise<RunResult> {
  const mode: RunMode = opts.mode ?? 'live';
  const runId = opts.runId ?? newId('run_');
  const cwd = resolve(opts.cwd);
  const declared = new Set<EffectClass>(def.effects ?? DEFAULT_EFFECTS);
  const started = performance.now();
  const steps: StepEvent[] = [];
  const ops: OpEvent[] = [];
  const recorded: Cassette | undefined = mode === 'record' ? emptyCassette() : undefined;
  const cassette = opts.cassette;
  const used = { sh: new Set<number>(), http: new Set<number>(), holes: new Set<number>() };
  const stepScope = new AsyncLocalStorage<{ index: number; name: string; approved: boolean }>();
  const fixedNow = mode === 'verify' && cassette?.now !== undefined ? cassette.now : undefined;
  if (recorded) recorded.now = Date.now();

  if (opts.journalFile) mkdirSync(dirname(opts.journalFile), { recursive: true });
  const emit = (e: RunEvent) => {
    if (e.t === 'op') ops.push(e);
    if (e.t === 'step') steps.push(e);
    if (opts.journalFile) appendFileSync(opts.journalFile, `${JSON.stringify(e)}\n`);
    opts.onEvent?.(e);
  };

  const done = new Map<string, unknown>();
  for (const e of opts.resumeFrom ?? []) {
    if (
      e.t === 'step' &&
      e.status === 'ok' &&
      !(e.output as { __unserializable?: boolean } | null)?.__unserializable
    ) {
      done.set(`${e.index}:${e.name}`, e.output);
    }
  }

  const allows = (effect: EffectClass): boolean => {
    if (effect === 'pure') return true;
    if (declared.has(effect)) return true;
    if (effect === 'read') return declared.has('local-write');
    if (effect === 'unknown') return declared.has('external');
    return false;
  };

  const confirmExternal = async (preview: string, effect: EffectClass, rest?: string) => {
    if (opts.allowExternal) return;
    if (!opts.confirm) throw new ConfirmationRequiredError(preview, false);
    const asked = rest ? `${preview} (and the rest of "${rest}")` : preview;
    if (!(await opts.confirm(asked, effect))) throw new ConfirmationRequiredError(preview, true);
  };

  /** Decide what to do with an effect: run it, stub it, or replay a recording. */
  const gate = async (
    effect: EffectClass,
    detail: string,
    kind: OpEvent['kind'],
  ): Promise<'ran' | 'stubbed' | 'replayed'> => {
    if (!allows(effect)) throw new UndeclaredEffectError(effect, detail);
    if (mode === 'dry-run') return effect === 'pure' || effect === 'read' ? 'ran' : 'stubbed';
    if (mode === 'verify') {
      if (kind === 'http' || kind === 'hole') return 'replayed';
      if ((kind === 'sh' || kind === 'ps') && namesConfined(detail, opts.confine))
        throw new OutsideSandboxError(
          `"${detail}" names the folder it was recorded in, outside the sandbox; it was not run.`,
        );
      // A command that changes files runs for real in the sandbox, so it must not name a place
      // outside it (`cp notes.md ~/Desktop/`, `Set-Content C:\Windows\x`).
      if ((kind === 'sh' || kind === 'ps') && effect === 'local-write') {
        const outside = pathsOutside(detail, cwd, kind === 'ps' ? 'powershell' : 'bash');
        if (outside.length > 0)
          throw new OutsideSandboxError(
            `"${detail}" names ${outside[0]}, outside the sandbox; it was not run.`,
          );
      }
      // Verification is offline: anything external, unknown or network-bound replays a recording.
      if (
        needsConfirmation(effect) ||
        (kind === 'sh' && usesNetwork(detail)) ||
        (kind === 'ps' && powerShellUsesNetwork(detail))
      )
        return 'replayed';
      return 'ran';
    }
    const scope = stepScope.getStore();
    if (needsConfirmation(effect) && !scope?.approved) {
      // One answer covers the rest of the step (a step that moves 100 files asks once).
      await confirmExternal(detail, effect, scope?.name);
      if (scope) scope.approved = true;
    }
    return 'ran';
  };

  const op = (e: Omit<OpEvent, 't' | 'step'>) => {
    const s = stepScope.getStore();
    const ev: OpEvent = { t: 'op', ...e };
    if (s) ev.step = s.index;
    emit(ev);
  };

  // ---- sh -------------------------------------------------------------------------------
  const makeSh = (base: ShellOptions, override?: EffectClass, dialect: Dialect = BASH): Sh => {
    const create = (command: string): ShellCommand => {
      let nothrow = false;
      let quiet = false;
      let promise: Promise<ShResult> | null = null;
      const exec = async (): Promise<ShResult> => {
        const effect = override ?? dialect.classify(command).effect;
        const t0 = performance.now();
        const outcome = await gate(effect, command, dialect.kind);
        let result: ShResult;
        if (outcome === 'stubbed') {
          result = { command, stdout: '', stderr: '', exitCode: 0, stubbed: true };
        } else if (outcome === 'replayed') {
          const key = dialect.canonical(command);
          const i =
            cassette?.sh.findIndex(
              (r, k) =>
                !used.sh.has(k) &&
                (r.shell ?? 'bash') === dialect.shell &&
                dialect.canonical(r.command) === key,
            ) ?? -1;
          if (i >= 0) {
            used.sh.add(i);
            result = { ...cassette!.sh[i]!.result, command, stubbed: true };
          } else {
            result = { command, stdout: '', stderr: '', exitCode: 0, stubbed: true };
          }
        } else {
          const execOpts: ExecOptions = {
            cwd: base.cwd ? resolve(cwd, base.cwd) : cwd,
          };
          const env = { ...opts.env, ...base.env };
          if (Object.keys(env).length) execOpts.env = env;
          if (base.timeoutMs) execOpts.timeoutMs = base.timeoutMs;
          if (base.input !== undefined) execOpts.input = base.input;
          result = await dialect.exec(command, execOpts);
          recorded?.sh.push(
            dialect.shell === 'bash'
              ? { command, result }
              : { command, result, shell: dialect.shell },
          );
        }
        op({
          kind: dialect.kind,
          effect,
          detail: command,
          outcome,
          durationMs: performance.now() - t0,
          exitCode: result.exitCode,
          quiet,
        });
        if (result.exitCode !== 0 && !nothrow) throw new ShellError(result);
        return result;
      };
      const cmd: ShellCommand = {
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
        },
      };
      return cmd;
    };
    const sh = ((strings: TemplateStringsArray, ...values: unknown[]) =>
      create(dialect.build(strings, values))) as Sh;
    sh.raw = (command: string) => create(command);
    sh.as = (effect: EffectClass) => makeSh(base, effect, dialect);
    sh.with = (more: ShellOptions) =>
      makeSh({ ...base, ...more, env: { ...base.env, ...more.env } }, override, dialect);
    return sh;
  };
  const sh = makeSh({});
  const ps = makeSh({}, undefined, POWERSHELL);

  // ---- fs -------------------------------------------------------------------------------
  const abs = (p: string) => (isAbsolute(p) ? p : resolve(cwd, p));
  const inside = (p: string) => {
    const a = abs(p);
    return a === cwd || a.startsWith(cwd.endsWith(sep) ? cwd : cwd + sep);
  };
  const writeEffect = (p: string): EffectClass => (inside(p) ? 'local-write' : 'unknown');
  const fsOp = async <T>(
    effect: EffectClass,
    detail: string,
    fn: () => Promise<T>,
    stub: T,
  ): Promise<T> => {
    const t0 = performance.now();
    let outcome = await gate(effect, detail, 'fs');
    if (outcome === 'replayed') outcome = 'stubbed'; // writes outside the workspace never run in verify
    const r = outcome === 'ran' ? await fn() : stub;
    op({ kind: 'fs', effect, detail, outcome, durationMs: performance.now() - t0 });
    return r;
  };
  const applyEdits = (path: string, text: string, edits: EditSpec[]): string => {
    let out = text;
    for (const spec of edits) {
      let e = spec;
      let count = e.old === '' ? 0 : out.split(e.old).length - 1;
      // Claude Code matches Edit text across line endings, so an edit recorded with \n can be
      // meant for a file saved with \r\n (common on Windows). Try that only when the exact
      // text is not there, and keep the file's own line endings.
      if (count === 0 && e.old.includes('\n') && !e.old.includes('\r') && out.includes('\r\n')) {
        const crlf = (t: string) => t.replace(/\r?\n/g, '\r\n');
        e = { ...e, old: crlf(e.old), new: crlf(e.new) };
        count = out.split(e.old).length - 1;
      }
      if (count === 0 || (count > 1 && !e.replaceAll)) throw new EditMismatchError(path, spec.old);
      const { old, new: replacement } = e;
      out = e.replaceAll ? out.split(old).join(replacement) : out.replace(old, () => replacement);
    }
    return out;
  };
  const walk = async (dir: string, out: string[]) => {
    for (const ent of await readdir(dir, { withFileTypes: true })) {
      if (ent.name === '.git' || ent.name === 'node_modules') continue;
      const p = resolve(dir, ent.name);
      if (ent.isDirectory()) await walk(p, out);
      else out.push(relative(cwd, p).split(sep).join('/'));
    }
  };
  const fs: ReflexFs = {
    read: (p) => fsOp('read', `read ${p}`, () => readFile(abs(p), 'utf8'), ''),
    readJson: async <T>(p: string) => JSON.parse(await fs.read(p)) as T,
    exists: (p) =>
      fsOp(
        'read',
        `exists ${p}`,
        () =>
          stat(abs(p)).then(
            () => true,
            () => false,
          ),
        false,
      ),
    stat: (p) =>
      fsOp(
        'read',
        `stat ${p}`,
        () =>
          stat(abs(p)).then(
            (st) => ({ size: st.size, mtimeMs: st.mtimeMs, isDirectory: st.isDirectory() }),
            () => null,
          ),
        null,
      ),
    list: (p) =>
      fsOp(
        'read',
        `list ${p}`,
        async () =>
          (await readdir(abs(p), { withFileTypes: true }))
            .map((d) => ({ name: d.name, isDirectory: d.isDirectory() }))
            .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
        [],
      ),
    move: (from, to, opts = {}) => {
      const effect = maxEffect(writeEffect(from), writeEffect(to));
      return fsOp(
        effect,
        `move ${from} -> ${to}`,
        async () => {
          const src = abs(from);
          const dest = abs(to);
          await stat(src); // a missing source fails here, with the usual ENOENT
          if (
            !opts.overwrite &&
            (await stat(dest).then(
              () => true,
              () => false,
            ))
          )
            throw new ReflexError(`Not moving ${from}: ${to} already exists`);
          await mkdir(dirname(dest), { recursive: true });
          try {
            await rename(src, dest);
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
            // Another drive or file system: copy, then remove the original.
            await cp(src, dest, {
              recursive: true,
              force: !!opts.overwrite,
              errorOnExist: !opts.overwrite,
            });
            await rm(src, { recursive: true, force: true });
          }
        },
        undefined,
      );
    },
    glob: (pattern) =>
      fsOp(
        'read',
        `glob ${pattern}`,
        async () => {
          const re = compileGlob(pattern.includes('/') ? pattern : `/${pattern}`).regex;
          const files: string[] = [];
          await walk(cwd, files);
          return files.filter((f) => re.test(f)).sort();
        },
        [],
      ),
    grep: (pattern, opts = {}) =>
      fsOp(
        'read',
        `grep ${pattern}${opts.path ? ` in ${opts.path}` : ''}`,
        async () => {
          const re = new RegExp(pattern, opts.ignoreCase ? 'i' : '');
          // As in ripgrep, a glob without `/` matches the file name at any depth.
          const globRe = opts.glob
            ? compileGlob(opts.glob.includes('/') ? opts.glob : `/${opts.glob}`).regex
            : null;
          const only = globRe
            ? (f: string) => globRe.test(opts.glob!.includes('/') ? f : f.split('/').pop()!)
            : null;
          const base = opts.path ? abs(opts.path) : cwd;
          const files: string[] = [];
          const info = await stat(base).catch(() => null);
          if (info?.isFile()) files.push(relative(cwd, base).split(sep).join('/'));
          else if (info) {
            // As Claude Code's Grep (ripgrep) does: skip hidden files and folders (`.reflex`
            // holds recorded runs) and whatever git ignores.
            const under = relative(cwd, base).split(sep).join('/');
            const listed = gitFiles(cwd);
            const all: string[] = [];
            if (listed) all.push(...listed.filter((f) => !under || f.startsWith(`${under}/`)));
            else await walk(base, all);
            files.push(...all.filter((f) => !f.split('/').some((part) => part.startsWith('.'))));
          }
          const out: string[] = [];
          for (const f of files.sort()) {
            if (only && !only(f)) continue;
            let text: string;
            try {
              text = await readFile(abs(f), 'utf8');
            } catch {
              continue;
            }
            if (text.includes('\u0000')) continue; // binary
            const lines = text.split(/\r?\n/);
            if (lines.at(-1) === '') lines.pop();
            const hits = lines.flatMap((l, i) => (re.test(l) ? [`${f}:${i + 1}:${l}`] : []));
            if (hits.length === 0) continue;
            if (opts.mode === 'files') out.push(f);
            else if (opts.mode === 'count') out.push(`${f}:${hits.length}`);
            else out.push(...hits);
          }
          return out.join('\n');
        },
        '',
      ),
    write: (p, content) =>
      fsOp(
        writeEffect(p),
        `write ${p}`,
        async () => {
          await mkdir(dirname(abs(p)), { recursive: true });
          await writeFile(abs(p), content);
        },
        undefined,
      ),
    writeJson: (p, value) => fs.write(p, `${JSON.stringify(value, null, 2)}\n`),
    append: (p, content) =>
      fsOp(
        writeEffect(p),
        `append ${p}`,
        async () => {
          await mkdir(dirname(abs(p)), { recursive: true });
          await writeFile(abs(p), content, { flag: 'a' });
        },
        undefined,
      ),
    prepend: (p, content) =>
      fsOp(
        writeEffect(p),
        `prepend ${p}`,
        async () => {
          const old = await readFile(abs(p), 'utf8').catch(() => '');
          await writeFile(abs(p), content + old);
        },
        undefined,
      ),
    edit: async (p, ...edits) => {
      // Check the targets even in dry runs, so drift shows up before anything is changed.
      const current = await readFile(abs(p), 'utf8');
      const next = applyEdits(p, current, edits);
      return fsOp(
        writeEffect(p),
        `edit ${p} (${edits.length} change${edits.length === 1 ? '' : 's'})`,
        () => writeFile(abs(p), next),
        undefined,
      );
    },
    addJsonEntry: async (p, key, value) => {
      const current = await readFile(abs(p), 'utf8');
      let next: string;
      try {
        next = addJsonEntry(current, String(key), String(value));
      } catch (err) {
        throw new Error(`Could not add "${key}" to ${p}: ${(err as Error).message}`);
      }
      return fsOp(writeEffect(p), `add "${key}" to ${p}`, () => writeFile(abs(p), next), undefined);
    },
    remove: (p) =>
      fsOp(
        writeEffect(p),
        `remove ${p}`,
        () => rm(abs(p), { recursive: true, force: true }),
        undefined,
      ),
    mkdir: (p) =>
      fsOp(
        writeEffect(p),
        `mkdir ${p}`,
        () => mkdir(abs(p), { recursive: true }).then(() => undefined),
        undefined,
      ),
  };

  // ---- http -----------------------------------------------------------------------------
  const response = (
    status: number,
    headers: Record<string, string>,
    text: string,
  ): HttpResponse => ({
    status,
    headers,
    text,
    json: <T>() => JSON.parse(text) as T,
  });
  const request = async (url: string, init: HttpRequest = {}): Promise<HttpResponse> => {
    const method = (init.method ?? 'GET').toUpperCase();
    const effect: EffectClass =
      method === 'GET' || method === 'HEAD' || method === 'OPTIONS' ? 'read' : 'external';
    const detail = `${method} ${url}`;
    const t0 = performance.now();
    const outcome = await gate(effect, detail, 'http');
    let res: HttpResponse;
    if (outcome === 'stubbed') {
      res = response(0, {}, '');
    } else if (outcome === 'replayed') {
      const i =
        cassette?.http.findIndex(
          (r, k) => !used.http.has(k) && r.method === method && r.url === url,
        ) ?? -1;
      if (i >= 0) {
        used.http.add(i);
        const r = cassette!.http[i]!;
        res = response(r.status, r.headers, r.text);
      } else if (effect === 'read') {
        throw new MissingRecordingError(`No recording for ${detail}; verification runs offline.`);
      } else {
        res = response(0, {}, '');
      }
    } else {
      const headers: Record<string, string> = { ...init.headers };
      let body: string | undefined;
      if (init.body !== undefined) {
        body = typeof init.body === 'string' ? init.body : JSON.stringify(init.body);
        if (typeof init.body !== 'string') headers['content-type'] ??= 'application/json';
      }
      const r = await fetch(url, { method, headers, ...(body === undefined ? {} : { body }) });
      const text = await r.text();
      const h: Record<string, string> = {};
      r.headers.forEach((v, k) => {
        h[k] = v;
      });
      res = response(r.status, h, text);
      recorded?.http.push({ method, url, status: r.status, headers: h, text });
    }
    op({ kind: 'http', effect, detail, outcome, durationMs: performance.now() - t0 });
    return res;
  };
  const http: ReflexHttp = {
    request,
    get: (url, headers) => request(url, headers ? { headers } : {}),
    post: (url, body, headers) =>
      request(url, { method: 'POST', body, ...(headers ? { headers } : {}) } as HttpRequest),
  };

  // ---- holes ----------------------------------------------------------------------------
  const callHole = async (req: HoleRequest): Promise<unknown> => {
    const { kind, name } = req;
    const t0 = performance.now();
    let answer: unknown;
    let outcome: OpEvent['outcome'] = 'ran';
    let reply: HoleReply | undefined;
    if (mode === 'verify') {
      const i = cassette?.holes.findIndex((h, k) => !used.holes.has(k) && h.name === name) ?? -1;
      if (i < 0) throw new MissingRecordingError(`No recorded answer for hole "${name}".`);
      used.holes.add(i);
      answer = cassette!.holes[i]!.answer;
      outcome = 'replayed';
    } else if (mode === 'dry-run' && !opts.holes) {
      answer =
        kind === 'judge'
          ? { answer: true, reason: 'dry run' }
          : kind === 'choose'
            ? req.options?.[0]
            : `<${name}>`;
      outcome = 'stubbed';
    } else if (opts.holes) {
      reply = await opts.holes(req);
      answer = reply.answer;
    } else {
      throw new HoleUnavailableError(
        `AI hole "${name}" needs the hole backend, which is not configured.`,
      );
    }
    recorded?.holes.push({ name, answer: jsonSafe(answer) });
    op({
      kind: 'hole',
      effect: 'pure',
      detail: `${kind} ${name}`,
      outcome,
      durationMs: performance.now() - t0,
      ...(reply?.usage ? { usage: reply.usage } : {}),
      ...(reply?.cached ? { cached: true } : {}),
      ...(reply?.learned ? { learned: true } : {}),
    });
    return answer;
  };
  const base = (kind: keyof Holes, name: string, o?: HoleOptions): HoleRequest => ({
    kind,
    name,
    ...(o?.input !== undefined ? { input: jsonSafe(o.input) } : {}),
    ...(o?.instructions ? { instructions: o.instructions } : {}),
    ...(o?.model ? { model: o.model } : {}),
    ...(o?.maxOutputTokens ? { maxOutputTokens: o.maxOutputTokens } : {}),
  });
  const hole: Holes = {
    write: async (name, o) => String(await callHole(base('write', name, o))),
    choose: async (name, options, o) => {
      const answer = await callHole({ ...base('choose', name, o), options: [...options] });
      if (!options.includes(answer as never))
        throw new HoleAnswerError(
          `Hole "${name}" chose "${String(answer)}", not one of ${options.join(', ')}.`,
        );
      return answer as never;
    },
    judge: async (name, o) => {
      const a = (await callHole(base('judge', name, o))) as { answer?: unknown; reason?: unknown };
      return { answer: a?.answer === true, reason: typeof a?.reason === 'string' ? a.reason : '' };
    },
    extract: async (name, schema, o) => {
      const answer = await callHole({
        ...base('extract', name, o),
        schema: z.toJSONSchema(schema, { unrepresentable: 'any' }) as Record<string, unknown>,
      });
      // A dry run has no answer to check; later steps see an empty object.
      if (mode === 'dry-run' && !opts.holes) return {} as never;
      return schema.parse(answer);
    },
    fix: async (name, o) => String(await callHole(base('fix', name, o))),
  };

  // ---- steps ----------------------------------------------------------------------------
  let stepCounter = 0;
  const runStep = async <T>(
    name: string,
    fn: () => T | PromiseLike<T>,
    external: boolean,
  ): Promise<T> => {
    const index = stepCounter++;
    const key = `${index}:${name}`;
    if (done.has(key)) {
      const output = done.get(key);
      emit({ t: 'step', index, name, status: 'ok', durationMs: 0, replayed: true, output });
      return output as T;
    }
    const parent = stepScope.getStore();
    let approved = parent?.approved ?? false;
    if (external) {
      if (!allows('external')) throw new UndeclaredEffectError('external', `step "${name}"`);
      if ((mode === 'live' || mode === 'record') && !approved) {
        await confirmExternal(name, 'external');
        approved = true;
      }
    }
    emit({ t: 'step-start', index, name, external });
    const t0 = performance.now();
    try {
      const out = await stepScope.run({ index, name, approved }, async () => fn());
      emit({
        t: 'step',
        index,
        name,
        status: 'ok',
        durationMs: performance.now() - t0,
        output: jsonSafe(out),
      });
      return out;
    } catch (err) {
      emit({
        t: 'step',
        index,
        name,
        status: 'error',
        durationMs: performance.now() - t0,
        error: errText(err),
      });
      throw err;
    }
  };
  const step = (<T>(name: string, fn: () => T | PromiseLike<T>) =>
    runStep(name, fn, false)) as StepFn;
  step.external = (name, fn) => runStep(name, fn, true);

  // ---- helpers --------------------------------------------------------------------------
  const readSh = sh.as('read');
  const git: GitHelpers = {
    root: async () => (await readSh`git rev-parse --show-toplevel`.quiet()).stdout.trim(),
    head: async () => (await readSh`git rev-parse HEAD`.quiet()).stdout.trim(),
    branch: async () => (await readSh`git rev-parse --abbrev-ref HEAD`.quiet()).stdout.trim(),
    isClean: async () => (await readSh`git status --porcelain`.quiet()).stdout.trim() === '',
    lastTag: async () => {
      const r = await readSh`git describe --tags --abbrev=0`.nothrow().quiet();
      return r.exitCode === 0 ? r.stdout.trim() : null;
    },
  };
  const now = () => new Date(fixedNow ?? Date.now());
  const env = {
    get: (name: string) => opts.env?.[name] ?? process.env[name],
    cwd,
    invokedFrom: opts.invokedFrom ? resolve(cwd, opts.invokedFrom) : cwd,
    os: process.platform,
    now,
    today: () => localDate(now()),
  };

  // ---- run ------------------------------------------------------------------------------
  let parsedParams: unknown;
  emit({
    t: 'start',
    runId,
    script: def.name,
    mode,
    params: jsonSafe(opts.params ?? {}),
    cwd,
    ...(opts.sourceHash ? { sourceHash: opts.sourceHash } : {}),
    at: Date.now(),
  });
  let status: RunStatus = 'ok';
  let error: string | undefined;
  let errorName: string | undefined;
  let returned: unknown;
  try {
    if (def.params) {
      const r = def.params.safeParse(opts.params ?? {});
      if (!r.success) throw new TypeError(`Invalid params:\n${z.prettifyError(r.error)}`);
      parsedParams = r.data;
    } else {
      parsedParams = opts.params ?? {};
    }
    const ctx: RunContext<unknown> = {
      params: parsedParams,
      mode,
      sh,
      ps,
      fs,
      http,
      hole,
      step,
      git,
      env,
      log: (message) => emit({ t: 'log', message }),
      abort: (message) => {
        throw new AbortError(message);
      },
      assert: (condition, message) => {
        if (!condition) throw new AssertionFailedError(message);
      },
      call: async (name, params = {}) => {
        if (!opts.call) throw new ReflexError(`call("${name}") needs the rfx CLI to find scripts.`);
        return opts.call(name, params);
      },
    };
    returned = await def.run(ctx as RunContext<never>);
    if (def.output && mode !== 'dry-run') {
      const r = def.output.safeParse(returned);
      if (!r.success)
        throw new AssertionFailedError(
          `The script returned the wrong shape:\n${z.prettifyError(r.error)}`,
        );
      returned = r.data;
    }
  } catch (err) {
    error = errText(err);
    errorName = err instanceof Error ? err.name : 'Error';
    if (err instanceof AbortError) status = 'aborted';
    else if (err instanceof ConfirmationRequiredError) status = err.denied ? 'aborted' : 'held';
    else status = 'failed';
  }
  const durationMs = performance.now() - started;
  const end: RunEvent = { t: 'end', status, durationMs };
  if (error !== undefined) end.error = error;
  if (errorName !== undefined) end.errorName = errorName;
  emit(end);

  const result: RunResult = { runId, status, durationMs, steps, ops };
  if (error !== undefined) result.error = error;
  if (errorName !== undefined) result.errorName = errorName;
  if (returned !== undefined) result.returned = jsonSafe(returned);
  if (recorded) result.cassette = recorded;
  return result;
}

/**
 * Spellings a command may use for a folder: as given, its real path and macOS `/private` form,
 * forward slashes, and Git Bash `/c/...`.
 */
function folderSpellings(folder: string): string[] {
  return folderAliases(folder).flatMap((alias) => {
    const f = alias.replace(/[\\/]+$/, '');
    const fwd = f.replace(/\\/g, '/');
    const out = [f, fwd];
    const drive = /^([A-Za-z]):\//.exec(fwd);
    if (drive) out.push(`/${drive[1]!.toLowerCase()}${fwd.slice(2)}`);
    return out.filter((s) => s.length > 1).map((s) => s.toLowerCase());
  });
}

/** Whether a command names one of the confined folders (case-insensitive, any slash style). */
export function namesConfined(command: string, folders: string[] | undefined): boolean {
  if (!folders?.length) return false;
  const c = command.toLowerCase();
  const cf = c.replace(/\\/g, '/');
  return folders.some((f) =>
    folderSpellings(f).some((s) => {
      for (const text of [c, cf]) {
        for (let i = text.indexOf(s); i !== -1; i = text.indexOf(s, i + 1)) {
          const next = text[i + s.length] ?? '';
          if (next === '' || /[\\/"'\s;&|)]/.test(next)) return true;
        }
      }
      return false;
    }),
  );
}

const SYSTEM_FOLDER =
  /^(?:bin|boot|dev|etc|lib|lib64|mnt|opt|private|proc|root|sbin|sys|tmp|usr|var|Library|System|Users|Volumes|Windows)$/i;

/**
 * Absolute paths a command passes as arguments or redirects to that are outside `root` (null
 * devices aside). Whole arguments only, and not the ones that are text (`pathArgs`): a commit
 * message that mentions `/api/users` is not a path. `~` and `$HOME` count as the home folder. Text neither parser reads is scanned as is.
 */
export function pathsOutside(
  command: string,
  root: string,
  shell: 'bash' | 'powershell' = 'bash',
): string[] {
  const inside = folderSpellings(root).map((r) => r.replace(/\\/g, '/'));
  const absolute = /^(?:[A-Za-z]:[\\/]|\/|~(?:[\\/]|$)|\$HOME(?:[\\/]|$)|\$env:\w+[\\/])/;
  const out: string[] = [];
  for (const { text: a, maybe } of pathArgs(command, shell)) {
    if (!absolute.test(a)) continue;
    // Text in a small program is a site address (`/api`) unless it starts in a system folder, or
    // in one this machine has. The list keeps the answer the same on Windows, which has no `/etc`.
    const top = /^\/([^/]+)/.exec(a)?.[1];
    if (maybe && top && !SYSTEM_FOLDER.test(top) && !existsSync(`/${top}`)) continue;
    const p = a.toLowerCase().replace(/\\/g, '/');
    if (/^\/dev\/(?:null|stdout|stderr|stdin|tty)$/.test(p)) continue;
    if (inside.some((r) => p === r || p.startsWith(`${r}/`))) continue;
    out.push(a);
  }
  return out;
}

/** Files git tracks or would track under `dir` (relative, `/`), or null outside a git repo. */
function gitFiles(dir: string): string[] | null {
  const r = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
    cwd: dir,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0) return null;
  return [...new Set(r.stdout.split('\0').filter(Boolean))].sort();
}
