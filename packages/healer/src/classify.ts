/**
 * Why a run failed, which decides what Reflex does about it:
 * - transient: try again (network blips, rate limits, a stale lock);
 * - precondition: the world is not ready, and only the user can fix it (uncommitted work,
 *   not signed in, no permission, disk full); never patched;
 * - drift: the world changed under the script (a file moved, a flag was renamed, output
 *   looks different); a patch may fix it;
 * - logic: anything else, such as a failed assertion; a patch may fix it.
 */

export type FailureKind = 'transient' | 'precondition' | 'drift' | 'logic';

export interface Classification {
  kind: FailureKind;
  /** For preconditions: what the user should do. */
  hint?: string;
}

const TRANSIENT: RegExp[] = [
  /ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|socket hang up|network is unreachable/i,
  /could not resolve host|temporary failure in name resolution|connection (timed out|reset)/i,
  /\b(429|502|503|504)\b|rate.?limit|too many requests|service unavailable|overloaded/i,
  /index\.lock|unable to create .*\.lock|resource temporarily unavailable|EBUSY|text file busy/i,
  /the remote end hung up unexpectedly|early EOF/i,
];

const PRECONDITION: [RegExp, string][] = [
  [
    /uncommitted changes|would be overwritten|please commit your changes or stash them/i,
    'Commit or stash your changes, then resume.',
  ],
  [/not a git repository/i, 'Run it inside the repository it was made for.'],
  [
    /authentication failed|permission denied \(publickey\)|could not read username|not logged in|unauthorized|\b401\b|\b403\b/i,
    'Sign in (or fix the credentials) for that service, then resume.',
  ],
  [
    /EACCES|permission denied|operation not permitted|EPERM/i,
    'Check the file permissions, then resume.',
  ],
  [/no space left on device|ENOSPC|disk quota/i, 'Free some disk space, then resume.'],
  [/needs confirmation|confirmationrequired/i, 'Confirm the external step (`--yes`), then resume.'],
  [
    /Cannot use ".*" (?:as a|in) .*the program/,
    'The script writes this value into a small program, where only a plain name or number fits. Use another value, or ask Claude for this one without `rfx`.',
  ],
  [/budget/i, 'Raise REFLEX_HOLE_BUDGET_USD if this run really needs more AI calls.'],
];

const DRIFT: RegExp[] = [
  /ENOENT|no such file or directory|cannot find (the )?(path|file)|does not exist|not found/i,
  /unknown (option|flag|command|argument)|unrecognized (option|argument)|invalid option|did you mean/i,
  /is not recognized as (the name of )?a cmdlet|command not found/i,
  /Cannot find module|ERR_MODULE_NOT_FOUND/i,
  /unexpected token|is not valid JSON|could not extract|no match for/i,
];

export function classifyFailure(error: string): Classification {
  for (const re of TRANSIENT) if (re.test(error)) return { kind: 'transient' };
  for (const [re, hint] of PRECONDITION) if (re.test(error)) return { kind: 'precondition', hint };
  for (const re of DRIFT) if (re.test(error)) return { kind: 'drift' };
  return { kind: 'logic' };
}
