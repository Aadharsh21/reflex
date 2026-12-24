import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homePaths } from '@reflex/core/home';

/**
 * The offer to look for repeats in past Claude Code sessions, made after a fresh install
 * (ADR 0043). It only mentions `rfx import`: nothing here opens, lists or counts Claude Code's
 * history, and nothing is read until the user types the command. Every place that makes the
 * offer asks `importOffer` first, so this one constant takes it out of a build, and
 * `REFLEX_IMPORT_OFFER=off` turns it off on one machine.
 */
const OFFER_IMPORT = true;

/** Sessions that open with the offer before Reflex stops asking on its own. */
const MAX_SHOWN = 3;
/** More recorded sessions than this at the first look: Reflex was already in use here. */
const FRESH_SESSIONS = 3;

type Answer = 'imported' | 'declined' | 'in-use';
interface OfferState {
  shown: number;
  answer?: Answer;
}

const stateFile = (env: NodeJS.ProcessEnv) => join(homePaths(env).root, 'import-offer.json');

function readState(env: NodeJS.ProcessEnv): OfferState | null {
  try {
    const s = JSON.parse(readFileSync(stateFile(env), 'utf8')) as Partial<OfferState>;
    return { shown: Number(s.shown) || 0, ...(s.answer ? { answer: s.answer } : {}) };
  } catch {
    return null;
  }
}

function writeState(state: OfferState, env: NodeJS.ProcessEnv): void {
  mkdirSync(homePaths(env).root, { recursive: true });
  writeFileSync(stateFile(env), `${JSON.stringify(state)}\n`);
}

/** The user ran `rfx import`, or said never to ask: the offer is not made again. */
export function answerImportOffer(answer: Answer, env: NodeJS.ProcessEnv = process.env): void {
  writeState({ shown: readState(env)?.shown ?? 0, answer }, env);
}

/** The offer's text, or null once it was answered, turned off, or does not apply. */
export function importOffer(env: NodeJS.ProcessEnv = process.env): string | null {
  if (!OFFER_IMPORT || env.REFLEX_IMPORT_OFFER === 'off') return null;
  const paths = homePaths(env);
  if (existsSync(paths.pausedFlag)) return null;
  const state = readState(env);
  if (state?.answer) return null;
  if (!state && existsSync(paths.journal) && readdirSync(paths.journal).length > FRESH_SESSIONS) {
    answerImportOffer('in-use', env);
    return null;
  }
  return 'Reflex can look through your last 30 days of Claude Code sessions for tasks you repeat. It stays on this machine and calls no model.\nType `rfx import` to start, or `rfx import --never` to not be asked again.';
}

/** The offer for the start of a session, counted so that it stops after a few. */
export function sessionOffer(
  payload: { source?: unknown },
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  // Only a new session with somebody there: `claude -p` and the Agent SDK report `sdk-*`.
  if (payload.source !== 'startup' || env.CLAUDE_CODE_ENTRYPOINT?.startsWith('sdk')) return null;
  const text = importOffer(env);
  const shown = readState(env)?.shown ?? 0;
  if (!text || shown >= MAX_SHOWN) return null;
  writeState({ shown: shown + 1 }, env);
  return text;
}
