import {
  addEntries,
  bumpSemver,
  changelogEntries,
  compareSemver,
  cutRelease,
  findVersion,
  formatSemver,
  inferBump,
  isDynamicPythonVersion,
  isNoise,
  isReleaseCommit,
  LOG_FORMAT,
  newChangelog,
  parseChangelog,
  parseCommit,
  parseLog,
  parseRemote,
  parseSemver,
  pythonVersionSource,
  releaseNotes,
  renderChangelog,
  replaceSpans,
  type SemVer,
  tagStyle,
  tomlString,
  VERSION_LOCKFILES,
  VERSION_MANIFESTS,
  versionFromTag,
} from '@aadharsh21/reflex/kit';
import { defineReflex, z } from '@aadharsh21/reflex/runtime';

interface VersionFile {
  path: string;
  text: string;
  version: string;
  spans: { start: number; end: number }[];
}

export default defineReflex({
  name: 'release',
  description:
    'Cut a release: pick the next version from the commits (semver), bump the version files, update the changelog, commit and tag, then push and publish the GitHub release (asks first)',
  aliases: ['cut-release', 'new-release', 'version-bump', 'bump-version'],
  examples: [
    'cut a release',
    'release a new version',
    'make a new release',
    'bump the version and tag it',
    'prepare the release',
    { prompt: 'release a minor version', params: { bump: 'minor' } },
    { prompt: 'release a patch version', params: { bump: 'patch' } },
    { prompt: 'do a minor release', params: { bump: 'minor' } },
    'tag a new release',
    { prompt: 'make a major release', params: { bump: 'major' } },
    { prompt: 'cut a beta release', params: { pre: 'beta' } },
    { prompt: 'tag a release but do not push', params: { push: false } },
  ],
  params: z.object({
    bump: z
      .enum(['auto', 'major', 'minor', 'patch'])
      .default('auto')
      .describe('auto: from the commits (breaking: major, feat: minor, else patch)'),
    pre: z.string().optional().describe('Prerelease label, like beta or rc'),
    push: z.boolean().default(true).describe('Push the commit and tag (asks first)'),
    github: z
      .boolean()
      .default(true)
      .describe('Also publish a GitHub release with the notes, when gh is installed'),
    changelog: z.boolean().default(true).describe('Update (or start) CHANGELOG.md'),
    anyBranch: z
      .boolean()
      .default(false)
      .describe('Allow releasing from a branch other than the default one'),
  }),
  effects: ['read', 'local-write', 'external'],
  requires: ['git'],
  output: z.object({ version: z.string(), tag: z.string(), files: z.array(z.string()) }),

  async run({ params, sh, fs, step, log, abort, env }) {
    const pre = await step('check the repository', async () => {
      const dirty = (await sh`git status --porcelain`.quiet()).stdout.trim();
      const branch = (await sh`git rev-parse --abbrev-ref HEAD`.quiet()).stdout.trim();
      const hasOrigin = (await sh`git remote get-url origin`.nothrow().quiet()).exitCode === 0;
      if (hasOrigin) await sh`git fetch -q --tags origin`.nothrow().quiet();
      const head = await sh`git symbolic-ref --short refs/remotes/origin/HEAD`.nothrow().quiet();
      let main = head.exitCode === 0 ? head.stdout.trim().replace(/^origin\//, '') : '';
      for (const c of ['main', 'master'])
        if (
          !main &&
          (await sh`git rev-parse --verify --quiet ${c}`.nothrow().quiet()).exitCode === 0
        )
          main = c;
      const remote = hasOrigin ? (await sh`git remote get-url origin`.quiet()).stdout.trim() : '';
      return { dirty, branch, main, hasOrigin, remote };
    });
    if (pre.dirty)
      abort(
        `Commit or stash your changes first; a release should come from a clean tree:\n${pre.dirty}`,
      );
    if (pre.main && pre.branch !== pre.main && !params.anyBranch)
      abort(
        `Releases are cut from ${pre.main}, and you are on ${pre.branch}. Switch branches, or pass --any-branch.`,
      );

    const tags = await step('find the last release', async () => {
      const list = (await sh`git tag --merged HEAD`.quiet()).stdout
        .split('\n')
        .map((t) => t.trim())
        .filter(Boolean);
      const all = (await sh`git tag`.quiet()).stdout
        .split('\n')
        .map((t) => t.trim())
        .filter(Boolean);
      const style = tagStyle(list.length ? list : all);
      const releases = list
        .map((t) => ({ tag: t, v: versionFromTag(t, style) }))
        .filter((x): x is { tag: string; v: string } => !!x.v && !!parseSemver(x.v))
        .sort((a, b) => compareSemver(parseSemver(b.v)!, parseSemver(a.v)!));
      const last = releases[0] ?? null;
      const annotated = last
        ? (await sh`git cat-file -t ${last.tag}`.quiet()).stdout.trim() === 'tag'
        : true;
      return { prefix: style.prefix, last, annotated, all };
    });

    const files = await step('read the version files', async () => {
      const out: VersionFile[] = [];
      let pyName: string | null = null;
      let crateName: string | null = null;
      for (const p of VERSION_MANIFESTS) {
        if (!(await fs.exists(p))) continue;
        const text = await fs.read(p);
        if (p === 'pyproject.toml') {
          pyName = tomlString(text, 'project', 'name') ?? tomlString(text, 'tool.poetry', 'name');
          if (isDynamicPythonVersion(text)) {
            const src = pythonVersionSource(text);
            if (src && (await fs.exists(src))) {
              const t = await fs.read(src);
              const hit = findVersion(src, t);
              if (hit) out.push({ path: src, text: t, ...hit });
            }
            continue;
          }
        }
        if (p === 'Cargo.toml') crateName = tomlString(text, 'package', 'name');
        const hit = findVersion(p, text);
        if (hit) out.push({ path: p, text, ...hit });
      }
      for (const p of VERSION_LOCKFILES) {
        if (!(await fs.exists(p))) continue;
        const text = await fs.read(p);
        const hit = findVersion(
          p,
          text,
          p === 'Cargo.lock'
            ? (crateName ?? undefined)
            : p === 'uv.lock'
              ? (pyName ?? undefined)
              : undefined,
        );
        if (hit) out.push({ path: p, text, ...hit });
      }
      return out;
    });

    const manifest = files.find((f) => parseSemver(f.version));
    const lastV = tags.last ? parseSemver(tags.last.v) : null;
    const manifestV = manifest ? parseSemver(manifest.version) : null;
    const current: SemVer =
      (manifestV && lastV
        ? compareSemver(manifestV, lastV) > 0
          ? manifestV
          : lastV
        : (manifestV ?? lastV)) ?? parseSemver('0.0.0')!;
    const commits = await step('read the commits since the last release', async () =>
      parseLog(
        (
          await sh`git log ${tags.last ? [`${tags.last.tag}..HEAD`] : []} --no-merges --format=${LOG_FORMAT}`.quiet()
        ).stdout,
      ).map((c) => parseCommit(c)),
    );
    const meaningful = commits.filter((c) => !isNoise(c));

    let next: SemVer;
    let why: string;
    const untaggedManifest =
      manifestV &&
      (!lastV || compareSemver(manifestV, lastV) > 0) &&
      !tags.all.includes(`${tags.prefix}${formatSemver(manifestV)}`);
    if (params.bump !== 'auto') {
      next = bumpSemver(current, params.bump, params.pre);
      why = `${params.bump} bump, as asked`;
    } else if (untaggedManifest && !params.pre) {
      next = manifestV!;
      why = `the version already set in ${manifest!.path}`;
    } else {
      const bump = inferBump(meaningful, current);
      if (!bump)
        return abort(
          tags.last
            ? `Nothing user-facing since ${tags.last.tag} (${commits.length} commit${commits.length === 1 ? '' : 's'}, all chores, docs or tests). Pass --bump patch to release anyway.`
            : 'No commits to release.',
        );
      next = bumpSemver(current, bump, params.pre);
      why = `${bump} bump from ${meaningful.length} commit${meaningful.length === 1 ? '' : 's'} (${describeKinds(meaningful)})`;
    }
    const version = formatSemver(next);
    const tag = `${tags.prefix}${version}`;
    if (tags.all.includes(tag)) abort(`The tag ${tag} already exists.`);

    // Steps return what they did: a resumed run (after `rfx yes`) replays their results.
    const changed: string[] = await step(`set the version to ${version}`, async () => {
      const out: string[] = [];
      for (const f of files) {
        if (f.version === version) continue;
        if (manifest && f.version !== manifest.version && f.path !== manifest.path) {
          log(`Left ${f.path} alone: it says ${f.version}, not ${manifest.version}.`);
          continue;
        }
        await fs.write(f.path, replaceSpans(f.text, f.spans, version));
        out.push(f.path);
      }
      return out;
    });

    let notes = meaningful.map((c) => `- ${c.description}`).join('\n');
    if (params.changelog) {
      notes = await step('update the changelog', async () => {
        const path = 'CHANGELOG.md';
        const doc = (await fs.exists(path)) ? parseChangelog(await fs.read(path)) : newChangelog();
        const web = pre.remote ? (parseRemote(pre.remote)?.web ?? null) : null;
        addEntries(doc, changelogEntries(commits, { dialect: doc.dialect, web }));
        const section = cutRelease(doc, {
          version,
          date: env.today(),
          tag,
          previousTag: tags.last?.tag ?? null,
          web,
        });
        await fs.write(path, renderChangelog(doc));
        return releaseNotes(section, doc.dialect) || notes;
      });
      changed.push('CHANGELOG.md');
    }
    await fs.write('.reflex/out/.gitignore', '*\n');
    await fs.write('.reflex/out/release-notes.md', `${notes}\n`);

    const subject = await step('commit and tag', async () => {
      const subjects = (await sh`git log -n 300 --format=%s`.quiet()).stdout.split('\n');
      const prev = subjects.find(
        (s) => isReleaseCommit(parseCommit({ hash: '', subject: s })) && /\d+\.\d+\.\d+/.test(s),
      );
      const conventional =
        subjects.filter((s) => /^[a-z]+(?:\([^)]+\))?!?: /.test(s)).length >= subjects.length / 2;
      const s = prev
        ? prev.replace(/v?\d+\.\d+\.\d+(?:-[\w.]+)?/, (m) =>
            m.startsWith('v') ? `v${version}` : version,
          )
        : conventional
          ? `chore(release): ${version}`
          : `Release ${version}`;
      if (changed.length) {
        await sh`git add -- ${changed}`;
        await sh`git commit -q -m ${s}`;
      }
      await (tags.annotated ? sh`git tag -a ${tag} -m ${tag}` : sh`git tag ${tag}`);
      return s;
    });
    log(`Release ${tag}: ${why}.`);
    log(
      changed.length
        ? `Committed "${subject}" (${changed.join(', ')}) and tagged ${tag}.`
        : `Tagged ${tag} (no version files to change).`,
    );
    log(notes.split('\n').slice(0, 25).join('\n'));

    if (!params.push || !pre.hasOrigin) {
      log(
        `Not pushed. When ready: git push origin HEAD ${tag}   Undo: git tag -d ${tag}${changed.length ? ' && git reset --hard HEAD~1' : ''}`,
      );
      return { version, tag, files: changed };
    }
    const remote = parseRemote(pre.remote);
    const gh =
      params.github &&
      !!remote &&
      /github/i.test(remote.host) &&
      (await sh`gh --version`.nothrow().quiet()).exitCode === 0;
    await step.external(`push ${tag}${gh ? ' and publish the GitHub release' : ''}`, async () => {
      await sh`git push -q origin HEAD`;
      await sh`git push -q origin ${tag}`;
      if (gh)
        await sh`gh release create ${tag} --title ${tag} --notes-file .reflex/out/release-notes.md ${params.pre ? ['--prerelease'] : []}`;
    });
    log(gh ? `Pushed and published ${tag} on GitHub.` : `Pushed ${tag}.`);
    return { version, tag, files: changed };
  },
});

function describeKinds(commits: { type: string | null; breaking: boolean }[]): string {
  const n = (f: (c: { type: string | null; breaking: boolean }) => boolean) =>
    commits.filter(f).length;
  return [
    n((c) => c.breaking) ? `${n((c) => c.breaking)} breaking` : '',
    n((c) => c.type === 'feat' && !c.breaking)
      ? `${n((c) => c.type === 'feat' && !c.breaking)} feat`
      : '',
    n((c) => c.type === 'fix' && !c.breaking)
      ? `${n((c) => c.type === 'fix' && !c.breaking)} fix`
      : '',
    n((c) => !['feat', 'fix'].includes(c.type ?? '') && !c.breaking)
      ? `${n((c) => !['feat', 'fix'].includes(c.type ?? '') && !c.breaking)} other`
      : '',
  ]
    .filter(Boolean)
    .join(', ');
}
