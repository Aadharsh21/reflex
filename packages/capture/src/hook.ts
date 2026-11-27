// Entry point for every Reflex hook. Claude Code runs it as `node hook.mjs <event>` with the
// event JSON on stdin. It must start fast, never print to stdout (stdout is reserved for a
// JSON decision), and never fail the user's session: errors go to a log file, exit code is 0.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homePaths, isInternal } from '@reflex/core/home';
import { capture } from './capture.ts';

const started = performance.now();

function readStdin(): string {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function main(): void {
  if (isInternal()) return; // recursion guard: never record Reflex's own claude -p calls
  const event = process.argv[2] ?? '';
  try {
    capture(event, readStdin());
  } catch (err) {
    try {
      const root = homePaths().root;
      mkdirSync(root, { recursive: true });
      appendFileSync(
        join(root, 'hook-errors.log'),
        `${new Date().toISOString()} ${event} ${String((err as Error)?.stack ?? err)}\n`,
      );
    } catch {
      // nothing else we can do without disturbing the session
    }
  }
}

main();
if (process.env.REFLEX_HOOK_TIMING) {
  process.stderr.write(`reflex-hook-ms=${(performance.now() - started).toFixed(3)}\n`);
}
