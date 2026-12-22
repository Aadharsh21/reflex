import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { segment } from '@reflex/compiler/segment';
import type { Episode } from '@reflex/core/ir';
import type { JournalLine } from '@reflex/core/journal';
import { execBashSync, findPowerShell } from '@reflex/runtime/shell';

export type RecordedStep =
  | { bash: string; description?: string }
  | { powershell: string; description?: string }
  | { read: string }
  | { write: string; content: string }
  | { edit: string; old: string; new: string };

/**
 * Perform a task in a real repo the way Claude Code would, and produce the journal the hooks
 * would have written for it. Outputs are real, so verification is tested against reality.
 */
let recordings = 0;

export function recordTask(
  root: string,
  prompt: string,
  steps: RecordedStep[],
  finalMessage = 'Done.',
  at = Date.now(),
): Episode {
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  let t = at;
  const session = `rec-${recordings++}`;
  const line = (event: JournalLine['event'], data: Record<string, unknown>): JournalLine => ({
    v: 1,
    ts: t++,
    event,
    session,
    cwd: root,
    data,
  });
  const lines: JournalLine[] = [
    line('session-start', { gitHead: head }),
    line('user-prompt-submit', { prompt, gitHead: head }),
  ];
  for (const s of steps) {
    if ('powershell' in s) {
      const ps = findPowerShell();
      if (!ps) throw new Error('PowerShell is not installed');
      const r = spawnSync(
        ps,
        ['-NoProfile', '-NonInteractive', '-Command', `${s.powershell}\nexit $LASTEXITCODE`],
        {
          cwd: root,
          encoding: 'utf8',
        },
      );
      const input: Record<string, unknown> = { command: s.powershell };
      if (s.description) input.description = s.description;
      if (r.status !== 0)
        lines.push(
          line('post-tool-use-failure', { tool: 'PowerShell', input, error: r.stderr || r.stdout }),
        );
      else
        lines.push(
          line('post-tool-use', {
            tool: 'PowerShell',
            input,
            response: { stdout: r.stdout, stderr: r.stderr },
          }),
        );
    } else if ('bash' in s) {
      const r = execBashSync(s.bash, root);
      const input: Record<string, unknown> = { command: s.bash };
      if (s.description) input.description = s.description;
      if (r.exitCode !== 0)
        lines.push(
          line('post-tool-use-failure', { tool: 'Bash', input, error: r.stderr || r.stdout }),
        );
      else
        lines.push(
          line('post-tool-use', {
            tool: 'Bash',
            input,
            response: { stdout: r.stdout, stderr: r.stderr },
          }),
        );
    } else if ('read' in s) {
      const content = readFileSync(join(root, s.read), 'utf8');
      lines.push(
        line('post-tool-use', {
          tool: 'Read',
          input: { file_path: join(root, s.read) },
          response: { type: 'text', file: { content } },
        }),
      );
    } else if ('write' in s) {
      mkdirSync(dirname(join(root, s.write)), { recursive: true });
      writeFileSync(join(root, s.write), s.content);
      lines.push(
        line('post-tool-use', {
          tool: 'Write',
          input: { file_path: join(root, s.write), content: s.content },
          response: { type: 'create' },
        }),
      );
    } else {
      const file = join(root, s.edit);
      const original = readFileSync(file, 'utf8');
      if (!original.includes(s.old)) throw new Error(`edit target missing in ${s.edit}`);
      writeFileSync(file, original.replace(s.old, s.new));
      lines.push(
        line('post-tool-use', {
          tool: 'Edit',
          input: { file_path: file, old_string: s.old, new_string: s.new },
          response: { originalFile: original },
        }),
      );
    }
  }
  lines.push(line('stop', { lastAssistantMessage: finalMessage }));
  const eps = segment(lines, { root });
  if (eps.length !== 1) throw new Error(`expected one episode, got ${eps.length}`);
  return eps[0]!;
}
