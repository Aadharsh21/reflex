import { AlertTriangle, Check, Copy, RotateCw } from 'lucide-react';
import { type CSSProperties, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import type { Baseline } from './api.ts';
import * as f from './format.ts';

export interface Money {
  tokens: number;
  usd: number;
}

/**
 * The signature mark: what Claude spent doing the task from scratch (the full track) against what
 * the script spent replaying it (the orange part). A track with no baseline is drawn dashed.
 */
export function CollapseBar({
  baseline,
  spent,
  label = true,
  size = 'md',
}: {
  baseline: Money | Baseline | null;
  spent: Money;
  label?: boolean;
  size?: 'sm' | 'md';
}) {
  if (!baseline || baseline.tokens <= 0)
    return (
      <div className={`collapse collapse-${size}`}>
        <div className="collapse-track unmeasured" aria-hidden="true" />
        {label && (
          <div className="collapse-label muted">
            Reflex {f.tokens(spent.tokens)} tokens · from scratch not measured
          </div>
        )}
      </div>
    );
  const share = Math.min(1, spent.tokens / baseline.tokens);
  // A sliver stays visible, but a run that spent nothing shows none.
  const width = spent.tokens > 0 ? `max(3px, ${(share * 100).toFixed(2)}%)` : '0%';
  return (
    <div className={`collapse collapse-${size}`}>
      <div
        className="collapse-track"
        role="img"
        aria-label={`Claude from scratch ${f.tokens(baseline.tokens)} tokens, Reflex ${f.tokens(spent.tokens)} tokens`}
      >
        <div className="collapse-spent" style={{ '--w': width } as CSSProperties} />
      </div>
      {label && (
        <div className="collapse-label">
          <span>
            <span className="key key-spent" aria-hidden="true" />
            Reflex <strong className="num">{f.tokens(spent.tokens)}</strong>
          </span>
          <span>
            <span className="key key-base" aria-hidden="true" />
            From scratch <strong className="num">{f.tokens(baseline.tokens)}</strong>
          </span>
        </div>
      )}
    </div>
  );
}

export function Pill({
  tone,
  children,
}: {
  tone: 'ok' | 'bad' | 'warn' | 'quiet' | 'accent';
  children: ReactNode;
}) {
  return <span className={`pill pill-${tone}`}>{children}</span>;
}

export function StatusPill({ status }: { status: string }) {
  const tone =
    status === 'ok' ? 'ok' : status === 'failed' ? 'bad' : status === 'held' ? 'warn' : 'quiet';
  const text =
    status === 'ok'
      ? 'Done'
      : status === 'failed'
        ? 'Failed'
        : status === 'held'
          ? 'Waiting for you'
          : status === 'aborted'
            ? 'Stopped'
            : status;
  return <Pill tone={tone}>{text}</Pill>;
}

export function Skeleton({ lines = 3, height }: { lines?: number; height?: number }) {
  return (
    <div className="skeleton" role="status" aria-busy="true" aria-label="Loading">
      {height ? (
        <div className="sk-block" style={{ height }} />
      ) : (
        Array.from({ length: lines }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: placeholder lines have no identity
          <div key={i} className="sk-line" style={{ width: `${92 - ((i * 17) % 40)}%` }} />
        ))
      )}
    </div>
  );
}

export function Empty({
  title,
  children,
  action,
}: {
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <h2 className="h3">{title}</h2>
      <div className="empty-body">{children}</div>
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, retry }: { error: unknown; retry?: () => void }) {
  const message = error instanceof Error ? error.message : 'Something went wrong.';
  return (
    <div className="error-state" role="alert">
      <AlertTriangle size={18} aria-hidden="true" />
      <p>{message}</p>
      {retry && (
        <button type="button" className="btn btn-quiet" onClick={retry}>
          <RotateCw size={15} aria-hidden="true" /> Try again
        </button>
      )}
    </div>
  );
}

/** A command to paste into a terminal, with a copy button that confirms. */
export function Command({ children }: { children: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(children);
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1400);
    } catch {}
  };
  return (
    <div className="command">
      <code>{children}</code>
      <button
        type="button"
        className="icon-btn"
        onClick={copy}
        aria-label={copied ? 'Copied' : `Copy ${children}`}
      >
        <span className="swap">
          {copied ? (
            <Check key="done" size={15} aria-hidden="true" className="done" />
          ) : (
            <Copy key="copy" size={15} aria-hidden="true" />
          )}
        </span>
      </button>
    </div>
  );
}

export function Switch({
  checked,
  onChange,
  label,
  busy,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  busy?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className="switch"
      data-busy={busy}
      disabled={busy}
      onClick={() => onChange(!checked)}
    >
      <span className="switch-thumb" />
    </button>
  );
}

export function Effects({ effects }: { effects: string[] }) {
  if (!effects.length) return <span className="muted">none</span>;
  return (
    <span className="effects">
      {effects.map((e) => (
        <span key={e} className={`effect effect-${e}`} title={EFFECT_HELP[e] ?? e}>
          {EFFECT_NAME[e] ?? e}
        </span>
      ))}
    </span>
  );
}
const EFFECT_NAME: Record<string, string> = {
  pure: 'pure',
  read: 'reads',
  'local-write': 'writes files',
  external: 'external',
  unknown: 'unknown',
};
const EFFECT_HELP: Record<string, string> = {
  read: 'Reads files or runs read-only commands',
  'local-write': 'Changes files in your project',
  external: 'Reaches outside your machine (push, publish, send). Asks before it does.',
  unknown: 'Runs commands Reflex cannot classify. Asks before it does.',
};

export function Disclosure({ summary, children }: { summary: ReactNode; children: ReactNode }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <div className="disclosure" data-open={open}>
      <button
        type="button"
        className="disclosure-btn"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        {summary}
      </button>
      <div id={id} className="disclosure-body" hidden={!open}>
        {children}
      </div>
    </div>
  );
}

export function PageHead({
  title,
  children,
  hidden,
}: {
  title: string;
  children?: ReactNode;
  /** Keep the heading for screen readers only, when the page opens with something louder. */
  hidden?: boolean | undefined;
}) {
  useEffect(() => {
    document.title = `${title} · Reflex`;
  }, [title]);
  return (
    <header className={hidden ? 'sr-only' : 'page-head'}>
      <h1>{title}</h1>
      {children && <div className="page-sub">{children}</div>}
    </header>
  );
}

/** A small set of mutually exclusive options shown as toggle buttons. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (v: T) => void;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset would bring a legend and borders this control does not want
    <div className="segmented" role="group" aria-label={label}>
      {options.map(([v, text]) => (
        <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)}>
          {text}
        </button>
      ))}
    </div>
  );
}
