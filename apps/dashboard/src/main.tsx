import '@fontsource-variable/mona-sans/wdth.css';
import '@fontsource-variable/geist-mono/wght.css';
import './styles.css';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { applyTheme } from './prefs.ts';
import { Router } from './router.tsx';

// Show what we have at once and refresh quietly in the background; runs land while the page is open.
const client = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      refetchInterval: 15_000,
      refetchOnWindowFocus: true,
      retry: (n, e) => n < 2 && ![401, 404].includes((e as { status?: number }).status ?? 0),
    },
  },
});

applyTheme();
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <Router>
        <App />
      </Router>
    </QueryClientProvider>
  </StrictMode>,
);
