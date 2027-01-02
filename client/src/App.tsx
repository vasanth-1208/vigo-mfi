import React, { Suspense, lazy, useEffect, useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from './context/AuthContext';
import { BranchProvider } from './context/BranchContext';
import { useAuth, useBranch } from './context/appContexts';
import { SidebarProvider } from './context/SidebarContext';
import { ThemeProvider } from './context/ThemeContext';
import { PwaProvider } from './context/PwaContext';
import { Layout } from './components/Layout';
import { GpsPromptHost } from './components/GpsPromptHost';
import { UiConfirmHost } from './components/UiConfirmHost';
import { initStaffGpsOnLogin } from './utils/location';
import { ALL_PAGE_PERMISSIONS, hasPageAccess } from './utils/permissions';
import { isOfflineOrNetworkError } from './services/api';
import { getOfflineMeta } from './utils/offlineDb';
import {
  hydrateQueryClientFromIndexedDb,
  prefetchStaffRoutesForOffline,
  startQueryCachePersistence,
  syncOfflineOutbox
} from './utils/offlineSync';

import { Login } from './pages/Login';
import { Dashboard } from './pages/Dashboard';
import { Collections } from './pages/Collections';

const Customers = lazy(() => import('./pages/Customers').then((m) => ({ default: m.Customers })));
const CustomerDetail = lazy(() => import('./pages/CustomerDetail').then((m) => ({ default: m.CustomerDetail })));
const Groups = lazy(() => import('./pages/Groups').then((m) => ({ default: m.Groups })));
const GroupDetail = lazy(() => import('./pages/GroupDetail').then((m) => ({ default: m.GroupDetail })));
const Loans = lazy(() => import('./pages/Loans').then((m) => ({ default: m.Loans })));
const LoanDetail = lazy(() => import('./pages/LoanDetail').then((m) => ({ default: m.LoanDetail })));
const CollectionCard = lazy(() => import('./pages/CollectionCard').then((m) => ({ default: m.CollectionCard })));
const LoanEnquiries = lazy(() => import('./pages/LoanEnquiries').then((m) => ({ default: m.LoanEnquiries })));
const LoanTiers = lazy(() => import('./pages/LoanTiers').then((m) => ({ default: m.LoanTiers })));
const ReloanEligible = lazy(() => import('./pages/ReloanEligible').then((m) => ({ default: m.ReloanEligible })));
const MasterData = lazy(() => import('./pages/MasterData').then((m) => ({ default: m.MasterData })));
const Pending = lazy(() => import('./pages/Pending').then((m) => ({ default: m.Pending })));
const OverduePage = lazy(() => import('./pages/Pending').then((m) => ({ default: m.OverduePage })));
const BadDebtsPage = lazy(() => import('./pages/Pending').then((m) => ({ default: m.BadDebtsPage })));
const Cashbook = lazy(() => import('./pages/Cashbook').then((m) => ({ default: m.Cashbook })));
const Expenses = lazy(() => import('./pages/Expenses').then((m) => ({ default: m.Expenses })));
const Transfers = lazy(() => import('./pages/Transfers').then((m) => ({ default: m.Transfers })));
const Notifications = lazy(() => import('./pages/Notifications').then((m) => ({ default: m.Notifications })));
const Logs = lazy(() => import('./pages/Logs').then((m) => ({ default: m.Logs })));
const Reports = lazy(() => import('./pages/Reports').then((m) => ({ default: m.Reports })));
const Branches = lazy(() => import('./pages/Branches').then((m) => ({ default: m.Branches })));
const PartnerInvestments = lazy(() => import('./pages/PartnerInvestments').then((m) => ({ default: m.PartnerInvestments })));
const Staff = lazy(() => import('./pages/Staff').then((m) => ({ default: m.Staff })));
const UserDetail = lazy(() => import('./pages/UserDetail').then((m) => ({ default: m.UserDetail })));
const KmTracker = lazy(() => import('./pages/KmTracker').then((m) => ({ default: m.KmTracker })));

const RouteFallback: React.FC = () => (
  <div className="flex items-center justify-center min-h-[45vh] text-xs font-semibold text-emerald-800 dark:text-emerald-200/80">
    Loading page...
  </div>
);

const CACHE_TTL_MS = 5 * 60 * 1000;

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      networkMode: 'offlineFirst',
      refetchOnWindowFocus: false,
      refetchOnReconnect: 'always',
      refetchOnMount: true,
      staleTime: CACHE_TTL_MS,
      refetchInterval: CACHE_TTL_MS,
      refetchIntervalInBackground: false,
      gcTime: 24 * 60 * 60 * 1000, // Keep persisted routes/data for 24h in memory/IndexedDB
      retry: (failureCount, error) => !isOfflineOrNetworkError(error) && failureCount < 1
    }
  }
});

/**
 * Coordinates automatic background sync of offline collections on reconnect
 * and morning route prefetching for COLLECTION_STAFF.
 */
const OfflineBootstrap: React.FC = () => {
  const { user, token, isOnline, isStaff } = useAuth();
  const { selectedBranchId } = useBranch();

  useEffect(() => {
    if (!user || !token || !isStaff) return;
    // Defer GPS prompt slightly until <GpsPromptHost /> finishes mounting, then check permission cleanly
    let cleanupGps: (() => void) | null = null;
    const timer = window.setTimeout(() => {
      cleanupGps = initStaffGpsOnLogin();
    }, 250);
    return () => {
      window.clearTimeout(timer);
      cleanupGps?.();
    };
  }, [user, token, isStaff]);

  useEffect(() => {
    if (!user || !token || !isStaff) return;
    const userId = String(user._id || user.id || '');
    const branchId = selectedBranchId || String(user.branchId || '');
    if (!userId || !branchId) return;

    const triggerSyncAndWarmup = async () => {
      if (!navigator.onLine) return;
      await syncOfflineOutbox(queryClient, { userId, branchId });

      // Prefetch all 7 weekday routes quietly if stale (> 30 mins) so dead-network routes are always ready
      const meta = await getOfflineMeta<{ syncedAt: number }>(`routePrefetch_${userId}_${branchId}`);
      const ageMs = meta?.value?.syncedAt ? Date.now() - meta.value.syncedAt : Infinity;
      if (ageMs > 30 * 60 * 1000) {
        await prefetchStaffRoutesForOffline(queryClient, { userId, branchId });
      }
    };

    const warmupTimer = window.setTimeout(() => {
      void triggerSyncAndWarmup();
    }, 1500);

    const handleOnline = () => {
      void syncOfflineOutbox(queryClient, { userId, branchId });
    };

    const handleSwMessage = (event: MessageEvent) => {
      if (event.data?.type === 'TRIGGER_OUTBOX_SYNC') {
        void syncOfflineOutbox(queryClient, { userId, branchId });
      }
    };

    window.addEventListener('online', handleOnline);
    navigator.serviceWorker?.addEventListener('message', handleSwMessage);

    return () => {
      window.clearTimeout(warmupTimer);
      window.removeEventListener('online', handleOnline);
      navigator.serviceWorker?.removeEventListener('message', handleSwMessage);
    };
  }, [user, token, isOnline, isStaff, selectedBranchId]);

  return null;
};

function getFirstAllowedPath(user: any, selectedBranchId: string): string | null {
  const match = ALL_PAGE_PERMISSIONS.find((p) => hasPageAccess(user, p.key, selectedBranchId));
  return match ? match.path : null;
}

const PublicOnlyRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { token, user, loading } = useAuth();

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-[#0b1710] text-emerald-100 text-xs">
        Loading VIGO MFI system...
      </div>
    );
  }

  if (token && user) {
    const first = getFirstAllowedPath(user, user.branchId || '') || '/';
    return <Navigate to={user.role === 'COLLECTION_STAFF' && hasPageAccess(user, 'collections', user.branchId) ? '/collections' : first} replace />;
  }

  return <>{children}</>;
};

const ProtectedRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { token, user, loading } = useAuth();

  // Wait for initial session verification or cross-tab BroadcastChannel handoff before redirecting
  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-screen bg-[#0d1d14] text-emerald-100 text-xs">
        <div className="w-8 h-8 border-2 border-emerald-700 border-t-[#ecc26a] rounded-full animate-spin mb-3" />
        <span className="font-semibold tracking-wide text-emerald-100/90">Verifying session...</span>
      </div>
    );
  }

  // If no session exists at all, redirect to /login
  if (!token || !user) {
    return <Navigate to="/login" replace />;
  }

  return <>{children}</>;
};

const NoBranchAccessNotice: React.FC = () => (
  <div className="max-w-lg mx-auto mt-16 p-6 rounded-2xl bg-[#edf5ef] dark:bg-[#112419] border border-[#cde0d3] dark:border-emerald-800/50 text-center space-y-2 shadow-sm">
    <h3 className="text-base font-black text-[#164b29] dark:text-[#ecc26a]">No Pages Permitted on Selected Branch</h3>
    <p className="text-xs text-stone-600 dark:text-stone-400">
      Your account currently does not have permission to view any modules on the selected branch. Switch branches in the top header or contact your Administrator.
    </p>
  </div>
);

const PermissionRoute: React.FC<{
  pageKey: string | string[];
  children: React.ReactNode;
}> = ({ pageKey, children }) => {
  const { user } = useAuth();
  const { selectedBranchId } = useBranch();
  if (!user) {
    return <Navigate to="/login" replace />;
  }
  const hasAccess = Array.isArray(pageKey)
    ? pageKey.some((k) => hasPageAccess(user, k, selectedBranchId))
    : hasPageAccess(user, pageKey, selectedBranchId);
  if (!hasAccess) {
    const fallback = getFirstAllowedPath(user, selectedBranchId);
    if (!fallback) {
      return <NoBranchAccessNotice />;
    }
    return <Navigate to={fallback} replace />;
  }
  return <>{children}</>;
};

const HomeOrRedirect: React.FC = () => {
  const { user } = useAuth();
  const { selectedBranchId } = useBranch();
  if (!user) {
    return <Navigate to="/login" replace />;
  }
  if (user.role === 'COLLECTION_STAFF' && hasPageAccess(user, 'collections', selectedBranchId)) {
    return <Navigate to="/collections" replace />;
  }
  if (!hasPageAccess(user, 'dashboard', selectedBranchId)) {
    const fallback = getFirstAllowedPath(user, selectedBranchId);
    if (!fallback) {
      return <NoBranchAccessNotice />;
    }
    return <Navigate to={fallback} replace />;
  }
  return <Dashboard />;
};

export const App: React.FC = () => {
  const [cacheHydrated, setCacheHydrated] = useState(false);

  useEffect(() => {
    let active = true;
    const unsubscribe = startQueryCachePersistence(queryClient);
    hydrateQueryClientFromIndexedDb(queryClient)
      .catch(() => {})
      .finally(() => {
        if (active) setCacheHydrated(true);
      });

    let invalidateTimer: number | null = null;
    const pendingRoots = new Set<string>();
    const getMutationQueryRoots = (endpoint = '', method = ''): string[] | null => {
      const ep = endpoint.split('?')[0].toLowerCase();
      const upperMethod = method.toUpperCase();
      if (ep.startsWith('/users')) {
        return ['users', 'usersDirectory', 'staffList', 'staffUsersList', 'deletedRecords7d'];
      }
      if (ep.startsWith('/loan-tiers')) {
        return ['loanTiers', 'loanPresets', 'deletedRecords7d'];
      }
      if (ep.startsWith('/enquiries')) {
        return ['enquiries', 'customers', 'groups', 'loans', 'deletedRecords7d'];
      }
      if (ep.startsWith('/km')) {
        return ep.includes('/pay') || ep.includes('fuel') || ep.includes('payout') || ep.includes('approve')
          ? ['kmLogs', 'expenses', 'dailyLedger', 'denominations', 'dashboardMetrics', 'branchesList', 'reportDaily', 'reportProfitLoss', 'deletedRecords7d']
          : ['kmLogs', 'deletedRecords7d'];
      }
      if (ep.startsWith('/take-to-cover') || ep.startsWith('/cashbook/take-to-cover')) {
        return ['takeToCover', 'deletedRecords7d'];
      }
      if (ep.startsWith('/cashbook/cash-bank-notes')) {
        return ['cashBankNotes', 'deletedRecords7d'];
      }
      if (ep.startsWith('/cashbook/denominations/previous-day-requests')) {
        return ['previousDayDenomRequests', 'denominations', 'dailyLedger', 'dashboardMetrics', 'branchesList', 'notifications', 'deletedRecords7d'];
      }
      if (ep.startsWith('/customers')) {
        const roots = ['customers', 'customersList', 'customer', 'loans', 'loansList', 'dailySheet', 'weeklySheet', 'reloans', 'pendingFollowUps', 'deletedRecords7d'];
        if (upperMethod !== 'PUT') roots.push('dashboardMetrics');
        return roots;
      }
      if (ep.startsWith('/groups')) {
        return ['groups', 'groupsList', 'group', 'loans', 'loansList', 'dailySheet', 'weeklySheet', 'staffCollections', 'pendingFollowUps', 'reloans', 'dashboardMetrics', 'deletedRecords7d'];
      }
      if (ep.startsWith('/branches')) {
        return ['branches', 'branchesList', 'dailyLedger', 'denominations', 'dashboardMetrics', 'deletedRecords7d'];
      }
      if (ep.startsWith('/partners')) {
        return ['partners', 'partnerOptions', 'branchesList', 'dailyLedger', 'denominations', 'dashboardMetrics', 'deletedRecords7d'];
      }
      if (ep.startsWith('/logs')) {
        return ['auditLogs', 'collectionReversalRequests', 'dailyLedger', 'denominations', 'dashboardMetrics', 'dailySheet', 'weeklySheet', 'staffCollections', 'loans', 'branchesList', 'reportDaily', 'reportProfitLoss', 'deletedRecords7d'];
      }
      if (ep.startsWith('/pending/follow-up')) {
        return ['pendingFollowUps', 'dailySheet', 'weeklySheet', 'loans', 'notifications', 'reportPendingEmi', 'deletedRecords7d'];
      }
      if (
        ep.startsWith('/collections') ||
        ep.startsWith('/loans') ||
        ep.startsWith('/expenses') ||
        ep.startsWith('/cashbook') ||
        ep.startsWith('/transfers') ||
        ep.startsWith('/pending') ||
        ep.startsWith('/master-data')
      ) {
        return [
          'dailySheet', 'weeklySheet', 'staffCollections', 'loans', 'loansList', 'loan', 'loanDetails',
          'customers', 'customersList', 'customer', 'groups', 'groupsList', 'group',
          'pending', 'pendingFollowUps', 'reloans', 'dailyLedger', 'denominations', 'previousDayDenomRequests', 'takeToCover', 'cashBankNotes',
          'expenses', 'expenseCategories', 'transfers', 'partners', 'partnerOptions', 'dashboardMetrics', 'branchesList',
          'auditLogs', 'collectionReversalRequests', 'notifications', 'deletedRecords7d', 'reportDaily', 'reportWeekly',
          'reportMonthly', 'reportPendingEmi', 'reportProfitLoss'
        ];
      }
      return null;
    };

    const handleGlobalMutation = (event: Event) => {
      const detail = (event as CustomEvent<{ endpoint?: string; method?: string }>).detail || {};
      const roots = getMutationQueryRoots(detail.endpoint, detail.method);
      if (roots === null) {
        pendingRoots.add('*');
      } else {
        for (const r of roots) pendingRoots.add(r);
      }
      if (invalidateTimer) window.clearTimeout(invalidateTimer);
      invalidateTimer = window.setTimeout(() => {
        invalidateTimer = null;
        if (pendingRoots.has('*')) {
          pendingRoots.clear();
          void queryClient.invalidateQueries();
          return;
        }
        const rootsToInvalidate = Array.from(pendingRoots);
        pendingRoots.clear();
        void queryClient.invalidateQueries({
          predicate: (q) => rootsToInvalidate.includes(String(q.queryKey?.[0] || ''))
        });
      }, 150);
    };
    window.addEventListener('app:mutation-success', handleGlobalMutation);

    return () => {
      active = false;
      unsubscribe();
      window.removeEventListener('app:mutation-success', handleGlobalMutation);
      if (invalidateTimer) window.clearTimeout(invalidateTimer);
    };
  }, []);

  if (!cacheHydrated) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-[#0b1710] text-emerald-100 text-xs">
        Loading cached VIGO MFI workspace...
      </div>
    );
  }

  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <AuthProvider>
          <BranchProvider>
            <PwaProvider>
              <SidebarProvider>
                <OfflineBootstrap />
                <GpsPromptHost />
                <UiConfirmHost />
                <BrowserRouter>
                  <Suspense fallback={<RouteFallback />}>
                    <Routes>
              <Route path="/login" element={<PublicOnlyRoute><Login /></PublicOnlyRoute>} />

              <Route
                path="/"
                element={
                  <ProtectedRoute>
                    <Layout />
                  </ProtectedRoute>
                }
              >
                <Route index element={<HomeOrRedirect />} />
                <Route path="customers" element={<PermissionRoute pageKey="customers"><Customers /></PermissionRoute>} />
                <Route path="customers/:id" element={<PermissionRoute pageKey="customers"><CustomerDetail /></PermissionRoute>} />
                <Route path="groups" element={<PermissionRoute pageKey="groups"><Groups /></PermissionRoute>} />
                <Route path="groups/:id" element={<PermissionRoute pageKey="groups"><GroupDetail /></PermissionRoute>} />
                <Route path="enquiries" element={<PermissionRoute pageKey="enquiries"><LoanEnquiries /></PermissionRoute>} />
                <Route path="reloans" element={<PermissionRoute pageKey="reloans"><ReloanEligible /></PermissionRoute>} />
                <Route path="loans" element={<PermissionRoute pageKey="loans"><Loans /></PermissionRoute>} />
                <Route path="loans/:id" element={<PermissionRoute pageKey="loans"><LoanDetail /></PermissionRoute>} />
                <Route path="loans/:id/collection-card" element={<PermissionRoute pageKey="loans"><CollectionCard /></PermissionRoute>} />
                <Route path="loan-tiers" element={<PermissionRoute pageKey="loan-tiers"><LoanTiers /></PermissionRoute>} />
                <Route path="master-data" element={<PermissionRoute pageKey="master-data"><MasterData /></PermissionRoute>} />
                <Route path="master-data/:subtab" element={<PermissionRoute pageKey="master-data"><MasterData /></PermissionRoute>} />
                <Route path="logs" element={<PermissionRoute pageKey="logs"><Logs /></PermissionRoute>} />
                <Route path="notifications" element={<Notifications />} />
                <Route path="approvals" element={<Navigate to="/loans" replace />} />
                <Route path="collections" element={<PermissionRoute pageKey="collections"><Collections /></PermissionRoute>} />
                <Route path="km-tracker" element={<PermissionRoute pageKey="km-tracker"><KmTracker /></PermissionRoute>} />
                <Route path="pending" element={<PermissionRoute pageKey="pending"><Pending /></PermissionRoute>} />
                <Route path="overdue" element={<PermissionRoute pageKey="overdue"><OverduePage /></PermissionRoute>} />
                <Route path="bad-debts" element={<PermissionRoute pageKey="bad-debts"><BadDebtsPage /></PermissionRoute>} />
                <Route path="cashbook" element={<PermissionRoute pageKey="cashbook"><Cashbook /></PermissionRoute>} />
                <Route path="cashbook/:subtab" element={<PermissionRoute pageKey="cashbook"><Cashbook /></PermissionRoute>} />
                <Route path="expenses" element={<PermissionRoute pageKey="expenses"><Expenses /></PermissionRoute>} />
                <Route path="transfers" element={<PermissionRoute pageKey="transfers"><Transfers /></PermissionRoute>} />
                <Route path="reports" element={<PermissionRoute pageKey="reports"><Reports /></PermissionRoute>} />
                <Route path="reports/:subtab" element={<PermissionRoute pageKey="reports"><Reports /></PermissionRoute>} />
                <Route path="branches" element={<PermissionRoute pageKey="branches"><Branches /></PermissionRoute>} />
                <Route path="partners" element={<PermissionRoute pageKey="partners"><PartnerInvestments /></PermissionRoute>} />
                <Route path="staff" element={<PermissionRoute pageKey="staff"><Staff /></PermissionRoute>} />
                <Route path="staff/:id" element={<PermissionRoute pageKey="staff"><UserDetail /></PermissionRoute>} />
                <Route path="users" element={<PermissionRoute pageKey="staff"><Staff /></PermissionRoute>} />
                <Route path="users/:id" element={<PermissionRoute pageKey="staff"><UserDetail /></PermissionRoute>} />
                <Route path="settings" element={<Navigate to="/" replace />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Route>
              </Routes>
                  </Suspense>
          </BrowserRouter>
              </SidebarProvider>
            </PwaProvider>
          </BranchProvider>
        </AuthProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
};


export default App;
