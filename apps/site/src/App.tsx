import { Check, Copy } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { percentFewer } from './bench.ts';
import { useNumbersMotion, useSceneMotion, useSmoothScroll } from './motion.ts';
import { CLAUDE_TOKENS, HELD_OUT, RUNS, type Run, request } from './recording.ts';
import { Wordmark } from './Wordmark.tsx';

const REPO = 'https://github.com/Aadharsh21/reflex';
const INSTALL = `claude plugin marketplace add Aadharsh21/reflex
claude plugin install reflex@reflex`;
const BENCH = __BENCH__;
const n = (x: number) => x.toLocaleString('en-US');
const day = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });

/** Add `demo.mp4` or `demo.webm` to src/media and the recording section appears. */
const DEMO = Object.values(
  import.meta.glob<string>('./media/demo.{mp4,webm}', {
    eager: true,
    query: '?url',
    import: 'default',
  }),
)[0];

export function App() {
  useSmoothScroll();
  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <Header />
      <main id="main">
        <Hero />
        <Asks />
        <Scene />
        {DEMO ? <Demo src={DEMO} /> : null}
        <Numbers />
        <Holds />
        <Commands />
        <Install />
      </main>
      <Footer />
    </>
  );
}

function Header() {
  return (
    <header className="field">
      <div className="top wrap">
        <a className="brand" href="/" aria-label="Reflex, home">
          <svg viewBox="0 0 32 32" width="28" height="28" aria-hidden="true">
            <path className="mark-base" d="M6 9h20M6 16h14" />
            <path className="mark-loud" d="M6 23h8" />
          </svg>
          Reflex
        </a>
        <nav aria-label="Page">
          <a className="wide" href="#how">
            How it works
          </a>
          <a className="wide" href="#numbers">
            Numbers
          </a>
          <a className="wide" href="#commands">
            Commands
          </a>
          <a href={REPO}>GitHub</a>
        </nav>
      </div>
    </header>
  );
}

function Hero() {
  return (
    <section className="field">
      <div className="hero wrap">
        <h1>
          Claude does it twice. <span>Reflex does it after that.</span>
        </h1>
        <div className="hero-side">
          <p>
            Reflex is a Claude Code plugin. It compiles the chores you repeat into verified scripts,
            then runs them from your prompt with no model tokens.
          </p>
          <div className="actions">
            <a className="button solid" href="#install">
              Install the plugin
            </a>
            <a className="button line" href={REPO}>
              Read the source
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}

/** The same request three times: what Claude spent on the first two, and Reflex on the third. */
function Asks() {
  return (
    <section className="asks-band" aria-label="One chore, asked three times">
      <div className="wrap">
        <div className="asks">
          {RUNS.map((run, i) => (
            <Ask key={run.route} run={run} row={i} />
          ))}
          <div className="ask third">
            <p className="ask-text">
              <b>rfx</b> add a GET /<mark>{HELD_OUT}</mark> route…
            </p>
            <div className="strip">
              <i className="sliver" />
              <span className="strip-note">The script does the same edits and runs the tests</span>
            </div>
            <p className="ask-cost">
              <strong>0</strong> tokens
            </p>
          </div>
        </div>
        <p className="note">
          A real task from the {day('2026-12-07')} eval. Claude’s figure is the median of its two
          runs.
        </p>
      </div>
    </section>
  );
}

function Ask({ run, row }: { run: Run; row: number }) {
  return (
    <div className="ask">
      <p className="ask-text">
        add a GET /<mark>{run.route}</mark> route…
      </p>
      <div className="strip" aria-hidden="true">
        {run.steps.map((s, i) => {
          const end = run.steps[i + 1]?.at ?? run.seconds;
          const from = i === 0 ? 0 : s.at;
          return (
            <i
              key={`${s.tool}${s.at}`}
              className="call"
              style={{ flexGrow: end - from, animationDelay: `${150 + row * 750 + i * 130}ms` }}
            >
              <span>{s.tool === 'PowerShell' ? 'Test' : s.tool}</span>
            </i>
          );
        })}
      </div>
      <p className="ask-cost">
        <strong>{n(CLAUDE_TOKENS)}</strong> tokens
      </p>
    </div>
  );
}

const BEATS = [
  {
    name: 'Record',
    text: 'Plugin hooks write each command, read and edit to a journal on your machine. Secrets are redacted before anything is saved.',
  },
  {
    name: 'Compile',
    text: 'The two runs are lined up step by step. What stayed the same becomes code, and what changed becomes a parameter.',
  },
  {
    name: 'Verify',
    text: 'The script replays both recordings in a sandbox that cannot push. If one file comes out different, it is not saved.',
  },
  {
    name: 'Run',
    text: 'Type rfx in front of the request. A prompt hook runs the script, so the request never reaches the model.',
  },
] as const;

function Scene() {
  const ref = useRef<HTMLElement>(null);
  useSceneMotion(ref);
  const figures = [
    <Recordings key="r" />,
    <Script key="c" />,
    <Verdict key="v" />,
    <Answer key="a" />,
  ];
  return (
    <section className="scene" id="how" ref={ref}>
      <div className="scene-in wrap">
        <h2>How two runs become a script</h2>
        <ol className="beats">
          {BEATS.map((b, i) => (
            <li className="beat" key={b.name} data-on={i === 0}>
              <div className="beat-text">
                <h3>{b.name}</h3>
                <p>{b.text}</p>
              </div>
              <div className="figure">{figures[i]}</div>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

function Recordings() {
  return (
    <div className="runs">
      {RUNS.map((run) => (
        <div className="run" key={run.route}>
          <p className="run-ask">
            add a GET /<mark>{run.route}</mark> route…
          </p>
          <ol>
            {run.steps.map((s) => (
              <li key={s.at}>
                <b>{s.tool}</b> {s.target}
                {s.wrote ? (
                  <code>
                    + {s.wrote[0]}
                    <mark>{run.route}</mark>
                    {s.wrote[1]}
                  </code>
                ) : null}
              </li>
            ))}
          </ol>
        </div>
      ))}
    </div>
  );
}

/** The compiled script, shortened. «» marks what became a parameter. */
const SCRIPT = `export default defineReflex({
  name: 'add-api-route',
  params: z.object({
    «route»: z.string().min(1),
  }),
  effects: ['read', 'local-write'],

  async run({ params, ps, fs, step }) {
    await step('edit src/routes.js', () =>
      fs.edit('src/routes.js', {
        … path: '/«\${params.route}»' …
      }));
    await step('edit test/routes.test.js', () =>
      fs.edit('test/routes.test.js', {
        … 'GET /«\${params.route}» answers' …
      }));
    await step('Run the test suite', () => ps\`node --test\`);
  },
});`;

const marked = (text: string) =>
  text
    .split(/«(.*?)»/)
    // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of a fixed string never reorder
    .map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part));

function Script() {
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region needs keyboard access
    <section className="code" tabIndex={0} aria-label="The compiled script, shortened">
      <pre>
        <code>
          {SCRIPT.split(/('[^'\n]*'|\b(?:export default|async|await)\b)/).map((part, i) => {
            const key = `${i}${part}`;
            if (i % 2 === 0) return <span key={key}>{marked(part)}</span>;
            if (part.startsWith("'"))
              return (
                <span className="str" key={key}>
                  {marked(part)}
                </span>
              );
            return (
              <span className="key" key={key}>
                {part}
              </span>
            );
          })}
        </code>
      </pre>
    </section>
  );
}

function Verdict() {
  return (
    <div className="verdict">
      <table>
        <thead>
          <tr>
            <th scope="col">Replayed against</th>
            <th scope="col">
              src/
              <wbr />
              routes.js
            </th>
            <th scope="col">
              test/
              <wbr />
              routes.test.js
            </th>
          </tr>
        </thead>
        <tbody>
          {RUNS.map((r) => (
            <tr key={r.route}>
              <th scope="row">/{r.route}</th>
              <td>
                <Same />
              </td>
              <td>
                <Same />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="verdict-line">
        <strong>add-api-route</strong> verified 2/2, saved to .reflex/scripts
      </p>
    </div>
  );
}

const Same = () => (
  <span className="same">
    <Check size={18} aria-hidden="true" /> Same
  </span>
);

function Answer() {
  const [a, route, rest] = request(HELD_OUT);
  return (
    <div className="answer">
      <p className="typed">
        <b>rfx</b> {a}
        <mark>{route}</mark>
        {rest}
      </p>
      <pre>
        <code>{`✓ add-api-route done
  ✓ edit src/routes.js
  ✓ edit test/routes.test.js
  ✓ Run the test suite`}</code>
      </pre>
      <p className="spent">
        <strong>0</strong> model tokens
      </p>
    </div>
  );
}

function Demo({ src }: { src: string }) {
  return (
    <section className="demo wrap" aria-labelledby="demo-title">
      <h2 id="demo-title">Watch a chore become a script</h2>
      <video src={src} controls muted playsInline preload="metadata" />
    </section>
  );
}

/** Plain words for the eval's task names; a task added later shows its own name. */
const CHORES: Record<string, string> = {
  'release-version': 'Release a version',
  'changelog-section': 'Write a changelog section',
  'rename-config-key': 'Rename a config key',
  'scaffold-component': 'Scaffold a component',
  'rename-function': 'Rename a function',
  'commit-report': 'Report recent commits',
  'sort-dedupe': 'Sort and dedupe a list',
  'docs-version': 'Update the docs version',
  'add-api-route': 'Add an API route',
  'add-env-var': 'Add an environment variable',
  'sql-migration': 'Write a SQL migration',
  'fix-failing-test': 'Fix a failing test',
};

function Numbers() {
  const ref = useRef<HTMLElement>(null);
  useNumbersMotion(ref, BENCH.claudeTokens, BENCH.reflexTokens);
  const most = Math.max(...BENCH.tasks.map((t) => t.claudeTokens));
  const missed = BENCH.tasks.filter((t) => t.reflexTokens === null);
  return (
    <section className="numbers wrap" id="numbers" ref={ref}>
      <div className="numbers-head">
        <h2>
          {percentFewer(BENCH)}% fewer tokens over {BENCH.tasks.length} everyday chores
        </h2>
        <p>
          Claude did each chore twice. Reflex compiled {BENCH.compiled} of them and got{' '}
          {BENCH.right === BENCH.compiled ? `all ${BENCH.right}` : `${BENCH.right}`} right on a
          third request it had not seen.{' '}
          {missed.length > 0 ? `The other ${missed.length} stay with Claude at full price.` : null}
        </p>
      </div>
      <dl className="totals">
        <div>
          <dt>Claude alone</dt>
          <dd>{n(BENCH.claudeTokens)}</dd>
        </div>
        <div>
          <dt>With Reflex</dt>
          <dd className="with">
            <span className="sr-only">{n(BENCH.reflexTokens)}</span>
            <span aria-hidden="true" data-count>
              {n(BENCH.reflexTokens)}
            </span>
          </dd>
        </div>
      </dl>
      <table className="chores">
        <caption className="sr-only">Tokens for the third request of each chore</caption>
        <thead className="sr-only">
          <tr>
            <th scope="col">Chore</th>
            <th scope="col">Claude alone</th>
            <th scope="col">With Reflex</th>
          </tr>
        </thead>
        <tbody>
          {BENCH.tasks.map((t) => (
            <tr key={t.name} data-kept={t.reflexTokens === null}>
              <th scope="row">{CHORES[t.name] ?? t.name}</th>
              <td className="was">
                <span className="bar" style={{ inlineSize: `${(t.claudeTokens / most) * 100}%` }}>
                  {t.reflexTokens === null ? (
                    <i className="kept" />
                  ) : (
                    <>
                      <i className="fell" />
                      <i
                        className="gone"
                        style={{
                          transform: `scaleX(${Math.max(0.006, t.reflexTokens / t.claudeTokens)})`,
                        }}
                      />
                    </>
                  )}
                </span>
                <span className="was-n">{n(t.claudeTokens)}</span>
              </td>
              <td className="now">
                {t.reflexTokens === null ? 'Left to Claude' : <b>{n(t.reflexTokens)}</b>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="note">
        Measured {day(BENCH.date)} on Windows with Claude Code {BENCH.claudeVersion}. Compiling a
        script costs about {n(BENCH.compileTokens)} tokens, once.{' '}
        <a href={`${REPO}/blob/main/docs/benchmarks.md`}>See the full report</a>
      </p>
    </section>
  );
}

function Holds() {
  return (
    <section className="holds" aria-labelledby="holds-title">
      <div className="wrap holds-in">
        <div>
          <h2 id="holds-title">A script stops before it pushes</h2>
          <p className="lede">
            Pushes, publishes and network writes wait for your yes. Everything before them has
            already run, and nothing is repeated when you answer.
          </p>
        </div>
        <pre className="held">
          <code>
            push-main paused before an external effect:{'\n'}
            {'  '}✓ Run the tests{'\n'}
            {'  '}next: git push{'\n'}
            Reply `rfx yes` to run it, or `rfx no` to stop here.{'\n\n'}
            <b>rfx yes</b>
          </code>
        </pre>
        <ul className="facts">
          <li>
            <h3>Recordings stay with you</h3>
            <p>
              The journal lives in ~/.reflex. The only model calls are your own Claude Code’s, on
              your subscription.
            </p>
          </li>
          <li>
            <h3>Judgment stays with Claude</h3>
            <p>
              Reflex refuses to compile work like fixing a new bug. Small decisions inside a script
              get one capped call, $0.05 at most.
            </p>
          </li>
          <li>
            <h3>Broken scripts get one repair</h3>
            <p>
              The fix has to pass the recorded runs again. If it fails, the old version comes back.
            </p>
          </li>
        </ul>
      </div>
    </section>
  );
}

const COMMANDS: [string, string][] = [
  [
    'rfx standup',
    'Use one of the 20 scripts that come built in, from your first minute. Others commit, format, or explain why CI failed.',
  ],
  [
    'rfx import',
    'Read your last 30 days of Claude Code sessions and suggest scripts for what you already repeated.',
  ],
  [
    'rfx tweak add-api-route "also run the linter"',
    'Change a script in words. The new version is checked against the old recordings.',
  ],
  [
    'rfx chain ship check commit pr',
    'Join scripts into one. Outputs pass along, and mismatched types are caught when you make it.',
  ],
  [
    'rfx on git:post-commit run affected-tests',
    'Run a script on a git hook, a file change, a schedule, or when Claude finishes a turn.',
  ],
  ['rfx ui', 'Open the local dashboard to see tokens saved in your own sessions, run by run.'],
];

function Commands() {
  return (
    <section className="commands wrap" id="commands">
      <h2>More you can type after rfx</h2>
      <dl>
        {COMMANDS.map(([cmd, what]) => (
          <div key={cmd}>
            <dt>
              <code>
                <b>rfx</b>
                {cmd.slice(3)}
              </code>
            </dt>
            <dd>{what}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function Install() {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (state === 'idle') return;
    const t = setTimeout(() => setState('idle'), 2400);
    return () => clearTimeout(t);
  }, [state]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(INSTALL);
      setState('copied');
    } catch {
      // Clipboard access can be blocked; select the text so Ctrl+C works.
      if (box.current) getSelection()?.selectAllChildren(box.current);
      setState('failed');
    }
  };
  return (
    <section className="install field" id="install">
      <div className="wrap">
        <h2>Install Reflex in two commands</h2>
        <div className="terminal">
          <pre>
            <code ref={box}>{INSTALL}</code>
          </pre>
          <button type="button" className="button solid" onClick={copy}>
            {state === 'copied' ? (
              <Check size={18} aria-hidden="true" />
            ) : (
              <Copy size={18} aria-hidden="true" />
            )}
            <span aria-live="polite">
              {state === 'copied'
                ? 'Copied'
                : state === 'failed'
                  ? 'Press Ctrl+C'
                  : 'Copy commands'}
            </span>
          </button>
        </div>
        <p>
          Restart Claude Code, then type <code>rfx doctor</code> in the prompt to check the setup.
          You need Node.js 24 or newer, and Git for Windows if you are on Windows.
        </p>
        <a href={`${REPO}#quick-start-your-first-script-in-under-10-minutes`}>
          Make your first script
        </a>
      </div>
    </section>
  );
}

function Footer() {
  return (
    <footer className="foot">
      <div className="wrap">
        <div className="foot-row">
          <p>
            Built by <a href="https://github.com/Aadharsh21">Aadharsh Arunn</a>
          </p>
          <p>
            <a href={`${REPO}/blob/main/LICENSE.md`}>FSL-1.1-ALv2 licence</a>
            <a href={`${REPO}/blob/main/CHANGELOG.md`}>Changelog</a>
            <a href={`${REPO}/issues`}>Report a problem</a>
          </p>
        </div>
        <Wordmark />
      </div>
    </footer>
  );
}
