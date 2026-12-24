// Entry point for every Reflex hook. Claude Code runs it as `node hook.mjs <event>` with the
// event JSON on stdin. It must start fast, never print to stdout (stdout is reserved for a
// JSON decision), and never fail the user's session: errors go to a log file, exit code is 0.
import { spawn, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homePaths, isInternal } from '@reflex/core/home';
import { findRepoRoot } from '@reflex/core/paths';
import { decide, extractParams, Router, readCards } from '@reflex/router';
import { capture } from './capture.ts';
import { refreshedWithin, refreshScripts, sessionContext } from './context.ts';
import {
  hasStopTrigger,
  heldLine,
  markShown,
  pendingHeld,
  pendingSuggestion,
  refreshedRecently,
  suggestionLine,
} from './notify.ts';
import { sessionOffer } from './offer.ts';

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
  const lines: string[] = [];
  for (const h of pendingHeld(cwd)) {
    markShown(h.runId);
    lines.push(heldLine(h));
  }
  const item = pendingSuggestion(cwd);
  if (item) {
    markShown(item.id);
    lines.push(suggestionLine(item));
  }
  if (lines.length) process.stdout.write(JSON.stringify({ systemMessage: lines.join('\n') }));
}

/** `claude:stop` triggers: run them in the background so the turn is not held up. */
function stopTriggers(raw: string): void {
  if (process.env.REFLEX_NO_BACKGROUND === '1') return;
  let cwd = '';
  try {
    const p = JSON.parse(raw) as { cwd?: unknown };
    if (typeof p.cwd === 'string') cwd = p.cwd;
  } catch {
    return;
  }
  if (!cwd) return;
  const root = findRepoRoot(cwd);
  if (!hasStopTrigger(root)) return;
  const rfx = fileURLToPath(new URL('./rfx.mjs', import.meta.url));
  if (!existsSync(rfx)) return;
  spawn(process.execPath, [rfx, 'trigger', 'claude:stop'], {
    cwd: root,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  }).unref();
}

const RFX = () => fileURLToPath(new URL('./rfx.mjs', import.meta.url));

function payloadOf(raw: string): Record<string, unknown> | null {
  try {
    const p = JSON.parse(raw) as unknown;
    return p && typeof p === 'object' && !Array.isArray(p) ? (p as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Run a routed prompt through `rfx prompt` and block it, so the model is never called. */
function route(text: string, p: Record<string, unknown>, event: string): void {
  const cwd = typeof p.cwd === 'string' ? p.cwd : process.cwd();
  const session = typeof p.session_id === 'string' ? p.session_id : 'unknown-session';
  const r = spawnSync(
    process.execPath,
    [RFX(), 'prompt', '--session', session, '--', text || 'help'],
    {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
      // Under the hook's 30 s timeout; long runs keep going in the background.
      timeout: 27_000,
      env: { ...process.env, NO_COLOR: '1', REFLEX_NO_TIPS: '1' },
    },
  );
  const out =
    `${r.stdout ?? ''}`.trim() ||
    `${r.stderr ?? ''}`.trim() ||
    'Reflex did not answer in time; `rfx runs` shows what ran.';
  // Saving a script may ask Claude for names (one small call), so it does not claim zero tokens.
  const free = !/^(?:accept|save)\b/i.test(text.trim());
  const reason = `Reflex${free ? ' (no tokens used)' : ''}\n${out}`;
  const hookSpecificOutput: Record<string, unknown> = { hookEventName: event };
  if (event === 'UserPromptSubmit') hookSpecificOutput.suppressOriginalPrompt = true;
  process.stdout.write(JSON.stringify({ decision: 'block', reason, hookSpecificOutput }));
}

/** Rebuild stale script cards in the background, at most once a minute. */
function indexInBackground(): void {
  const stamp = join(homePaths().root, 'index.stamp');
  try {
    if (Date.now() - statSync(stamp).mtimeMs < 60_000) return;
  } catch {}
  if (process.env.REFLEX_NO_BACKGROUND === '1' || !existsSync(RFX())) return;
  try {
    mkdirSync(homePaths().root, { recursive: true });
    writeFileSync(stamp, '');
  } catch {}
  spawn(process.execPath, [RFX(), 'index', '--quiet'], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  }).unref();
}

/**
 * How Claude's shell starts rfx. The plugin has no `bin/` (ADR 0042), so `rfx` is on PATH only
 * after `rfx doctor --terminal`. The launcher's path stays the same across plugin updates.
 */
function rfxCommand(): string {
  const bin = join(homePaths().root, 'bin');
  const launcher = join(bin, 'rfx.mjs');
  if (!existsSync(launcher)) return `node "${RFX().replace(/\\/g, '/')}"`;
  const path = (process.env.PATH ?? process.env.Path ?? '').split(delimiter);
  return path.some((d) => d && resolve(d) === resolve(bin))
    ? 'rfx'
    : `node "${launcher.replace(/\\/g, '/')}"`;
}

const quote = (v: string) => (/^[\w./:@=+-]+$/.test(v) ? v : JSON.stringify(v));

/**
 * Nudge: when an ordinary prompt clearly asks for something a verified script does, tell
 * Claude in one line (well under 100 tokens) so it runs one command instead of every step.
 * Only at the same confidence the router needs to run a script itself.
 */
function nudge(prompt: string, p: Record<string, unknown>): void {
  if (process.env.REFLEX_NUDGE === 'off') return;
  const cwd = typeof p.cwd === 'string' ? p.cwd : process.cwd();
  const { cards, stale } = readCards(cwd);
  if (stale.length) indexInBackground();
  if (cards.length === 0) return;
  const d = decide(new Router(cards), prompt, extractParams);
  if (d.kind !== 'run' || d.exact) return;
  const e = extractParams(d.rest, d.card);
  if (e.missing.length) return;
  const args = Object.entries(e.params)
    .filter(([k]) => e.sources[k] !== 'default')
    .flatMap(([k, v]) => [`--${k}`, quote(Array.isArray(v) ? v.join(',') : String(v))]);
  const command = [rfxCommand(), 'run', d.card.name, ...args].join(' ');
  const additionalContext = `Reflex: the verified script "${d.card.name}" does this task. Run \`${command}\` with your shell tool instead of doing the steps by hand; if it fails, do the task normally.`;
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext },
    }),
  );
}

/**
 * Synchronous SessionStart hook: give Claude the saved project snapshot as context, and refresh
 * it in the background when the repository has moved on. On a fresh install it also shows the
 * user the offer to look for past repeats.
 */
function startContext(raw: string): void {
  const p = payloadOf(raw);
  if (!p) return;
  const c = sessionContext(p);
  const offer = sessionOffer(p);
  if (c || offer)
    process.stdout.write(
      JSON.stringify({
        ...(offer ? { systemMessage: offer } : {}),
        ...(c
          ? { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: c.text } }
          : {}),
      }),
    );
  if (!c) return;
  if (!c.stale || process.env.REFLEX_NO_BACKGROUND === '1' || !existsSync(RFX())) return;
  if (refreshedWithin(c.root, 5 * 60_000)) return;
  try {
    writeFileSync(join(c.root, '.reflex/out/context.refresh'), '');
  } catch {}
  for (const name of refreshScripts(c.root))
    spawn(process.execPath, [RFX(), 'run', name, '--no-heal'], {
      cwd: c.root,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, NO_COLOR: '1', REFLEX_NO_TIPS: '1' },
    }).unref();
}

const PREFIX = /^\s*rfx(?:\s+|$)/i;

function main(): void {
  if (isInternal()) return; // recursion guard: never record Reflex's own claude -p calls
  const event = process.argv[2] ?? '';
  try {
    if (event === 'notify') {
      notify(readStdin());
      return;
    }
    const raw = readStdin();
    if (event === 'session-context') {
      startContext(raw);
      return;
    }
    if (event === 'user-prompt-expansion') {
      // `/reflex:run <task>`: the skill is never expanded, the script runs instead.
      const p = payloadOf(raw);
      const name = typeof p?.command_name === 'string' ? p.command_name : '';
      if (p && /^(reflex:)?run$/.test(name))
        route(typeof p.command_args === 'string' ? p.command_args : '', p, 'UserPromptExpansion');
      return;
    }
    const r = capture(event, raw);
    if (event === 'user-prompt-submit' && process.env.REFLEX_ROUTER !== 'off') {
      const p = payloadOf(raw);
      const prompt = typeof p?.prompt === 'string' ? p.prompt : '';
      if (p && PREFIX.test(prompt)) route(prompt.replace(PREFIX, ''), p, 'UserPromptSubmit');
      else if (p && prompt) nudge(prompt, p);
    }
    if (event === 'stop' && r.status === 'written') refreshInBackground();
    if (event === 'stop') stopTriggers(raw);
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
