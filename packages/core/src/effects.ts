import {
  allCommands,
  argv,
  type CommandList,
  type SimpleCommand,
  tryParseBash,
  type Word,
} from './bash.ts';
import { inlineCode, readCode } from './inline-code.ts';

/**
 * Effect classes, from harmless to dangerous.
 * - pure: computes only
 * - read: reads local files, env, git state, or does a network GET
 * - local-write: changes files in the workspace (undoable with a snapshot)
 * - unknown: could do anything; treated like external until proven otherwise
 * - external: network writes, git push, publish, deploy, messages, payments
 */
export type EffectClass = 'pure' | 'read' | 'local-write' | 'unknown' | 'external';

export const EFFECT_ORDER: readonly EffectClass[] = [
  'pure',
  'read',
  'local-write',
  'unknown',
  'external',
];

/** The more dangerous of two effects. */
export function maxEffect(a: EffectClass, b: EffectClass): EffectClass {
  return EFFECT_ORDER.indexOf(a) >= EFFECT_ORDER.indexOf(b) ? a : b;
}

/** True when running this effect needs a confirmation (or an explicit unattended allowance). */
export function needsConfirmation(e: EffectClass): boolean {
  return e === 'external' || e === 'unknown';
}

export interface CommandEffect {
  argv: string[];
  effect: EffectClass;
  reason: string;
}

export interface ShellEffect {
  effect: EffectClass;
  commands: CommandEffect[];
  parsed: boolean;
}

type Rule = (args: string[]) => [EffectClass, string] | EffectClass;

const PURE = new Set(
  'echo printf true false test [ expr basename dirname seq sleep cd pwd export unset set shift exit return printenv env date whoami id hostname uname which type command hash alias true :'.split(
    ' ',
  ),
);
const READ = new Set(
  'cat head tail less more grep egrep fgrep rg ag ack find fd ls ll tree du df stat file wc sort uniq cut tr awk jq yq diff cmp comm column nl od xxd hexdump strings md5sum sha1sum sha256sum shasum cksum realpath readlink ps top htop lsof free uptime history man tldr git-log nproc locale tty'.split(
    ' ',
  ),
);
const LOCAL_WRITE = new Set(
  'rm rmdir mv cp mkdir touch chmod chown chgrp ln tee truncate patch unzip gunzip gzip bzip2 xz zip install shred dos2unix'.split(
    ' ',
  ),
);
const EXTERNAL = new Set(
  'ssh scp sftp ftp telnet nc netcat mail sendmail mutt twine vercel netlify firebase flyctl fly heroku wrangler surge'.split(
    ' ',
  ),
);
const UNKNOWN = new Set(
  'bash sh zsh fish pwsh powershell cmd source . eval exec make cmake just task xdg-open open start kill pkill killall reboot shutdown crontab'.split(
    ' ',
  ),
);

/** Package-manager scripts whose names suggest they reach the outside world. */
const EXTERNAL_SCRIPT = /(?:deploy|publish|release|push|upload|ship)/i;

function flagValue(args: string[], ...names: string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    for (const n of names) {
      if (a === n) return args[i + 1];
      if (a.startsWith(`${n}=`)) return a.slice(n.length + 1);
      if (n.length === 2 && a.startsWith(n) && !a.startsWith('--')) return a.slice(2);
    }
  }
  return undefined;
}

function has(args: string[], ...flags: string[]): boolean {
  return args.some((a) => flags.some((f) => a === f || a.startsWith(`${f}=`)));
}

/** First non-flag argument. */
function sub(args: string[], skipWithValue: string[] = []): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (skipWithValue.includes(a)) {
      i++;
      continue;
    }
    if (!a.startsWith('-')) return a;
  }
  return undefined;
}

/** `git tag` and `git branch` options that make the command a listing, whatever names follow. */
const LISTS_REFS =
  /^(?:-l|--list|-n\d*|--(?:no-)?(?:contains|merged)(?:=.*)?|--points-at(?:=.*)?)$/;
const listsTags = (rest: string[]) =>
  rest.some((a) => LISTS_REFS.test(a) || a === '-v' || a === '--verify');
const listsBranches = (rest: string[]) =>
  rest.some((a) => (LISTS_REFS.test(a) && !a.startsWith('-n')) || a === '--show-current');

/**
 * The tag or branch that `git tag <args>` or `git branch <args>` makes, if it makes one.
 * `git tag -n v1.0.0` and `git branch --contains main` only look at refs that already exist.
 */
export function createdRef(kind: 'tag' | 'branch', rest: string[]): string | undefined {
  if (kind === 'tag') {
    if (listsTags(rest) || has(rest, '-d', '--delete')) return undefined;
    // `-m <message>`, also as `-am <message>`: the message is not the tag's name.
    const values = rest.filter(
      (a) =>
        /^-[asf]*[mFu]$/.test(a) ||
        ['--message', '--file', '--local-user', '--cleanup', '--trailer'].includes(a),
    );
    return sub(rest, values);
  }
  const other =
    /^-(?:d|D|m|M|-delete|-move|a|r|u|-set-upstream-to(?:=.*)?|-unset-upstream|-edit-description)$/;
  if (listsBranches(rest) || rest.some((a) => other.test(a))) return undefined;
  return sub(rest);
}

const git: Rule = (args) => {
  const s = sub(args, ['-C', '-c', '--git-dir', '--work-tree']) ?? '';
  const rest = args.slice(args.indexOf(s) + 1);
  if (has(rest, '--output')) return 'local-write'; // git diff, log and show can write a file
  switch (s) {
    case 'push':
      return ['external', 'git push sends commits to a remote'];
    case 'send-email':
    case 'request-pull':
      return 'external';
    case 'status':
    case 'log':
    case 'diff':
    case 'show':
    case 'rev-parse':
    case 'describe':
    case 'blame':
    case 'ls-files':
    case 'ls-remote':
    case 'shortlog':
    case 'grep':
    case 'rev-list':
    case 'cat-file':
    case 'show-ref':
    case 'for-each-ref':
    case 'merge-base':
    case 'name-rev':
    case 'whatchanged':
    case 'fetch':
    case 'version':
    case 'help':
    case 'check-ignore':
    case 'cherry':
    case 'var':
    case 'count-objects':
    case 'check-ref-format':
    case 'merge-tree':
      return 'read';
    case 'symbolic-ref':
      // One name reads the ref; a second argument (or --delete) changes it.
      return has(rest, '-d', '--delete') || rest.filter((a) => !a.startsWith('-')).length > 1
        ? 'local-write'
        : 'read';
    case 'branch':
      return has(rest, '-d', '-D', '-m', '-M', '--delete', '--move', '-c', '-C') ||
        (rest.some((a) => !a.startsWith('-')) && !listsBranches(rest))
        ? 'local-write'
        : 'read';
    case 'tag':
      return has(rest, '-d', '--delete') ||
        (rest.some((a) => !a.startsWith('-')) && !listsTags(rest))
        ? 'local-write'
        : 'read';
    case 'remote':
      return ['add', 'remove', 'rm', 'rename', 'set-url'].includes(sub(rest) ?? '')
        ? 'local-write'
        : 'read';
    case 'reflog':
      return ['expire', 'delete'].includes(sub(rest) ?? '') ? 'local-write' : 'read';
    case 'stash':
      return ['list', 'show'].includes(sub(rest) ?? '') ? 'read' : 'local-write';
    case 'config':
      if (
        rest.some((a) =>
          /^(?:--(?:unset(?:-all)?|add|replace-all|(?:remove|rename)-section|edit)|-e)$/.test(a),
        )
      )
        return 'local-write';
      return has(rest, '--get', '--list', '-l', '--get-all') ||
        rest.filter((a) => !a.startsWith('-')).length <= 1
        ? 'read'
        : 'local-write';
    case 'worktree':
      return sub(rest) === 'list' ? 'read' : 'local-write';
    case '':
      return 'read';
    default:
      // add, commit, checkout, switch, merge, rebase, reset, restore, rm, mv, init, clone,
      // pull, cherry-pick, revert, am, apply, clean, gc, submodule ...
      return 'local-write';
  }
};

const packageManager: Rule = (args) => {
  const s = sub(args, ['--filter', '-F', '-C', '--dir', '--prefix', '-w', '--workspace']) ?? '';
  const rest = args.slice(args.indexOf(s) + 1);
  switch (s) {
    case 'publish':
    case 'unpublish':
    case 'deprecate':
    case 'login':
    case 'adduser':
    case 'logout':
    case 'owner':
    case 'access':
    case 'dist-tag':
    case 'token':
      return ['external', `${s} talks to the registry`];
    case 'view':
    case 'info':
    case 'show':
    case 'ls':
    case 'list':
    case 'outdated':
    case 'audit':
    case 'why':
    case 'explain':
    case 'search':
    case 'whoami':
    case 'config':
    case 'get':
    case 'help':
    case 'root':
    case 'bin':
    case 'prefix':
    case 'licenses':
    case 'doctor':
    case 'pack':
      return s === 'pack' ? 'local-write' : 'read';
    case 'run':
    case 'run-script': {
      const script = sub(rest) ?? '';
      return EXTERNAL_SCRIPT.test(script)
        ? ['external', `script "${script}" looks like a release step`]
        : 'local-write';
    }
    case 'npm':
      // yarn berry: `yarn npm publish`, `yarn npm login`
      return packageManager(rest);
    case 'exec':
    case 'dlx':
    case 'x':
      return classifyArgv(rest.filter((a, i) => i > 0 || a !== '--'));
    case '':
      return 'local-write';
    default:
      // install, i, ci, add, remove, update, version, test, build, start, init, create, link ...
      return EXTERNAL_SCRIPT.test(s)
        ? ['external', `script "${s}" looks like a release step`]
        : 'local-write';
  }
};

const npx: Rule = (args) => {
  const rest = args.filter((a) => !['-y', '--yes', '--no-install', '-p', '--package'].includes(a));
  return classifyArgv(rest);
};

const docker: Rule = (args) => {
  let s = sub(args) ?? '';
  let rest = args.slice(args.indexOf(s) + 1);
  if (s === 'compose' || s === 'image' || s === 'container' || s === 'buildx') {
    const inner = sub(rest) ?? '';
    rest = rest.slice(rest.indexOf(inner) + 1);
    s = inner;
  }
  if (['push', 'login', 'logout'].includes(s)) return 'external';
  if (
    [
      'ps',
      'images',
      'logs',
      'inspect',
      'version',
      'info',
      'ls',
      'top',
      'stats',
      'history',
      'config',
      'port',
      'events',
    ].includes(s)
  ) {
    return 'read';
  }
  return 'local-write';
};

const gh: Rule = (args) => {
  const group = sub(args) ?? '';
  const rest = args.slice(args.indexOf(group) + 1);
  const action = sub(rest) ?? '';
  if (group === 'api') {
    const method = (flagValue(rest, '-X', '--method') ?? '').toUpperCase();
    const hasFields = has(rest, '-f', '-F', '--field', '--raw-field', '--input');
    if (method && method !== 'GET') return ['external', `gh api ${method}`];
    if (!method && hasFields) return ['external', 'gh api with fields defaults to POST'];
    return 'read';
  }
  if (group === 'auth') return action === 'status' || action === 'token' ? 'read' : 'external';
  const reads = [
    'view',
    'list',
    'status',
    'diff',
    'checks',
    'search',
    'watch',
    'download',
    'browse',
    'ls',
  ];
  if (group === 'repo' && action === 'clone') return 'local-write';
  if (group === 'pr' && action === 'checkout') return 'local-write';
  if (group === 'run' && action === 'download') return 'local-write';
  if (
    reads.includes(action) ||
    group === 'search' ||
    group === 'status' ||
    group === 'help' ||
    group === ''
  ) {
    return 'read';
  }
  return ['external', `gh ${group} ${action} changes GitHub`];
};

const curl: Rule = (args) => {
  const method = (flagValue(args, '-X', '--request') ?? '').toUpperCase();
  if (method && !['GET', 'HEAD', 'OPTIONS'].includes(method)) return ['external', `curl ${method}`];
  if (
    has(
      args,
      '-d',
      '--data',
      '--data-raw',
      '--data-binary',
      '--data-urlencode',
      '-F',
      '--form',
      '-T',
      '--upload-file',
      '--json',
    )
  ) {
    return ['external', 'curl sends a request body'];
  }
  if (args.some((a) => /^-[a-zA-Z]*[dFT]/.test(a) && !a.startsWith('--')))
    return ['external', 'curl sends a request body'];
  if (has(args, '-o', '--output', '-O', '--remote-name')) return 'local-write';
  return 'read';
};

const wget: Rule = (args) => {
  if (
    args.some((a) => /^--post-(?:data|file)/.test(a)) ||
    /^(?:POST|PUT|PATCH|DELETE)$/i.test(flagValue(args, '--method') ?? '')
  ) {
    return 'external';
  }
  if (has(args, '-O', '--output-document') && flagValue(args, '-O', '--output-document') === '-')
    return 'read';
  if (has(args, '--spider')) return 'read';
  return 'local-write';
};

const kubectl: Rule = (args) => {
  const s = sub(args, ['-n', '--namespace', '--context', '-l']) ?? '';
  if (
    [
      'get',
      'describe',
      'logs',
      'top',
      'explain',
      'version',
      'api-resources',
      'api-versions',
      'cluster-info',
      'auth',
      'diff',
    ].includes(s)
  )
    return 'read';
  if (s === 'config') {
    const a = sub(args.slice(args.indexOf(s) + 1)) ?? '';
    return a.startsWith('view') || a.startsWith('get') || a === 'current-context'
      ? 'read'
      : 'local-write';
  }
  return ['external', `kubectl ${s} changes the cluster`];
};

const terraform: Rule = (args) => {
  const s = sub(args) ?? '';
  if (
    ['apply', 'destroy', 'import', 'taint', 'untaint', 'login', 'logout', 'force-unlock'].includes(
      s,
    )
  )
    return 'external';
  if (s === 'state')
    return ['list', 'show', 'pull'].includes(sub(args.slice(args.indexOf(s) + 1)) ?? '')
      ? 'read'
      : 'external';
  if (['plan', 'validate', 'show', 'output', 'version', 'providers', 'graph'].includes(s))
    return 'read';
  if (s === 'fmt') return has(args, '-check') ? 'read' : 'local-write';
  return 'local-write';
};

const helm: Rule = (args) => {
  const s = sub(args) ?? '';
  if (['install', 'upgrade', 'uninstall', 'delete', 'rollback', 'push', 'registry'].includes(s))
    return 'external';
  if (
    [
      'template',
      'lint',
      'list',
      'ls',
      'status',
      'get',
      'history',
      'show',
      'search',
      'version',
      'env',
    ].includes(s)
  )
    return 'read';
  return 'local-write';
};

const cloudCli: Rule = (args) => {
  const words = args.filter((a) => !a.startsWith('-'));
  const verb = words.find((w) => /^(?:describe|get|list|ls|show|wait|help|version|whoami)/.test(w));
  if (words[0] === 's3' || words[0] === 'storage') {
    const op = words[1] ?? '';
    if (op === 'ls') return 'read';
    if (op === 'cp' || op === 'mv' || op === 'sync') {
      const dest = words[words.length - 1] ?? '';
      return /^(?:s3|gs):\/\//.test(dest) ? 'external' : 'local-write';
    }
    return 'external';
  }
  if (words.includes('configure') || words.includes('config')) return 'local-write';
  return verb ? 'read' : 'external';
};

/** sed edits in place with `-i`, and its own `w` and `e` commands write files and run programs. */
const sed: Rule = (args) => {
  const scripts = args.filter((a) => !a.startsWith('-') || a.startsWith('-e'));
  if (scripts.some((a) => /s([/|#,@:!]).*?\1.*?\1[gpiIm0-9]*e[gpiIm0-9]*\s*$/.test(a)))
    return ['unknown', 'the sed `e` flag runs a command'];
  const writes = (a: string) =>
    /^(?:[\d,$~+! ]|\/[^/]*\/)*[wW]\s+\S/.test(a) ||
    /s([/|#,@:!]).*?\1.*?\1[gpiIm0-9]*w\s+\S/.test(a);
  return args.some((a) => /^-[nErsuz]*i/.test(a) || /^--in-place(?:=|$)/.test(a)) ||
    scripts.some(writes)
    ? 'local-write'
    : 'read';
};
/** awk programs can write files (`print > "f"`) and run commands (`system()`, pipes). */
const awk: Rule = (args) => {
  if (args.some((a) => a.startsWith('-f') || a.startsWith('--file')))
    return ['unknown', 'runs an awk program from a file'];
  const program = args.join('\n').replace(/"(?:[^"\\]|\\.)*"/g, '""');
  if (/\bsystem\s*\(|(?<!\|)\|(?!\|)/.test(program))
    return ['unknown', 'the awk program runs a command'];
  return has(args, '-i') || /\bprintf?\b[^;}\n]*>/.test(program) ? 'local-write' : 'read';
};
/** find reads, except for the actions that delete, write a file or run a command per match. */
const find: Rule = (args) => {
  let worst: [EffectClass, string] = args.some((a) => /^-(?:delete|fprint0?|fprintf|fls)$/.test(a))
    ? ['local-write', 'find changes files']
    : ['read', 'find'];
  args.forEach((a, i) => {
    if (!/^-(?:exec|execdir|ok|okdir)$/.test(a)) return;
    const rest = args.slice(i + 1);
    const end = rest.findIndex((x) => x === ';' || x === '\\;' || x === '+');
    const inner = classifyArgv(end === -1 ? rest : rest.slice(0, end));
    if (maxEffect(worst[0], inner[0]) !== worst[0]) worst = inner;
  });
  return worst;
};
const fd: Rule = (args) => {
  const i = args.findIndex((a) => /^(?:-x|-X|--exec|--exec-batch)$/.test(a));
  if (i === -1) return args.some((a) => /^--exec/.test(a)) ? 'unknown' : 'read';
  const inner = classifyArgv(args.slice(i + 1));
  return inner[0] === 'pure' ? 'read' : inner;
};
/** Reads its input, but a second file name is where it writes. */
const secondFileIsOutput: Rule = (args) =>
  args.filter((a) => !a.startsWith('-') && !/^\d+$/.test(a)).length > 1 ? 'local-write' : 'read';
const tsc: Rule = (args) =>
  has(args, '--noEmit', '--version', '-v', '--help', '--showConfig') ? 'read' : 'local-write';
const formatter: Rule = (args) =>
  has(args, '--write', '-w', '--fix', '--apply', '--apply-unsafe') ? 'local-write' : 'read';
/** `ruff format` rewrites files unless asked only to check; `ruff check` only with `--fix`. */
const ruff: Rule = (args) =>
  sub(args) === 'format'
    ? has(args, '--check', '--diff')
      ? 'read'
      : 'local-write'
    : formatter(args);
/** Build tools with a known lifecycle: publishing goals are external, the rest stay local. */
const PUBLISH_GOAL = /(?:^|[:-])(?:deploy|publish|release|upload)/i;
const buildTool =
  (name: string): Rule =>
  (args) => {
    const goals = args.filter((a) => !a.startsWith('-'));
    const pub = goals.find((g) => PUBLISH_GOAL.test(g));
    if (pub) return ['external', `${name} ${pub} publishes`];
    return goals.length === 0 && !has(args, '--version', '-v', '--help', '-h')
      ? ['unknown', `${name} with no goal runs the default`]
      : 'local-write';
  };
const dotnet: Rule = (args) => {
  const s = sub(args) ?? '';
  const rest = args.slice(args.indexOf(s) + 1);
  if (s === 'nuget' && ['push', 'delete'].includes(sub(rest) ?? ''))
    return ['external', `dotnet nuget ${sub(rest)} talks to the feed`];
  if (['run', 'exec', 'tool', ''].includes(s)) return ['unknown', 'runs arbitrary code'];
  if (['--version', '--info', '--list-sdks', '--list-runtimes', 'list'].includes(s)) return 'read';
  return 'local-write';
};
const bundle: Rule = (args) => {
  const s = sub(args) ?? '';
  if (s === 'exec') return classifyArgv(args.slice(args.indexOf(s) + 1));
  if (['list', 'show', 'outdated', 'info', 'check', 'version'].includes(s)) return 'read';
  return 'local-write';
};
const linter: Rule = (args) => (has(args, '--install-types') ? 'local-write' : 'read');
const tar: Rule = (args) => {
  const first = args[0] ?? '';
  return /x|c|r|u/.test(first.replace(/^-/, '')) || has(args, '--extract', '--create', '-x', '-c')
    ? 'local-write'
    : 'read';
};
const rsync: Rule = (args) =>
  args.some((a) => /^[^/\s]+@?[^/\s]*:/.test(a) && !/^[A-Za-z]:[\\/]/.test(a))
    ? 'external'
    : 'local-write';
const pip: Rule = (args) => {
  const s = sub(args) ?? '';
  if (
    ['list', 'show', 'freeze', 'check', 'search', 'help', 'config', 'debug', 'inspect'].includes(s)
  )
    return 'read';
  return 'local-write';
};
const cargo: Rule = (args) => {
  const s = sub(args) ?? '';
  if (['publish', 'login', 'logout', 'owner', 'yank'].includes(s)) return 'external';
  if (
    [
      'check',
      'tree',
      'metadata',
      'search',
      'version',
      'help',
      'verify-project',
      'locate-project',
    ].includes(s)
  )
    return 'read';
  return 'local-write';
};
const goTool: Rule = (args) => {
  const s = sub(args) ?? '';
  if (['version', 'env', 'list', 'doc', 'vet', 'help'].includes(s)) return 'read';
  return 'local-write';
};
const LOCAL_CODE = 'code that only works on local files';
/** `node -e '...'` or `python3 -c '...'` whose code only works on local files, or null. */
const localCode = (args: string[]): [EffectClass, string] | null => {
  const code = inlineCode(args)?.code;
  const reading = code ? readCode(code, args[0] === 'node' ? 'node' : 'python') : null;
  return reading && [reading.effect, LOCAL_CODE];
};
const python: Rule = (args) => {
  const code = localCode(['python', ...args]);
  if (code) return code;
  if (has(args, '--version', '-V')) return 'read';
  const m = args.indexOf('-m');
  if (m !== -1) {
    const mod = args[m + 1] ?? '';
    if (mod === 'pip') return pip(args.slice(m + 2));
    if (mod === 'pytest' || mod === 'unittest' || mod === 'mypy') return 'local-write';
    if (mod === 'json.tool') return 'read';
    if (mod === 'twine') return 'external';
  }
  return ['unknown', 'runs arbitrary code'];
};
const node: Rule = (args) =>
  args.length === 1 && has(args, '--version', '-v', '--help', '-h')
    ? 'read'
    : // Node's built-in test runner, classed like every other test runner (vitest, pytest).
      args[0] === '--test'
      ? 'local-write'
      : (localCode(['node', ...args]) ?? ['unknown', 'runs arbitrary code']);
const testRunner: Rule = (args) =>
  has(args, '--version', '--help', '--list', '--listTests') ? 'read' : 'local-write';
const gem: Rule = (args) => {
  const s = sub(args) ?? '';
  if (['push', 'yank', 'owner', 'signin'].includes(s)) return 'external';
  if (['list', 'search', 'info', 'contents', 'env', 'help', 'which', 'outdated'].includes(s))
    return 'read';
  return 'local-write';
};
const brew: Rule = (args) => {
  const s = sub(args) ?? '';
  return [
    'list',
    'info',
    'search',
    'outdated',
    'deps',
    'config',
    'doctor',
    'leaves',
    '--version',
  ].includes(s)
    ? 'read'
    : 'local-write';
};
const deployer: Rule = (args) => {
  const s = sub(args) ?? '';
  return ['ls', 'list', 'logs', 'inspect', 'whoami', 'env', 'status', 'help', '--version'].includes(
    s,
  ) && s !== 'env'
    ? 'read'
    : ['external', 'deploy tool'];
};
const timeoutRule: Rule = (args) => {
  const rest = args.filter((a) => !a.startsWith('-'));
  return classifyArgv(rest.slice(1));
};

/** Reflex's own CLI: inspecting is a read, saving writes the library, running can do anything. */
const rfx: Rule = (args) => {
  const s = sub(args) ?? '';
  if (['run', 'resume'].includes(s)) return ['unknown', 'runs a Reflex script'];
  if (['save', 'new', 'rm', 'edit', 'pause', 'forget'].includes(s)) return 'local-write';
  return 'read';
};

const TABLE: Record<string, Rule> = {
  rfx,
  git,
  npm: packageManager,
  pnpm: packageManager,
  yarn: packageManager,
  bun: packageManager,
  npx,
  bunx: npx,
  docker,
  podman: docker,
  'docker-compose': (a) => docker(['compose', ...a]),
  gh,
  curl,
  wget,
  kubectl,
  terraform,
  tofu: terraform,
  helm,
  aws: cloudCli,
  gcloud: cloudCli,
  gsutil: (a) => cloudCli(['storage', ...a]),
  az: cloudCli,
  sed,
  tsc,
  eslint: formatter,
  prettier: formatter,
  biome: formatter,
  ruff,
  mvn: buildTool('mvn'),
  mvnw: buildTool('mvnw'),
  gradle: buildTool('gradle'),
  gradlew: buildTool('gradlew'),
  dotnet,
  bundle,
  rspec: testRunner,
  phpunit: testRunner,
  mypy: linter,
  pyright: linter,
  pylint: linter,
  flake8: linter,
  'golangci-lint': formatter,
  black: (a) => (has(a, '--check', '--diff') ? 'read' : 'local-write'),
  gofmt: (a) => (has(a, '-w') ? 'local-write' : 'read'),
  rustfmt: (a) => (has(a, '--check') ? 'read' : 'local-write'),
  tar,
  rsync,
  pip,
  pip3: pip,
  uv: (a) => (sub(a) === 'publish' ? 'external' : 'local-write'),
  poetry: (a) =>
    sub(a) === 'publish'
      ? 'external'
      : ['show', 'check', 'env', 'version'].includes(sub(a) ?? '')
        ? 'read'
        : 'local-write',
  cargo,
  go: goTool,
  python,
  python3: python,
  node,
  deno: (a) =>
    sub(a) === 'publish' || sub(a) === 'deploy'
      ? 'external'
      : sub(a) === 'fmt'
        ? 'local-write'
        : ['unknown', 'runs arbitrary code'],
  ruby: (a) => (has(a, '--version', '-v') ? 'read' : ['unknown', 'runs arbitrary code']),
  vitest: testRunner,
  jest: testRunner,
  mocha: testRunner,
  pytest: testRunner,
  playwright: testRunner,
  gem,
  brew,
  vercel: deployer,
  netlify: deployer,
  firebase: deployer,
  wrangler: deployer,
  fly: deployer,
  flyctl: deployer,
  timeout: timeoutRule,
  awk,
  find,
  fd,
  sort: (a) =>
    a.some((x) => /^-[a-zA-Z]*o/.test(x) || /^--output(?:=|$)/.test(x)) ? 'local-write' : 'read',
  uniq: secondFileIsOutput,
  xxd: secondFileIsOutput,
  yq: (a) => (a.some((x) => /^-[a-zA-Z]*i/.test(x) || x === '--inplace') ? 'local-write' : 'read'),
  tree: (a) => (has(a, '-o') ? 'local-write' : 'read'),
  rg: (a) => (has(a, '--pre') ? ['unknown', 'rg --pre runs a command'] : 'read'),
  date: (a) => (has(a, '-s', '--set') ? ['unknown', 'sets the system clock'] : 'pure'),
  xargs: (a) => {
    const rest = [];
    for (let i = 0; i < a.length; i++) {
      const x = a[i]!;
      if (['-I', '-n', '-P', '-L', '-d', '-s', '-E'].includes(x)) i++;
      else if (!x.startsWith('-') || rest.length) rest.push(x);
    }
    return rest.length ? classifyArgv(rest) : 'pure';
  },
};

/** Wrappers that run the rest of their arguments as a command. */
const WRAPPERS: Record<string, (args: string[]) => string[]> = {
  sudo: (a) => a.filter((x, i) => !(x.startsWith('-') && i < 2)),
  doas: (a) => a,
  nohup: (a) => a,
  time: (a) => a.filter((x) => !x.startsWith('-')),
  nice: (a) => (a[0] === '-n' ? a.slice(2) : a.filter((x) => !/^-\d+$/.test(x))),
  command: (a) => a.filter((x) => !x.startsWith('-')),
  builtin: (a) => a,
  env: (a) => {
    let i = 0;
    while (i < a.length && (a[i]!.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(a[i]!))) i++;
    return a.slice(i);
  },
  'cross-env': (a) => a.filter((x) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(x)),
  dotenv: (a) => (a.includes('--') ? a.slice(a.indexOf('--') + 1) : a),
};

function head(cmd: string): string {
  const base = cmd.replace(/\\/g, '/').split('/').pop() ?? cmd;
  return base.replace(/\.(?:exe|cmd|bat|ps1)$/i, '').toLowerCase();
}

/** Classify one command given as argv. */
export function classifyArgv(args: string[]): [EffectClass, string] {
  if (args.length === 0) return ['pure', 'empty command'];
  const name = head(args[0]!);
  const rest = args.slice(1);
  if (name in WRAPPERS) {
    const inner = WRAPPERS[name]!(rest);
    if (inner.length === 0)
      return name === 'env' ? ['read', 'prints the environment'] : ['pure', name];
    const [e, why] = classifyArgv(inner);
    return name === 'sudo' || name === 'doas'
      ? [maxEffect(e, 'unknown'), `sudo: ${why}`]
      : [e, why];
  }
  const rule = TABLE[name];
  if (rule) {
    const r = rule(rest);
    return Array.isArray(r) ? r : [r, `${name} rule`];
  }
  if (PURE.has(name)) return ['pure', `${name} is pure`];
  if (READ.has(name)) return ['read', `${name} reads`];
  if (LOCAL_WRITE.has(name)) return ['local-write', `${name} changes files`];
  if (EXTERNAL.has(name)) return ['external', `${name} reaches other machines`];
  if (UNKNOWN.has(name)) return ['unknown', `${name} can run anything`];
  if (/^\.{0,2}\//.test(args[0]!) || args[0]!.endsWith('.sh'))
    return ['unknown', 'runs a local script'];
  return ['unknown', `no rule for ${name}`];
}

function redirectEffect(cmd: SimpleCommand): EffectClass {
  let e: EffectClass = 'pure';
  for (const r of cmd.redirects) {
    if (r.op.includes('>') && !r.op.includes('&')) {
      const t = r.target.value;
      if (
        t !== '/dev/null' &&
        t !== '/dev/stderr' &&
        t !== '/dev/stdout' &&
        t.toLowerCase() !== 'nul'
      )
        e = maxEffect(e, 'local-write');
    } else if (r.op === '&>' || r.op === '&>>') {
      if (r.target.value !== '/dev/null') e = maxEffect(e, 'local-write');
    } else if (r.op === '<') {
      e = maxEffect(e, 'read');
    }
  }
  return e;
}

/**
 * The command inside loop and branch syntax, which the reader splits at `;`: `do echo x` is
 * `echo x`, `if git diff --quiet` is `git diff --quiet`. Null for syntax that runs nothing on
 * its own (`for f in a b`, `done`, `fi`, `else`). Words are only stripped from the front, so
 * what is left is classified like any other command.
 */
export function withoutKeywords(args: string[]): string[] | null {
  let rest = args;
  while (rest.length && /^(?:do|then|else|elif|if|while|until|!|\{)$/.test(rest[0]!))
    rest = rest.slice(1);
  if (rest.length === 0 && args.length > 0) return null;
  if (rest.length === 1 && /^(?:done|fi|\})$/.test(rest[0]!)) return null;
  if (
    rest[0] === 'for' &&
    /^[A-Za-z_]\w*$/.test(rest[1] ?? '') &&
    (rest.length === 2 || rest[2] === 'in')
  )
    return null;
  return rest;
}

/** Loop variables whose every value is written out: `for l in en es de` gives `l` those three. */
function loopValues(list: CommandList): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const cmd of allCommands(list)) {
    const [first, name, , ...values] = cmd.words;
    if (first?.value !== 'for' || !name) continue;
    const plain = values.every((w) => !w.expands && /^[\w./-]+$/.test(w.value));
    // Used by two loops: the values of either could be meant.
    out.set(name.value, plain && !out.has(name.value) ? values.map((w) => w.value) : []);
  }
  return out;
}

/** Text the shell fills in before the program sees it, with every value it can have (or null). */
function expansions(w: Word, loops: Map<string, string[]>): string[] | null {
  if (!w.expands) return [w.value];
  if (w.substitutions.length > 0) return null;
  let out = [w.value];
  for (const [name, values] of loops) {
    const use = new RegExp(`\\$(?:${name}(?![A-Za-z0-9_])|\\{${name}\\})`, 'g');
    if (use.test(w.value)) out = out.flatMap((t) => values.map((v) => t.replace(use, v)));
    if (out.length === 0 || out.length > 200) return null;
  }
  return out.some((t) => /\$[\w{(@*#?!$-]/.test(t)) ? null : out;
}

/**
 * Code given to `node` or `python` where the plain arguments do not show it: in a heredoc, or
 * in double quotes, where the shell fills in variables first.
 */
function codeEffect(
  cmd: SimpleCommand,
  args: string[],
  list: CommandList,
): [EffectClass, string] | null {
  const found = inlineCode(args);
  if (!found) return null;
  const arbitrary: [EffectClass, string] = ['unknown', 'runs arbitrary code'];
  const word = cmd.words.slice(cmd.words.length - args.length)[found.index];
  // Behind another program (`sudo node -e ...`, `xargs node -e ...`) that program's rule decides.
  if (!/^(?:node|python3?|py)$/.test(head(args[0]!))) return word?.expands ? arbitrary : null;
  let texts: string[] | null;
  if (found.code === null) {
    const doc = cmd.redirects.filter((r) => r.op.startsWith('<'));
    const body = doc[0]?.heredoc;
    texts =
      doc.length === 1 && body && (body.quoted || !/[$`\\]/.test(body.body)) ? [body.body] : null;
  } else {
    texts = word ? expansions(word, loopValues(list)) : null;
  }
  let effect: EffectClass = 'read';
  for (const text of texts ?? [null]) {
    const reading = text === null ? null : readCode(text, found.language);
    if (!reading) return arbitrary;
    effect = maxEffect(effect, reading.effect);
  }
  return [effect, LOCAL_CODE];
}

/** Classify a parsed command list: the most dangerous command decides. */
export function classifyList(list: CommandList): ShellEffect {
  const commands: CommandEffect[] = [];
  let effect: EffectClass = 'pure';
  for (const cmd of allCommands(list)) {
    const args = withoutKeywords(argv(cmd));
    let [e, reason] =
      args === null
        ? (['pure', 'loop or branch syntax'] as [EffectClass, string])
        : args.length
          ? classifyArgv(args)
          : (['pure', 'assignment only'] as [EffectClass, string]);
    if (args) [e, reason] = codeEffect(cmd, args, list) ?? [e, reason];
    const re = redirectEffect(cmd);
    if (re !== 'pure' && maxEffect(e, re) !== e) {
      e = re;
      reason = 'redirects output to a file';
    }
    commands.push({ argv: args ?? argv(cmd), effect: e, reason });
    effect = maxEffect(effect, e);
  }
  return { effect, commands, parsed: true };
}

/** Classify a Bash command string. Unparseable input is `unknown`. */
export function classifyShell(command: string): ShellEffect {
  const list = tryParseBash(command);
  if (!list) return { effect: 'unknown', commands: [], parsed: false };
  return classifyList(list);
}

const NETWORK_HEADS = new Set([
  'curl',
  'wget',
  'gh',
  'ssh',
  'scp',
  'sftp',
  'rsync',
  'nc',
  'telnet',
  'ftp',
  'http',
  'https',
  'xh',
]);
const NETWORK_GIT = new Set(['fetch', 'pull', 'clone', 'ls-remote', 'push', 'submodule']);
const NETWORK_PM = new Set([
  'view',
  'info',
  'show',
  'outdated',
  'audit',
  'search',
  'install',
  'i',
  'ci',
  'add',
  'update',
  'upgrade',
  'publish',
  'login',
  'whoami',
  'dlx',
  'x',
]);

/**
 * True when a command probably talks to the network, whatever its effect class. Verification
 * replays these from recordings instead of running them, so it stays offline and deterministic.
 */
export function usesNetwork(command: string): boolean {
  const list = tryParseBash(command);
  if (!list) return true;
  return allCommands(list).some((c) => {
    const args = argv(c);
    let name = head(args[0] ?? '');
    let rest = args.slice(1);
    while (name in WRAPPERS && rest.length) {
      const inner = WRAPPERS[name]!(rest);
      name = head(inner[0] ?? '');
      rest = inner.slice(1);
    }
    if (NETWORK_HEADS.has(name)) return true;
    if (name === 'git') return NETWORK_GIT.has(sub(rest, ['-C', '-c']) ?? '');
    if (['npm', 'pnpm', 'yarn', 'bun', 'pip', 'pip3', 'gem', 'cargo', 'go'].includes(name)) {
      const s = sub(rest) ?? '';
      return NETWORK_PM.has(s) || (name === 'go' && (s === 'get' || s === 'mod'));
    }
    if (
      [
        'npx',
        'bunx',
        'docker',
        'podman',
        'kubectl',
        'helm',
        'terraform',
        'aws',
        'gcloud',
        'az',
        'vercel',
        'netlify',
        'firebase',
      ].includes(name)
    ) {
      return !(
        name === 'npx' &&
        rest.length > 0 &&
        ['tsc', 'eslint', 'prettier', 'vitest', 'jest', 'biome'].includes(head(rest[0]!))
      );
    }
    return false;
  });
}
