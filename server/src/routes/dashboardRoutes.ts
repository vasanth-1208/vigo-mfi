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
import { getFullDailyLedger, onLedgerCacheInvalidate } from './cashbookRoutes';
import { ReportService } from '../services/reportService';
import { authenticate } from '../middleware/auth';
import { enforceBranchScope, requirePagePermission } from '../middleware/roles';
import { getSecondaryConnection, withTenant } from '../config/tenantContext';
import { resolveScopedBranchId, mapAcrossUserBranches } from '../utils/branchScope';
import { getUserPagePermission, hasMinPermission } from '../utils/permissions';
import { ACTIVE_PORTFOLIO_STATUSES, DISBURSED_LOAN_STATUSES, isLastInstallmentCrossed } from '../utils/loanStatus';
import { doesMonthlyScheduleMatchDate, getUtcDayBounds } from '../utils/dateUtils';

const router = Router();

router.use(authenticate);
router.use(enforceBranchScope);
router.use(requirePagePermission('dashboard', 'VIEW'));

const DASHBOARD_CACHE_TTL_MS = 5 * 60 * 1000;
const dashboardMetricsCache = new Map<string, { metrics: any; expiresAt: number }>();
const dashboardChartsCache = new Map<string, { payload: any; expiresAt: number }>();
const extraDashboardInvalidators = new Set<(branchId?: any) => void>();
const dashboardVersionByBranch = new Map<string, number>();
let globalDashboardVersion = 0;
const pendingSnapshotInvalidations = new Set<Promise<any>>();
const dashboardInFlight = new Map<string, Promise<any>>();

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
  const utcKey = d.toISOString().split('T')[0];
  const istKey = new Date(d.getTime() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
  return utcKey < istKey ? utcKey : istKey;
};

const trackPendingInvalidation = (p: Promise<any>) => {
  pendingSnapshotInvalidations.add(p);
  p.finally(() => {
    pendingSnapshotInvalidations.delete(p);
  });
};

export function invalidateDashboardCache(branchId?: any, fromDate?: Date | string | null) {
  invalidateCollectionsCache(branchId);
  dashboardChartsCache.clear();
  for (const cb of extraDashboardInvalidators) {
    try {
      cb(branchId);
    } catch {
      // non-fatal cache listener error
    }
  }
  const cutoffKey = resolveMinCutoffKey(fromDate);
  const todayKey = getIstDateKey();

  if (!branchId) {
    globalDashboardVersion += 1;
    dashboardMetricsCache.clear();
    const snapQuery: any = cutoffKey
      ? { $or: [{ dateKey: { $gte: cutoffKey } }, { isHistorical: { $ne: true } }] }
      : { $or: [{ dateKey: { $gte: todayKey } }, { isHistorical: { $ne: true } }] };
    const p = Promise.all([
      withTenant('PP', () => DashboardSnapshot.deleteMany(snapQuery)),
      getSecondaryConnection() ? withTenant('SECONDARY', () => DashboardSnapshot.deleteMany(snapQuery)) : Promise.resolve()
    ]).catch(() => {});
    trackPendingInvalidation(p);
    return p;
  }

  const bStr = String((branchId as any)?._id || branchId);
  dashboardVersionByBranch.set(bStr, (dashboardVersionByBranch.get(bStr) || 0) + 1);
  for (const key of dashboardMetricsCache.keys()) {
    if (key === bStr || key.startsWith(`${bStr}:`) || key === 'ALL' || key.startsWith('ALL:')) {
      dashboardMetricsCache.delete(key);
    }
  }
  const snapQuery: any = cutoffKey
    ? { branchId: bStr, $or: [{ dateKey: { $gte: cutoffKey } }, { isHistorical: { $ne: true } }] }
    : { branchId: bStr, $or: [{ dateKey: { $gte: todayKey } }, { isHistorical: { $ne: true } }] };
  const p = withTenant(bStr, () => DashboardSnapshot.deleteMany(snapQuery)).catch(() => {});
  trackPendingInvalidation(p);
  return p;
}

onLedgerCacheInvalidate((branchId?: any, cutoffKey?: string) => {
  invalidateDashboardCache(branchId, cutoffKey);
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
  routeGroups: any[];
  todayRouteStart: Date;
  todayRouteEnd: Date;
  targetDateKey: string;
  historicalMode?: boolean;
}) {
  const { routeGroups, todayRouteStart, todayRouteEnd, targetDateKey, historicalMode = false } = opts;
  const routeGroupIds = routeGroups.map(g => g._id);
  let todayActual = 0;
  let todayExpected = 0;
  let todayShortfall = 0;

  if (routeGroupIds.length === 0) {
    return { todayActual, todayExpected, todayShortfall };
  }

  const [todayRoutePayments, todayRoutePaidInsts] = await Promise.all([
    Payment.find({
      groupId: { $in: routeGroupIds },
      paymentDate: { $gte: todayRouteStart, $lte: todayRouteEnd },
      isReversed: false
    }).select('loanId groupId amount').lean(),
    Installment.find({
      groupId: { $in: routeGroupIds },
      paidDate: { $gte: todayRouteStart, $lte: todayRouteEnd },
      paidAmount: { $gt: 0 },
      status: { $nin: ['DISCOUNT', 'WAIVED'] }
    }).select('loanId paidAmount').lean()
  ]);

  const realPaidLoanSet = new Set(todayRoutePayments.map(p => String(p.loanId)).filter(Boolean));
  const paidGroupSet = new Set(todayRoutePayments.map(p => String((p as any).groupId)).filter(Boolean));
  const paidLoanIds = Array.from(
    new Set([...todayRoutePayments.map(p => p.loanId), ...todayRoutePaidInsts.map(i => i.loanId)].filter(Boolean).map(String))
  );

  const todayEndTs = todayRouteEnd.getTime();
  const todayStartTs = todayRouteStart.getTime();

  const routeLoansRaw = await Loan.find({
    groupId: { $in: routeGroupIds },
    ...(historicalMode
      ? { status: { $in: [...DISBURSED_LOAN_STATUSES] } }
      : {
          $or: [
            { status: { $in: [...ACTIVE_PORTFOLIO_STATUSES, 'BAD_DEBT'] } },
            { _id: { $in: paidLoanIds } }
          ]
        })
  })
    .select('_id groupId status outstandingTotal disbursedDate loanDate createdAt closedDate collectionDay monthlyScheduleType monthlyDayOfMonth monthlyWeekOrdinal monthlyWeekday')
    .lean();

  const routeLoans = historicalMode
    ? routeLoansRaw.filter((loan: any) => {
        const lid = String(loan._id);
        const disbTs = new Date(loan.disbursedDate || loan.loanDate || loan.createdAt || 0).getTime();
        if (disbTs > todayEndTs) return false;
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

  const routeLoanIds = routeLoans.map(l => l._id);
  const [targetInstallments, allRouteLoanPayments] = routeLoanIds.length > 0
    ? await Promise.all([
        Installment.find({ loanId: { $in: routeLoanIds } })
          .select('loanId dueDate expectedAmount paidAmount paidDate balanceAmount installmentNumber')
          .sort({ installmentNumber: 1 })
          .lean(),
        Payment.find({
          loanId: { $in: routeLoanIds },
          isReversed: false,
          ...(historicalMode ? { paymentDate: { $lte: todayRouteEnd } } : {})
        })
          .select('paymentDate allocations')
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
  todayRoutePayments.forEach(p => {
    if (!activeRouteGroupIds.has(String((p as any).groupId))) return;
    todayActual += p.amount;
    const lid = String(p.loanId);
    paymentsByLoan.set(lid, (paymentsByLoan.get(lid) || 0) + p.amount);
  });
  for (const inst of todayRoutePaidInsts) {
    const lid = String(inst.loanId);
    if (realPaidLoanSet.has(lid)) continue;
    const amt = Number(inst.paidAmount || 0);
    if (amt > 0) {
      todayActual += amt;
      paymentsByLoan.set(lid, (paymentsByLoan.get(lid) || 0) + amt);
    }
  }

  for (const loan of routeLoans) {
    if (!activeRouteGroupIds.has(String(loan.groupId))) continue;
    const lid = String(loan._id);
    const paidOnDate = paymentsByLoan.get(lid) || 0;
    const loanDisbursedTime = loan.disbursedDate
      ? new Date(loan.disbursedDate).getTime()
      : (loan.loanDate ? new Date(loan.loanDate).getTime() : 0);
    if (loanDisbursedTime > todayEndTs && paidOnDate <= 0) {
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
      continue;
    }

    const scheduledOnRouteList = loanInsts.filter(i => {
      if (!i.dueDate) return false;
      const t = new Date(i.dueDate).getTime();
      return t >= todayStartTs && t <= todayEndTs;
    });
    const routeAssignedExpected = scheduledOnRouteList.reduce(
      (sum, i) => sum + Math.max(0, Number(i.expectedAmount) || 0),
      0
    );
    const routeAssignedRemaining = scheduledOnRouteList.reduce((sum, i) => {
      const instExp = Math.max(0, Number(i.expectedAmount) || 0);
      const curPaid = Math.max(0, Number(i.paidAmount) || 0);
      const allocs = paymentAllocsByInstId.get(String(i._id));
      let paidAsOfEnd = 0;
      if (allocs && allocs.length > 0) {
        const totalAlloc = allocs.reduce((s, a) => s + a.amount, 0);
        const allocAsOfEnd = allocs.reduce(
          (s, a) => (a.paymentDate.getTime() <= todayEndTs ? s + a.amount : s),
          0
        );
        const legacyPaid = Math.max(0, curPaid - totalAlloc);
        const legacyPaidAsOfEnd =
          legacyPaid > 0 && (!i.paidDate || new Date(i.paidDate).getTime() <= todayEndTs)
            ? legacyPaid
            : 0;
        paidAsOfEnd = allocAsOfEnd + legacyPaidAsOfEnd;
      } else if (curPaid > 0) {
        if (!i.paidDate || new Date(i.paidDate).getTime() <= todayEndTs) {
          paidAsOfEnd = curPaid;
        }
      }
      return sum + Math.max(0, instExp - paidAsOfEnd);
    }, 0);

    todayExpected += routeAssignedExpected;
    todayShortfall += routeAssignedRemaining;
  }

  return { todayActual, todayExpected, todayShortfall };
}

async function computeBranchMetrics(targetBranchId: any, todayDateKey: string, knownBranchCode?: string) {
  const query: any = targetBranchId ? { branchId: targetBranchId } : {};
  const aggBranchMatch: any = targetBranchId
    ? { branchId: new mongoose.Types.ObjectId(String(targetBranchId)) }
    : {};

  const currentWeekday = getIstWeekday();
  const { startOfDay: todayRouteStart, endOfDay: todayRouteEnd } = getRouteDateForWeekday(currentWeekday);

  // Run all independent portfolio, route-group, pending-summary, transfer, and vault-ledger queries concurrently
  const [
    selectedBranch,
    totalCustomers,
    activeGroups,
    activeLoanDocs,
    loanFinancialsAgg,
    realizedInterestCollected,
    interestDiscountAgg,
    routeGroups,
    pendingData,
    pendingApprovals,
    trfIn,
    trfOut,
    ledgerSummary
  ] = await Promise.all([
    targetBranchId ? withTenant('PP', () => Branch.findById(targetBranchId).lean()) : Promise.resolve(null),
    Customer.countDocuments(query),
    Group.countDocuments({ ...query, status: 'LIVE' }),
    Loan.find({ ...query, status: { $in: [...ACTIVE_PORTFOLIO_STATUSES] } }).select('_id status').lean(),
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
    ReportService.compileInterestEarnedFast({
      branchId: targetBranchId ? String(targetBranchId) : undefined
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
    ]),
    Group.find({
      ...query,
      collectionDay: { $in: [currentWeekday, 'MONTHLY'] }
    })
      .select('_id collectionDay monthlyScheduleType monthlyDayOfMonth monthlyWeekOrdinal monthlyWeekday status')
      .lean(),
    getPendingOverdueSummary(targetBranchId || undefined),
    Loan.countDocuments({ ...query, status: 'SUBMITTED' }),
    targetBranchId ? Promise.all([
      withTenant('PP', () => BranchTransfer.aggregate([
        { $match: { destinationBranchId: new mongoose.Types.ObjectId(String(targetBranchId)), status: 'COMPLETED', direction: { $ne: 'OUTGOING' } } },
        { $group: { _id: null, total: { $sum: '$amount' } } }
      ])),
      getSecondaryConnection() ? withTenant('SECONDARY', () => BranchTransfer.aggregate([
        { $match: { destinationBranchId: new mongoose.Types.ObjectId(String(targetBranchId)), status: 'COMPLETED', direction: 'INCOMING' } },
        { $group: { _id: null, total: { $sum: '$amount' } } }
      ])) : Promise.resolve([])
    ]).then(([a, b]) => [{ total: (a[0]?.total || 0) + (b[0]?.total || 0) }]) : Promise.resolve([]),
    targetBranchId ? Promise.all([
      withTenant(String(targetBranchId), () => BranchTransfer.aggregate([
        { $match: { sourceBranchId: new mongoose.Types.ObjectId(String(targetBranchId)), status: { $in: ['PENDING', 'COMPLETED'] }, direction: { $ne: 'INCOMING' } } },
        { $group: { _id: null, total: { $sum: '$amount' } } }
      ])),
      withTenant('PP', () => BranchTransfer.aggregate([
        { $match: { sourceBranchId: new mongoose.Types.ObjectId(String(targetBranchId)), status: { $in: ['PENDING', 'COMPLETED'] }, direction: { $exists: false } } },
        { $group: { _id: null, total: { $sum: '$amount' } } }
      ]))
    ]).then(([a, b]) => {
      const sumA = a[0]?.total || 0;
      const sumB = b[0]?.total || 0;
      return [{ total: sumA > 0 ? sumA : sumB }];
    }) : Promise.resolve([]),
    targetBranchId
      ? getFullDailyLedger(targetBranchId, todayDateKey, true, knownBranchCode).catch(() => null)
      : Promise.resolve(null)
  ]);

  const activeLoans = activeLoanDocs.length;
  let activeNotCrossedLoans = 0;
  let overdueCrossedLoans = 0;
  if (activeLoanDocs.length > 0) {
    const activeLoanIds = activeLoanDocs.map((l: any) => l._id);
    const maxDueAgg = await Installment.aggregate([
      { $match: { loanId: { $in: activeLoanIds } } },
      { $group: { _id: '$loanId', maxDueDate: { $max: '$dueDate' } } }
    ]);
    const maxDueMap = new Map<string, Date>(maxDueAgg.map((x: any) => [String(x._id), x.maxDueDate]));
    for (const l of activeLoanDocs) {
      const maxDue = maxDueMap.get(String(l._id));
      const crossed = maxDue
        ? isLastInstallmentCrossed(maxDue, todayDateKey)
        : (String(l.status) === 'CLOSED_OD' || String(l.status) === 'OVERDUE');
      if (crossed) overdueCrossedLoans++;
      else activeNotCrossedLoans++;
    }
  }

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

  const totalLoanAmountGiven = fin.totalLoanAmountGiven;
  const totalDocCharges = fin.totalDocCharges;
  const totalInterest = fin.totalInterest;
  const totalInterestCollected = Number(realizedInterestCollected) || 0;
  const totalInterestDiscount = interestDiscountAgg?.[0]?.totalInterestDiscount || 0;
  const interestDiscountCount = interestDiscountAgg?.[0]?.interestDiscountCount || 0;
  const totalCollectedWithSavings = fin.totalCollectedWithSavings;
  const totalPrincipalOutstanding = fin.totalPrincipalOutstanding;
  const totalRouteBalance = fin.totalRouteBalance;
  const totalRepaymentWithSavings = fin.totalRouteBalance;
  const totalCollectedAmount = fin.totalCollectedAmount;
  const totalMembersGiven = fin.totalMembersGiven;

  const totalContractualPayable = totalLoanAmountGiven + totalInterest;
  const totalBalanceCollection = Math.max(0, totalContractualPayable - totalCollectedAmount);
  const totalRepaymentOutstanding = totalBalanceCollection;

  // Today's collections, expected due, and uncollected remaining due matching active daily route register (LIVE mode) in IST
  const { todayActual, todayExpected, todayShortfall } = await computeRouteDayTotals({
    routeGroups,
    todayRouteStart,
    todayRouteEnd,
    targetDateKey: todayDateKey,
    historicalMode: false
  });
  const totalOverdue = pendingData.totalActualPending;
  const totalOverdueLive = pendingData.totalLiveOdPending;
  const totalOverdueClosed = pendingData.totalClosedOdPending;
  const totalOverdueBadDebt = pendingData.totalBadDebtPending;
  const totalBalancePending = pendingData.totalBalancePending;

  let interBranchBalance = 0;
  if (targetBranchId) {
    const inAmt = trfIn[0]?.total || 0;
    const outAmt = trfOut[0]?.total || 0;
    interBranchBalance = Math.abs(inAmt - outAmt);
  }

  const totalCashBalance = ledgerSummary
    ? Math.max(0, ledgerSummary.closingBalance || 0)
    : Math.max(0, selectedBranch?.cashBalance || 0);
  const totalBankBalance = Math.max(0, selectedBranch?.bankBalance || 0);

  // Pending incoming transfers awaiting receiver confirmation at this branch
  let pendingIncomingTransfers: any[] = [];
  if (targetBranchId) {
    const [pendingDocs, allBranchList] = await Promise.all([
      withTenant(String(targetBranchId), () =>
        BranchTransfer.find({
          destinationBranchId: new mongoose.Types.ObjectId(String(targetBranchId)),
          status: 'PENDING',
          direction: { $ne: 'OUTGOING' }
        })
          .sort({ sentDate: -1, transferDate: -1 })
          .lean()
      ),
      withTenant('PP', () => Branch.find({}).select('_id name code').lean())
    ]);
    const bLookup = new Map<string, any>(allBranchList.map((b: any) => [String(b._id), b]));
    pendingIncomingTransfers = pendingDocs.map((d: any) => ({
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
  }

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
    totalRepaymentOutstanding,
    totalCollectedWithSavings,
    totalRepaymentWithSavings,
    todayExpected,
    todayActual,
    todayShortfall,
    totalOverdue,
    totalOverdueLive,
    totalOverdueClosed,
    totalOverdueBadDebt,
    totalBalancePending,
    pendingApprovals,
    totalCashBalance,
    totalBankBalance,
    savingsPendingReturnCount: fin.savingsPendingReturnCount || 0,
    savingsPendingReturnAmount: fin.savingsPendingReturnAmount || 0,
    interBranchBalance,
    pendingIncomingTransfers,
    asOfDate: todayDateKey,
    isHistorical: false
  };
}

async function computeBranchMetricsAsOfDate(targetBranchId: any, targetDateKey: string, knownBranchCode?: string) {
  const { dateKey: cleanDateKey, startOfDay: dayStart, endOfDay: dayEnd } = getUtcDayBounds(targetDateKey);
  const targetDayStartMs = dayStart.getTime();
  const targetDayEndMs = dayEnd.getTime();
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
    allDisbursedLoans,
    realizedInterestCollected,
    interestDiscountAgg,
    routeGroups,
    pendingApprovals,
    ledgerSummary
  ] = await Promise.all([
    targetBranchId ? withTenant('PP', () => Branch.findById(targetBranchId).lean()) : Promise.resolve(null),
    Customer.countDocuments({ ...query, createdAt: { $lte: dayEnd } }),
    Group.countDocuments({ ...query, createdAt: { $lte: dayEnd }, status: 'LIVE' }),
    Loan.find({ ...query, status: { $in: [...DISBURSED_LOAN_STATUSES] } })
      .select('_id status principal interestAmount savingsAmount docCharges totalPaid outstandingPrincipal outstandingTotal disbursedDate loanDate createdAt closedDate savingsReturned savingsReturnedDate')
      .lean(),
    ReportService.compileInterestEarnedFast({
      branchId: targetBranchId ? String(targetBranchId) : undefined,
      endDate: cleanDateKey
    }).catch(() => 0),
    Expense.aggregate([
      {
        $match: {
          ...aggBranchMatch,
          category: { $regex: /^INTEREST[\s_]*DISCOUNT/i },
          status: 'APPROVED',
          expenseDate: { $lte: dayEnd }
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
    ]),
    Group.find({
      ...query,
      collectionDay: { $in: [targetWeekday, 'MONTHLY'] }
    })
      .select('_id collectionDay monthlyScheduleType monthlyDayOfMonth monthlyWeekOrdinal monthlyWeekday status')
      .lean(),
    Loan.countDocuments({ ...query, status: 'SUBMITTED', createdAt: { $lte: dayEnd } }),
    targetBranchId
      ? getFullDailyLedger(targetBranchId, cleanDateKey, true, knownBranchCode).catch(() => null)
      : Promise.resolve(null)
  ]);

  const loansAsOfDate = (allDisbursedLoans as any[]).filter((l) => {
    const disbDate = l.disbursedDate || l.loanDate || l.createdAt;
    return !disbDate || new Date(disbDate).getTime() <= targetDayEndMs;
  });
  const disbursedLoanIds = loansAsOfDate.map((l) => l._id);

  const [allPaymentsForLoans, allInstsForLoans, allFollowUpsForLoans] = disbursedLoanIds.length > 0
    ? await Promise.all([
        Payment.find({
          loanId: { $in: disbursedLoanIds },
          isReversed: false
        })
          .select('loanId amount paymentDate allocations')
          .lean(),
        Installment.find({ loanId: { $in: disbursedLoanIds } })
          .select('loanId installmentNumber dueDate expectedAmount paidAmount paidDate allocatedSavings status')
          .sort({ installmentNumber: 1 })
          .lean(),
        FollowUp.find({ loanId: { $in: disbursedLoanIds } })
          .select('loanId actualPending status')
          .lean()
      ])
    : [[], [], []];

  const paymentSumUpToDateByLoan = new Map<string, number>();
  const allocAllSumByInst = new Map<string, number>();
  const allocUpToDateByInst = new Map<string, number>();

  for (const p of allPaymentsForLoans as any[]) {
    const pTs = p.paymentDate ? new Date(p.paymentDate).getTime() : 0;
    const isUpToDate = pTs <= targetDayEndMs;
    const lid = String(p.loanId);
    if (isUpToDate) {
      paymentSumUpToDateByLoan.set(lid, (paymentSumUpToDateByLoan.get(lid) || 0) + (Number(p.amount) || 0));
    }
    if (Array.isArray(p.allocations)) {
      for (const a of p.allocations) {
        if (!a?.installmentId) continue;
        const iid = String(a.installmentId);
        const amt = Number(a.amount) || 0;
        allocAllSumByInst.set(iid, (allocAllSumByInst.get(iid) || 0) + amt);
        if (isUpToDate) {
          allocUpToDateByInst.set(iid, (allocUpToDateByInst.get(iid) || 0) + amt);
        }
      }
    }
  }

  const instsByLoan = new Map<string, any[]>();
  for (const inst of allInstsForLoans as any[]) {
    const lid = String(inst.loanId);
    let arr = instsByLoan.get(lid);
    if (!arr) {
      arr = [];
      instsByLoan.set(lid, arr);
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
    const lInsts = instsByLoan.get(lid) || [];
    const principal = Number(l.principal) || 0;
    const interestAmt = Number(l.interestAmount) || 0;
    const savingsAmt = Number(l.savingsAmount) || 0;
    const docChg = Number(l.docCharges) || 0;

    totalMembersGiven += 1;
    totalLoanAmountGiven += principal;
    totalDocCharges += docChg;
    totalInterest += interestAmt;

    let legacyPaidUpToDate = 0;
    let instPaidUpToDateSum = 0;
    let maxDueDate: Date | null = null;
    let maxPaidDateMs = 0;
    let totalAllocSavings = 0;

    for (const inst of lInsts) {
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
      const legacyUpToDate = uncoveredLegacy > 0 && (!inst.paidDate || instPaidTs <= targetDayEndMs) ? uncoveredLegacy : 0;
      legacyPaidUpToDate += legacyUpToDate;
      const instPaidAsOfDate = inst.status === 'DISCOUNT' || inst.status === 'WAIVED' ? 0 : (allocUpToDate + legacyUpToDate);
      instPaidUpToDateSum += instPaidAsOfDate;
      if (instPaidAsOfDate > 0 && instPaidTs > maxPaidDateMs) {
        maxPaidDateMs = instPaidTs;
      }
    }

    const paymentPaidUpToDate = paymentSumUpToDateByLoan.get(lid) || 0;
    const paidUpToDate = paymentPaidUpToDate + legacyPaidUpToDate;
    const totalPayableWithSav = principal + interestAmt + savingsAmt;

    const isExplicitClosed = l.status === 'CLOSED' || l.status === 'SETTLED';
    const isClosedAsOfDate =
      isExplicitClosed &&
      (l.closedDate
        ? new Date(l.closedDate).getTime() <= targetDayEndMs
        : paidUpToDate >= principal + interestAmt && maxPaidDateMs <= targetDayEndMs);

    totalCollectedWithSavings += paidUpToDate;
    if (!isClosedAsOfDate) {
      totalCollectedAmount += paidUpToDate;
      const remainingTotal = Math.max(0, totalPayableWithSav - paidUpToDate);
      totalRouteBalance += remainingTotal;
      if (lInsts.length === 0) {
        totalPrincipalOutstanding += Number(l.outstandingPrincipal) || 0;
      } else {
        totalPrincipalOutstanding += Math.max(0, principal - Math.min(principal, paidUpToDate));
      }

      activeLoans += 1;
      const crossed = maxDueDate
        ? isLastInstallmentCrossed(maxDueDate, cleanDateKey)
        : (String(l.status) === 'CLOSED_OD' || String(l.status) === 'OVERDUE');
      if (crossed) overdueCrossedLoans += 1;
      else activeNotCrossedLoans += 1;

      if (remainingTotal > 0) {
        let loanOverdue = 0;
        let hasBadDebtInst = false;
        for (const inst of lInsts) {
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
            const legacyUpToDate = uncoveredLegacy > 0 && (!inst.paidDate || instPaidTs <= targetDayEndMs) ? uncoveredLegacy : 0;
            const paidOnInst = allocUpToDate + legacyUpToDate;
            const expAmt = Math.max(0, Number(inst.expectedAmount) || 0);
            loanOverdue += Math.max(0, expAmt - paidOnInst);
          }
        }
        const fu = followUpByLoan.get(lid);
        if (loanOverdue === 0 && lInsts.length === 0 && fu?.actualPending > 0) {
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
      const savReturnedAsOfDate =
        l.savingsReturned !== false &&
        (!l.savingsReturnedDate || new Date(l.savingsReturnedDate).getTime() <= targetDayEndMs);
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
    void instPaidUpToDateSum;
  }

  const totalInterestCollected = Number(realizedInterestCollected) || 0;
  const totalInterestDiscount = interestDiscountAgg?.[0]?.totalInterestDiscount || 0;
  const interestDiscountCount = interestDiscountAgg?.[0]?.interestDiscountCount || 0;
  const totalContractualPayable = totalLoanAmountGiven + totalInterest;
  const totalBalanceCollection = Math.max(0, totalContractualPayable - totalCollectedAmount);

  const { todayActual, todayExpected, todayShortfall } = await computeRouteDayTotals({
    routeGroups,
    todayRouteStart: dayStart,
    todayRouteEnd: dayEnd,
    targetDateKey: cleanDateKey,
    historicalMode: true
  });

  const totalCashBalance = ledgerSummary
    ? Math.max(0, ledgerSummary.closingBalance || 0)
    : Math.max(0, (selectedBranch as any)?.cashBalance || 0);
  const totalBankBalance = Math.max(0, (selectedBranch as any)?.bankBalance || 0);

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
    interBranchBalance: 0,
    pendingIncomingTransfers: [],
    asOfDate: cleanDateKey,
    isHistorical: true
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

  const computeAndPersist = async () => {
    const metrics = await withTenant(bStr, () =>
      isHistoricalDate
        ? computeBranchMetricsAsOfDate(branchId, dateKey, knownBranchCode)
        : computeBranchMetrics(branchId, dateKey, knownBranchCode)
    );
    if (
      capBranchVer === (dashboardVersionByBranch.get(bStr) || 0) &&
      capGlobalVer === globalDashboardVersion
    ) {
      const savePromise = withTenant(bStr, () =>
        DashboardSnapshot.findOneAndUpdate(
          { branchId, dateKey },
          { $set: { metrics, isHistorical: isHistoricalDate } },
          { upsert: true, setDefaultsOnInsert: true }
        )
      ).catch(() => {});
      if (process.env.NODE_ENV === 'test' || awaitPersist) {
        await savePromise;
      }
    }
    return metrics;
  };

  if (forceRefresh) {
    return computeAndPersist();
  }

  const inFlightKey = `${bStr}:${dateKey}:${isHistoricalDate ? 1 : 0}`;
  const existingPromise = dashboardInFlight.get(inFlightKey);
  if (existingPromise) {
    return existingPromise;
  }
  const work = (async () => {
    const existingSnap: any = await withTenant(bStr, () =>
      DashboardSnapshot.findOne({ branchId, dateKey }).select('isHistorical metrics').lean()
    ).catch(() => null);
    if (existingSnap?.metrics && (!isHistoricalDate || existingSnap.isHistorical)) {
      return existingSnap.metrics;
    }
    return computeAndPersist();
  })().finally(() => {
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
    const allBranches = await withTenant('PP', () => Branch.find({ active: true }).select('_id code').sort({ createdAt: 1 }).lean());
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
      isHistorical: isHistoricalDate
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
    const allBranches = await withTenant('PP', () => Branch.find({ active: true }).lean());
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

/** Build YYYY-MM-DD (IST) keys going back `days` calendar days from today. */
function buildIstDateKeysBack(days: number): { todayKey: string; dateKeys: string[] } {
  const safeDays = Math.max(0, Math.min(90, Math.floor(days)));
  const istNowMs = Date.now() + 5.5 * 3600 * 1000;
  const todayKey = new Date(istNowMs).toISOString().split('T')[0];
  const dateKeys: string[] = [];
  for (let offset = safeDays; offset >= 0; offset -= 1) {
    dateKeys.push(new Date(istNowMs - offset * 86400 * 1000).toISOString().split('T')[0]);
  }
  return { todayKey, dateKeys };
}

/** Pre-populate DashboardSnapshot (and DailyLedgerSnapshot) for today + past `days` days across all active branches. */
export async function warmRecentDashboardSnapshots(days = 30): Promise<{ generated: number; skipped: number; branches: number }> {
  if (snapshotWarmupInFlight) return snapshotWarmupInFlight;
  snapshotWarmupInFlight = (async () => {
    const { todayKey, dateKeys } = buildIstDateKeysBack(days);
    const branches: any[] = await withTenant('PP', () =>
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

/** Schedule non-blocking DashboardSnapshot warm-up 15s after boot and daily at 00:05 AM IST. */
export function startDashboardSnapshotScheduler(): void {
  if (snapshotSchedulerStarted || process.env.NODE_ENV === 'test') return;
  snapshotSchedulerStarted = true;

  const scheduleNextDailyRun = () => {
    const delayMs = getMsUntilNextIstMidnightPlus(5);
    const timer = setTimeout(async () => {
      try {
        await warmRecentDashboardSnapshots(30);
      } catch {
        // non-fatal background warmup
      } finally {
        scheduleNextDailyRun();
      }
    }, delayMs);
    timer.unref();
  };

  const bootTimer = setTimeout(() => {
    warmRecentDashboardSnapshots(30).catch(() => {});
  }, 15_000);
  bootTimer.unref();
  scheduleNextDailyRun();
}

export default router;
