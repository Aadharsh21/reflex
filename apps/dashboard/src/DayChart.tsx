import { useState } from 'react';
import type { Overview } from './api.ts';
import * as f from './format.ts';

type Day = Overview['days'][number];

/**
 * Thirty days as columns. Each column is what Claude would have spent from scratch on that day's
 * runs; the white foot is what Reflex actually spent. Hover, or focus and use the arrow keys, to
 * read a day.
 */
export function DayChart({ days, unit }: { days: Day[]; unit: 'tokens' | 'usd' }) {
  const [active, setActive] = useState<number | null>(null);
  const val = (m: { tokens: number; usd: number }) => (unit === 'usd' ? m.usd : m.tokens);
  const totals = days.map((d) => val(d.saved) + val(d.spent));
  const max = Math.max(...totals, 0);
  const W = 720;
  const H = 180;
  const gap = 6;
  const bw = (W - gap * (days.length - 1)) / days.length;
  const scale = (v: number) => (max > 0 ? (v / max) * (H - 4) : 0);
  const fmt = (v: number) => (unit === 'usd' ? f.usd(v) : `${f.tokens(v)} tokens`);
  const label = (d: Day) =>
    new Date(`${d.day}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const shown = active ?? days.length - 1;
  const a = days[shown];
  const clamp = (i: number) => Math.max(0, Math.min(days.length - 1, i));

  return (
    <figure className="daychart">
      <figcaption className="daychart-readout" aria-hidden="true">
        {a && (
          <>
            <span className="readout-day">{active === null ? 'Today' : label(a)}</span>
            <span>
              <strong className="num">{fmt(val(a.saved))}</strong> saved
            </span>
            <span className="muted">
              {f.plural(a.runs, 'run')}, Reflex spent{' '}
              <span className="num">{fmt(val(a.spent))}</span>
            </span>
          </>
        )}
      </figcaption>
      {/* One tab stop for the whole chart: arrow keys move between days. */}
      <div
        className="daychart-plot"
        role="slider"
        tabIndex={0}
        aria-label="Savings per day, last 30 days"
        aria-valuemin={1}
        aria-valuemax={days.length}
        aria-valuenow={shown + 1}
        aria-valuetext={
          a ? `${label(a)}: ${fmt(val(a.saved))} saved over ${f.plural(a.runs, 'run')}` : ''
        }
        onMouseMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          setActive(clamp(Math.floor(((e.clientX - box.left) / box.width) * days.length)));
        }}
        onMouseLeave={() => setActive(null)}
        onBlur={() => setActive(null)}
        onKeyDown={(e) => {
          const to: Record<string, number> = {
            ArrowLeft: shown - 1,
            ArrowRight: shown + 1,
            Home: 0,
            End: days.length - 1,
          };
          const next = to[e.key];
          if (next === undefined) return;
          e.preventDefault();
          setActive(clamp(next));
        }}
      >
        <svg
          viewBox={`0 0 ${W} ${H + 1}`}
          className="daychart-svg"
          data-reading={active !== null}
          aria-hidden="true"
        >
          <line x1="0" x2={W} y1={H} y2={H} className="axis" />
          {days.map((d, i) => {
            const x = i * (bw + gap);
            const total = scale(totals[i] ?? 0);
            const spent = Math.min(total, Math.max(val(d.spent) > 0 ? 3 : 0, scale(val(d.spent))));
            return (
              <g key={d.day} className="day" data-active={i === shown}>
                {total > 0 ? (
                  <>
                    <rect
                      x={x}
                      y={H - total}
                      width={bw}
                      height={total - spent}
                      className="day-base"
                    />
                    {spent > 0 && (
                      <rect x={x} y={H - spent} width={bw} height={spent} className="day-spent" />
                    )}
                  </>
                ) : (
                  <rect x={x} y={H - 2} width={bw} height={2} className="day-none" />
                )}
              </g>
            );
          })}
        </svg>
      </div>
      {/* Ticks in HTML so they stay readable when the chart scales down on a phone. */}
      <div className="ticks muted" aria-hidden="true">
        <span>{days[0] && label(days[0])}</span>
        <span>{days[14] && label(days[14])}</span>
        <span>Today</span>
      </div>
    </figure>
  );
}
