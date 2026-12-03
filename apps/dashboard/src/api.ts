// The dashboard's view of the `rfx ui` API. Types come straight from the server's data module,
// so the two cannot drift apart.
import type {
  Baseline,
  HoleSummary,
  Overview,
  RunJournal,
  RunSummary,
  ScriptSummary,
  Settings,
  SuggestionSummary,
} from '../../../packages/cli/src/ui/data.ts';

export type {
  Baseline,
  HoleSummary,
  Overview,
  RunJournal,
  RunSummary,
  ScriptSummary,
  Settings,
  SuggestionSummary,
};
export type RunDetail = RunSummary & { journal: RunJournal; baseline: Baseline | null };

/** Writes need the per-launch key the server put in the page. */
const token = () =>
  document.querySelector<HTMLMetaElement>('meta[name="reflex-token"]')?.content ?? '';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { credentials: 'same-origin', ...init });
  } catch {
    throw new ApiError(0, 'The dashboard server is not answering. Is `rfx ui` still running?');
  }
  if (res.status === 401)
    throw new ApiError(401, 'This tab lost its key. Run `rfx ui` and open the new link.');
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  if (!res.ok) throw new ApiError(res.status, body?.error ?? 'Something went wrong on the server.');
  return body as T;
}

export const api = {
  overview: () => call<Overview>('/api/overview'),
  library: () => call<ScriptSummary[]>('/api/library'),
  runs: (script?: string) =>
    call<RunSummary[]>(
      `/api/runs?limit=500${script ? `&script=${encodeURIComponent(script)}` : ''}`,
    ),
  run: (id: string) => call<RunDetail>(`/api/runs/${encodeURIComponent(id)}`),
  holes: () => call<HoleSummary[]>('/api/holes'),
  suggestions: () => call<SuggestionSummary[]>('/api/suggestions'),
  settings: () => call<Settings>('/api/settings'),
  post: <T>(path: string, body: unknown) =>
    call<T>(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Reflex-Token': token() },
      body: JSON.stringify(body),
    }),
};
