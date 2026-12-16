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
import { doesMonthlyScheduleMatchDate } from '../utils/dateUtils';

const router = Router();

router.use(authenticate);
router.use(enforceBranchScope);
router.use(requirePagePermission('dashboard', 'VIEW'));

const DASHBOARD_CACHE_TTL_MS = 20 * 1000;
const dashboardMetricsCache = new Map<string, { metrics: any; expiresAt: number }>();

export function invalidateDashboardCache(branchId?: any) {
  invalidateCollectionsCache(branchId);
  if (!branchId) {
    dashboardMetricsCache.clear();
    return;
  }
  const bStr = String((branchId as any)?._id || branchId);
  dashboardMetricsCache.delete(bStr);
  dashboardMetricsCache.delete('ALL');
  for (const key of dashboardMetricsCache.keys()) {
    if (key.startsWith('ALL:')) {
      dashboardMetricsCache.delete(key);
    }
  }
}

onLedgerCacheInvalidate(invalidateDashboardCache);

const getIstDateKey = (): string => {
  return new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
};

const getIstWeekday = (): string => {
  const dayNames = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
  const istNow = new Date(Date.now() + 5.5 * 3600 * 1000);
  return dayNames[istNow.getUTCDay()];
};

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
    ReportService.compileProfitLossData({
      branchId: targetBranchId ? String(targetBranchId) : undefined
    }).then((d: any) => Number(d?.summary?.revenue?.interestEarned ?? d?.revenue?.interestEarned ?? 0)).catch(() => 0),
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
  const routeGroupIds = routeGroups.map(g => g._id);
  let todayActual = 0;
  let todayExpected = 0;
  let todayShortfall = 0;

  if (routeGroupIds.length > 0) {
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

    const routeLoans = await Loan.find({
      groupId: { $in: routeGroupIds },
      $or: [
        { status: { $in: [...ACTIVE_PORTFOLIO_STATUSES, 'BAD_DEBT'] } },
        { _id: { $in: paidLoanIds } }
      ]
    }).select('_id groupId status outstandingTotal disbursedDate collectionDay monthlyScheduleType monthlyDayOfMonth monthlyWeekOrdinal monthlyWeekday').lean();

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
        if (grp.status !== 'CLOSED' || paidGroupSet.has(gid)) {
          activeRouteGroupIds.add(gid);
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
          Payment.find({ loanId: { $in: routeLoanIds }, isReversed: false })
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

    const todayEndTs = todayRouteEnd.getTime();
    const todayStartTs = todayRouteStart.getTime();

    for (const loan of routeLoans) {
      if (!activeRouteGroupIds.has(String(loan.groupId))) continue;
      const lid = String(loan._id);
      const paidOnDate = paymentsByLoan.get(lid) || 0;
      const loanDisbursedTime = loan.disbursedDate ? new Date(loan.disbursedDate).getTime() : 0;
      if (loanDisbursedTime > todayEndTs && paidOnDate <= 0) {
        continue;
      }

      const loanInsts = instMap.get(lid) || [];
      const lastDueDate = loanInsts.length > 0 ? loanInsts[loanInsts.length - 1]?.dueDate || null : null;
      const isLoanClosedOrSettled = (loan.status === 'CLOSED' || loan.status === 'SETTLED' || (loan.outstandingTotal || 0) <= 0);
      const isLastInstCrossed = !isLoanClosedOrSettled && (
        loan.status === 'CLOSED_OD' || isLastInstallmentCrossed(lastDueDate, todayDateKey)
      );

      if (isLoanClosedOrSettled && paidOnDate <= 0) {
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
  }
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
    pendingIncomingTransfers
  };
}

router.get('/metrics', async (req: Request, res: Response) => {
  try {
    const { branchId } = req.query;
    const targetBranchId: any = resolveScopedBranchId(req, branchId, 'dashboard');
    const forceRefresh = req.headers['x-force-refresh'] === '1';
    const todayDateKey = getIstDateKey();

    if (targetBranchId) {
      const cacheKey = String(targetBranchId);
      const cached = forceRefresh ? undefined : dashboardMetricsCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        res.json({ success: true, metrics: cached.metrics });
        return;
      }
      const metrics = await withTenant(String(targetBranchId), () => computeBranchMetrics(targetBranchId, todayDateKey));
      dashboardMetricsCache.set(cacheKey, { metrics, expiresAt: Date.now() + DASHBOARD_CACHE_TTL_MS });
      res.json({ success: true, metrics });
      return;
    }

    // Consolidated across permitted active branches
    const allBranches = await withTenant('PP', () => Branch.find({ active: true }).select('_id code').sort({ createdAt: 1 }).lean());
    const branches = allBranches.filter((b: any) =>
      req.user?.role === 'MAIN_ADMIN' || hasMinPermission(getUserPagePermission(req.user, 'dashboard', b._id), 'VIEW')
    );
    const cacheKey = `ALL:${branches.map((b: any) => String(b._id)).join(',')}`;
    const cached = forceRefresh ? undefined : dashboardMetricsCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.json({ success: true, metrics: cached.metrics });
      return;
    }

    const perBranchMetrics = await Promise.all(
      branches.map((b: any) => withTenant(String(b._id), () => computeBranchMetrics(b._id, todayDateKey, b.code)))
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
      pendingIncomingTransfers: perBranchMetrics.flatMap((m: any) => m.pendingIncomingTransfers || [])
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

    res.json({
      success: true,
      charts: {
        weekdayDistribution,
        ageingBuckets,
        loanStatuses,
        recentPayments,
        priorityFollowups,
        branchComparison
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
