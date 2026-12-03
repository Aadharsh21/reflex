import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  commitStyle,
  fairShares,
  parseDiff,
  pathKind,
  scopeFromPaths,
  summarizeDiff,
  symbolChanges,
  typeFromPaths,
} from '../src/diffsum.ts';

const DIFF = `diff --git a/src/router.ts b/src/router.ts
index 1111111..2222222 100644
--- a/src/router.ts
+++ b/src/router.ts
@@ -10,7 +10,9 @@ export class Router {
   constructor() {}
-  route(text: string) {
+  route(text: string, opts: Options = {}) {
+    if (!text) return null;
     return this.rank(text);
   }
+export function decide(router: Router) {
diff --git a/old name.ts b/new name.ts
similarity index 90%
rename from old name.ts
rename to new name.ts
diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml
index 1..2 100644
--- a/pnpm-lock.yaml
+++ b/pnpm-lock.yaml
@@ -1,3 +1,3 @@
-lockfileVersion: 8
+lockfileVersion: 9
diff --git a/logo.png b/logo.png
new file mode 100644
index 0000000..3333333
Binary files /dev/null and b/logo.png differ
diff --git a/docs/guide.md b/docs/guide.md
deleted file mode 100644
--- a/docs/guide.md
+++ /dev/null
@@ -1,2 +0,0 @@
-# Guide
-Old text
`;

describe('parseDiff', () => {
  it('reads statuses, renames, binaries and counts', () => {
    const files = parseDiff(DIFF);
    expect(files.map((f) => [f.path, f.status, f.added, f.removed, f.binary])).toEqual([
      ['src/router.ts', 'modified', 3, 1, false],
      ['new name.ts', 'renamed', 0, 0, false],
      ['pnpm-lock.yaml', 'modified', 1, 1, false],
      ['logo.png', 'added', 0, 0, true],
      ['docs/guide.md', 'deleted', 0, 2, false],
    ]);
    expect(files[1]!.oldPath).toBe('old name.ts');
  });

  it('finds symbols that changed', () => {
    const s = symbolChanges(parseDiff(DIFF)[0]!);
    expect(s.added).toEqual(['decide']);
    expect(s.touched).toEqual(['Router']);
  });
});

describe('summarizeDiff', () => {
  it('lists every file and keeps lockfiles out of the changed lines', () => {
    const out = summarizeDiff(parseDiff(DIFF), { budget: 2000 });
    expect(out).toContain('5 files changed, +4 -4');
    expect(out).toContain('pnpm-lock.yaml  +1 -1  (lockfile)');
    expect(out).toContain('new name.ts  +0 -0  (renamed from old name.ts)');
    expect(out).toContain('+    if (!text) return null;');
    expect(out).not.toContain('lockfileVersion');
    expect(out).toContain('src/router.ts: added decide; edited in Router');
  });

  it('stays near its budget on a huge diff and still shows the small file', () => {
    const big = Array.from({ length: 3000 }, (_, i) => `+line ${i} ${'x'.repeat(40)}`).join('\n');
    const text = `diff --git a/big.ts b/big.ts\n--- a/big.ts\n+++ b/big.ts\n@@ -1,1 +1,3000 @@\n${big}\ndiff --git a/small.ts b/small.ts\n--- a/small.ts\n+++ b/small.ts\n@@ -1 +1 @@\n-const a = 1;\n+const a = 2;\n`;
    const out = summarizeDiff(parseDiff(text), { budget: 3000 });
    expect(out.length).toBeLessThan(3000 + 600);
    expect(out).toContain('+const a = 2;');
    expect(out).toMatch(/… \d+ more changed lines/);
  });

  it('fair shares never exceed the budget or a demand (property)', () => {
    fc.assert(
      fc.property(fc.array(fc.nat(5000), { maxLength: 30 }), fc.nat(20000), (demands, budget) => {
        const weights = demands.map((_, i) => (i % 3 === 0 ? 0.5 : 1));
        const s = fairShares(demands, weights, budget);
        expect(s.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(budget);
        s.forEach((x, i) => {
          expect(x).toBeLessThanOrEqual(demands[i]!);
        });
        // Nobody is left wanting while budget remains (up to rounding).
        const left = budget - s.reduce((a, b) => a + b, 0);
        if (left > demands.length + 1)
          s.forEach((x, i) => {
            expect(x).toBeGreaterThanOrEqual(demands[i]! - 1);
          });
      }),
    );
  });
});

describe('type and scope guesses', () => {
  it('classifies paths', () => {
    expect(pathKind('src/a.test.ts')).toBe('test');
    expect(pathKind('tests/test_x.py')).toBe('test');
    expect(pathKind('pkg/a_test.go')).toBe('test');
    expect(pathKind('README.md')).toBe('doc');
    expect(pathKind('.github/workflows/ci.yml')).toBe('ci');
    expect(pathKind('Cargo.lock')).toBe('lock');
    expect(pathKind('dist/index.js')).toBe('generated');
    expect(pathKind('src/index.ts')).toBe('source');
  });

  it('infers obvious types only', () => {
    expect(typeFromPaths(['README.md', 'docs/a.md'])).toBe('docs');
    expect(typeFromPaths(['src/a.test.ts'])).toBe('test');
    expect(typeFromPaths(['.github/workflows/ci.yml'])).toBe('ci');
    expect(typeFromPaths(['package.json', 'pnpm-lock.yaml'])).toBe('build');
    expect(typeFromPaths(['src/a.ts', 'README.md'])).toBeNull();
    expect(typeFromPaths(['src/a.ts'], true)).toBe('style');
  });

  it('learns scopes from history, then falls back to the package folder', () => {
    const history = [
      { subject: 'feat(router): x', files: ['packages/router/src/match.ts'] },
      { subject: 'fix(router): y', files: ['packages/router/src/params.ts'] },
      {
        subject: 'feat(cli): z',
        files: ['packages/cli/src/main.ts', 'packages/router/src/card.ts'],
      },
      { subject: 'docs: w', files: ['README.md'] },
    ];
    expect(scopeFromPaths(['packages/router/src/new.ts'], history)).toBe('router');
    expect(scopeFromPaths(['packages/cli/src/x.ts'], history)).toBe('cli');
    expect(scopeFromPaths(['packages/store/src/x.ts'], history)).toBe('store');
    expect(
      scopeFromPaths(['packages/cli/src/x.ts', 'packages/router/src/y.ts'], history),
    ).toBeNull();
  });

  it('describes the house style', () => {
    const s = commitStyle([
      { subject: 'feat(a): add x', files: [] },
      { subject: 'fix: y', files: [] },
      { subject: 'Merge branch main', files: [] },
      { subject: 'Update readme.', files: [] },
    ]);
    expect(s.conventional).toBeCloseTo(2 / 3);
    expect(s.scoped).toBeCloseTo(0.5);
    expect(s.types).toEqual(['feat', 'fix']);
  });
});
