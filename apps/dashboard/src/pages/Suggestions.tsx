import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { api, type SuggestionSummary } from '../api.ts';
import { Command, Empty, ErrorState, PageHead, Skeleton } from '../components.tsx';
import * as f from '../format.ts';

export function SuggestionsPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['suggestions'], queryFn: api.suggestions });
  const dismiss = useMutation({
    mutationFn: (id: string) =>
      api.post<SuggestionSummary[]>(`/api/suggestions/${encodeURIComponent(id)}/dismiss`, {}),
    // Gone from the list at once; back if the server says no.
    onMutate: async (id) => {
      await qc.cancelQueries({ queryKey: ['suggestions'] });
      const before = qc.getQueryData<SuggestionSummary[]>(['suggestions']);
      qc.setQueryData<SuggestionSummary[]>(['suggestions'], (xs) => xs?.filter((s) => s.id !== id));
      return { before };
    },
    onError: (_e, _id, c) => qc.setQueryData(['suggestions'], c?.before),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['suggestions'] });
      qc.invalidateQueries({ queryKey: ['overview'] });
    },
  });

  if (q.error) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  return (
    <>
      <PageHead title="Suggestions">
        Tasks you did more than once that could become a script.
      </PageHead>
      {dismiss.error && <ErrorState error={dismiss.error} />}
      {!q.data ? (
        <Skeleton lines={4} />
      ) : q.data.length === 0 ? (
        <Empty title="Nothing to suggest right now" action={<Command>rfx suggest</Command>}>
          <p>
            Reflex watches for tasks you repeat in Claude Code and offers each one once. Dismissed
            ones never come back.
          </p>
        </Empty>
      ) : (
        <ul className="suggestions">
          {q.data.map((s) => (
            <li key={s.id} className="suggestion">
              <div className="suggestion-main">
                <p className="suggestion-intent">{s.intent}</p>
                <p className="muted small">
                  Done {f.plural(s.times, 'time')}
                  {s.spent &&
                    `, Claude spent ${f.tokens(s.spent.tokens)} tokens (${f.usd(s.spent.usd)}) on it so far`}{' '}
                  · last {f.ago(s.updatedAt)}
                  <span className="path" title={s.root}>
                    {' '}
                    · {s.root}
                  </span>
                </p>
              </div>
              <div className="suggestion-actions">
                <Command>{`rfx accept ${s.id}`}</Command>
                <button
                  type="button"
                  className="btn btn-quiet"
                  onClick={() => dismiss.mutate(s.id)}
                  disabled={dismiss.isPending && dismiss.variables === s.id}
                >
                  <X size={15} aria-hidden="true" /> Dismiss
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="footnote muted">
        Accepting builds and verifies the script in a sandbox, which can make a small Claude call to
        name it, so it runs from your terminal where you can see it.
      </p>
    </>
  );
}
