import type { Episode } from '@reflex/core/ir';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { eligible, findRepeats, similar } from '../src/cluster.ts';
import {
  fingerprint,
  intentWords,
  minhash,
  minhashSimilarity,
  structureTokens,
} from '../src/fingerprint.ts';
import { segment } from '../src/segment.ts';
import { ROOT, SessionBuilder } from './helpers.ts';

/** Deterministic pseudo-random numbers, so the seeded dataset is the same on every run. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0;
    return s / 0x100000000;
  };
}

type Gen = (r: () => number, b: SessionBuilder) => void;
const pick = <T>(r: () => number, xs: T[]) => xs[Math.floor(r() * xs.length)]!;
const ver = (r: () => number) =>
  `${1 + Math.floor(r() * 4)}.${Math.floor(r() * 10)}.${Math.floor(r() * 10)}`;

/** Ten tasks people repeat, each with prompt paraphrases and varying values. */
const TEMPLATES: Record<string, Gen> = {
  'release-tag': (r, b) => {
    const v = `v${ver(r)}`;
    b.prompt(
      pick(r, [
        `tag ${v} and push it`,
        `create tag ${v} and push the tag`,
        `release ${v}: tag and push`,
      ]),
    )
      .bash(`git tag ${v}`)
      .bash(`git push origin ${v}`, `To origin\n * [new tag] ${v} -> ${v}`);
  },
  'version-bump': (r, b) => {
    const part = pick(r, ['patch', 'minor', 'major']);
    b.prompt(
      pick(r, [
        `bump the version with npm version ${part}`,
        `npm version ${part} please`,
        `do a ${part} version bump`,
      ]),
    ).bash(`npm version ${part} --no-git-tag-version`, `v${ver(r)}`);
  },
  'weekly-report': (r, b) => {
    const tag = `v${ver(r)}`;
    const n = 10 + Math.floor(r() * 40);
    b.prompt(
      pick(r, [
        `write the weekly report since ${tag}`,
        `weekly report of commits since ${tag}`,
        `summarize commits since ${tag} into a weekly report`,
      ]),
    )
      .bash(
        `git log ${tag}..HEAD --oneline`,
        'a1b2c3d feat: dark-mode toggle\ne4f5a6b fix: login-redirect loop',
      )
      .write(
        `reports/week-${n}.md`,
        '# Weekly report\n\n- feat: dark-mode toggle\n- fix: login-redirect loop\n',
      );
  },
  'scaffold-component': (r, b) => {
    const name = pick(r, ['Card', 'Modal', 'Tooltip', 'Avatar', 'Badge']);
    b.prompt(
      pick(r, [
        `add a ${name} component`,
        `scaffold a ${name} component like Button`,
        `create component ${name}`,
      ]),
    )
      .read('src/Button.tsx', 'export function Button() { return <button className="btn" /> }')
      .write(
        `src/${name}.tsx`,
        `export function ${name}() { return <div className="btn ${name.toLowerCase()}" /> }`,
      );
  },
  'changelog-entry': (r, b) => {
    const v = ver(r);
    b.prompt(
      pick(r, [
        `add a changelog entry for ${v}`,
        `changelog entry for version ${v}`,
        `update the changelog for ${v}`,
      ]),
    ).edit('CHANGELOG.md', '# Changelog\n', `# Changelog\n\n## ${v}\n`);
  },
  'new-branch': (r, b) => {
    const issue = `issue-${100 + Math.floor(r() * 900)}`;
    b.prompt(
      pick(r, [
        `start a branch for ${issue}`,
        `create a feature branch ${issue}`,
        `new branch ${issue} from main`,
      ]),
    )
      .bash('git checkout main')
      .bash('git pull --ff-only', 'Already up to date.')
      .bash(`git checkout -b feat/${issue}`);
  },
  'db-migration': (r, b) => {
    const col = pick(r, ['last_login', 'avatar_url', 'timezone', 'nickname']);
    b.prompt(
      pick(r, [
        `create a migration to add ${col} to users`,
        `add a ${col} column migration`,
        `migration: add users.${col}`,
      ]),
    )
      .write(`migrations/20261128_add_${col}.sql`, `ALTER TABLE users ADD COLUMN ${col} TEXT;`)
      .bash('npm run migrate', 'migrated 1 file');
  },
  'deps-update': (r, b) => {
    const pkg = pick(r, ['zod', 'vitest', 'typescript', 'react-query']);
    b.prompt(pick(r, [`update ${pkg} to latest`, `bump the ${pkg} dependency`, `upgrade ${pkg}`]))
      .bash(`npm install ${pkg}@latest`, `added 1 package, changed ${pkg}`)
      .bash('npm test', 'Tests 42 passed');
  },
  'docker-ship': (r, b) => {
    const tag = ver(r);
    b.prompt(
      pick(r, [
        `build and push the docker image ${tag}`,
        `docker build and push ${tag}`,
        `ship image ${tag}`,
      ]),
    )
      .bash(`docker build -t app:${tag} .`, 'Successfully built 3f2a')
      .bash(`docker push registry.example.com/app:${tag}`, 'pushed');
  },
  'lint-fix': (r, b) => {
    const dir = pick(r, ['src', 'packages/web', 'apps/api', 'lib']);
    b.prompt(
      pick(r, [`fix lint errors in ${dir}`, `run eslint --fix on ${dir}`, `lint and fix ${dir}`]),
    )
      .bash(`npx eslint --fix ${dir}`, '0 problems')
      .bash('git commit -am "chore: lint"', '[main 9f8e7d6] chore: lint');
  },
};

/** One-off tasks, several built to look like the templates above. */
const DISTRACTORS: Gen[] = [
  (_, b) =>
    b
      .prompt('delete the tag v1.0.0 everywhere')
      .bash('git tag -d v1.0.0')
      .bash('git push origin :refs/tags/v1.0.0'),
  (_, b) =>
    b
      .prompt('update react to 19 and fix the build')
      .bash('npm install react@19 react-dom@19', 'ok')
      .edit('src/main.tsx', 'render(', 'createRoot('),
  (_, b) =>
    b
      .prompt('rename getUser to fetchUser')
      .edit('src/api/users.ts', 'getUser', 'fetchUser')
      .edit('src/pages/Profile.tsx', 'getUser', 'fetchUser'),
  (_, b) =>
    b
      .prompt('write tests for the date utils')
      .write('src/date.test.ts', 'test("formats", () => {})')
      .bash('npx vitest run src/date.test.ts', 'Tests 3 passed'),
  (_, b) =>
    b
      .prompt('set up prettier')
      .bash('npm install -D prettier', 'added 1 package')
      .write('.prettierrc', '{ "singleQuote": true }'),
  (_, b) =>
    b
      .prompt('fix the login redirect bug')
      .edit('src/auth.ts', 'redirect("/")', 'redirect(next)')
      .bash('npm test', 'Tests 42 passed'),
  (_, b) =>
    b
      .prompt('add a health endpoint')
      .edit('src/server.ts', 'app.listen', 'app.get("/health", ok)\napp.listen')
      .bash('npm test', 'Tests 43 passed'),
  (_, b) =>
    b
      .prompt('create a branch to fix bug 12 and commit the fix')
      .bash('git checkout -b fix/bug-12')
      .edit('src/a.ts', 'x', 'y')
      .bash('git commit -am "fix: bug 12"'),
  (_, b) =>
    b
      .prompt('bump the node base image in the Dockerfile')
      .edit('Dockerfile', 'FROM node:22', 'FROM node:24'),
  (_, b) =>
    b
      .prompt('write a README section about deployment')
      .edit('README.md', '## Usage\n', '## Usage\n\n## Deployment\n\nRun deploy.\n'),
  (_, b) =>
    b
      .prompt('remove the unused lodash dependency')
      .bash('npm uninstall lodash', 'removed 1 package')
      .bash('npm test', 'Tests 42 passed'),
  (_, b) =>
    b
      .prompt('squash the last three commits')
      .bash('git reset --soft HEAD~3')
      .bash('git commit -m "feat: combined"'),
  (_, b) =>
    b
      .prompt('add a docker compose file for postgres')
      .write('docker-compose.yml', 'services:\n  db:\n    image: postgres:16\n'),
  (_, b) => b.prompt('push the current branch').bash('git push -u origin HEAD', 'branch set up'),
  (_, b) => b.prompt('add a .nvmrc with node 24').write('.nvmrc', '24\n'),
];

function dataset(seed: number): { episodes: Episode[]; label: Map<string, string> } {
  const r = rng(seed);
  const episodes: Episode[] = [];
  const label = new Map<string, string>();
  let k = 0;
  const add = (name: string, gen: Gen) => {
    const b = new SessionBuilder(`s${seed}-${k++}`);
    gen(r, b);
    if (r() < 0.4) b.read('README.md', '# App'); // exploration that pruning removes
    b.stop('Done.');
    const [ep] = segment(b.lines, { root: ROOT });
    episodes.push(ep!);
    label.set(ep!.id, name);
  };
  for (const [name, gen] of Object.entries(TEMPLATES)) {
    const n = 2 + Math.floor(r() * 3);
    for (let i = 0; i < n; i++) add(name, gen);
  }
  for (const [i, gen] of DISTRACTORS.entries()) add(`one-off-${i}`, gen);
  return { episodes, label };
}

function pairScores(
  episodes: Episode[],
  label: Map<string, string>,
  clusterOf: Map<string, string>,
) {
  let tp = 0;
  let fp = 0;
  let fn = 0;
  for (let i = 0; i < episodes.length; i++) {
    for (let j = i + 1; j < episodes.length; j++) {
      const a = episodes[i]!.id;
      const b = episodes[j]!.id;
      const truth = label.get(a) === label.get(b);
      const predicted = clusterOf.has(a) && clusterOf.get(a) === clusterOf.get(b);
      if (truth && predicted) tp++;
      else if (predicted) fp++;
      else if (truth) fn++;
    }
  }
  return { precision: tp / Math.max(1, tp + fp), recall: tp / Math.max(1, tp + fn), tp, fp, fn };
}

describe('repeat detection on a seeded dataset', () => {
  it('reaches 90% precision and 80% recall over 5 seeds', () => {
    const totals = { tp: 0, fp: 0, fn: 0 };
    for (const seed of [1, 2, 3, 4, 5]) {
      const { episodes, label } = dataset(seed);
      const clusterOf = new Map<string, string>();
      for (const c of findRepeats(episodes)) for (const e of c.episodes) clusterOf.set(e.id, c.id);
      const s = pairScores(episodes, label, clusterOf);
      totals.tp += s.tp;
      totals.fp += s.fp;
      totals.fn += s.fn;
    }
    const precision = totals.tp / (totals.tp + totals.fp);
    const recall = totals.tp / (totals.tp + totals.fn);
    if (process.env.REFLEX_PRINT_METRICS)
      console.log(
        `repeat detection: precision ${(precision * 100).toFixed(1)}%, recall ${(recall * 100).toFixed(1)}% (${JSON.stringify(totals)})`,
      );
    expect(precision).toBeGreaterThanOrEqual(0.9);
    expect(recall).toBeGreaterThanOrEqual(0.8);
  });

  it('holds on held-out seeds it was not tuned on', () => {
    const totals = { tp: 0, fp: 0, fn: 0 };
    for (const seed of [101, 202, 303]) {
      const { episodes, label } = dataset(seed);
      const clusterOf = new Map<string, string>();
      for (const c of findRepeats(episodes)) for (const e of c.episodes) clusterOf.set(e.id, c.id);
      const s = pairScores(episodes, label, clusterOf);
      totals.tp += s.tp;
      totals.fp += s.fp;
      totals.fn += s.fn;
    }
    const precision = totals.tp / (totals.tp + totals.fp);
    const recall = totals.tp / (totals.tp + totals.fn);
    if (process.env.REFLEX_PRINT_METRICS)
      console.log(
        `held-out: precision ${(precision * 100).toFixed(1)}%, recall ${(recall * 100).toFixed(1)}%`,
      );
    expect(precision).toBeGreaterThanOrEqual(0.9);
    expect(recall).toBeGreaterThanOrEqual(0.8);
  });
});

describe('fingerprints', () => {
  const ep = (prompt: string, cmds: string[]) => {
    const b = new SessionBuilder().prompt(prompt);
    for (const c of cmds) b.bash(c);
    return segment(b.stop().lines, { root: ROOT })[0]!;
  };

  it('replace literal arguments with type tokens', () => {
    expect(
      structureTokens(
        ep('x', ['git tag v2.3.0', 'git push origin v2.3.0', 'git commit -m "fix: a"']),
      ),
    ).toEqual(['sh:git tag <ver>', 'sh:git push <str> <ver>', 'sh:git commit -m <str>']);
  });

  it('treat free text and NAME=value as one shape whatever the value looks like', () => {
    const a = structureTokens(ep('x', ['echo "REDIS_URL=redis://localhost:6379" >> .env.example']));
    const b = structureTokens(ep('x', ['echo "LOG_LEVEL=info" >> .env.example']));
    expect(a).toEqual(b);
    expect(
      structureTokens(ep('x', ['printf "done: src/a.ts" > a.txt', 'printf done > b.txt'])),
    ).toEqual(['sh:printf <text>', 'sh:printf <text>']);
    expect(structureTokens(ep('x', ['env NODE_ENV=production node app.js']))).toEqual([
      'sh:env <kv> <str> <path>',
    ]);
  });

  it('ignore typed values in intent', () => {
    expect([...intentWords(ep('Tag v2.3.0 and push it', []))]).toEqual(['tag', 'push']);
  });

  it('MinHash estimates Jaccard similarity', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.string({ minLength: 1, maxLength: 6 }), { minLength: 20, maxLength: 60 }),
        fc.nat({ max: 100 }),
        (items, cut) => {
          const k = Math.floor((items.length * cut) / 100);
          const a = new Set(items.slice(0, Math.max(1, items.length - k)));
          const b = new Set(items.slice(k));
          let inter = 0;
          for (const x of a) if (b.has(x)) inter++;
          const exact = inter / (a.size + b.size - inter);
          expect(Math.abs(minhashSimilarity(minhash(a), minhash(b)) - exact)).toBeLessThan(0.2);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('do not pair a task with its near-miss', () => {
    const release = fingerprint(
      ep('tag v2.3.0 and push it', ['git tag v2.3.0', 'git push origin v2.3.0']),
    );
    const again = fingerprint(
      ep('create tag v2.4.1 and push the tag', ['git tag v2.4.1', 'git push origin v2.4.1']),
    );
    const remove = fingerprint(
      ep('delete the tag v1.0.0 everywhere', [
        'git tag -d v1.0.0',
        'git push origin :refs/tags/v1.0.0',
      ]),
    );
    expect(similar(release, again).repeat).toBe(true);
    expect(similar(release, remove).repeat).toBe(false);
  });

  it('does not offer the save itself as a task, however rfx was started', () => {
    const save = (command: string) =>
      eligible(
        segment(new SessionBuilder().prompt('store it').bash(command).stop().lines, {
          root: ROOT,
        })[0]!,
      );
    expect(save('rfx save')).toBe(false);
    expect(save('node "/h/.claude/plugins/cache/reflex/reflex/1.0.1/dist/rfx.mjs" save')).toBe(
      false,
    );
    expect(save('git tag v1.0.0')).toBe(true);
  });
});
