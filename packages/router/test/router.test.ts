import { mkdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '@reflex/core/testing';
import { describe, expect, it } from 'vitest';
import { CARD_FILE, readCards, type ScriptCard, sourceHash } from '../src/card.ts';
import { decide, intentOf, Router } from '../src/match.ts';
import { extractParams } from '../src/params.ts';
import { HELD_OUT, type Labeled, LIBRARY, QUERIES } from './dataset.ts';

const router = new Router(LIBRARY);
const byName = new Map(LIBRARY.map((c) => [c.name, c]));

function score(set: Labeled[]) {
  let runs = 0;
  let wrong = 0;
  let positives = 0;
  let ran = 0;
  let asked = 0;
  let askedWithAnswer = 0;
  for (const l of set) {
    const d = decide(router, l.q, extractParams);
    if (l.script) positives++;
    if (d.kind === 'run') {
      runs++;
      if (d.card.name === l.script) ran++;
      else wrong++;
    } else if (l.script) {
      asked++;
      if (d.kind === 'ask' && d.candidates.some((c) => c.card.name === l.script)) askedWithAnswer++;
    }
  }
  return { runs, wrong, positives, ran, asked, askedWithAnswer, precision: (runs - wrong) / runs };
}

describe('matching prompts to scripts (F6.3)', () => {
  it('is precise on the labeled set: 99% or more of runs are the right script', () => {
    const all = [...QUERIES, ...HELD_OUT];
    expect(all.length).toBeGreaterThanOrEqual(100);
    const s = score(all);
    expect(s.precision).toBeGreaterThanOrEqual(0.99);
    // Everything not run gets a candidate list that contains the right script.
    expect(s.askedWithAnswer).toBe(s.asked);
    // And it still runs most of what it should.
    expect(s.ran / s.positives).toBeGreaterThanOrEqual(0.9);
  });

  it('holds on prompts written after the thresholds were chosen', () => {
    const s = score(HELD_OUT);
    expect(s.wrong).toBe(0);
    expect(s.askedWithAnswer).toBe(s.asked);
  });

  it('never runs a script for ordinary coding requests', () => {
    for (const l of [...QUERIES, ...HELD_OUT].filter((x) => x.script === null))
      expect(decide(router, l.q, extractParams).kind, l.q).not.toBe('run');
  });

  it('runs an exact script name straight away and leaves the rest for parameters', () => {
    const d = router.route('new-post --title "Launch day"');
    expect(d).toMatchObject({ kind: 'run', exact: true, rest: '--title "Launch day"' });
  });

  it('reads intent without the values', () => {
    // Words are stemmed ("images" -> "imag"); the values are gone.
    expect(intentOf('resize images in public/img to 800px "big ones" v1.2.0')).toEqual([
      'resize',
      'imag',
    ]);
  });

  it('is fast enough for a prompt hook', () => {
    const t0 = performance.now();
    for (let i = 0; i < 200; i++) router.route(QUERIES[i % QUERIES.length]!.q);
    expect((performance.now() - t0) / 200).toBeLessThan(5);
  });

  it('returns nothing for an empty library or an empty prompt', () => {
    expect(new Router([]).route('tag v1 and push')).toEqual({ kind: 'none' });
    expect(router.route('   ')).toEqual({ kind: 'none' });
  });
});

describe('parameter extraction (F6.5)', () => {
  const withParams = [...QUERIES, ...HELD_OUT].filter((l) => l.script && l.params);

  it('gets 95% or more of labeled prompts right and never invents a value', () => {
    let right = 0;
    for (const l of withParams) {
      const card = byName.get(l.script!)!;
      const d = router.exact(l.q);
      const e = extractParams(d ? d.rest : l.q, card);
      const ok = Object.entries(l.params!).every(([k, v]) => e.params[k] === v);
      if (ok) right++;
      else expect(e.missing.length, `${l.q} -> ${JSON.stringify(e.params)}`).toBeGreaterThan(0);
    }
    expect(withParams.length).toBeGreaterThanOrEqual(40);
    expect(right / withParams.length).toBeGreaterThanOrEqual(0.95);
  });

  const tag = byName.get('tag-push')!;
  const resize = byName.get('resize-images')!;
  const bump = byName.get('bump-version-npm')!;

  it('reads explicit flags in every common spelling', () => {
    expect(extractParams('--tag v1.0.0', tag).params).toEqual({ tag: 'v1.0.0' });
    expect(extractParams('--tag=v1.0.1', tag).params).toEqual({ tag: 'v1.0.1' });
    expect(extractParams('tag=v1.0.2', tag).params).toEqual({ tag: 'v1.0.2' });
    expect(extractParams('--dir a/b --width 10', resize).params).toEqual({ dir: 'a/b', width: 10 });
  });

  it('picks enum options and falls back to defaults', () => {
    expect(extractParams('bump the major version', bump)).toMatchObject({
      params: { bump: 'major' },
      sources: { bump: 'enum' },
    });
    expect(extractParams('bump the version', bump).sources.bump).toBe('default');
    // Two different options named: ambiguous, so the default is not overridden by a guess.
    expect(extractParams('not minor but major', bump).sources.bump).toBe('default');
  });

  it('tells apart two values that differ only by a capital letter', () => {
    const card: ScriptCard = {
      ...byName.get('tag-release')!,
      params: ['text', 'key'].map((name) => ({ name, type: 'string' as const, required: true })),
      examples: [
        {
          prompt: 'add the translation key cancel with the text Cancel to every locale file',
          params: { key: 'cancel', text: 'Cancel' },
        },
      ],
    };
    const ask = 'add the translation key share with the text Share to every locale file';
    expect(extractParams(ask, card).params).toEqual({ key: 'share', text: 'Share' });
  });

  const localeKey = (params: string[]): ScriptCard => ({
    ...byName.get('tag-release')!,
    name: 'add-locale-key',
    aliases: [],
    description: 'Adds one translation key with the same English text to every locale JSON file.',
    params: params.map((name) => ({ name, type: 'string' as const, required: true })),
    examples: [
      {
        prompt:
          'Add a translation key cart.promo with the text "Add promo code" to every language file',
        params: Object.fromEntries(
          Object.entries({ key: 'cart.promo', value: 'Add promo code' }).filter(([k]) =>
            params.includes(k),
          ),
        ),
      },
    ],
  });
  const askFor = (key: string, text: string) =>
    `add a translation key ${key} with the text "${text}" to every language file`;

  it('takes a dotted key of any length for a value, not for a word of the task', () => {
    const r = new Router([localeKey(['key', 'value'])]);
    for (const key of ['cart.gift', 'cart.shipping', 'checkout.delivery.title']) {
      const d = decide(r, askFor(key, 'Free shipping'), extractParams);
      expect(d.kind, key).toBe('run');
      expect(
        extractParams(askFor(key, 'Free shipping'), localeKey(['key', 'value'])).params,
      ).toEqual({ key, value: 'Free shipping' });
    }
  });

  it('does not run a script that would ignore a value of the request', () => {
    const r = new Router([localeKey(['value'])]);
    expect(decide(r, askFor('cart.shipping', 'Free shipping'), extractParams)).toMatchObject({
      kind: 'fixed',
      values: ['cart.shipping'],
    });
    // The recorded key is what the script does.
    expect(decide(r, askFor('cart.promo', 'Free shipping'), extractParams).kind).toBe('run');
  });

  it('does not take fixed wording of the recorded prompts for a value', () => {
    // Live eval recording `add-env-var`: README.md went into the parameter for .env.example.
    const ask = (key: string, value: string, file = '.env.example') =>
      `add the environment variable ${key} with default ${value} to ${file} and to the configuration table in README.md`;
    const example = (key: string, value: string) => ({
      prompt: ask(key, value),
      params: { variable: key, default: value, value: 'env.example' },
    });
    const string = { type: 'string', required: true } as const;
    const script: ScriptCard = {
      ...localeKey([]),
      name: 'add-environment-variable',
      description: 'add the environment variable <variable> with default <default>',
      params: [
        { name: 'variable', ...string },
        { name: 'default', ...string },
        { name: 'value', type: 'string', required: false, default: 'env.example' },
      ],
      examples: [example('REDIS_URL', 'redis://localhost:6379'), example('LOG_LEVEL', 'info')],
    };
    expect(extractParams(ask('CACHE_TTL', '300'), script).params).toEqual({
      variable: 'CACHE_TTL',
      default: '300',
      value: 'env.example',
    });
    const r = new Router([script]);
    expect(decide(r, ask('CACHE_TTL', '300'), extractParams).kind).toBe('run');
    expect(decide(r, ask('CACHE_TTL', '300', '.env.local'), extractParams)).toMatchObject({
      kind: 'fixed',
      values: ['.env.local'],
    });
  });

  it('reads escaped quotes as part of the text', () => {
    const card = localeKey(['key', 'value']);
    expect(extractParams(askFor('cart.note', 'Say \\"hi\\" now'), card).params).toEqual({
      key: 'cart.note',
      value: 'Say "hi" now',
    });
    expect(extractParams('--key a.b --value "Don\'t \\"wait\\""', card).params).toEqual({
      key: 'a.b',
      value: 'Don\'t "wait"',
    });
    expect(extractParams('--value "C:\\new\\" --key a.b', card).params).toEqual({
      key: 'a.b',
      value: 'C:\\new\\',
    });
  });

  it('reports a required value it cannot find instead of guessing', () => {
    expect(extractParams('tag it and push', tag)).toMatchObject({ missing: ['tag'] });
    expect(extractParams('tag v1.0.0 or v2.0.0', tag).missing).toEqual(['tag']);
  });
});

describe('script cards', () => {
  it('reads fresh cards, and marks missing or outdated ones stale with a usable fallback', () => {
    const home = tempDir();
    const repo = tempDir();
    try {
      mkdirSync(join(repo.dir, '.git'));
      const mk = (root: string, name: string, card?: Partial<ScriptCard>) => {
        const dir = join(root, name);
        mkdirSync(dir, { recursive: true });
        const src = `export default defineReflex({ name: '${name}', description: 'do the ${name} thing' });`;
        writeFileSync(join(dir, 'script.ts'), src);
        if (card)
          writeFileSync(
            join(dir, CARD_FILE),
            JSON.stringify({
              ...LIBRARY[0],
              ...card,
              sourceHash: card.sourceHash ?? sourceHash(src),
            }),
          );
      };
      const project = join(repo.dir, '.reflex', 'scripts');
      const global = join(home.dir, 'library', 'global');
      mk(project, 'fresh', { description: 'from the card' });
      mk(project, 'old', { sourceHash: 'nope' });
      mk(project, 'bare');
      mk(global, 'fresh', { description: 'hidden by the project one' });
      mk(global, 'shared', {});
      const r = readCards(join(repo.dir, 'sub'), {
        REFLEX_HOME: home.dir,
        REFLEX_NO_BUILTINS: '1',
      });
      expect(r.cards.map((c) => [c.name, c.scope])).toEqual([
        ['bare', 'project'],
        ['fresh', 'project'],
        ['old', 'project'],
        ['shared', 'global'],
      ]);
      expect(r.cards.find((c) => c.name === 'fresh')!.description).toBe('from the card');
      expect(r.cards.find((c) => c.name === 'bare')!.description).toBe('do the bare thing');
      expect(r.stale.map((d) => d.split(/[\\/]/).pop()).sort()).toEqual(['bare', 'old']);
    } finally {
      home.cleanup();
      repo.cleanup();
    }
  });

  it('trusts size and time to skip hashing, and notices an edit', () => {
    const repo = tempDir();
    try {
      mkdirSync(join(repo.dir, '.git'));
      const dir = join(repo.dir, '.reflex', 'scripts', 'quick');
      mkdirSync(dir, { recursive: true });
      const file = join(dir, 'script.ts');
      writeFileSync(file, "defineReflex({ name: 'quick', description: 'old' })");
      const st = statSync(file);
      const card = {
        ...LIBRARY[0],
        name: 'quick',
        description: 'from card',
        sourceHash: 'not checked',
        sourceSize: st.size,
        sourceMtimeMs: st.mtimeMs,
      };
      writeFileSync(join(dir, CARD_FILE), JSON.stringify(card));
      expect(readCards(repo.dir, { REFLEX_NO_BUILTINS: '1' }).stale).toEqual([]);
      writeFileSync(file, "defineReflex({ name: 'quick', description: 'new!' })");
      utimesSync(file, new Date(), new Date(Date.now() + 5000));
      const r = readCards(repo.dir, { REFLEX_NO_BUILTINS: '1' });
      expect(r.stale).toHaveLength(1);
      expect(r.cards[0]!.description).toBe('new!');
    } finally {
      repo.cleanup();
    }
  });
});

it('does not take a dotted key for a folder', () => {
  const folder = 'src/locales';
  const card = {
    name: 'add-key',
    description: 'Add the key promo to the files in src/locales',
    params: [{ name: 'cd', type: 'string', required: true }],
    examples: [
      { prompt: `add the key cart.promo to the files in ${folder}`, params: { cd: folder } },
    ],
  } as unknown as ScriptCard;
  expect(extractParams('add the key cart.shipping to every file', card).missing).toEqual(['cd']);
  expect(extractParams('add the key cart.shipping to the files in app/texts', card).params).toEqual(
    {
      cd: 'app/texts',
    },
  );
});
