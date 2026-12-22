import type { ReactNode } from 'react';
import type { Kind, Recording } from './recording.ts';

/**
 * Eight pictures drawn from Reflex's own material: the timing of 24 recorded runs, the script
 * compiled from two of them, and the eval's token counts. No stock art, nothing made up.
 */
const RUNS: Recording[] = __RECORDINGS__.flat();
const BENCH = __BENCH__;
const W = 240;
const H = 320;

const BLACK = '#0b0705';
const EMBER = '#6b2503';
const ORANGE = '#ff6a13';
const CREAM = '#ffe6d3';
const TONE: Record<Kind, string> = { read: EMBER, write: ORANGE, run: CREAM };

const r1 = (x: number) => Math.round(x * 10) / 10;

function Frame({ ground, children }: { ground: string; children: ReactNode }) {
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect width={W} height={H} fill={ground} />
      {children}
    </svg>
  );
}

/** Each call with where it ends: the next call's start, or the end of the run. */
const spans = (run: Recording) =>
  run.calls.map((c, i) => ({
    kind: c.kind,
    from: i === 0 ? 0 : c.at,
    to: run.calls[i + 1]?.at ?? run.seconds,
  }));

/** Every run is one groove, and one turn of the record is that run from start to finish. */
export function RecordTile() {
  const groove = (run: Recording, i: number) => {
    const r = 20 + i * 8.2;
    const at = (t: number) => {
      const a = (t / run.seconds) * Math.PI * 2 - Math.PI / 2 + i * 0.09;
      return `${r1(r * Math.cos(a))} ${r1(r * Math.sin(a))}`;
    };
    const gap = (run.seconds * 1.6) / (Math.PI * 2 * r);
    return spans(run).map((s) => (
      <path
        key={`${i}-${s.from}`}
        d={`M${at(s.from + gap)}A${r1(r)} ${r1(r)} 0 ${(s.to - s.from) / run.seconds > 0.5 ? 1 : 0} 1 ${at(s.to - gap)}`}
        stroke={TONE[s.kind]}
      />
    ));
  };
  return (
    <Frame ground={BLACK}>
      <g transform="translate(120 160)">
        <g className="spin" fill="none" strokeWidth="5">
          {RUNS.map(groove)}
        </g>
      </g>
    </Frame>
  );
}

/** Threads join a call in a chore's first run (top) to the same call in its second (bottom). */
export function WeaveTile() {
  const threads: Record<Kind, string> = { read: '', write: '', run: '' };
  const x = (at: number) => 6 + (at / 10.4) * 228;
  __RECORDINGS__.forEach(([a, b], chore) => {
    a!.calls.forEach((c, i) => {
      const twin = b!.calls[i];
      if (!twin) return;
      const from = x(c.at);
      const to = x(twin.at);
      const swing = (chore % 2 ? -1 : 1) * (30 + chore * 7);
      for (let k = 0; k < 6; k++) {
        threads[c.kind] +=
          `M${r1(from + k * 0.6)}-4C${r1(from + swing + k * 5)} 110 ${r1(to - swing - k * 7)} 205 ${r1(to + k * 0.6)} 324`;
      }
    });
  });
  return (
    <Frame ground={BLACK}>
      <g fill="none" strokeWidth="0.9">
        <path d={threads.read} stroke="#a33a06" />
        <path d={threads.write} stroke={ORANGE} />
        <path d={threads.run} stroke={CREAM} strokeOpacity="0.8" />
      </g>
    </Frame>
  );
}

/** The 24 runs as rows of cloth, one block per call. */
export function ClothTile() {
  const row = H / RUNS.length;
  return (
    <Frame ground={BLACK}>
      {RUNS.map((run, i) =>
        spans(run).map((s) => (
          <rect
            // biome-ignore lint/suspicious/noArrayIndexKey: the recordings never change order
            key={`${i}-${s.from}`}
            x={r1((s.from / run.seconds) * W)}
            y={r1(i * row)}
            width={r1(((s.to - s.from) / run.seconds) * W - 2)}
            height={r1(row - 2)}
            fill={TONE[s.kind]}
          />
        )),
      )}
    </Frame>
  );
}

/** What Claude spent on each of the eval's chores. */
export function BarsTile() {
  const most = Math.max(...BENCH.tasks.map((t) => t.claudeTokens));
  const w = W / BENCH.tasks.length;
  return (
    <Frame ground={ORANGE}>
      {BENCH.tasks.map((t, i) => {
        const h = (t.claudeTokens / most) * 300;
        return (
          <rect
            key={t.name}
            x={r1(i * w)}
            y={r1(H - h)}
            width={r1(w - 4)}
            height={r1(h)}
            fill={BLACK}
          />
        );
      })}
    </Frame>
  );
}

function Lines({ text, size, fill }: { text: string[]; size: number; fill: string }) {
  return (
    <text className="tile-code" fontSize={size} fill={fill} xmlSpace="preserve">
      {text.map((line, i) => (
        <tspan key={line} x="-6" y={r1(size * 1.3 * i + size)}>
          {line}
        </tspan>
      ))}
    </text>
  );
}

const DIFF = ['+{', " 'GET',", " '/health'", ' ok: true', "+'GET", ' /health', " answers'"];
export const DiffTile = () => (
  <Frame ground={ORANGE}>
    <Lines text={DIFF} size={37} fill={BLACK} />
  </Frame>
);

const CODE = [
  'defineReflex({',
  "  name: 'add-api-route',",
  '  params: z.object({',
  '    route: z.string()',
  '  }),',
  '  effects: [',
  "    'read',",
  "    'local-write',",
  '  ],',
  '  async run({ params,',
  '    fs, ps, step }) {',
  '    await step(',
];
export const CodeTile = () => (
  <Frame ground="#1a0c05">
    <Lines text={CODE} size={21} fill={ORANGE} />
  </Frame>
);

/** Both recordings replayed and came out the same. */
export const VerdictTile = () => (
  <Frame ground="#4a1a03">
    <text className="tile-word" x="-8" y="152" fontSize="196" fill={ORANGE}>
      2/
    </text>
    <text className="tile-word" x="98" y="312" fontSize="196" fill={CREAM}>
      2
    </text>
  </Frame>
);

/** What a compiled chore spends. */
export const ZeroTile = () => (
  <Frame ground={ORANGE}>
    <text
      className="tile-word zero-word"
      x="120"
      y="283"
      textAnchor="middle"
      fontSize="340"
      fill={BLACK}
    >
      0
    </text>
  </Frame>
);
