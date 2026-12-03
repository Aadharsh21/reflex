import { chmodSync, existsSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import ciFailure from '../library/ci-failure/script.ts';
import csvProfile from '../library/csv-profile/script.ts';
import dedupe from '../library/dedupe-files/script.ts';
import envCheck from '../library/env-check/script.ts';
import format from '../library/format/script.ts';
import logSummary from '../library/log-summary/script.ts';
import organize from '../library/organize/script.ts';
import renameSymbol from '../library/rename-symbol/script.ts';
import { files, folder, repo, run } from './helpers.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});
const track = <T extends { cleanup: () => void }>(x: T): T => {
  cleanups.push(x.cleanup);
  return x;
};

describe('rename-symbol', () => {
  it('renames across files in every case style, moves files, and leaves look-alikes', async () => {
    const r = track(
      repo({
        'src/user.ts':
          'export interface User { userName: string }\nexport const USER_LIMIT = 3;\nexport function getUsers(): User[] { return []; }\n',
        'src/UserCard.tsx':
          'import { getUsers, type User } from "./user";\nexport const UserCard = (u: User) => u.userName; // username stays\n',
        'styles/user-card.css': '.user-card { color: red; }\n',
        'app/models.py': 'def load_user(user_id):\n    return user_id\n',
        'CHANGELOG.md': '- Added user cards\n',
        'logo.png': 'binary',
      }),
    );
    const res = await run(renameSymbol, r.dir, { from: 'user', to: 'accountHolder' });
    expect(res.status).toBe('ok');
    // The file name and the import that points at it change the same way.
    expect(readFileSync(join(r.dir, 'src/accountHolder.ts'), 'utf8')).toBe(
      'export interface AccountHolder { accountHolderName: string }\nexport const ACCOUNT_HOLDER_LIMIT = 3;\nexport function getAccountHolders(): AccountHolder[] { return []; }\n',
    );
    expect(readFileSync(join(r.dir, 'src/AccountHolderCard.tsx'), 'utf8')).toContain(
      'import { getAccountHolders, type AccountHolder } from "./accountHolder";',
    );
    expect(readFileSync(join(r.dir, 'src/AccountHolderCard.tsx'), 'utf8')).toContain(
      '// username stays',
    );
    expect(readFileSync(join(r.dir, 'styles/account-holder-card.css'), 'utf8')).toBe(
      '.account-holder-card { color: red; }\n',
    );
    expect(readFileSync(join(r.dir, 'app/models.py'), 'utf8')).toBe(
      'def load_account_holder(account_holder_id):\n    return account_holder_id\n',
    );
    expect(readFileSync(join(r.dir, 'CHANGELOG.md'), 'utf8')).toBe('- Added user cards\n');
    expect(existsSync(join(r.dir, 'src/user.ts'))).toBe(false);
    expect(res.logs).toContain('undo everything with `git reset --hard`');
  });

  it('refuses to merge into a name already in use, or with uncommitted changes', async () => {
    const r = track(repo({ 'a.ts': 'const user = 1;\nconst account = 2;\n' }));
    const clash = await run(renameSymbol, r.dir, { from: 'user', to: 'account', files: false });
    expect(clash.error).toMatch(/"account" is already used 1 time \(a\.ts\)/);
    files(r.dir, { 'a.ts': 'const user = 3;\n' });
    expect((await run(renameSymbol, r.dir, { from: 'user', to: 'member' })).error).toMatch(
      /Commit or stash/,
    );
  });
});

describe('env-check', () => {
  it('compares names only and can document what the code reads', async () => {
    const r = track(
      repo({
        '.env.example': 'DATABASE_URL=\nOLD_FLAG=\n',
        'src/db.ts':
          'const url = process.env.DATABASE_URL;\nconst key = process.env.STRIPE_KEY;\nconst env = process.env.NODE_ENV;\n',
        'worker.py': 'import os\nos.getenv("QUEUE_URL")\n',
        '.gitignore': '.env\n',
      }),
    );
    files(r.dir, { '.env': 'DATABASE_URL=postgres://secret-value\nLOCAL_ONLY=1\n' });
    const res = await run(envCheck, r.dir);
    expect(res.returned).toEqual({
      undocumented: ['QUEUE_URL', 'STRIPE_KEY'],
      missingLocally: ['OLD_FLAG'],
      unused: ['OLD_FLAG'],
    });
    expect(res.logs).not.toContain('secret-value');
    expect(JSON.stringify(res.steps)).not.toContain('secret-value');
    expect(res.logs).toContain('Only in your local env files: LOCAL_ONLY');
    await run(envCheck, r.dir, { fix: true });
    expect(readFileSync(join(r.dir, '.env.example'), 'utf8')).toBe(
      'DATABASE_URL=\nOLD_FLAG=\n\n# Read by the code (added by rfx env-check)\nQUEUE_URL=\nSTRIPE_KEY=\n',
    );
    expect(readFileSync(join(r.dir, '.env'), 'utf8')).toContain('secret-value');
  });
});

describe('log-summary', () => {
  const lines = [
    ...Array.from(
      { length: 300 },
      (_, i) =>
        `2026-01-02T10:${String(i % 60).padStart(2, '0')}:00Z INFO request GET /items/${i} took ${i % 90}ms`,
    ),
    '2026-01-02T11:00:00Z ERROR payment 4411 failed: card declined',
    '2026-01-02T11:00:05Z ERROR payment 4412 failed: card declined',
    '2026-01-02T11:00:09Z WARN slow query 2300ms',
  ].join('\n');

  it('groups a log into templates, errors first, from the folder it was run in', async () => {
    const f = track(folder({ 'logs/app.log': lines }));
    const res = await run(
      logSummary,
      f.dir,
      { file: 'app.log' },
      { invokedFrom: join(f.dir, 'logs') },
    );
    expect(res.status).toBe('ok');
    expect(res.returned).toEqual({ lines: 303, templates: 3, errors: 2 });
    const body = res.logs.split('\n');
    expect(body[0]).toBe(
      'app.log: 303 lines, 303 entries, 2026-01-02 10:00:00 to 2026-01-02 11:00:09 (1 h)',
    );
    expect(body.find((l) => l.includes('ERROR'))).toMatch(
      /^\s+2 {2}ERROR payment <NUM> failed: card declined$/,
    );
    expect(res.logs.indexOf('ERROR')).toBeLessThan(
      res.logs.indexOf('INFO') === -1 ? Number.POSITIVE_INFINITY : res.logs.indexOf('INFO'),
    );
    expect(res.logs).toContain('300  INFO request GET /items/<NUM> took <NUM>');
  });

  it('reads gzip logs and filters by level', async () => {
    const f = track(folder());
    writeFileSync(join(f.dir, 'old.log.gz'), gzipSync(lines));
    const res = await run(logSummary, f.dir, { file: 'old.log.gz', level: 'error' });
    expect(res.logs).toContain('ERROR payment');
    expect(res.logs).not.toContain('request GET');
  });
});

describe('csv-profile', () => {
  it('profiles a semicolon file it was pointed at', async () => {
    const rows = [
      'id;city;amount',
      ...Array.from(
        { length: 50 },
        (_, i) => `${i + 1};${['Paris', 'Lima', 'Oslo'][i % 3]};${(i * 1.5).toFixed(2)}`,
      ),
    ];
    const f = track(folder({ 'data/sales.csv': rows.join('\r\n') }));
    const res = await run(csvProfile, f.dir, { file: 'data/sales.csv' });
    expect(res.returned).toEqual({ rows: 50, columns: 3 });
    expect(res.logs).toContain(
      'sales.csv: 50 rows × 3 columns ("; "-separated, with a header)'.replace('"; "', '";"'),
    );
    expect(res.logs).toMatch(
      /\| city \| string \| 0% \| 3 \| top: Lima \(17\), Paris \(17\), Oslo \(16\) \|/,
    );
    expect(res.logs).toContain('Possible unique key: id');
  });
});

describe('dedupe-files', () => {
  it('finds identical files, keeps the original-looking one, and moves copies aside', async () => {
    const big = 'x'.repeat(200_000);
    const f = track(
      folder({
        'photos/a.jpg': 'same picture',
        'photos/a (1).jpg': 'same picture',
        'backup/old/a.jpg': 'same picture',
        'photos/b.jpg': 'different',
        'video.mp4': `${big}A${big}`,
        'video copy.mp4': `${big}A${big}`,
        'video-edit.mp4': `${big}B${big}`,
      }),
    );
    const res = await run(dedupe, f.dir, { move: true });
    expect(res.returned).toMatchObject({ sets: 2, extraCopies: 3, moved: 3 });
    expect(existsSync(join(f.dir, 'video.mp4'))).toBe(true);
    expect(existsSync(join(f.dir, '.duplicates/video copy.mp4'))).toBe(true);
    expect(existsSync(join(f.dir, 'video-edit.mp4'))).toBe(true);
    expect(existsSync(join(f.dir, 'photos/a.jpg'))).toBe(true);
    expect(existsSync(join(f.dir, '.duplicates/photos/a (1).jpg'))).toBe(true);
    expect(JSON.parse(readFileSync(join(f.dir, '.duplicates/manifest.json'), 'utf8'))).toHaveLength(
      3,
    );
  });
});

describe('organize', () => {
  it('sorts loose files by type without overwriting, and undoes it', async () => {
    const f = track(
      folder({
        'report.pdf': 'p',
        'photo.JPG': 'j',
        'setup.exe': 'e',
        'notes.xyz': 'n',
        'Documents/report.pdf': 'older',
        '.hidden': 'h',
      }),
    );
    const res = await run(organize, f.dir);
    expect(res.returned).toEqual({
      moved: 4,
      folders: { Documents: 1, Images: 1, Installers: 1, Other: 1 },
    });
    expect(readFileSync(join(f.dir, 'Documents/report (2).pdf'), 'utf8')).toBe('p');
    expect(readFileSync(join(f.dir, 'Documents/report.pdf'), 'utf8')).toBe('older');
    expect(existsSync(join(f.dir, '.hidden'))).toBe(true);
    const undo = await run(organize, f.dir, { undo: true });
    expect(undo.returned).toMatchObject({ moved: 4 });
    expect(readFileSync(join(f.dir, 'report.pdf'), 'utf8')).toBe('p');
    expect(existsSync(join(f.dir, 'Images'))).toBe(false);
    expect(existsSync(join(f.dir, 'Documents/report.pdf'))).toBe(true);
    expect(existsSync(join(f.dir, '.reflex-organize.json'))).toBe(false);
  });

  it('sorts by month from file dates', async () => {
    const f = track(folder({ 'a.txt': 'a' }));
    utimesSync(join(f.dir, 'a.txt'), new Date(2025, 2, 4), new Date(2025, 2, 4));
    const res = await run(organize, f.dir, { by: 'month' });
    expect(res.returned).toMatchObject({ folders: { '2025-03': 1 } });
  });

  it('asks before moving files outside the working folder', async () => {
    const outer = track(folder({ 'x.pdf': 'x' }));
    const inner = track(folder());
    const res = await run(organize, inner.dir, { dir: outer.dir });
    expect(res.status).toBe('held');
    expect(existsSync(join(outer.dir, 'x.pdf'))).toBe(true);
  });
});

describe('format', () => {
  it('runs the formatter and fixer and reports changed files and what lint still finds', async () => {
    const r = track(
      repo({
        'package.json': JSON.stringify({
          name: 'fx',
          private: true,
          scripts: { format: 'node fmt.js', lint: 'node lint.js' },
        }),
        'fmt.js': "require('fs').writeFileSync('src/a.js', 'const a = 1;\\n');",
        'lint.js':
          "if (process.argv.includes('--fix')) process.exit(0); console.log('src/b.js:2:1: E101 still broken'); process.exit(1);",
        'src/a.js': 'const a=1\n',
        'src/b.js': 'x\n',
      }),
    );
    const res = await run(format, r.dir);
    expect(res.status).toBe('ok');
    expect(res.returned).toEqual({ changed: ['src/a.js'], remaining: 1 });
    expect(res.logs).toContain('Formatted 1 file: src/a.js');
    expect(res.logs).toContain('npm run lint still reports 1 error to fix by hand:');
    expect(res.logs).toContain('2:1  E101  still broken');
    expect(readFileSync(join(r.dir, 'src/a.js'), 'utf8')).toBe('const a = 1;\n');
  });
});

describe('ci-failure', () => {
  it('finds the failed run for this commit and extracts the errors from its log', async () => {
    const r = track(repo());
    const head = r.git('rev-parse', 'HEAD');
    const bin = track(folder());
    const runs = [
      {
        databaseId: 222,
        status: 'completed',
        conclusion: 'failure',
        workflowName: 'CI',
        headSha: head,
        url: 'https://github.com/o/r/actions/runs/222',
        displayTitle: 'x',
        createdAt: '',
      },
      {
        databaseId: 111,
        status: 'completed',
        conclusion: 'success',
        workflowName: 'CI',
        headSha: 'old',
        url: 'u',
        displayTitle: 'y',
        createdAt: '',
      },
    ];
    const log = [
      'test\tRun pnpm test\t2026-01-02T03:04:05.1234567Z  FAIL  test/a.test.ts > adds',
      'test\tRun pnpm test\t2026-01-02T03:04:05.2234567Z AssertionError: expected 3 to be 4',
      'test\tRun pnpm test\t2026-01-02T03:04:05.3234567Z  ❯ test/a.test.ts:5:15',
      'test\tRun pnpm test\t2026-01-02T03:04:06.0000000Z ##[error]Process completed with exit code 1.',
    ].join('\n');
    // A stand-in for gh: answers the three calls the script makes.
    files(bin.dir, {
      'gh.mjs': `const a = process.argv.slice(2).join(' ');
if (a.startsWith('run list')) console.log(${JSON.stringify(JSON.stringify(runs))});
else if (a.includes('--json jobs')) console.log(JSON.stringify({ jobs: [{ name: 'test', conclusion: 'failure', steps: [{ name: 'Run pnpm test', conclusion: 'failure' }] }] }));
else if (a.includes('--log-failed')) process.stdout.write(${JSON.stringify(log)});
else process.exit(2);`,
      gh: `#!/bin/sh\nexec node "$(dirname "$0")/gh.mjs" "$@"\n`,
    });
    chmodSync(join(bin.dir, 'gh'), 0o755);
    const res = await run(
      ciFailure,
      r.dir,
      {},
      { env: { PATH: `${bin.dir}${delimiter}${process.env.PATH}` } },
    );
    expect(res.status).toBe('ok');
    expect(res.returned).toEqual({ run: '222', failures: 1 });
    expect(res.logs).toContain(
      `CI failed on ${head.slice(0, 7)}: https://github.com/o/r/actions/runs/222`,
    );
    expect(res.logs).toContain('test › Run pnpm test: 1 failing test');
    expect(res.logs).toContain('✗ adds  (test/a.test.ts:5)');
    expect(readFileSync(join(r.dir, '.reflex/out/ci-failure.md'), 'utf8')).toContain(
      'AssertionError: expected 3 to be 4',
    );
  });
});
