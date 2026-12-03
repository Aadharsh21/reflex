import {
  ENV_FILES,
  EXAMPLE_FILES,
  envFileKeys,
  envUsages,
  PROVIDED,
  scanTarget,
} from '@aadharsh21/reflex/kit';
import { defineReflex, z } from '@aadharsh21/reflex/runtime';

export default defineReflex({
  name: 'env-check',
  description:
    'Compare the environment variables the code reads with .env.example and your .env (names only, values are never read out)',
  aliases: ['check-env', 'env-vars', 'dotenv-check'],
  examples: [
    'check my env vars',
    'which environment variables are missing',
    'is my .env complete',
    'what env variables does this project need',
    'compare .env with .env.example',
    { prompt: 'add the missing variables to .env.example', params: { fix: true } },
  ],
  params: z.object({
    fix: z
      .boolean()
      .default(false)
      .describe(
        'Add variables the code reads to .env.example (empty values); .env is never changed',
      ),
  }),
  effects: ['read', 'local-write'],
  requires: ['git'],
  output: z.object({
    undocumented: z.array(z.string()),
    missingLocally: z.array(z.string()),
    unused: z.array(z.string()),
  }),

  async run({ params, sh, fs, step, log }) {
    const found = await step('read the env files and the code', async () => {
      let example: string | null = null;
      for (const f of EXAMPLE_FILES) if (!example && (await fs.exists(f))) example = f;
      const exampleKeys = example ? envFileKeys(await fs.read(example)) : [];
      const local: { file: string; keys: string[] }[] = [];
      // Secrets stay in this step: only the names leave it.
      for (const f of ENV_FILES)
        if (await fs.exists(f)) local.push({ file: f, keys: envFileKeys(await fs.read(f)) });
      const used = new Map<string, string>();
      const files = (await sh`git ls-files -z`.quiet()).stdout
        .split('\0')
        .filter((p) => p && scanTarget(p));
      for (const p of files) {
        const st = await fs.stat(p);
        if (!st || st.size > 1024 * 1024) continue;
        for (const k of envUsages(p, await fs.read(p))) if (!used.has(k)) used.set(k, p);
      }
      return { example, exampleKeys, local, used: [...used] };
    });

    const used = new Map(found.used);
    const documented = new Set(found.exampleKeys);
    const localKeys = new Set(found.local.flatMap((l) => l.keys));
    const undocumented = [...used.keys()]
      .filter((k) => !documented.has(k) && !PROVIDED.has(k))
      .sort();
    const missingLocally = found.local.length
      ? found.exampleKeys.filter((k) => !localKeys.has(k))
      : [];
    const unused = found.exampleKeys.filter((k) => !used.has(k)).sort();
    const notInExample = [...localKeys].filter((k) => !documented.has(k) && !used.has(k)).sort();

    const out: string[] = [];
    out.push(
      `The code reads ${used.size} variable${used.size === 1 ? '' : 's'}; ${found.example ?? 'no .env.example'}${found.example ? ` lists ${found.exampleKeys.length}` : ''}; ${found.local.length ? found.local.map((l) => `${l.file} sets ${l.keys.length}`).join(', ') : 'no .env file'}.`,
    );
    if (missingLocally.length)
      out.push(
        `Missing from your ${found.local.map((l) => l.file).join(' / ')}: ${missingLocally.join(', ')}`,
      );
    if (undocumented.length)
      out.push(
        `Read by the code but not in ${found.example ?? '.env.example'}: ${undocumented.map((k) => `${k} (${used.get(k)})`).join(', ')}`,
      );
    if (unused.length)
      out.push(
        `In ${found.example} but not found in the code (a framework may read them): ${unused.join(', ')}`,
      );
    if (notInExample.length) out.push(`Only in your local env files: ${notInExample.join(', ')}`);
    if (!missingLocally.length && !undocumented.length && !unused.length && !notInExample.length)
      out.push('Everything lines up.');
    log(out.join('\n'));

    if (params.fix && undocumented.length) {
      const target = found.example ?? '.env.example';
      await step(
        `add ${undocumented.length} name${undocumented.length === 1 ? '' : 's'} to ${target}`,
        async () => {
          const old = found.example ? await fs.read(target) : '';
          const block = `${old && !old.endsWith('\n') ? '\n' : ''}${old ? '\n' : ''}# Read by the code (added by rfx env-check)\n${undocumented.map((k) => `${k}=`).join('\n')}\n`;
          await fs.write(target, old + block);
        },
      );
      log(`Added ${undocumented.join(', ')} to ${target} with empty values.`);
    }
    return { undocumented, missingLocally, unused };
  },
});
