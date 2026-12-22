/**
 * Claude Code signs the commits it makes: a co-author line, sometimes a "Generated with" footer
 * and a link to the session. In a script those lines would sign later commits that Claude had no
 * part in, with the model and session of the recorded run, so they are left out (ADR 0035).
 * Lines that credit a person stay.
 */

const LINE = [
  'Co-Authored-By:[^<>\\n"\'`\\\\]*<noreply@anthropic\\.com>',
  'Claude-Session:[ \\t]*https?://[^\\s"\'`\\\\]+',
  '(?:🤖[ \\t]*)?Generated with (?:\\[Claude Code\\]\\([^()\\s"\'`]*\\)|Claude Code)',
].join('|');

const COMMIT = /\bgit(?:\.exe)?(?:\s+-{1,2}\S+(?:\s+[^\s-]\S*)?)*\s+commit(?![\w-])/;
/** A flag that already gives `git commit` its message: without one it would open an editor. */
const HAS_MESSAGE = /\s(?:-[a-zA-Z]*[mFC]|--message|--file|--reuse-message|--no-edit)(?![\w-])/;

/** `-m "<line>"`, `--message="<line>"` or `--trailer "<line>"` with nothing else in it. */
const ARGUMENT = new RegExp(
  `\\s+(-m|--message|--trailer)(?:\\s*=\\s*|\\s*)(["'])(?:${LINE})\\2(?=[\\s;&|)}]|$)`,
  'gi',
);
/** The lines at the end of a message written with `\n` (Bash `$'...'`) or `` `n `` (PowerShell). */
const ESCAPED = new RegExp(`(?:(?:\\\\n|\`n)+(?:${LINE}))+(?=(?:\\\\n|\`n)*["'])`, 'gi');
/** A whole line, or the last line of a quoted message, whose closing quote is kept. */
const WHOLE = new RegExp(`^[ \\t]*(?:${LINE})[ \\t]*(?=\\r?$|["'])`, 'i');

/** Remove attribution lines, and the blank lines around them unless they separate other text. */
function withoutLines(command: string): string {
  const lines = command.split('\n');
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    // A run of blank and attribution lines, up to one that also closes the message.
    let end = i;
    let found = false;
    let closing: string | null = null;
    while (end < lines.length && closing === null) {
      const line = lines[end]!;
      const m = WHOLE.exec(line);
      if (!m && line.trim() !== '') break;
      if (m) {
        found = true;
        const rest = line.slice(m[0].length);
        if (rest.trim() !== '') closing = rest;
      }
      end++;
    }
    if (!found) {
      out.push(...lines.slice(i, Math.max(end, i + 1)));
      i = Math.max(end, i + 1);
      continue;
    }
    const blank = lines.slice(i, end).find((l) => l.trim() === '');
    if (closing !== null && out.length > 0) out[out.length - 1] += closing;
    else if (closing !== null) out.push(closing);
    else if (blank !== undefined && end < lines.length && !closesMessage(lines, end))
      out.push(blank);
    i = end;
  }
  return out.join('\n');
}

/** Whether line `at` ends a here-string (`'@`), a quoted text, or a heredoc opened above it. */
function closesMessage(lines: string[], at: number): boolean {
  const line = lines[at]!.trim();
  if (/^["']/.test(line)) return true;
  return lines
    .slice(0, at)
    .some((l) => [...l.matchAll(/<<-?\s*(["']?)([\w.-]+)\1/g)].some((m) => m[2] === line));
}

/** A shell command with Claude's own attribution taken out of the commit message it writes. */
export function withoutAttribution(command: string): string {
  const commit = COMMIT.exec(command);
  if (!commit) return command;
  const args = command.replace(ARGUMENT, (all: string, flag: string, _q: string, at: number) =>
    flag === '--trailer' || HAS_MESSAGE.test(command.slice(commit.index, at)) ? '' : all,
  );
  return withoutLines(args.replace(ESCAPED, ''));
}
