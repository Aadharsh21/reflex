#!/usr/bin/env node
// An offline stand-in for `claude -p`, so the eval harness can be tested without spending any
// usage. Two modes, like the real CLI:
//  - agent mode (no --json-schema): carries out the steps in REFLEX_EVAL_PLAN (a JSON file with
//    {"actions": [...]}) in the current folder, sends the plugin's hooks the way Claude Code
//    does, and prints a `--output-format json` result with made-up, clearly fake usage numbers;
//  - schema mode (--json-schema, Reflex's own calls): answers from the schema, like the CLI
//    tests' fake-claude.
// REFLEX_EVAL_LIMIT_ONCE: if that file exists, delete it and answer with a usage-limit error.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
// The shells replay uses, found the same way: on Windows Git Bash is usually not on PATH.
import { findBash, findPowerShell } from '../../packages/runtime/src/shell.ts';

const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

let stdin = '';
process.stdin.on('data', (d) => {
  stdin += d;
});
process.stdin.on('end', () => {
  const schema = flag('--json-schema');
  if (schema) answerSchema(JSON.parse(schema));
  else agent(stdin.trim());
});

function print(result) {
  process.stdout.write(JSON.stringify({ type: 'result', ...result }));
}

function answerSchema(schema) {
  const props = schema.properties ?? {};
  let out = {};
  if ('text' in props) out = { text: 'stand-in text' };
  else if ('choice' in props) out = { choice: props.choice.enum[0] };
  else if ('answer' in props) out = { answer: true, reason: 'stand-in' };
  else if ('value' in props) out = { value: {} };
  print({
    subtype: 'success',
    is_error: false,
    result: '',
    structured_output: out,
    total_cost_usd: 0.0013,
    usage: {
      input_tokens: 40,
      output_tokens: 20,
      cache_read_input_tokens: 1080,
      cache_creation_input_tokens: 0,
    },
  });
}

function agent(prompt) {
  const limit = process.env.REFLEX_EVAL_LIMIT_ONCE;
  const session = randomUUID();
  if (limit && existsSync(limit)) {
    rmSync(limit);
    print({
      subtype: 'success',
      is_error: true,
      result: 'Claude usage limit reached. Your limit will reset at 5am.',
      session_id: session,
      total_cost_usd: 0,
      usage: {},
    });
    process.exitCode = 1;
    return;
  }
  const cwd = process.cwd();
  const plugin = flag('--plugin-dir');
  const hook = (event, payload) => {
    if (!plugin) return;
    spawnSync(process.execPath, [join(plugin, 'dist', 'hook.mjs'), event], {
      input: JSON.stringify({ session_id: session, cwd, hook_event_name: event, ...payload }),
      env: process.env,
    });
  };
  const plan = JSON.parse(readFileSync(process.env.REFLEX_EVAL_PLAN, 'utf8'));
  const t0 = Date.now();
  hook('session-start', { source: 'startup' });
  hook('user-prompt-submit', { prompt });
  let n = 0;
  for (const a of plan.actions) {
    n++;
    const id = `toolu_${n}`;
    if ('bash' in a) {
      const r = spawnSync(findBash() ?? 'bash', ['-c', a.bash], { cwd, encoding: 'utf8' });
      const input = { command: a.bash, description: `Step ${n}` };
      if (r.status === 0)
        hook('post-tool-use', {
          tool_name: 'Bash',
          tool_use_id: id,
          tool_input: input,
          tool_response: { stdout: r.stdout, stderr: r.stderr, interrupted: false },
        });
      else
        hook('post-tool-use-failure', {
          tool_name: 'Bash',
          tool_use_id: id,
          tool_input: input,
          error: `Exit code ${r.status}\n${r.stdout}${r.stderr}`,
        });
    } else if ('pwsh' in a) {
      const exe = findPowerShell() ?? (process.platform === 'win32' ? 'powershell.exe' : 'pwsh');
      const r = spawnSync(exe, ['-NoProfile', '-NonInteractive', '-Command', a.pwsh], {
        cwd,
        encoding: 'utf8',
      });
      const input = { command: a.pwsh, description: `Step ${n}` };
      if (r.status === 0)
        hook('post-tool-use', {
          tool_name: 'PowerShell',
          tool_use_id: id,
          tool_input: input,
          tool_response: { stdout: r.stdout, stderr: r.stderr, interrupted: false },
        });
      else
        hook('post-tool-use-failure', {
          tool_name: 'PowerShell',
          tool_use_id: id,
          tool_input: input,
          error: `Exit code ${r.status}\n${r.stdout}${r.stderr}`,
        });
    } else if ('grep' in a || 'glob' in a) {
      // What Claude Code's Grep and Glob answer, computed here (paths relative, OS separators).
      const input = 'grep' in a ? a.grep : a.glob;
      const base = resolve(cwd, typeof input.path === 'string' ? input.path : '.');
      const files = listFiles(base).map((f) => relative(cwd, f));
      if ('glob' in a) {
        const re = globRegex(String(input.pattern));
        const hits = files.filter((f) =>
          re.test(relative(base, resolve(cwd, f)).split(sep).join('/')),
        );
        hook('post-tool-use', {
          tool_name: 'Glob',
          tool_use_id: id,
          tool_input: input,
          tool_response: {
            filenames: hits,
            durationMs: 1,
            numFiles: hits.length,
            truncated: false,
          },
        });
      } else {
        const re = new RegExp(String(input.pattern), input['-i'] ? 'i' : '');
        const only =
          typeof input.glob === 'string' ? globRegex(input.glob.replace(/^!/, '')) : null;
        const negate = typeof input.glob === 'string' && input.glob.startsWith('!');
        const lines = [];
        const names = [];
        for (const f of files) {
          const name = f.split(sep).join('/');
          if (only && only.test(name) === negate && only.test(name.split('/').pop()) === negate)
            continue;
          const text = readFileSync(resolve(cwd, f), 'utf8');
          const hit = text
            .split(/\r?\n/)
            .flatMap((l, i) => (re.test(l) ? [`${f}:${i + 1}:${l}`] : []));
          if (hit.length) {
            names.push(f);
            lines.push(...hit);
          }
        }
        const mode = input.output_mode ?? 'files_with_matches';
        hook('post-tool-use', {
          tool_name: 'Grep',
          tool_use_id: id,
          tool_input: input,
          tool_response:
            mode === 'content'
              ? {
                  mode,
                  numFiles: 0,
                  filenames: [],
                  content: lines.join('\n'),
                  numLines: lines.length,
                }
              : { mode, numFiles: names.length, filenames: names },
        });
      }
    } else if ('read' in a) {
      const path = resolve(cwd, a.read);
      const content = readFileSync(path, 'utf8');
      hook('post-tool-use', {
        tool_name: 'Read',
        tool_use_id: id,
        tool_input: { file_path: path },
        tool_response: { type: 'text', file: { filePath: path, content, startLine: 1 } },
      });
    } else if ('write' in a) {
      const path = resolve(cwd, a.write);
      const existed = existsSync(path);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, a.content);
      hook('post-tool-use', {
        tool_name: 'Write',
        tool_use_id: id,
        tool_input: { file_path: path, content: a.content },
        tool_response: { type: existed ? 'update' : 'create', filePath: path, content: a.content },
      });
    } else if ('edit' in a) {
      const path = resolve(cwd, a.edit);
      const original = readFileSync(path, 'utf8');
      const at = original.indexOf(a.old);
      if (at < 0 || (!a.all && original.indexOf(a.old, at + 1) >= 0))
        throw new Error(`stand-in: "${a.old}" is not unique in ${a.edit}`);
      writeFileSync(
        path,
        a.all
          ? original.split(a.old).join(a.new)
          : original.slice(0, at) + a.new + original.slice(at + a.old.length),
      );
      hook('post-tool-use', {
        tool_name: 'Edit',
        tool_use_id: id,
        tool_input: {
          file_path: path,
          old_string: a.old,
          new_string: a.new,
          replace_all: a.all === true,
        },
        tool_response: {
          filePath: path,
          oldString: a.old,
          newString: a.new,
          originalFile: original,
        },
      });
    }
  }
  hook('stop', { last_assistant_message: 'Done.', stop_hook_active: false });
  hook('session-end', { reason: 'other' });
  // Fake usage, shaped like a real run: a big cached system prompt read on every turn.
  const turns = n + 1;
  print({
    subtype: 'success',
    is_error: false,
    result: 'Done.',
    session_id: session,
    num_turns: turns,
    duration_ms: Date.now() - t0,
    total_cost_usd: Number((0.012 * turns).toFixed(4)),
    usage: {
      input_tokens: 6 * turns,
      output_tokens: 120 * turns,
      cache_read_input_tokens: 14000 * turns,
      cache_creation_input_tokens: 3200,
    },
  });
}

/** Files under `dir`, skipping .git and node_modules (as Claude Code's search tools do). */
function listFiles(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.git' || e.name === 'node_modules') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(p));
    else out.push(p);
  }
  return out.sort();
}

/** A glob (`**`, `*`, `?`) as a regular expression over `/`-separated paths. */
function globRegex(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      re += glob[i + 2] === '/' ? '(?:.*/)?' : '.*';
      i += glob[i + 2] === '/' ? 2 : 1;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}
