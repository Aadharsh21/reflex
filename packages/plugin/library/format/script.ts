import {
  commandsFor,
  countLine,
  detectProject,
  extractFailures,
  formatFailures,
  looksMissing,
  parseStatusZ,
  reportFiles,
} from '@aadharsh21/reflex/kit';
import { defineReflex, z } from '@aadharsh21/reflex/runtime';

export default defineReflex({
  name: 'format',
  description:
    "Format the code and apply safe lint fixes with the project's own tools, then list what still needs a hand",
  aliases: ['fmt', 'autofix', 'lint-fix', 'fix-lint'],
  examples: [
    'format the code',
    'fix the lint errors',
    'run prettier',
    'autofix lint issues',
    'clean up the formatting',
    'run the formatter',
    'format all the files',
    'autofix the linting',
    'fix the formatting issues',
    'auto fix the lint problems',
    { prompt: 'just format, no lint fixes', params: { lint: false } },
  ],
  params: z.object({
    lint: z.boolean().default(true).describe('Also apply lint autofixes, not just formatting'),
    report: z
      .boolean()
      .default(true)
      .describe('Run the linter again afterwards and list what is left'),
  }),
  effects: ['read', 'local-write'],
  requires: [
    'file:package.json|file:pyproject.toml|file:setup.py|file:requirements.txt|file:Cargo.toml|file:go.mod|file:pom.xml|file:build.gradle|file:build.gradle.kts|file:Gemfile|file:composer.json|file:deno.json|file:*.sln|file:*.csproj',
  ],
  output: z.object({ changed: z.array(z.string()), remaining: z.number() }),

  async run({ params, sh, fs, step, log, env }) {
    const info = await step('find the project tools', () => detectProject(fs, env.os));
    const fixers = [
      ...commandsFor(info, 'format'),
      ...(params.lint ? commandsFor(info, 'lint-fix') : []),
    ];
    if (fixers.length === 0) {
      log(
        `No formatter or lint fixer is configured for ${info.ecosystems.join(', ') || 'this folder'}.`,
      );
      return { changed: [], remaining: 0 };
    }
    const inGit = await fs.exists('.git');
    const dirty = async () =>
      inGit
        ? new Set(
            parseStatusZ((await sh`git status --porcelain=v1 -z`.quiet()).stdout).map(
              (e) => e.path,
            ),
          )
        : new Set<string>();
    const before = await step('note files already changed', async () => [...(await dirty())]);

    const quiet = sh.with({ env: { CI: '1', FORCE_COLOR: '0', NO_COLOR: '1' } });
    const ran: string[] = [];
    for (const f of fixers) {
      const r = await step(f.label, async () => {
        const out = await quiet.raw(f.command).nothrow().quiet();
        return {
          code: out.exitCode,
          missing: looksMissing(`${out.stdout}\n${out.stderr}`, out.exitCode),
        };
      });
      if (r.missing) log(`- ${f.label}: not installed, skipped`);
      else ran.push(f.label);
    }

    const after = await dirty();
    const changed = [...after].filter((p) => !before.includes(p)).sort();
    const touchedOld = before.filter((p) => after.has(p)).length;
    log(
      changed.length
        ? `Formatted ${changed.length} file${changed.length === 1 ? '' : 's'}: ${changed.slice(0, 12).join(', ')}${changed.length > 12 ? ', …' : ''}`
        : inGit
          ? 'Nothing needed formatting.'
          : `Ran ${ran.join(', ')}.`,
    );
    if (touchedOld)
      log(
        `(${touchedOld} file${touchedOld === 1 ? '' : 's'} you were already changing may have been reformatted too.)`,
      );

    let remaining = 0;
    if (params.lint && params.report) {
      for (const l of commandsFor(info, 'lint')) {
        const left = await step(`check what ${l.label} still reports`, async () => {
          const out = await quiet.raw(l.command).nothrow().quiet();
          if (out.exitCode === 0 || looksMissing(`${out.stdout}\n${out.stderr}`, out.exitCode))
            return [];
          return extractFailures(`${out.stdout}\n${out.stderr}`, { root: env.cwd }).filter(
            (f) => f.kind !== 'warning',
          );
        });
        if (!left.length) continue;
        remaining += left.length;
        log(`${l.label} still reports ${countLine(left)} to fix by hand:`);
        log(
          formatFailures(left, { perFile: 4, total: 15 })
            .split('\n')
            .map((x) => `  ${x}`)
            .join('\n'),
        );
        for (const f of reportFiles(
          'format',
          `# Lint problems left after rfx format\n\n\`\`\`\n${formatFailures(left, { perFile: 50, total: 300 })}\n\`\`\`\n`,
        ))
          await fs.write(f.path, f.content);
      }
      if (remaining) log('Full list: .reflex/out/format.md');
    }
    return { changed, remaining };
  },
});
