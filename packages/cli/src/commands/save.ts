import { copyFileSync, existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type CompileResult, compileEpisode } from '@reflex/compiler/compile';
import { homePaths, safeFileName } from '@reflex/core/home';
import type { Episode } from '@reflex/core/ir';
import { findRepoRoot, toPosix } from '@reflex/core/paths';
import { claudeCli } from '@reflex/llm';
import type { Cassette } from '@reflex/runtime/runner';
import { verify } from '@reflex/verifier';
import type { Ctx } from '../env.ts';
import { c } from '../format.ts';
import { findScript, isValidName, libraryRoots, type Scope } from '../library.ts';
import { loadScript } from '../loader.ts';

export interface SaveOptions {
  name?: string;
  global?: boolean;
  llm?: boolean;
}

const SAVE_REQUEST = /(?:\/reflex:save|\brfx\s+save\b)/;

function isSaveRequest(ep: Episode): boolean {
  return (
    ep.prompts.some((p) => SAVE_REQUEST.test(p)) ||
    ep.actions.some((a) => SAVE_REQUEST.test(String(a.args.command ?? '')))
  );
}

/** `abc123#2` (session prefix and episode index), a session prefix (its last task), or nothing (latest task here). */
export function pickEpisode(ctx: Ctx, selector: string | undefined): Episode | string {
  const store = ctx.store();
  if (selector) {
    const [sid, idx] = selector.split('#');
    const s = store.findSession(sid ?? '');
    if (!s) return `No session matches "${sid}". \`rfx sessions\` lists them.`;
    const eps = store.episodes(s.id).filter((e) => !isSaveRequest(e));
    const ep = idx === undefined ? eps.at(-1) : eps.find((e) => e.index === Number(idx));
    return (
      ep ?? `Session ${s.id} has no task #${idx}. \`rfx show ${s.id.slice(0, 8)}\` lists its tasks.`
    );
  }
  // Compare real paths (macOS temp and home folders are reached through symlinks such as
  // /var -> /private/var). Windows paths compare case-insensitively; elsewhere case matters.
  const norm = (p: string) => {
    let real = p;
    try {
      real = realpathSync.native(p);
    } catch {
      // the recorded folder may be gone; compare it as recorded
    }
    return process.platform === 'win32' ? toPosix(real).toLowerCase() : toPosix(real);
  };
  const root = norm(findRepoRoot(ctx.cwd));
  const ep = store
    .recentEpisodes(50)
    .find((e) => norm(e.repo.root) === root && !isSaveRequest(e) && e.actions.length > 0);
  return (
    ep ??
    'No recorded task in this repository yet. Do the task once in Claude Code with the reflex plugin enabled, then save it.'
  );
}

function runHint(name: string, params: Record<string, unknown>): string {
  const args = Object.entries(params).map(
    ([k, v]) =>
      `--${k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)} ${/\s/.test(String(v)) ? JSON.stringify(String(v)) : String(v)}`,
  );
  return `rfx run ${name}${args.length ? ` ${args.join(' ')}` : ''}`;
}

export async function saveCommand(
  ctx: Ctx,
  selector: string | undefined,
  opts: SaveOptions,
): Promise<number> {
  if (opts.name !== undefined && !isValidName(opts.name)) {
    ctx.err('Script names use lowercase letters, digits and dashes, like `release-patch`.');
    return 1;
  }
  const picked = pickEpisode(ctx, selector);
  if (typeof picked === 'string') {
    ctx.err(picked);
    return 1;
  }
  const ep = picked;
  const useLlm = opts.llm !== false && ctx.env.REFLEX_NO_LLM !== '1';
  const compiled: CompileResult = await compileEpisode(ep, {
    ...(opts.name ? { name: opts.name } : {}),
    ...(useLlm ? { llm: claudeCli } : {}),
  });
  if (!compiled.ok) {
    ctx.out(
      ctx.json
        ? JSON.stringify({ status: 'refused', episode: ep.id, reason: compiled.reason })
        : `Not saved: ${compiled.reason}`,
    );
    return 2;
  }
  const name = compiled.plan.name;
  const scope: Scope = opts.global ? 'global' : 'project';
  if (findScript(name, ctx.cwd, ctx.env)) {
    ctx.err(
      `A script named "${name}" already exists. Pass --name to save this one under another name.`,
    );
    return 1;
  }

  // Drafts live outside the repo until they verify.
  const drafts = join(homePaths(ctx.env).root, 'drafts');
  const draft = join(drafts, name);
  rmSync(draft, { recursive: true, force: true });
  mkdirSync(draft, { recursive: true });
  writeFileSync(join(drafts, 'package.json'), '{ "private": true, "type": "module" }\n');
  writeFileSync(join(draft, 'script.ts'), compiled.source);
  writeFileSync(join(draft, 'reference.ts'), compiled.literalSource);
  if (!ctx.json)
    ctx.err(
      c.dim(`Compiled task "${ep.prompts[0] ?? ep.id}" into ${name}; verifying in a sandbox...`),
    );

  const verdict = await verify({
    candidate: await loadScript(join(draft, 'script.ts')),
    reference: await loadScript(join(draft, 'reference.ts')),
    params: compiled.params,
    cassette: compiled.cassette as unknown as Cassette,
    root: ep.repo.root,
    head: ep.repo.head,
  });

  const testCase = {
    episode: ep.id,
    prompt: ep.prompts,
    params: compiled.params,
    cassette: compiled.cassette,
    reference: compiled.literalSource,
    verdict: { status: verdict.status, summary: verdict.summary, at: new Date().toISOString() },
  };

  if (verdict.status !== 'verified') {
    writeFileSync(
      join(draft, 'verdict.json'),
      `${JSON.stringify({ ...testCase, mismatches: verdict.mismatches }, null, 2)}\n`,
    );
    if (ctx.json)
      ctx.out(JSON.stringify({ status: verdict.status, episode: ep.id, draft, verdict }, null, 2));
    else {
      ctx.out(`Not saved: ${verdict.summary}`);
      for (const m of verdict.mismatches) ctx.out(`  - ${m}`);
      ctx.out(c.dim(`Draft kept at ${join(draft, 'script.ts')}`));
    }
    return 1;
  }

  const root = libraryRoots(ctx.cwd, ctx.env)[scope];
  const dir = join(root, name);
  mkdirSync(join(dir, 'tests'), { recursive: true });
  const pkg = join(root, '..', 'package.json');
  if (!existsSync(pkg)) writeFileSync(pkg, '{ "private": true, "type": "module" }\n');
  copyFileSync(join(draft, 'script.ts'), join(dir, 'script.ts'));
  writeFileSync(
    join(dir, 'tests', `${safeFileName(ep.id)}.json`),
    `${JSON.stringify(testCase, null, 2)}\n`,
  );
  rmSync(draft, { recursive: true, force: true });

  const result = {
    status: 'verified',
    name,
    scope,
    file: join(dir, 'script.ts'),
    params: compiled.params,
    verdict: verdict.summary,
    notes: compiled.notes,
  };
  if (ctx.json) {
    ctx.out(JSON.stringify(result, null, 2));
  } else {
    ctx.out(`${c.green('Saved')} ${c.bold(name)} (${scope}): ${verdict.summary}`);
    const params = compiled.plan.bindings.filter((b) => b.kind === 'param');
    for (const b of params) ctx.out(`  param ${c.bold(b.name)} ${c.dim(`(recorded: ${b.value})`)}`);
    const holes = compiled.plan.bindings.filter((b) => b.kind === 'judgment');
    for (const h of holes) ctx.out(`  AI hole ${c.bold(h.judgment!.purpose)}`);
    ctx.out(`Run it: ${runHint(name, compiled.params)}`);
    ctx.out(c.dim(result.file));
  }
  return 0;
}
