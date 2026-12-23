import { lazy, Suspense, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { SessionProvider, useSession } from './lib/session';
import { UploadsProvider } from './lib/uploads';
import { ToastProvider } from './components/ui/toast';
import { Spinner } from './components/ui';
import { ShareViewPage } from './pages/public/ShareView';

// The public share page stays in the main bundle so WhatsApp links open fast on 3G;
// everything behind sign-in loads on demand.
const AppShell = lazy(() => import('./components/layout/AppShell').then((m) => ({ default: m.AppShell })));
const LoginPage = lazy(() => import('./pages/auth/Login').then((m) => ({ default: m.LoginPage })));
const CallbackPage = lazy(() => import('./pages/auth/Callback').then((m) => ({ default: m.CallbackPage })));
const CreateWorkspacePage = lazy(() => import('./pages/auth/CreateWorkspace').then((m) => ({ default: m.CreateWorkspacePage })));
const DashboardPage = lazy(() => import('./pages/workspace/Dashboard').then((m) => ({ default: m.DashboardPage })));
const FilesPage = lazy(() => import('./pages/workspace/Files').then((m) => ({ default: m.FilesPage })));
const CollectionPage = lazy(() => import('./pages/workspace/Collection').then((m) => ({ default: m.CollectionPage })));
const AssetPage = lazy(() => import('./pages/workspace/Asset').then((m) => ({ default: m.AssetPage })));
const ApprovalsPage = lazy(() => import('./pages/workspace/Approvals').then((m) => ({ default: m.ApprovalsPage })));
const ShareLinksPage = lazy(() => import('./pages/workspace/ShareLinks').then((m) => ({ default: m.ShareLinksPage })));
const MembersPage = lazy(() => import('./pages/workspace/Members').then((m) => ({ default: m.MembersPage })));
const SettingsPage = lazy(() => import('./pages/workspace/Settings').then((m) => ({ default: m.SettingsPage })));
const NotificationsPage = lazy(() => import('./pages/workspace/Notifications').then((m) => ({ default: m.NotificationsPage })));

function RequireSession({ children }: { children: ReactNode }) {
  const { session, loading } = useSession();
  const location = useLocation();
  if (loading)
    return (
      <div className="center-page">
        <Spinner label="Loading VaultKit" />
      </div>
    );
  if (!session) return <Navigate to={`/login?return_to=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  return <>{children}</>;
}

const fallback = (
  <div className="center-page">
    <Spinner />
  </div>
);

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/s/:token" element={<ShareViewPage />} />
      <Route
        path="/*"
        element={
          <SessionProvider>
            <UploadsProvider>
              <Suspense fallback={fallback}>
                <Routes>
                  <Route path="/login" element={<LoginPage />} />
                  <Route path="/auth/callback" element={<CallbackPage />} />
                  <Route path="/signup" element={<CreateWorkspacePage />} />
                  <Route
                    element={
                      <RequireSession>
                        <AppShell />
                      </RequireSession>
                    }
                  >
                    <Route index element={<DashboardPage />} />
                    <Route path="files" element={<FilesPage />} />
                    <Route path="collections/:id" element={<CollectionPage />} />
                    <Route path="assets/:id" element={<AssetPage />} />
                    <Route path="approvals" element={<ApprovalsPage />} />
                    <Route path="share-links" element={<ShareLinksPage />} />
                    <Route path="members" element={<MembersPage />} />
                    <Route path="settings" element={<SettingsPage />} />
                    <Route path="notifications" element={<NotificationsPage />} />
                    <Route path="*" element={<Navigate to="/" replace />} />
                  </Route>
                </Routes>
              </Suspense>
            </UploadsProvider>
          </SessionProvider>
        }
      />
    </Routes>
  );
}

export function App() {
  return (
    <ToastProvider>
      <BrowserRouter>
        <AppRoutes />
      </BrowserRouter>
    </ToastProvider>
  );
}
