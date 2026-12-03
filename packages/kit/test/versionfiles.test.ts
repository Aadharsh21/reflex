import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  findVersion,
  isDynamicPythonVersion,
  jsonStringSpans,
  pythonVersionSource,
  replaceSpans,
} from '../src/versionfiles.ts';

const bump = (path: string, text: string, next: string, pkg?: string) => {
  const hit = findVersion(path, text, pkg);
  if (!hit) return null;
  return { from: hit.version, text: replaceSpans(text, hit.spans, next) };
};

describe('version files', () => {
  it('edits package.json in place, keeping layout and nested versions', () => {
    const text =
      '{\n  "name": "x",\n    "version":"1.2.3" ,\n  "dependencies": { "a": { "version": "9.9.9" } }\n}\n';
    expect(bump('package.json', text, '1.3.0')).toEqual({
      from: '1.2.3',
      text: text.replace('"1.2.3"', '"1.3.0"'),
    });
  });

  it('updates both places in package-lock.json', () => {
    const text = JSON.stringify(
      {
        name: 'x',
        version: '1.2.3',
        lockfileVersion: 3,
        packages: { '': { name: 'x', version: '1.2.3' }, 'node_modules/a': { version: '1.2.3' } },
      },
      null,
      2,
    );
    const out = bump('package-lock.json', text, '2.0.0')!;
    expect(JSON.parse(out.text)).toMatchObject({
      version: '2.0.0',
      packages: { '': { version: '2.0.0' }, 'node_modules/a': { version: '1.2.3' } },
    });
  });

  it('finds the right TOML table', () => {
    const py =
      '[build-system]\nrequires = ["hatchling"]\n\n[project]\nname = "p"\nversion = "0.4.1"  # bump me\n';
    expect(bump('pyproject.toml', py, '0.5.0')!.text).toContain('version = "0.5.0"  # bump me');
    const poetry = '[tool.poetry]\nname = "p"\nversion = \'1.0.0\'\n';
    expect(bump('pyproject.toml', poetry, '1.0.1')!.text).toContain("version = '1.0.1'");
    const cargo =
      '[package]\nname = "c"\nversion = "0.1.0"\n\n[dependencies]\nserde = { version = "1" }\n';
    expect(bump('Cargo.toml', cargo, '0.2.0')!.text).toBe(cargo.replace('0.1.0', '0.2.0'));
    const ws = '[workspace]\nmembers = ["a"]\n\n[workspace.package]\nversion = "3.0.0"\n';
    expect(findVersion('Cargo.toml', ws)!.version).toBe('3.0.0');
  });

  it('updates only the project entry in Cargo.lock and uv.lock', () => {
    const lock =
      '[[package]]\nname = "serde"\nversion = "1.0.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n\n[[package]]\nname = "c"\nversion = "0.1.0"\n';
    expect(bump('Cargo.lock', lock, '0.2.0', 'c')!.text).toBe(
      lock.replace('name = "c"\nversion = "0.1.0"', 'name = "c"\nversion = "0.2.0"'),
    );
    const uv =
      '[[package]]\nname = "p"\nversion = "0.1.0"\nsource = { registry = "https://pypi.org/simple" }\n\n[[package]]\nname = "p"\nversion = "0.4.1"\nsource = { editable = "." }\n';
    expect(bump('uv.lock', uv, '0.5.0', 'p')!.text).toBe(uv.replace('0.4.1', '0.5.0'));
  });

  it('reads csproj, pom (not the parent), gradle, setup.cfg, VERSION and __version__', () => {
    expect(
      findVersion(
        'app.csproj',
        '<Project><PropertyGroup><Version>2.1.0</Version></PropertyGroup></Project>',
      )!.version,
    ).toBe('2.1.0');
    const pom =
      '<project><parent><version>9.9.9</version></parent><artifactId>a</artifactId><version>1.4.0</version><dependencies><dependency><version>5</version></dependency></dependencies></project>';
    expect(bump('pom.xml', pom, '1.5.0')!.text).toContain('<version>1.5.0</version><dependencies>');
    expect(bump('pom.xml', pom, '1.5.0')!.text).toContain('<parent><version>9.9.9</version>');
    expect(findVersion('build.gradle.kts', 'plugins {}\nversion = "0.3.0"\n')!.version).toBe(
      '0.3.0',
    );
    expect(findVersion('gradle.properties', 'group=x\nversion=1.0\n')!.version).toBe('1.0');
    expect(findVersion('setup.cfg', '[metadata]\nname = x\nversion = 1.2.3\n')!.version).toBe(
      '1.2.3',
    );
    expect(findVersion('setup.cfg', '[metadata]\nversion = attr: x.__version__\n')).toBeNull();
    expect(bump('VERSION', '1.0.0\n', '1.0.1')!.text).toBe('1.0.1\n');
    expect(findVersion('src/p/__init__.py', '"""Doc."""\n__version__ = "0.9.0"\n')!.version).toBe(
      '0.9.0',
    );
  });

  it('knows dynamic Python versions and where they live', () => {
    const py =
      '[project]\nname = "p"\ndynamic = ["version"]\n\n[tool.hatch.version]\npath = "src/p/__about__.py"\n';
    expect(isDynamicPythonVersion(py)).toBe(true);
    expect(pythonVersionSource(py)).toBe('src/p/__about__.py');
    expect(
      pythonVersionSource('[tool.setuptools.dynamic]\nversion = {attr = "p.core.__version__"}\n'),
    ).toBe('p/core/__init__.py');
  });

  it('JSON spans agree with JSON.parse on any document (property)', () => {
    fc.assert(
      fc.property(
        fc.jsonValue(),
        fc.string(),
        fc.integer({ min: 0, max: 4 }),
        (value, version, indent) => {
          const doc = {
            ...(typeof value === 'object' && value && !Array.isArray(value)
              ? value
              : { other: value }),
            version,
          };
          const text = JSON.stringify(doc, null, indent);
          const spans = jsonStringSpans(text, [['version']]);
          expect(spans).not.toBeNull();
          const s = spans!.get('["version"]')!;
          expect(s.value).toBe(version);
          const replaced = replaceSpans(text, [s], 'X.Y.Z');
          expect((JSON.parse(replaced) as { version: string }).version).toBe('X.Y.Z');
        },
      ),
    );
  });

  it('rejects invalid JSON', () => {
    expect(jsonStringSpans('{"version": "1",}', [['version']])).toBeNull();
    expect(jsonStringSpans('{"version": "1"} x', [['version']])).toBeNull();
  });
});
