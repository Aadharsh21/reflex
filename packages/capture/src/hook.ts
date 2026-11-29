// Entry point for every Reflex hook. Claude Code runs it as `node hook.mjs <event>` with the
// event JSON on stdin. It must start fast, never print to stdout (stdout is reserved for a
// JSON decision), and never fail the user's session: errors go to a log file, exit code is 0.
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homePaths, isInternal } from '@reflex/core/home';
import { capture } from './capture.ts';
import { markShown, pendingSuggestion, refreshedRecently, suggestionLine } from './notify.ts';

const started = performance.now();

function readStdin(): string {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

/** Look for repeats in the background, at most once a minute, without slowing the hook. */
function refreshInBackground(): void {
  if (process.env.REFLEX_NO_BACKGROUND === '1' || refreshedRecently(60_000)) return;
  const rfx = fileURLToPath(new URL('./rfx.mjs', import.meta.url));
  if (!existsSync(rfx)) return;
  const child = spawn(process.execPath, [rfx, 'suggest', '--refresh', '--quiet'], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
}

/** Synchronous Stop hook: one short line about a detected repeat, once per suggestion. */
function notify(raw: string): void {
  let cwd = process.cwd();
  try {
    const p = JSON.parse(raw) as { cwd?: unknown };
    if (typeof p.cwd === 'string') cwd = p.cwd;
  } catch {
    return;
  }
  const item = pendingSuggestion(cwd);
  if (!item) return;
  markShown(item.id);
  process.stdout.write(JSON.stringify({ systemMessage: suggestionLine(item) }));
}

function main(): void {
  if (isInternal()) return; // recursion guard: never record Reflex's own claude -p calls
  const event = process.argv[2] ?? '';
  try {
    if (event === 'notify') {
      notify(readStdin());
      return;
    }
    const r = capture(event, readStdin());
    if (event === 'stop' && r.status === 'written') refreshInBackground();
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
