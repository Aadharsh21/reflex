import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  commandsFor,
  detectProject,
  EXAMPLE_FILES,
  envFileKeys,
  isCode,
  isGenerated,
  isLockfile,
  languageOf,
  parseRemote,
  reportFiles,
  type Task,
  tomlString,
} from '@aadharsh21/reflex/kit';
import { defineReflex, z } from '@aadharsh21/reflex/runtime';

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'out',
  'target',
  '.venv',
  'venv',
  '__pycache__',
  '.next',
  'coverage',
  'vendor',
  '.reflex',
]);
const MAX_FILES = 20_000;

/** Files of a folder that is not a git repository, skipping build output and dependencies. */
function walk(root: string): string[] {
  const out: string[] = [];
  const go = (dir: string, rel: string) => {
    if (out.length >= MAX_FILES) return;
    let entries: import('node:fs').Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith('.') && e.name !== '.github') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) go(join(dir, e.name), r);
      } else if (e.isFile()) out.push(r);
    }
  };
  go(root, '');
  return out;
}

const GENERIC_HEADINGS =
  /^(?:overview|introduction|intro|about|readme|table of contents|contents|getting started|description|summary)$/i;

/** Package folders, grouped by parent once a parent holds many ("playground/* (78)"). */
export function packageList(dirs: string[]): string {
  const byParent = new Map<string, string[]>();
  for (const d of dirs) {
    const parent = d.includes('/') ? d.slice(0, d.lastIndexOf('/')) : '';
    byParent.set(parent, [...(byParent.get(parent) ?? []), d]);
  }
  const parts: string[] = [];
  for (const [parent, ds] of byParent) {
    if (parent && ds.length > 8) parts.push(`${parent}/* (${ds.length})`);
    else parts.push(...ds);
  }
  return parts.length > 30 ? `${parts.slice(0, 30).join(', ')}, …` : parts.join(', ');
}

const pct = (n: number, total: number) => `${Math.round((100 * n) / Math.max(1, total))}%`;
const fileCount = (n: number) => `${n} file${n === 1 ? '' : 's'}`;

export default defineReflex({
  name: 'context',
  description:
    'Snapshot this project and machine for Claude: tools and versions, git state, layout, languages, entry points, and the exact test, lint and build commands',
  aliases: ['project-context', 'snapshot', 'project-info', 'repo-info'],
  examples: [
    'give Claude the project context',
    'snapshot this project',
    'summarize this repo for Claude',
    'what is this project and how do I run it',
    'which tools and commands does this project use',
  ],
  params: z.object({}),
  effects: ['read', 'local-write'],
  output: z.object({ summary: z.string(), files: z.number() }),

  async run({ sh, fs, step, log, env }) {
    const root = env.cwd;
    const probe = sh.as('read').with({ timeoutMs: 8000, env: { NO_COLOR: '1' } });
    const first = async (cmd: string) => {
      const r = await probe.raw(cmd).nothrow().quiet();
      return r.exitCode === 0 ? `${r.stdout}\n${r.stderr}`.trim().split(/\r?\n/)[0]!.trim() : null;
    };

    const git = await step('read the git state', async () => {
      const inside =
        (await probe`git rev-parse --is-inside-work-tree`.nothrow().quiet()).exitCode === 0;
      if (!inside) return null;
      const head =
        (await probe`git rev-parse --short HEAD`.nothrow().quiet()).stdout.trim() || '(no commits)';
      const branch = (await probe`git rev-parse --abbrev-ref HEAD`.nothrow().quiet()).stdout.trim();
      const upstream =
        (
          await probe`git rev-parse --abbrev-ref --symbolic-full-name @{u}`.nothrow().quiet()
        ).stdout.trim() || null;
      const counts = upstream
        ? (
            await probe`git rev-list --left-right --count ${`${upstream}...HEAD`}`.nothrow().quiet()
          ).stdout
            .trim()
            .split(/\s+/)
        : [];
      const dirty = (await probe`git status --porcelain`.quiet()).stdout
        .split('\n')
        .filter(Boolean).length;
      const remotes = [
        ...new Set(
          (await probe`git remote -v`.nothrow().quiet()).stdout
            .split('\n')
            .map((l) => l.split(/\s+/))
            .filter((p) => p[0] && p[1])
            .map(([name, url]) => {
              const r = parseRemote(url!);
              return `${name} ${r ? `${r.host}/${r.owner}/${r.repo}` : '(local path)'}`;
            }),
        ),
      ];
      const recent = (await probe`git log -5 ${'--format=%h %s (%ar)'}`.nothrow().quiet()).stdout
        .trim()
        .split('\n')
        .filter(Boolean);
      const tag =
        (await probe`git describe --tags --abbrev=0`.nothrow().quiet()).stdout.trim() || null;
      const files = (
        await probe`git ls-files -z --cached --others --exclude-standard`.quiet()
      ).stdout
        .split('\0')
        .filter(Boolean);
      return {
        head,
        branch,
        upstream,
        behind: Number(counts[0] ?? 0),
        ahead: Number(counts[1] ?? 0),
        dirty,
        remotes,
        recent,
        tag,
        files,
      };
    });
    const files = (git?.files ?? walk(root)).slice(0, MAX_FILES);

    const project = await step('find the project tools', () => detectProject(fs, env.os));
    const tools = await step('check tool versions', async () => {
      const want: [string, string][] = [
        ['node', 'node --version'],
        ['git', 'git --version'],
      ];
      const eco = new Set(project.ecosystems);
      if (project.packageManager && project.packageManager !== 'node')
        want.push([project.packageManager, `${project.packageManager} --version`]);
      if (eco.has('python'))
        want.push(
          ['python', `${env.os === 'win32' ? 'python' : 'python3'} --version`],
          ['uv', 'uv --version'],
        );
      if (eco.has('rust')) want.push(['cargo', 'cargo --version']);
      if (eco.has('go')) want.push(['go', 'go version']);
      if (eco.has('jvm')) want.push(['java', 'java -version']);
      if (eco.has('dotnet')) want.push(['dotnet', 'dotnet --version']);
      if (eco.has('ruby')) want.push(['ruby', 'ruby --version']);
      if (eco.has('deno')) want.push(['deno', 'deno --version']);
      want.push(['gh', 'gh --version']);
      const out: Record<string, string> = {};
      // In parallel: some version probes (corepack shims, JVMs) take a second each.
      const found = await Promise.all(
        want.map(async ([name, cmd]) => [name, await first(cmd)] as const),
      );
      for (const [name, v] of found)
        if (v) out[name] = (/\d+\.\d+(?:\.\d+)?/.exec(v)?.[0] ?? v).slice(0, 40);
      return out;
    });

    const facts = await step('read the layout and manifests', async () => {
      // Languages and lines (code files up to 1 MB; past 4,000 files lines are estimated from size).
      const langs = new Map<string, { files: number; lines: number }>();
      let counted = 0;
      for (const f of files) {
        const lang = languageOf(f);
        if (!lang || isLockfile(f) || isGenerated(f)) continue;
        const l = langs.get(lang) ?? { files: 0, lines: 0 };
        l.files++;
        if (isCode(f)) {
          try {
            const size = statSync(join(root, f)).size;
            if (counted < 4000 && size < 1_000_000) {
              l.lines += readFileSync(join(root, f), 'utf8').split('\n').length;
              counted++;
            } else l.lines += Math.round(size / 35);
          } catch {}
        }
        langs.set(lang, l);
      }
      // Layout: top-level entries by size, the biggest folders one level deeper.
      const tops = new Map<
        string,
        { files: number; langs: Map<string, number>; children: Map<string, number> }
      >();
      for (const f of files) {
        const parts = f.split('/');
        const key = parts.length === 1 ? '' : parts[0]!;
        const t = tops.get(key) ?? { files: 0, langs: new Map(), children: new Map() };
        t.files++;
        const lang = languageOf(f);
        if (lang && isCode(f)) t.langs.set(lang, (t.langs.get(lang) ?? 0) + 1);
        if (parts.length > 2) t.children.set(parts[1]!, (t.children.get(parts[1]!) ?? 0) + 1);
        tops.set(key, t);
      }
      const read = (p: string) => {
        try {
          return readFileSync(join(root, p), 'utf8');
        } catch {
          return null;
        }
      };
      const pkg = (() => {
        try {
          return JSON.parse(read('package.json') ?? '') as Record<string, unknown>;
        } catch {
          return null;
        }
      })();
      const entries: string[] = [];
      if (pkg) {
        if (pkg.bin)
          entries.push(
            `bin: ${typeof pkg.bin === 'string' ? pkg.bin : Object.keys(pkg.bin as object).join(', ')}`,
          );
        if (typeof pkg.main === 'string') entries.push(`main: ${pkg.main}`);
        if (pkg.exports && typeof pkg.exports === 'object')
          entries.push(`exports: ${Object.keys(pkg.exports).slice(0, 6).join(', ')}`);
      }
      const pyproject = read('pyproject.toml');
      if (pyproject) {
        const scripts = /\[project\.scripts\]\s*\n([\s\S]*?)(?:\n\[|$)/.exec(pyproject)?.[1];
        if (scripts)
          entries.push(
            `console scripts: ${[...scripts.matchAll(/^\s*([\w-]+)\s*=/gm)].map((m) => m[1]).join(', ')}`,
          );
      }
      for (const f of [
        'main.go',
        'src/main.rs',
        'src/lib.rs',
        'manage.py',
        'app.py',
        'main.py',
        'server.js',
        'index.js',
        'src/index.ts',
        'src/main.ts',
        'src/main.py',
      ])
        if (files.includes(f)) entries.push(f);
      const cmds = [
        ...new Set(
          files.filter((f) => /^cmd\/[^/]+\/main\.go$/.test(f)).map((f) => f.split('/')[1]),
        ),
      ];
      if (cmds.length) entries.push(`Go commands: ${cmds.join(', ')}`);

      // Workspaces (monorepo packages).
      const globs: string[] = [];
      const ws = read('pnpm-workspace.yaml');
      if (ws) for (const m of ws.matchAll(/^\s*-\s*['"]?([^'"\n]+)['"]?\s*$/gm)) globs.push(m[1]!);
      const pw = pkg?.workspaces as string[] | { packages?: string[] } | undefined;
      if (Array.isArray(pw)) globs.push(...pw);
      else if (pw?.packages) globs.push(...pw.packages);
      const cargo = read('Cargo.toml');
      if (cargo && /\[workspace\]/.test(cargo))
        for (const m of (/members\s*=\s*\[([\s\S]*?)\]/.exec(cargo)?.[1] ?? '').matchAll(
          /"([^"]+)"/g,
        ))
          globs.push(m[1]!);
      const goWork = read('go.work');
      if (goWork)
        for (const m of goWork.matchAll(/^\s*(?:use\s+)?\.\/([\w./-]+)\s*$/gm)) globs.push(m[1]!);
      const workspaces = new Set<string>();
      for (const g of globs.filter((x) => !x.startsWith('!'))) {
        const base = g.replace(/\/?\*\*?$/, '');
        for (const f of files) {
          if (!f.startsWith(`${base}/`)) continue;
          const pkgDir = g.endsWith('*')
            ? `${base}/${f.slice(base.length + 1).split('/')[0]}`
            : base;
          if (
            f === `${pkgDir}/package.json` ||
            f === `${pkgDir}/Cargo.toml` ||
            f === `${pkgDir}/go.mod` ||
            f === `${pkgDir}/pyproject.toml`
          )
            workspaces.add(pkgDir);
        }
      }

      const readme = files.find((f) => /^readme(?:\.\w+)?$/i.test(f));
      const readmeText = readme ? (read(readme) ?? '') : '';
      const heading = /^#\s+(.+)$/m.exec(readmeText)?.[1]?.trim() ?? null;
      // A first heading like "Overview" names a section, not the project.
      const title = heading && !GENERIC_HEADINGS.test(heading) ? heading : null;
      const blurb = readmeText
        .split(/\n\s*\n/)
        .map((p) => p.replace(/^(?:>\s*)+/gm, '').trim())
        .find(
          (p) =>
            p &&
            !p.startsWith('#') &&
            !p.startsWith('[!') &&
            !p.startsWith('<') &&
            !p.startsWith('![') &&
            !/^\[!\[/.test(p) &&
            !/^(?:-{3,}|\*{3,}|\|)/.test(p),
        );
      const agentDocs = files
        .filter(
          (f) =>
            /^(?:CLAUDE\.md|AGENTS\.md|\.cursorrules|\.github\/copilot-instructions\.md)$/.test(
              f,
            ) || /(?:^|\/)CLAUDE\.md$/.test(f),
        )
        .slice(0, 6);
      const workflows = files
        .filter((f) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f))
        .map(
          (f) =>
            /^name:\s*(.+)$/m
              .exec(read(f) ?? '')?.[1]
              ?.trim()
              .replace(/^['"]|['"]$/g, '') ?? f.split('/').pop()!,
        );
      let envKeys: string[] = [];
      for (const e of EXAMPLE_FILES) {
        const t = read(e);
        if (t !== null) {
          envKeys = envFileKeys(t);
          break;
        }
      }
      const scripts = (() => {
        try {
          return readdirSync(join(root, '.reflex', 'scripts')).filter((n) =>
            /^[a-z0-9][a-z0-9-]*$/.test(n),
          );
        } catch {
          return [];
        }
      })();
      const name =
        (pkg?.name as string | undefined) ??
        (pyproject ? tomlString(pyproject, 'project', 'name') : null) ??
        (cargo ? tomlString(cargo, 'package', 'name') : null) ??
        // github.com/spf13/cobra/v2 → cobra
        /^\s*module\s+(\S+)/m
          .exec(read('go.mod') ?? '')?.[1]
          ?.replace(/\/v\d+$/, '')
          .split('/')
          .pop() ??
        root.split(/[\\/]/).pop()!;
      return {
        name,
        langs: [...langs].sort((a, b) => b[1].lines - a[1].lines || b[1].files - a[1].files),
        tops: [...tops]
          .sort((a, b) => b[1].files - a[1].files)
          .map(([k, v]) => ({
            name: k,
            files: v.files,
            langs: [...v.langs].sort((a, b) => b[1] - a[1]),
            children: [...v.children].sort((a, b) => b[1] - a[1]),
          })),
        entries,
        workspaces: [...workspaces].sort(),
        title,
        blurb: blurb ? blurb.replace(/\s+/g, ' ').slice(0, 280) : null,
        agentDocs,
        workflows,
        envKeys,
        scripts,
        docker: files.some((f) =>
          /(?:^|\/)Dockerfile$|(?:^|\/)(?:docker-)?compose\.ya?ml$/.test(f),
        ),
      };
    });

    // ---- write it up --------------------------------------------------------------------
    const codeLangs = facts.langs.filter(
      ([l]) =>
        isCode(`x.${l}`) ||
        [
          'TypeScript',
          'JavaScript',
          'Python',
          'Go',
          'Rust',
          'Java',
          'Kotlin',
          'C#',
          'Ruby',
          'PHP',
          'Swift',
          'C',
          'C++',
          'Dart',
          'Elixir',
          'Shell',
          'SQL',
          'Vue',
          'Svelte',
        ].includes(l),
    );
    const totalLines = codeLangs.reduce((a, [, v]) => a + v.lines, 0);
    const langLine = codeLangs
      .filter(([, v], i) => i === 0 || v.lines >= totalLines * 0.01)
      .slice(0, 4)
      .map(([l, v]) => `${l} ${pct(v.lines, totalLines)}`)
      .join(', ');
    const versions = Object.entries(tools)
      .map(([k, v]) => `${k} ${v}`)
      .join(', ');
    const taskOrder: [Task, string][] = [
      ['test', 'test'],
      ['lint', 'lint'],
      ['typecheck', 'type check'],
      ['format', 'format'],
      ['build', 'build'],
      ['install', 'install'],
    ];
    const commandLines = taskOrder
      .map(([t, label]) => {
        const c = commandsFor(project, t);
        return c.length ? `${label}: ${c.map((x) => `\`${x.command}\``).join(' or ')}` : null;
      })
      .filter((x): x is string => !!x);
    const rootCode = files.filter((f) => !f.includes('/') && isCode(f)).length;
    const layout = [
      ...(rootCode >= 3 ? [`code at the root (${rootCode})`] : []),
      ...facts.tops
        .filter((t) => t.name)
        .slice(0, 10)
        .map((t) => `${t.name}/ (${t.files})`),
    ].join(', ');
    const origin = git
      ? (git.remotes.find((r) => r.startsWith('origin ')) ?? git.remotes[0])
      : undefined;
    const gitLine = git
      ? `Git: ${origin ? `remote ${origin}` : 'no remote'}${git.tag ? `, latest tag ${git.tag}` : ''}.`
      : 'Not a git repository.';
    const gitDetail = git
      ? `Branch ${git.branch} at ${git.head}${git.upstream ? `, ${git.ahead} ahead and ${git.behind} behind ${git.upstream}` : ''}, ${fileCount(git.dirty)} uncommitted.`
      : '';
    const hasMap = await fs.exists('.reflex/out/repo-map.md');

    const summary = [
      `Project snapshot from Reflex (commit ${git?.head ?? 'none'}, ${env.now().toISOString().slice(0, 16).replace('T', ' ')} UTC):`,
      `- ${facts.name}${facts.title && facts.title !== facts.name ? ` (${facts.title})` : ''}: ${langLine || 'no code found'}, about ${totalLines.toLocaleString('en-US')} lines in ${files.length} files.${facts.workspaces.length ? ` Monorepo with ${facts.workspaces.length} packages.` : ''}`,
      `- Tools: ${versions}${project.packageManager ? `; package manager ${project.packageManager}` : ''}.`,
      ...(commandLines.length ? [`- Commands: ${commandLines.join('; ')}.`] : []),
      `- Layout: ${layout || 'flat'}.`,
      `- ${gitLine}`,
      ...(facts.agentDocs.length ? [`- Agent instructions in ${facts.agentDocs.join(', ')}.`] : []),
      `- More detail in .reflex/out/context.md${hasMap ? '; a ranked map of the main files and their functions is in .reflex/out/repo-map.md' : ''}. Reflex scripts: \`rfx list\`.`,
    ].join('\n');

    const detail = [
      '# Project context',
      '',
      summary,
      '',
      '## Machine',
      '',
      `- OS: ${env.os}${env.os === 'win32' ? ' (commands run in Git Bash)' : ''}`,
      `- Tools: ${versions || 'none found'}`,
      '',
      '## Project',
      '',
      ...(facts.blurb ? [`${facts.blurb}`, ''] : []),
      `- Ecosystems: ${project.ecosystems.join(', ') || 'none detected'}`,
      ...(facts.entries.length ? [`- Entry points: ${facts.entries.join('; ')}`] : []),
      ...(facts.workspaces.length ? [`- Packages: ${packageList(facts.workspaces)}`] : []),
      ...(facts.workflows.length ? [`- CI workflows: ${facts.workflows.join(', ')}`] : []),
      ...(facts.docker ? ['- Docker: a Dockerfile or compose file is present'] : []),
      ...(facts.envKeys.length
        ? [
            `- Environment variables (from the example file): ${facts.envKeys.slice(0, 25).join(', ')}${facts.envKeys.length > 25 ? ', …' : ''}`,
          ]
        : []),
      ...(facts.scripts.length
        ? [`- Reflex scripts in this repo: ${facts.scripts.join(', ')}`]
        : []),
      '',
      '## Commands',
      '',
      ...(project.commands.length
        ? project.commands.map(
            (c) =>
              `- ${c.task}: \`${c.command}\` (${c.via === 'script' ? 'project script' : c.via === 'runner' ? 'task runner' : c.ecosystem})`,
          )
        : ['- none detected']),
      '',
      '## Languages',
      '',
      ...facts.langs
        .slice(0, 12)
        .map(
          ([l, v]) =>
            `- ${l}: ${fileCount(v.files)}${v.lines ? `, about ${v.lines.toLocaleString('en-US')} lines` : ''}`,
        ),
      '',
      '## Layout',
      '',
      ...facts.tops.slice(0, 14).flatMap((t) => {
        if (!t.name) return [`- (root files): ${t.files}`];
        const lang = t.langs.length
          ? `, ${t.langs
              .slice(0, 2)
              .map(([l, n]) => `${l} ${pct(n, t.files)}`)
              .join(', ')}`
          : '';
        const big = t.files > files.length * 0.2 && t.children.length > 1;
        return [
          `- ${t.name}/: ${fileCount(t.files)}${lang}`,
          ...(big ? t.children.slice(0, 12).map(([c, n]) => `  - ${t.name}/${c}/: ${n}`) : []),
        ];
      }),
      ...(git
        ? [
            '',
            '## Git',
            '',
            `- ${gitDetail}`,
            ...(git.tag ? [`- Latest tag: ${git.tag}`] : []),
            `- Remotes: ${git.remotes.join('; ') || 'none'}`,
            '- Recent commits:',
            ...git.recent.map((c) => `  - ${c}`),
          ]
        : []),
    ].join('\n');

    for (const f of reportFiles('context', detail)) await fs.write(f.path, f.content);
    await fs.write(
      '.reflex/out/context.json',
      `${JSON.stringify({ head: git ? (await probe`git rev-parse HEAD`.nothrow().quiet()).stdout.trim() : null, at: env.now().toISOString(), summary }, null, 2)}\n`,
    );
    log(summary);
    log(
      'Saved to .reflex/out/context.md. Claude gets the summary at the start of each session in this repo, and it is refreshed when the repo changes.',
    );
    return { summary, files: files.length };
  },
});
