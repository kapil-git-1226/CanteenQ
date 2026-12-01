import { AnimatePresence } from 'framer-motion';
import { Route, Routes, useLocation } from 'react-router-dom';
import { AppShell } from './components/layout/AppShell';
import { PageTransition } from './components/layout/PageTransition';
import { routes } from './routes';

export function App() {
  const location = useLocation();
  return (
    <AppShell>
      <AnimatePresence mode="wait" initial={false}>
        <Routes location={location} key={location.pathname}>
          {routes.map((r) => (
            <Route
              key={r.path}
              path={r.path}
              element={<PageTransition>{r.element}</PageTransition>}
            />
          ))}
          <Route
            path="*"
            element={
              <PageTransition>
                <p role="alert">Page not found.</p>
              </PageTransition>
            }
          />
        </Routes>
      </AnimatePresence>
    </AppShell>
  );
}
