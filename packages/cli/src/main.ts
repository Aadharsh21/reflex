import { Command } from 'commander';
import { doctor } from './commands/doctor.ts';
import { importCommand } from './commands/import.ts';
import { saveCommand } from './commands/save.ts';
import {
  editCommand,
  listCommand,
  newCommand,
  resumeRun,
  rmCommand,
  runCommand,
  runsCommand,
} from './commands/scripts.ts';
import {
  forgetSession,
  listSessions,
  pauseCapture,
  resumeCapture,
  showSession,
} from './commands/sessions.ts';
import { acceptCommand, dismissCommand, maybeTip, suggestCommand } from './commands/suggest.ts';
import { type Ctx, makeCtx, VERSION } from './env.ts';

// Node still flags a few built-ins we rely on (SQLite, type stripping) as experimental on some
// versions. Users should not see that noise on every command.
const emitWarning = process.emitWarning.bind(process);
process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  const text = typeof warning === 'string' ? warning : warning.message;
  if (/SQLite is an experimental|Type Stripping is an experimental|stripping types/i.test(text))
    return;
  // biome-ignore lint/suspicious/noExplicitAny: forwarding Node's overloaded signature unchanged
  (emitWarning as any)(warning, ...rest);
}) as typeof process.emitWarning;

export function buildProgram(
  make: (json: boolean) => Ctx,
  setExit: (code: number) => void,
): Command {
  const program = new Command();
  program
    .name('rfx')
    .description('Reflex: replay work Claude Code already did, as verified scripts.')
    .version(VERSION, '-v, --version')
    .option('--json', 'print machine-readable JSON')
    .showHelpAfterError()
    .enablePositionalOptions();

  const wrap =
    <A extends unknown[]>(fn: (ctx: Ctx, ...args: A) => number | Promise<number>) =>
    async (...args: A) => {
      const ctx = make(program.opts<{ json?: boolean }>().json === true);
      try {
        setExit(await fn(ctx, ...args));
        const name = (args.at(-1) as Command | undefined)?.name?.();
        if (!['suggest', 'accept', 'dismiss'].includes(name ?? '')) maybeTip(ctx);
      } finally {
        ctx.done();
      }
    };

  program
    .command('sessions')
    .description('list captured Claude Code sessions')
    .option('-n, --limit <n>', 'how many', (v) => Number(v), 20)
    .action(wrap((ctx, o: { limit: number }) => listSessions(ctx, o)));
  program
    .command('show <session>')
    .description('print a session as episodes and actions')
    .action(wrap((ctx, id: string) => showSession(ctx, id)));
  program
    .command('pause')
    .description('stop capturing sessions')
    .action(wrap((ctx) => pauseCapture(ctx)));
  program
    .command('resume [run-id]')
    .description('turn capture back on, or with a run id, resume that run from its failed step')
    .option('--yes', 'allow external effects without asking')
    .option('--force', 'resume even if the script changed since the run')
    .action(
      wrap((ctx, id: string | undefined, o: { yes?: boolean; force?: boolean }) =>
        id ? resumeRun(ctx, id, o) : resumeCapture(ctx),
      ),
    );
  program
    .command('forget <session>')
    .description('delete a captured session (journal and index)')
    .action(wrap((ctx, id: string) => forgetSession(ctx, id)));
  program
    .command('doctor')
    .description('check that Reflex is set up correctly')
    .option('--live', 'also make one tiny claude -p call to test AI holes')
    .action(wrap((ctx, o: { live?: boolean }) => doctor(ctx, o)));

  program
    .command('new <name>')
    .description('scaffold a script in .reflex/scripts (or the global library)')
    .option('-g, --global', 'create it in the global library')
    .option('-d, --description <text>', 'one-line description')
    .action(
      wrap((ctx, name: string, o: { global?: boolean; description?: string }) =>
        newCommand(ctx, name, o),
      ),
    );
  program
    .command('run <name>')
    .description('run a script; pass params as --key value or key=value')
    .option('--dry-run', 'print what would change without changing anything')
    .option('--record', 'run live and save a cassette for verification')
    .option('--yes', 'allow external effects without asking')
    .option('--verbose', 'show every operation')
    .option('-p, --param <key=value...>', 'script parameter (repeatable)')
    .allowUnknownOption()
    .allowExcessArguments()
    .passThroughOptions()
    .action(
      wrap(async (ctx, name: string, o: Record<string, unknown>, cmd: Command) => {
        const known = new Set(['dryRun', 'record', 'yes', 'verbose', 'param']);
        const flags: Record<string, unknown> = Object.fromEntries(
          Object.entries(o).filter(([k]) => known.has(k)),
        );
        // Options after the script name pass through untouched, so pick Reflex's own flags
        // out of them here; everything else is a script parameter.
        const own: Record<string, string> = {
          '--dry-run': 'dryRun',
          '--record': 'record',
          '--yes': 'yes',
          '--verbose': 'verbose',
        };
        const params = [...((flags.param as string[] | undefined) ?? [])];
        const rest: string[] = [];
        const args = cmd.args.slice(1);
        for (let i = 0; i < args.length; i++) {
          const a = args[i]!;
          if (own[a]) flags[own[a]] = true;
          else if ((a === '-p' || a === '--param') && args[i + 1] !== undefined)
            params.push(args[++i]!);
          else rest.push(a);
        }
        flags.param = params;
        return runCommand(ctx, name, rest, flags);
      }),
    );
  program
    .command('save [episode]')
    .description(
      'compile a recorded task into a verified script (default: the latest task in this repo)',
    )
    .option('-n, --name <name>', 'script name')
    .option('-g, --global', 'save to the global library')
    .option('--no-llm', 'name parameters without asking Claude')
    .option('--merge <script>', 'merge this task into an existing script')
    .option('--new', 'save separately even if it overlaps an existing script')
    .action(
      wrap(
        (
          ctx,
          episode: string | undefined,
          o: { name?: string; global?: boolean; llm?: boolean; merge?: string; new?: boolean },
        ) => saveCommand(ctx, episode, o),
      ),
    );
  program
    .command('import')
    .description('read past Claude Code sessions on this machine and suggest scripts for repeats')
    .option('--days <n>', 'how far back to look (Claude Code keeps 30 days by default)', '30')
    .option('--here', 'only sessions in this repository')
    .option('--active', 'include sessions used in the last 10 minutes')
    .option('--dry-run', 'count what would be imported, change nothing')
    .action(
      wrap((ctx, o: { days?: string; here?: boolean; active?: boolean; dryRun?: boolean }) =>
        importCommand(ctx, o),
      ),
    );
  program
    .command('suggest')
    .alias('suggestions')
    .description('list tasks you have repeated that could become scripts')
    .option('--refresh', 'look for repeats now')
    .option('--quiet', 'print nothing (used by the Stop hook)')
    .action(wrap((ctx, o: { refresh?: boolean; quiet?: boolean }) => suggestCommand(ctx, o)));
  program
    .command('accept <suggestion>')
    .description('compile a suggested repeat into one verified script')
    .option('-n, --name <name>', 'script name')
    .option('-g, --global', 'save to the global library')
    .option('--no-llm', 'name parameters without asking Claude')
    .option('--merge <script>', 'merge into this existing script instead')
    .option('--new', 'save separately even if it overlaps an existing script')
    .action(
      wrap(
        (
          ctx,
          id: string,
          o: { name?: string; global?: boolean; llm?: boolean; merge?: string; new?: boolean },
        ) => acceptCommand(ctx, id, o),
      ),
    );
  program
    .command('dismiss <suggestion>')
    .description('never suggest this repeat again')
    .action(wrap((ctx, id: string) => dismissCommand(ctx, id)));
  program
    .command('list')
    .alias('ls')
    .description('list scripts')
    .action(wrap((ctx) => listCommand(ctx)));
  program
    .command('edit <name>')
    .description('open a script in $VISUAL or $EDITOR (prints the path otherwise)')
    .action(wrap((ctx, name: string) => editCommand(ctx, name)));
  program
    .command('rm <name>')
    .description('delete a script')
    .option('--yes', 'do not ask')
    .action(wrap((ctx, name: string, o: { yes?: boolean }) => rmCommand(ctx, name, o)));
  program
    .command('runs')
    .description('list recent runs')
    .option('-n, --limit <n>', 'how many', (v) => Number(v), 20)
    .action(wrap((ctx, o: { limit: number }) => runsCommand(ctx, o)));

  program.on('command:*', (operands: string[]) => {
    process.stderr.write(
      `Unknown command "${operands[0]}". Natural-language routing ("rfx release a patch") is not built yet; use \`rfx run <name>\` or \`rfx --help\`.\n`,
    );
    setExit(1);
  });
  return program;
}

export async function main(argv = process.argv): Promise<number> {
  let code = 0;
  const program = buildProgram(
    (json) => makeCtx({ json }),
    (c) => {
      code = c;
    },
  );
  program.exitOverride();
  try {
    await program.parseAsync(argv);
  } catch (err) {
    const e = err as { code?: string; exitCode?: number };
    if (
      e.code === 'commander.helpDisplayed' ||
      e.code === 'commander.version' ||
      e.code === 'commander.help'
    )
      return 0;
    if (typeof e.exitCode === 'number') return e.exitCode;
    process.stderr.write(`${(err as Error).stack ?? String(err)}\n`);
    return 1;
  }
  return code;
}

main().then((code) => {
  process.exitCode = code;
});
