import { describe, expect, it } from 'vitest';
import { envFileKeys, envUsages } from '../src/envscan.ts';
import {
  LOG_FORMAT,
  parseLog,
  parseRemote,
  parseStatusZ,
  tagStyle,
  versionFromTag,
} from '../src/git.ts';
import {
  commandsFor,
  detectProject,
  type FileProbe,
  looksMissing,
  runnerTargets,
} from '../src/project.ts';

/** An in-memory project: paths ending in / are folders. */
function probe(files: Record<string, string>): FileProbe {
  const all = Object.keys(files);
  const isDir = (p: string) => all.some((f) => f.startsWith(`${p}/`));
  return {
    exists: async (p) => p in files || isDir(p),
    read: async (p) => {
      if (!(p in files)) throw new Error(`ENOENT ${p}`);
      return files[p]!;
    },
    list: async (p) => {
      const prefix = p === '.' ? '' : `${p}/`;
      const names = new Set(
        all.filter((f) => f.startsWith(prefix)).map((f) => f.slice(prefix.length).split('/')[0]!),
      );
      return [...names].sort().map((name) => ({ name, isDirectory: isDir(prefix + name) }));
    },
  };
}

const cmds = async (files: Record<string, string>, platform = 'linux') => {
  const info = await detectProject(probe(files), platform);
  return Object.fromEntries(
    (['format', 'format-check', 'lint', 'lint-fix', 'typecheck', 'test', 'build'] as const).map(
      (t) => [t, commandsFor(info, t).map((c) => c.command)],
    ),
  );
};

describe('detectProject', () => {
  it('prefers package scripts and uses the right package manager', async () => {
    const pkg = JSON.stringify({
      packageManager: 'pnpm@10.0.0',
      scripts: {
        lint: 'eslint .',
        typecheck: 'tsc -p .',
        test: 'vitest run',
        build: 'vite build',
        format: 'prettier --write .',
      },
      devDependencies: { eslint: '9', prettier: '3', typescript: '5' },
    });
    expect(
      await cmds({ 'package.json': pkg, '.prettierrc': '{}', 'eslint.config.js': '' }),
    ).toEqual({
      format: ['pnpm run format'],
      'format-check': ['pnpm exec prettier --check .'],
      lint: ['pnpm run lint'],
      'lint-fix': ['pnpm run lint --fix'],
      typecheck: ['pnpm run typecheck'],
      test: ['pnpm test'],
      build: ['pnpm run build'],
    });
  });

  it('falls back to configured tools, never to npm placeholders', async () => {
    const pkg = JSON.stringify({
      scripts: { test: 'echo "Error: no test specified" && exit 1' },
      devDependencies: { '@biomejs/biome': '2', typescript: '5' },
    });
    expect(
      await cmds({
        'package.json': pkg,
        'package-lock.json': '{}',
        'biome.json': '{}',
        'tsconfig.json': '{}',
      }),
    ).toEqual({
      format: ['npx --no-install biome format --write .'],
      'format-check': ['npx --no-install biome format .'],
      lint: ['npx --no-install biome lint .'],
      'lint-fix': ['npx --no-install biome lint --write .'],
      typecheck: ['npx --no-install tsc --noEmit'],
      test: [],
      build: [],
    });
  });

  it('detects Python tools through uv', async () => {
    const py =
      '[project]\nname="p"\ndependencies=[]\n[dependency-groups]\ndev = ["pytest>=8", "ruff", "mypy"]\n[tool.mypy]\nstrict = true\n';
    expect(
      await cmds({ 'pyproject.toml': py, 'uv.lock': '', 'src/p/__init__.py': '' }),
    ).toMatchObject({
      format: ['uv run ruff format .'],
      lint: ['uv run ruff check .'],
      typecheck: ['uv run mypy src'],
      test: ['uv run pytest -q'],
    });
    expect(
      (await cmds({ 'requirements.txt': 'pytest\nblack\n', 'tests/test_a.py': '' }, 'win32')).test,
    ).toEqual(['python -m pytest -q']);
  });

  it('covers Rust, Go, .NET, JVM and fills gaps from a Makefile', async () => {
    expect((await cmds({ 'Cargo.toml': '' })).lint).toEqual(['cargo clippy --all-targets']);
    const go = await detectProject(
      probe({
        'go.mod': 'module m',
        '.golangci.yml': '',
        Makefile: 'test:\n\tgo test ./...\ndeploy:\n\t./deploy.sh\nfmt:\n\tgofmt -w .\n',
      }),
    );
    expect(commandsFor(go, 'lint').map((c) => c.command)).toEqual([
      'go vet ./...',
      'golangci-lint run',
    ]);
    expect(commandsFor(go, 'format-check')[0]!.failWhenOutput).toEqual({
      ignore: '^(?:vendor|testdata)/',
    });
    expect(go.commands.some((c) => c.command.startsWith('make'))).toBe(false);
    expect((await cmds({ 'App.sln': '', 'src/App/App.csproj': '' })).test).toEqual(['dotnet test']);
    expect((await cmds({ 'pom.xml': '<project/>', mvnw: '' })).test).toEqual(['./mvnw -q -B test']);
    const make = await cmds({
      Makefile: 'lint:\n\tshellcheck *.sh\ntest: build\n\t./run-tests\nVAR := x\n',
    });
    expect(make).toMatchObject({ lint: ['make lint'], test: ['make test'] });
  });

  it('reads Makefile and justfile targets', () => {
    expect(runnerTargets('all: build\nbuild:\n\tx\nX := 1\n.PHONY: all\n', 'make')).toEqual([
      'all',
      'build',
    ]);
    expect(runnerTargets('test arg="x":\n  echo\n@lint:\n  y\n', 'just')).toEqual(['test', 'lint']);
  });

  it('tells a missing tool from a failing one', () => {
    expect(looksMissing('bash: ruff: command not found', 127)).toBe(true);
    expect(looksMissing("'biome' is not recognized as an internal or external command", 1)).toBe(
      true,
    );
    expect(looksMissing('error: no such command: `clippy`', 101)).toBe(true);
    expect(looksMissing('src/a.ts(1,1): error TS1005', 2)).toBe(false);
  });
});

describe('env scanning', () => {
  it('reads keys, never values, including multi-line quoted values', () => {
    expect(
      envFileKeys('# c\nexport A=1\nB = "x"\nKEY="-----BEGIN\nline\nEND-----"\nC=\n=bad\n'),
    ).toEqual(['A', 'B', 'KEY', 'C']);
  });

  it('finds usages across languages and compose files', () => {
    const js =
      'process.env.API_KEY; process.env["DB_URL"]; import.meta.env.VITE_X; process.env.lower';
    expect([...envUsages('a.ts', js)].sort()).toEqual(['API_KEY', 'DB_URL', 'VITE_X']);
    expect(
      [...envUsages('a.py', 'os.environ["A"]; os.getenv("B", "x"); os.environ.get(\'C\')')].sort(),
    ).toEqual(['A', 'B', 'C']);
    expect([...envUsages('main.go', 'os.Getenv("G")')]).toEqual(['G']);
    expect(
      [
        ...envUsages(
          'docker-compose.yml',
          'image: x\nenvironment:\n  - DB=${DB_URL:-x}\n  - T=${TOKEN}',
        ),
      ].sort(),
    ).toEqual(['DB_URL', 'TOKEN']);
    expect([...envUsages('README.md', 'process.env.NOPE')]).toEqual([]);
  });
});

describe('git parsing', () => {
  it('parses remotes of every shape', () => {
    expect(parseRemote('git@github.com:o/r.git')).toEqual({
      host: 'github.com',
      owner: 'o',
      repo: 'r',
      web: 'https://github.com/o/r',
    });
    expect(parseRemote('https://user:tok@github.com/o/r')?.web).toBe('https://github.com/o/r');
    expect(parseRemote('ssh://git@gitlab.example.com:2222/grp/sub/r.git')).toMatchObject({
      owner: 'grp/sub',
      repo: 'r',
      web: 'https://gitlab.example.com/grp/sub/r',
    });
    expect(parseRemote('C:/repos/r.git')).toBeNull();
    expect(parseRemote('/srv/git/r.git')).toBeNull();
  });

  it('parses porcelain -z status with renames and spaces', () => {
    expect(parseStatusZ('M  a.ts\0R  new name.ts\0old name.ts\0?? x y.txt\0')).toEqual([
      { index: 'M', worktree: ' ', path: 'a.ts' },
      { index: 'R', worktree: ' ', path: 'new name.ts', from: 'old name.ts' },
      { index: '?', worktree: '?', path: 'x y.txt' },
    ]);
  });

  it('parses the log format with files', () => {
    const one = `\x1eabc\x1ffeat: x\x1fAnn\x1fa@x\x1f2026-01-02T03:04:05+00:00\x1fHEAD -> main, tag: v1.0.0\x1fbody line\n\x1f\n\nsrc/a.ts\nsrc/b.ts\n`;
    const two = `\x1edef\x1ffix: y\x1fBob\x1fb@x\x1f2026-01-01T00:00:00+00:00\x1f\x1f\x1f\n`;
    expect(LOG_FORMAT.split('%x1f').length).toBe(8);
    expect(parseLog(one + two)).toEqual([
      {
        hash: 'abc',
        subject: 'feat: x',
        author: 'Ann',
        email: 'a@x',
        date: '2026-01-02T03:04:05+00:00',
        refs: ['HEAD -> main', 'tag: v1.0.0'],
        body: 'body line',
        files: ['src/a.ts', 'src/b.ts'],
      },
      {
        hash: 'def',
        subject: 'fix: y',
        author: 'Bob',
        email: 'b@x',
        date: '2026-01-01T00:00:00+00:00',
        refs: [],
        body: '',
        files: [],
      },
    ]);
  });

  it('learns the tag style', () => {
    const s = tagStyle(['v1.0.0', 'v1.1.0', 'docs-2', 'nightly']);
    expect(s.prefix).toBe('v');
    expect(versionFromTag('v1.2.0', s)).toBe('1.2.0');
    expect(tagStyle(['pkg@1.0.0', 'pkg@1.1.0', 'v0.1.0']).prefix).toBe('pkg@');
    expect(tagStyle([]).prefix).toBe('v');
  });
});
