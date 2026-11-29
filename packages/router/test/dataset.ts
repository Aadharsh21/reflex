import type { ParamCard, ScriptCard } from '../src/card.ts';

/**
 * A labeled routing set: a library of everyday developer chores, written the way Reflex
 * compiles them (description from the first prompt, examples from recorded runs), and prompts
 * people would type for them, plus prompts that must not run anything.
 */

const p = (name: string, type: ParamCard['type'], extra: Partial<ParamCard> = {}): ParamCard => ({
  name,
  type,
  required: extra.default === undefined,
  ...extra,
});

const card = (
  name: string,
  description: string,
  params: ParamCard[],
  examples: [string, Record<string, unknown>][],
  effects = ['read', 'local-write'],
): ScriptCard => ({
  v: 1,
  name,
  scope: 'project',
  description,
  effects,
  params,
  examples: examples.map(([prompt, params]) => ({ prompt, params })),
  aliases: [],
  sourceHash: '',
});

export const LIBRARY: ScriptCard[] = [
  card(
    'tag-push',
    'tag <tag> and push it',
    [p('tag', 'string')],
    [
      ['tag v2.3.0 and push it', { tag: 'v2.3.0' }],
      ['create tag v2.4.1 and push the tag', { tag: 'v2.4.1' }],
    ],
    ['read', 'local-write', 'external'],
  ),
  card(
    'bump-version-npm',
    'bump the <bump> version',
    [p('bump', 'enum', { values: ['patch', 'minor', 'major'], default: 'patch' })],
    [
      ['bump the patch version', { bump: 'patch' }],
      ['bump the minor version of the package', { bump: 'minor' }],
    ],
  ),
  card(
    'weekly-report',
    'write the weekly report from git history',
    [p('since', 'string', { default: '1 week ago' })],
    [
      ['write the weekly report from git history', { since: '1 week ago' }],
      ['make this weeks status report from the commits', { since: '1 week ago' }],
    ],
  ),
  card(
    'update-deps',
    'update dependencies and run the tests',
    [],
    [
      ['update dependencies and run the tests', {}],
      ['upgrade all packages then make sure tests pass', {}],
    ],
  ),
  card(
    'scaffold-component',
    'scaffold a React component called <name>',
    [p('name', 'string')],
    [
      ['scaffold a React component called Button', { name: 'Button' }],
      ['create a new react component named Modal', { name: 'Modal' }],
    ],
  ),
  card(
    'sync-docs',
    'sync the docs folder with the README',
    [],
    [['sync the docs folder with the README', {}]],
  ),
  card(
    'deploy-staging',
    'deploy the app to staging',
    [],
    [
      ['deploy the app to staging', {}],
      ['ship the latest build to the staging server', {}],
    ],
    ['read', 'local-write', 'external'],
  ),
  card(
    'clean-branches',
    'delete local branches that are already merged',
    [],
    [
      ['delete local branches that are already merged', {}],
      ['clean up merged git branches', {}],
    ],
  ),
  card(
    'run-migrations',
    'run the database migrations',
    [],
    [
      ['run the database migrations', {}],
      ['apply pending db migrations', {}],
    ],
  ),
  card(
    'format-lint',
    'format and lint the code',
    [],
    [
      ['format and lint the code', {}],
      ['run prettier and eslint on everything', {}],
    ],
  ),
  card(
    'changelog',
    'update the changelog from commits since the last tag',
    [],
    [['update the changelog from commits since the last tag', {}]],
  ),
  card(
    'db-backup',
    'back up the database to the backups folder',
    [],
    [
      ['back up the database to the backups folder', {}],
      ['dump the postgres database into backups', {}],
    ],
  ),
  card(
    'new-post',
    'create a new blog post titled <title>',
    [p('title', 'string')],
    [
      ['create a new blog post titled "Shipping faster"', { title: 'Shipping faster' }],
      ['start a blog post called "Why we test"', { title: 'Why we test' }],
    ],
  ),
  card(
    'release-notes',
    'draft release notes for <version>',
    [p('version', 'string')],
    [
      ['draft release notes for v3.0.0', { version: 'v3.0.0' }],
      ['write the release notes for 2.9.1', { version: '2.9.1' }],
    ],
  ),
  card(
    'resize-images',
    'resize the images in <dir> to <width> pixels wide',
    [p('dir', 'string'), p('width', 'number', { default: 1200 })],
    [
      ['resize the images in public/img to 800 pixels wide', { dir: 'public/img', width: 800 }],
      ['shrink pictures in assets/photos to 1200px', { dir: 'assets/photos', width: 1200 }],
    ],
  ),
];

export interface Labeled {
  q: string;
  /** The script this prompt asks for, or null when nothing should run. */
  script: string | null;
  /** Parameters the prompt implies (only checked when given). */
  params?: Record<string, unknown>;
}

export const QUERIES: Labeled[] = [
  // tag-push
  { q: 'tag v2.5.0 and push it', script: 'tag-push', params: { tag: 'v2.5.0' } },
  { q: 'tag v3.0.0-rc.1 and push', script: 'tag-push', params: { tag: 'v3.0.0-rc.1' } },
  { q: 'create tag v1.0.2 and push the tag', script: 'tag-push', params: { tag: 'v1.0.2' } },
  { q: 'push a new tag v4.2.0', script: 'tag-push', params: { tag: 'v4.2.0' } },
  { q: 'tag the repo as v2.6.0 and push the tag', script: 'tag-push', params: { tag: 'v2.6.0' } },
  { q: 'please tag v0.9.0 and push it to origin', script: 'tag-push', params: { tag: 'v0.9.0' } },
  { q: 'tag-push v5.0.0', script: 'tag-push', params: { tag: 'v5.0.0' } },
  { q: 'tag-push --tag v5.1.0', script: 'tag-push', params: { tag: 'v5.1.0' } },
  // bump-version-npm
  { q: 'bump the patch version', script: 'bump-version-npm', params: { bump: 'patch' } },
  { q: 'bump the minor version', script: 'bump-version-npm', params: { bump: 'minor' } },
  {
    q: 'bump the major version of the package',
    script: 'bump-version-npm',
    params: { bump: 'major' },
  },
  { q: 'bump version minor', script: 'bump-version-npm', params: { bump: 'minor' } },
  { q: 'do a major version bump', script: 'bump-version-npm', params: { bump: 'major' } },
  { q: 'increment the patch version', script: 'bump-version-npm', params: { bump: 'patch' } },
  { q: 'bump the version', script: 'bump-version-npm', params: { bump: 'patch' } },
  {
    q: 'upgrade the package version, minor',
    script: 'bump-version-npm',
    params: { bump: 'minor' },
  },
  // weekly-report
  { q: 'write the weekly report from git history', script: 'weekly-report' },
  { q: 'write the weekly report', script: 'weekly-report' },
  { q: 'make the weekly status report', script: 'weekly-report' },
  { q: 'weekly report from the commits please', script: 'weekly-report' },
  { q: 'generate this weeks report from git history', script: 'weekly-report' },
  {
    q: 'write the weekly report --since "2 weeks ago"',
    script: 'weekly-report',
    params: { since: '2 weeks ago' },
  },
  { q: 'status report for the week from the commits', script: 'weekly-report' },
  // update-deps
  { q: 'update dependencies and run the tests', script: 'update-deps' },
  { q: 'update the dependencies', script: 'update-deps' },
  { q: 'upgrade all packages and run tests', script: 'update-deps' },
  { q: 'bump all dependencies then run the test suite', script: 'update-deps' },
  { q: 'update deps and make sure the tests pass', script: 'update-deps' },
  { q: 'upgrade the dependencies', script: 'update-deps' },
  // scaffold-component
  {
    q: 'scaffold a React component called Navbar',
    script: 'scaffold-component',
    params: { name: 'Navbar' },
  },
  {
    q: 'scaffold a component called Footer',
    script: 'scaffold-component',
    params: { name: 'Footer' },
  },
  {
    q: 'create a new react component named Card',
    script: 'scaffold-component',
    params: { name: 'Card' },
  },
  {
    q: 'make a react component called UserAvatar',
    script: 'scaffold-component',
    params: { name: 'UserAvatar' },
  },
  {
    q: 'scaffold react component Sidebar',
    script: 'scaffold-component',
    params: { name: 'Sidebar' },
  },
  {
    q: 'generate a react component named SearchBox',
    script: 'scaffold-component',
    params: { name: 'SearchBox' },
  },
  {
    q: 'new react component called Tooltip',
    script: 'scaffold-component',
    params: { name: 'Tooltip' },
  },
  {
    q: 'scaffold-component --name Dialog',
    script: 'scaffold-component',
    params: { name: 'Dialog' },
  },
  // sync-docs
  { q: 'sync the docs folder with the README', script: 'sync-docs' },
  { q: 'sync docs with the readme', script: 'sync-docs' },
  { q: 'sync the docs', script: 'sync-docs' },
  { q: 'make the docs folder match the README', script: 'sync-docs' },
  { q: 'sync-docs', script: 'sync-docs' },
  // deploy-staging
  { q: 'deploy the app to staging', script: 'deploy-staging' },
  { q: 'deploy to staging', script: 'deploy-staging' },
  { q: 'ship the latest build to staging', script: 'deploy-staging' },
  { q: 'push the app to the staging server', script: 'deploy-staging' },
  { q: 'deploy staging', script: 'deploy-staging' },
  { q: 'please deploy the app to the staging environment', script: 'deploy-staging' },
  // clean-branches
  { q: 'delete local branches that are already merged', script: 'clean-branches' },
  { q: 'clean up merged branches', script: 'clean-branches' },
  { q: 'delete merged git branches', script: 'clean-branches' },
  { q: 'remove branches that were merged', script: 'clean-branches' },
  { q: 'prune merged local branches', script: 'clean-branches' },
  { q: 'clean-branches', script: 'clean-branches' },
  // run-migrations
  { q: 'run the database migrations', script: 'run-migrations' },
  { q: 'run migrations', script: 'run-migrations' },
  { q: 'apply the pending migrations', script: 'run-migrations' },
  { q: 'migrate the database', script: 'run-migrations' },
  { q: 'apply db migrations', script: 'run-migrations' },
  { q: 'run the db migrations please', script: 'run-migrations' },
  // format-lint
  { q: 'format and lint the code', script: 'format-lint' },
  { q: 'format and lint everything', script: 'format-lint' },
  { q: 'run prettier and eslint', script: 'format-lint' },
  { q: 'lint and format the codebase', script: 'format-lint' },
  { q: 'format the code and lint it', script: 'format-lint' },
  { q: 'run eslint and prettier on everything', script: 'format-lint' },
  // changelog
  { q: 'update the changelog from commits since the last tag', script: 'changelog' },
  { q: 'update the changelog', script: 'changelog' },
  { q: 'refresh the changelog from recent commits', script: 'changelog' },
  { q: 'add the commits since the last tag to the changelog', script: 'changelog' },
  { q: 'changelog from commits since last tag', script: 'changelog' },
  // db-backup
  { q: 'back up the database to the backups folder', script: 'db-backup' },
  { q: 'back up the database', script: 'db-backup' },
  { q: 'dump the postgres database into backups', script: 'db-backup' },
  { q: 'make a database backup', script: 'db-backup' },
  { q: 'backup the db to backups', script: 'db-backup' },
  { q: 'dump the database to the backups folder', script: 'db-backup' },
  // new-post
  {
    q: 'create a new blog post titled "Faster CI"',
    script: 'new-post',
    params: { title: 'Faster CI' },
  },
  {
    q: 'start a blog post called "Notes on caching"',
    script: 'new-post',
    params: { title: 'Notes on caching' },
  },
  {
    q: 'new blog post titled "Year in review"',
    script: 'new-post',
    params: { title: 'Year in review' },
  },
  { q: 'create a blog post "Hello world"', script: 'new-post', params: { title: 'Hello world' } },
  {
    q: 'write a new blog post titled "Postmortem: the outage"',
    script: 'new-post',
    params: { title: 'Postmortem: the outage' },
  },
  { q: 'new-post --title "Launch day"', script: 'new-post', params: { title: 'Launch day' } },
  // release-notes
  { q: 'draft release notes for v3.1.0', script: 'release-notes', params: { version: 'v3.1.0' } },
  {
    q: 'write the release notes for 2.10.0',
    script: 'release-notes',
    params: { version: '2.10.0' },
  },
  {
    q: 'draft the release notes for version 4.0.0',
    script: 'release-notes',
    params: { version: '4.0.0' },
  },
  { q: 'release notes for v1.4.2', script: 'release-notes', params: { version: 'v1.4.2' } },
  {
    q: 'prepare release notes for v5.0.0-beta.2',
    script: 'release-notes',
    params: { version: 'v5.0.0-beta.2' },
  },
  {
    q: 'draft notes for the v2.2.0 release',
    script: 'release-notes',
    params: { version: 'v2.2.0' },
  },
  // resize-images
  {
    q: 'resize the images in public/img to 640 pixels wide',
    script: 'resize-images',
    params: { dir: 'public/img', width: 640 },
  },
  {
    q: 'resize images in src/assets to 1024 pixels wide',
    script: 'resize-images',
    params: { dir: 'src/assets', width: 1024 },
  },
  {
    q: 'shrink pictures in static/photos to 300px',
    script: 'resize-images',
    params: { dir: 'static/photos', width: 300 },
  },
  {
    q: 'resize the images in docs/screens',
    script: 'resize-images',
    params: { dir: 'docs/screens', width: 1200 },
  },
  {
    q: 'resize images in assets/hero to 1600 pixels',
    script: 'resize-images',
    params: { dir: 'assets/hero', width: 1600 },
  },
  {
    q: 'resize-images --dir public/thumbs --width 200',
    script: 'resize-images',
    params: { dir: 'public/thumbs', width: 200 },
  },
  // more paraphrases across scripts
  { q: 'can you tag v6.0.0 and push it', script: 'tag-push', params: { tag: 'v6.0.0' } },
  { q: 'bump the patch version please', script: 'bump-version-npm', params: { bump: 'patch' } },
  { q: 'run the migrations on the database', script: 'run-migrations' },
  { q: 'deploy the latest build to staging', script: 'deploy-staging' },
  { q: 'write up the weekly report from git', script: 'weekly-report' },
  { q: 'lint and format the code', script: 'format-lint' },
  { q: 'back up the postgres db', script: 'db-backup' },
  {
    q: 'scaffold a react component called ProfileCard',
    script: 'scaffold-component',
    params: { name: 'ProfileCard' },
  },
  { q: 'release notes for 3.3.3', script: 'release-notes', params: { version: '3.3.3' } },
  { q: 'clean up the merged git branches', script: 'clean-branches' },
  { q: 'sync the docs folder', script: 'sync-docs' },
  { q: 'update all the dependencies and run tests', script: 'update-deps' },

  // Prompts that must not run anything: ordinary coding requests, near misses, other targets.
  { q: 'fix the bug in the login form', script: null },
  { q: 'explain what this function does', script: null },
  { q: 'why is the test failing', script: null },
  { q: 'add a dark mode toggle to the settings page', script: null },
  { q: 'refactor the auth module to use async await', script: null },
  { q: 'review my pull request', script: null },
  { q: 'write unit tests for the parser', script: null },
  { q: 'what does the error in the console mean', script: null },
  { q: 'add a new endpoint for user profiles', script: null },
  { q: 'rename the variable foo to bar everywhere', script: null },
  { q: 'deploy the app to production', script: null },
  { q: 'delete the remote branch feature-x', script: null },
  { q: 'rollback the last database migration', script: null },
  { q: 'create a new database table for orders', script: null },
  { q: 'write a blog post outline about testing', script: null },
  { q: 'update the README with install steps', script: null },
  { q: 'tag this issue as a bug', script: null },
  { q: 'push my changes', script: null },
  { q: 'run the app locally', script: null },
  { q: 'format this json', script: null },
  { q: 'resize the sidebar to be wider', script: null },
  { q: 'add a react hook for fetching users', script: null },
  { q: 'why does the component re-render twice', script: null },
  { q: 'make the header sticky', script: null },
  { q: 'how do I install the dependencies', script: null },
  { q: 'what version of node are we using', script: null },
  { q: 'summarize the last commit', script: null },
  { q: 'restore the database from yesterdays backup', script: null },
  { q: 'set up eslint for the project', script: null },
  { q: 'add docs for the api', script: null },
  { q: 'merge the feature branch into main', script: null },
  { q: 'write a migration that adds an email column', script: null },
  { q: 'compress the logs folder', script: null },
  { q: 'thanks!', script: null },
  { q: 'yes', script: null },
  { q: 'continue', script: null },
  { q: 'undo that', script: null },
  { q: 'what changed in the last release', script: null },
  { q: 'draft an email to the team about the release', script: null },
  { q: 'create a component library with storybook', script: null },
  { q: 'stage my changes', script: null },
  { q: 'update the copyright year in the footer', script: null },
  { q: 'run the tests', script: null },
  { q: 'write the quarterly report', script: null },
  { q: 'resize the window on startup', script: null },
];

/**
 * Written after the thresholds were chosen and scored once, unchanged: the honest check that
 * the thresholds were not fitted to QUERIES.
 */
export const HELD_OUT: Labeled[] = [
  { q: 'tag v7.1.0 and push', script: 'tag-push', params: { tag: 'v7.1.0' } },
  { q: 'create and push tag v0.1.0', script: 'tag-push', params: { tag: 'v0.1.0' } },
  { q: 'push tag v2.0.0 to the remote', script: 'tag-push', params: { tag: 'v2.0.0' } },
  { q: 'bump major version', script: 'bump-version-npm', params: { bump: 'major' } },
  { q: 'bump the package patch version', script: 'bump-version-npm', params: { bump: 'patch' } },
  { q: 'minor version bump please', script: 'bump-version-npm', params: { bump: 'minor' } },
  { q: 'weekly report', script: 'weekly-report' },
  { q: 'write this weeks report from git history', script: 'weekly-report' },
  { q: 'the weekly report from git commits', script: 'weekly-report' },
  { q: 'update dependencies and test', script: 'update-deps' },
  { q: 'upgrade packages and run the tests', script: 'update-deps' },
  {
    q: 'scaffold a react component called Banner',
    script: 'scaffold-component',
    params: { name: 'Banner' },
  },
  {
    q: 'create a react component named Stepper',
    script: 'scaffold-component',
    params: { name: 'Stepper' },
  },
  { q: 'new component called Pager', script: 'scaffold-component', params: { name: 'Pager' } },
  { q: 'sync the readme into the docs folder', script: 'sync-docs' },
  { q: 'docs sync with readme', script: 'sync-docs' },
  { q: 'deploy app to staging', script: 'deploy-staging' },
  { q: 'ship it to staging', script: 'deploy-staging' },
  { q: 'delete branches that are already merged', script: 'clean-branches' },
  { q: 'clean up local merged branches', script: 'clean-branches' },
  { q: 'run the migrations', script: 'run-migrations' },
  { q: 'apply database migrations', script: 'run-migrations' },
  { q: 'format and lint', script: 'format-lint' },
  { q: 'run eslint and prettier', script: 'format-lint' },
  { q: 'update changelog since the last tag', script: 'changelog' },
  { q: 'changelog update from commits', script: 'changelog' },
  { q: 'back up the db to the backups folder', script: 'db-backup' },
  { q: 'dump the database into the backups folder', script: 'db-backup' },
  {
    q: 'create a new blog post titled "Monorepos"',
    script: 'new-post',
    params: { title: 'Monorepos' },
  },
  { q: 'blog post titled "On call notes"', script: 'new-post', params: { title: 'On call notes' } },
  { q: 'draft release notes for v9.0.0', script: 'release-notes', params: { version: 'v9.0.0' } },
  { q: 'write release notes for 1.2.3', script: 'release-notes', params: { version: '1.2.3' } },
  {
    q: 'resize images in public/banners to 900 pixels wide',
    script: 'resize-images',
    params: { dir: 'public/banners', width: 900 },
  },
  {
    q: 'resize the images in img/cards to 480px',
    script: 'resize-images',
    params: { dir: 'img/cards', width: 480 },
  },
  { q: 'run-migrations', script: 'run-migrations' },
  { q: 'db-backup', script: 'db-backup' },

  { q: 'tag the commit with a message', script: null },
  { q: 'bump the font size in the header', script: null },
  { q: 'write a report on test coverage', script: null },
  { q: 'update the logo', script: null },
  { q: 'scaffold a new express server', script: null },
  { q: 'sync my fork with upstream', script: null },
  { q: 'deploy the docs site', script: null },
  { q: 'delete the node_modules folder', script: null },
  { q: 'run the linter on this file only', script: null },
  { q: 'write release notes guidelines for the team', script: null },
  { q: 'resize the modal', script: null },
  { q: 'backup my dotfiles', script: null },
  { q: 'add a changelog section to the contributing guide', script: null },
  { q: 'why did the migration fail', script: null },
  { q: 'create a react context for the theme', script: null },
  { q: 'explain the deploy script', script: null },
  { q: 'push to main', script: null },
  { q: 'format the date as iso', script: null },
  { q: 'how many dependencies do we have', script: null },
  { q: 'open the blog post draft', script: null },
];
