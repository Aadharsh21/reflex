import { Command, Option } from 'commander';
import { refreshCards } from './cards.ts';
import { chainCommand } from './chain.ts';
import { builtinsCommand, ejectCommand, indexBuiltins } from './commands/builtins.ts';
import { doctor } from './commands/doctor.ts';
import { importCommand } from './commands/import.ts';
import { promptCommand, resolvePrompt, suggestionText } from './commands/prompt.ts';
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
import { tweakCommand } from './commands/tweak.ts';
import { type Ctx, makeCtx, VERSION } from './env.ts';
import { rollbackCommand } from './heal.ts';
import { refreshLauncher } from './launcher.ts';
import { findScript } from './library.ts';
import { dismissNextCommand } from './next.ts';
import {
  offCommand,
  onCommand,
  triggerCommand,
  triggersCommand,
  watchCommand,
} from './triggers.ts';
import { uiCommand } from './ui/command.ts';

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
    .addOption(new Option('--run-id <id>', 'id for the resumed run').hideHelp())
    .action(
      wrap((ctx, id: string | undefined, o: { yes?: boolean; force?: boolean; runId?: string }) =>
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
    .option('--holes', 'live test of every AI hole type: 5 small calls, with tokens and cost')
    .option('--terminal', 'set up `rfx` for your own terminal so it follows plugin updates')
    .action(
      wrap((ctx, o: { live?: boolean; holes?: boolean; terminal?: boolean }) => doctor(ctx, o)),
    );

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
    .option('--no-heal', 'do not try to repair the script if the run fails')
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
          '--no-heal': 'noHeal',
        };
        const params = [...((flags.param as string[] | undefined) ?? [])];
        const rest: string[] = [];
        const args = cmd.args.slice(1);
        for (let i = 0; i < args.length; i++) {
          const a = args[i]!;
          if (own[a]) flags[own[a]] = true;
          // Set by the prompt router so it can follow a run it started in the background.
          else if (a === '--run-id' && /^run_[\w-]+$/.test(args[i + 1] ?? ''))
            flags.runId = args[++i];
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
    .command('prompt <words...>')
    .description(
      'route a prompt typed as "rfx <task>" inside Claude Code (used by the prompt hook)',
    )
    .option('--session <id>', 'Claude Code session, for "rfx yes" confirmations')
    .option('--no-llm', 'do not ask Claude for missing parameters')
    .action(
      wrap((ctx, words: string[], o: { session?: string; llm?: boolean }) =>
        promptCommand(ctx, words, o),
      ),
    );
  program
    .command('index')
    .description('refresh what the router knows about each script (run automatically)')
    .option('--quiet', 'print nothing')
    .addOption(new Option('--builtins', 'write the cards of the built-in library').hideHelp())
    .action(
      wrap(async (ctx, o: { quiet?: boolean; builtins?: boolean }) => {
        if (o.builtins) return indexBuiltins(ctx);
        const cards = await refreshCards(ctx.cwd, ctx.env);
        if (!o.quiet)
          ctx.out(ctx.json ? JSON.stringify(cards, null, 2) : `Indexed ${cards.length} scripts.`);
        return 0;
      }),
    );
  program
    .command('rollback <name>')
    .description('put back the previous version of a script (after a repair, merge or edit)')
    .action(
      wrap(async (ctx, name: string) => {
        const entry = findScript(name, ctx.cwd, ctx.env);
        if (!entry) {
          ctx.err(`No script named "${name}". \`rfx list\` shows your scripts.`);
          return 1;
        }
        return rollbackCommand(ctx, entry);
      }),
    );
  program
    .command('tweak <name> <change...>')
    .description(
      'change a script in words ("also run the e2e tests"); checked against its recorded runs',
    )
    .option('--yes', 'accept a change that lets the script do more (new effects)')
    .action(
      wrap((ctx, name: string, change: string[], o: { yes?: boolean }) =>
        tweakCommand(ctx, name, change.join(' '), o),
      ),
    );
  program
    .command('chain <name> <scripts...>')
    .description('make a script that runs others in order, passing outputs on (type-checked now)')
    .option('--global', 'save it in your global library')
    .option('--description <text>', 'what the chain does, for the router')
    .action(
      wrap((ctx, name: string, scripts: string[], o: { global?: boolean; description?: string }) =>
        chainCommand(ctx, name, scripts, o),
      ),
    );
  program
    .command('on <event> <words...>')
    .description('run a script on git:<hook>, file:<glob>, schedule:"<cron>" or claude:stop')
    .allowUnknownOption()
    .helpOption(false)
    .action(wrap((ctx, event: string, words: string[]) => onCommand(ctx, event, words)));
  program
    .command('off <id>')
    .description('remove a trigger')
    .action(wrap((ctx, id: string) => offCommand(ctx, id)));
  program
    .command('triggers')
    .description('list the triggers in this repo and any runs waiting for you')
    .action(wrap((ctx) => triggersCommand(ctx)));
  program
    .command('trigger <event>', { hidden: true })
    .option('--path <path>', 'the file that changed (file triggers)')
    .action(wrap((ctx, event: string, o: { path?: string }) => triggerCommand(ctx, event, o)));
  program
    .command('watch')
    .description('run file and schedule triggers for this repo until stopped')
    .option('--for <seconds>', 'stop after this many seconds')
    .action(wrap((ctx, o: { for?: string }) => watchCommand(ctx, o)));
  program
    .command('dismiss-next <script> <next>')
    .description('stop suggesting <next> after <script>')
    .action(wrap((ctx, a: string, b: string) => dismissNextCommand(ctx, a, b)));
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
    .command('builtins [action] [name]')
    .description('list the scripts that ship with Reflex; `on`/`off` [name] switches them')
    .action(wrap((ctx, action?: string, name?: string) => builtinsCommand(ctx, action, name)));
  program
    .command('eject <name>')
    .description('copy a built-in script into your library so you can change it')
    .option('--project', 'into this repo (.reflex/scripts) instead of your global library')
    .action(wrap((ctx, name: string, o: { project?: boolean }) => ejectCommand(ctx, name, o)));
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
    .command('ui')
    .description('open the dashboard: savings, scripts, runs, holes, suggestions and settings')
    .option('--port <n>', 'port (default: a free one)', (v) => Number(v))
    .option('--no-open', 'print the link without opening a browser')
    .action(wrap((ctx, o: { port?: number; open?: boolean }) => uiCommand(ctx, o)));
  program
    .command('runs')
    .description('list recent runs')
    .option('-n, --limit <n>', 'how many', (v) => Number(v), 20)
    .action(wrap((ctx, o: { limit: number }) => runsCommand(ctx, o)));

  program.on('command:*', (operands: string[]) => {
    process.stderr.write(`Unknown command "${operands[0]}". See \`rfx --help\`.\n`);
    setExit(1);
  });
  return program;
}

async function routeFromTerminal(words: string[], json: boolean): Promise<number> {
  const ctx = makeCtx({ json });
  try {
    const r = await resolvePrompt(ctx, words.join(' '));
    if (r.kind === 'text') {
      // Nothing ran: no match, a question, or a missing parameter.
      ctx.out(r.text);
      return 1;
    }
    if (r.kind === 'suggest') {
      ctx.out(suggestionText(r, 'Run that command to go ahead.'));
      return 1;
    }
    const args = Object.entries(r.params).flatMap(([k, v]) => [
      `--${k}`,
      Array.isArray(v) ? v.join(',') : String(v),
    ]);
    if (!json) ctx.err(`→ rfx run ${r.card.name} ${args.join(' ')}`.trimEnd());
    return await runCommand(ctx, r.card.name, args, {});
  } finally {
    ctx.done();
  }
}

export async function main(argv = process.argv): Promise<number> {
  let code = 0;
  refreshLauncher(process.env);
  const program = buildProgram(
    (json) => makeCtx({ json }),
    (c) => {
      code = c;
    },
  );
  program.exitOverride();
  // `rfx tag v2.5.0 and push it`: anything that is not a command is a task to route.
  const known = new Set(['help', ...program.commands.flatMap((c) => [c.name(), ...c.aliases()])]);
  const words = argv.slice(2);
  const json = words[0] === '--json';
  const first = words[json ? 1 : 0];
  if (
    first !== undefined &&
    !first.startsWith('-') &&
    !known.has(first) &&
    process.env.REFLEX_PASSTHROUGH !== '1'
  )
    return routeFromTerminal(words.slice(json ? 1 : 0), json);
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
