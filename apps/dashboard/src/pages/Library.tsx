import { useQuery } from '@tanstack/react-query';
import { ChevronDown, Search, Sparkles } from 'lucide-react';
import { Fragment, useMemo } from 'react';
import { api, type ScriptSummary } from '../api.ts';
import {
  CollapseBar,
  Command,
  Effects,
  Empty,
  ErrorState,
  PageHead,
  Pill,
  Skeleton,
  StatusPill,
} from '../components.tsx';
import * as f from '../format.ts';
import { usePref } from '../prefs.ts';
import { Link, useRoute } from '../router.tsx';

type SortKey = 'name' | 'runs' | 'saved' | 'lastRun';
const SCOPE: Record<string, string> = {
  project: 'this repo',
  global: 'everywhere',
  builtin: 'built in',
};

export function LibraryPage() {
  const q = useQuery({ queryKey: ['library'], queryFn: api.library });
  const { path, go } = useRoute();
  const open = new URLSearchParams(path.split('?')[1] ?? '').get('script');
  const [filter, setFilter] = usePref('library.filter', '');
  const [sort, setSort] = usePref<{ key: SortKey; desc: boolean }>('library.sort', {
    key: 'saved',
    desc: true,
  });
  const [showBuiltins, setShowBuiltins] = usePref('library.builtins', false);

  const rows = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    const list = (q.data ?? []).filter(
      (s) =>
        (showBuiltins || s.scope !== 'builtin' || s.runs > 0) &&
        (!needle || s.name.includes(needle) || s.description.toLowerCase().includes(needle)),
    );
    const v = (s: ScriptSummary) =>
      sort.key === 'name'
        ? s.name
        : sort.key === 'runs'
          ? s.runs
          : sort.key === 'saved'
            ? s.saved.usd + s.saved.tokens / 1e9
            : (s.lastRun ?? 0);
    return list.sort((a, b) => {
      const x = v(a);
      const y = v(b);
      const c = typeof x === 'string' ? x.localeCompare(String(y)) : x - (y as number);
      return (sort.desc ? -c : c) || a.name.localeCompare(b.name);
    });
  }, [q.data, filter, sort, showBuiltins]);

  if (q.error) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const own = (q.data ?? []).filter((s) => s.scope !== 'builtin').length;
  const toggle = (name: string) =>
    go(open === name ? '/library' : `/library?script=${encodeURIComponent(name)}`);
  const th = (key: SortKey, label: string, cls = '') => (
    <th
      className={cls}
      aria-sort={sort.key === key ? (sort.desc ? 'descending' : 'ascending') : 'none'}
    >
      <button
        type="button"
        className="sort"
        onClick={() => setSort({ key, desc: sort.key === key ? !sort.desc : key !== 'name' })}
      >
        {label}
        <ChevronDown
          size={14}
          aria-hidden="true"
          className="sort-icon"
          data-dir={sort.key === key ? (sort.desc ? 'down' : 'up') : 'none'}
        />
      </button>
    </th>
  );

  return (
    <>
      <PageHead title="Library">
        {q.data &&
          `${f.plural(own, 'script')} of your own, ${f.count(q.data.length - own)} built in`}
      </PageHead>
      <div className="toolbar">
        <label className="search">
          <Search size={16} aria-hidden="true" />
          <span className="sr-only">Filter scripts</span>
          <input
            type="search"
            placeholder="Filter by name or what it does"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={showBuiltins}
            onChange={(e) => setShowBuiltins(e.target.checked)}
          />
          Show unused built-ins
        </label>
      </div>
      {!q.data ? (
        <Skeleton lines={8} />
      ) : rows.length === 0 ? (
        filter ? (
          <Empty
            title={`Nothing matches "${filter}"`}
            action={
              <button type="button" className="btn btn-quiet" onClick={() => setFilter('')}>
                Clear the filter
              </button>
            }
          >
            <p>Try part of a script name, or a word from what it does.</p>
          </Empty>
        ) : (
          <Empty title="No scripts of your own yet" action={<Command>rfx save</Command>}>
            <p>
              Right after Claude Code finishes a task, <code>rfx save</code> (or{' '}
              <code>/reflex:save</code> in Claude Code) turns it into a verified script. Tasks you
              repeat are offered on their own.
            </p>
          </Empty>
        )
      ) : (
        <div className="table-wrap">
          <table className="table library">
            <thead>
              <tr>
                {th('name', 'Script', 'col-name')}
                {th('runs', 'Runs', 'num-col')}
                {th('lastRun', 'Last run', 'col-when')}
                {th('saved', 'Saved', 'num-col')}
                <th className="col-bar">Per run</th>
                <th className="col-chev">
                  <span className="sr-only">Details</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => (
                <Fragment key={s.name}>
                  <tr
                    className="row-click"
                    data-open={open === s.name}
                    onClick={() => toggle(s.name)}
                  >
                    <td className="col-name">
                      <button
                        type="button"
                        className="row-btn"
                        aria-expanded={open === s.name}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggle(s.name);
                        }}
                      >
                        <span className="script-name" title={s.name}>
                          {s.name}
                        </span>
                        <span className="script-desc muted">
                          {s.description || 'No description'}
                        </span>
                      </button>
                    </td>
                    <td className="num-col num" data-label="Runs">
                      <span>
                        {f.count(s.runs)}
                        {s.runs > s.okRuns && (
                          <span className="bad-text"> ({f.count(s.runs - s.okRuns)} failed)</span>
                        )}
                      </span>
                    </td>
                    <td className="col-when muted" data-label="Last run">
                      {f.ago(s.lastRun)}
                    </td>
                    <td className="num-col num" data-label="Saved">
                      {!s.runs ? (
                        <span className="muted">n/a</span>
                      ) : s.baseline ? (
                        f.usd(s.saved.usd)
                      ) : (
                        <span className="muted">not measured</span>
                      )}
                    </td>
                    <td className="col-bar" data-label="Per run">
                      {s.runs ? (
                        <CollapseBar
                          baseline={s.baseline}
                          spent={{ tokens: s.spent.tokens / s.runs, usd: s.spent.usd / s.runs }}
                          label={false}
                          size="sm"
                        />
                      ) : (
                        <span className="muted small">not run yet</span>
                      )}
                    </td>
                    <td className="col-chev">
                      <ChevronDown size={16} aria-hidden="true" className="chev" />
                    </td>
                  </tr>
                  {open === s.name && (
                    <tr className="detail-row">
                      <td colSpan={6}>
                        <ScriptDetail s={s} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function ScriptDetail({ s }: { s: ScriptSummary }) {
  const runs = useQuery({ queryKey: ['runs', s.name], queryFn: () => api.runs(s.name) });
  return (
    <div className="detail">
      <div className="detail-grid">
        <section>
          <h2 className="h3">Each run</h2>
          <CollapseBar
            baseline={s.baseline}
            spent={
              s.runs
                ? { tokens: s.spent.tokens / s.runs, usd: s.spent.usd / s.runs }
                : { tokens: 0, usd: 0 }
            }
          />
          <p className="muted small">
            {s.baseline
              ? `From scratch is the median of the ${f.plural(s.baseline.from, 'recorded task')} this script was built from: ${f.usd(s.baseline.usd)} at API prices.`
              : s.scope === 'builtin'
                ? 'Built-in scripts were not built from a task of yours, so there is nothing to compare with.'
                : 'No recorded task with a readable Claude Code transcript, so savings are not measured.'}
          </p>
          <Command>{`rfx run ${s.name}`}</Command>
        </section>
        <section>
          <h2 className="h3">What it does</h2>
          <dl className="facts">
            <dt>Available</dt>
            <dd>{SCOPE[s.scope] ?? s.scope}</dd>
            <dt>Effects</dt>
            <dd>
              <Effects effects={s.effects} />
            </dd>
            <dt>AI steps</dt>
            <dd>
              {s.holes.length ? (
                s.holes.map((h) => (
                  <Pill key={h} tone="accent">
                    <Sparkles size={12} aria-hidden="true" /> {h}
                  </Pill>
                ))
              ) : (
                <span className="muted">none, runs with no model calls</span>
              )}
            </dd>
            <dt>Parameters</dt>
            <dd>
              {s.params.length ? (
                <ul className="params">
                  {s.params.map((p) => (
                    <li key={p.name}>
                      <code>--{p.name}</code>{' '}
                      <span className="muted">{p.description ?? p.type}</span>
                      {p.required && <Pill tone="quiet">required</Pill>}
                    </li>
                  ))}
                </ul>
              ) : (
                <span className="muted">none</span>
              )}
            </dd>
            {s.scope !== 'builtin' && (
              <>
                <dt>Checked against</dt>
                <dd>
                  {f.plural(s.cases, 'recorded run')}, version {s.versions}
                </dd>
              </>
            )}
          </dl>
        </section>
      </div>
      <h2 className="h3">Recent runs</h2>
      {!runs.data ? (
        <Skeleton lines={3} />
      ) : runs.data.length === 0 ? (
        <p className="muted">Not run yet.</p>
      ) : (
        <ul className="runlist">
          {runs.data.slice(0, 5).map((r) => (
            <li key={r.id}>
              <Link to={`/runs/${r.id}`} className="runlist-row">
                <span className="runlist-name">{f.when(r.startedAt)}</span>
                <StatusPill status={r.status} />
                <span className="muted runlist-when">{f.duration(r.durationMs)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
