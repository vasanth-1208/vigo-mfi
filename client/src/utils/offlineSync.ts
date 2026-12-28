import { QueryClient } from '@tanstack/react-query';
import { api, isOfflineOrNetworkError } from '../services/api';
import { authStorage } from './authStorage';
import {
  emitPrefetchUpdated,
  getAllQueryCacheEntries,
  getOutboxItems,
  isJwtLocallyValid,
  removeOutboxItem,
  saveQueryCacheEntry,
  setOfflineMeta,
  updateOutboxItem,
  OfflineCollectionItem
} from './offlineDb';

const PERSISTABLE_QUERY_ROOTS = new Set([
  'dailySheet',
  'weeklySheet',
  'staffCollections',
  'staffList',
  'staffUsersList',
  'branches',
  'branchesList',
  'loans',
  'loansList',
  'loan',
  'loanDetails',
  'customers',
  'customersList',
  'customer',
  'groups',
  'groupsList',
  'group',
  'pending',
  'pendingFollowUps',
  'reloans',
  'dashboardMetrics',
  'dashboardCharts',
  'cashbook',
  'dailyLedger',
  'denominations',
  'expenses',
  'expenseCategories',
  'transfers',
  'loanTiers',
  'loanPresets',
  'enquiries',
  'users',
  'usersDirectory',
  'notifications',
  'auditLogs',
  'collectionReversalRequests',
  'kmLogs',
  'takeToCover',
  'reportDaily',
  'reportWeekly',
  'reportMonthly',
  'reportPendingEmi',
  'reportProfitLoss',
  'dailyReport'
]);

const DAYS_OF_WEEK = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];

export function getTodayLocalDateStr(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getDateForDayInWeek(refDateStr: string, targetDayName: string): string {
  const dayIndexMap: Record<string, number> = {
    SUNDAY: 0,
    MONDAY: 1,
    TUESDAY: 2,
    WEDNESDAY: 3,
    THURSDAY: 4,
    FRIDAY: 5,
    SATURDAY: 6
  };
  const targetDayIdx = dayIndexMap[targetDayName.toUpperCase()];
  if (targetDayIdx === undefined) return refDateStr;

  const parts = refDateStr.split('-');
  const d = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
  const currentDayIdx = d.getDay();
  const currentIsoDay = currentDayIdx === 0 ? 7 : currentDayIdx;
  const targetIsoDay = targetDayIdx === 0 ? 7 : targetDayIdx;

  d.setDate(d.getDate() + (targetIsoDay - currentIsoDay));
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Restores all persisted React Query GET caches from IndexedDB into memory on boot
 * so routes, customers, and loans render in 0ms even without internet.
 */
export async function hydrateQueryClientFromIndexedDb(queryClient: QueryClient): Promise<void> {
  const entries = await getAllQueryCacheEntries();
  if (!entries || entries.length === 0) return;

  for (const entry of entries) {
    if (!entry?.queryKey || entry.data === undefined) continue;
    const existing = queryClient.getQueryData(entry.queryKey);
    if (!existing) {
      queryClient.setQueryData(entry.queryKey, entry.data, {
        updatedAt: entry.dataUpdatedAt
      });
    }
  }
}

/**
 * Subscribes to React Query cache updates and persists successful GET responses to IndexedDB.
 */
export function startQueryCachePersistence(queryClient: QueryClient): () => void {
  const cache = queryClient.getQueryCache();
  const pendingWrites = new Map<string, { timer: number; payload: any }>();

  const flushPersist = (serializedKey: string) => {
    const item = pendingWrites.get(serializedKey);
    if (!item) return;
    pendingWrites.delete(serializedKey);
    void saveQueryCacheEntry(item.payload);
  };

  const unsubscribe = cache.subscribe((event) => {
    if (event?.type !== 'updated') return;
    if (event.action?.type !== 'success') return;
    const query = event.query;
    if (!query || query.state.status !== 'success' || query.state.data === undefined) return;

    const rootKey = String(query.queryKey?.[0] || '');
    if (!PERSISTABLE_QUERY_ROOTS.has(rootKey)) return;

    const serializedKey = JSON.stringify(query.queryKey);
    const existing = pendingWrites.get(serializedKey);
    if (existing) window.clearTimeout(existing.timer);

    const payload = {
      key: serializedKey,
      queryKey: query.queryKey,
      data: query.state.data,
      dataUpdatedAt: query.state.dataUpdatedAt || Date.now()
    };

    // Defer IndexedDB structured cloning off active route transition frames on mobile
    const timer = window.setTimeout(() => {
      if (typeof (window as any).requestIdleCallback === 'function') {
        (window as any).requestIdleCallback(() => flushPersist(serializedKey), { timeout: 1000 });
      } else {
        flushPersist(serializedKey);
      }
    }, 180);

    pendingWrites.set(serializedKey, { timer, payload });
  });

  return () => {
    for (const { timer } of pendingWrites.values()) {
      window.clearTimeout(timer);
    }
    pendingWrites.clear();
    unsubscribe();
  };
}

let activePrefetchPromise: Promise<{ cachedDays: number; branchId: string }> | null = null;

/**
 * Downloads all 7 weekday routes + staff list + branches for the given branch into IndexedDB
 * so field officers can switch across any weekday route with zero internet.
 */
export async function prefetchStaffRoutesForOffline(
  queryClient: QueryClient,
  opts: { branchId: string; userId: string }
): Promise<{ cachedDays: number; branchId: string }> {
  if (!opts.branchId || !navigator.onLine) {
    return { cachedDays: 0, branchId: opts.branchId };
  }
  if (activePrefetchPromise) return activePrefetchPromise;

  activePrefetchPromise = (async () => {
    const todayStr = getTodayLocalDateStr();
    let cachedDays = 0;

    // Fetch branches & store backup copy
    try {
      const brRes = await api.getBranches();
      if (brRes?.success && Array.isArray(brRes.branches)) {
        try {
          localStorage.setItem('vigo_cached_branches', JSON.stringify(brRes.branches));
        } catch {
          // ignore quota
        }
        queryClient.setQueryData(['branches'], brRes);
      }
    } catch {
      // ignore if offline
    }

    // Fetch staff list for route filter consistency offline
    try {
      const staffRes = await api.getStaffList({ branchId: opts.branchId });
      if (staffRes?.success) {
        const staffKey = ['staffList', opts.branchId];
        queryClient.setQueryData(staffKey, staffRes);
        await saveQueryCacheEntry({
          key: JSON.stringify(staffKey),
          queryKey: staffKey,
          data: staffRes,
          dataUpdatedAt: Date.now()
        });
      }
    } catch {
      // ignore if offline
    }

    // Prioritize today's weekday first, then prefetch remaining routes + MONTHLY to match Collections queryKey
    const dayNames = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
    const todayDay = dayNames[new Date().getDay()];
    const orderedDays = [todayDay, ...DAYS_OF_WEEK.filter((d) => d !== todayDay), 'MONTHLY'];

    const prefetchDay = async (day: string) => {
      const routeDate = day === 'MONTHLY' ? todayStr : getDateForDayInWeek(todayStr, day);
      const queryKey = ['dailySheet', opts.branchId, day, 'ALL', routeDate, routeDate, 'LIVE'];
      try {
        const data = await api.getDailySheet({
          branchId: opts.branchId,
          weekday: day,
          date: routeDate,
          collectionDate: routeDate,
          mode: 'LIVE'
        });
        if (data?.success) {
          queryClient.setQueryData(queryKey, data);
          await saveQueryCacheEntry({
            key: JSON.stringify(queryKey),
            queryKey,
            data,
            dataUpdatedAt: Date.now()
          });
          cachedDays++;
        }
      } catch {
        // Skip individual day failure gracefully
      }
    };

    for (let i = 0; i < orderedDays.length; i += 2) {
      await Promise.all(orderedDays.slice(i, i + 2).map(prefetchDay));
    }

    if (cachedDays > 0) {
      await setOfflineMeta(`routePrefetch_${opts.userId}_${opts.branchId}`, {
        cachedDays,
        branchId: opts.branchId,
        syncedAt: Date.now(),
        weekRefDate: todayStr
      });
      emitPrefetchUpdated();
    }

    return { cachedDays, branchId: opts.branchId };
  })().finally(() => {
    activePrefetchPromise = null;
  });

  return activePrefetchPromise;
}

export interface BatchSyncSummary {
  synced: number;
  alreadySynced: number;
  conflicts: number;
  failed: number;
  skippedOffline?: boolean;
  skippedAuth?: boolean;
  syncedReceipts: Array<{ receiptNumber: string; customerName: string; amount: number }>;
}

let activeSyncPromise: Promise<BatchSyncSummary> | null = null;

/**
 * Sequentially syncs PENDING offline outbox collections to MongoDB with UUID idempotency
 * and manager/online overlap conflict detection.
 */
export async function syncOfflineOutbox(
  queryClient: QueryClient,
  opts: { userId?: string; branchId?: string } = {}
): Promise<BatchSyncSummary> {
  if (activeSyncPromise) return activeSyncPromise;

  activeSyncPromise = (async (): Promise<BatchSyncSummary> => {
    if (!navigator.onLine) {
      return { synced: 0, alreadySynced: 0, conflicts: 0, failed: 0, skippedOffline: true, syncedReceipts: [] };
    }

    const token = authStorage.getToken();
    if (!isJwtLocallyValid(token)) {
      return { synced: 0, alreadySynced: 0, conflicts: 0, failed: 0, skippedAuth: true, syncedReceipts: [] };
    }

    const allItems = await getOutboxItems(opts.userId, opts.branchId);
    // Sync PENDING, FAILED, or interrupted SYNCING retries (idempotent via clientMutationId)
    const toSync = allItems.filter((item) => item.status === 'PENDING' || item.status === 'FAILED' || item.status === 'SYNCING');

    if (toSync.length === 0) {
      return { synced: 0, alreadySynced: 0, conflicts: 0, failed: 0, syncedReceipts: [] };
    }

    // Mark items SYNCING
    for (const item of toSync) {
      await updateOutboxItem(item.clientMutationId, { status: 'SYNCING' });
    }

    let response: any;
    try {
      response = await api.syncOfflineCollectionsBatch({ items: toSync });
    } catch (err: any) {
      // Revert back to PENDING cleanly on network outage so it retries when signal recovers
      const isNet = isOfflineOrNetworkError(err);
      for (const item of toSync) {
        await updateOutboxItem(item.clientMutationId, {
          status: isNet ? 'PENDING' : 'FAILED',
          conflictMessage: err?.message || 'Sync failed'
        });
      }
      return {
        synced: 0,
        alreadySynced: 0,
        conflicts: 0,
        failed: isNet ? 0 : toSync.length,
        skippedOffline: isNet,
        syncedReceipts: []
      };
    }

    let synced = 0;
    let alreadySynced = 0;
    let conflicts = 0;
    let failed = 0;
    const syncedReceipts: Array<{ receiptNumber: string; customerName: string; amount: number }> = [];

    const results: any[] = response?.results || [];
    const itemMap = new Map<string, OfflineCollectionItem>(toSync.map((i) => [i.clientMutationId, i]));

    for (const res of results) {
      const orig = itemMap.get(res.clientMutationId);
      if (res.status === 'SYNCED' || res.status === 'ALREADY_SYNCED') {
        await removeOutboxItem(res.clientMutationId);
        if (res.status === 'SYNCED') synced++;
        else alreadySynced++;
        if (res.receiptNumber && orig) {
          syncedReceipts.push({
            receiptNumber: res.receiptNumber,
            customerName: orig.customerName,
            amount: orig.amount
          });
        }
      } else if (res.status === 'CONFLICT') {
        conflicts++;
        await updateOutboxItem(res.clientMutationId, {
          status: 'CONFLICT',
          conflictReason: res.conflictReason,
          conflictMessage: res.message,
          existingPaymentInfo: res.existingPaymentInfo
        });
      } else {
        failed++;
        await updateOutboxItem(res.clientMutationId, {
          status: 'FAILED',
          conflictMessage: res.message || 'Failed to sync'
        });
      }
    }

    // If anything synced (new or already synced), refresh live caches
    if (synced > 0 || alreadySynced > 0) {
      await setOfflineMeta(`lastSyncSuccess_${opts.userId || 'global'}`, {
        syncedAt: Date.now(),
        synced,
        syncedReceipts
      });
      await queryClient.invalidateQueries({ queryKey: ['dailySheet'] });
      await queryClient.invalidateQueries({ queryKey: ['weeklySheet'] });
      await queryClient.invalidateQueries({ queryKey: ['staffCollections'] });
      await queryClient.invalidateQueries({ queryKey: ['dashboardMetrics'] });
      await queryClient.invalidateQueries({ queryKey: ['loans'] });
      await queryClient.invalidateQueries({ queryKey: ['dailyLedger'] });
      await queryClient.invalidateQueries({ queryKey: ['denominations'] });
      await queryClient.invalidateQueries({ queryKey: ['pending'] });
      await queryClient.invalidateQueries({ queryKey: ['branches'] });
      await queryClient.invalidateQueries({ queryKey: ['branchesList'] });
      await queryClient.invalidateQueries({ queryKey: ['reportDaily'] });
      await queryClient.invalidateQueries({ queryKey: ['reportWeekly'] });
      await queryClient.invalidateQueries({ queryKey: ['reportMonthly'] });
      await queryClient.invalidateQueries({ queryKey: ['reportPendingEmi'] });
      await queryClient.invalidateQueries({ queryKey: ['reportProfitLoss'] });
    }

    return { synced, alreadySynced, conflicts, failed, syncedReceipts };
  })().finally(() => {
    activeSyncPromise = null;
  });

  return activeSyncPromise;
}

export async function resolveConflictDiscard(clientMutationId: string): Promise<void> {
  await removeOutboxItem(clientMutationId);
}

export async function resolveConflictApplyNextWeek(
  clientMutationId: string,
  queryClient: QueryClient,
  opts: { userId?: string; branchId?: string } = {}
): Promise<BatchSyncSummary> {
  await updateOutboxItem(clientMutationId, {
    status: 'PENDING',
    actionType: 'ADVANCE',
    forceApplyNextInstallment: true,
    conflictReason: undefined,
    conflictMessage: undefined
  });
  return syncOfflineOutbox(queryClient, opts);
}
