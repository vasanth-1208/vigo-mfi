import React, { useEffect, useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from './context/AuthContext';
import { BranchProvider } from './context/BranchContext';
import { useAuth, useBranch } from './context/appContexts';
import { SidebarProvider } from './context/SidebarContext';
import { ThemeProvider } from './context/ThemeContext';
import { PwaProvider } from './context/PwaContext';
import { Layout } from './components/Layout';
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
import { Customers } from './pages/Customers';
import { CustomerDetail } from './pages/CustomerDetail';
import { Groups } from './pages/Groups';
import { GroupDetail } from './pages/GroupDetail';
import { Loans } from './pages/Loans';
import { LoanDetail } from './pages/LoanDetail';
import { CollectionCard } from './pages/CollectionCard';
import { LoanEnquiries } from './pages/LoanEnquiries';
import { LoanTiers } from './pages/LoanTiers';
import { ReloanEligible } from './pages/ReloanEligible';
import { MasterData } from './pages/MasterData';
import { Collections } from './pages/Collections';
import { Pending, OverduePage, BadDebtsPage } from './pages/Pending';
import { Cashbook } from './pages/Cashbook';
import { Expenses } from './pages/Expenses';
import { Transfers } from './pages/Transfers';
import { Notifications } from './pages/Notifications';
import { Logs } from './pages/Logs';
import { Reports } from './pages/Reports';
import { Branches } from './pages/Branches';
import { Staff } from './pages/Staff';
import { KmTracker } from './pages/KmTracker';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      networkMode: 'offlineFirst',
      refetchOnWindowFocus: false,
      staleTime: 30 * 1000, // 30s cache - instant 0ms tab switches!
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

  // If no session exists at all, immediately redirect to /login (0ms latency, no flash)
  if (!token || !user) {
    return <Navigate to="/login" replace />;
  }

  // If session verification is actively in-flight on refresh
  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-screen bg-[#0d1d14] text-emerald-100 text-xs">
        <div className="w-8 h-8 border-2 border-emerald-700 border-t-[#ecc26a] rounded-full animate-spin mb-3" />
        <span className="font-semibold tracking-wide text-emerald-100/90">Verifying session...</span>
      </div>
    );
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

    return () => {
      active = false;
      unsubscribe();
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
                <BrowserRouter>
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
                <Route path="staff" element={<PermissionRoute pageKey="staff"><Staff /></PermissionRoute>} />
                <Route path="users" element={<PermissionRoute pageKey="staff"><Staff /></PermissionRoute>} />
                <Route path="settings" element={<Navigate to="/" replace />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Route>
            </Routes>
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
