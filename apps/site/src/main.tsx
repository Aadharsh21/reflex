import '@fontsource-variable/mona-sans/wdth.css';
import '@fontsource-variable/geist-mono/wght.css';
import './styles.css';
import { createRoot, hydrateRoot } from 'react-dom/client';
import { App } from './App.tsx';

const root = document.getElementById('root')!;
// The build writes the page into index.html; the dev server does not.
if (root.firstElementChild) hydrateRoot(root, <App />);
else createRoot(root).render(<App />);
