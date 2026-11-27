import { Navigate, useRoutes, useSearchParams, type Location } from 'react-router-dom';
import { DashboardPage } from '@/features/dashboard/DashboardPage';
import { UsagePage } from '@/features/usage/UsagePage';
import { ProvidersWorkbenchPage } from '@/features/providers/ProvidersWorkbenchPage';
import { ModelsPage } from '@/features/models/ModelsPage';
import { AuthFilesPage } from '@/features/authFiles/AuthFilesPage';
import { AuthFilesOAuthExcludedEditPage } from '@/features/authFiles/AuthFilesOAuthExcludedEditPage';
import { AuthFilesOAuthModelAliasEditPage } from '@/features/authFiles/AuthFilesOAuthModelAliasEditPage';
import { QuotaPage } from '@/features/quota/QuotaPage';
import { ConfigPage } from '@/features/config/ConfigPage';
import { LogsPage } from '@/features/logs/LogsPage';
import { SystemPage } from '@/features/system/SystemPage';
import { logsTabSearch, type LogsTab } from '@/lib/logsTabs';

/** Legacy log routes now land on the unified Logs page, preserving an open detail id. */
function RedirectToUnifiedLogs({ tab }: { tab: LogsTab }) {
  const [searchParams] = useSearchParams();
  return <Navigate to={`/logs?${logsTabSearch(tab, searchParams.get('id'))}`} replace />;
}

const routes = [
  { path: '/', element: <DashboardPage /> },
  { path: '/dashboard', element: <DashboardPage /> },
  { path: '/usage', element: <UsagePage /> },
  { path: '/settings', element: <Navigate to="/config" replace /> },
  { path: '/api-keys', element: <Navigate to="/config" replace /> },
  { path: '/quick-start/*', element: <Navigate to="/ai-providers" replace /> },
  { path: '/ai-providers', element: <ProvidersWorkbenchPage /> },
  { path: '/ai-providers/*', element: <Navigate to="/ai-providers" replace /> },
  { path: '/providers', element: <Navigate to="/ai-providers" replace /> },
  { path: '/dashboard/providers', element: <Navigate to="/ai-providers" replace /> },
  { path: '/models', element: <ModelsPage /> },
  { path: '/auth-files', element: <AuthFilesPage /> },
  { path: '/auth-files/oauth-excluded', element: <AuthFilesOAuthExcludedEditPage /> },
  { path: '/auth-files/oauth-model-alias', element: <AuthFilesOAuthModelAliasEditPage /> },
  { path: '/oauth', element: <Navigate to="/ai-providers" replace /> },
  { path: '/oauth/*', element: <Navigate to="/ai-providers" replace /> },
  { path: '/quota', element: <QuotaPage /> },
  { path: '/config', element: <ConfigPage /> },
  { path: '/logs', element: <LogsPage /> },
  { path: '/logs/requests', element: <RedirectToUnifiedLogs tab="requests" /> },
  { path: '/console-log', element: <RedirectToUnifiedLogs tab="console" /> },
  { path: '/terminal', element: <RedirectToUnifiedLogs tab="console" /> },
  { path: '/dashboard/console-log', element: <RedirectToUnifiedLogs tab="console" /> },
  { path: '/system', element: <SystemPage /> },
  { path: '*', element: <Navigate to="/" replace /> },
];

export function MainRoutes({ location }: { location?: Location }) {
  return useRoutes(routes, location);
}
