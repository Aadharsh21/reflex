import { useQuery } from '@tanstack/react-query';
import { api } from '../api.ts';
import { Empty, ErrorState, PageHead, Skeleton } from '../components.tsx';
import * as f from '../format.ts';

export function HolesPage() {
  const q = useQuery({ queryKey: ['holes'], queryFn: api.holes });
  if (q.error) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const total = (q.data ?? []).reduce(
    (a, h) => ({ usd: a.usd + h.spent.usd, calls: a.calls + h.calls }),
    { usd: 0, calls: 0 },
  );
  return (
    <>
      <PageHead title="AI steps">
        {q.data &&
          q.data.length > 0 &&
          `${f.plural(total.calls, 'call')}, ${f.usd(total.usd)} in all. These are the only parts of a script that call Claude.`}
      </PageHead>
      {!q.data ? (
        <Skeleton lines={6} />
      ) : q.data.length === 0 ? (
        <Empty title="No AI steps have run">
          <p>
            Most scripts never call a model. When a step needs judgment, like writing release notes,
            the script calls Claude for just that step with a budget, and its cost shows up here.
          </p>
        </Empty>
      ) : (
        <div className="table-wrap">
          <table className="table holes">
            <thead>
              <tr>
                <th className="col-name">Step</th>
                <th className="num-col">Calls</th>
                <th className="num-col">Answered without a call</th>
                <th className="num-col">Tokens</th>
                <th className="num-col">Cost</th>
                <th className="num-col">Per call</th>
              </tr>
            </thead>
            <tbody>
              {q.data.map((h) => {
                const paid = h.calls - h.cached - h.learned;
                return (
                  <tr key={`${h.script}/${h.hole}`}>
                    <td className="col-name">
                      <span className="script-name" title={h.hole}>
                        {h.hole}
                      </span>
                      <span className="script-desc muted" title={h.script}>
                        in {h.script}
                      </span>
                    </td>
                    <td className="num-col num" data-label="Calls">
                      {f.count(h.calls)}
                    </td>
                    <td className="num-col num" data-label="Without a call">
                      {h.calls ? `${Math.round(((h.cached + h.learned) / h.calls) * 100)}%` : 'n/a'}
                    </td>
                    <td className="num-col num" data-label="Tokens">
                      {f.tokens(h.spent.tokens)}
                    </td>
                    <td className="num-col num" data-label="Cost">
                      {f.usd(h.spent.usd)}
                    </td>
                    <td className="num-col num" data-label="Per call">
                      {paid > 0 ? f.usd(h.spent.usd / paid) : 'n/a'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="footnote muted">
        An answer comes without a call when the same input was answered before (cached), or when
        Reflex learned the step always gives the same answer and made it a constant.
      </p>
    </>
  );
}
