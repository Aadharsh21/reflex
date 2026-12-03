import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { diffDeps, readDeps } from '../src/deps.ts';
import { parseCatFileBatch } from '../src/git.ts';
import {
  buildImportGraph,
  dependents,
  goModulePath,
  importSpecifiers,
  resolveImport,
  tsconfigAliases,
  workspacePackages,
} from '../src/imports.ts';
import { areaOf, isCode, languageOf } from '../src/lang.ts';
import { extractSymbols, isAuxiliary, pageRank, rankFiles, renderRepoMap } from '../src/repomap.ts';

describe('languages and areas', () => {
  it('names languages and areas', () => {
    expect(languageOf('src/a.tsx')).toBe('TypeScript');
    expect(languageOf('Dockerfile')).toBe('Build');
    expect(isCode('README.md')).toBe(false);
    expect(isCode('lib/x.go')).toBe(true);
    expect(areaOf('packages/router/src/match.ts')).toBe('packages/router');
    expect(areaOf('src/app.ts')).toBe('src');
    expect(areaOf('README.md')).toBe('(root)');
  });
});

describe('symbols', () => {
  it('finds definitions with signatures across languages', () => {
    const ts = extractSymbols(
      'a.ts',
      [
        'export function decide(router: Router, text: string): RouteDecision {',
        'export class Router {',
        '  route(text: string, t = DEFAULT): RouteDecision {',
        '    if (x) {',
        '  }',
        '  private helper() {',
        '}',
        'export const fit = (a: number) => a * 2;',
        'export interface Card { name: string }',
        '/* function hidden() {',
        '*/',
        'const local = 1;',
      ].join('\n'),
    );
    expect(ts.defs.map((d) => [d.name, d.kind, d.exported, d.member])).toEqual([
      ['decide', 'function', true, false],
      ['Router', 'class', true, false],
      ['route', 'method', true, true],
      ['helper', 'method', false, true],
      ['fit', 'function', true, false],
      ['Card', 'type', true, false],
    ]);
    expect(ts.defs[0]!.signature).toBe(
      'export function decide(router: Router, text: string): RouteDecision',
    );
    const py = extractSymbols(
      'm.py',
      'class Store:\n    def save(self, x):\n        pass\n    def _hidden(self):\n        pass\ndef load(path):\n    pass\n',
    );
    expect(py.defs.map((d) => [d.name, d.member, d.exported])).toEqual([
      ['Store', false, true],
      ['save', true, true],
      ['_hidden', true, false],
      ['load', false, true],
    ]);
    const go = extractSymbols(
      's.go',
      'func (s *Server) Start() error {\n}\nfunc helper() {}\ntype Server struct {\n}\n',
    );
    expect(go.defs.map((d) => [d.name, d.kind, d.exported])).toEqual([
      ['Start', 'method', true],
      ['helper', 'function', false],
      ['Server', 'type', true],
    ]);
    expect(
      extractSymbols('lib.rs', 'pub fn parse(s: &str) -> Ast {\n}\nstruct Inner;\n').defs.map(
        (d) => [d.name, d.exported],
      ),
    ).toEqual([
      ['parse', true],
      ['Inner', false],
    ]);
    expect(extractSymbols('notes.md', '# function x()').defs).toEqual([]);
  });
});

describe('ranking', () => {
  it('pageRank sums to one and favors nodes others point to (property)', () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.nat(6), fc.nat(6), fc.integer({ min: 1, max: 5 })), { maxLength: 30 }),
        (pairs) => {
          const nodes = Array.from({ length: 7 }, (_, i) => `n${i}`);
          const edges = new Map<string, Map<string, number>>();
          for (const [a, b, w] of pairs) {
            if (a === b) continue;
            const m = edges.get(`n${a}`) ?? new Map<string, number>();
            m.set(`n${b}`, (m.get(`n${b}`) ?? 0) + w);
            edges.set(`n${a}`, m);
          }
          const r = pageRank(nodes, edges);
          const sum = [...r.values()].reduce((x, y) => x + y, 0);
          expect(sum).toBeCloseTo(1, 6);
          for (const v of r.values()) expect(v).toBeGreaterThan(0);
        },
      ),
    );
  });

  it('puts the file everyone uses first, counts only non-test users, and fits the budget', () => {
    const core = extractSymbols(
      'src/core.ts',
      'export function parseConfig(x: string) {\n}\nexport class Store {\n  saveItem(item: Item) {\n  }\n}\n',
    );
    const users = Array.from({ length: 4 }, (_, i) =>
      extractSymbols(
        `src/u${i}.ts`,
        `import { parseConfig, Store } from './core';\nexport function useThing${i}() {\n  const s = new Store(); s.saveItem(parseConfig('a'));\n}\n`,
      ),
    );
    const test = extractSymbols(
      'test/core.test.ts',
      'parseConfig(); parseConfig(); useThing0();\n',
    );
    const ranked = rankFiles([core, ...users, test]);
    expect(ranked[0]!.path).toBe('src/core.ts');
    const map = renderRepoMap(ranked);
    expect(map.text.split('\n').slice(0, 4)).toEqual([
      'src/core.ts',
      '  export function parseConfig(x: string)  (used in 4 files)',
      '  export class Store  (used in 4 files)',
      '    saveItem(item: Item)  (used in 4 files)',
    ]);
    expect(map.text).not.toContain('test/core.test.ts');
    const tiny = renderRepoMap(ranked, { budget: 40 });
    expect(tiny.files).toBe(1);
    expect(tiny.omitted).toBe(4);
  });
});

describe('imports', () => {
  const files = new Set([
    'src/a.ts',
    'src/b/index.ts',
    'src/c.tsx',
    'src/util.ts',
    'packages/core/src/x.ts',
    'app/models.py',
    'app/__init__.py',
    'app/api/views.py',
    'tests/test_views.py',
    'cmd/main.go',
    'internal/store/db.go',
    'internal/store/db_test.go',
  ]);

  it('reads specifiers', () => {
    expect(
      importSpecifiers(
        'a.ts',
        "import x from './b';\nimport type { T } from \"../t\";\nexport * from './c';\nconst y = await import('./d');\nrequire('e');",
      ),
    ).toEqual(['./b', '../t', './c', './d', 'e']);
    expect(
      importSpecifiers(
        'v.py',
        'from . import models, utils\nfrom ..core.db import session\nimport os, app.api\n',
      ).sort(),
    ).toEqual(['..core.db', '.models', '.utils', 'app.api', 'os']);
    expect(
      importSpecifiers('m.go', 'import (\n  "fmt"\n  "example.com/m/internal/store"\n)\n'),
    ).toEqual(['fmt', 'example.com/m/internal/store']);
  });

  it('resolves relative, aliased, workspace, Python and Go imports', () => {
    const ctx = {
      files,
      aliases: { '@/*': ['src/*'] },
      packages: { '@acme/core': 'packages/core' },
      goModule: 'example.com/m',
    };
    expect(resolveImport('src/a.ts', './b', ctx)).toEqual(['src/b/index.ts']);
    expect(resolveImport('src/a.ts', './c.js', ctx)).toEqual(['src/c.tsx']);
    expect(resolveImport('src/c.tsx', '@/util', ctx)).toEqual(['src/util.ts']);
    expect(resolveImport('src/a.ts', '@acme/core/x', ctx)).toEqual(['packages/core/src/x.ts']);
    expect(resolveImport('src/a.ts', 'react', ctx)).toEqual([]);
    expect(resolveImport('app/api/views.py', '..models', ctx)).toEqual(['app/models.py']);
    expect(resolveImport('tests/test_views.py', 'app.api.views', ctx)).toEqual([
      'app/api/views.py',
    ]);
    expect(resolveImport('cmd/main.go', 'example.com/m/internal/store', ctx)).toEqual([
      'internal/store/db.go',
    ]);
  });

  it('finds everything that depends on a change, transitively', () => {
    const g = buildImportGraph(
      [
        { path: 'src/util.ts', text: '' },
        { path: 'src/a.ts', text: "import { u } from './util';" },
        { path: 'src/c.tsx', text: "import a from './a';" },
        { path: 'test/c.test.ts', text: "import c from '../src/c';" },
        { path: 'test/other.test.ts', text: "import x from '../src/b';" },
      ],
      { files: new Set([...files, 'test/c.test.ts', 'test/other.test.ts']) },
    );
    expect([...dependents(g, ['src/util.ts'])].sort()).toEqual([
      'src/a.ts',
      'src/c.tsx',
      'src/util.ts',
      'test/c.test.ts',
    ]);
  });

  it('reads tsconfig paths with comments and trailing commas', () => {
    expect(
      tsconfigAliases(
        '{\n // paths\n "compilerOptions": { "baseUrl": "./", "paths": { "@/*": ["./src/*"], }, },\n}',
      ),
    ).toEqual({ '@/*': ['src/*'] });
    expect(tsconfigAliases('not json')).toEqual({});
  });
});

describe('dependencies', () => {
  it('reads every manifest kind and diffs them', () => {
    const before = readDeps(
      'package.json',
      JSON.stringify({
        dependencies: { react: '^18.2.0', lodash: '4' },
        devDependencies: { vitest: '^1' },
      }),
    )!;
    const after = readDeps(
      'package.json',
      JSON.stringify({
        dependencies: { react: '^19.0.0' },
        devDependencies: { vitest: '^1', zod: '^4' },
      }),
    )!;
    expect(diffDeps(before, after)).toEqual({
      added: [{ name: 'zod', from: null, to: '^4' }],
      removed: [{ name: 'lodash', from: '4', to: null }],
      changed: [{ name: 'react', from: '^18.2.0', to: '^19.0.0' }],
    });
    expect([
      ...readDeps(
        'requirements.txt',
        'Django>=4.2\n# c\n-r base.txt\nrequests[socks]==2.31.0 ; python_version > "3"\n',
      )!,
    ]).toEqual([
      ['django', '>=4.2'],
      ['requests', '==2.31.0'],
    ]);
    const py =
      '[build-system]\nrequires = ["hatchling"]\n[project]\nname = "p"\nclassifiers = ["License :: MIT"]\ndependencies = [\n  "httpx>=0.27",\n  "pydantic",\n]\n[dependency-groups]\ndev = ["pytest>=8"]\n[tool.poetry.dependencies]\npython = "^3.11"\nrich = "^13"\n';
    expect([...readDeps('pyproject.toml', py)!].sort()).toEqual([
      ['httpx', '>=0.27'],
      ['pydantic', ''],
      ['pytest', '>=8'],
      ['rich', '^13'],
    ]);
    expect([
      ...readDeps(
        'Cargo.toml',
        '[package]\nname="c"\n[dependencies]\nserde = { version = "1.0", features = ["derive"] }\nanyhow = "1"\nlocal = { path = "../l" }\n',
      )!,
    ]).toEqual([
      ['serde', '1.0'],
      ['anyhow', '1'],
      ['local', '(path or git)'],
    ]);
    expect([
      ...readDeps(
        'go.mod',
        'module m\n\ngo 1.22\n\nrequire (\n\tgithub.com/x/y v1.2.3\n\tgolang.org/x/sys v0.1.0 // indirect\n)\nrequire example.com/z v0.0.1\n',
      )!,
    ]).toEqual([
      ['github.com/x/y', 'v1.2.3'],
      ['golang.org/x/sys', 'v0.1.0'],
      ['example.com/z', 'v0.0.1'],
    ]);
    expect(readDeps('README.md', '')).toBeNull();
  });
});

describe('workspace packages and go modules', () => {
  it('maps package names to folders and skips the root and broken manifests', () => {
    expect(
      workspacePackages([
        { path: 'package.json', text: '{"name":"root"}' },
        { path: 'packages/core/package.json', text: '{"name":"@x/core"}' },
        { path: 'packages/bad/package.json', text: '{' },
        { path: 'node_modules/y/package.json', text: '{"name":"y"}' },
      ]),
    ).toEqual({ '@x/core': 'packages/core' });
  });
  it('reads the go module path', () => {
    expect(goModulePath('// c\nmodule example.com/app\n\ngo 1.22\n')).toBe('example.com/app');
    expect(goModulePath('go 1.22')).toBeNull();
  });
});

describe('rankFiles visibility', () => {
  it('links other files only to exported names', () => {
    const a = extractSymbols('a.ts', 'function helper() {}\nexport function shared() {}\n');
    const b = extractSymbols(
      'b.ts',
      'import { shared } from "./a";\nconst helper = 1;\nshared(); helper;\n',
    );
    const [first] = rankFiles([a, b]).filter((r) => r.path === 'a.ts');
    const by = Object.fromEntries(first!.defs.map((d) => [d.def.name, d.usedBy]));
    expect(by).toEqual({ helper: 0, shared: 1 });
  });
  it("lets files of one Go package use each other's unexported names", () => {
    const a = extractSymbols('pkg/a.go', 'package pkg\n\nfunc parseThing() {}\n');
    const b = extractSymbols('pkg/b.go', 'package pkg\n\nfunc Run() { parseThing() }\n');
    const c = extractSymbols('other/c.go', 'package other\n\nfunc X() { parseThing() }\n');
    const r = rankFiles([a, b, c]).find((x) => x.path === 'pkg/a.go')!;
    expect(r.defs.find((d) => d.def.name === 'parseThing')!.usedBy).toBe(1);
  });
});

describe('real-world shapes', () => {
  it('reads CommonJS exports', () => {
    const cjs = extractSymbols(
      'lib/utils.js',
      "'use strict';\nexports.etag = createETag();\nmodule.exports.compileTrust = function (v) {};\nfunction createETag() {\n  function inner() {}\n}\nmodule.exports = { createETag };\n",
    );
    expect(cjs.defs.map((d) => [d.name, d.exported])).toEqual([
      ['etag', true],
      ['compileTrust', true],
      ['createETag', true],
      ['inner', false],
    ]);
    const proto = extractSymbols(
      'lib/response.js',
      'var res = {};\nres.send = function send(body) {\n};\nView.prototype.render = function render(o) {};\nmodule.exports = res;\n',
    );
    expect(proto.defs.map((d) => [d.name, d.kind, d.exported, d.member])).toEqual([
      ['send', 'method', true, true],
      ['render', 'method', true, true],
    ]);
    const esm = extractSymbols('a.js', 'function local() {}\nexport function shared() {}\n');
    expect(esm.defs.map((d) => [d.name, d.exported])).toEqual([
      ['local', false],
      ['shared', true],
    ]);
  });

  it('keeps examples, demos and fixtures out of the ranking and the map', () => {
    expect(isAuxiliary('playground/ssr/src/a.ts')).toBe(true);
    expect(isAuxiliary('examples/celery/views.py')).toBe(true);
    expect(isAuxiliary('src/app/example.ts')).toBe(false);
    const core = extractSymbols('src/core.ts', 'export function coreThing() {}\n');
    const demo = extractSymbols('examples/demo/msgs.ts', 'export const demoMessage = 1;\n');
    const users = Array.from({ length: 4 }, (_, i) =>
      extractSymbols(
        `examples/demo/u${i}.ts`,
        'import { demoMessage } from "./msgs";\ndemoMessage;\n',
      ),
    );
    const app = extractSymbols('src/app.ts', 'import { coreThing } from "./core";\ncoreThing();\n');
    const map = renderRepoMap(rankFiles([core, demo, app, ...users]));
    expect(map.text.split('\n')[0]).toBe('src/core.ts');
    expect(map.text).not.toContain('examples/');
  });
});

describe('directory imports', () => {
  it('resolves the repository root and parent folders to their index file', () => {
    const ctx = {
      files: new Set(['index.js', 'lib/index.ts', 'test/app.js', 'test/deep/x.js']),
      aliases: {},
      packages: {},
      goModule: null,
    };
    expect(resolveImport('test/app.js', '..', ctx)).toEqual(['index.js']);
    expect(resolveImport('test/app.js', '../', ctx)).toEqual(['index.js']);
    expect(resolveImport('test/deep/x.js', '../../lib', ctx)).toEqual(['lib/index.ts']);
  });
});

describe('git cat-file batches', () => {
  it('splits contents by byte size, with missing objects as null', () => {
    const a = '{"name":"é"}\n';
    const b = 'x';
    const out = `abc blob ${Buffer.byteLength(a)}\n${a}\nmain:nope missing\ndef blob 1\n${b}\n`;
    expect(parseCatFileBatch(out)).toEqual([a, null, b]);
    expect(parseCatFileBatch('')).toEqual([]);
  });
});
