import { useEffect } from 'react';
import { Routes } from 'react-router-dom';
import { bootstrapSession } from './features/auth/actions';
import { appRoutes } from './routes';
import { useAuthStore } from './store/auth';

export function App() {
  // Restore the session from the httpOnly refresh cookie once, on first load.
  useEffect(() => {
    if (useAuthStore.getState().status === 'unknown') void bootstrapSession();
  }, []);

  return <Routes>{appRoutes}</Routes>;
}
