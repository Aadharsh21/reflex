import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EffectClass } from '@reflex/core/effects';
import type { ParamCard } from '@reflex/router';
import type { DefinedReflex } from '@reflex/runtime';
import { ConfirmationRequiredError } from '@reflex/runtime/errors';
import { type HoleHandler, type RunEvent, runScript } from '@reflex/runtime/runner';
import { paramCards, writeCard } from './cards.ts';
import type { Ctx } from './env.ts';
import { c } from './format.ts';
import { findScript, isValidName, libraryRoots, type Scope } from './library.ts';
import { loadScript } from './loader.ts';

/**
 * Chains (F8.1): a chain is an ordinary script whose steps call other scripts. Outputs feed
 * the next script's parameters by name, and the wiring is type-checked when the chain is made,
 * so a mismatch is an error at `rfx chain`, not halfway through a run.
 */

export interface Wire {
  script: string;
  args: { param: string; from: { kind: 'params' } | { kind: 'step'; step: number } }[];
}

export interface Wiring {
  params: ParamCard[];
  wires: Wire[];
  errors: string[];
}

function compatible(out: ParamCard, want: ParamCard): boolean {
  if (out.type === 'other' || want.type === 'other') return true;
  if (want.type === 'enum')
    return out.type === 'enum' && (out.values ?? []).every((v) => want.values?.includes(v));
  if (want.type === 'string') return out.type === 'string' || out.type === 'enum';
  return out.type === want.type;
}

const describe = (p: ParamCard) => (p.type === 'enum' ? `one of ${p.values?.join('|')}` : p.type);

/** Work out where every parameter of every step comes from, and what does not fit. */
export function wireChain(steps: { name: string; def: DefinedReflex }[]): Wiring {
  const params: ParamCard[] = [];
  const wires: Wire[] = [];
  const errors: string[] = [];
  const outputs: ParamCard[][] = [];
  steps.forEach(({ name, def }, i) => {
    const wire: Wire = { script: name, args: [] };
    for (const p of paramCards(def.params)) {
      let found = false;
      for (let j = i - 1; j >= 0 && !found; j--) {
        const out = outputs[j]!.find((o) => o.name === p.name);
        if (!out) continue;
        found = true;
        if (compatible(out, p)) wire.args.push({ param: p.name, from: { kind: 'step', step: j } });
        else
          errors.push(
            `${name} needs "${p.name}" as ${describe(p)}, but ${steps[j]!.name} returns it as ${describe(out)}`,
          );
      }
      if (found || !p.required) continue;
      const existing = params.find((x) => x.name === p.name);
      if (existing && !compatible(existing, p) && !compatible(p, existing))
        errors.push(
          `${name} and an earlier script both take "${p.name}" but as ${describe(p)} and ${describe(existing)}`,
        );
      else if (!existing) params.push({ ...p, required: true });
      wire.args.push({ param: p.name, from: { kind: 'params' } });
    }
    outputs.push(def.output ? paramCards(def.output) : []);
    wires.push(wire);
  });
  return { params, wires, errors };
}

function zodFor(p: ParamCard): string {
  const base =
    p.type === 'number'
      ? 'z.number()'
      : p.type === 'boolean'
        ? 'z.boolean()'
        : p.type === 'enum'
          ? `z.enum(${JSON.stringify(p.values ?? [])})`
          : p.type === 'array'
            ? 'z.array(z.string())'
            : p.type === 'string'
              ? 'z.string()'
              : 'z.unknown()';
  return p.description ? `${base}.describe(${JSON.stringify(p.description)})` : base;
}

export function chainSource(
  name: string,
  description: string,
  steps: { name: string; def: DefinedReflex }[],
  w: Wiring,
): string {
  const effects = [...new Set(steps.flatMap((s) => s.def.effects ?? ['read', 'local-write']))];
  const shape = w.params.map((p) => `    ${JSON.stringify(p.name)}: ${zodFor(p)},`).join('\n');
  const body = w.wires
    .map((wire, i) => {
      const args = wire.args
        .map((a) => {
          const v =
            a.from.kind === 'params'
              ? `params[${JSON.stringify(a.param)}]`
              : `out${a.from.step}[${JSON.stringify(a.param)}]`;
          return `${JSON.stringify(a.param)}: ${v}`;
        })
        .join(', ');
      return `    const out${i} = (await step(${JSON.stringify(`run ${wire.script}`)}, () => call(${JSON.stringify(wire.script)}, { ${args} }))) as Record<string, unknown>;`;
    })
    .join('\n');
  return `import { defineReflex, z } from '@aadharsh21/reflex/runtime';

// A chain made by \`rfx chain\`: each step runs another script and passes its output on.
export default defineReflex({
  name: ${JSON.stringify(name)},
  description: ${JSON.stringify(description)},
  params: z.object({
${shape}
  }),
  effects: ${JSON.stringify(effects)},
  chain: ${JSON.stringify(steps.map((s) => s.name))},
  async run({ params, step, call }) {
${body}
    return out${w.wires.length - 1};
  },
});
`;
}

/** `rfx chain <name> <script...>` */
export async function chainCommand(
  ctx: Ctx,
  name: string,
  scripts: string[],
  opts: { global?: boolean; description?: string; force?: boolean },
): Promise<number> {
  if (!isValidName(name)) {
    ctx.err(`"${name}" is not a valid name: lowercase letters, digits and dashes.`);
    return 1;
  }
  if (scripts.length < 2) {
    ctx.err('A chain needs at least two scripts: rfx chain <name> <first> <second> [...]');
    return 1;
  }
  if (scripts.includes(name)) {
    ctx.err('A chain cannot run itself.');
    return 1;
  }
  const scope: Scope = opts.global ? 'global' : 'project';
  if (findScript(name, ctx.cwd, ctx.env) && !opts.force) {
    ctx.err(`A script named "${name}" already exists. Pick another name.`);
    return 1;
  }
  const steps: { name: string; def: DefinedReflex }[] = [];
  for (const s of scripts) {
    const entry = findScript(s, ctx.cwd, ctx.env);
    if (!entry) {
      ctx.err(`No script named "${s}". \`rfx list\` shows your scripts.`);
      return 1;
    }
    steps.push({ name: s, def: await loadScript(entry.file) });
  }
  const w = wireChain(steps);
  if (w.errors.length) {
    ctx.err(`The chain does not fit together:\n${w.errors.map((e) => `  ${e}`).join('\n')}`);
    return 1;
  }
  const description = opts.description ?? `run ${scripts.join(', then ')}`;
  const dir = join(libraryRoots(ctx.cwd, ctx.env)[scope], name);
  mkdirSync(dir, { recursive: true });
  const pkg = join(dir, '..', '..', 'package.json');
  if (!existsSync(pkg)) writeFileSync(pkg, '{ "private": true, "type": "module" }\n');
  const file = join(dir, 'script.ts');
  writeFileSync(file, chainSource(name, description, steps, w));
  await writeCard({ name, scope, dir, file, description });
  if (ctx.json)
    ctx.out(JSON.stringify({ name, file, params: w.params.map((p) => p.name) }, null, 2));
  else {
    const flows = w.wires
      .flatMap((wire, i) =>
        wire.args
          .filter((a) => a.from.kind === 'step')
          .map(
            (a) =>
              `${steps[(a.from as { step: number }).step]!.name}.${a.param} → ${steps[i]!.name}`,
          ),
      )
      .join(', ');
    ctx.out(`${c.green('✓')} Made chain ${c.bold(name)}: ${scripts.join(' → ')}`);
    if (flows) ctx.out(c.dim(`  passes ${flows}`));
    ctx.out(
      c.dim(`  run it: rfx run ${name}${w.params.map((p) => ` --${p.name} <${p.name}>`).join('')}`),
    );
  }
  return 0;
}

export interface CallOptions {
  cwd: string;
  mode: 'live' | 'dry-run' | 'record' | 'verify';
  allowExternal: boolean;
  confirm?: (preview: string, effect: EffectClass) => Promise<boolean>;
  holes?: (script: string, file: string) => HoleHandler | undefined;
  print?: (e: RunEvent) => void;
  depth: number;
}

/** `ctx.call` for runs started by `rfx`: find the script, run it, return what it returns. */
export function makeCall(ctx: Ctx, o: CallOptions) {
  return async (name: string, params: Record<string, unknown>): Promise<unknown> => {
    if (o.depth >= 5) throw new Error(`Chains nest more than 5 deep (at "${name}").`);
    const entry = findScript(name, o.cwd, ctx.env) ?? findScript(name, ctx.cwd, ctx.env);
    if (!entry) throw new Error(`The chain calls "${name}", which no longer exists.`);
    const def = await loadScript(entry.file);
    const holes = o.holes?.(def.name, entry.file);
    const r = await runScript(def, {
      cwd: o.cwd,
      mode: o.mode === 'verify' ? 'dry-run' : o.mode,
      params,
      allowExternal: o.allowExternal,
      ...(o.confirm ? { confirm: o.confirm } : {}),
      ...(holes ? { holes } : {}),
      ...(o.print ? { onEvent: o.print } : {}),
      call: makeCall(ctx, { ...o, depth: o.depth + 1 }),
    });
    if (r.status === 'held') {
      throw new ConfirmationRequiredError(
        (r.error ?? '').replace(/^Needs confirmation:\s*/, '') || `${name} needs confirmation`,
        false,
      );
    }
    if (r.status !== 'ok') throw new Error(`${name} ${r.status}: ${r.error ?? ''}`.trim());
    return r.returned ?? {};
  };
}
