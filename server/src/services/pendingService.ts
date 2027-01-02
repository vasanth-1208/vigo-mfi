import { Loan } from '../models/Loan';
import { Installment } from '../models/Installment';
import { FollowUp } from '../models/FollowUp';
import { Payment } from '../models/Payment';
import { tenantContext } from '../config/tenantContext';
import {
  OVERDUE_STATUSES,
  getIstTodayDateKey,
  isLastInstallmentCrossed,
  syncTenantOverdueLoanStatuses
} from '../utils/loanStatus';
import { buildLoanNumberSearchRegex } from '../utils/loanNumberSearch';
import { getUtcDayBounds } from '../utils/dateUtils';
import '../models/Customer';
import '../models/Group';
import '../models/User';
import '../models/Branch';

export interface PendingOverdueFilter {
  branchId?: any;
  weekday?: string;
  status?: string;
  search?: string;
  staffId?: string;
  startDate?: string | Date;
  endDate?: string | Date;
  year?: string;
  disbursedStartDate?: string;
  disbursedEndDate?: string;
}

export interface PendingOverdueSummary {
  totalActualPending: number;
  totalSavings: number;
  totalBalancePending: number;
  totalCustomerKnown: number;
  totalRecords: number;
  totalOverdueCount: number;
  totalLiveOdCount?: number;
  totalClosedOdCount?: number;
  totalBadDebtsCount: number;
  totalBadDebtsAmount: number;
  availableYears?: string[];
  summaryByDay: Record<string, { actualTotal: number; savingsTotal: number; balanceTotal: number; count: number }>;
}

export interface PendingOverdueResult {
  followUps: any[];
  summary: PendingOverdueSummary;
}

/**
 * Single canonical source of truth for Overdue & Bad Debts Collections.
 * Used identically by both /api/pending and /api/dashboard to guarantee
 * that metrics, cards, and priority follow-ups match across all views.
 */
const lastOverdueSyncMap = new Map<string, number>();
const SYNC_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes throttle for write-on-read

export async function getPendingOverdueRegister(params: PendingOverdueFilter): Promise<PendingOverdueResult> {
  const { branchId, weekday, status = 'ALL', search } = params;

  const todayKey = getIstTodayDateKey();
  const todayStart = new Date(`${todayKey}T00:00:00+05:30`);

  // Build branch-scoped target filter
  const baseBranchFilter: any = {};
  if (branchId && branchId !== 'undefined' && branchId !== 'null' && branchId !== '' && branchId !== 'ALL') {
    baseBranchFilter.branchId = branchId;
  }

  // Auto-mark past due installments & sync LIVE_OD / CLOSED_OD per-tenant with 5-minute throttle
  const store = tenantContext.getStore();
  const tenantKey = branchId ? String(branchId) : (store?.branchId || 'PRIMARY');
  const nowMs = Date.now();
  const lastSync = lastOverdueSyncMap.get(tenantKey) || 0;
  if (nowMs - lastSync > SYNC_INTERVAL_MS) {
    lastOverdueSyncMap.set(tenantKey, nowMs);
    if (process.env.NODE_ENV === 'test') {
      try {
        await syncTenantOverdueLoanStatuses(baseBranchFilter.branchId);
      } catch (e) {
        // Non-blocking write failure fallback
      }
    } else {
      void syncTenantOverdueLoanStatuses(baseBranchFilter.branchId).catch(() => {});
    }
  }

  // Fetch explicit overdue loans, overdue installments, and active follow-ups in parallel
  const [explicitLoans, overdueInstsAll, activeFollowUps] = await Promise.all([
    Loan.find({
      status: { $in: [...OVERDUE_STATUSES, 'BAD_DEBT'] },
      ...baseBranchFilter
    }).select('_id').lean(),
    Installment.find({
      ...baseBranchFilter,
      balanceAmount: { $gt: 0 },
      $or: [
        { status: { $in: ['OVERDUE', 'BAD_DEBT'] } },
        { dueDate: { $lt: todayStart } }
      ]
    }).select('loanId').lean(),
    FollowUp.find({
      ...baseBranchFilter,
      status: { $in: ['PENDING', 'OVERDUE', 'PARTIAL', 'BAD_DEBT'] },
      actualPending: { $gt: 0 }
    }).select('loanId customerId').lean()
  ]);

  const targetLoanIdSet = new Set<string>();
  explicitLoans.forEach(l => {
    if (l._id) targetLoanIdSet.add(l._id.toString());
  });
  overdueInstsAll.forEach(i => {
    if (i.loanId) targetLoanIdSet.add(i.loanId.toString());
  });
  activeFollowUps.forEach(f => {
    if (f.loanId) targetLoanIdSet.add(f.loanId.toString());
  });

  const overdueLoans = await Loan.find({
    _id: { $in: Array.from(targetLoanIdSet) },
    ...baseBranchFilter
  })
    .populate('branchId', 'name code')
    .populate('customerId', 'name phone nomineePhone nomineeName mobileNumber area totalSavings')
    .populate('groupId', 'name collectionDay staffName groupCode staffId')
    .lean();

  const activeCandidates = overdueLoans.filter(ol => ol.status !== 'CLOSED' && ol.status !== 'SETTLED' && (ol.outstandingTotal || 0) > 0);
  const candidateLoanIds = activeCandidates.map(ol => ol._id);
  const candidateCustIds = activeCandidates.map(ol => (ol.customerId as any)?._id || ol.customerId).filter(Boolean);

  // Pre-fetch FollowUps and Installments in 2 batch queries to eliminate N+1 roundtrips
  let sDate: Date | null = null;
  let eDate: Date | null = null;
  const batchInstQuery: any = {
    loanId: { $in: candidateLoanIds },
    $or: [
      { status: { $in: ['OVERDUE', 'BAD_DEBT'] } },
      { dueDate: { $lt: todayStart }, balanceAmount: { $gt: 0 } }
    ]
  };

  if (params.startDate && params.endDate) {
    sDate = getUtcDayBounds(params.startDate).startOfDay;
    eDate = getUtcDayBounds(params.endDate).endOfDay;
    batchInstQuery.dueDate = { $gte: sDate, $lte: eDate };
  }

  const [batchFollowUps, batchInsts, instLoanSummaryAgg, paymentLastAgg] = await Promise.all([
    candidateLoanIds.length > 0
      ? FollowUp.find({ loanId: { $in: candidateLoanIds } }).lean()
      : [],
    candidateLoanIds.length > 0
      ? Installment.find(batchInstQuery).select('loanId balanceAmount status dueDate').lean()
      : [],
    candidateLoanIds.length > 0
      ? Installment.aggregate([
          { $match: { loanId: { $in: candidateLoanIds } } },
          {
            $group: {
              _id: '$loanId',
              lastDueDate: { $max: '$dueDate' },
              lastInstPaidDate: { $max: '$paidDate' },
              totalAllocSavings: { $sum: { $ifNull: ['$allocatedSavings', 0] } }
            }
          }
        ])
      : [],
    candidateLoanIds.length > 0
      ? Payment.aggregate([
          { $match: { loanId: { $in: candidateLoanIds }, isReversed: false } },
          { $sort: { paymentDate: -1, createdAt: -1 } },
          {
            $group: {
              _id: '$loanId',
              lastPaymentDate: { $first: '$paymentDate' },
              lastPaymentCreatedAt: { $first: '$createdAt' },
              lastPaymentAmount: { $first: '$amount' }
            }
          }
        ])
      : []
  ]);

  const allocSavingsByLoan = new Map<string, number>();
  const lastDueByLoanId = new Map<string, Date | null>();
  const lastPaidByLoanId = new Map<string, { date: Date; amount: number | null }>();
  for (const r of instLoanSummaryAgg as any[]) {
    const lid = String(r._id);
    lastDueByLoanId.set(lid, r.lastDueDate || null);
    allocSavingsByLoan.set(lid, Number(r.totalAllocSavings) || 0);
    if (r.lastInstPaidDate) {
      lastPaidByLoanId.set(lid, { date: new Date(r.lastInstPaidDate), amount: null });
    }
  }
  for (const pr of paymentLastAgg as any[]) {
    const lid = String(pr._id);
    const pDt = pr.lastPaymentDate ? new Date(pr.lastPaymentDate) : (pr.lastPaymentCreatedAt ? new Date(pr.lastPaymentCreatedAt) : null);
    if (!pDt || isNaN(pDt.getTime())) continue;
    const prev = lastPaidByLoanId.get(lid);
    if (!prev || pDt.getTime() >= prev.date.getTime()) {
      lastPaidByLoanId.set(lid, { date: pDt, amount: Number(pr.lastPaymentAmount || 0) || null });
    }
  }

  const followUpByLoanId = new Map<string, any>();
  for (const f of batchFollowUps) {
    if (f.loanId) followUpByLoanId.set(String(f.loanId), f);
  }

  const instsByLoanId = new Map<string, any[]>();
  for (const inst of batchInsts) {
    const k = String(inst.loanId);
    let arr = instsByLoanId.get(k);
    if (!arr) {
      arr = [];
      instsByLoanId.set(k, arr);
    }
    arr.push(inst);
  }

  const availableYearsSet = new Set<string>();
  const toIstKey = (dtVal: any): string => {
    if (!dtVal) return '';
    const d = new Date(dtVal);
    if (isNaN(d.getTime())) return '';
    return new Date(d.getTime() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
  };
  const normYear = params.year && params.year !== 'ALL' ? String(params.year).trim() : '';
  const normDisbStart = params.disbursedStartDate ? String(params.disbursedStartDate).slice(0, 10) : '';
  const normDisbEnd = params.disbursedEndDate ? String(params.disbursedEndDate).slice(0, 10) : '';

  const followUps: any[] = [];
  const processedLoanIds = new Set<string>();

  for (const ol of overdueLoans) {
    // Exclude closed or settled loans
    if (ol.status === 'CLOSED' || ol.status === 'SETTLED' || (ol.outstandingTotal || 0) <= 0) {
      continue;
    }

    processedLoanIds.add(ol._id.toString());
    const c: any = ol.customerId;
    const g: any = ol.groupId;
    const b: any = ol.branchId;
    const cDay = (ol as any).collectionDay || g?.collectionDay || 'TUESDAY';

    if (weekday && weekday !== 'ALL' && cDay !== weekday) continue;

    // Fast O(1) in-memory lookup strictly per loanId (never cross-loan customerId)
    const f = followUpByLoanId.get(String(ol._id)) || null;

    const overdueInsts = instsByLoanId.get(String(ol._id)) || [];

    if (params.startDate && params.endDate && overdueInsts.length === 0) {
      continue;
    }

    let actualPending = overdueInsts.reduce((sum, i) => sum + (i.balanceAmount || 0), 0);
    let overdueWeeks = overdueInsts.length;

    if (actualPending === 0) {
      if (f?.actualPending && f.actualPending > 0) {
        actualPending = f.actualPending;
        overdueWeeks = f.overdueWeeks || 1;
      } else {
        continue;
      }
    }

    const loanSavAmt = Number((ol as any).savingsAmount) || 0;
    const totalSavings = loanSavAmt > 0 ? loanSavAmt : (allocSavingsByLoan.get(String(ol._id)) || 0);
    const balancePending = Math.max(0, actualPending - totalSavings);

    const isBadDebt = ol.status === 'BAD_DEBT' || f?.status === 'BAD_DEBT' || overdueInsts.some(i => i.status === 'BAD_DEBT');
    const lastDueDate = lastDueByLoanId.get(String(ol._id)) || null;
    const isLastCrossed = ol.status === 'CLOSED_OD' || isLastInstallmentCrossed(lastDueDate, todayKey);
    const odCategory: 'LIVE_OD' | 'CLOSED_OD' = isLastCrossed ? 'CLOSED_OD' : 'LIVE_OD';
    const effectiveStatus = isBadDebt ? 'BAD_DEBT' : odCategory;
    const effectiveRemarks = f?.remarks || '';

    const item = {
      _id: f?._id || ol._id,
      loanId: ol._id,
      loanNumber: ol.loanNumber,
      disbursedDate: (ol as any).disbursedDate || (ol as any).loanDate || (ol as any).createdAt || null,
      disbursedYear: toIstKey((ol as any).disbursedDate || (ol as any).loanDate || (ol as any).createdAt).slice(0, 4) || '',
      branchId: b,
      customerId: c,
      customerName: c?.name || f?.customerName || 'Borrower',
      customerPhone: c?.phone || c?.mobileNumber || f?.customerPhone || '',
      nomineeName: (ol as any).nomineeName || c?.nomineeName || f?.nomineeName || '',
      nomineePhone: (ol as any).nomineePhone || c?.nomineePhone || f?.nomineePhone || '',
      groupId: g?._id || ol.groupId,
      groupName: g?.name || f?.groupName || 'Group',
      collectionDay: cDay,
      repaymentFrequency: ol.repaymentFrequency || (cDay === 'MONTHLY' ? 'MONTHLY' : 'WEEKLY'),
      principal: Number(ol.principal || 0),
      outstandingTotal: Number(ol.outstandingTotal || 0),
      actualPending,
      totalSavings,
      balancePending,
      customerKnown: (params.startDate && params.endDate) ? actualPending : (f?.customerKnown || actualPending),
      overdueWeeks: overdueWeeks || f?.overdueWeeks || 1,
      lastDueDate,
      overdueType: odCategory,
      loanStatus: ol.status,
      staffId: String(ol.assignedStaffId || (g as any)?.staffId?._id || (g as any)?.staffId || f?.staffId || ''),
      staffName: ol.assignedStaffName || g?.staffName || f?.staffName || 'Staff',
      remarks: effectiveRemarks,
      nextFollowUpDate: f?.nextFollowUpDate || null,
      nextFollowUpHasTime: Boolean(f?.nextFollowUpHasTime),
      lastPaidDate: lastPaidByLoanId.get(String(ol._id))?.date || null,
      lastPaidAmount: lastPaidByLoanId.get(String(ol._id))?.amount ?? null,
      status: effectiveStatus,
      history: f?.history || [],
      createdAt: f?.createdAt || ol.createdAt,
      updatedAt: f?.updatedAt || ol.updatedAt
    };

    if (params.staffId && params.staffId !== 'ALL') {
      const targetStaffId = String(params.staffId);
      if (item.staffId !== targetStaffId) {
        continue;
      }
    }

    if (status && status !== 'ALL') {
      if (status === 'BAD_DEBT' && item.status !== 'BAD_DEBT') {
        continue;
      }
      if (status === 'LIVE_OD' && item.status !== 'LIVE_OD') {
        continue;
      }
      if (status === 'CLOSED_OD' && item.status !== 'CLOSED_OD') {
        continue;
      }
      if (status === 'OVERDUE' && item.status === 'BAD_DEBT') {
        continue;
      }
    }

    if (search) {
      const sTrim = String(search).trim();
      const escapedSearch = sTrim.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const reg = new RegExp(escapedSearch, 'i');
      const loanSearchRegex = buildLoanNumberSearchRegex(sTrim);
      const match = reg.test(item.customerName) ||
                    reg.test(item.groupName) ||
                    reg.test(item.customerPhone) ||
                    reg.test(item.staffName) ||
                    reg.test(item.nomineeName || '') ||
                    reg.test(item.nomineePhone || '') ||
                    reg.test(c?.customerId || '') ||
                    reg.test(c?.area || '') ||
                    reg.test(String(g?.groupCode || '')) ||
                    loanSearchRegex.test(item.loanNumber || '');
      if (!match) continue;
    }

    if (item.disbursedYear) {
      availableYearsSet.add(item.disbursedYear);
    }

    if (normYear && item.disbursedYear !== normYear) {
      continue;
    }
    if (normDisbStart || normDisbEnd) {
      const dKey = toIstKey(item.disbursedDate);
      if (!dKey) continue;
      if (normDisbStart && dKey < normDisbStart) continue;
      if (normDisbEnd && dKey > normDisbEnd) continue;
    }

    followUps.push(item);
  }

  // Sort by status (BAD_DEBT vs OVERDUE), overdueWeeks desc, then actualPending desc
  followUps.sort((a, b) => (b.overdueWeeks - a.overdueWeeks) || (b.actualPending - a.actualPending));

  // Aggregate weekday summary
  const summaryByDay: Record<string, { actualTotal: number; savingsTotal: number; balanceTotal: number; count: number }> = {
    MONDAY: { actualTotal: 0, savingsTotal: 0, balanceTotal: 0, count: 0 },
    TUESDAY: { actualTotal: 0, savingsTotal: 0, balanceTotal: 0, count: 0 },
    WEDNESDAY: { actualTotal: 0, savingsTotal: 0, balanceTotal: 0, count: 0 },
    THURSDAY: { actualTotal: 0, savingsTotal: 0, balanceTotal: 0, count: 0 },
    FRIDAY: { actualTotal: 0, savingsTotal: 0, balanceTotal: 0, count: 0 },
    SATURDAY: { actualTotal: 0, savingsTotal: 0, balanceTotal: 0, count: 0 },
    SUNDAY: { actualTotal: 0, savingsTotal: 0, balanceTotal: 0, count: 0 },
    MONTHLY: { actualTotal: 0, savingsTotal: 0, balanceTotal: 0, count: 0 }
  };

  let totalActualPending = 0;
  let totalSavings = 0;
  let totalBalancePending = 0;
  let totalCustomerKnown = 0;
  let totalOverdueCount = 0;
  let totalLiveOdCount = 0;
  let totalClosedOdCount = 0;
  let totalBadDebtsCount = 0;
  let totalBadDebtsAmount = 0;

  followUps.forEach(f => {
    const day = (f.collectionDay || '').toUpperCase();
    if (summaryByDay[day]) {
      summaryByDay[day].actualTotal += f.actualPending;
      summaryByDay[day].savingsTotal += f.totalSavings;
      summaryByDay[day].balanceTotal += f.balancePending;
      summaryByDay[day].count += 1;
    }
    totalActualPending += f.actualPending;
    totalSavings += f.totalSavings;
    totalBalancePending += f.balancePending;
    totalCustomerKnown += f.customerKnown;

    if (f.status === 'BAD_DEBT') {
      totalBadDebtsCount += 1;
      totalBadDebtsAmount += f.actualPending;
    } else {
      totalOverdueCount += 1;
      if (f.status === 'CLOSED_OD') totalClosedOdCount += 1;
      else totalLiveOdCount += 1;
    }
  });

  return {
    followUps,
    summary: {
      totalActualPending,
      totalSavings,
      totalBalancePending,
      totalCustomerKnown,
      totalRecords: followUps.length,
      totalOverdueCount,
      totalLiveOdCount,
      totalClosedOdCount,
      totalBadDebtsCount,
      totalBadDebtsAmount,
      availableYears: Array.from(availableYearsSet).sort((a, b) => b.localeCompare(a)),
      summaryByDay
    }
  };
}

/**
 * Lightweight overdue summary strictly for Dashboard metrics (no populate, no FollowUp row construction).
 * Matches getPendingOverdueRegister totalActualPending & totalBalancePending calculation.
 */
export async function getPendingOverdueSummary(branchId?: any): Promise<{
  totalActualPending: number;
  totalBalancePending: number;
  totalLiveOdPending: number;
  totalClosedOdPending: number;
  totalBadDebtPending: number;
}> {
  const todayKey = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
  const todayStart = new Date(`${todayKey}T00:00:00.000Z`);

  const baseBranchFilter: any = {};
  if (branchId && branchId !== 'undefined' && branchId !== 'null' && branchId !== '' && branchId !== 'ALL') {
    baseBranchFilter.branchId = branchId;
  }

  const [explicitLoans, overdueInstLoanIds, activeFollowUps] = await Promise.all([
    Loan.find({ status: { $in: [...OVERDUE_STATUSES, 'BAD_DEBT'] }, ...baseBranchFilter }).select('_id').lean(),
    Installment.distinct('loanId', {
      ...baseBranchFilter,
      balanceAmount: { $gt: 0 },
      $or: [
        { status: { $in: ['OVERDUE', 'BAD_DEBT'] } },
        { dueDate: { $lt: todayStart } }
      ]
    }),
    FollowUp.find({
      ...baseBranchFilter,
      status: { $in: ['PENDING', 'OVERDUE', 'PARTIAL', 'BAD_DEBT'] },
      actualPending: { $gt: 0 }
    }).select('loanId customerId actualPending').lean()
  ]);

  const targetLoanIdSet = new Set<string>(explicitLoans.map(l => String(l._id)));
  for (const lid of overdueInstLoanIds) {
    if (lid) targetLoanIdSet.add(String(lid));
  }
  for (const f of activeFollowUps) {
    if (f.loanId) targetLoanIdSet.add(String(f.loanId));
  }

  if (targetLoanIdSet.size === 0) {
    return { totalActualPending: 0, totalBalancePending: 0, totalLiveOdPending: 0, totalClosedOdPending: 0, totalBadDebtPending: 0 };
  }

  const candidateLoans = await Loan.find({
    _id: { $in: Array.from(targetLoanIdSet) },
    ...baseBranchFilter,
    status: { $nin: ['CLOSED', 'SETTLED'] },
    outstandingTotal: { $gt: 0 }
  })
    .select('_id status customerId savingsAmount savingsTotal')
    .lean();

  if (candidateLoans.length === 0) {
    return { totalActualPending: 0, totalBalancePending: 0, totalLiveOdPending: 0, totalClosedOdPending: 0, totalBadDebtPending: 0 };
  }

  const candidateLoanIds = candidateLoans.map(l => l._id);

  const [instCombinedAgg, batchFollowUps] = await Promise.all([
    Installment.aggregate([
      { $match: { loanId: { $in: candidateLoanIds } } },
      {
        $group: {
          _id: '$loanId',
          actualPending: {
            $sum: {
              $cond: [
                {
                  $or: [
                    { $in: ['$status', ['OVERDUE', 'BAD_DEBT']] },
                    {
                      $and: [
                        { $lt: ['$dueDate', todayStart] },
                        { $gt: [{ $ifNull: ['$balanceAmount', 0] }, 0] }
                      ]
                    }
                  ]
                },
                { $ifNull: ['$balanceAmount', 0] },
                0
              ]
            }
          },
          hasBadDebtInst: { $max: { $cond: [{ $eq: ['$status', 'BAD_DEBT'] }, 1, 0] } },
          totalAllocSavings: { $sum: { $ifNull: ['$allocatedSavings', 0] } },
          maxDueDate: { $max: '$dueDate' }
        }
      }
    ]),
    FollowUp.find({ loanId: { $in: candidateLoanIds } })
      .select('loanId actualPending status')
      .lean()
  ]);

  const instPendingByLoan = new Map<string, { actualPending: number; hasBadDebtInst: boolean }>();
  const allocSavByLoan = new Map<string, { totalAllocSavings: number; maxDueDate: Date | null }>();
  for (const row of instCombinedAgg as any[]) {
    const lid = String(row._id);
    instPendingByLoan.set(lid, {
      actualPending: row.actualPending || 0,
      hasBadDebtInst: Boolean(row.hasBadDebtInst)
    });
    allocSavByLoan.set(lid, {
      totalAllocSavings: Number(row.totalAllocSavings) || 0,
      maxDueDate: row.maxDueDate || null
    });
  }

  const followUpByLoanId = new Map<string, any>();
  for (const f of batchFollowUps) {
    if (f.loanId) followUpByLoanId.set(String(f.loanId), f);
  }

  let totalActualPending = 0;
  let totalBalancePending = 0;
  let totalLiveOdPending = 0;
  let totalClosedOdPending = 0;
  let totalBadDebtPending = 0;

  for (const ol of candidateLoans) {
    const lid = String(ol._id);
    const instInfo = instPendingByLoan.get(lid);
    const f = followUpByLoanId.get(lid);
    let actualPending = instInfo?.actualPending || 0;
    if (actualPending === 0) {
      if (f?.actualPending && f.actualPending > 0) {
        actualPending = f.actualPending;
      } else {
        continue;
      }
    }
    const savMeta = allocSavByLoan.get(lid);
    const loanSav = Number((ol as any).savingsAmount) || 0;
    const totalSavings = loanSav > 0 ? loanSav : (savMeta?.totalAllocSavings || 0);
    totalActualPending += actualPending;
    totalBalancePending += Math.max(0, actualPending - totalSavings);

    const isBadDebt = (ol as any).status === 'BAD_DEBT' || f?.status === 'BAD_DEBT' || Boolean(instInfo?.hasBadDebtInst);
    const isClosedOd = !isBadDebt && ((ol as any).status === 'CLOSED_OD' || isLastInstallmentCrossed(savMeta?.maxDueDate || null, todayKey));
    if (isBadDebt) {
      totalBadDebtPending += actualPending;
    } else if (isClosedOd) {
      totalClosedOdPending += actualPending;
    } else {
      totalLiveOdPending += actualPending;
    }
  }

  return { totalActualPending, totalBalancePending, totalLiveOdPending, totalClosedOdPending, totalBadDebtPending };
}
