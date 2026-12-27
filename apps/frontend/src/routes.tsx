import { Navigate, Route } from 'react-router-dom';
import { lazy } from 'react';
import { AppShell } from './components/layout/AppShell';
import { AnimatedOutlet } from './components/layout/AnimatedOutlet';
import { RoleShell } from './components/layout/RoleShell';
import { RealtimeProvider } from './features/realtime/RealtimeProvider';
import { ProtectedRoute, PublicOnlyRoute, RoleRedirect } from './features/auth/ProtectedRoute';
import { AdminHomePage } from './pages/admin/AdminHomePage';
import { MenuManagerPage } from './pages/admin/MenuManagerPage';
import { SlotSettingsPage } from './pages/admin/SlotSettingsPage';
import { DesignPage } from './pages/public/DesignPage';
import { FoundationPage } from './pages/public/FoundationPage';
import { LoginPage } from './pages/public/LoginPage';
import { RegisterPage } from './pages/public/RegisterPage';
import { StaffHomePage } from './pages/staff/StaffHomePage';
import { PickupPage } from './pages/staff/PickupPage';
import { StockPage } from './pages/staff/StockPage';
import { TokenDisplayPage } from './pages/public/TokenDisplayPage';
import { CheckoutPage } from './pages/student/CheckoutPage';
import { MenuPage } from './pages/student/MenuPage';
import { OrderDetailPage } from './pages/student/OrderDetailPage';
import { ProfilePage } from './pages/student/ProfilePage';
import { SlotsPage } from './pages/student/SlotsPage';

const AnalyticsPage = lazy(() =>
  import('./pages/admin/AnalyticsPage').then((page) => ({ default: page.AnalyticsPage })),
);
import { StudentHomePage } from './pages/student/StudentHomePage';

/** Route tree. Role areas are guarded client-side; the API enforces the same rules server-side. */
export const appRoutes = (
  <>
    <Route path="/" element={<RoleRedirect />} />

    <Route element={<AnimatedOutlet />}>
      <Route
        path="/login"
        element={
          <PublicOnlyRoute>
            <LoginPage />
          </PublicOnlyRoute>
        }
      />
      <Route
        path="/register"
        element={
          <PublicOnlyRoute>
            <RegisterPage />
          </PublicOnlyRoute>
        }
      />
    </Route>

    <Route path="/display/:outletId" element={<TokenDisplayPage />} />

    <Route element={<AppShell />}>
      <Route path="/status" element={<FoundationPage />} />
      <Route path="/design" element={<DesignPage />} />
      <Route path="*" element={<p role="alert">Page not found.</p>} />
    </Route>

    <Route
      element={
        <ProtectedRoute roles={['student']}>
          <RealtimeProvider>
            <RoleShell role="student" />
          </RealtimeProvider>
        </ProtectedRoute>
      }
    >
      <Route path="/app" element={<StudentHomePage />} />
      <Route path="/app/menu" element={<MenuPage />} />
      <Route path="/app/slots" element={<SlotsPage />} />
      <Route path="/app/checkout" element={<CheckoutPage />} />
      <Route path="/app/orders" element={<Navigate to="/app/profile" replace />} />
      <Route path="/app/orders/:id" element={<OrderDetailPage />} />
      <Route path="/app/history" element={<Navigate to="/app/profile" replace />} />
      <Route path="/app/profile" element={<ProfilePage />} />
    </Route>
    <Route
      element={
        <ProtectedRoute roles={['staff']}>
          <RealtimeProvider>
            <RoleShell role="staff" />
          </RealtimeProvider>
        </ProtectedRoute>
      }
    >
      <Route path="/staff" element={<StaffHomePage />} />
      <Route path="/staff/pickup" element={<PickupPage />} />
      <Route path="/staff/stock" element={<StockPage />} />
    </Route>
    <Route
      element={
        <ProtectedRoute roles={['admin']}>
          <RealtimeProvider>
            <RoleShell role="admin" />
          </RealtimeProvider>
        </ProtectedRoute>
      }
    >
      <Route path="/admin" element={<AdminHomePage />} />
      <Route path="/admin/menu" element={<MenuManagerPage />} />
      <Route path="/admin/slots" element={<SlotSettingsPage />} />
      <Route path="/admin/analytics" element={<AnalyticsPage />} />
    </Route>
  </>
);
