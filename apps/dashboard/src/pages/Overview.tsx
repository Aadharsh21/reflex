import { useQuery } from '@tanstack/react-query';
import { ArrowRight } from 'lucide-react';
import type { CSSProperties } from 'react';
import { api } from '../api.ts';
import {
  CollapseBar,
  Command,
  Empty,
  ErrorState,
  PageHead,
  Segmented,
  Skeleton,
  StatusPill,
} from '../components.tsx';
import { DayChart } from '../DayChart.tsx';
import * as f from '../format.ts';
import { usePref } from '../prefs.ts';
import { Link } from '../router.tsx';

const UNITS = [
  ['usd', 'Dollars'],
  ['tokens', 'Tokens'],
] as const;

export function OverviewPage() {
  const o = useQuery({ queryKey: ['overview'], queryFn: api.overview });
  const lib = useQuery({ queryKey: ['library'], queryFn: api.library });
  const recent = useQuery({ queryKey: ['runs'], queryFn: () => api.runs() });
  const [unit, setUnit] = usePref<'usd' | 'tokens'>('overview.unit', 'usd');

  if (o.error) return <ErrorState error={o.error} retry={() => o.refetch()} />;
  const d = o.data;
  const fresh = d && d.runs === 0;
  const figure = !d ? '' : unit === 'usd' ? f.usd(d.saved.usd) : f.tokens(d.saved.tokens);

  return (
    <>
      <PageHead title="Overview" hidden={!fresh} />
      {!d ? (
        <Skeleton height={340} />
      ) : fresh ? (
        <Empty
          title="No runs yet"
          action={
            <>
              <Command>rfx check</Command>
              <Command>rfx suggest</Command>
            </>
          }
        >
          <p>
            Savings show up here once scripts run. Do a task in Claude Code twice and Reflex offers
            to turn it into a script, or start with a built-in such as <code>rfx check</code>.
          </p>
        </Empty>
      ) : (
        <section className="claim" aria-label="Savings so far">
          <div className="claim-say">
            <p className="claim-line">
              <strong className="claim-figure" style={{ '--n': figure.length } as CSSProperties}>
                {figure}
              </strong>{' '}
              {unit === 'usd' ? 'saved' : 'tokens saved'} across {f.plural(d.runs, 'run')}
              {d.runs > d.okRuns && `, ${f.count(d.runs - d.okRuns)} not finished`}
            </p>
            <p className="claim-basis muted">
              {unit === 'usd' ? `${f.tokens(d.saved.tokens)} tokens` : f.usd(d.saved.usd)} at API
              prices. Scripts spent{' '}
              {unit === 'usd' ? f.usd(d.spent.usd) : `${f.tokens(d.spent.tokens)} tokens`} on AI
              steps. Measured on {f.plural(d.measuredRuns, 'run')} of scripts built from your own
              recorded tasks.
            </p>
          </div>
          <div>
            <div className="panel-head">
              <h2>Last 30 days</h2>
              <Segmented label="Show" value={unit} options={UNITS} onChange={setUnit} />
            </div>
            <DayChart days={d.days} unit={unit} />
            <p className="legend">
              <span>
                <span className="key key-base" aria-hidden="true" /> saved
              </span>
              <span>
                <span className="key key-spent" aria-hidden="true" /> what Reflex spent
              </span>
            </p>
          </div>
        </section>
      )}

      {d && !fresh && (
        <div className="split">
          <section className="panel" aria-labelledby="top-h">
            <div className="panel-head">
              <h2 id="top-h">Scripts that save the most</h2>
              <Link to="/library" className="text-link">
                Library <ArrowRight size={14} aria-hidden="true" />
              </Link>
            </div>
            {!lib.data ? (
              <Skeleton lines={5} />
            ) : (
              <ol className="ledger">
                {d.top.map((t) => {
                  const s = lib.data.find((x) => x.name === t.name);
                  return (
                    <li key={t.name}>
                      <Link
                        to={`/library?script=${encodeURIComponent(t.name)}`}
                        className="ledger-row"
                      >
                        <span className="ledger-name" title={t.name}>
                          {t.name}
                        </span>
                        <span className="ledger-value num">
                          {unit === 'usd' ? f.usd(t.saved.usd) : f.tokens(t.saved.tokens)}
                        </span>
                        <span className="ledger-bar">
                          <CollapseBar
                            baseline={s?.baseline ?? null}
                            spent={
                              s?.runs
                                ? { tokens: s.spent.tokens / s.runs, usd: s.spent.usd / s.runs }
                                : { tokens: 0, usd: 0 }
                            }
                            label={false}
                            size="sm"
                          />
                        </span>
                        <span className="ledger-meta muted">{f.plural(t.runs, 'run')}</span>
                      </Link>
                    </li>
                  );
                })}
              </ol>
            )}
          </section>

          <section className="panel" aria-labelledby="recent-h">
            <div className="panel-head">
              <h2 id="recent-h">Recent runs</h2>
              <Link to="/runs" className="text-link">
                All runs <ArrowRight size={14} aria-hidden="true" />
              </Link>
            </div>
            {!recent.data ? (
              <Skeleton lines={6} />
            ) : (
              <ul className="runlist">
                {recent.data.slice(0, 7).map((r) => (
                  <li key={r.id}>
                    <Link to={`/runs/${r.id}`} className="runlist-row">
                      <span className="runlist-name" title={r.script}>
                        {r.script}
                      </span>
                      <StatusPill status={r.status} />
                      <span className="muted runlist-when">{f.ago(r.startedAt)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
      {d && (
        <p className="footnote muted">
          Dollar figures use Claude API prices as of {d.pricesAsOf}. Built-in scripts have no
          recorded task to compare with, so their runs count toward runs but not savings.
        </p>
      )}
    </>
  );
}
