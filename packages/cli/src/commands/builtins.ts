import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  builtinEnabled,
  builtinSettings,
  describeRequirement,
  unmetRequirements,
  writeBuiltinSettings,
} from '@reflex/core/builtins';
import { CARD_FILE } from '@reflex/router';
import { buildCard, writeCard } from '../cards.ts';
import type { Ctx } from '../env.ts';
import { c, clip, table } from '../format.ts';
import { ejectScript, findScript, listBuiltins } from '../library.ts';
import { loadScript } from '../loader.ts';

/**
 * `rfx builtins`: the scripts that ship with Reflex, whether each is on, and whether it applies
 * here. `rfx builtins off [name]` and `rfx builtins on [name]` switch them (all when no name).
 */
export async function builtinsCommand(ctx: Ctx, action?: string, name?: string): Promise<number> {
  const all = listBuiltins(ctx.env);
  const settings = builtinSettings(ctx.env);
  if (action === 'on' || action === 'off') {
    if (name && !all.some((b) => b.name === name)) {
      ctx.err(`No built-in script named "${name}". \`rfx builtins\` lists them.`);
      return 1;
    }
    if (!name) {
      settings.off = action === 'off';
      if (action === 'on') settings.disabled = [];
    } else if (action === 'off') settings.disabled.push(name);
    else {
      settings.disabled = settings.disabled.filter((n) => n !== name);
      settings.off = false;
    }
    writeBuiltinSettings(settings, ctx.env);
    ctx.out(name ? `Built-in ${name} is ${action}.` : `Built-in scripts are ${action}.`);
    return 0;
  }
  if (action) {
    ctx.err('Usage: rfx builtins [on|off] [name]');
    return 1;
  }
  const rows = await Promise.all(
    all.map(async (b) => {
      const def = await loadScript(b.file).catch(() => null);
      const unmet = unmetRequirements(def?.requires, ctx.cwd, ctx.env);
      const own = findScript(b.name, ctx.cwd, ctx.env);
      const state = !builtinEnabled(b.name, settings)
        ? 'off'
        : own && own.scope !== 'builtin'
          ? `replaced by your ${own.scope} script`
          : unmet.length
            ? `needs ${unmet.map(describeRequirement).join(', ')}`
            : 'ready';
      return { name: b.name, state, description: b.description };
    }),
  );
  if (ctx.json) {
    ctx.out(JSON.stringify(rows, null, 2));
    return 0;
  }
  ctx.out(
    table([
      [c.dim('NAME'), c.dim('HERE'), c.dim('WHAT IT DOES')],
      ...rows.map((r) => [
        c.bold(r.name),
        r.state === 'ready' ? c.green(r.state) : c.dim(r.state),
        clip(r.description, 64),
      ]),
    ]),
  );
  ctx.out(
    c.dim(
      'Run one with `rfx <name>` or in plain words: `rfx commit my changes`. `rfx eject <name>` makes a copy you can change.',
    ),
  );
  return 0;
}

/** `rfx eject <name>`: copy a built-in script into your library (global, or this repo). */
export async function ejectCommand(
  ctx: Ctx,
  name: string,
  opts: { project?: boolean },
): Promise<number> {
  const entry = listBuiltins(ctx.env).find((b) => b.name === name);
  if (!entry) {
    ctx.err(`No built-in script named "${name}". \`rfx builtins\` lists them.`);
    return 1;
  }
  try {
    const copy = ejectScript(entry, opts.project ? 'project' : 'global', ctx.cwd, ctx.env);
    await writeCard(copy);
    ctx.out(
      `Copied ${name} to ${copy.file}. Your copy is used from now on; \`rfx rm ${name}\` goes back to the built-in one.`,
    );
    return 0;
  } catch (e) {
    ctx.err((e as Error).message);
    return 1;
  }
}

/** Build-time: write the router card of every built-in script; fail if one does not load. */
export async function indexBuiltins(ctx: Ctx): Promise<number> {
  let failed = 0;
  for (const b of listBuiltins(ctx.env)) {
    try {
      const card = buildCard(b, await loadScript(b.file));
      writeFileSync(join(b.dir, CARD_FILE), `${JSON.stringify(card, null, 2)}\n`);
    } catch (e) {
      failed++;
      ctx.err(`${b.name}: ${(e as Error).message}`);
    }
  }
  return failed ? 1 : 0;
}
