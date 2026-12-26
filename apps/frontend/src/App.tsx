import { useEffect } from 'react';
import { Routes } from 'react-router-dom';
import { bootstrapSession } from './features/auth/actions';
import { appRoutes } from './routes';
import { useAuthStore } from './store/auth';
import { useOnline } from './hooks/useOnline';

export function App() {
  const online = useOnline();
  // Restore the session from the httpOnly refresh cookie once, on first load.
  useEffect(() => {
    if (useAuthStore.getState().status === 'unknown') void bootstrapSession();
  }, []);

  return (
    <>
      {!online && (
        <p role="status" className="bg-paper px-4 py-2 text-center text-sm text-ink">
          You’re offline. Reconnect to confirm current order, payment, and pickup information.
        </p>
      )}
      <Routes>{appRoutes}</Routes>
    </>
  );
}
