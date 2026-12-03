import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  Boxes,
  Gauge,
  Lightbulb,
  Moon,
  Settings,
  Sparkles,
  Sun,
  SunMoon,
} from 'lucide-react';
import { useEffect } from 'react';
import { api } from './api.ts';
import { HolesPage } from './pages/Holes.tsx';
import { LibraryPage } from './pages/Library.tsx';
import { OverviewPage } from './pages/Overview.tsx';
import { RunPage, RunsPage } from './pages/Runs.tsx';
import { SettingsPage } from './pages/Settings.tsx';
import { SuggestionsPage } from './pages/Suggestions.tsx';
import { usePref } from './prefs.ts';
import { Link, useRoute } from './router.tsx';

const NAV = [
  { to: '/', label: 'Overview', icon: Gauge },
  { to: '/library', label: 'Library', icon: Boxes },
  { to: '/runs', label: 'Runs', icon: Activity },
  { to: '/holes', label: 'AI steps', icon: Sparkles },
  { to: '/suggestions', label: 'Suggestions', icon: Lightbulb },
  { to: '/settings', label: 'Settings', icon: Settings },
] as const;

type Theme = 'system' | 'light' | 'dark';

export function App() {
  const { path } = useRoute();
  const pathname = path.split('?')[0] ?? '/';
  const pending = useQuery({ queryKey: ['suggestions'], queryFn: api.suggestions });
  const settings = useQuery({ queryKey: ['settings'], queryFn: api.settings });
  const [theme, setTheme] = usePref<Theme>('theme', 'system');
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  const nextTheme: Record<Theme, Theme> = { system: 'light', light: 'dark', dark: 'system' };
  const ThemeIcon = theme === 'light' ? Sun : theme === 'dark' ? Moon : SunMoon;

  const runMatch = /^\/runs\/([\w-]+)$/.exec(pathname);
  const page = runMatch ? (
    <RunPage id={runMatch[1]!} />
  ) : pathname === '/library' ? (
    <LibraryPage />
  ) : pathname === '/runs' ? (
    <RunsPage />
  ) : pathname === '/holes' ? (
    <HolesPage />
  ) : pathname === '/suggestions' ? (
    <SuggestionsPage />
  ) : pathname === '/settings' ? (
    <SettingsPage />
  ) : (
    <OverviewPage />
  );

  return (
    <div className="shell">
      <a href="#main" className="skip">
        Skip to content
      </a>
      <aside className="rail">
        <Link to="/" className="brand" aria-label="Reflex overview">
          <svg viewBox="0 0 32 32" width="26" height="26" aria-hidden="true">
            <path
              d="M7 10h18M7 16h13"
              stroke="currentColor"
              strokeWidth="3"
              strokeLinecap="round"
              opacity="0.55"
            />
            <path d="M7 22h8" stroke="var(--loud)" strokeWidth="3" strokeLinecap="round" />
          </svg>
          <span>Reflex</span>
        </Link>
        <nav aria-label="Pages">
          <ul>
            {NAV.map(({ to, label, icon: Icon }) => {
              const active = to === '/' ? pathname === '/' : pathname.startsWith(to);
              const count = to === '/suggestions' ? (pending.data?.length ?? 0) : 0;
              return (
                <li key={to}>
                  <Link to={to} className="nav-link" aria-current={active ? 'page' : undefined}>
                    <Icon size={18} aria-hidden="true" />
                    <span className="nav-label">{label}</span>
                    {count > 0 && (
                      <>
                        <span className="badge num" aria-hidden="true">
                          {count > 99 ? '99+' : count}
                        </span>
                        <span className="sr-only">, {count} waiting</span>
                      </>
                    )}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
        <div className="rail-foot">
          {settings.data && (
            <Link
              to="/settings"
              className="rec"
              aria-label={settings.data.capturePaused ? 'Recording paused' : 'Recording on'}
            >
              <span className="rec-dot" data-on={!settings.data.capturePaused} />
              <span className="nav-label">
                {settings.data.capturePaused ? 'Recording paused' : 'Recording'}
              </span>
            </Link>
          )}
          <button
            type="button"
            className="icon-btn rail-btn"
            onClick={() => setTheme(nextTheme[theme])}
            aria-label={`Theme: ${theme}. Switch to ${nextTheme[theme]}`}
            title={`Theme: ${theme}`}
          >
            <ThemeIcon size={18} aria-hidden="true" />
          </button>
        </div>
      </aside>
      <main id="main" className="main" key={pathname}>
        {page}
      </main>
    </div>
  );
}
