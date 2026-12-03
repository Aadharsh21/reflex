import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Settings } from '../api.ts';
import { Command, ErrorState, PageHead, Skeleton, Switch } from '../components.tsx';
import * as f from '../format.ts';

export function SettingsPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['settings'], queryFn: api.settings });
  const save = useMutation({
    mutationFn: ({ path, body }: { path: string; body: unknown }) => api.post<Settings>(path, body),
    onSuccess: (s) => qc.setQueryData(['settings'], s),
  });
  if (q.error) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const s = q.data;
  const busy = save.isPending;
  return (
    <>
      <PageHead title="Settings" />
      {save.error && <ErrorState error={save.error} />}
      {!s ? (
        <Skeleton lines={8} />
      ) : (
        <div className="settings">
          <section className="setting-group" aria-labelledby="cap-h">
            <h2 id="cap-h">Recording</h2>
            <div className="setting">
              <div>
                <p className="setting-name">Record Claude Code sessions</p>
                <p className="muted small">
                  Reflex keeps a local, redacted record of what Claude Code does so it can spot
                  repeats and build scripts. Nothing leaves this machine.{' '}
                  {s.reflexignore
                    ? 'This repo has a .reflexignore.'
                    : 'Add a .reflexignore to leave out files or a whole repo.'}
                </p>
              </div>
              <Switch
                label="Record Claude Code sessions"
                checked={!s.capturePaused}
                busy={busy}
                onChange={(on) => save.mutate({ path: '/api/capture', body: { paused: !on } })}
              />
            </div>
            <div className="setting">
              <div>
                <p className="setting-name">Stored data</p>
                <p className="muted small">
                  {f.bytes(s.dataBytes)} in <code className="path">{s.home}</code>
                </p>
              </div>
            </div>
          </section>

          <section className="setting-group" aria-labelledby="bi-h">
            <h2 id="bi-h">Built-in scripts</h2>
            <p className="muted small">
              Ready-made scripts for everyday chores. A script of yours with the same name always
              wins.
            </p>
            {s.builtins.length === 0 ? (
              <p className="muted">Built-in scripts are turned off for this install.</p>
            ) : (
              <ul className="toggles">
                {s.builtins.map((b) => (
                  <li key={b.name}>
                    <span className="toggle-name">{b.name}</span>
                    <Switch
                      label={`Built-in ${b.name}`}
                      checked={b.on}
                      busy={busy}
                      onChange={(on) =>
                        save.mutate({ path: '/api/builtins', body: { name: b.name, on } })
                      }
                    />
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="setting-group" aria-labelledby="tr-h">
            <h2 id="tr-h">Triggers in this repo</h2>
            {s.triggers.length === 0 ? (
              <>
                <p className="muted small">
                  Run a script after a commit, on a schedule, or when files change.
                </p>
                <Command>rfx on git:post-commit run changelog</Command>
              </>
            ) : (
              <ul className="toggles">
                {s.triggers.map((t) => (
                  <li key={t.id}>
                    <span className="toggle-name">
                      <code>{t.event}</code> runs <strong>{t.script}</strong>
                    </span>
                    <Command>{`rfx off ${t.id}`}</Command>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <p className="footnote muted">
            Dollar amounts use Claude API prices as of {s.pricesAsOf}.
          </p>
        </div>
      )}
    </>
  );
}
