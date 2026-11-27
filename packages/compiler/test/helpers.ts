import type { JournalLine } from '@reflex/core/journal';

export const ROOT = '/work/app';

/** Builds a fake session journal one event at a time. */
export class SessionBuilder {
  lines: JournalLine[] = [];
  private t = 1_000;
  readonly session: string;
  constructor(session = 'sess') {
    this.session = session;
  }

  private push(event: JournalLine['event'], data: Record<string, unknown>): this {
    this.t += 10;
    this.lines.push({ v: 1, ts: this.t, event, session: this.session, cwd: ROOT, data });
    return this;
  }
  start(head = 'abc123'): this {
    return this.push('session-start', { gitHead: head });
  }
  prompt(text: string): this {
    return this.push('user-prompt-submit', { prompt: text });
  }
  bash(command: string, stdout = '', opts: { fail?: boolean; stderr?: string } = {}): this {
    if (opts.fail)
      return this.push('post-tool-use-failure', {
        tool: 'Bash',
        input: { command },
        error: opts.stderr ?? 'exit 1',
      });
    return this.push('post-tool-use', {
      tool: 'Bash',
      input: { command },
      response: { stdout, stderr: opts.stderr ?? '' },
    });
  }
  read(path: string, content = ''): this {
    return this.push('post-tool-use', {
      tool: 'Read',
      input: { file_path: `${ROOT}/${path}` },
      response: { type: 'text', file: { content } },
    });
  }
  glob(pattern: string, files: string[]): this {
    return this.push('post-tool-use', {
      tool: 'Glob',
      input: { pattern },
      response: { filenames: files.map((f) => `${ROOT}/${f}`) },
    });
  }
  grep(pattern: string, out: string): this {
    return this.push('post-tool-use', {
      tool: 'Grep',
      input: { pattern },
      response: { content: out },
    });
  }
  edit(path: string, oldS: string, newS: string): this {
    return this.push('post-tool-use', {
      tool: 'Edit',
      input: { file_path: `${ROOT}/${path}`, old_string: oldS, new_string: newS },
      response: { originalFile: `x${oldS}y` },
    });
  }
  write(path: string, content: string): this {
    return this.push('post-tool-use', {
      tool: 'Write',
      input: { file_path: `${ROOT}/${path}`, content },
      response: { type: 'create' },
    });
  }
  tool(name: string, input: Record<string, unknown>, response: unknown = {}): this {
    return this.push('post-tool-use', { tool: name, input, response });
  }
  stop(message = 'Done.'): this {
    return this.push('stop', { lastAssistantMessage: message });
  }
}
