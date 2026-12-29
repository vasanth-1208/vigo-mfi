import { Router, Request, Response } from 'express';
import mongoose from 'mongoose';
import { Customer } from '../models/Customer';
import { Group } from '../models/Group';
import { Loan } from '../models/Loan';
import { Installment } from '../models/Installment';
import { Payment } from '../models/Payment';
import { FollowUp } from '../models/FollowUp';
import { Branch } from '../models/Branch';
import { BranchTransfer } from '../models/BranchTransfer';
import { CashTransaction } from '../models/CashTransaction';
import { Expense } from '../models/Expense';
import { DashboardSnapshot } from '../models/DashboardSnapshot';
import { getRouteDateForWeekday, invalidateCollectionsCache } from './collectionRoutes';
import { getPendingOverdueRegister, getPendingOverdueSummary } from '../services/pendingService';
import { FULL_VAULT_FREEZE_START_DATE, getCarriedInRouteCollectionTotal, getFullDailyLedger, onLedgerCacheInvalidate } from './cashbookRoutes';
import { Denomination } from '../models/Denomination';
import { ReportService } from '../services/reportService';
import { authenticate } from '../middleware/auth';
import { enforceBranchScope, requirePagePermission } from '../middleware/roles';
import { getAllTenantTargets, withTenant, withPrimary } from '../config/tenantContext';
import { resolveScopedBranchId, mapAcrossUserBranches } from '../utils/branchScope';
import { getUserPagePermission, hasMinPermission } from '../utils/permissions';
import { ACTIVE_PORTFOLIO_STATUSES, DISBURSED_LOAN_STATUSES, isLastInstallmentCrossed } from '../utils/loanStatus';
import { doesMonthlyScheduleMatchDate, getUtcDayBounds } from '../utils/dateUtils';

const getPreviousDateKeyStr = (dateKey: string): string => {
  const dt = new Date(`${dateKey}T00:00:00.000Z`);
  dt.setUTCDate(dt.getUTCDate() - 1);
  return dt.toISOString().split('T')[0];
};

const getEffectiveDisbursalMs = (loan: any, txCreatedAtByLoanId?: Map<string, Date>): number => {
  const txTime = txCreatedAtByLoanId?.get(String(loan._id));
  if (txTime) return txTime.getTime();
  const disbDt = loan?.disbursedDate ? new Date(loan.disbursedDate) : (loan?.loanDate ? new Date(loan.loanDate) : null);
  if (disbDt && loan?.createdAt) {
    const dKey = disbDt.toISOString().split('T')[0];
    const cDt = new Date(loan.createdAt);
    const cIstKey = new Date(cDt.getTime() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
    if (dKey === cIstKey) return cDt.getTime();
  }
  return new Date(loan?.disbursedDate || loan?.loanDate || loan?.createdAt || 0).getTime();
};

async function resolveDashboardFreezeState(
  branchId: any,
  dateKey: string
): Promise<{
  isVaultFrozen: boolean;
  vaultClosedAt: Date | null;
  prevDateKey: string;
  prevVaultClosedAt: Date | null;
}> {
  const prevDateKey = getPreviousDateKeyStr(dateKey);
  if (!branchId || dateKey < FULL_VAULT_FREEZE_START_DATE) {
    return { isVaultFrozen: false, vaultClosedAt: null, prevDateKey, prevVaultClosedAt: null };
  }
  const { startOfDay, endOfDay } = getUtcDayBounds(dateKey);
  const { startOfDay: prevStart } = getUtcDayBounds(prevDateKey);
  const denomDocs = await Denomination.find({
    branchId,
    date: { $gte: prevDateKey >= FULL_VAULT_FREEZE_START_DATE ? prevStart : startOfDay, $lte: endOfDay }
  })
    .select('date vaultClosedAt')
    .lean();

  let vaultClosedAt: Date | null = null;
  let prevVaultClosedAt: Date | null = null;
  for (const d of denomDocs as any[]) {
    if (!d?.date || !d?.vaultClosedAt) continue;
    const dk = new Date(d.date).toISOString().split('T')[0];
    if (dk === dateKey) vaultClosedAt = new Date(d.vaultClosedAt);
    else if (prevDateKey >= FULL_VAULT_FREEZE_START_DATE && dk === prevDateKey) prevVaultClosedAt = new Date(d.vaultClosedAt);
  }
  return {
    isVaultFrozen: Boolean(vaultClosedAt),
    vaultClosedAt,
    prevDateKey,
    prevVaultClosedAt
  };
}

const router = Router();

router.use(authenticate);
router.use(enforceBranchScope);
router.use(requirePagePermission('dashboard', 'VIEW'));

export type DashboardSlice =
  | 'portfolio'
  | 'todayRoute'
  | 'cashbook'
  | 'overdue'
  | 'interest'
  | 'transfers';

export interface InvalidateDashboardOptions {
  slices?: DashboardSlice[];
  skipPrewarm?: boolean;
}

const ALL_DASHBOARD_SLICES: DashboardSlice[] = [
  'portfolio',
  'todayRoute',
  'cashbook',
  'overdue',
  'interest',
  'transfers'
];

const DASHBOARD_CACHE_TTL_MS = 5 * 60 * 1000;
const dashboardMetricsCache = new Map<string, { metrics: any; expiresAt: number }>();
const dashboardChartsCache = new Map<string, { payload: any; expiresAt: number }>();
const extraDashboardInvalidators = new Set<(branchId?: any) => void>();
const dashboardVersionByBranch = new Map<string, number>();
let globalDashboardVersion = 0;
const pendingSnapshotInvalidations = new Set<Promise<any>>();
const dashboardInFlight = new Map<string, Promise<any>>();
const branchTodayBaseCache = new Map<string, { dateKey: string; metrics: any }>();
const dirtySlicesByBranch = new Map<string, Set<DashboardSlice>>();
const sliceVersionByBranch = new Map<string, Record<DashboardSlice, number>>();
const prewarmTimers = new Map<string, NodeJS.Timeout>();
const ACTIVE_DASHBOARD_VIEWER_WINDOW_MS = 5 * 60 * 1000;
const PREWARM_DEBOUNCE_MS = 10_000;
const lastDashboardViewedAt = new Map<string, number>();
const dbMarkedDirtyByBranch = new Map<string, { dateKey: string; slices: Set<DashboardSlice> }>();

const recordDashboardViewer = (branchId?: any) => {
  const key = branchId && branchId !== 'ALL' ? String((branchId as any)?._id || branchId) : 'ALL';
  lastDashboardViewedAt.set(key, Date.now());
};

const hasRecentDashboardViewer = (bStr: string): boolean => {
  const now = Date.now();
  const lastView = Math.max(lastDashboardViewedAt.get(bStr) || 0, lastDashboardViewedAt.get('ALL') || 0);
  return lastView > 0 && now - lastView <= ACTIVE_DASHBOARD_VIEWER_WINDOW_MS;
};

const getSliceVersionMap = (bStr: string): Record<DashboardSlice, number> => {
  let map = sliceVersionByBranch.get(bStr);
  if (!map) {
    map = {
      portfolio: 0,
      todayRoute: 0,
      cashbook: 0,
      overdue: 0,
      interest: 0,
      transfers: 0
    };
    sliceVersionByBranch.set(bStr, map);
  }
  return map;
};

const markBranchSlicesDirty = (bStr: string, slices: DashboardSlice[]) => {
  const vers = getSliceVersionMap(bStr);
  let dirty = dirtySlicesByBranch.get(bStr);
  if (!dirty) {
    dirty = new Set<DashboardSlice>();
    dirtySlicesByBranch.set(bStr, dirty);
  }
  for (const s of slices) {
    vers[s] = (vers[s] || 0) + 1;
    dirty.add(s);
  }
};

/** Register secondary route caches (Pending, Reports) to auto-clear alongside Dashboard invalidation. */
export function onDashboardCacheInvalidate(listener: (branchId?: any) => void): void {
  extraDashboardInvalidators.add(listener);
}

const resolveMinCutoffKey = (fromDate?: Date | string | null): string | undefined => {
  if (!fromDate) return undefined;
  if (typeof fromDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(fromDate.trim())) {
    return fromDate.trim();
  }
  const d = new Date(fromDate);
  if (isNaN(d.getTime())) return undefined;
  return new Date(d.getTime() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
};

const trackPendingInvalidation = (p: Promise<any>) => {
  pendingSnapshotInvalidations.add(p);
  p.finally(() => {
    pendingSnapshotInvalidations.delete(p);
  });
};

function scheduleBranchPrewarm(branchIds: string[], delayMs = PREWARM_DEBOUNCE_MS): void {
  if (process.env.NODE_ENV === 'test') return;
  for (const bStr of branchIds) {
    if (!bStr || bStr === 'ALL') continue;
    if (!hasRecentDashboardViewer(bStr)) continue;
    const prev = prewarmTimers.get(bStr);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      prewarmTimers.delete(bStr);
      if (!hasRecentDashboardViewer(bStr)) return;
      const todayKey = getIstDateKey();
      void getOrComputeBranchSnapshot(bStr, todayKey, false, false).catch(() => {});
    }, delayMs);
    timer.unref?.();
    prewarmTimers.set(bStr, timer);
  }
}

export function invalidateDashboardCache(
  branchId?: any,
  fromDate?: Date | string | null,
  options?: InvalidateDashboardOptions
) {
  const requestedSlices =
    options?.slices && options.slices.length > 0 ? Array.from(new Set(options.slices)) : undefined;
  const isFullWipe = !requestedSlices;
  const targetSlices = requestedSlices || ALL_DASHBOARD_SLICES;

  if (isFullWipe || targetSlices.some((s) => s === 'portfolio' || s === 'todayRoute' || s === 'overdue')) {
    invalidateCollectionsCache(branchId);
  }
  if (isFullWipe || targetSlices.includes('interest')) {
    ReportService.invalidateInterestEarnedCache(branchId);
  }
  dashboardChartsCache.clear();
  if (isFullWipe || targetSlices.some((s) => s === 'portfolio' || s === 'todayRoute' || s === 'overdue' || s === 'interest')) {
    for (const cb of extraDashboardInvalidators) {
      try {
        cb(branchId);
      } catch {
        // non-fatal cache listener error
      }
    }
  }

  const cutoffKey = resolveMinCutoffKey(fromDate);
  const todayKey = getIstDateKey();

  if (!branchId) {
    globalDashboardVersion += 1;
    dashboardMetricsCache.clear();
    if (isFullWipe) {
      branchTodayBaseCache.clear();
      dirtySlicesByBranch.clear();
      dbMarkedDirtyByBranch.clear();
      const snapQuery: any = cutoffKey
        ? { $or: [{ dateKey: { $gte: cutoffKey } }, { isHistorical: { $ne: true } }] }
        : { $or: [{ dateKey: { $gte: todayKey } }, { isHistorical: { $ne: true } }] };
      const p = Promise.all(
        getAllTenantTargets().map((t) => withTenant(t.key, () => DashboardSnapshot.deleteMany(snapQuery)))
      ).catch(() => {});
      trackPendingInvalidation(p);
      return p;
    }

    for (const bKey of branchTodayBaseCache.keys()) {
      markBranchSlicesDirty(bKey, targetSlices);
    }
    const histDelete =
      cutoffKey && cutoffKey < todayKey
        ? { dateKey: { $gte: cutoffKey, $lt: todayKey }, isHistorical: true }
        : null;
    const p = Promise.all(
      getAllTenantTargets().flatMap((t) => [
        ...(histDelete ? [withTenant(t.key, () => DashboardSnapshot.deleteMany(histDelete))] : []),
        withTenant(t.key, () =>
          DashboardSnapshot.updateMany(
            { dateKey: todayKey, isHistorical: { $ne: true } },
            { $addToSet: { dirtySlices: { $each: targetSlices } } }
          )
        )
      ])
    ).catch(() => {});
    trackPendingInvalidation(p);
    if (!options?.skipPrewarm && process.env.NODE_ENV !== 'test') {
      void withPrimary(() => Branch.find({ active: true }).select('_id').lean())
        .then((bs: any[]) => scheduleBranchPrewarm((bs || []).map((b) => String(b._id))))
        .catch(() => {});
    }
    return p;
  }

  const bStr = String((branchId as any)?._id || branchId);
  dashboardVersionByBranch.set(bStr, (dashboardVersionByBranch.get(bStr) || 0) + 1);
  for (const key of dashboardMetricsCache.keys()) {
    if (key === bStr || key.startsWith(`${bStr}:`) || key === 'ALL' || key.startsWith('ALL:')) {
      dashboardMetricsCache.delete(key);
    }
  }

  if (isFullWipe) {
    branchTodayBaseCache.delete(bStr);
    dirtySlicesByBranch.delete(bStr);
    dbMarkedDirtyByBranch.delete(bStr);
    const snapQuery: any = cutoffKey
      ? { branchId: bStr, $or: [{ dateKey: { $gte: cutoffKey } }, { isHistorical: { $ne: true } }] }
      : { branchId: bStr, $or: [{ dateKey: { $gte: todayKey } }, { isHistorical: { $ne: true } }] };
    const p = withTenant(bStr, () => DashboardSnapshot.deleteMany(snapQuery)).catch(() => {});
    trackPendingInvalidation(p);
    if (!options?.skipPrewarm) scheduleBranchPrewarm([bStr]);
    return p;
  }

  markBranchSlicesDirty(bStr, targetSlices);
  const existingDbMark = dbMarkedDirtyByBranch.get(bStr);
  const slicesToPersistDb =
    existingDbMark && existingDbMark.dateKey === todayKey
      ? targetSlices.filter((s) => !existingDbMark.slices.has(s))
      : targetSlices;
  if (slicesToPersistDb.length > 0) {
    const markSet =
      existingDbMark && existingDbMark.dateKey === todayKey ? existingDbMark.slices : new Set<DashboardSlice>();
    for (const s of slicesToPersistDb) markSet.add(s);
    dbMarkedDirtyByBranch.set(bStr, { dateKey: todayKey, slices: markSet });
  }
  const histDelete =
    cutoffKey && cutoffKey < todayKey
      ? { branchId: bStr, dateKey: { $gte: cutoffKey, $lt: todayKey }, isHistorical: true }
      : null;
  const dbOps: Promise<any>[] = [];
  if (histDelete) {
    dbOps.push(withTenant(bStr, () => DashboardSnapshot.deleteMany(histDelete)));
  }
  if (slicesToPersistDb.length > 0) {
    dbOps.push(
      withTenant(bStr, () =>
        DashboardSnapshot.updateMany(
          { branchId: bStr, dateKey: todayKey, isHistorical: { $ne: true } },
          { $addToSet: { dirtySlices: { $each: slicesToPersistDb } } }
        )
      )
    );
  }
  const p = dbOps.length > 0 ? Promise.all(dbOps).catch(() => {}) : Promise.resolve();
  if (dbOps.length > 0) {
    trackPendingInvalidation(p);
  }
  if (!options?.skipPrewarm) scheduleBranchPrewarm([bStr]);
  return p;
}

onLedgerCacheInvalidate((branchId?: any, cutoffKey?: string, slices?: DashboardSlice[]) => {
  invalidateDashboardCache(branchId, cutoffKey, slices && slices.length > 0 ? { slices } : undefined);
});

const getIstDateKey = (): string => {
  return new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
};

const getIstWeekday = (): string => {
  const dayNames = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
  const istNow = new Date(Date.now() + 5.5 * 3600 * 1000);
  return dayNames[istNow.getUTCDay()];
};

async function computeRouteDayTotals(opts: {
  branchId?: any;
  routeGroups: any[];
  todayRouteStart: Date;
  todayRouteEnd: Date;
  targetDateKey: string;
  historicalMode?: boolean;
  cutoffAt?: Date | null;
  prevDateKey?: string;
  prevVaultClosedAt?: Date | null;
}) {
  const {
    branchId,
    routeGroups,
    todayRouteStart,
    todayRouteEnd,
    targetDateKey,
    historicalMode = false,
    cutoffAt = null,
    prevDateKey = '',
    prevVaultClosedAt = null
  } = opts;
  const routeGroupIds = routeGroups.map(g => g._id);
  let todayActual = 0;
  let todayOnRouteActual = 0;
  let todayOverdueActual = 0;
  let todayOffRouteActual = 0;
  let todayPrepaidApplied = 0;
  let todayExpected = 0;
  let todayShortfall = 0;

  const cutoffMs = cutoffAt ? cutoffAt.getTime() : null;
  const hasMidDayCutoff = Boolean(cutoffMs !== null && cutoffMs < todayRouteEnd.getTime());
  const cutoffPaymentFilter = hasMidDayCutoff && cutoffAt
    ? {
        $or: [
          { createdAt: { $lte: cutoffAt } },
          { receiptNumber: { $regex: /^RCP-/i }, collectorId: null }
        ]
      }
    : {};

  const paymentScope: any = {
    ...(branchId ? { branchId } : {}),
    paymentDate: { $gte: todayRouteStart, $lte: todayRouteEnd },
    isReversed: false,
    ...cutoffPaymentFilter
  };
  const paidInstScope: any = {
    ...(branchId ? { branchId } : {}),
    paidDate: { $gte: todayRouteStart, $lte: todayRouteEnd },
    paidAmount: { $gt: 0 },
    status: { $nin: ['DISCOUNT', 'WAIVED'] }
  };

  const carriedInRouteTotal = await getCarriedInRouteCollectionTotal(
    branchId,
    targetDateKey,
    hasMidDayCutoff ? cutoffAt : null
  );

  if (routeGroupIds.length === 0) {
    const [allDayPays, allDayPaidInsts, postCutoffPaidLoanIds] = await Promise.all([
      Payment.find(paymentScope).select('loanId groupId amount').lean(),
      Installment.find(paidInstScope).select('loanId paidAmount').lean(),
      hasMidDayCutoff && cutoffAt
        ? Payment.distinct('loanId', {
            ...(branchId ? { branchId } : {}),
            paymentDate: { $gte: todayRouteStart, $lte: todayRouteEnd },
            isReversed: false,
            createdAt: { $gt: cutoffAt }
          })
        : Promise.resolve([])
    ]);
    const realSet = new Set([
      ...allDayPays.map(p => String(p.loanId || '')).filter(Boolean),
      ...postCutoffPaidLoanIds.map((id: any) => String(id || '')).filter(Boolean)
    ]);
    for (const p of allDayPays) {
      todayActual += Number(p.amount) || 0;
    }
    for (const inst of allDayPaidInsts) {
      const lid = String(inst.loanId || '');
      if (lid && realSet.has(lid)) continue;
      todayActual += Number(inst.paidAmount) || 0;
    }
    todayActual += carriedInRouteTotal;
    todayOffRouteActual = todayActual;
    return {
      todayActual,
      todayOnRouteActual,
      todayOverdueActual,
      todayOffRouteActual,
      todayPrepaidApplied,
      todayExpected,
      todayShortfall
    };
  }

  const routeLoanSelect =
    '_id groupId status outstandingTotal disbursedDate loanDate createdAt closedDate collectionDay monthlyScheduleType monthlyDayOfMonth monthlyWeekOrdinal monthlyWeekday';

  const [todayRoutePayments, todayRoutePaidInsts, baseRouteLoans, postCutoffRouteLoanIds, dayDisbCashTxs] = await Promise.all([
    Payment.find(paymentScope).select('loanId groupId amount').lean(),
    Installment.find(paidInstScope).select('loanId groupId paidAmount').lean(),
    Loan.find({
      groupId: { $in: routeGroupIds },
      status: { $in: historicalMode ? [...DISBURSED_LOAN_STATUSES] : [...ACTIVE_PORTFOLIO_STATUSES, 'BAD_DEBT'] }
    })
      .select(routeLoanSelect)
      .lean(),
    hasMidDayCutoff && cutoffAt
      ? Payment.distinct('loanId', {
          ...(branchId ? { branchId } : {}),
          paymentDate: { $gte: todayRouteStart, $lte: todayRouteEnd },
          isReversed: false,
          createdAt: { $gt: cutoffAt }
        })
      : Promise.resolve([]),
    hasMidDayCutoff
      ? CashTransaction.find({
          ...(branchId ? { branchId } : {}),
          relatedEntityType: { $in: ['LOAN_DISBURSEMENT', 'DISBURSEMENT'] },
          transactionDate: { $gte: todayRouteStart, $lte: todayRouteEnd }
        })
          .select('relatedEntityId createdAt')
          .lean()
      : Promise.resolve([])
  ]);

  const txCreatedAtByLoanId = new Map<string, Date>();
  for (const tx of dayDisbCashTxs as any[]) {
    if (tx?.relatedEntityId && tx?.createdAt) {
      txCreatedAtByLoanId.set(String(tx.relatedEntityId), new Date(tx.createdAt));
    }
  }

  const realPaidLoanSet = new Set([
    ...todayRoutePayments.map(p => String(p.loanId)).filter(Boolean),
    ...postCutoffRouteLoanIds.map((id: any) => String(id || '')).filter(Boolean)
  ]);
  const routeGroupIdStrSet = new Set(routeGroupIds.map(id => String(id)));
  const paidGroupSet = new Set(
    todayRoutePayments
      .map(p => String((p as any).groupId || ''))
      .filter(gid => gid && routeGroupIdStrSet.has(gid))
  );
  const paidLoanIds = Array.from(
    new Set(
      [...todayRoutePayments, ...todayRoutePaidInsts]
        .filter((r: any) => r.loanId && routeGroupIdStrSet.has(String(r.groupId || '')))
        .map((r: any) => String(r.loanId))
    )
  );

  let routeLoansRaw = baseRouteLoans;
  if (!historicalMode && paidLoanIds.length > 0) {
    const baseLoanIdSet = new Set(baseRouteLoans.map((l: any) => String(l._id)));
    const extraPaidIds = paidLoanIds.filter((id) => !baseLoanIdSet.has(id));
    if (extraPaidIds.length > 0) {
      const extraLoans = await Loan.find({
        groupId: { $in: routeGroupIds },
        _id: { $in: extraPaidIds }
      })
        .select(routeLoanSelect)
        .lean();
      if (extraLoans.length > 0) {
        routeLoansRaw = [...baseRouteLoans, ...extraLoans];
      }
    }
  }

  const todayEndTs = todayRouteEnd.getTime();
  const todayStartTs = todayRouteStart.getTime();
  const effectiveRouteEndTs = hasMidDayCutoff && cutoffMs !== null ? cutoffMs : todayEndTs;

  const routeLoans = historicalMode
    ? routeLoansRaw.filter((loan: any) => {
        const lid = String(loan._id);
        const disbTs = getEffectiveDisbursalMs(loan, txCreatedAtByLoanId);
        if (disbTs > effectiveRouteEndTs) return false;
        const closedBeforeStart =
          (loan.status === 'CLOSED' || loan.status === 'SETTLED') &&
          loan.closedDate &&
          new Date(loan.closedDate).getTime() < todayStartTs;
        if (closedBeforeStart && !paidLoanIds.includes(lid)) return false;
        return true;
      })
    : routeLoansRaw;

  const loansByRouteGroup = new Map<string, any[]>();
  for (const loan of routeLoans) {
    const gid = String(loan.groupId);
    if (!loansByRouteGroup.has(gid)) loansByRouteGroup.set(gid, []);
    loansByRouteGroup.get(gid)!.push(loan);
  }

  const activeRouteGroupIds = new Set<string>();
  for (const grp of routeGroups) {
    const gid = String(grp._id);
    if (grp.collectionDay !== 'MONTHLY') {
      if (grp.status !== 'CLOSED' || paidGroupSet.has(gid) || historicalMode) {
        if (!historicalMode || (loansByRouteGroup.get(gid)?.length || 0) > 0 || paidGroupSet.has(gid)) {
          activeRouteGroupIds.add(gid);
        }
      }
      continue;
    }
    const grpLoans = loansByRouteGroup.get(gid) || [];
    if (paidGroupSet.has(gid) || doesMonthlyScheduleMatchDate(grp, grpLoans, todayRouteStart)) {
      activeRouteGroupIds.add(gid);
    }
  }

  const activeGroupLoans = routeLoans.filter(l => activeRouteGroupIds.has(String(l.groupId)));
  const routeLoanIds = activeGroupLoans.map(l => l._id);
  const [targetInstallments, allRouteLoanPayments] = routeLoanIds.length > 0
    ? await Promise.all([
        Installment.find({ loanId: { $in: routeLoanIds } })
          .select('loanId dueDate expectedAmount paidAmount paidDate balanceAmount installmentNumber')
          .sort({ installmentNumber: 1 })
          .lean(),
        Payment.find({
          loanId: { $in: routeLoanIds },
          isReversed: false,
          'allocations.0': { $exists: true },
          ...(historicalMode
            ? {
                paymentDate: { $lte: todayRouteEnd },
                ...(hasMidDayCutoff && cutoffAt
                  ? {
                      $or: [
                        { paymentDate: { $lt: todayRouteStart } },
                        { createdAt: { $lte: cutoffAt } },
                        { receiptNumber: { $regex: /^RCP-/i }, collectorId: null }
                      ]
                    }
                  : {})
              }
            : {})
        })
          .select('paymentDate allocations.installmentId allocations.amount')
          .lean()
      ])
    : [[], []];

  const instMap = new Map<string, any[]>();
  for (const inst of targetInstallments) {
    const k = String(inst.loanId);
    let arr = instMap.get(k);
    if (!arr) {
      arr = [];
      instMap.set(k, arr);
    }
    arr.push(inst);
  }

  const paymentAllocsByInstId = new Map<string, Array<{ paymentDate: Date; amount: number }>>();
  for (const p of allRouteLoanPayments as any[]) {
    if (!p.paymentDate || !Array.isArray(p.allocations)) continue;
    const pDate = new Date(p.paymentDate);
    for (const alloc of p.allocations) {
      if (!alloc?.installmentId) continue;
      const iid = String(alloc.installmentId);
      if (!paymentAllocsByInstId.has(iid)) paymentAllocsByInstId.set(iid, []);
      paymentAllocsByInstId.get(iid)!.push({ paymentDate: pDate, amount: Number(alloc.amount) || 0 });
    }
  }

  const paymentsByLoan = new Map<string, number>();
  let unkeyedActual = 0;
  todayRoutePayments.forEach(p => {
    const amt = Number(p.amount) || 0;
    todayActual += amt;
    const lid = String(p.loanId || '');
    if (lid) {
      paymentsByLoan.set(lid, (paymentsByLoan.get(lid) || 0) + amt);
    } else {
      unkeyedActual += amt;
    }
  });
  for (const inst of todayRoutePaidInsts) {
    const lid = String(inst.loanId || '');
    if (lid && realPaidLoanSet.has(lid)) continue;
    const amt = Number(inst.paidAmount || 0);
    if (amt > 0) {
      todayActual += amt;
      if (lid) {
        paymentsByLoan.set(lid, (paymentsByLoan.get(lid) || 0) + amt);
      } else {
        unkeyedActual += amt;
      }
    }
  }

  const handledLoanIds = new Set<string>();
  for (const loan of routeLoans) {
    if (!activeRouteGroupIds.has(String(loan.groupId))) continue;
    const lid = String(loan._id);
    const paidOnDate = paymentsByLoan.get(lid) || 0;
    const loanDisbursedTime = getEffectiveDisbursalMs(loan, txCreatedAtByLoanId);
    if (loanDisbursedTime > effectiveRouteEndTs && paidOnDate <= 0) {
      continue;
    }

    const loanInsts = instMap.get(lid) || [];
    const lastDueDate = loanInsts.length > 0 ? loanInsts[loanInsts.length - 1]?.dueDate || null : null;
    const isClosedAsOfDay = historicalMode
      ? ((loan.status === 'CLOSED' || loan.status === 'SETTLED') && (!loan.closedDate || new Date(loan.closedDate).getTime() <= todayEndTs))
      : (loan.status === 'CLOSED' || loan.status === 'SETTLED' || (loan.outstandingTotal || 0) <= 0);
    const isLastInstCrossed = !isClosedAsOfDay && (
      (!historicalMode && loan.status === 'CLOSED_OD') || isLastInstallmentCrossed(lastDueDate, targetDateKey)
    );

    if (isClosedAsOfDay && paidOnDate <= 0) {
      continue;
    }
    if (isLastInstCrossed) {
      if (paidOnDate > 0) {
        handledLoanIds.add(lid);
        todayOverdueActual += paidOnDate;
      }
      continue;
    }

    const scheduledOnRouteList = loanInsts.filter(i => {
      if (!i.dueDate) return false;
      const t = new Date(i.dueDate).getTime();
      return t >= todayStartTs && t <= todayEndTs;
    });
    if (isClosedAsOfDay && scheduledOnRouteList.length === 0 && lastDueDate && isLastInstallmentCrossed(lastDueDate, targetDateKey)) {
      if (paidOnDate > 0) {
        handledLoanIds.add(lid);
        todayOverdueActual += paidOnDate;
      }
      continue;
    }
    if (paidOnDate > 0) {
      handledLoanIds.add(lid);
      todayOnRouteActual += paidOnDate;
    }
    const routeAssignedExpected = scheduledOnRouteList.reduce(
      (sum, i) => sum + Math.max(0, Number(i.expectedAmount) || 0),
      0
    );
    let loanPrepaidBeforeStart = 0;
    const routeAssignedRemaining = scheduledOnRouteList.reduce((sum, i) => {
      const instExp = Math.max(0, Number(i.expectedAmount) || 0);
      const curPaid = Math.max(0, Number(i.paidAmount) || 0);
      const allocs = paymentAllocsByInstId.get(String(i._id));
      let paidAsOfEnd = 0;
      let paidBeforeStart = 0;
      if (allocs && allocs.length > 0) {
        const totalAlloc = allocs.reduce((s, a) => s + a.amount, 0);
        const allocAsOfEnd = allocs.reduce(
          (s, a) => (a.paymentDate.getTime() <= todayEndTs ? s + a.amount : s),
          0
        );
        const allocBeforeStart = allocs.reduce(
          (s, a) => (a.paymentDate.getTime() < todayStartTs ? s + a.amount : s),
          0
        );
        const legacyPaid = Math.max(0, curPaid - totalAlloc);
        const legacyPaidAsOfEnd =
          legacyPaid > 0 && (!i.paidDate || new Date(i.paidDate).getTime() <= todayEndTs)
            ? legacyPaid
            : 0;
        const legacyPaidBeforeStart =
          legacyPaid > 0 && i.paidDate && new Date(i.paidDate).getTime() < todayStartTs
            ? legacyPaid
            : 0;
        paidAsOfEnd = allocAsOfEnd + legacyPaidAsOfEnd;
        paidBeforeStart = allocBeforeStart + legacyPaidBeforeStart;
      } else if (curPaid > 0) {
        if (!i.paidDate || new Date(i.paidDate).getTime() <= todayEndTs) {
          paidAsOfEnd = curPaid;
        }
        if (i.paidDate && new Date(i.paidDate).getTime() < todayStartTs) {
          paidBeforeStart = curPaid;
        }
      }
      loanPrepaidBeforeStart += Math.min(instExp, paidBeforeStart);
      return sum + Math.max(0, instExp - paidAsOfEnd);
    }, 0);

    todayExpected += routeAssignedExpected;
    todayShortfall += routeAssignedRemaining;
    todayPrepaidApplied += loanPrepaidBeforeStart;
  }

  todayOffRouteActual += unkeyedActual + carriedInRouteTotal;
  todayActual += carriedInRouteTotal;
  for (const [lid, amt] of paymentsByLoan.entries()) {
    if (!handledLoanIds.has(lid)) {
      todayOffRouteActual += amt;
    }
  }

  return {
    todayActual,
    todayOnRouteActual,
    todayOverdueActual,
    todayOffRouteActual,
    todayPrepaidApplied,
    todayExpected,
    todayShortfall
  };
}

async function computePortfolioSlice(targetBranchId: any, todayDateKey: string) {
  const query: any = targetBranchId ? { branchId: targetBranchId } : {};
  const aggBranchMatch: any = targetBranchId
    ? { branchId: new mongoose.Types.ObjectId(String(targetBranchId)) }
    : {};

  const [selectedBranch, totalCustomers, activeGroups, activeLoanResult, loanFinancialsAgg, pendingApprovals] =
    await Promise.all([
      targetBranchId ? withPrimary(() => Branch.findById(targetBranchId).select('bankBalance').lean()) : Promise.resolve(null),
      Customer.countDocuments(query),
      Group.countDocuments({ ...query, status: 'LIVE' }),
      Loan.find({ ...query, status: { $in: [...ACTIVE_PORTFOLIO_STATUSES] } })
        .select('_id status')
        .lean()
        .then(async (activeLoanDocs) => {
          if (activeLoanDocs.length === 0) {
            return { activeLoans: 0, activeNotCrossedLoans: 0, overdueCrossedLoans: 0 };
          }
          const activeLoanIds = activeLoanDocs.map((l: any) => l._id);
          const maxDueAgg = await Installment.aggregate([
            { $match: { loanId: { $in: activeLoanIds } } },
            { $group: { _id: '$loanId', maxDueDate: { $max: '$dueDate' } } }
          ]);
          const maxDueMap = new Map<string, Date>(maxDueAgg.map((x: any) => [String(x._id), x.maxDueDate]));
          let activeNotCrossedLoans = 0;
          let overdueCrossedLoans = 0;
          for (const l of activeLoanDocs) {
            const maxDue = maxDueMap.get(String(l._id));
            const crossed = maxDue
              ? isLastInstallmentCrossed(maxDue, todayDateKey)
              : (String(l.status) === 'CLOSED_OD' || String(l.status) === 'OVERDUE');
            if (crossed) overdueCrossedLoans++;
            else activeNotCrossedLoans++;
          }
          return {
            activeLoans: activeLoanDocs.length,
            activeNotCrossedLoans,
            overdueCrossedLoans
          };
        }),
      Loan.aggregate([
        {
          $match: {
            ...aggBranchMatch,
            status: { $in: [...DISBURSED_LOAN_STATUSES] }
          }
        },
        {
          $group: {
            _id: null,
            totalMembersGiven: { $sum: 1 },
            totalLoanAmountGiven: { $sum: '$principal' },
            totalDocCharges: { $sum: { $ifNull: ['$docCharges', 0] } },
            totalInterest: { $sum: { $ifNull: ['$interestAmount', 0] } },
            totalCollectedWithSavings: { $sum: { $ifNull: ['$totalPaid', 0] } },
            totalPrincipalOutstanding: {
              $sum: {
                $cond: [
                  { $in: ['$status', [...ACTIVE_PORTFOLIO_STATUSES]] },
                  { $ifNull: ['$outstandingPrincipal', 0] },
                  0
                ]
              }
            },
            totalRouteBalance: {
              $sum: {
                $cond: [
                  { $in: ['$status', [...ACTIVE_PORTFOLIO_STATUSES]] },
                  {
                    $cond: [
                      { $ne: [{ $type: '$outstandingTotal' }, 'missing'] },
                      { $ifNull: ['$outstandingTotal', 0] },
                      {
                        $max: [
                          0,
                          {
                            $subtract: [
                              { $add: ['$principal', '$interestAmount', { $ifNull: ['$savingsAmount', 0] }] },
                              { $ifNull: ['$totalPaid', 0] }
                            ]
                          }
                        ]
                      }
                    ]
                  },
                  0
                ]
              }
            },
            totalCollectedAmount: {
              $sum: {
                $cond: [
                  { $in: ['$status', [...ACTIVE_PORTFOLIO_STATUSES]] },
                  { $ifNull: ['$totalPaid', 0] },
                  {
                    $cond: [
                      {
                        $and: [
                          { $ne: ['$savingsReturned', false] },
                          { $gt: [{ $ifNull: ['$totalPaid', 0] }, { $add: ['$principal', '$interestAmount'] }] }
                        ]
                      },
                      {
                        $max: [
                          0,
                          {
                            $subtract: [
                              { $ifNull: ['$totalPaid', 0] },
                              {
                                $min: [
                                  { $ifNull: ['$savingsAmount', 0] },
                                  {
                                    $subtract: [
                                      { $ifNull: ['$totalPaid', 0] },
                                      { $add: ['$principal', '$interestAmount'] }
                                    ]
                                  }
                                ]
                              }
                            ]
                          }
                        ]
                      },
                      { $ifNull: ['$totalPaid', 0] }
                    ]
                  }
                ]
              }
            },
            savingsPendingReturnCount: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $in: ['$status', ['CLOSED', 'SETTLED']] },
                      { $eq: ['$savingsReturned', false] },
                      { $gt: [{ $ifNull: ['$savingsAmount', 0] }, 0] }
                    ]
                  },
                  1,
                  0
                ]
              }
            },
            savingsPendingReturnAmount: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $in: ['$status', ['CLOSED', 'SETTLED']] },
                      { $eq: ['$savingsReturned', false] },
                      { $gt: [{ $ifNull: ['$savingsAmount', 0] }, 0] }
                    ]
                  },
                  { $ifNull: ['$savingsAmount', 0] },
                  0
                ]
              }
            }
          }
        }
      ]),
      Loan.countDocuments({ ...query, status: 'SUBMITTED' })
    ]);

  const { activeLoans, activeNotCrossedLoans, overdueCrossedLoans } = activeLoanResult;
  const fin = loanFinancialsAgg[0] || {
    totalMembersGiven: 0,
    totalLoanAmountGiven: 0,
    totalDocCharges: 0,
    totalInterest: 0,
    totalCollectedWithSavings: 0,
    totalPrincipalOutstanding: 0,
    totalRouteBalance: 0,
    totalCollectedAmount: 0,
    savingsPendingReturnCount: 0,
    savingsPendingReturnAmount: 0
  };
  const totalContractualPayable = fin.totalLoanAmountGiven + fin.totalInterest;
  const totalBalanceCollection = Math.max(0, totalContractualPayable - fin.totalCollectedAmount);

  return {
    totalCustomers,
    activeGroups,
    activeLoans,
    activeNotCrossedLoans,
    overdueCrossedLoans,
    totalLoanAmountGiven: fin.totalLoanAmountGiven,
    totalMembersGiven: fin.totalMembersGiven,
    totalDocCharges: fin.totalDocCharges,
    totalInterest: fin.totalInterest,
    totalContractualPayable,
    totalCollectedAmount: fin.totalCollectedAmount,
    totalBalanceCollection,
    totalRouteBalance: fin.totalRouteBalance,
    totalPrincipalOutstanding: fin.totalPrincipalOutstanding,
    totalRepaymentOutstanding: totalBalanceCollection,
    totalCollectedWithSavings: fin.totalCollectedWithSavings,
    totalRepaymentWithSavings: fin.totalRouteBalance,
    pendingApprovals,
    totalBankBalance: Math.max(0, (selectedBranch as any)?.bankBalance || 0),
    savingsPendingReturnCount: fin.savingsPendingReturnCount || 0,
    savingsPendingReturnAmount: fin.savingsPendingReturnAmount || 0
  };
}

async function computeTodayRouteSlice(
  targetBranchId: any,
  todayDateKey: string,
  prevDateKey?: string,
  prevVaultClosedAt?: Date | null
) {
  const query: any = targetBranchId ? { branchId: targetBranchId } : {};
  const currentWeekday = getIstWeekday();
  const { startOfDay: todayRouteStart, endOfDay: todayRouteEnd } = getRouteDateForWeekday(currentWeekday);
  const routeGroups = await Group.find({
    ...query,
    collectionDay: { $in: [currentWeekday, 'MONTHLY'] }
  })
    .select('_id collectionDay monthlyScheduleType monthlyDayOfMonth monthlyWeekOrdinal monthlyWeekday status')
    .lean();
  return computeRouteDayTotals({
    branchId: targetBranchId,
    routeGroups,
    todayRouteStart,
    todayRouteEnd,
    targetDateKey: todayDateKey,
    historicalMode: false,
    prevDateKey,
    prevVaultClosedAt
  });
}

async function computeCashbookSlice(targetBranchId: any, todayDateKey: string, knownBranchCode?: string) {
  if (!targetBranchId) return { totalCashBalance: 0 };
  const [ledgerSummary, selectedBranch] = await Promise.all([
    getFullDailyLedger(targetBranchId, todayDateKey, true, knownBranchCode).catch(() => null),
    withPrimary(() => Branch.findById(targetBranchId).select('cashBalance').lean()).catch(() => null)
  ]);
  const totalCashBalance = ledgerSummary
    ? Math.max(0, ledgerSummary.closingBalance || 0)
    : Math.max(0, (selectedBranch as any)?.cashBalance || 0);
  return { totalCashBalance };
}

async function computeOverdueSlice(targetBranchId: any) {
  const pendingData = await getPendingOverdueSummary(targetBranchId || undefined);
  return {
    totalOverdue: pendingData.totalActualPending,
    totalOverdueLive: pendingData.totalLiveOdPending,
    totalOverdueClosed: pendingData.totalClosedOdPending,
    totalOverdueBadDebt: pendingData.totalBadDebtPending,
    totalBalancePending: pendingData.totalBalancePending
  };
}

async function computeInterestSlice(targetBranchId: any, forceRefresh = false) {
  const aggBranchMatch: any = targetBranchId
    ? { branchId: new mongoose.Types.ObjectId(String(targetBranchId)) }
    : {};
  const [realizedInterestCollected, interestDiscountAgg] = await Promise.all([
    ReportService.compileInterestEarnedFast({
      branchId: targetBranchId ? String(targetBranchId) : undefined,
      forceRefresh
    }).catch(() => 0),
    Expense.aggregate([
      {
        $match: {
          ...aggBranchMatch,
          category: { $regex: /^INTEREST[\s_]*DISCOUNT/i },
          status: 'APPROVED'
        }
      },
      {
        $group: {
          _id: null,
          totalInterestDiscount: { $sum: { $ifNull: ['$amount', 0] } },
          interestDiscountCount: {
            $sum: { $cond: [{ $gt: [{ $ifNull: ['$amount', 0] }, 0] }, 1, 0] }
          }
        }
      }
    ])
  ]);
  return {
    totalInterestCollected: Number(realizedInterestCollected) || 0,
    totalInterestDiscount: interestDiscountAgg?.[0]?.totalInterestDiscount || 0,
    interestDiscountCount: interestDiscountAgg?.[0]?.interestDiscountCount || 0
  };
}

async function computeTransfersSlice(targetBranchId: any, cutoffAt?: Date | null) {
  if (!targetBranchId) {
    return { interBranchBalance: 0, pendingIncomingTransfers: [] as any[] };
  }
  const bObjId = new mongoose.Types.ObjectId(String(targetBranchId));
  const incomingCutoffFilter = cutoffAt ? { updatedAt: { $lte: cutoffAt } } : {};
  const outgoingCutoffFilter = cutoffAt ? { createdAt: { $lte: cutoffAt } } : {};
  const [trfIn, trfOut, pendingIncomingTransfers] = await Promise.all([
    Promise.all(
      getAllTenantTargets().map((t) =>
        withTenant(t.key, () =>
          BranchTransfer.aggregate([
            { $match: { destinationBranchId: bObjId, status: 'COMPLETED', direction: { $ne: 'OUTGOING' }, ...incomingCutoffFilter } },
            { $group: { _id: null, total: { $sum: '$amount' } } }
          ])
        )
      )
    ).then((results) => [{ total: results.reduce((sum, rows) => sum + (rows?.[0]?.total || 0), 0) }]),
    Promise.all([
      withTenant(String(targetBranchId), () =>
        BranchTransfer.aggregate([
          { $match: { sourceBranchId: bObjId, status: { $in: ['PENDING', 'COMPLETED'] }, direction: { $ne: 'INCOMING' }, ...outgoingCutoffFilter } },
          { $group: { _id: null, total: { $sum: '$amount' } } }
        ])
      ),
      withPrimary(() =>
        BranchTransfer.aggregate([
          { $match: { sourceBranchId: bObjId, status: { $in: ['PENDING', 'COMPLETED'] }, direction: { $exists: false }, ...outgoingCutoffFilter } },
          { $group: { _id: null, total: { $sum: '$amount' } } }
        ])
      )
    ]).then(([a, b]) => {
      const sumA = a[0]?.total || 0;
      const sumB = b[0]?.total || 0;
      return [{ total: sumA > 0 ? sumA : sumB }];
    }),
    Promise.all([
      withTenant(String(targetBranchId), () =>
        BranchTransfer.find({
          destinationBranchId: bObjId,
          status: 'PENDING',
          direction: { $ne: 'OUTGOING' },
          ...outgoingCutoffFilter
        })
          .sort({ sentDate: -1, transferDate: -1 })
          .lean()
      ),
      withPrimary(() => Branch.find({}).select('_id name code').lean())
    ]).then(([pendingDocs, allBranchList]) => {
      const bLookup = new Map<string, any>(allBranchList.map((b: any) => [String(b._id), b]));
      return pendingDocs.map((d: any) => ({
        _id: String(d._id),
        transferNumber: d.transferNumber,
        counterpartTransferNumber: d.counterpartTransferNumber || '',
        amount: d.amount,
        accountType: d.accountType || 'CASH',
        purpose: d.purpose || 'Inter-branch funding',
        sentDate: d.sentDate || d.transferDate,
        sourceBranch: bLookup.get(String(d.sourceBranchId)) || { _id: String(d.sourceBranchId), name: 'Sender Branch' },
        destinationBranch: bLookup.get(String(d.destinationBranchId)) || { _id: String(d.destinationBranchId), name: 'Destination Branch' }
      }));
    })
  ]);
  const inAmt = trfIn[0]?.total || 0;
  const outAmt = trfOut[0]?.total || 0;
  return {
    interBranchBalance: Math.abs(inAmt - outAmt),
    pendingIncomingTransfers
  };
}

async function computeBranchMetricsSlices(
  targetBranchId: any,
  todayDateKey: string,
  slices: DashboardSlice[],
  existingMetrics?: any,
  knownBranchCode?: string,
  forceRefresh = false,
  prevDateKey?: string,
  prevVaultClosedAt?: Date | null
) {
  const uniqueSlices = Array.from(new Set(slices));
  const sliceResults = await Promise.all(
    uniqueSlices.map((s) => {
      switch (s) {
        case 'portfolio':
          return computePortfolioSlice(targetBranchId, todayDateKey);
        case 'todayRoute':
          return computeTodayRouteSlice(targetBranchId, todayDateKey, prevDateKey, prevVaultClosedAt);
        case 'cashbook':
          return computeCashbookSlice(targetBranchId, todayDateKey, knownBranchCode);
        case 'overdue':
          return computeOverdueSlice(targetBranchId);
        case 'interest':
          return computeInterestSlice(targetBranchId, forceRefresh);
        case 'transfers':
          return computeTransfersSlice(targetBranchId);
      }
    })
  );
  const merged = Object.assign({}, existingMetrics || {}, ...sliceResults);
  merged.totalOutstanding = Number(merged.totalCashBalance || 0) + Number(merged.totalBalanceCollection || 0);
  merged.asOfDate = todayDateKey;
  merged.isHistorical = false;
  merged.isVaultFrozen = false;
  merged.vaultClosedAt = null;
  return merged;
}

async function computeBranchMetrics(
  targetBranchId: any,
  todayDateKey: string,
  knownBranchCode?: string,
  forceRefresh = false
) {
  return computeBranchMetricsSlices(
    targetBranchId,
    todayDateKey,
    ALL_DASHBOARD_SLICES,
    undefined,
    knownBranchCode,
    forceRefresh
  );
}

async function computeBranchMetricsAsOfDate(
  targetBranchId: any,
  targetDateKey: string,
  knownBranchCode?: string,
  forceRefresh = false,
  freezeOpts?: {
    cutoffAt?: Date | null;
    prevDateKey?: string;
    prevVaultClosedAt?: Date | null;
    isVaultFrozen?: boolean;
    vaultClosedAt?: Date | null;
    isHistoricalOverride?: boolean;
  }
) {
  const { dateKey: cleanDateKey, startOfDay: dayStart, endOfDay: dayEnd } = getUtcDayBounds(targetDateKey);
  const targetDayStartMs = dayStart.getTime();
  const targetDayEndMs = dayEnd.getTime();
  const cutoffEnd = freezeOpts?.cutoffAt ? new Date(freezeOpts.cutoffAt) : dayEnd;
  const cutoffEndMs = cutoffEnd.getTime();
  const isMidDayCutoff = cutoffEndMs < targetDayEndMs;
  const isHistoricalFlag = freezeOpts?.isHistoricalOverride !== undefined ? freezeOpts.isHistoricalOverride : true;
  const dayNames = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
  const targetWeekday = dayNames[new Date(`${cleanDateKey}T12:00:00Z`).getUTCDay()];

  const query: any = targetBranchId ? { branchId: targetBranchId } : {};
  const aggBranchMatch: any = targetBranchId
    ? { branchId: new mongoose.Types.ObjectId(String(targetBranchId)) }
    : {};

  const [
    selectedBranch,
    totalCustomers,
    activeGroups,
    rawDisbursedLoans,
    dayDisbCashTxs,
    daySettlementTxs,
    postCutoffPayments,
    rawInterestDiscountExps,
    dayExpCashTxs,
    postCloseBankTxs,
    routeDayTotals,
    submittedPendingCount,
    ledgerSummary,
    transfersResult
  ] = await Promise.all([
    targetBranchId ? withPrimary(() => Branch.findById(targetBranchId).lean()) : Promise.resolve(null),
    Customer.countDocuments({ ...query, createdAt: { $lte: cutoffEnd } }),
    Group.countDocuments({ ...query, createdAt: { $lte: cutoffEnd }, status: 'LIVE' }),
    Loan.find({
      ...query,
      status: { $in: [...DISBURSED_LOAN_STATUSES] },
      $or: [
        { disbursedDate: { $lte: dayEnd } },
        { disbursedDate: null, loanDate: { $lte: dayEnd } },
        { disbursedDate: { $exists: false }, loanDate: { $lte: dayEnd } },
        { disbursedDate: null, loanDate: null, createdAt: { $lte: cutoffEnd } },
        { disbursedDate: { $exists: false }, loanDate: { $exists: false }, createdAt: { $lte: cutoffEnd } }
      ]
    })
      .select('_id status principal interestAmount savingsAmount docCharges totalPaid outstandingPrincipal outstandingTotal disbursedDate loanDate createdAt closedDate savingsReturned savingsReturnedDate')
      .lean(),
    isMidDayCutoff
      ? CashTransaction.find({
          ...query,
          relatedEntityType: { $in: ['LOAN_DISBURSEMENT', 'DISBURSEMENT'] },
          transactionDate: { $gte: dayStart, $lte: dayEnd }
        })
          .select('relatedEntityId createdAt')
          .lean()
      : Promise.resolve([]),
    isMidDayCutoff
      ? CashTransaction.find({
          ...query,
          relatedEntityType: 'SETTLEMENT',
          transactionDate: { $gte: dayStart, $lte: dayEnd }
        })
          .select('relatedEntityId type category createdAt')
          .lean()
      : Promise.resolve([]),
    isMidDayCutoff
      ? Payment.find({
          ...query,
          paymentDate: { $gte: dayStart, $lte: dayEnd },
          createdAt: { $gt: cutoffEnd },
          isReversed: false
        })
          .select('loanId receiptNumber collectorId')
          .lean()
      : Promise.resolve([]),
    Expense.find({
      ...query,
      category: { $regex: /^INTEREST[\s_]*DISCOUNT/i },
      status: 'APPROVED',
      expenseDate: { $lte: dayEnd }
    })
      .select('_id amount expenseDate updatedAt createdAt')
      .lean(),
    isMidDayCutoff
      ? CashTransaction.find({
          ...query,
          relatedEntityType: 'EXPENSE',
          transactionDate: { $gte: dayStart, $lte: dayEnd }
        })
          .select('relatedEntityId createdAt')
          .lean()
      : Promise.resolve([]),
    isMidDayCutoff
      ? CashTransaction.find({
          ...query,
          accountType: 'BANK',
          transactionDate: { $gte: dayStart, $lte: dayEnd },
          createdAt: { $gt: cutoffEnd }
        })
          .select('type amount')
          .lean()
      : Promise.resolve([]),
    Group.find({
      ...query,
      collectionDay: { $in: [targetWeekday, 'MONTHLY'] }
    })
      .select('_id collectionDay monthlyScheduleType monthlyDayOfMonth monthlyWeekOrdinal monthlyWeekday status')
      .lean()
      .then((routeGroups) =>
        computeRouteDayTotals({
          branchId: targetBranchId,
          routeGroups,
          todayRouteStart: dayStart,
          todayRouteEnd: dayEnd,
          targetDateKey: cleanDateKey,
          historicalMode: true,
          cutoffAt: isMidDayCutoff ? cutoffEnd : null,
          prevDateKey: freezeOpts?.prevDateKey,
          prevVaultClosedAt: freezeOpts?.prevVaultClosedAt
        })
      ),
    Loan.countDocuments({ ...query, status: 'SUBMITTED', createdAt: { $lte: cutoffEnd } }),
    targetBranchId
      ? getFullDailyLedger(targetBranchId, cleanDateKey, true, knownBranchCode).catch(() => null)
      : Promise.resolve(null),
    !isHistoricalFlag && targetBranchId
      ? computeTransfersSlice(targetBranchId, isMidDayCutoff ? cutoffEnd : null).catch(() => ({ interBranchBalance: 0, pendingIncomingTransfers: [] as any[] }))
      : Promise.resolve({ interBranchBalance: 0, pendingIncomingTransfers: [] as any[] })
  ]);

  const txCreatedAtByLoanId = new Map<string, Date>();
  for (const tx of dayDisbCashTxs as any[]) {
    if (!tx?.relatedEntityId || !tx?.createdAt) continue;
    const eid = String(tx.relatedEntityId);
    const dt = new Date(tx.createdAt);
    const prev = txCreatedAtByLoanId.get(eid);
    if (!prev || dt > prev) txCreatedAtByLoanId.set(eid, dt);
  }

  const txCreatedAtByExpId = new Map<string, Date>();
  for (const tx of dayExpCashTxs as any[]) {
    if (!tx?.relatedEntityId || !tx?.createdAt) continue;
    const eid = String(tx.relatedEntityId);
    const dt = new Date(tx.createdAt);
    const prev = txCreatedAtByExpId.get(eid);
    if (!prev || dt > prev) txCreatedAtByExpId.set(eid, dt);
  }

  const postCutoffSettlementLoanIds = new Set<string>();
  const postCutoffSavingsRefundLoanIds = new Set<string>();
  for (const tx of daySettlementTxs as any[]) {
    if (!tx?.relatedEntityId || !tx?.createdAt) continue;
    if (new Date(tx.createdAt).getTime() <= cutoffEndMs) continue;
    const eid = String(tx.relatedEntityId);
    const cat = String(tx.category || '').toUpperCase();
    if (tx.type === 'DEBIT' || cat.includes('SAVINGS RETURN')) {
      postCutoffSavingsRefundLoanIds.add(eid);
    } else {
      postCutoffSettlementLoanIds.add(eid);
    }
  }

  const postCutoffPaymentLoanIds = new Set<string>();
  for (const p of postCutoffPayments as any[]) {
    const rcp = String(p?.receiptNumber || '').toUpperCase();
    if (rcp.startsWith('RCP-') && !p?.collectorId) continue;
    if (p?.loanId) postCutoffPaymentLoanIds.add(String(p.loanId));
  }

  const loansAsOfDate: any[] = [];
  const excludedPostCutoffLoanIds: string[] = [];
  let pendingApprovedAfterCutoff = 0;

  for (const l of rawDisbursedLoans as any[]) {
    const disbMs = getEffectiveDisbursalMs(l, txCreatedAtByLoanId);
    if (disbMs <= cutoffEndMs) {
      loansAsOfDate.push(l);
    } else {
      excludedPostCutoffLoanIds.push(String(l._id));
      if (isMidDayCutoff && l.createdAt && new Date(l.createdAt).getTime() <= cutoffEndMs) {
        pendingApprovedAfterCutoff++;
      }
    }
  }

  const pendingApprovals = submittedPendingCount + pendingApprovedAfterCutoff;
  const disbursedLoanIds = loansAsOfDate.map((l) => l._id);

  let totalInterestDiscount = 0;
  let interestDiscountCount = 0;
  for (const exp of rawInterestDiscountExps as any[]) {
    const amt = Number(exp?.amount) || 0;
    if (isMidDayCutoff && exp?.expenseDate && new Date(exp.expenseDate).getTime() >= targetDayStartMs) {
      const expTime = txCreatedAtByExpId.get(String(exp._id)) || exp.updatedAt || exp.createdAt;
      if (expTime && new Date(expTime).getTime() > cutoffEndMs) continue;
    }
    totalInterestDiscount += amt;
    if (amt > 0) interestDiscountCount++;
  }

  const paymentAsOfMatch = isMidDayCutoff
    ? {
        $and: [
          { $or: [{ paymentDate: { $lte: dayEnd } }, { paymentDate: null }] },
          {
            $or: [
              { paymentDate: { $lt: dayStart } },
              { createdAt: { $lte: cutoffEnd } },
              { receiptNumber: { $regex: /^RCP-/i }, collectorId: null }
            ]
          }
        ]
      }
    : { $or: [{ paymentDate: { $lte: dayEnd } }, { paymentDate: null }] };

  const [realizedInterestCollected, payLoanAgg, payAllocAgg, allFollowUpsForLoans] = await Promise.all([
    ReportService.compileInterestEarnedFast({
      branchId: targetBranchId ? String(targetBranchId) : undefined,
      endDate: cleanDateKey,
      cutoffAt: isMidDayCutoff ? cutoffEnd : undefined,
      excludeLoanIds: isMidDayCutoff && excludedPostCutoffLoanIds.length > 0 ? excludedPostCutoffLoanIds : undefined,
      forceRefresh
    }).catch(() => 0),
    disbursedLoanIds.length > 0
      ? Payment.aggregate([
          {
            $match: {
              loanId: { $in: disbursedLoanIds },
              isReversed: false,
              ...paymentAsOfMatch
            }
          },
          {
            $group: {
              _id: '$loanId',
              total: { $sum: { $ifNull: ['$amount', 0] } }
            }
          }
        ])
      : Promise.resolve([]),
    disbursedLoanIds.length > 0
      ? Payment.aggregate([
          {
            $match: {
              loanId: { $in: disbursedLoanIds },
              isReversed: false,
              'allocations.0': { $exists: true }
            }
          },
          { $unwind: '$allocations' },
          { $match: { 'allocations.installmentId': { $ne: null } } },
          {
            $group: {
              _id: { $toString: '$allocations.installmentId' },
              totalAll: { $sum: { $ifNull: ['$allocations.amount', 0] } },
              totalUpToDate: {
                $sum: {
                  $cond: [
                    isMidDayCutoff
                      ? {
                          $and: [
                            { $or: [{ $eq: [{ $ifNull: ['$paymentDate', null] }, null] }, { $lte: ['$paymentDate', dayEnd] }] },
                            {
                              $or: [
                                { $lt: ['$paymentDate', dayStart] },
                                { $lte: ['$createdAt', cutoffEnd] },
                                {
                                  $and: [
                                    { $eq: [{ $ifNull: ['$collectorId', null] }, null] },
                                    { $regexMatch: { input: { $ifNull: ['$receiptNumber', ''] }, regex: '^RCP-', options: 'i' } }
                                  ]
                                }
                              ]
                            }
                          ]
                        }
                      : { $or: [{ $eq: [{ $ifNull: ['$paymentDate', null] }, null] }, { $lte: ['$paymentDate', dayEnd] }] },
                    { $ifNull: ['$allocations.amount', 0] },
                    0
                  ]
                }
              }
            }
          }
        ])
      : Promise.resolve([]),
    disbursedLoanIds.length > 0
      ? FollowUp.find({ loanId: { $in: disbursedLoanIds } })
          .select('loanId actualPending status')
          .lean()
      : Promise.resolve([])
  ]);

  const paymentSumUpToDateByLoan = new Map<string, number>(
    (payLoanAgg as any[]).map((r) => [String(r._id), Number(r.total) || 0])
  );
  const allocAllSumByInst = new Map<string, number>();
  const allocUpToDateByInst = new Map<string, number>();
  const touchedInstIdSet = new Set<string>();
  const touchedInstObjIds: mongoose.Types.ObjectId[] = [];

  for (const row of payAllocAgg as any[]) {
    if (!row?._id) continue;
    const iid = String(row._id);
    allocAllSumByInst.set(iid, (allocAllSumByInst.get(iid) || 0) + (Number(row.totalAll) || 0));
    allocUpToDateByInst.set(iid, (allocUpToDateByInst.get(iid) || 0) + (Number(row.totalUpToDate) || 0));
    if (!touchedInstIdSet.has(iid) && mongoose.Types.ObjectId.isValid(iid)) {
      touchedInstIdSet.add(iid);
      touchedInstObjIds.push(new mongoose.Types.ObjectId(iid));
    }
  }

  const [untouchedInstAgg, touchedInsts] = disbursedLoanIds.length > 0
    ? await Promise.all([
        Installment.aggregate([
          {
            $match: {
              loanId: { $in: disbursedLoanIds },
              ...(touchedInstObjIds.length > 0 ? { _id: { $nin: touchedInstObjIds } } : {})
            }
          },
          {
            $group: {
              _id: '$loanId',
              instCount: { $sum: 1 },
              maxDueDate: { $max: '$dueDate' },
              totalAllocSavings: { $sum: { $ifNull: ['$allocatedSavings', 0] } },
              maxPaidDate: {
                $max: {
                  $cond: [
                    {
                      $and: [
                        { $gt: [{ $ifNull: ['$paidAmount', 0] }, 0] },
                        { $not: [{ $in: ['$status', ['DISCOUNT', 'WAIVED']] }] },
                        { $or: [{ $eq: [{ $ifNull: ['$paidDate', null] }, null] }, { $lte: ['$paidDate', dayEnd] }] }
                      ]
                    },
                    '$paidDate',
                    null
                  ]
                }
              },
              legacyPaidUpToDate: {
                $sum: {
                  $cond: [
                    {
                      $and: [
                        { $gt: [{ $ifNull: ['$paidAmount', 0] }, 0] },
                        { $not: [{ $in: ['$status', ['DISCOUNT', 'WAIVED']] }] },
                        { $or: [{ $eq: [{ $ifNull: ['$paidDate', null] }, null] }, { $lte: ['$paidDate', dayEnd] }] }
                      ]
                    },
                    { $ifNull: ['$paidAmount', 0] },
                    0
                  ]
                }
              },
              paidPrincipalUpToDate: {
                $sum: {
                  $cond: [
                    { $in: ['$status', ['DISCOUNT', 'WAIVED']] },
                    { $ifNull: ['$allocatedPrincipal', 0] },
                    {
                      $min: [
                        { $ifNull: ['$allocatedPrincipal', 0] },
                        {
                          $cond: [
                            {
                              $and: [
                                { $gt: [{ $ifNull: ['$paidAmount', 0] }, 0] },
                                { $or: [{ $eq: [{ $ifNull: ['$paidDate', null] }, null] }, { $lte: ['$paidDate', dayEnd] }] }
                              ]
                            },
                            { $ifNull: ['$paidAmount', 0] },
                            0
                          ]
                        }
                      ]
                    }
                  ]
                }
              },
              loanOverdue: {
                $sum: {
                  $cond: [
                    {
                      $and: [
                        { $not: [{ $in: ['$status', ['DISCOUNT', 'WAIVED']] }] },
                        { $or: [{ $and: [{ $ne: [{ $ifNull: ['$dueDate', null] }, null] }, { $lt: ['$dueDate', dayStart] }] }, { $eq: ['$status', 'BAD_DEBT'] }] }
                      ]
                    },
                    {
                      $max: [
                        0,
                        {
                          $subtract: [
                            { $max: [0, { $ifNull: ['$expectedAmount', 0] }] },
                            {
                              $cond: [
                                {
                                  $and: [
                                    { $gt: [{ $ifNull: ['$paidAmount', 0] }, 0] },
                                    { $or: [{ $eq: [{ $ifNull: ['$paidDate', null] }, null] }, { $lte: ['$paidDate', dayEnd] }] }
                                  ]
                                },
                                { $ifNull: ['$paidAmount', 0] },
                                0
                              ]
                            }
                          ]
                        }
                      ]
                    },
                    0
                  ]
                }
              },
              hasBadDebtInst: {
                $max: {
                  $cond: [
                    {
                      $and: [
                        { $eq: ['$status', 'BAD_DEBT'] },
                        { $not: [{ $in: ['$status', ['DISCOUNT', 'WAIVED']] }] }
                      ]
                    },
                    1,
                    0
                  ]
                }
              }
            }
          }
        ]),
        touchedInstObjIds.length > 0
          ? Installment.find({ _id: { $in: touchedInstObjIds } })
              .select('loanId installmentNumber dueDate expectedAmount paidAmount paidDate allocatedPrincipal allocatedSavings status')
              .lean()
          : Promise.resolve([])
      ])
    : [[], []];

  const untouchedByLoan = new Map<string, any>(
    (untouchedInstAgg as any[]).map((r) => [String(r._id), r])
  );
  const touchedInstsByLoan = new Map<string, any[]>();
  for (const inst of touchedInsts as any[]) {
    const lid = String(inst.loanId);
    let arr = touchedInstsByLoan.get(lid);
    if (!arr) {
      arr = [];
      touchedInstsByLoan.set(lid, arr);
    }
    arr.push(inst);
  }

  const followUpByLoan = new Map<string, any>();
  for (const f of allFollowUpsForLoans as any[]) {
    if (f.loanId) followUpByLoan.set(String(f.loanId), f);
  }

  let totalMembersGiven = 0;
  let totalLoanAmountGiven = 0;
  let totalDocCharges = 0;
  let totalInterest = 0;
  let totalCollectedAmount = 0;
  let totalCollectedWithSavings = 0;
  let totalPrincipalOutstanding = 0;
  let totalRouteBalance = 0;
  let savingsPendingReturnCount = 0;
  let savingsPendingReturnAmount = 0;
  let activeLoans = 0;
  let activeNotCrossedLoans = 0;
  let overdueCrossedLoans = 0;
  let totalOverdue = 0;
  let totalBalancePending = 0;
  let totalOverdueLive = 0;
  let totalOverdueClosed = 0;
  let totalOverdueBadDebt = 0;

  for (const l of loansAsOfDate) {
    const lid = String(l._id);
    const unt = untouchedByLoan.get(lid);
    const lTouchedInsts = touchedInstsByLoan.get(lid) || [];
    const totalInstCount = (unt?.instCount || 0) + lTouchedInsts.length;
    const principal = Number(l.principal) || 0;
    const interestAmt = Number(l.interestAmount) || 0;
    const savingsAmt = Number(l.savingsAmount) || 0;
    const docChg = Number(l.docCharges) || 0;

    totalMembersGiven += 1;
    totalLoanAmountGiven += principal;
    totalDocCharges += docChg;
    totalInterest += interestAmt;

    // Reconstruct total paid as-of dayEnd: Payments <= dayEnd + uncovered legacy installment paidAmount (paidDate <= dayEnd)
    let legacyPaidUpToDate = Number(unt?.legacyPaidUpToDate) || 0;
    let paidPrincipalUpToDate = Number(unt?.paidPrincipalUpToDate) || 0;
    let maxDueDate: Date | null = unt?.maxDueDate ? new Date(unt.maxDueDate) : null;
    let maxPaidDateMs = unt?.maxPaidDate ? new Date(unt.maxPaidDate).getTime() : 0;
    let totalAllocSavings = Number(unt?.totalAllocSavings) || 0;

    for (const inst of lTouchedInsts) {
      const iid = String(inst._id);
      if (inst.dueDate) {
        const dDate = new Date(inst.dueDate);
        if (!maxDueDate || dDate.getTime() > maxDueDate.getTime()) {
          maxDueDate = dDate;
        }
      }
      totalAllocSavings += Number(inst.allocatedSavings) || 0;
      const curPaid = Math.max(0, Number(inst.paidAmount) || 0);
      const totalAlloc = allocAllSumByInst.get(iid) || 0;
      const allocUpToDate = allocUpToDateByInst.get(iid) || 0;
      const uncoveredLegacy = Math.max(0, curPaid - totalAlloc);
      const instPaidTs = inst.paidDate ? new Date(inst.paidDate).getTime() : 0;
      const legacyEffectiveTs = inst.dueDate
        ? Math.min(instPaidTs || Number.MAX_SAFE_INTEGER, new Date(inst.dueDate).getTime())
        : instPaidTs;
      const isDiscOrWaived = inst.status === 'DISCOUNT' || inst.status === 'WAIVED';
      const legacyUpToDate =
        !isDiscOrWaived && uncoveredLegacy > 0 && (!inst.paidDate || legacyEffectiveTs <= targetDayEndMs)
          ? uncoveredLegacy
          : 0;
      legacyPaidUpToDate += legacyUpToDate;
      const instPaidAsOfDate = isDiscOrWaived ? 0 : (allocUpToDate + legacyUpToDate);
      const allocP = Number(inst.allocatedPrincipal) || 0;
      paidPrincipalUpToDate += isDiscOrWaived ? allocP : Math.min(allocP, instPaidAsOfDate);
      const effectiveTsForMax = allocUpToDate > 0 ? instPaidTs : legacyEffectiveTs;
      if (instPaidAsOfDate > 0 && effectiveTsForMax > maxPaidDateMs) {
        maxPaidDateMs = effectiveTsForMax;
      }
    }

    const paymentPaidUpToDate = paymentSumUpToDateByLoan.get(lid) || 0;
    const paidUpToDate = paymentPaidUpToDate + legacyPaidUpToDate;
    const totalPayableWithSav = principal + interestAmt + savingsAmt;

    const isExplicitClosed = l.status === 'CLOSED' || l.status === 'SETTLED';
    const closedMs = l.closedDate ? new Date(l.closedDate).getTime() : 0;
    const closedPostCutoffToday =
      isMidDayCutoff &&
      closedMs >= targetDayStartMs &&
      closedMs <= targetDayEndMs &&
      (postCutoffSettlementLoanIds.has(lid) || (postCutoffPaymentLoanIds.has(lid) && paidUpToDate < principal + interestAmt));
    const isClosedAsOfDate =
      isExplicitClosed &&
      !closedPostCutoffToday &&
      (l.closedDate
        ? closedMs <= targetDayEndMs
        : paidUpToDate >= principal + interestAmt && maxPaidDateMs <= targetDayEndMs);

    totalCollectedWithSavings += paidUpToDate;
    if (!isClosedAsOfDate) {
      totalCollectedAmount += paidUpToDate;
      const remainingTotal = Math.max(0, totalPayableWithSav - paidUpToDate);
      totalRouteBalance += remainingTotal;
      if (totalInstCount === 0) {
        totalPrincipalOutstanding += Number(l.outstandingPrincipal) || 0;
      } else {
        totalPrincipalOutstanding += Math.max(0, principal - Math.min(principal, paidPrincipalUpToDate));
      }

      activeLoans += 1;
      const crossed = maxDueDate
        ? isLastInstallmentCrossed(maxDueDate, cleanDateKey)
        : (String(l.status) === 'CLOSED_OD' || String(l.status) === 'OVERDUE');
      if (crossed) overdueCrossedLoans += 1;
      else activeNotCrossedLoans += 1;

      if (remainingTotal > 0) {
        // Compute overdue arrears as of cleanDateKey (installments due strictly before dayStart)
        let loanOverdue = Number(unt?.loanOverdue) || 0;
        let hasBadDebtInst = Boolean(unt?.hasBadDebtInst);
        for (const inst of lTouchedInsts) {
          if (inst.status === 'DISCOUNT' || inst.status === 'WAIVED') continue;
          if (inst.status === 'BAD_DEBT') hasBadDebtInst = true;
          const iid = String(inst._id);
          const dueTs = inst.dueDate ? new Date(inst.dueDate).getTime() : Number.MAX_SAFE_INTEGER;
          if (dueTs < targetDayStartMs || inst.status === 'BAD_DEBT') {
            const curPaid = Math.max(0, Number(inst.paidAmount) || 0);
            const totalAlloc = allocAllSumByInst.get(iid) || 0;
            const allocUpToDate = allocUpToDateByInst.get(iid) || 0;
            const uncoveredLegacy = Math.max(0, curPaid - totalAlloc);
            const instPaidTs = inst.paidDate ? new Date(inst.paidDate).getTime() : 0;
            const legacyEffectiveTs = inst.dueDate
              ? Math.min(instPaidTs || Number.MAX_SAFE_INTEGER, new Date(inst.dueDate).getTime())
              : instPaidTs;
            const legacyUpToDate = uncoveredLegacy > 0 && (!inst.paidDate || legacyEffectiveTs <= targetDayEndMs) ? uncoveredLegacy : 0;
            const paidOnInst = allocUpToDate + legacyUpToDate;
            const expAmt = Math.max(0, Number(inst.expectedAmount) || 0);
            loanOverdue += Math.max(0, expAmt - paidOnInst);
          }
        }
        const fu = followUpByLoan.get(lid);
        if (loanOverdue === 0 && totalInstCount === 0 && fu?.actualPending > 0) {
          loanOverdue = Number(fu.actualPending) || 0;
        }
        if (loanOverdue > 0) {
          const effSav = savingsAmt > 0 ? savingsAmt : totalAllocSavings;
          totalOverdue += loanOverdue;
          totalBalancePending += Math.max(0, loanOverdue - effSav);
          const isBadDebt = l.status === 'BAD_DEBT' || fu?.status === 'BAD_DEBT' || hasBadDebtInst;
          const isClosedOd = !isBadDebt && isLastInstallmentCrossed(maxDueDate, cleanDateKey);
          if (isBadDebt) totalOverdueBadDebt += loanOverdue;
          else if (isClosedOd) totalOverdueClosed += loanOverdue;
          else totalOverdueLive += loanOverdue;
        }
      }
    } else {
      const savReturnedMs = l.savingsReturnedDate ? new Date(l.savingsReturnedDate).getTime() : 0;
      const savRefundedPostCutoffToday =
        isMidDayCutoff &&
        savReturnedMs >= targetDayStartMs &&
        savReturnedMs <= targetDayEndMs &&
        postCutoffSavingsRefundLoanIds.has(lid);
      const savReturnedAsOfDate =
        l.savingsReturned !== false &&
        !savRefundedPostCutoffToday &&
        (!l.savingsReturnedDate || savReturnedMs <= targetDayEndMs);
      if (savReturnedAsOfDate && paidUpToDate > principal + interestAmt) {
        const deduct = Math.min(savingsAmt, paidUpToDate - (principal + interestAmt));
        totalCollectedAmount += Math.max(0, paidUpToDate - deduct);
      } else {
        totalCollectedAmount += paidUpToDate;
        if (savingsAmt > 0 && !savReturnedAsOfDate) {
          savingsPendingReturnCount += 1;
          savingsPendingReturnAmount += savingsAmt;
        }
      }
    }
  }

  const totalInterestCollected = Number(realizedInterestCollected) || 0;
  const totalContractualPayable = totalLoanAmountGiven + totalInterest;
  const totalBalanceCollection = Math.max(0, totalContractualPayable - totalCollectedAmount);

  const {
    todayActual,
    todayOnRouteActual,
    todayOverdueActual,
    todayOffRouteActual,
    todayPrepaidApplied,
    todayExpected,
    todayShortfall
  } = routeDayTotals;

  const totalCashBalance = ledgerSummary
    ? Math.max(0, ledgerSummary.closingBalance || 0)
    : Math.max(0, (selectedBranch as any)?.cashBalance || 0);
  let postCloseBankNet = 0;
  for (const btx of postCloseBankTxs as any[]) {
    const amt = Number(btx?.amount) || 0;
    if (btx?.type === 'CREDIT') postCloseBankNet += amt;
    else if (btx?.type === 'DEBIT') postCloseBankNet -= amt;
  }
  const totalBankBalance = Math.max(0, ((selectedBranch as any)?.bankBalance || 0) - postCloseBankNet);

  return {
    totalCustomers,
    activeGroups,
    activeLoans,
    activeNotCrossedLoans,
    overdueCrossedLoans,
    totalLoanAmountGiven,
    totalMembersGiven,
    totalDocCharges,
    totalInterest,
    totalInterestCollected,
    totalInterestDiscount,
    interestDiscountCount,
    totalContractualPayable,
    totalCollectedAmount,
    totalBalanceCollection,
    totalRouteBalance,
    totalOutstanding: totalCashBalance + totalBalanceCollection,
    totalPrincipalOutstanding,
    totalRepaymentOutstanding: totalBalanceCollection,
    totalCollectedWithSavings,
    totalRepaymentWithSavings: totalRouteBalance,
    todayExpected,
    todayActual,
    todayOnRouteActual,
    todayOverdueActual,
    todayOffRouteActual,
    todayPrepaidApplied,
    todayShortfall,
    totalOverdue,
    totalOverdueLive,
    totalOverdueClosed,
    totalOverdueBadDebt,
    totalBalancePending,
    pendingApprovals,
    totalCashBalance,
    totalBankBalance,
    savingsPendingReturnCount,
    savingsPendingReturnAmount,
    interBranchBalance: Number((transfersResult as any)?.interBranchBalance || 0),
    pendingIncomingTransfers: Array.isArray((transfersResult as any)?.pendingIncomingTransfers)
      ? (transfersResult as any).pendingIncomingTransfers
      : [],
    asOfDate: cleanDateKey,
    isHistorical: isHistoricalFlag,
    isVaultFrozen: Boolean(freezeOpts?.isVaultFrozen),
    vaultClosedAt: freezeOpts?.vaultClosedAt ? new Date(freezeOpts.vaultClosedAt).toISOString() : null
  };
}

async function getOrComputeBranchSnapshot(
  branchId: any,
  dateKey: string,
  isHistoricalDate: boolean,
  forceRefresh: boolean,
  knownBranchCode?: string,
  awaitPersist = false
) {
  if (pendingSnapshotInvalidations.size > 0) {
    await Promise.allSettled([...pendingSnapshotInvalidations]);
  }
  const bStr = String(branchId);
  const capBranchVer = dashboardVersionByBranch.get(bStr) || 0;
  const capGlobalVer = globalDashboardVersion;
  const freezeState =
    dateKey >= FULL_VAULT_FREEZE_START_DATE
      ? await withTenant(bStr, () => resolveDashboardFreezeState(branchId, dateKey))
      : { isVaultFrozen: false, vaultClosedAt: null, prevDateKey: getPreviousDateKeyStr(dateKey), prevVaultClosedAt: null };

  if (isHistoricalDate) {
    const computeAndPersistHist = async () => {
      const metrics = await withTenant(bStr, () =>
        computeBranchMetricsAsOfDate(branchId, dateKey, knownBranchCode, forceRefresh, {
          cutoffAt: freezeState.vaultClosedAt,
          prevDateKey: freezeState.prevDateKey,
          prevVaultClosedAt: freezeState.prevVaultClosedAt,
          isVaultFrozen: freezeState.isVaultFrozen,
          vaultClosedAt: freezeState.vaultClosedAt,
          isHistoricalOverride: true
        })
      );
      if (
        capBranchVer === (dashboardVersionByBranch.get(bStr) || 0) &&
        capGlobalVer === globalDashboardVersion
      ) {
        const savePromise = withTenant(bStr, () =>
          DashboardSnapshot.findOneAndUpdate(
            { branchId, dateKey },
            { $set: { metrics, isHistorical: true, dirtySlices: [] } },
            { upsert: true, setDefaultsOnInsert: true }
          )
        ).catch(() => {});
        if (process.env.NODE_ENV === 'test' || awaitPersist) {
          await savePromise;
        }
      }
      return metrics;
    };

    if (forceRefresh) return computeAndPersistHist();
    const inFlightKey = `${bStr}:${dateKey}:1`;
    const existingPromise = dashboardInFlight.get(inFlightKey);
    if (existingPromise) return existingPromise;
    const work = (async () => {
      const existingSnap: any = await withTenant(bStr, () =>
        DashboardSnapshot.findOne({ branchId, dateKey }).select('isHistorical metrics').lean()
      ).catch(() => null);
      if (existingSnap?.metrics && existingSnap.isHistorical) {
        return existingSnap.metrics;
      }
      return computeAndPersistHist();
    })().finally(() => {
      dashboardInFlight.delete(inFlightKey);
    });
    dashboardInFlight.set(inFlightKey, work);
    return work;
  }

  // TODAY: Selective slice recomputation + vault-close freeze snapshot when closed
  const runTodaySlices = async () => {
    const ramBase = branchTodayBaseCache.get(bStr);
    let baseMetrics: any = !forceRefresh && ramBase && ramBase.dateKey === dateKey ? ramBase.metrics : null;
    let dbDirty: DashboardSlice[] = [];

    if (!baseMetrics || forceRefresh) {
      const existingSnap: any = !forceRefresh
        ? await withTenant(bStr, () =>
            DashboardSnapshot.findOne({ branchId, dateKey }).select('isHistorical metrics dirtySlices').lean()
          ).catch(() => null)
        : null;
      if (existingSnap?.metrics && !existingSnap.isHistorical) {
        baseMetrics = existingSnap.metrics;
        dbDirty = Array.isArray(existingSnap.dirtySlices) ? (existingSnap.dirtySlices as DashboardSlice[]) : [];
      }
    }

    const dirtySet = new Set<DashboardSlice>([
      ...(dirtySlicesByBranch.get(bStr) || []),
      ...dbDirty
    ]);

    if (freezeState.isVaultFrozen && freezeState.vaultClosedAt) {
      const targetIso = freezeState.vaultClosedAt.toISOString();
      if (!forceRefresh && baseMetrics?.isVaultFrozen && baseMetrics?.vaultClosedAt === targetIso && dirtySet.size === 0) {
        branchTodayBaseCache.set(bStr, { dateKey, metrics: baseMetrics });
        return baseMetrics;
      }
      const metrics = await withTenant(bStr, () =>
        computeBranchMetricsAsOfDate(branchId, dateKey, knownBranchCode, forceRefresh, {
          cutoffAt: freezeState.vaultClosedAt,
          prevDateKey: freezeState.prevDateKey,
          prevVaultClosedAt: freezeState.prevVaultClosedAt,
          isVaultFrozen: true,
          vaultClosedAt: freezeState.vaultClosedAt,
          isHistoricalOverride: false
        })
      );
      if (capGlobalVer === globalDashboardVersion) {
        dirtySlicesByBranch.get(bStr)?.clear();
        dbMarkedDirtyByBranch.delete(bStr);
        branchTodayBaseCache.set(bStr, { dateKey, metrics });
        const savePromise = withTenant(bStr, () =>
          DashboardSnapshot.findOneAndUpdate(
            { branchId, dateKey },
            { $set: { metrics, isHistorical: false, dirtySlices: [] } },
            { upsert: true, setDefaultsOnInsert: true }
          )
        ).catch(() => {});
        if (process.env.NODE_ENV === 'test' || awaitPersist) {
          await savePromise;
        }
      }
      return metrics;
    }

    const slicesToRun: DashboardSlice[] =
      forceRefresh || !baseMetrics || baseMetrics?.isVaultFrozen ? [...ALL_DASHBOARD_SLICES] : Array.from(dirtySet);

    if (slicesToRun.length === 0 && baseMetrics) {
      branchTodayBaseCache.set(bStr, { dateKey, metrics: baseMetrics });
      return baseMetrics;
    }

    const sliceVers = getSliceVersionMap(bStr);
    const startVersions: Record<string, number> = {};
    for (const s of slicesToRun) {
      startVersions[s] = sliceVers[s] || 0;
    }

    const metrics = await withTenant(bStr, () =>
      computeBranchMetricsSlices(
        branchId,
        dateKey,
        slicesToRun,
        baseMetrics,
        knownBranchCode,
        forceRefresh,
        freezeState.prevDateKey,
        freezeState.prevVaultClosedAt
      )
    );

    // Clear ONLY slices whose version did not change while computing
    const currentDirty = dirtySlicesByBranch.get(bStr);
    for (const s of slicesToRun) {
      if ((sliceVers[s] || 0) === startVersions[s]) {
        currentDirty?.delete(s);
      }
    }
    const remainingDirty = currentDirty ? Array.from(currentDirty) : [];

    if (capGlobalVer === globalDashboardVersion) {
      branchTodayBaseCache.set(bStr, { dateKey, metrics });
      if (remainingDirty.length === 0) {
        dbMarkedDirtyByBranch.delete(bStr);
      } else {
        dbMarkedDirtyByBranch.set(bStr, { dateKey, slices: new Set(remainingDirty) });
      }
      const savePromise = withTenant(bStr, () =>
        DashboardSnapshot.findOneAndUpdate(
          { branchId, dateKey },
          { $set: { metrics, isHistorical: false, dirtySlices: remainingDirty } },
          { upsert: true, setDefaultsOnInsert: true }
        )
      ).catch(() => {});
      if (process.env.NODE_ENV === 'test' || awaitPersist) {
        await savePromise;
      }
    }
    return metrics;
  };

  if (forceRefresh) return runTodaySlices();

  const inFlightKey = `${bStr}:${dateKey}:0`;
  const existingPromise = dashboardInFlight.get(inFlightKey);
  if (existingPromise) {
    return existingPromise;
  }
  const work = runTodaySlices().finally(() => {
    dashboardInFlight.delete(inFlightKey);
  });
  dashboardInFlight.set(inFlightKey, work);
  return work;
}

router.get('/metrics', async (req: Request, res: Response) => {
  try {
    if (pendingSnapshotInvalidations.size > 0) {
      await Promise.allSettled([...pendingSnapshotInvalidations]);
    }
    const { branchId, date } = req.query;
    const targetBranchId: any = resolveScopedBranchId(req, branchId, 'dashboard');
    recordDashboardViewer(targetBranchId || 'ALL');
    const forceRefresh = req.headers['x-force-refresh'] === '1' || req.query.refresh === 'true';
    const todayDateKey = getIstDateKey();
    const requestedDateKey =
      typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date.trim()) ? date.trim() : todayDateKey;
    const isHistoricalDate = requestedDateKey !== todayDateKey;

    if (targetBranchId) {
      const cacheKey = isHistoricalDate ? `${String(targetBranchId)}:DATE:${requestedDateKey}` : String(targetBranchId);
      const cached = forceRefresh ? undefined : dashboardMetricsCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        res.json({ success: true, metrics: cached.metrics });
        return;
      }
      const metrics = await getOrComputeBranchSnapshot(targetBranchId, requestedDateKey, isHistoricalDate, forceRefresh);
      dashboardMetricsCache.set(cacheKey, { metrics, expiresAt: Date.now() + DASHBOARD_CACHE_TTL_MS });
      res.json({ success: true, metrics });
      return;
    }

    // Consolidated across permitted active branches
    const allBranches = await withPrimary(() => Branch.find({ active: true }).select('_id code').sort({ createdAt: 1 }).lean());
    const branches = allBranches.filter((b: any) =>
      req.user?.role === 'MAIN_ADMIN' || hasMinPermission(getUserPagePermission(req.user, 'dashboard', b._id), 'VIEW')
    );
    const cacheKey = isHistoricalDate
      ? `ALL:${branches.map((b: any) => String(b._id)).join(',')}:DATE:${requestedDateKey}`
      : `ALL:${branches.map((b: any) => String(b._id)).join(',')}`;
    const cached = forceRefresh ? undefined : dashboardMetricsCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.json({ success: true, metrics: cached.metrics });
      return;
    }

    const perBranchMetrics = await Promise.all(
      branches.map((b: any) =>
        getOrComputeBranchSnapshot(b._id, requestedDateKey, isHistoricalDate, forceRefresh, b.code)
      )
    );

    const sumField = (key: keyof (typeof perBranchMetrics)[number]) =>
      perBranchMetrics.reduce((s, m) => s + (Number(m[key]) || 0), 0);

    const totalLoanAmountGiven = sumField('totalLoanAmountGiven');
    const totalInterest = sumField('totalInterest');
    const totalCollectedAmount = sumField('totalCollectedAmount');
    const totalContractualPayable = totalLoanAmountGiven + totalInterest;
    const totalBalanceCollection = Math.max(0, totalContractualPayable - totalCollectedAmount);
    const totalCashBalance = sumField('totalCashBalance');
    const todayExpected = sumField('todayExpected');
    const todayActual = sumField('todayActual');

    const consolidatedMetrics = {
      totalCustomers: sumField('totalCustomers'),
      activeGroups: sumField('activeGroups'),
      activeLoans: sumField('activeLoans'),
      activeNotCrossedLoans: sumField('activeNotCrossedLoans'),
      overdueCrossedLoans: sumField('overdueCrossedLoans'),
      totalLoanAmountGiven,
      totalMembersGiven: sumField('totalMembersGiven'),
      totalDocCharges: sumField('totalDocCharges'),
      totalInterest,
      totalInterestCollected: sumField('totalInterestCollected'),
      totalInterestDiscount: sumField('totalInterestDiscount'),
      interestDiscountCount: sumField('interestDiscountCount'),
      totalContractualPayable,
      totalCollectedAmount,
      totalBalanceCollection,
      totalRouteBalance: sumField('totalRouteBalance'),
      totalOutstanding: totalCashBalance + totalBalanceCollection,
      totalPrincipalOutstanding: sumField('totalPrincipalOutstanding'),
      totalRepaymentOutstanding: totalBalanceCollection,
      totalCollectedWithSavings: sumField('totalCollectedWithSavings'),
      totalRepaymentWithSavings: sumField('totalRepaymentWithSavings'),
      todayExpected,
      todayActual,
      todayOnRouteActual: sumField('todayOnRouteActual'),
      todayOverdueActual: sumField('todayOverdueActual'),
      todayOffRouteActual: sumField('todayOffRouteActual'),
      todayPrepaidApplied: sumField('todayPrepaidApplied'),
      todayShortfall: sumField('todayShortfall'),
      totalOverdue: sumField('totalOverdue'),
      totalOverdueLive: sumField('totalOverdueLive'),
      totalOverdueClosed: sumField('totalOverdueClosed'),
      totalOverdueBadDebt: sumField('totalOverdueBadDebt'),
      totalBalancePending: sumField('totalBalancePending'),
      pendingApprovals: sumField('pendingApprovals'),
      totalCashBalance,
      totalBankBalance: sumField('totalBankBalance'),
      savingsPendingReturnCount: sumField('savingsPendingReturnCount'),
      savingsPendingReturnAmount: sumField('savingsPendingReturnAmount'),
      interBranchBalance: 0,
      pendingIncomingTransfers: isHistoricalDate ? [] : perBranchMetrics.flatMap((m: any) => m.pendingIncomingTransfers || []),
      asOfDate: requestedDateKey,
      isHistorical: isHistoricalDate,
      isVaultFrozen: perBranchMetrics.length > 0 && perBranchMetrics.every((m: any) => Boolean(m.isVaultFrozen)),
      frozenBranchCount: perBranchMetrics.filter((m: any) => Boolean(m.isVaultFrozen)).length,
      totalBranchCount: perBranchMetrics.length,
      vaultClosedAt: (() => {
        const frozenDates = perBranchMetrics.map((m: any) => m.vaultClosedAt).filter(Boolean).sort();
        return frozenDates.length > 0 && perBranchMetrics.every((m: any) => Boolean(m.isVaultFrozen))
          ? frozenDates[frozenDates.length - 1]
          : null;
      })()
    };

    dashboardMetricsCache.set(cacheKey, { metrics: consolidatedMetrics, expiresAt: Date.now() + DASHBOARD_CACHE_TTL_MS });
    res.json({ success: true, metrics: consolidatedMetrics });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

async function computeTenantCharts(targetBranchId?: any) {
  const query: any = targetBranchId ? { branchId: targetBranchId } : {};
  const aggBranchMatch: any = targetBranchId
    ? { branchId: new mongoose.Types.ObjectId(String(targetBranchId)) }
    : {};

  const weekdayDistribution = await Group.aggregate([
    { $match: { ...aggBranchMatch, status: 'LIVE' } },
    { $group: { _id: '$collectionDay', count: { $sum: 1 }, totalMembers: { $sum: '$totalMembers' } } }
  ]);

  const pendingData = await getPendingOverdueRegister({
    branchId: targetBranchId || undefined
  });

  const ageing: Record<string, number> = {
    '1 Week': 0,
    '2 Weeks': 0,
    '3 Weeks': 0,
    '4+ Weeks': 0
  };
  pendingData.followUps.forEach(f => {
    if (f.overdueWeeks <= 1) ageing['1 Week'] += f.actualPending;
    else if (f.overdueWeeks === 2) ageing['2 Weeks'] += f.actualPending;
    else if (f.overdueWeeks === 3) ageing['3 Weeks'] += f.actualPending;
    else ageing['4+ Weeks'] += f.actualPending;
  });

  const loanStatuses = await Loan.aggregate([
    { $match: aggBranchMatch },
    { $group: { _id: '$status', count: { $sum: 1 }, totalPrincipal: { $sum: '$principal' } } }
  ]);

  const istToday = new Date(`${getIstDateKey()}T23:59:59.999+05:30`);
  const realRecentPayments = await Payment.find({
    ...query,
    isReversed: false,
    paymentDate: { $lte: istToday },
    remarks: { $not: /Early Settlement/i }
  })
    .populate('customerId', 'name phone')
    .populate('groupId', 'name')
    .sort({ paymentDate: -1, createdAt: -1 })
    .limit(8)
    .lean();

  let recentPayments: any[] = realRecentPayments;
  if (recentPayments.length < 8) {
    const existingLoanDateKeys = new Set(
      realRecentPayments.map((p: any) => `${String(p.loanId)}_${p.paymentDate ? new Date(p.paymentDate).toISOString().split('T')[0] : ''}`)
    );
    const fallbackInsts = await Installment.find({
      ...query,
      paidAmount: { $gt: 0 },
      paidDate: { $ne: null, $lte: istToday },
      status: { $nin: ['DISCOUNT', 'WAIVED'] }
    })
      .populate('customerId', 'name phone')
      .populate('groupId', 'name')
      .sort({ paidDate: -1, installmentNumber: -1 })
      .limit(16)
      .lean();

    for (const inst of fallbackInsts) {
      if (recentPayments.length >= 8) break;
      const dk = inst.paidDate ? new Date(inst.paidDate).toISOString().split('T')[0] : '';
      if (existingLoanDateKeys.has(`${String(inst.loanId)}_${dk}`)) continue;
      recentPayments.push({
        _id: `ledger-${String(inst._id)}`,
        loanId: inst.loanId,
        customerId: inst.customerId,
        groupId: inst.groupId,
        receiptNumber: `LEDGER-W${inst.installmentNumber}`,
        amount: inst.paidAmount,
        paymentDate: inst.paidDate,
        paymentMethod: 'CASH',
        isSyntheticLedger: true
      });
    }
  }

  const priorityFollowups = pendingData.followUps.slice(0, 6);

  return { weekdayDistribution, ageing, loanStatuses, recentPayments, priorityFollowups };
}

router.get('/charts', async (req: Request, res: Response) => {
  try {
    const { branchId } = req.query;
    const targetBranchId: any = resolveScopedBranchId(req, branchId, 'dashboard');
    recordDashboardViewer(targetBranchId || 'ALL');
    const forceRefresh = req.headers['x-force-refresh'] === '1';
    const userScope = req.user?.role === 'MAIN_ADMIN' ? 'ADMIN' : String(req.user?._id || req.user?.id || '');
    const chartsCacheKey = `${targetBranchId ? String(targetBranchId) : 'ALL'}:${userScope}`;
    const cachedCharts = !forceRefresh ? dashboardChartsCache.get(chartsCacheKey) : undefined;
    if (cachedCharts && cachedCharts.expiresAt > Date.now()) {
      res.json(cachedCharts.payload);
      return;
    }

    let weekdayDistribution: any[] = [];
    let ageingBuckets: any[] = [];
    let loanStatuses: any[] = [];
    let recentPayments: any[] = [];
    let priorityFollowups: any[] = [];

    if (targetBranchId) {
      const data = await withTenant(String(targetBranchId), () => computeTenantCharts(targetBranchId));
      weekdayDistribution = data.weekdayDistribution;
      ageingBuckets = Object.entries(data.ageing).map(([bucket, amount]) => ({ bucket, amount }));
      loanStatuses = data.loanStatuses;
      recentPayments = data.recentPayments;
      priorityFollowups = data.priorityFollowups;
    } else {
      const branchResults = await mapAcrossUserBranches(req, branchId, 'dashboard', (b) =>
        computeTenantCharts(b._id || undefined)
      );

      const weekdayMap = new Map<string, { _id: string; count: number; totalMembers: number }>();
      const ageingMap: Record<string, number> = { '1 Week': 0, '2 Weeks': 0, '3 Weeks': 0, '4+ Weeks': 0 };
      const statusMap = new Map<string, { _id: string; count: number; totalPrincipal: number }>();
      const allRecentPayments: any[] = [];
      const allPriorityFollowups: any[] = [];

      for (const brData of branchResults) {
        for (const item of brData.weekdayDistribution) {
          const cur = weekdayMap.get(item._id) || { _id: item._id, count: 0, totalMembers: 0 };
          cur.count += item.count || 0;
          cur.totalMembers += item.totalMembers || 0;
          weekdayMap.set(item._id, cur);
        }
        for (const bucket of ['1 Week', '2 Weeks', '3 Weeks', '4+ Weeks']) {
          ageingMap[bucket] += brData.ageing[bucket] || 0;
        }
        for (const s of brData.loanStatuses) {
          const cur = statusMap.get(s._id) || { _id: s._id, count: 0, totalPrincipal: 0 };
          cur.count += s.count || 0;
          cur.totalPrincipal += s.totalPrincipal || 0;
          statusMap.set(s._id, cur);
        }
        allRecentPayments.push(...brData.recentPayments);
        allPriorityFollowups.push(...brData.priorityFollowups);
      }

      weekdayDistribution = Array.from(weekdayMap.values());
      ageingBuckets = ['1 Week', '2 Weeks', '3 Weeks', '4+ Weeks'].map((bucket) => ({
        bucket,
        amount: ageingMap[bucket] || 0
      }));
      loanStatuses = Array.from(statusMap.values());
      recentPayments = allRecentPayments
        .sort((a: any, b: any) => new Date(b.paymentDate).getTime() - new Date(a.paymentDate).getTime())
        .slice(0, 8);
      priorityFollowups = allPriorityFollowups
        .sort((a: any, b: any) => (b.overdueWeeks - a.overdueWeeks) || (b.actualPending - a.actualPending))
        .slice(0, 6);
    }

    // Branch performance comparison (for users with dashboard permission)
    const branchComparison: any[] = [];
    const todayDateKey = getIstDateKey();
    const allBranches = await withPrimary(() => Branch.find({ active: true }).lean());
    const branches = allBranches.filter((b: any) =>
      req.user?.role === 'MAIN_ADMIN' || hasMinPermission(getUserPagePermission(req.user, 'dashboard', b._id), 'VIEW')
    );
    if (branches.length > 0) {
      for (const b of branches) {
        await withTenant(String(b._id), async () => {
          const bLoans = await Loan.countDocuments({ branchId: b._id, status: { $in: [...ACTIVE_PORTFOLIO_STATUSES] } });
          const bCust = await Customer.countDocuments({ branchId: b._id });
          let realCash = Math.max(0, b.cashBalance || 0);
          try {
            const ledger = await getFullDailyLedger(b._id, todayDateKey, true, b.code);
            realCash = Math.max(0, ledger.closingBalance || 0);
          } catch {
            // fallback to stored cashBalance
          }
          branchComparison.push({
            branchName: b.name,
            cashBalance: realCash,
            bankBalance: b.bankBalance,
            activeLoans: bLoans,
            customers: bCust
          });
        });
      }
    }

    const chartsPayload = {
      success: true,
      charts: {
        weekdayDistribution,
        ageingBuckets,
        loanStatuses,
        recentPayments,
        priorityFollowups,
        branchComparison
      }
    };
    dashboardChartsCache.set(chartsCacheKey, { payload: chartsPayload, expiresAt: Date.now() + DASHBOARD_CACHE_TTL_MS });
    res.json(chartsPayload);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

let snapshotWarmupInFlight: Promise<{ generated: number; skipped: number; branches: number }> | null = null;
let snapshotSchedulerStarted = false;

/** Build YYYY-MM-DD (IST) keys going back `days` calendar days from yesterday (or including today). */
function buildIstDateKeysBack(days: number, includeToday = false): { todayKey: string; dateKeys: string[] } {
  const safeDays = Math.max(1, Math.min(90, Math.floor(days)));
  const istNowMs = Date.now() + 5.5 * 3600 * 1000;
  const todayKey = new Date(istNowMs).toISOString().split('T')[0];
  const dateKeys: string[] = [];
  const minOffset = includeToday ? 0 : 1;
  for (let offset = safeDays; offset >= minOffset; offset -= 1) {
    dateKeys.push(new Date(istNowMs - offset * 86400 * 1000).toISOString().split('T')[0]);
  }
  return { todayKey, dateKeys };
}

/** Pre-populate historical DashboardSnapshot (and DailyLedgerSnapshot) for past `days` days across all active branches. */
export async function warmRecentDashboardSnapshots(
  days = 2,
  includeToday = false
): Promise<{ generated: number; skipped: number; branches: number }> {
  if (snapshotWarmupInFlight) return snapshotWarmupInFlight;
  snapshotWarmupInFlight = (async () => {
    const { todayKey, dateKeys } = buildIstDateKeysBack(days, includeToday);
    const branches: any[] = await withPrimary(() =>
      Branch.find({ active: true }).select('_id code name').sort({ createdAt: 1 }).lean()
    );
    let generated = 0;
    let skipped = 0;

    for (const b of branches) {
      const existingHistorical = await withTenant(String(b._id), () =>
        DashboardSnapshot.find({
          branchId: b._id,
          dateKey: { $in: dateKeys.filter((d) => d < todayKey) },
          isHistorical: true
        })
          .select('dateKey')
          .lean()
      ).catch(() => []);
      const existingSet = new Set(existingHistorical.map((x: any) => String(x.dateKey)));

      for (const dk of dateKeys) {
        const isHist = dk < todayKey;
        if (isHist && existingSet.has(dk)) {
          skipped += 1;
          continue;
        }
        try {
          await getOrComputeBranchSnapshot(b._id, dk, isHist, false, b.code, true);
          generated += 1;
        } catch (err: any) {
          console.error(`[DashboardWarmup] Failed ${b.code || b._id} @ ${dk}:`, err?.message || err);
        }
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    }
    return { generated, skipped, branches: branches.length };
  })().finally(() => {
    snapshotWarmupInFlight = null;
  });
  return snapshotWarmupInFlight;
}

function getMsUntilNextIstMidnightPlus(minuteOffset = 5): number {
  const istOffsetMs = 5.5 * 3600 * 1000;
  const nowUtc = Date.now();
  const istNow = new Date(nowUtc + istOffsetMs);
  const nextMidnightIstAsUtc = Date.UTC(
    istNow.getUTCFullYear(),
    istNow.getUTCMonth(),
    istNow.getUTCDate() + 1,
    0,
    minuteOffset,
    0,
    0
  );
  return Math.max(60_000, nextMidnightIstAsUtc - istOffsetMs - nowUtc);
}

/** Schedule lightweight daily DashboardSnapshot rollover at 00:05 AM IST without running startup backfills on wake-up. */
export function startDashboardSnapshotScheduler(): void {
  if (snapshotSchedulerStarted || process.env.NODE_ENV === 'test') return;
  snapshotSchedulerStarted = true;

  const scheduleNextDailyRun = () => {
    const delayMs = getMsUntilNextIstMidnightPlus(5);
    const timer = setTimeout(async () => {
      try {
        await warmRecentDashboardSnapshots(2, false);
      } catch {
        // non-fatal background warmup
      } finally {
        scheduleNextDailyRun();
      }
    }, delayMs);
    timer.unref();
  };

  scheduleNextDailyRun();
}

export default router;
