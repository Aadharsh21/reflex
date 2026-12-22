import { useQuery } from '@tanstack/react-query';
import { Activity, Boxes, Gauge, Lightbulb, Moon, Settings, Sparkles, Sun } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { api } from './api.ts';
import { HolesPage } from './pages/Holes.tsx';
import { LibraryPage } from './pages/Library.tsx';
import { OverviewPage } from './pages/Overview.tsx';
import { RunPage, RunsPage } from './pages/Runs.tsx';
import { SettingsPage } from './pages/Settings.tsx';
import { SuggestionsPage } from './pages/Suggestions.tsx';
import { applyTheme, type Theme, usePref } from './prefs.ts';
import { Link, useRoute } from './router.tsx';

const NAV = [
  { to: '/', label: 'Overview', icon: Gauge },
  { to: '/library', label: 'Library', icon: Boxes },
  { to: '/runs', label: 'Runs', icon: Activity },
  { to: '/holes', label: 'AI steps', icon: Sparkles },
  { to: '/suggestions', label: 'Suggestions', icon: Lightbulb },
  { to: '/settings', label: 'Settings', icon: Settings },
] as const;

export function App() {
  const { path } = useRoute();
  const pathname = path.split('?')[0] ?? '/';
  const pending = useQuery({ queryKey: ['suggestions'], queryFn: api.suggestions });
  const settings = useQuery({ queryKey: ['settings'], queryFn: api.settings });
  const [theme, setTheme] = usePref<Theme>('theme', 'dark');
  useEffect(() => applyTheme(theme), [theme]);
  const nextTheme: Theme = theme === 'light' ? 'dark' : 'light';
  const ThemeIcon = theme === 'light' ? Moon : Sun;
  // On a phone the pages are a row that scrolls sideways; keep the current one in sight.
  const nav = useRef<HTMLElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the current link moves with the path
  useEffect(() => {
    const show = () => {
      const link = nav.current?.querySelector<HTMLElement>('[aria-current]');
      if (link) nav.current!.scrollLeft = link.offsetLeft - 48;
    };
    show();
    // The row gets wider when the font arrives and when the suggestions badge appears.
    document.fonts.ready.then(show);
  }, [pathname, pending.data?.length]);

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
          Reflex
        </Link>
        <nav aria-label="Pages" ref={nav}>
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
            onClick={() => setTheme(nextTheme)}
            aria-label={`Switch to the ${nextTheme} theme`}
            title={`Switch to the ${nextTheme} theme`}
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
