import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import './styles/index.css';
import { applyTheme, useThemeStore } from './store/theme';
import { API_URL } from './lib/env';

applyTheme(useThemeStore.getState().theme);

const container = document.getElementById('root');
if (!container) throw new Error('Root element #root not found');

createRoot(container).render(
  <StrictMode>
    <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <App />
    </BrowserRouter>
  </StrictMode>,
);

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  const workerUrl = new URL('/sw.js', window.location.origin);
  workerUrl.searchParams.set(
    'menu',
    new URL(`${API_URL}/public/menu`, window.location.origin).href,
  );
  void navigator.serviceWorker
    .register(workerUrl)
    .then(() => navigator.serviceWorker.ready)
    .then((registration) => {
      const refresh = () => registration.active?.postMessage('refresh-public-menu');
      refresh();
      window.addEventListener('online', refresh);
    })
    .catch(() => undefined);
}
