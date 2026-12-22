import { Check, Copy, Share } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { percentFewer } from './bench.ts';
import demoPoster from './media/demo.jpg';
import demoVideo from './media/demo.mp4';
import { useNumbersMotion, useRecordMotion, useSmoothScroll, useWallMotion } from './motion.ts';
import { CLAUDE_TOKENS, cleanRoute, ROUTES, replay, SCRIPT } from './recording.ts';
import {
  BarsTile,
  ClothTile,
  CodeTile,
  DiffTile,
  RecordTile,
  VerdictTile,
  WeaveTile,
  ZeroTile,
} from './Tiles.tsx';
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
        <Try />
        <Steps />
        <Demo />
        <Numbers />
        <Safety />
        <Commands />
        <Install />
      </main>
      <Footer />
    </>
  );
}

function Header() {
  const [solid, setSolid] = useState(false);
  useEffect(() => {
    const look = () => setSolid(scrollY > 24);
    look();
    addEventListener('scroll', look, { passive: true });
    return () => removeEventListener('scroll', look);
  }, []);
  return (
    <header className="top" data-solid={solid}>
      <div className="top-in wrap">
        <a className="brand" href="/" aria-label="Reflex, home">
          Reflex
        </a>
        <nav aria-label="Page">
          <a className="wide" href="#try">
            Try it
          </a>
          <a className="wide" href="#how">
            How it works
          </a>
          <a className="wide" href="#numbers">
            Numbers
          </a>
          <a href={REPO}>GitHub</a>
        </nav>
        <a className="button loud small" href="#install">
          Install
        </a>
      </div>
    </header>
  );
}

const WALL = [
  [RecordTile, CodeTile],
  [DiffTile, BarsTile],
  [WeaveTile, VerdictTile],
  [ZeroTile, ClothTile],
];

function Hero() {
  const ref = useRef<HTMLElement>(null);
  useWallMotion(ref);
  return (
    <section className="hero" ref={ref}>
      <div className="wall" aria-hidden="true">
        {WALL.map(([Upper, Lower], i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the wall never changes order
          <div className="wall-col" key={i}>
            <div className="tile">{Upper ? <Upper /> : null}</div>
            <div className="tile">{Lower ? <Lower /> : null}</div>
          </div>
        ))}
      </div>
      <div className="hero-in wrap">
        <Wordmark />
        <div className="intro">
          <p>
            Do a chore twice in Claude Code. Reflex turns it into a tested script and runs that from
            then on, usually for zero tokens.
          </p>
          <div className="actions">
            <a className="button loud" href="#try">
              Try it here
            </a>
            <a className="button line" href="#install">
              Install the plugin
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}

const STEP_MS = 170;

function Try() {
  const [typed, setTyped] = useState(ROUTES[0]!);
  const [route, setRoute] = useState(ROUTES[0]!);
  // The page is written out finished, so it reads without JavaScript.
  const lines = replay(route);
  const end = lines.length + 1;
  const [shown, setShown] = useState(end);
  useEffect(() => {
    if (shown >= end) return;
    const t = setTimeout(() => setShown(shown + 1), STEP_MS);
    return () => clearTimeout(t);
  }, [shown, end]);

  const input = useRef<HTMLInputElement>(null);
  const out = useRef<HTMLDivElement>(null);
  const run = (next: string) => {
    setTyped(next);
    setRoute(next);
    setShown(matchMedia('(prefers-reduced-motion: reduce)').matches ? end : 0);
    // On a phone the result starts below the screen, so bring all of it into view.
    out.current?.scrollIntoView({ block: 'nearest' });
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!typed) return;
    // Puts the phone's keyboard away, which would cover the result.
    input.current?.blur();
    run(typed);
  };

  return (
    <section className="try wrap" id="try">
      <div className="try-ask">
        <h2>Name a route and Reflex adds it</h2>
        <p>
          Claude added <code>/health</code>, then <code>/version</code>. Reflex compiled those two
          runs into one script. Pick the third.
        </p>
        <form onSubmit={submit}>
          <fieldset className="chips">
            <legend className="sr-only">Routes to try</legend>
            {ROUTES.map((r) => (
              <button
                type="button"
                className="chip"
                key={r}
                aria-pressed={route === r}
                onClick={() => run(r)}
              >
                /{r}
              </button>
            ))}
          </fieldset>
          <div className="own">
            <label htmlFor="route">Or type your own</label>
            <div className="own-row">
              <span className="own-box">
                <span aria-hidden="true">/</span>
                <input
                  id="route"
                  ref={input}
                  value={typed}
                  onChange={(e) => setTyped(cleanRoute(e.target.value))}
                  onFocus={(e) => e.target.select()}
                  autoCapitalize="none"
                  autoCorrect="off"
                  autoComplete="off"
                  spellCheck={false}
                  enterKeyHint="go"
                />
              </span>
              <button type="submit" className="button loud" disabled={!typed}>
                Run it
              </button>
            </div>
          </div>
        </form>
      </div>
      <div className="try-out" ref={out}>
        <p className="prompt">
          <b>rfx</b> add a GET /<mark>{route}</mark> route…
        </p>
        <ol className="log">
          {lines.map((l, i) => (
            <li key={l.step} data-on={shown > i}>
              <Check size={18} aria-hidden="true" />
              <span>{l.step}</span>
              {l.adds ? <code>+ {marked(l.adds)}</code> : null}
            </li>
          ))}
        </ol>
        <dl className="cost" data-on={shown >= end}>
          <div>
            <dt>This run</dt>
            <dd className="zero">0 tokens</dd>
          </div>
          <div>
            <dt>Claude, each time</dt>
            <dd>{n(CLAUDE_TOKENS)} tokens</dd>
          </div>
        </dl>
        <p className="sr-only" aria-live="polite">
          {shown >= end ? `add-api-route done for /${route}, 0 tokens` : ''}
        </p>
      </div>
      <div className="try-foot">
        <details>
          <summary>Read the script</summary>
          <Script />
        </details>
        <p className="note">
          This is a replay in your browser of a script Reflex compiled on {day('2026-12-07')}.
          Nothing runs on your machine.
        </p>
      </div>
    </section>
  );
}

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
        <code>{marked(SCRIPT)}</code>
      </pre>
    </section>
  );
}

const STEPS = [
  {
    name: 'Record',
    Tile: RecordTile,
    text: 'Reflex keeps a journal of what Claude does, on your machine, with secrets removed. Each groove here is one recorded run.',
  },
  {
    name: 'Compile',
    Tile: WeaveTile,
    text: 'Two runs are lined up call by call. What stayed the same becomes code. What changed becomes a parameter.',
  },
  {
    name: 'Verify',
    Tile: VerdictTile,
    text: 'The script has to redo both recordings in a sandbox that cannot push. One file off, and it is not saved.',
  },
  {
    name: 'Run',
    Tile: ZeroTile,
    text: 'Start a prompt with rfx. The script answers before the request reaches the model.',
  },
];

function Steps() {
  const ref = useRef<HTMLElement>(null);
  useRecordMotion(ref);
  return (
    <section className="how wrap" id="how" ref={ref}>
      <h2>Two runs become one script</h2>
      <ol className="steps">
        {STEPS.map(({ name, text, Tile }) => (
          <li key={name}>
            <div className="tile">
              <Tile />
            </div>
            <div>
              <h3>{name}</h3>
              <p>{text}</p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Demo() {
  return (
    <section className="demo wrap" aria-labelledby="demo-title">
      <div className="demo-head">
        <h2 id="demo-title">Watch a release become a script</h2>
        <p>
          Claude releases a version twice, for 194k and then 120k tokens, most of them cached input.
          The third release takes 0 tokens and 0.6 seconds.
        </p>
      </div>
      <video
        src={demoVideo}
        poster={demoPoster}
        width={1800}
        height={1212}
        controls
        muted
        playsInline
        preload="none"
        aria-label="Screen recording of a release done by Claude Code twice, then by Reflex"
        aria-describedby="demo-note"
      />
      <p className="note" id="demo-note">
        A real Claude Code session on Windows, 35 seconds, no sound. Waits are sped up where the
        header says so. The step labels and token counts at the top were added.
      </p>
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
  const share = BENCH.reflexTokens / BENCH.claudeTokens;
  useNumbersMotion(ref, share);
  const missed = BENCH.tasks.filter((t) => t.reflexTokens === null).length;
  return (
    <section className="numbers" id="numbers" ref={ref}>
      <div className="wrap numbers-in">
        <h2>
          <span className="huge">{percentFewer(BENCH)}%</span> fewer tokens across{' '}
          {BENCH.tasks.length} everyday chores
        </h2>
        <div className="numbers-side">
          <dl className="bars">
            <div>
              <dt>Claude alone</dt>
              <dd>
                {n(BENCH.claudeTokens)}
                <i className="bar bar-claude" />
              </dd>
            </div>
            <div>
              <dt>With Reflex</dt>
              <dd>
                {n(BENCH.reflexTokens)}
                <i className="bar bar-reflex" style={{ inlineSize: `${share * 100}%` }} />
              </dd>
            </div>
          </dl>
          <p>
            Reflex compiled {BENCH.compiled} of the {BENCH.tasks.length} and got{' '}
            {BENCH.right === BENCH.compiled ? `all ${BENCH.right}` : BENCH.right} right on a request
            it had not seen.
            {missed > 0
              ? ` The other ${missed} stayed with Claude at full price, and that is counted here.`
              : null}
          </p>
          <details>
            <summary>See all {BENCH.tasks.length} chores</summary>
            <table>
              <thead>
                <tr>
                  <th scope="col">Chore</th>
                  <th scope="col">Claude</th>
                  <th scope="col">Reflex</th>
                </tr>
              </thead>
              <tbody>
                {BENCH.tasks.map((t) => (
                  <tr key={t.name}>
                    <th scope="row">{CHORES[t.name] ?? t.name}</th>
                    <td>{n(t.claudeTokens)}</td>
                    <td>{t.reflexTokens === null ? 'Not compiled' : <b>{n(t.reflexTokens)}</b>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
          <p className="note">
            Measured {day(BENCH.date)} with Claude Code {BENCH.claudeVersion}. Compiling costs about{' '}
            {n(BENCH.compileTokens)} tokens per script, once.{' '}
            <a href={`${REPO}/blob/main/docs/benchmarks.md`}>Read the report</a>
          </p>
        </div>
      </div>
    </section>
  );
}

function Safety() {
  return (
    <section className="safety wrap" aria-labelledby="safety-title">
      <div className="safety-head">
        <h2 id="safety-title">Scripts ask before they push</h2>
        <p>
          Pushes, publishes and network writes wait for your yes. The steps before them are done and
          will not run again.
        </p>
      </div>
      <div className="held">
        <p>push-main paused before an external effect:</p>
        <p className="ok">
          <Check size={18} aria-hidden="true" /> Run the tests
        </p>
        <p className="next">next: git push</p>
        <p>
          Reply <b>rfx yes</b> to run it, or <b>rfx no</b> to stop here.
        </p>
      </div>
      <ul className="facts">
        <li>
          <h3>Recordings stay with you</h3>
          <p>They live in ~/.reflex. The only model calls are your own Claude Code’s.</p>
        </li>
        <li>
          <h3>Judgment stays with Claude</h3>
          <p>Reflex will not compile work like fixing a new bug, because the answer changes.</p>
        </li>
        <li>
          <h3>Broken scripts get one repair</h3>
          <p>The fix must pass the recordings again, or the old version comes back.</p>
        </li>
      </ul>
    </section>
  );
}

const COMMANDS: [string, string][] = [
  ['standup', 'One of 20 scripts that come built in, ready from your first minute.'],
  ['import', 'Reads your last 30 days of sessions and suggests scripts for what you repeated.'],
  ['tweak', 'Changes a script in plain words, then checks it against the old recordings.'],
  ['chain', 'Joins scripts into one, such as check, commit, then open a pull request.'],
  ['on', 'Runs a script on a git hook, a file change or a schedule.'],
  ['ui', 'Opens a local dashboard of the tokens you saved.'],
];

function Commands() {
  return (
    <section className="commands wrap" id="commands">
      <h2>Six more things to type</h2>
      <dl>
        {COMMANDS.map(([cmd, what]) => (
          <div key={cmd}>
            <dt>
              <code>
                <b>rfx</b> {cmd}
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
  const [canSend, setCanSend] = useState(false);
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    // Claude Code is on a computer, so a phone can pass the commands along.
    setCanSend('share' in navigator && matchMedia('(pointer: coarse)').matches);
  }, []);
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
      // Clipboard access can be blocked; select the text so it can be copied by hand.
      if (box.current) getSelection()?.selectAllChildren(box.current);
      setState('failed');
    }
  };
  // Closing the share sheet rejects, and there is nothing to do about it.
  const send = () => navigator.share({ title: 'Install Reflex', text: INSTALL }).catch(() => {});
  return (
    <section className="install" id="install">
      <div className="wrap install-in">
        <h2>Install Reflex in two commands</h2>
        <div className="terminal">
          <pre>
            <code ref={box}>
              {INSTALL.split('\n').map((line) => (
                <span key={line}>{line}</span>
              ))}
            </code>
          </pre>
          <div className="actions">
            <button type="button" className="button loud" onClick={copy}>
              {state === 'copied' ? (
                <Check size={18} aria-hidden="true" />
              ) : (
                <Copy size={18} aria-hidden="true" />
              )}
              <span aria-live="polite">
                {state === 'copied'
                  ? 'Copied'
                  : state === 'failed'
                    ? 'Selected, copy it'
                    : 'Copy commands'}
              </span>
            </button>
            {canSend ? (
              <button type="button" className="button line" onClick={send}>
                <Share size={18} aria-hidden="true" />
                Send to my computer
              </button>
            ) : null}
          </div>
        </div>
        <div className="after">
          <p>
            Restart Claude Code, then type <code>rfx doctor</code> to check the setup. You need
            Node.js 22.18 or newer, and Git for Windows if you are on Windows.
          </p>
          <a href={`${REPO}#quick-start-your-first-script-in-under-10-minutes`}>
            Make your first script
          </a>
        </div>
      </div>
    </section>
  );
}

function Footer() {
  return (
    <footer className="foot wrap">
      <p>
        Built by <a href="https://github.com/Aadharsh21">Aadharsh Arunn</a>
      </p>
      <p>
        <a href={`${REPO}/blob/main/LICENSE.md`}>FSL-1.1-ALv2 licence</a>
        <a href={`${REPO}/blob/main/CHANGELOG.md`}>Changelog</a>
        <a href={`${REPO}/issues`}>Report a problem</a>
      </p>
    </footer>
  );
}
