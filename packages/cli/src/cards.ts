import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CARD_FILE, type ParamCard, readCards, type ScriptCard, sourceHash } from '@reflex/router';
import type { DefinedReflex } from '@reflex/runtime';
import type { ScriptEntry } from './library.ts';
import { listScripts } from './library.ts';
import { loadScript } from './loader.ts';

interface ZodLike {
  def?: {
    type?: string;
    innerType?: ZodLike;
    defaultValue?: unknown;
    entries?: Record<string, string>;
    shape?: Record<string, ZodLike>;
  };
  description?: string;
  shape?: Record<string, ZodLike>;
}

/** Parameters of a script's zod object, read structurally (works across zod copies). */
export function paramCards(schema: unknown): ParamCard[] {
  const s = schema as ZodLike | undefined;
  const shape = s?.shape ?? s?.def?.shape ?? {};
  return Object.entries(shape).map(([name, field]) => {
    let t: ZodLike | undefined = field;
    let required = true;
    let dflt: unknown;
    let description = field.description;
    while (t?.def && ['default', 'optional', 'nullable', 'prefault'].includes(t.def.type ?? '')) {
      required = false;
      if (t.def.type === 'default') {
        try {
          dflt = t.def.defaultValue;
        } catch {}
      }
      t = t.def.innerType;
      description ??= t?.description;
    }
    const type = t?.def?.type;
    const card: ParamCard = {
      name,
      type:
        type === 'string' || type === 'number' || type === 'boolean' || type === 'array'
          ? type
          : type === 'enum'
            ? 'enum'
            : 'other',
      required,
    };
    if (dflt !== undefined) card.default = dflt;
    if (description) card.description = description;
    if (type === 'enum' && t?.def?.entries) card.values = Object.values(t.def.entries).map(String);
    return card;
  });
}

/** Recorded prompts and parameters from the script's regression suite (`tests/*.json`). */
function examples(dir: string): ScriptCard['examples'] {
  const tests = join(dir, 'tests');
  if (!existsSync(tests)) return [];
  const out: ScriptCard['examples'] = [];
  for (const f of readdirSync(tests).filter((x) => x.endsWith('.json'))) {
    try {
      const t = JSON.parse(readFileSync(join(tests, f), 'utf8')) as {
        prompt?: unknown;
        params?: Record<string, unknown>;
      };
      const prompts = Array.isArray(t.prompt) ? t.prompt : [t.prompt];
      const prompt = prompts.find((p): p is string => typeof p === 'string' && p.trim() !== '');
      if (prompt) out.push({ prompt: prompt.trim(), params: t.params ?? {} });
    } catch {}
  }
  return out;
}

/** Example prompts the script declares itself (`examples` in `defineReflex`). */
function declaredExamples(def: DefinedReflex): ScriptCard['examples'] {
  return (def.examples ?? [])
    .map((e) =>
      typeof e === 'string'
        ? { prompt: e, params: {} }
        : { prompt: e.prompt, params: e.params ?? {} },
    )
    .filter((e) => e.prompt.trim() !== '');
}

export function buildCard(entry: ScriptEntry, def: DefinedReflex): ScriptCard {
  const card: ScriptCard = {
    v: 1,
    name: entry.name,
    scope: entry.scope,
    description: def.description,
    effects: def.effects ?? ['read', 'local-write'],
    params: paramCards(def.params),
    examples: [...declaredExamples(def), ...examples(entry.dir)],
    aliases: (def.aliases ?? []).map((a) => a.toLowerCase()),
    sourceHash: sourceHash(readFileSync(entry.file)),
  };
  if (def.requires?.length) card.requires = [...def.requires];
  // Built-in cards are committed: keep them free of machine-specific sizes and times.
  if (entry.scope !== 'builtin') {
    card.sourceSize = statSync(entry.file).size;
    card.sourceMtimeMs = statSync(entry.file).mtimeMs;
  }
  return card;
}

/** Write `card.json` for one script. A script that fails to load keeps no card. */
export async function writeCard(entry: ScriptEntry): Promise<ScriptCard | null> {
  try {
    const card = buildCard(entry, await loadScript(entry.file));
    writeFileSync(join(entry.dir, CARD_FILE), `${JSON.stringify(card, null, 2)}\n`);
    return card;
  } catch {
    return null;
  }
}

/** Refresh every stale card visible from `cwd`. Returns the cards, fresh. */
export async function refreshCards(cwd: string, env: NodeJS.ProcessEnv): Promise<ScriptCard[]> {
  const { stale } = readCards(cwd, env);
  if (stale.length > 0) {
    const entries = listScripts(cwd, env).filter((e) => stale.includes(e.dir));
    for (const e of entries) await writeCard(e);
  }
  return readCards(cwd, env).cards;
}
