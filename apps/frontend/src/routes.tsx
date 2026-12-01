import type { ReactElement } from 'react';
import { DesignPage } from './pages/public/DesignPage';
import { FoundationPage } from './pages/public/FoundationPage';

export interface AppRoute {
  path: string;
  element: ReactElement;
}

export const routes: AppRoute[] = [
  { path: '/', element: <FoundationPage /> },
  { path: '/design', element: <DesignPage /> },
];
