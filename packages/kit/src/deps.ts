/**
 * Dependencies declared in manifests (package.json, requirements files, pyproject, Cargo.toml,
 * go.mod), and what changed between two versions of one.
 */

import { versionKind } from './versionfiles.ts';

export type Deps = Map<string, string>;

function fromPackageJson(text: string): Deps {
  const out: Deps = new Map();
  try {
    const j = JSON.parse(text) as Record<string, unknown>;
    for (const key of [
      'dependencies',
      'devDependencies',
      'peerDependencies',
      'optionalDependencies',
    ])
      for (const [k, v] of Object.entries((j[key] ?? {}) as Record<string, string>))
        out.set(k, String(v));
  } catch {}
  return out;
}

/** "requests>=2.31,<3; python_version>'3.8'" → ["requests", ">=2.31,<3"]. */
function pep508(spec: string): [string, string] | null {
  const m = /^\s*([A-Za-z0-9][\w.-]*)(?:\[[^\]]*\])?\s*([^;#]*)/.exec(spec);
  return m ? [m[1]!.toLowerCase().replace(/_/g, '-'), m[2]!.trim()] : null;
}

function fromRequirements(text: string): Deps {
  const out: Deps = new Map();
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(?:#|-|$)/.test(line)) continue;
    const d = pep508(line);
    if (d) out.set(d[0], d[1]);
  }
  return out;
}

function fromPyproject(text: string): Deps {
  const out: Deps = new Map();
  let table = '';
  let collecting = false;
  for (const line of text.split(/\r?\n/)) {
    const h = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (h && !collecting) {
      table = h[1]!.trim();
      continue;
    }
    if (collecting) {
      for (const s of line.matchAll(/["']([^"']+)["']/g)) {
        const d = pep508(s[1]!);
        if (d) out.set(d[0], d[1]);
      }
      if (line.includes(']')) collecting = false;
      continue;
    }
    // PEP 621 and PEP 735 arrays of requirement strings.
    const arr = /^\s*([\w-]+)\s*=\s*\[(.*)$/.exec(line);
    if (
      arr &&
      ((table === 'project' && arr[1] === 'dependencies') ||
        table === 'project.optional-dependencies' ||
        table === 'dependency-groups')
    ) {
      for (const s of arr[2]!.matchAll(/["']([^"']+)["']/g)) {
        const d = pep508(s[1]!);
        if (d) out.set(d[0], d[1]);
      }
      collecting = !arr[2]!.includes(']');
      continue;
    }
    // Poetry tables: name = "^1.2" or name = { version = "..." }.
    if (/^tool\.poetry\.(?:dev-|group\.[\w-]+\.)?dependencies$/.test(table)) {
      const m =
        /^\s*([A-Za-z0-9][\w.-]*)\s*=\s*(?:["']([^"']+)["']|\{[^}]*version\s*=\s*["']([^"']+)["'])/.exec(
          line,
        );
      if (m && m[1] !== 'python') out.set(m[1]!.toLowerCase(), m[2] ?? m[3] ?? '');
    }
  }
  return out;
}

function fromCargo(text: string): Deps {
  const out: Deps = new Map();
  let inDeps = false;
  for (const line of text.split(/\r?\n/)) {
    const h = /^\s*\[([^\]]+)\]/.exec(line);
    if (h) {
      inDeps = /(?:^|\.)(?:dev-|build-)?dependencies$/.test(h[1]!.trim());
      continue;
    }
    if (!inDeps) continue;
    const m =
      /^\s*([A-Za-z0-9][\w-]*)\s*=\s*(?:"([^"]+)"|\{[^}]*?version\s*=\s*"([^"]+)"[^}]*\}|\{[^}]*\})/.exec(
        line,
      );
    if (m) out.set(m[1]!, m[2] ?? m[3] ?? '(path or git)');
  }
  return out;
}

function fromGoMod(text: string): Deps {
  const out: Deps = new Map();
  for (const m of text.matchAll(
    /^\s*(?:require\s+)?([\w.-]+\.[\w./-]+)\s+(v[\w.+-]+)(?:\s*\/\/\s*indirect)?\s*$/gm,
  ))
    out.set(m[1]!, m[2]!);
  return out;
}

/** Dependencies declared in a manifest, by file name; null for files that are not manifests. */
export function readDeps(path: string, text: string): Deps | null {
  const name = path.split('/').pop() ?? '';
  if (name === 'package.json') return fromPackageJson(text);
  if (/^requirements[\w.-]*\.txt$/.test(name)) return fromRequirements(text);
  if (versionKind(path) === 'pyproject.toml') return fromPyproject(text);
  if (name === 'Cargo.toml') return fromCargo(text);
  if (name === 'go.mod') return fromGoMod(text);
  return null;
}

export function isManifest(path: string): boolean {
  return readDeps(path, '') !== null;
}

export interface DepChange {
  name: string;
  from: string | null;
  to: string | null;
}

/** What was added, removed or changed between two versions of a manifest. */
export function diffDeps(
  before: Deps,
  after: Deps,
): { added: DepChange[]; removed: DepChange[]; changed: DepChange[] } {
  const added: DepChange[] = [];
  const removed: DepChange[] = [];
  const changed: DepChange[] = [];
  for (const [k, v] of after) {
    if (!before.has(k)) added.push({ name: k, from: null, to: v });
    else if (before.get(k) !== v) changed.push({ name: k, from: before.get(k)!, to: v });
  }
  for (const [k, v] of before) if (!after.has(k)) removed.push({ name: k, from: v, to: null });
  const byName = (a: DepChange, b: DepChange) => (a.name < b.name ? -1 : 1);
  return {
    added: added.sort(byName),
    removed: removed.sort(byName),
    changed: changed.sort(byName),
  };
}
