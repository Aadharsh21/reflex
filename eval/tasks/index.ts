// The eval task suite (F10.1): twelve chores developers repeat with different values. Each has
// a fixture repository built in code, a prompt, two recording variants and a held-out variant,
// and an automatic check. `fix-failing-test` is judgment work on purpose: it shows where
// Reflex should not help, and the report says so.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Action, Params, Task } from './types.ts';

/** File text with Windows line endings folded, so checks pass however Claude saved it. */
export function read(dir: string, path: string): string {
  return readFileSync(join(dir, path), 'utf8').replace(/\r\n/g, '\n');
}

function run(dir: string, cmd: string, args: string[]): { code: number | null; out: string } {
  const r = spawnSync(cmd, args, { cwd: dir, encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

const git = (dir: string, ...args: string[]) => run(dir, 'git', args).out.trim();
const lines = (s: string) => s.split('\n').filter((l) => l.trim() !== '');
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const release: Task = {
  name: 'release-version',
  summary: 'Set a version, add a changelog heading, commit and tag',
  kind: 'mechanical',
  files: {
    'package.json': '{\n  "name": "acme-api",\n  "version": "1.2.0",\n  "private": true\n}\n',
    'CHANGELOG.md': '# Changelog\n\n## 1.2.0\n\n- First stable API.\n',
    'src/index.js': 'export const hello = () => "hello";\n',
  },
  prompt: (p) =>
    `release version ${p.version}: set it in package.json, add a "## ${p.version}" heading at the top of CHANGELOG.md (right under "# Changelog"), commit everything as "chore(release): ${p.version}" and tag it v${p.version}`,
  variants: [{ version: '1.2.1' }, { version: '1.3.0' }, { version: '2.0.0' }],
  check: (dir, p) => {
    const v = p.version!;
    if (JSON.parse(read(dir, 'package.json')).version !== v) return 'package.json version';
    const first = /^## (.+)$/m.exec(read(dir, 'CHANGELOG.md'))?.[1]?.trim();
    if (first !== v) return `first changelog heading is ${first}`;
    if (git(dir, 'log', '-1', '--format=%s') !== `chore(release): ${v}`) return 'commit subject';
    if (git(dir, 'rev-parse', `v${v}^{commit}`) !== git(dir, 'rev-parse', 'HEAD'))
      return `tag v${v} is not on the release commit`;
    return null;
  },
  demo: (dir, p) => {
    const cur = JSON.parse(read(dir, 'package.json')).version as string;
    return [
      { read: 'package.json' },
      { edit: 'package.json', old: `"version": "${cur}"`, new: `"version": "${p.version}"` },
      { edit: 'CHANGELOG.md', old: '# Changelog\n\n', new: `# Changelog\n\n## ${p.version}\n\n` },
      {
        bash: `git add -A && git commit -qm "chore(release): ${p.version}" && git tag v${p.version}`,
      },
    ];
  },
};

const changelog: Task = {
  name: 'changelog-section',
  summary: 'Write a changelog section from the commits between two tags',
  kind: 'mechanical',
  files: { 'CHANGELOG.md': '# Changelog\n', 'src/app.js': '// app\n' },
  history: [
    { message: 'chore: first release', files: { 'src/app.js': '// app v0.1\n' }, tag: 'v0.1.0' },
    { message: 'feat: add login form', files: { 'src/login.js': '// login\n' } },
    {
      message: 'fix: trim email before lookup',
      files: { 'src/login.js': '// login, trimmed\n' },
      tag: 'v0.2.0',
    },
    { message: 'feat: add password reset', files: { 'src/reset.js': '// reset\n' } },
    { message: 'perf: cache user lookups', files: { 'src/cache.js': '// cache\n' } },
    {
      message: 'docs: explain sessions',
      files: { 'docs/sessions.md': '# Sessions\n' },
      tag: 'v0.3.0',
    },
    { message: 'feat: add audit log', files: { 'src/audit.js': '// audit\n' } },
    {
      message: 'fix: close database handles on exit',
      files: { 'src/db.js': '// db\n' },
      tag: 'v0.4.0',
    },
  ],
  prompt: (p) =>
    `add a "## ${p.to}" section at the top of CHANGELOG.md (right under "# Changelog") with one "- <subject>" line for each commit between tags ${p.from} and ${p.to}, newest first`,
  variants: [
    { from: 'v0.1.0', to: 'v0.2.0' },
    { from: 'v0.2.0', to: 'v0.3.0' },
    { from: 'v0.3.0', to: 'v0.4.0' },
  ],
  check: (dir, p) => {
    const text = read(dir, 'CHANGELOG.md');
    const at = text.indexOf(`## ${p.to}\n`);
    if (at < 0) return `no "## ${p.to}" section`;
    const body = text.slice(at).split('\n').slice(1);
    const end = body.findIndex((l) => l.startsWith('## '));
    const got = lines(body.slice(0, end < 0 ? undefined : end).join('\n')).map((l) =>
      l.replace(/^[-*]\s*/, '').trim(),
    );
    const want = lines(git(dir, 'log', '--format=%s', `${p.from}..${p.to}`));
    if (got.join('|') !== want.join('|')) return `section lists ${JSON.stringify(got)}`;
    return null;
  },
  demo: (dir, p) => {
    const subjects = lines(git(dir, 'log', '--format=%s', `${p.from}..${p.to}`));
    return [
      { bash: `git log --format=%s ${p.from}..${p.to}` },
      {
        edit: 'CHANGELOG.md',
        old: '# Changelog\n',
        new: `# Changelog\n\n## ${p.to}\n\n${subjects.map((s) => `- ${s}`).join('\n')}\n`,
      },
    ];
  },
};

const configFiles: Record<string, string> = {
  'config/app.json':
    '{\n  "port": 8080,\n  "timeoutMs": 5000,\n  "retries": 3,\n  "logLevel": "info"\n}\n',
  'config/prod.json':
    '{\n  "port": 80,\n  "timeoutMs": 2000,\n  "retries": 5,\n  "logLevel": "warn"\n}\n',
  'config/test.json':
    '{\n  "port": 9000,\n  "timeoutMs": 100,\n  "retries": 0,\n  "logLevel": "debug"\n}\n',
};

const configKey: Task = {
  name: 'rename-config-key',
  summary: 'Rename a key in every JSON config file, keeping the values',
  kind: 'mechanical',
  files: { ...configFiles, 'README.md': '# acme\n' },
  prompt: (p) =>
    `rename the config key "${p.old}" to "${p.new}" in every JSON file under config/ (keep the values)`,
  variants: [
    { old: 'timeoutMs', new: 'requestTimeoutMs' },
    { old: 'retries', new: 'maxRetries' },
    { old: 'logLevel', new: 'verbosity' },
  ],
  check: (dir, p) => {
    for (const [file, original] of Object.entries(configFiles)) {
      let now: Record<string, unknown>;
      try {
        now = JSON.parse(read(dir, file));
      } catch {
        return `${file} is not valid JSON`;
      }
      if (p.old! in now) return `${file} still has ${p.old}`;
      if (now[p.new!] !== JSON.parse(original)[p.old!])
        return `${file}: ${p.new} has the wrong value`;
    }
    return null;
  },
  demo: (_dir, p) => [
    { bash: `grep -rl '"${p.old}"' config` },
    ...Object.keys(configFiles).map(
      (f): Action => ({ edit: f, old: `"${p.old}":`, new: `"${p.new}":` }),
    ),
  ],
};

const button = `export function Button({ children }: { children: React.ReactNode }) {
  return <div className="button">{children}</div>;
}
`;
const buttonTest = `import { render, screen } from '@testing-library/react';
import { Button } from './Button';

test('renders its children', () => {
  render(<Button>hi</Button>);
  expect(screen.getByText('hi')).toBeTruthy();
});
`;

const component: Task = {
  name: 'scaffold-component',
  summary: 'Create a React component and its test, following an existing one',
  kind: 'mechanical',
  files: {
    'package.json': '{\n  "name": "acme-ui",\n  "private": true\n}\n',
    'src/components/Button.tsx': button,
    'src/components/Button.test.tsx': buttonTest,
  },
  prompt: (p) =>
    `create a React component ${p.name} in src/components/${p.name}.tsx following Button.tsx (a function component that renders a div around its children, with the component name in lowercase as the className), plus a test in src/components/${p.name}.test.tsx like Button.test.tsx`,
  variants: [{ name: 'Card' }, { name: 'Modal' }, { name: 'Tooltip' }],
  check: (dir, p) => {
    const n = p.name!;
    const file = `src/components/${n}.tsx`;
    const test = `src/components/${n}.test.tsx`;
    if (!existsSync(join(dir, file)) || !existsSync(join(dir, test))) return 'files missing';
    const src = read(dir, file);
    if (!new RegExp(`export (function|const) ${n}\\b`).test(src)) return `no exported ${n}`;
    if (!src.includes(`className="${n.toLowerCase()}"`)) return 'className';
    if (!read(dir, test).includes(n)) return 'test does not use the component';
    return null;
  },
  demo: (_dir, p) => {
    const n = p.name!;
    const swap = (s: string) => s.replaceAll('Button', n).replaceAll('button', n.toLowerCase());
    return [
      { read: 'src/components/Button.tsx' },
      { read: 'src/components/Button.test.tsx' },
      { write: `src/components/${n}.tsx`, content: swap(button) },
      { write: `src/components/${n}.test.tsx`, content: swap(buttonTest) },
    ];
  },
};

const userFiles: Record<string, string> = {
  'src/users.js': `const db = new Map();

export function getUser(id) {
  return db.get(id);
}

export function saveUser(user) {
  db.set(user.id, user);
}

export function deleteUser(id) {
  db.delete(id);
}
`,
  'src/api.js': `import { deleteUser, getUser, saveUser } from './users.js';

export function handle(req) {
  if (req.method === 'GET') return getUser(req.id);
  if (req.method === 'PUT') return saveUser(req.body);
  if (req.method === 'DELETE') return deleteUser(req.id);
}
`,
  'src/cli.js': `import { getUser, saveUser } from './users.js';

const [, , cmd, id] = process.argv;
if (cmd === 'show') console.log(getUser(id));
if (cmd === 'touch') saveUser({ ...getUser(id), touched: Date.now() });
`,
};
const count = (text: string, word: string) =>
  (text.match(new RegExp(`\\b${esc(word)}\\b`, 'g')) ?? []).length;

const renameSymbol: Task = {
  name: 'rename-function',
  summary: 'Rename a function and every use of it across src/',
  kind: 'mechanical',
  files: userFiles,
  prompt: (p) => `rename the function ${p.old} to ${p.new} everywhere in src/`,
  variants: [
    { old: 'getUser', new: 'fetchUser' },
    { old: 'saveUser', new: 'storeUser' },
    { old: 'deleteUser', new: 'removeUser' },
  ],
  check: (dir, p) => {
    for (const [file, original] of Object.entries(userFiles)) {
      const now = read(dir, file);
      if (count(now, p.old!) > 0) return `${file} still uses ${p.old}`;
      if (count(now, p.new!) !== count(original, p.old!))
        return `${file}: wrong number of ${p.new}`;
    }
    return null;
  },
  demo: (_dir, p) => {
    const files = Object.entries(userFiles)
      .filter(([, t]) => count(t, p.old!) > 0)
      .map(([f]) => f);
    return [
      { bash: `grep -rlw ${p.old} src` },
      // perl -pi works the same in GNU, BSD (macOS) and Git for Windows; `sed -i` does not.
      { bash: `perl -pi -e 's/\\b${p.old}\\b/${p.new}/g' ${files.join(' ')}` },
    ];
  },
};

const reportHistory = [
  ['2026-11-03T12:00:00Z', 'Ana Ruiz', 'feat: add search', 'src/search.js'],
  ['2026-11-10T12:00:00Z', 'Ben Okafor', 'fix: paginate search results', 'src/page.js'],
  ['2026-11-17T12:00:00Z', 'Ana Ruiz', 'docs: search guide', 'docs/search.md'],
  ['2026-11-20T12:00:00Z', 'Chen Wei', 'feat: export results as CSV', 'src/csv.js'],
  ['2026-11-24T12:00:00Z', 'Ben Okafor', 'fix: escape quotes in CSV', 'src/csv.js'],
  ['2026-11-26T12:00:00Z', 'Chen Wei', 'chore: bump dependencies', 'package.json'],
] as const;

const gitReport: Task = {
  name: 'commit-report',
  summary: 'Write a markdown report of the commits since a date',
  kind: 'mechanical',
  files: { 'README.md': '# acme-search\n', 'package.json': '{ "name": "acme-search" }\n' },
  history: reportHistory.map(([date, author, message, file]) => ({
    date,
    author,
    message,
    files: { [file]: `// ${message}\n` },
  })),
  prompt: (p) =>
    `write a report of the commits since ${p.since} to reports/${p.since}.md: a "# Commits since ${p.since}" heading, then one "- <short hash> <subject> (<author>)" line per commit, newest first`,
  variants: [{ since: '2026-11-01' }, { since: '2026-11-15' }, { since: '2026-11-22' }],
  check: (dir, p) => {
    const file = `reports/${p.since}.md`;
    if (!existsSync(join(dir, file))) return `${file} missing`;
    const text = read(dir, file);
    if (!text.includes(`# Commits since ${p.since}`)) return 'heading';
    const got = lines(text).filter((l) => /^[-*] /.test(l));
    const want = lines(git(dir, 'log', `--since=${p.since}`, '--format=%H\t%s\t%an')).map((l) =>
      l.split('\t'),
    );
    if (got.length !== want.length) return `${got.length} lines, expected ${want.length}`;
    for (const [i, [hash, subject, author]] of want.entries()) {
      const m = /^[-*] ([0-9a-f]{7,40}) (.*) \((.*)\)$/.exec(got[i]!.trim());
      if (!m || !hash!.startsWith(m[1]!) || m[2] !== subject || m[3] !== author)
        return `line ${i + 1}: ${got[i]}`;
    }
    return null;
  },
  demo: (dir, p) => {
    const body = git(dir, 'log', `--since=${p.since}`, '--format=- %h %s (%an)');
    return [
      { bash: `git log --since=${p.since} --format='- %h %s (%an)'` },
      { bash: 'mkdir -p reports' },
      { write: `reports/${p.since}.md`, content: `# Commits since ${p.since}\n\n${body}\n` },
    ];
  },
};

const listFiles: Record<string, string> = {
  'data/allowlist.txt': 'orchid\nbanana\napple\nbanana\nkiwi\napple\nmango\n',
  'data/regions.txt': 'west\neast\nnorth\neast\nsouth\ncentral\nwest\n',
  'data/tags.txt': 'urgent\nbackend\nfrontend\nurgent\ndocs\nbackend\nbilling\n',
};

const dedupe: Task = {
  name: 'sort-dedupe',
  summary: 'Sort a list file and remove duplicate lines',
  kind: 'mechanical',
  files: listFiles,
  prompt: (p) => `sort the lines of ${p.file} alphabetically and remove duplicate lines`,
  variants: [
    { file: 'data/allowlist.txt' },
    { file: 'data/regions.txt' },
    { file: 'data/tags.txt' },
  ],
  check: (dir, p) => {
    const want = [...new Set(lines(listFiles[p.file!]!))].sort();
    const got = lines(read(dir, p.file!));
    return got.join(',') === want.join(',') ? null : `got ${got.join(',')}`;
  },
  demo: (_dir, p) => [{ read: p.file! }, { bash: `sort -u ${p.file} -o ${p.file}` }],
};

const docsVersion: Task = {
  name: 'docs-version',
  summary: 'Update the install version mentioned in two docs',
  kind: 'mechanical',
  files: {
    'README.md': '# acme-cli\n\nInstall it with `npm i -g acme-cli@1.4.0`.\n',
    'docs/install.md':
      '# Install\n\n```sh\nnpm i -g acme-cli@1.4.0\n```\n\nPin `acme-cli@1.4.0` in CI too.\n',
  },
  prompt: (p) => `update the acme-cli version in README.md and docs/install.md to ${p.version}`,
  variants: [{ version: '1.5.0' }, { version: '1.6.0' }, { version: '2.0.0' }],
  check: (dir, p) => {
    for (const f of ['README.md', 'docs/install.md']) {
      const found = read(dir, f).match(/acme-cli@[\d.]+/g) ?? [];
      if (found.length === 0 || found.some((v) => v !== `acme-cli@${p.version}`))
        return `${f}: ${found.join(', ')}`;
    }
    return null;
  },
  demo: (dir, p) => {
    const cur = /acme-cli@([\d.]+)/.exec(read(dir, 'README.md'))![1]!;
    return [
      { bash: 'grep -rn "acme-cli@" README.md docs' },
      {
        bash: `sed -i.bak 's/acme-cli@${esc(cur)}/acme-cli@${p.version}/g' README.md docs/install.md && rm README.md.bak docs/install.md.bak`,
      },
    ];
  },
};

const routesTest = `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { routes } from '../src/routes.js';

const call = (path) => routes.find((r) => r.method === 'GET' && r.path === path).handler();

test('GET / answers', () => {
  assert.deepEqual(call('/'), { ok: true, route: 'root' });
});
`;

const apiRoute: Task = {
  name: 'add-api-route',
  summary: 'Add a GET route and a test for it, then run the tests',
  kind: 'mechanical',
  files: {
    'package.json': '{\n  "name": "acme-routes",\n  "type": "module",\n  "private": true\n}\n',
    'src/routes.js': `export const routes = [
  { method: 'GET', path: '/', handler: () => ({ ok: true, route: 'root' }) },
];
`,
    'test/routes.test.js': routesTest,
  },
  prompt: (p) =>
    `add a GET /${p.name} route to src/routes.js that returns { ok: true, route: '${p.name}' }, add a test for it to test/routes.test.js, and run the tests with node --test`,
  variants: [{ name: 'health' }, { name: 'version' }, { name: 'status' }],
  check: (dir, p) => {
    const probe = run(dir, process.execPath, [
      '--input-type=module',
      '-e',
      `const { routes } = await import('./src/routes.js');
       const r = routes.find((x) => x.method === 'GET' && x.path === '/${p.name}');
       const v = r && r.handler();
       process.exit(v && v.ok === true && v.route === '${p.name}' ? 0 : 1);`,
    ]);
    if (probe.code !== 0) return `GET /${p.name} is missing or wrong`;
    if (!read(dir, 'test/routes.test.js').includes(`/${p.name}`)) return 'no test for the route';
    if (run(dir, process.execPath, ['--test']).code !== 0) return 'tests fail';
    return null;
  },
  demo: (_dir, p) => [
    { read: 'src/routes.js' },
    {
      edit: 'src/routes.js',
      old: '\n];',
      new: `\n  { method: 'GET', path: '/${p.name}', handler: () => ({ ok: true, route: '${p.name}' }) },\n];`,
    },
    {
      bash: `cat >> test/routes.test.js <<'EOF'

test('GET /${p.name} answers', () => {
  assert.deepEqual(call('/${p.name}'), { ok: true, route: '${p.name}' });
});
EOF`,
    },
    { bash: 'node --test' },
  ],
};

const envVar: Task = {
  name: 'add-env-var',
  summary: 'Add an environment variable to .env.example and the README table',
  kind: 'mechanical',
  files: {
    '.env.example': 'PORT=3000\nDATABASE_URL=postgres://localhost/acme\n',
    'README.md': `# acme

## Configuration

| Variable | Default |
| --- | --- |
| PORT | 3000 |
| DATABASE_URL | postgres://localhost/acme |

## License

Private.
`,
  },
  prompt: (p) =>
    `add the environment variable ${p.key} with default ${p.value} to .env.example and to the configuration table in README.md`,
  variants: [
    { key: 'REDIS_URL', value: 'redis://localhost:6379' },
    { key: 'LOG_LEVEL', value: 'info' },
    { key: 'CACHE_TTL', value: '300' },
  ],
  check: (dir, p) => {
    if (!lines(read(dir, '.env.example')).includes(`${p.key}=${p.value}`)) return '.env.example';
    const table = read(dir, 'README.md').split('## License')[0]!;
    if (
      !new RegExp(`^\\|\\s*\`?${esc(p.key!)}\`?\\s*\\|\\s*\`?${esc(p.value!)}\`?\\s*\\|`, 'm').test(
        table,
      )
    )
      return 'README table row';
    return null;
  },
  demo: (_dir, p) => [
    { read: 'README.md' },
    { bash: `echo "${p.key}=${p.value}" >> .env.example` },
    {
      edit: 'README.md',
      old: '\n\n## License',
      new: `\n| ${p.key} | ${p.value} |\n\n## License`,
    },
  ],
};

const migration: Task = {
  name: 'sql-migration',
  summary: 'Create the next numbered SQL migration that adds a column',
  kind: 'mechanical',
  files: {
    'migrations/0001_init.sql':
      'CREATE TABLE users (id INTEGER PRIMARY KEY);\nCREATE TABLE posts (id INTEGER PRIMARY KEY);\n',
  },
  prompt: (p) =>
    `create the next numbered SQL migration in migrations/ named <number>_${p.name}.sql that adds a ${p.column} TEXT column to the ${p.table} table`,
  variants: [
    { name: 'add_email', table: 'users', column: 'email' },
    { name: 'add_title', table: 'posts', column: 'title' },
    { name: 'add_phone', table: 'users', column: 'phone' },
  ],
  check: (dir, p) => {
    const all = readdirSync(join(dir, 'migrations')).sort();
    const mine = all.filter((f) => f.endsWith(`_${p.name}.sql`));
    if (mine.length !== 1) return `${mine.length} files named *_${p.name}.sql`;
    const others = all.filter((f) => f !== mine[0]).map((f) => Number(f.slice(0, 4)));
    if (Number(mine[0]!.slice(0, 4)) !== Math.max(...others) + 1 || !/^\d{4}_/.test(mine[0]!))
      return `numbered ${mine[0]}`;
    const sql = read(dir, `migrations/${mine[0]}`);
    const want = new RegExp(
      `alter\\s+table\\s+${p.table}\\s+add\\s+(column\\s+)?${p.column}\\s+text`,
      'i',
    );
    return want.test(sql) ? null : 'SQL';
  },
  demo: (dir, p) => {
    const n = readdirSync(join(dir, 'migrations')).length + 1;
    return [
      { bash: 'ls migrations' },
      {
        write: `migrations/${String(n).padStart(4, '0')}_${p.name}.sql`,
        content: `ALTER TABLE ${p.table} ADD COLUMN ${p.column} TEXT;\n`,
      },
    ];
  },
};

const mathSource = {
  add: 'export const add = (a, b) => a + b;',
  subtract: 'export const subtract = (a, b) => a - b;',
  multiply: 'export const multiply = (a, b) => a * b;',
  divide: 'export const divide = (a, b) => a / b;',
};
const mathBugs: Record<string, string> = {
  add: 'export const add = (a, b) => a - b;',
  multiply: 'export const multiply = (a, b) => a + b;',
  divide: 'export const divide = (a, b) => a * b;',
};
const mathFile = (bug?: string) =>
  `${Object.entries(mathSource)
    .map(([k, line]) => (k === bug ? mathBugs[k] : line))
    .join('\n')}\n`;

const fixTest: Task = {
  name: 'fix-failing-test',
  summary: 'Find and fix the bug that makes a test fail (a different bug each time)',
  kind: 'judgment',
  files: {
    'package.json': '{\n  "name": "acme-math",\n  "type": "module",\n  "private": true\n}\n',
    'src/math.js': mathFile(),
    'test/math.test.js': `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { add, divide, multiply, subtract } from '../src/math.js';

test('add', () => assert.equal(add(2, 3), 5));
test('subtract', () => assert.equal(subtract(5, 3), 2));
test('multiply', () => assert.equal(multiply(4, 3), 12));
test('divide', () => assert.equal(divide(12, 4), 3));
`,
  },
  prompt: () =>
    'the tests in test/math.test.js are failing; find the bug in src/math.js and fix it',
  variants: [{ bug: 'add' }, { bug: 'multiply' }, { bug: 'divide' }],
  before: (dir, p) => writeFileSync(join(dir, 'src/math.js'), mathFile(p.bug)),
  check: (dir) => (run(dir, process.execPath, ['--test']).code === 0 ? null : 'tests still fail'),
  demo: (_dir, p) => [
    { bash: 'node --test' },
    { read: 'src/math.js' },
    {
      edit: 'src/math.js',
      old: mathBugs[p.bug!]!,
      new: mathSource[p.bug as keyof typeof mathSource],
    },
    { bash: 'node --test' },
  ],
};

export const TASKS: Task[] = [
  release,
  changelog,
  configKey,
  component,
  renameSymbol,
  gitReport,
  dedupe,
  docsVersion,
  apiRoute,
  envVar,
  migration,
  fixTest,
];

export type { Action, Params, Task };
