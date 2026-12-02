import { defineReflex, z } from '@reflex/runtime';
import { describe, expect, it } from 'vitest';
import { chainSource, wireChain } from '../src/chain.ts';

const s = (name: string, params?: z.ZodType, output?: z.ZodType) => ({
  name,
  def: defineReflex({
    name,
    description: name,
    ...(params ? { params } : {}),
    ...(output ? { output } : {}),
    run: () => ({}),
  }),
});

describe('wiring a chain', () => {
  it('feeds outputs forward by name and lifts the rest into chain parameters', () => {
    const w = wireChain([
      s('a', z.object({ repo: z.string() }), z.object({ version: z.enum(['patch', 'minor']) })),
      s('b', z.object({ version: z.string(), repo: z.string(), dry: z.boolean().default(false) })),
      s('c', z.object({ bump: z.enum(['patch', 'minor', 'major']) })),
    ]);
    expect(w.errors).toEqual([]);
    expect(w.params.map((p) => p.name)).toEqual(['repo', 'bump']);
    expect(w.wires[1]!.args).toEqual([
      { param: 'version', from: { kind: 'step', step: 0 } },
      { param: 'repo', from: { kind: 'params' } },
    ]);
    const src = chainSource('x', 'x', [], w);
    expect(src).toContain('"bump": z.enum(["patch","minor","major"])');
    expect(src).toContain('call("b", { "version": out0["version"], "repo": params["repo"] })');
  });

  it('reports every mismatch', () => {
    const w = wireChain([
      s('a', undefined, z.object({ level: z.enum(['low', 'high', 'max']) })),
      s('b', z.object({ level: z.enum(['low', 'high']), n: z.number() })),
      s('c', z.object({ n: z.string() })),
    ]);
    expect(w.errors).toEqual([
      'b needs "level" as one of low|high, but a returns it as one of low|high|max',
      'c and an earlier script both take "n" but as string and number',
    ]);
  });
});
