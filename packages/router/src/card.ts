import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  builtinEnabled,
  builtinRoot,
  builtinSettings,
  unmetRequirements,
} from '@reflex/core/builtins';
import { homePaths } from '@reflex/core/home';
import { findRepoRoot } from '@reflex/core/paths';

/**
 * What the router knows about a script, written by `rfx` next to the script as `card.json`
 * (it has to load the script to read its parameters) and read here without loading anything,
 * so the prompt hook stays fast.
 */
export interface ParamCard {
  name: string;
  type: 'string' | 'number' | 'boolean' | 'enum' | 'array' | 'other';
  required: boolean;
  default?: unknown;
  description?: string;
  values?: string[];
}

export interface ScriptCard {
  v: 1;
  name: string;
  /** Built-in scripts ship with Reflex and lose to any script of the user's with a close match. */
  scope: 'project' | 'global' | 'builtin';
  description: string;
  effects: string[];
  params: ParamCard[];
  /** Prompts of the recorded runs the script was verified against, with their parameters. */
  examples: { prompt: string; params: Record<string, unknown> }[];
  aliases: string[];
  /** What must be present for the script to make sense (see `defineReflex`'s `requires`). */
  requires?: string[];
  /** sha256 of script.ts when the card was written; a mismatch means the card is stale. */
  sourceHash: string;
  /** Size and modification time of script.ts then: if both match, the hash is not re-read. */
  sourceSize?: number;
  sourceMtimeMs?: number;
}

export const CARD_FILE = 'card.json';
const SCRIPT_FILES = ['script.ts', 'script.mts', 'script.mjs', 'script.js'];
const NAME = /^[a-z0-9][a-z0-9-]*$/;

export function sourceHash(text: string | Buffer): string {
  return createHash('sha256').update(text).digest('hex');
}

/** Pull the description out of the source without executing the script. */
export function staticDescription(source: string): string {
  const m = /description:\s*(['"`])((?:\\.|(?!\1).)*)\1/s.exec(source);
  return m ? m[2]!.replace(/\\(.)/g, '$1') : '';
}

export interface CardRead {
  cards: ScriptCard[];
  /** Scripts whose card is missing or older than the script (an `rfx index` refreshes them). */
  stale: string[];
}

function scan(root: string, scope: ScriptCard['scope'], out: CardRead, seen: Set<string>): void {
  if (!existsSync(root)) return;
  for (const name of readdirSync(root)) {
    if (!NAME.test(name) || seen.has(name)) continue;
    const dir = join(root, name);
    const file = SCRIPT_FILES.map((f) => join(dir, f)).find((f) => existsSync(f));
    if (!file) continue;
    seen.add(name);
    let card: ScriptCard | null = null;
    try {
      card = JSON.parse(readFileSync(join(dir, CARD_FILE), 'utf8')) as ScriptCard;
    } catch {}
    // The prompt hook reads every card on every prompt: a size and time match skips hashing.
    const st = statSync(file);
    if (card?.v === 1 && card.sourceSize === st.size && card.sourceMtimeMs === st.mtimeMs) {
      out.cards.push({ ...card, name, scope });
      continue;
    }
    const source = readFileSync(file);
    const hash = sourceHash(source);
    if (card?.v === 1 && card.sourceHash === hash) {
      out.cards.push({ ...card, name, scope });
      continue;
    }
    out.stale.push(dir);
    // Usable without parameters until the card is rebuilt: names and descriptions still match.
    out.cards.push({
      v: 1,
      name,
      scope,
      description: staticDescription(source.toString('utf8')),
      effects: card?.effects ?? [],
      params: card?.params ?? [],
      examples: card?.examples ?? [],
      aliases: card?.aliases ?? [],
      sourceHash: hash,
    });
  }
}

/**
 * Every script visible from `cwd`: project scripts first, then global ones, then built-in ones,
 * each hidden by an earlier one with the same name. Scripts whose `requires` are not met here
 * (a git script outside a repository) are left out.
 */
export function readCards(cwd: string, env: NodeJS.ProcessEnv = process.env): CardRead {
  const out: CardRead = { cards: [], stale: [] };
  const seen = new Set<string>();
  scan(join(findRepoRoot(cwd), '.reflex', 'scripts'), 'project', out, seen);
  scan(homePaths(env).globalScripts, 'global', out, seen);
  const builtins = builtinRoot(env);
  if (builtins) {
    const settings = builtinSettings(env);
    const before = out.cards.length;
    scan(builtins, 'builtin', out, seen);
    // Built-in cards are written at build time; a stale one is a packaging bug, not user work.
    out.stale = out.stale.filter((d) => !d.startsWith(builtins));
    out.cards = [
      ...out.cards.slice(0, before),
      ...out.cards.slice(before).filter((c) => builtinEnabled(c.name, settings)),
    ];
  }
  out.cards = out.cards.filter((c) => unmetRequirements(c.requires, cwd, env).length === 0);
  return out;
}
