/**
 * Find how a project formats, lints, type-checks, tests and builds itself, across ecosystems,
 * by reading its manifests. The project's own scripts win (they encode its choices); tools are
 * used directly only when they are configured or listed as dependencies, so nothing is
 * downloaded. Make and just targets are the last resort.
 */

export type Task =
  | 'format'
  | 'format-check'
  | 'lint'
  | 'lint-fix'
  | 'typecheck'
  | 'test'
  | 'build'
  | 'install';

export interface ProjectCommand {
  task: Task;
  ecosystem: string;
  /** Short name for reports: "eslint", "pytest", "npm run lint". */
  label: string;
  command: string;
  /** Where the command came from: the project's own scripts, a detected tool, or a task runner. */
  via: 'script' | 'tool' | 'runner';
  /** The tool succeeds even when it finds problems, and lists them instead (gofmt -l). */
  failWhenOutput?: { ignore?: string };
}

export interface ProjectInfo {
  ecosystems: string[];
  packageManager: string | null;
  commands: ProjectCommand[];
}

/** File access the detector needs (a script passes its `fs`). Paths are relative. */
export interface FileProbe {
  exists(path: string): Promise<boolean>;
  read(path: string): Promise<string>;
  list(path: string): Promise<{ name: string; isDirectory: boolean }[]>;
}

const readJson = async (io: FileProbe, p: string): Promise<Record<string, unknown> | null> => {
  try {
    return JSON.parse(await io.read(p)) as Record<string, unknown>;
  } catch {
    return null;
  }
};
const readText = async (io: FileProbe, p: string): Promise<string> =>
  (await io.exists(p)) ? io.read(p).catch(() => '') : '';
const any = async (io: FileProbe, paths: string[]) => {
  for (const p of paths) if (await io.exists(p)) return p;
  return null;
};

async function node(io: FileProbe): Promise<{ pm: string; cmds: ProjectCommand[] } | null> {
  const pkg = await readJson(io, 'package.json');
  if (!pkg) return null;
  let pm = 'npm';
  const declared =
    typeof pkg.packageManager === 'string'
      ? /^(npm|pnpm|yarn|bun)@/.exec(pkg.packageManager)?.[1]
      : null;
  if (declared) pm = declared;
  else if (await io.exists('pnpm-lock.yaml')) pm = 'pnpm';
  else if (await io.exists('yarn.lock')) pm = 'yarn';
  else if ((await io.exists('bun.lock')) || (await io.exists('bun.lockb'))) pm = 'bun';
  const scripts = (pkg.scripts ?? {}) as Record<string, string>;
  const deps = {
    ...((pkg.dependencies ?? {}) as object),
    ...((pkg.devDependencies ?? {}) as object),
  } as Record<string, string>;
  const has = (d: string) => d in deps;
  const run = (s: string) => `${pm} run ${s}`;
  const exec = (bin: string, args: string) =>
    pm === 'pnpm'
      ? `pnpm exec ${bin} ${args}`
      : pm === 'yarn'
        ? `yarn ${bin} ${args}`
        : pm === 'bun'
          ? `bunx ${bin} ${args}`
          : `npx --no-install ${bin} ${args}`;
  const script = (...names: string[]) =>
    names.find((n) => typeof scripts[n] === 'string' && scripts[n]!.trim() !== '');
  const cmds: ProjectCommand[] = [];
  const add = (task: Task, label: string, command: string, via: ProjectCommand['via']) =>
    cmds.push({ task, ecosystem: 'node', label, command, via });
  const fromScript = (task: Task, ...names: string[]) => {
    const s = script(...names);
    if (s) add(task, `${pm} run ${s}`, run(s), 'script');
    return !!s;
  };

  const biome = has('@biomejs/biome') || (await any(io, ['biome.json', 'biome.jsonc'])) !== null;
  const prettier =
    has('prettier') &&
    ((await any(io, [
      '.prettierrc',
      '.prettierrc.json',
      '.prettierrc.yaml',
      '.prettierrc.yml',
      '.prettierrc.js',
      '.prettierrc.cjs',
      '.prettierrc.mjs',
      'prettier.config.js',
      'prettier.config.mjs',
      'prettier.config.cjs',
      '.prettierrc.toml',
    ])) !== null ||
      'prettier' in pkg);
  const eslint =
    has('eslint') &&
    (await any(io, [
      'eslint.config.js',
      'eslint.config.mjs',
      'eslint.config.cjs',
      'eslint.config.ts',
      '.eslintrc',
      '.eslintrc.js',
      '.eslintrc.cjs',
      '.eslintrc.json',
      '.eslintrc.yml',
      '.eslintrc.yaml',
    ])) !== null;

  if (!fromScript('format', 'format', 'fmt', 'format:write', 'prettier:write')) {
    if (biome && has('@biomejs/biome'))
      add('format', 'biome format', exec('biome', 'format --write .'), 'tool');
    else if (prettier) add('format', 'prettier', exec('prettier', '--write .'), 'tool');
  }
  if (
    !fromScript(
      'format-check',
      'format:check',
      'fmt:check',
      'check:format',
      'prettier:check',
      'format-check',
    )
  ) {
    if (biome && has('@biomejs/biome'))
      add('format-check', 'biome format', exec('biome', 'format .'), 'tool');
    else if (prettier)
      add('format-check', 'prettier --check', exec('prettier', '--check .'), 'tool');
  }
  const lintScript = script('lint');
  if (lintScript) add('lint', `${pm} run lint`, run('lint'), 'script');
  else if (biome && has('@biomejs/biome'))
    add('lint', 'biome lint', exec('biome', 'lint .'), 'tool');
  else if (eslint) add('lint', 'eslint', exec('eslint', '.'), 'tool');
  if (!fromScript('lint-fix', 'lint:fix', 'lint-fix', 'fix', 'lint:write')) {
    const body = lintScript ? scripts[lintScript]! : '';
    // A plain `eslint ...` or `biome ...` lint script takes the fix flag directly.
    const extra = (s: string) => (pm === 'npm' ? ` -- ${s}` : ` ${s}`);
    if (/^\s*eslint\b/.test(body))
      add('lint-fix', `${pm} run lint --fix`, run('lint') + extra('--fix'), 'script');
    else if (/^\s*biome\s+(?:lint|check)\b/.test(body))
      add('lint-fix', `${pm} run lint --write`, run('lint') + extra('--write'), 'script');
    else if (biome && has('@biomejs/biome'))
      add('lint-fix', 'biome lint --write', exec('biome', 'lint --write .'), 'tool');
    else if (eslint) add('lint-fix', 'eslint --fix', exec('eslint', '. --fix'), 'tool');
  }
  if (
    !fromScript(
      'typecheck',
      'typecheck',
      'type-check',
      'types',
      'check-types',
      'check:types',
      'types:check',
      'tsc',
      'lint:types',
    )
  ) {
    if (has('typescript') && (await io.exists('tsconfig.json')))
      add('typecheck', 'tsc --noEmit', exec('tsc', '--noEmit'), 'tool');
  }
  const test = script('test');
  if (test && !/no test specified/.test(scripts.test ?? ''))
    add('test', `${pm} test`, pm === 'npm' ? 'npm test' : `${pm} test`, 'script');
  fromScript('build', 'build');
  add('install', `${pm} install`, `${pm} install`, 'tool');
  return { pm, cmds };
}

async function python(io: FileProbe, platform: string): Promise<ProjectCommand[] | null> {
  const markers = await any(io, [
    'pyproject.toml',
    'setup.py',
    'setup.cfg',
    'requirements.txt',
    'Pipfile',
  ]);
  if (!markers) return null;
  const pyproject = await readText(io, 'pyproject.toml');
  const text = [
    pyproject,
    await readText(io, 'setup.cfg'),
    await readText(io, 'requirements.txt'),
    await readText(io, 'requirements-dev.txt'),
    await readText(io, 'dev-requirements.txt'),
    await readText(io, 'requirements/dev.txt'),
    await readText(io, 'Pipfile'),
  ].join('\n');
  const mentions = (name: string) =>
    new RegExp(`(?:^|[\\s"'\\[,])${name}(?:[\\s"'<>=!~;\\[,\\]]|$)`, 'm').test(text);
  let prefix = '';
  if (await io.exists('uv.lock')) prefix = 'uv run ';
  else if ((await io.exists('poetry.lock')) || /\[tool\.poetry\]/.test(pyproject))
    prefix = 'poetry run ';
  else if (await io.exists('pdm.lock')) prefix = 'pdm run ';
  else if (await io.exists('Pipfile')) prefix = 'pipenv run ';
  else if (await io.exists('.venv/bin')) prefix = '.venv/bin/';
  else if (await io.exists('.venv/Scripts')) prefix = '.venv/Scripts/';
  const py = platform === 'win32' ? 'python' : 'python3';
  const mod = (m: string, args: string) =>
    prefix && !prefix.startsWith('.venv')
      ? `${prefix}${m} ${args}`
      : prefix
        ? `${prefix}${m} ${args}`
        : `${py} -m ${m} ${args}`;
  const cmds: ProjectCommand[] = [];
  const add = (task: Task, label: string, command: string) =>
    cmds.push({ task, ecosystem: 'python', label, command: command.trim(), via: 'tool' });
  const ruff =
    mentions('ruff') ||
    (await any(io, ['ruff.toml', '.ruff.toml'])) !== null ||
    /\[tool\.ruff/.test(pyproject);
  if (ruff) {
    add('format', 'ruff format', mod('ruff', 'format .'));
    add('format-check', 'ruff format --check', mod('ruff', 'format --check .'));
    add('lint', 'ruff check', mod('ruff', 'check .'));
    add('lint-fix', 'ruff check --fix', mod('ruff', 'check --fix .'));
  } else {
    if (mentions('black') || /\[tool\.black\]/.test(pyproject)) {
      add('format', 'black', mod('black', '.'));
      add('format-check', 'black --check', mod('black', '--check .'));
    }
    if (mentions('flake8') || (await io.exists('.flake8')))
      add('lint', 'flake8', mod('flake8', '.'));
  }
  const mypyConfigured =
    /\[tool\.mypy\]/.test(pyproject) || (await io.exists('mypy.ini')) || /\[mypy\]/.test(text);
  if (mypyConfigured || mentions('mypy')) {
    const files = /^\s*files\s*=/m.test(text) ? '' : (await io.exists('src')) ? 'src' : '.';
    add('typecheck', 'mypy', mod('mypy', files));
  } else if ((await io.exists('pyrightconfig.json')) || /\[tool\.pyright\]/.test(pyproject)) {
    add('typecheck', 'pyright', `${prefix.startsWith('.venv') || !prefix ? '' : prefix}pyright`);
  }
  const pytest =
    mentions('pytest') ||
    /\[tool\.pytest/.test(pyproject) ||
    (await any(io, ['pytest.ini', 'conftest.py', 'tests/conftest.py'])) !== null;
  if (pytest) add('test', 'pytest', mod('pytest', '-q'));
  else if ((await io.exists('tests')) || (await io.exists('test')))
    add(
      'test',
      'unittest',
      `${prefix.startsWith('.venv') ? `${prefix}python` : py} -m unittest discover`,
    );
  if (prefix === 'uv run ') add('install', 'uv sync', 'uv sync');
  else if (prefix === 'poetry run ') add('install', 'poetry install', 'poetry install');
  else if (await io.exists('requirements.txt'))
    add('install', 'pip install', `${py} -m pip install -r requirements.txt`);
  return cmds;
}

async function rust(io: FileProbe): Promise<ProjectCommand[] | null> {
  if (!(await io.exists('Cargo.toml'))) return null;
  const c = (task: Task, label: string, command: string): ProjectCommand => ({
    task,
    ecosystem: 'rust',
    label,
    command,
    via: 'tool',
  });
  return [
    c('format', 'cargo fmt', 'cargo fmt'),
    c('format-check', 'cargo fmt --check', 'cargo fmt --check'),
    c('lint', 'cargo clippy', 'cargo clippy --all-targets'),
    c(
      'lint-fix',
      'cargo clippy --fix',
      'cargo clippy --fix --allow-dirty --allow-staged --all-targets',
    ),
    c('test', 'cargo test', 'cargo test'),
    c('build', 'cargo build', 'cargo build'),
  ];
}

async function go(io: FileProbe): Promise<ProjectCommand[] | null> {
  if (!(await io.exists('go.mod'))) return null;
  const c = (
    task: Task,
    label: string,
    command: string,
    extra: Partial<ProjectCommand> = {},
  ): ProjectCommand => ({ task, ecosystem: 'go', label, command, via: 'tool', ...extra });
  const out = [
    c('format', 'go fmt', 'go fmt ./...'),
    c('format-check', 'gofmt -l', 'gofmt -l .', {
      failWhenOutput: { ignore: '^(?:vendor|testdata)/' },
    }),
    c('lint', 'go vet', 'go vet ./...'),
    c('test', 'go test', 'go test ./...'),
    c('build', 'go build', 'go build ./...'),
  ];
  if (await any(io, ['.golangci.yml', '.golangci.yaml', '.golangci.toml', '.golangci.json'])) {
    out.push(c('lint', 'golangci-lint', 'golangci-lint run'));
    out.push(c('lint-fix', 'golangci-lint --fix', 'golangci-lint run --fix'));
  }
  return out;
}

async function deno(io: FileProbe): Promise<ProjectCommand[] | null> {
  if (!(await any(io, ['deno.json', 'deno.jsonc'])) || (await io.exists('package.json')))
    return null;
  const c = (task: Task, label: string, command: string): ProjectCommand => ({
    task,
    ecosystem: 'deno',
    label,
    command,
    via: 'tool',
  });
  return [
    c('format', 'deno fmt', 'deno fmt'),
    c('format-check', 'deno fmt --check', 'deno fmt --check'),
    c('lint', 'deno lint', 'deno lint'),
    c('test', 'deno test', 'deno test'),
  ];
}

async function jvm(io: FileProbe): Promise<ProjectCommand[] | null> {
  const c = (eco: string, task: Task, label: string, command: string): ProjectCommand => ({
    task,
    ecosystem: eco,
    label,
    command,
    via: 'tool',
  });
  if (await io.exists('pom.xml')) {
    const mvn = (await io.exists('mvnw')) ? './mvnw' : 'mvn';
    const pom = await readText(io, 'pom.xml');
    const out = [
      c('maven', 'test', 'mvn test', `${mvn} -q -B test`),
      c('maven', 'build', 'mvn package', `${mvn} -q -B -DskipTests package`),
    ];
    if (/spotless-maven-plugin/.test(pom)) {
      out.push(c('maven', 'format', 'spotless:apply', `${mvn} -q -B spotless:apply`));
      out.push(c('maven', 'format-check', 'spotless:check', `${mvn} -q -B spotless:check`));
    }
    return out;
  }
  const build = await any(io, ['build.gradle.kts', 'build.gradle']);
  if (build) {
    const g = (await io.exists('gradlew')) ? './gradlew' : 'gradle';
    const text = await readText(io, build);
    const out = [
      c('gradle', 'test', 'gradle test', `${g} test`),
      c('gradle', 'build', 'gradle assemble', `${g} assemble`),
    ];
    if (/spotless/.test(text)) {
      out.push(c('gradle', 'format', 'spotlessApply', `${g} spotlessApply`));
      out.push(c('gradle', 'format-check', 'spotlessCheck', `${g} spotlessCheck`));
    }
    return out;
  }
  return null;
}

async function dotnet(io: FileProbe): Promise<ProjectCommand[] | null> {
  const root = await io.list('.').catch(() => []);
  if (!root.some((e) => /\.(?:sln|slnx|csproj|fsproj|vbproj)$/.test(e.name))) return null;
  const c = (task: Task, label: string, command: string): ProjectCommand => ({
    task,
    ecosystem: 'dotnet',
    label,
    command,
    via: 'tool',
  });
  return [
    c('format', 'dotnet format', 'dotnet format'),
    c('format-check', 'dotnet format --verify-no-changes', 'dotnet format --verify-no-changes'),
    c('build', 'dotnet build', 'dotnet build'),
    c('test', 'dotnet test', 'dotnet test'),
  ];
}

async function ruby(io: FileProbe): Promise<ProjectCommand[] | null> {
  if (!(await io.exists('Gemfile'))) return null;
  const gems = `${await readText(io, 'Gemfile')}\n${await readText(io, 'Gemfile.lock')}`;
  const c = (task: Task, label: string, command: string): ProjectCommand => ({
    task,
    ecosystem: 'ruby',
    label,
    command,
    via: 'tool',
  });
  const out: ProjectCommand[] = [];
  if (/\brubocop\b/.test(gems)) {
    out.push(c('lint', 'rubocop', 'bundle exec rubocop'));
    out.push(c('lint-fix', 'rubocop -a', 'bundle exec rubocop -a'));
  }
  if ((await io.exists('spec')) && /\brspec\b/.test(gems))
    out.push(c('test', 'rspec', 'bundle exec rspec'));
  else if (await io.exists('test')) out.push(c('test', 'rake test', 'bundle exec rake test'));
  out.push(c('install', 'bundle install', 'bundle install'));
  return out;
}

async function php(io: FileProbe): Promise<ProjectCommand[] | null> {
  const composer = await readJson(io, 'composer.json');
  if (!composer) return null;
  const scripts = (composer.scripts ?? {}) as Record<string, unknown>;
  const c = (
    task: Task,
    label: string,
    command: string,
    via: ProjectCommand['via'] = 'tool',
  ): ProjectCommand => ({ task, ecosystem: 'php', label, command, via });
  const out: ProjectCommand[] = [];
  if ('test' in scripts) out.push(c('test', 'composer test', 'composer test', 'script'));
  else if (await any(io, ['phpunit.xml', 'phpunit.xml.dist']))
    out.push(c('test', 'phpunit', 'vendor/bin/phpunit'));
  if (await any(io, ['phpstan.neon', 'phpstan.neon.dist']))
    out.push(c('lint', 'phpstan', 'vendor/bin/phpstan analyse'));
  if (await any(io, ['.php-cs-fixer.php', '.php-cs-fixer.dist.php'])) {
    out.push(c('format', 'php-cs-fixer', 'vendor/bin/php-cs-fixer fix'));
    out.push(
      c('format-check', 'php-cs-fixer --dry-run', 'vendor/bin/php-cs-fixer fix --dry-run --diff'),
    );
  }
  out.push(c('install', 'composer install', 'composer install'));
  return out;
}

const RUNNER_TASKS: Record<string, Task> = {
  test: 'test',
  tests: 'test',
  lint: 'lint',
  fmt: 'format',
  format: 'format',
  typecheck: 'typecheck',
  'type-check': 'typecheck',
  build: 'build',
};

/** Targets of a Makefile or justfile that match a task name. */
export function runnerTargets(text: string, kind: 'make' | 'just'): string[] {
  const re =
    kind === 'make'
      ? /^([A-Za-z0-9][\w.-]*)\s*:(?!=)/gm
      : /^@?([A-Za-z0-9][\w-]*)(?:\s+[^:\n]*)?:(?!=)/gm;
  return [...new Set([...text.matchAll(re)].map((m) => m[1]!))];
}

async function runners(io: FileProbe): Promise<ProjectCommand[]> {
  const out: ProjectCommand[] = [];
  for (const [file, kind] of [
    ['Makefile', 'make'],
    ['makefile', 'make'],
    ['justfile', 'just'],
    ['Justfile', 'just'],
  ] as const) {
    if (!(await io.exists(file))) continue;
    const targets = runnerTargets(await readText(io, file), kind);
    for (const t of targets) {
      const task = RUNNER_TASKS[t];
      if (task)
        out.push({
          task,
          ecosystem: kind,
          label: `${kind} ${t}`,
          command: `${kind} ${t}`,
          via: 'runner',
        });
    }
    break;
  }
  return out;
}

/** Everything the project knows how to do, per task, in the order a check should run them. */
export async function detectProject(io: FileProbe, platform = 'linux'): Promise<ProjectInfo> {
  const ecosystems: string[] = [];
  const commands: ProjectCommand[] = [];
  let packageManager: string | null = null;
  const js = await node(io);
  if (js) {
    ecosystems.push('node');
    packageManager = js.pm;
    commands.push(...js.cmds);
  }
  for (const [name, found] of [
    ['deno', await deno(io)],
    ['python', await python(io, platform)],
    ['rust', await rust(io)],
    ['go', await go(io)],
    ['jvm', await jvm(io)],
    ['dotnet', await dotnet(io)],
    ['ruby', await ruby(io)],
    ['php', await php(io)],
  ] as const) {
    if (!found) continue;
    ecosystems.push(name);
    commands.push(...found);
  }
  // A task runner fills only the tasks nothing else covers.
  const covered = new Set(commands.map((c) => c.task));
  for (const r of await runners(io)) {
    if (covered.has(r.task)) continue;
    commands.push(r);
    if (!ecosystems.includes(r.ecosystem)) ecosystems.push(r.ecosystem);
  }
  return { ecosystems, packageManager, commands };
}

export function commandsFor(info: ProjectInfo, task: Task): ProjectCommand[] {
  return info.commands.filter((c) => c.task === task);
}

/** Output that means the tool is not installed (as opposed to finding problems). */
export function looksMissing(output: string, exitCode: number): boolean {
  if (exitCode === 0) return false;
  // 127 is the shell's own "command not found" exit code.
  if (exitCode === 127) return true;
  return /: not found\s*$|command not found|is not recognized as an internal or external command|no such (?:command|subcommand)|not found in PATH|ENOENT|could not determine executable to run|Cannot find module ['"][^'"]*(?:biome|eslint|prettier|typescript|vitest|jest)|No module named (?:pytest|ruff|mypy|black|flake8)|error: no such command: `\w+`|executable file not found/i.test(
    output,
  );
}
