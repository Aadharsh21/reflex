import {
  addEntries,
  changelogEntries,
  compareSemver,
  LOG_FORMAT,
  newChangelog,
  parseChangelog,
  parseCommit,
  parseLog,
  parseRemote,
  parseSemver,
  renderChangelog,
  tagStyle,
  versionFromTag,
} from '@aadharsh21/reflex/kit';
import { defineReflex, z } from '@aadharsh21/reflex/runtime';

export default defineReflex({
  name: 'changelog',
  description:
    'Add the commits since the last release (or the last changelog edit) to CHANGELOG.md, grouped the way the file already groups them',
  aliases: ['update-changelog', 'changelog-update', 'release-notes-draft'],
  examples: [
    'update the changelog',
    'add the recent changes to the changelog',
    'write changelog entries for the new commits',
    'put the latest commits in the changelog',
    { prompt: 'update the changelog including chores and docs', params: { all: true } },
  ],
  params: z.object({
    since: z
      .string()
      .optional()
      .describe(
        'Start after this tag or commit (default: the later of the last release tag and the last changelog edit)',
      ),
    all: z.boolean().default(false).describe('Also list docs, tests, refactors, CI and chores'),
    file: z.string().default('CHANGELOG.md').describe('The changelog file'),
  }),
  effects: ['read', 'local-write'],
  requires: ['git'],
  output: z.object({ added: z.number(), since: z.string().nullable() }),

  async run({ params, sh, fs, step, log }) {
    const range = await step('find where the changelog left off', async () => {
      if (params.since) return { since: params.since, why: 'as asked' };
      const tags = (await sh`git tag --merged HEAD`.nothrow().quiet()).stdout
        .split('\n')
        .map((t) => t.trim())
        .filter(Boolean);
      const style = tagStyle(tags);
      const releases = tags
        .map((t) => ({ t, v: versionFromTag(t, style) }))
        .filter((x): x is { t: string; v: string } => !!x.v && !!parseSemver(x.v))
        .sort((a, b) => compareSemver(parseSemver(b.v)!, parseSemver(a.v)!));
      const lastTag = releases[0]?.t ?? null;
      const edit =
        (await sh`git log -1 --format=%H -- ${params.file}`.nothrow().quiet()).stdout.trim() ||
        null;
      if (lastTag && edit) {
        // The later of the two: the edit if it came after the tag.
        const after = await sh`git merge-base --is-ancestor ${lastTag} ${edit}`.nothrow().quiet();
        return after.exitCode === 0
          ? { since: edit, why: `the last edit of ${params.file}` }
          : { since: lastTag, why: lastTag };
      }
      if (lastTag) return { since: lastTag, why: lastTag };
      if (edit) return { since: edit, why: `the last edit of ${params.file}` };
      return { since: null, why: 'the first commit' };
    });

    const commits = await step('read the new commits', async () => {
      const spec = range.since ? [`${range.since}..HEAD`] : [];
      return parseLog(
        (await sh`git log ${spec} --no-merges --format=${LOG_FORMAT}`.quiet()).stdout,
      ).map((c) => parseCommit(c));
    });
    const remote = (await sh`git remote get-url origin`.nothrow().quiet()).stdout.trim();
    const web = remote ? (parseRemote(remote)?.web ?? null) : null;

    const exists = await fs.exists(params.file);
    const doc = exists ? parseChangelog(await fs.read(params.file)) : newChangelog();
    const entries = changelogEntries(commits, {
      dialect: doc.dialect,
      includeMaintenance: params.all,
      web,
    });
    const added = addEntries(doc, entries);
    if (added.length === 0) {
      log(
        commits.length
          ? `Nothing to add: the ${commits.length} commit${commits.length === 1 ? '' : 's'} since ${range.why} ${commits.length === 1 ? 'is' : 'are'} already listed or not user-facing${params.all ? '' : ' (--all includes chores and docs)'}.`
          : `No commits since ${range.why}.`,
      );
      return { added: 0, since: range.since };
    }
    await step(`write ${params.file}`, () => fs.write(params.file, renderChangelog(doc)));
    const n = added.length;
    log(
      `Added ${n} entr${n === 1 ? 'y' : 'ies'} to ${params.file} (commits since ${range.why}${exists ? '' : '; new file'}):`,
    );
    for (const e of added.slice(0, 20)) log(`  ${e.section ? `${e.section}: ` : ''}${e.text}`);
    if (n > 20) log(`  … and ${n - 20} more`);
    return { added: n, since: range.since };
  },
});
