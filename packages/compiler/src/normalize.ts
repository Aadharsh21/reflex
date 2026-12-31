import { posix } from 'node:path';
import { tryParseBash } from '@reflex/core/bash';
import type { EffectClass } from '@reflex/core/effects';
import { classifyShell } from '@reflex/core/effects';
import { sha256 } from '@reflex/core/hash';
import type { Action, ActionKind, EditHunk, Episode, ResultSummary } from '@reflex/core/ir';
import { isTruncated, type JournalLine, textOf } from '@reflex/core/journal';
import { jsonEntry } from '@reflex/core/json-entry';
import { folderAliases, isAbsoluteAny, relativize } from '@reflex/core/paths';
import { classifyPowerShell } from '@reflex/core/powershell';
import { withoutAttribution } from './attribution.ts';
import { type JsonEntry, typedIn } from './generalize.ts';

/**
 * Turns captured tool calls into IR actions: repo-relative POSIX paths, parsed shell commands
 * with effect classes, edits as structured hunks, everything else as generic actions.
 */

const READ_VERBS =
  /(?:^|_)(?:get|list|search|read|fetch|query|find|lookup|describe|show|view|status|count)(?:_|$)/i;
const WRITE_VERBS =
  /(?:^|_)(?:create|update|delete|remove|send|post|put|patch|write|set|add|merge|close|comment|publish|deploy|upload|move|rename|assign|invite|archive)(?:_|$)/i;

/** Effect of an MCP tool, guessed from its name (`mcp__server__tool`). */
export function mcpEffect(tool: string): EffectClass {
  const name = tool.split('__').pop() ?? tool;
  if (WRITE_VERBS.test(name)) return 'external';
  if (READ_VERBS.test(name)) return 'read';
  return 'unknown';
}

function obj(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

const EXITED = /^Exit code (\d+)\r?\n([\s\S]*)$/;

function resultOf(tool: string, response: unknown, failed: boolean, error: unknown): ResultSummary {
  const r = obj(response);
  let output: string;
  let truncated = false;
  let digest: string | undefined;
  const take = (v: unknown): string => {
    if (isTruncated(v)) {
      truncated = true;
      digest = v.sha256;
    }
    return textOf(v);
  };
  if (tool === 'Bash' || tool === 'PowerShell') {
    const out = take(r.stdout ?? r.output);
    const errText = take(r.stderr);
    output = errText ? (out ? `${out}\n${errText}` : errText) : out;
    if (output === '' && typeof response === 'string') output = response;
    // Shapes we have not seen yet: keep whatever text there is rather than nothing.
    else if (output === '' && r.stdout === undefined && r.output === undefined && response)
      output = take(response);
  } else if (tool === 'Read' && r.file) {
    output = take(obj(r.file).content);
  } else if ((typeof r.content === 'string' && r.content !== '') || isTruncated(r.content)) {
    // Grep in content mode answers `{ content, filenames: [] }`: the lines are in `content`.
    output = take(r.content);
  } else if (Array.isArray(r.filenames)) {
    output = r.filenames.map((f) => textOf(f)).join('\n');
  } else if (typeof r.content === 'string') {
    output = r.content;
  } else {
    output = response === null || response === undefined ? '' : take(response);
  }
  const exitCode =
    typeof r.exit_code === 'number'
      ? r.exit_code
      : typeof r.exitCode === 'number'
        ? r.exitCode
        : undefined;
  const summary: ResultSummary = {
    status: failed ? 'error' : 'ok',
    output,
    truncated,
    changedFiles: [],
  };
  if (exitCode !== undefined) summary.exitCode = exitCode;
  else if (tool === 'Bash' || tool === 'PowerShell') summary.exitCode = failed ? 1 : 0;
  if (failed) summary.error = textOf(error) || 'failed';
  // Claude Code reports a non-zero exit as a failure, with the output after `Exit code N`.
  const exited =
    failed && (tool === 'Bash' || tool === 'PowerShell') ? EXITED.exec(summary.error ?? '') : null;
  if (exited && output === '') {
    summary.output = exited[2]!;
    summary.exitCode = Number(exited[1]);
  }
  if (digest) summary.digest = digest;
  return summary;
}

function hunks(input: Record<string, unknown>): EditHunk[] {
  if (Array.isArray(input.edits)) {
    return input.edits.map((e) => {
      const o = obj(e);
      return {
        old: textOf(o.old_string),
        new: textOf(o.new_string),
        replaceAll: o.replace_all === true,
      };
    });
  }
  return [
    {
      old: textOf(input.old_string),
      new: textOf(input.new_string),
      replaceAll: input.replace_all === true,
    },
  ];
}

/** The file after a recorded edit, with \n line endings (Edit matches text across them). */
function edited(original: string, input: Record<string, unknown>): string {
  const lf = (s: string) => s.replace(/\r\n/g, '\n');
  return hunks(input).reduce(
    (text, h) =>
      h.replaceAll
        ? text.split(lf(h.old)).join(lf(h.new))
        : text.replace(lf(h.old), () => lf(h.new)),
    lf(original),
  );
}

/** Strip the repo root from paths in output text so they match repo-relative arguments. */
function rootRelativeOutput(r: ResultSummary, root: string): ResultSummary {
  const posix = root.replace(/\\/g, '/').replace(/\/+$/, '');
  if (posix === '' || posix === '/') return r;
  let out = r.output.split(`${posix}/`).join('');
  const win = root.replace(/\//g, '\\').replace(/\\+$/, '');
  if (win !== posix) out = out.split(`${win}\\`).join('');
  return { ...r, output: out };
}

/** A folder with forward slashes, no slash at the end, and Git Bash `/c/` as `c:/`. */
function folderPath(p: string): string {
  let f = p
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/\\/g, '/')
    .replace(/\/+$/, '');
  const gitBash = /^\/([A-Za-z])(\/.*)?$/.exec(f);
  if (gitBash) f = `${gitBash[1]}:${gitBash[2] ?? ''}`;
  return f;
}

/** One spelling of a folder, to compare it: Windows drives are lowercased. */
function folderKey(p: string): string {
  const f = folderPath(p);
  return /^[A-Za-z]:/.test(f) ? f.toLowerCase() : f;
}

/** The path of a folder from the one of `roots` (folder keys) that holds it, or null. */
function insideOf(target: string, roots: Set<string>): string | null {
  for (const alias of folderAliases(target)) {
    const path = folderPath(alias);
    if (path.split('/').includes('..')) continue;
    for (const root of roots)
      if (folderKey(alias).startsWith(`${root}/`)) return path.slice(root.length + 1);
  }
  return null;
}

const CD_PREFIX =
  /^\s*(?:cd|Set-Location|sl|Push-Location|pushd)\s+(?:-LiteralPath\s+|-Path\s+)?("[^"]+"|'[^']+'|[^\s;&|]+)\s*(?:&&|;)\s*/i;

/**
 * Claude often starts a command with `cd "<the repo>" &&`. That step changes nothing (commands
 * already run there), and it carries a machine-specific path that makes two runs of the same
 * task look different. Returns the command without it, or the command unchanged. A `cd` to a
 * folder inside the repo stays, spelled from the repo: `cd /c/work/repo/src &&` is `cd src &&`.
 */
export function stripCdToRoot(command: string, roots: string[]): string {
  const keys = new Set(roots.filter(Boolean).flatMap(folderAliases).map(folderKey));
  let out = command;
  for (;;) {
    const m = CD_PREFIX.exec(out);
    if (!m) return out;
    const target = m[1]!.replace(/^["']|["']$/g, '');
    // A relative folder is the repo only as `.`: anything else is relative to the shell's own
    // folder, not to this process's, so it is never resolved here.
    const absolute = /^(?:[A-Za-z]:[\\/]|[\\/])/.test(target);
    if (!absolute && !/^\.[\\/]?$/.test(target)) return out;
    if (absolute && !folderAliases(target).some((t) => keys.has(folderKey(t)))) {
      const inside = insideOf(target, keys);
      return inside === null ? out : out.replace(m[1]!, () => m[1]!.replace(target, () => inside));
    }
    out = out.slice(m[0].length);
  }
}

/**
 * The folder a command ran in, from the repo: null for the repo itself (or when unknown), the
 * full path when it is outside.
 */
function startFolder(cwd: string, root: string): string | null {
  const roots = new Set(folderAliases(root).map(folderKey));
  if (cwd === '' || root === '' || folderAliases(cwd).some((f) => roots.has(folderKey(f))))
    return null;
  return insideOf(cwd, roots) ?? folderPath(cwd);
}

/** A folder as one word of a command. */
function folderWord(folder: string, powershell: boolean): string {
  if (/^[\w./:@+-]+$/.test(folder) && !folder.startsWith('-')) return folder;
  return `'${folder.replace(/'/g, powershell ? "''" : "'\\''")}'`;
}

/**
 * Claude's shell stays in the folder of the last `cd`, but each step of a script starts at the
 * repo. A command recorded in a subfolder gets that `cd` in front. A `cd` of its own is joined
 * with it: `cd ../lib && ls`, run in `src/app`, is `cd src/lib && ls`.
 */
function startingIn(folder: string, command: string, powershell: boolean): string {
  const m = CD_PREFIX.exec(command);
  const target = (m?.[1] ?? '').replace(/^["']|["']$/g, '');
  if (/^(?:[A-Za-z]:[\\/]|[\\/~])/.test(target)) return command;
  if (m && /^[\w./\\ @+][\w./\\ @+-]*$/.test(target)) {
    const joined = posix.join(folder, folderPath(target)).replace(/\/$/, '');
    const rest = command.slice(m[0].length);
    if (joined === '.') return rest;
    if (!joined.startsWith('..'))
      return command.replace(m[1]!, () => folderWord(joined, powershell));
  }
  // `cd src && a & b` would start only `a` in src.
  const background = !powershell && tryParseBash(command)?.items.some((i) => i.op === '&');
  const then = powershell || background ? ';' : ' &&';
  return `cd ${folderWord(folder, powershell)}${then} ${command}`;
}

/**
 * The episode with `cd <repo> &&` prefixes removed from its shell commands. Ingest already does
 * this; episodes stored by older versions still carry them, and replaying one in the verifier
 * would run the command in the real repo instead of the sandbox.
 */
export function withoutRootCd(ep: Episode): Episode {
  let changed = false;
  const actions = ep.actions.map((a) => {
    if (a.kind !== 'shell' || typeof a.args.command !== 'string') return a;
    const command = stripCdToRoot(a.args.command, [ep.repo.root]);
    if (command === a.args.command) return a;
    changed = true;
    const commands = Array.isArray(a.args.commands)
      ? CD_PREFIX.test(command)
        ? (a.args.shell === 'powershell' ? classifyPowerShell : classifyShell)(
            command,
          ).commands.map((c) => ({ argv: c.argv, effect: c.effect }))
        : (a.args.commands as { argv?: unknown }[]).filter(
            (c, i) =>
              !(i === 0 && Array.isArray(c.argv) && /^(?:cd|pushd)$/i.test(String(c.argv[0]))),
          )
      : a.args.commands;
    return { ...a, args: { ...a.args, command, commands } };
  });
  return changed ? { ...ep, actions } : ep;
}

/**
 * The episode as a script should repeat it: no `cd` to the recorded folder, and no attribution to
 * Claude in commit messages. The stored recording keeps both.
 */
export function replayable(recorded: Episode): Episode {
  const ep = withoutRootCd(recorded);
  let changed = false;
  const actions = ep.actions.map((a) => {
    // An entry counts only when the user typed its key; otherwise the edit is text like any other.
    const entry = a.args.entry as JsonEntry | undefined;
    if (entry && !typedIn(ep.prompts, entry.key)) {
      changed = true;
      const { entry: _entry, ...args } = a.args;
      return { ...a, args };
    }
    if (a.kind !== 'shell' || typeof a.args.command !== 'string') return a;
    const command = withoutAttribution(a.args.command);
    if (command === a.args.command) return a;
    changed = true;
    const { commands } = (a.args.shell === 'powershell' ? classifyPowerShell : classifyShell)(
      command,
    );
    return {
      ...a,
      args: {
        ...a.args,
        command,
        commands: commands.map((c) => ({ argv: c.argv, effect: c.effect })),
      },
    };
  });
  return changed ? { ...ep, actions } : ep;
}

/** Normalize one tool-call journal line. Returns null for lines that are not tool calls. */
export function normalizeToolCall(
  line: JournalLine,
  root: string,
  seq: number,
  startedIn = '',
): Action | null {
  if (line.event !== 'post-tool-use' && line.event !== 'post-tool-use-failure') return null;
  const d = line.data;
  const tool = str(d.tool) ?? 'unknown';
  const failed = line.event === 'post-tool-use-failure';
  const input = obj(d.input);
  const rel = (p: unknown) => (typeof p === 'string' ? relativize(p, root) : undefined);
  const base = {
    id: `${line.session}:${line.ts}:${seq}`,
    seq,
    tool,
    failed,
    pruned: null,
    ts: line.ts,
    result: rootRelativeOutput(resultOf(tool, d.response, failed, d.error), root),
  } as const;
  const extra: { toolUseId?: string; durationMs?: number } = {};
  if (typeof d.toolUseId === 'string') extra.toolUseId = d.toolUseId;
  if (typeof d.durationMs === 'number') extra.durationMs = d.durationMs;

  if (d.ignored === true) {
    return { ...base, ...extra, kind: 'other', args: {}, effect: 'unknown', pruned: 'ignored' };
  }

  let kind: ActionKind = 'other';
  let effect: EffectClass = 'unknown';
  let args: Record<string, unknown> = {};
  const result = { ...base.result };

  const folder = startFolder(startedIn, root);

  switch (tool) {
    case 'Bash':
    case 'PowerShell': {
      // The hook's cwd is the shell's folder after the command ran, so after `cd src && ...` it
      // is src, and that cd must stay. Where this command started is `startedIn`.
      const recorded = textOf(input.command);
      const command = stripCdToRoot(
        folder === null ? recorded : startingIn(folder, recorded, tool === 'PowerShell'),
        [root],
      );
      const shell = tool === 'PowerShell' ? classifyPowerShell(command) : classifyShell(command);
      kind = 'shell';
      effect = shell.effect;
      args = {
        command,
        commands: shell.commands.map((c) => ({ argv: c.argv, effect: c.effect })),
        parsed: shell.parsed,
      };
      if (tool === 'PowerShell') args.shell = 'powershell';
      if (typeof input.description === 'string') args.description = input.description;
      if (input.run_in_background === true) args.background = true;
      break;
    }
    case 'Read':
      kind = 'read';
      effect = 'read';
      args = { path: rel(input.file_path) };
      if (typeof input.offset === 'number') args.offset = input.offset;
      if (typeof input.limit === 'number') args.limit = input.limit;
      break;
    case 'Write': {
      kind = 'write';
      const path = rel(input.file_path) ?? '';
      effect = path.startsWith('/') || /^[A-Za-z]:\//.test(path) ? 'unknown' : 'local-write';
      args = { path, content: input.content ?? '' };
      result.changedFiles = [path];
      break;
    }
    case 'Edit':
    case 'MultiEdit': {
      kind = 'edit';
      const path = rel(input.file_path) ?? '';
      effect = path.startsWith('/') || /^[A-Za-z]:\//.test(path) ? 'unknown' : 'local-write';
      args = { path, hunks: hunks(input) };
      const original = obj(d.response).originalFile;
      if (isTruncated(original)) args.baseHash = original.sha256;
      else if (typeof original === 'string') {
        args.baseHash = sha256(original);
        const entry = /\.json$/i.test(path) ? jsonEntry(original, edited(original, input)) : null;
        if (entry) args.entry = entry;
      }
      result.changedFiles = [path];
      break;
    }
    case 'NotebookEdit': {
      kind = 'edit';
      const path = rel(input.notebook_path) ?? '';
      effect = 'local-write';
      args = {
        path,
        cell: input.cell_id ?? null,
        mode: input.edit_mode ?? 'replace',
        source: input.new_source ?? '',
      };
      result.changedFiles = [path];
      break;
    }
    case 'Grep':
    case 'Glob': {
      kind = 'search';
      effect = 'read';
      args = { ...input };
      if (typeof input.path === 'string') args.path = rel(input.path);
      // Without a path, or with a relative one, these look from the shell's folder too.
      if (folder !== null && (typeof input.path !== 'string' || !isAbsoluteAny(input.path)))
        args.path = posix.join(folder, typeof args.path === 'string' ? args.path : '.');
      break;
    }
    case 'WebFetch':
    case 'WebSearch':
      kind = 'web';
      effect = 'read';
      args = { ...input };
      break;
    case 'TodoWrite':
    case 'ExitPlanMode':
    case 'EnterPlanMode':
      kind = 'other';
      effect = 'pure';
      args = {};
      break;
    default:
      if (tool.startsWith('mcp__')) {
        kind = 'mcp';
        effect = mcpEffect(tool);
        args = { ...input };
      } else {
        kind = 'other';
        effect = 'unknown';
        args = { ...input };
      }
  }
  // A read-only command that exited non-zero (`grep` with no match, `ls` of a folder not made
  // yet) still answered: its output can feed later steps, and the script runs it the same way.
  if (
    kind === 'shell' &&
    base.failed &&
    (effect === 'read' || effect === 'pure') &&
    EXITED.test(result.error ?? '')
  ) {
    const { error: _error, ...rest } = result;
    return {
      ...base,
      ...extra,
      failed: false,
      kind,
      effect,
      args,
      result: { ...rest, status: 'ok' },
    };
  }
  return { ...base, ...extra, kind, effect, args, result };
}
