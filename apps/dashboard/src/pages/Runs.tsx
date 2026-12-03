import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Sparkles } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api } from '../api.ts';
import {
  CollapseBar,
  Disclosure,
  Empty,
  ErrorState,
  PageHead,
  Pill,
  Segmented,
  Skeleton,
  StatusPill,
} from '../components.tsx';
import * as f from '../format.ts';
import { usePref } from '../prefs.ts';
import { Link } from '../router.tsx';

const STATUSES = [
  ['all', 'All'],
  ['ok', 'Done'],
  ['failed', 'Failed'],
  ['held', 'Waiting'],
] as const;

export function RunsPage() {
  const q = useQuery({ queryKey: ['runs'], queryFn: () => api.runs() });
  const [status, setStatus] = usePref<(typeof STATUSES)[number][0]>('runs.status', 'all');
  const [limit, setLimit] = useState(50);
  const rows = useMemo(
    () => (q.data ?? []).filter((r) => status === 'all' || r.status === status),
    [q.data, status],
  );
  if (q.error) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  return (
    <>
      <PageHead title="Runs">{q.data && `The last ${f.plural(q.data.length, 'run')}`}</PageHead>
      <div className="toolbar">
        <Segmented label="Status" value={status} options={STATUSES} onChange={setStatus} />
      </div>
      {!q.data ? (
        <Skeleton lines={10} />
      ) : rows.length === 0 ? (
        <Empty title={q.data.length ? 'No runs with this status' : 'No runs yet'}>
          <p>
            {q.data.length
              ? 'Pick another status above.'
              : 'Every `rfx` run is listed here with its steps, timing and what its AI steps cost.'}
          </p>
        </Empty>
      ) : (
        <div className="table-wrap">
          <table className="table runs">
            <thead>
              <tr>
                <th className="col-name">Script</th>
                <th>Status</th>
                <th className="col-when">Started</th>
                <th className="num-col">Took</th>
                <th className="num-col">Saved</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, limit).map((r) => (
                <tr key={r.id} className="row-click">
                  <td className="col-name">
                    <Link to={`/runs/${r.id}`} className="row-link">
                      <span className="script-name" title={r.script}>
                        {r.script}
                      </span>
                    </Link>
                  </td>
                  <td data-label="Status">
                    <StatusPill status={r.status} />
                  </td>
                  <td className="col-when muted" data-label="Started">
                    {f.when(r.startedAt)}
                  </td>
                  <td className="num-col num" data-label="Took">
                    {f.duration(r.durationMs)}
                  </td>
                  <td className="num-col num" data-label="Saved">
                    {r.saved ? f.usd(r.saved.usd) : <span className="muted">n/a</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {q.data && rows.length > limit && (
        <div className="more">
          <button type="button" className="btn" onClick={() => setLimit(limit + 50)}>
            Show {Math.min(50, rows.length - limit)} more of {f.count(rows.length - limit)}
          </button>
        </div>
      )}
    </>
  );
}

export function RunPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: ['run', id], queryFn: () => api.run(id) });
  if (q.error) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const r = q.data;
  const total = r
    ? Math.max(
        1,
        r.journal.steps.reduce((a, s) => a + s.durationMs, 0),
      )
    : 1;
  let offset = 0;
  return (
    <>
      <Link to="/runs" className="text-link back">
        <ArrowLeft size={14} aria-hidden="true" /> Runs
      </Link>
      <PageHead title={r ? r.script : 'Run'}>
        {r && (
          <span className="head-meta">
            <StatusPill status={r.status} /> {f.when(r.startedAt)} · took {f.duration(r.durationMs)}{' '}
            · <code className="muted">{r.id}</code>
          </span>
        )}
      </PageHead>
      {!r ? (
        <Skeleton lines={8} />
      ) : (
        <>
          {r.error && (
            <section className="panel panel-bad" aria-labelledby="err-h">
              <h2 id="err-h">Why it stopped</h2>
              <p className="err-first">{r.error.split('\n')[0]}</p>
              {r.error.includes('\n') && (
                <Disclosure summary="Full error">
                  <pre className="pre">{r.error}</pre>
                </Disclosure>
              )}
            </section>
          )}
          <section className="panel" aria-labelledby="cost-h">
            <h2 id="cost-h">Tokens</h2>
            <CollapseBar baseline={r.baseline} spent={r.spent} />
            <p className="muted small">
              {r.saved
                ? `Saved ${f.usd(r.saved.usd)} (${f.tokens(r.saved.tokens)} tokens) against doing it from scratch.`
                : r.baseline
                  ? 'Only finished runs count as savings.'
                  : 'Savings are not measured for this script.'}
            </p>
          </section>
          <section className="panel" aria-labelledby="steps-h">
            <h2 id="steps-h">Steps</h2>
            {r.journal.steps.length === 0 ? (
              <p className="muted">This run recorded no steps.</p>
            ) : (
              <ol className="steps">
                {r.journal.steps.map((s) => {
                  const left = (offset / total) * 100;
                  offset += s.durationMs;
                  return (
                    <li key={s.index} className="step" data-status={s.status}>
                      <div className="step-head">
                        <span className="step-name">{s.name}</span>
                        {s.external && <Pill tone="warn">external</Pill>}
                        {s.replayed && <Pill tone="quiet">resumed</Pill>}
                        <span className="num muted step-time">{f.duration(s.durationMs)}</span>
                      </div>
                      <div className="waterfall" aria-hidden="true">
                        <span
                          style={{
                            left: `${left}%`,
                            width: `max(2px, ${(s.durationMs / total) * 100}%)`,
                          }}
                        />
                      </div>
                      {s.ops.length > 0 && (
                        <ul className="ops">
                          {s.ops.slice(0, 50).map((o, i) => (
                            // biome-ignore lint/suspicious/noArrayIndexKey: ops are an append-only log; position is their identity
                            <li key={i} className={`op op-${o.kind}`}>
                              {o.kind === 'hole' ? (
                                <Sparkles size={13} aria-label="AI step" />
                              ) : (
                                <span className="op-kind">{o.kind}</span>
                              )}
                              <code className="op-detail">{o.detail}</code>
                              <span className="num muted">
                                {o.usage
                                  ? `${f.tokens(o.usage.inputTokens + o.usage.outputTokens)} tokens`
                                  : o.cached
                                    ? 'cached'
                                    : f.duration(o.durationMs)}
                              </span>
                            </li>
                          ))}
                          {s.ops.length > 50 && (
                            <li className="muted">and {f.count(s.ops.length - 50)} more</li>
                          )}
                        </ul>
                      )}
                      {s.error && <p className="bad-text small">{s.error.split('\n')[0]}</p>}
                    </li>
                  );
                })}
              </ol>
            )}
          </section>
          {r.journal.logs.length > 0 && (
            <section className="panel" aria-labelledby="log-h">
              <h2 id="log-h">Output</h2>
              <pre className="pre">{r.journal.logs.join('\n')}</pre>
            </section>
          )}
        </>
      )}
    </>
  );
}
