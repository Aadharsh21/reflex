import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  extractSymbols,
  type FileSymbols,
  isCode,
  isGenerated,
  rankFiles,
  renderRepoMap,
  reportFiles,
} from '@aadharsh21/reflex/kit';
import { defineReflex, z } from '@aadharsh21/reflex/runtime';

const MAX_FILES = 6000;
const MAX_BYTES = 256_000;

export default defineReflex({
  name: 'repo-map',
  description:
    'Map the codebase for Claude: the most important files ranked by how much other code uses them, with their main functions, classes and types',
  aliases: ['codebase-map', 'code-map', 'map-repo', 'architecture-map'],
  examples: [
    'map this codebase',
    'make a repo map',
    'which files matter most in this repo',
    'show the main functions and classes',
    { prompt: 'map the code under src/api', params: { focus: 'src/api' } },
  ],
  params: z.object({
    focus: z.string().optional().describe('A folder or file to favor, such as src/api'),
    budget: z
      .number()
      .int()
      .min(1000)
      .max(40_000)
      .default(8000)
      .describe('Size of the map in characters (about 4 per token)'),
    tests: z.boolean().default(false).describe('Also list test files'),
  }),
  requires: ['git'],
  effects: ['read', 'local-write'],
  output: z.object({
    files: z.number(),
    listed: z.number(),
    omitted: z.number(),
    chars: z.number(),
  }),

  async run({ params, sh, fs, step, log, env }) {
    const git = sh.as('read');
    const focusPrefix = params.focus
      ? params.focus.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/$/, '')
      : null;

    const files = await step('list the code files', async () => {
      const all = (await git`git ls-files -z --cached --others --exclude-standard`.quiet()).stdout
        .split('\0')
        .filter(Boolean);
      return all
        .filter(
          (f) =>
            isCode(f) &&
            !isGenerated(f) &&
            !/(?:^|\/)(?:vendor|third_party|node_modules)\//.test(f),
        )
        .slice(0, MAX_FILES);
    });
    if (!files.length) {
      log('No code files found.');
      return { files: 0, listed: 0, omitted: 0, chars: 0 };
    }

    const symbols = await step('read definitions and references', () => {
      const out: FileSymbols[] = [];
      for (const f of files) {
        try {
          if (statSync(join(env.cwd, f)).size > MAX_BYTES) continue;
          out.push(extractSymbols(f, readFileSync(join(env.cwd, f), 'utf8')));
        } catch {}
      }
      return out;
    });

    const focus = await step('find recently changed files', async () => {
      const recent = (await git`git log -10 --name-only ${'--format='}`.nothrow().quiet()).stdout
        .split('\n')
        .filter(Boolean);
      const dirty = (await git`git diff --name-only HEAD`.nothrow().quiet()).stdout
        .split('\n')
        .filter(Boolean);
      const known = new Set(symbols.map((s) => s.path));
      const picked = new Set([...dirty, ...recent].filter((f) => known.has(f)));
      if (focusPrefix)
        for (const f of known)
          if (f === focusPrefix || f.startsWith(`${focusPrefix}/`)) picked.add(f);
      return [...picked];
    });

    const ranked = rankFiles(symbols, { focus });
    const ordered = focusPrefix
      ? [
          ...ranked.filter((r) => r.path.startsWith(`${focusPrefix}/`) || r.path === focusPrefix),
          ...ranked.filter(
            (r) => !(r.path.startsWith(`${focusPrefix}/`) || r.path === focusPrefix),
          ),
        ]
      : ranked;
    const map = renderRepoMap(ordered, { budget: params.budget, tests: params.tests });
    const head = (await git`git rev-parse --short HEAD`.nothrow().quiet()).stdout.trim();
    const doc = [
      '# Repository map',
      '',
      `${map.files} most-used files of ${symbols.length}${focusPrefix ? `, favoring ${focusPrefix}` : ''}, at commit ${head || 'none'}. Each file lists its main definitions with line-level signatures; "used in N files" counts other files that refer to the name. Ranked with PageRank over the reference graph.`,
      '',
      '```text',
      map.text,
      '```',
      ...(map.omitted
        ? [
            '',
            `${map.omitted} more files with definitions are not listed. Run \`rfx run repo-map --budget 16000\` for a bigger map, or \`--focus <folder>\` to favor one area.`,
          ]
        : []),
    ].join('\n');
    for (const f of reportFiles('repo-map', doc)) await fs.write(f.path, f.content);

    log(
      `Mapped ${symbols.length} code files: listed the top ${map.files} (${map.text.length.toLocaleString('en-US')} characters, about ${Math.round(map.text.length / 4).toLocaleString('en-US')} tokens).`,
    );
    log(map.text.split('\n').slice(0, 12).join('\n'));
    if (map.text.split('\n').length > 12) log('…');
    log('Saved to .reflex/out/repo-map.md.');
    return {
      files: symbols.length,
      listed: map.files,
      omitted: map.omitted,
      chars: map.text.length,
    };
  },
});
