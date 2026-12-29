import ExcelJS from 'exceljs';
import mongoose from 'mongoose';
import { Customer } from '../models/Customer';
import { Loan } from '../models/Loan';
import { Installment } from '../models/Installment';
import { Payment } from '../models/Payment';
import { CashTransaction } from '../models/CashTransaction';
import { Expense } from '../models/Expense';
import { BranchTransfer } from '../models/BranchTransfer';
import { FollowUp } from '../models/FollowUp';
import { Branch } from '../models/Branch';
import { Group } from '../models/Group';
import { User } from '../models/User';
import { withTenant, withPrimary } from '../config/tenantContext';
import { getCachedActiveBranches, isBranchTenantReady } from '../utils/branchScope';
import { getRouteDateForWeekday } from '../routes/collectionRoutes';
import { getFullDailyLedger, isTakeToCoverEntry, onLedgerCacheInvalidate } from '../routes/cashbookRoutes';
import { getPendingOverdueRegister } from './pendingService';
import { doesMonthlyScheduleMatchDate, formatIstDateTime, formatIstDmy, formatIstTime, getIstTodayDateKey, getUtcDayBounds, getUtcMonthBounds } from '../utils/dateUtils';
import { mergeLedgerReceipts } from '../utils/ledgerReceipts';
import {
  ACTIVE_PORTFOLIO_STATUSES,
  DISBURSED_LOAN_STATUSES as CANONICAL_DISBURSED_STATUSES,
  OVERDUE_STATUSES,
  isActivePortfolioStatus,
  isOverdueLoanStatus
} from '../utils/loanStatus';
import { formatShortCustomerId, formatShortGroupCode, formatShortLoanNumber } from '../utils/loanNumberSearch';

const DISBURSED_LOAN_STATUSES = [...CANONICAL_DISBURSED_STATUSES];
const NON_DIGITAL_PAYMENT_METHODS = new Set(['CASH', 'DISCOUNT', 'SETTLEMENT', 'WAIVED']);
const NON_INFLOW_PAYMENT_METHODS = new Set(['DISCOUNT', 'WAIVED']);
const isInflowPayment = (p: any) => !NON_INFLOW_PAYMENT_METHODS.has(String(p?.paymentMethod || 'CASH').toUpperCase());
const WEEKDAYS_MON_SUN = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];
const DAY_NAMES_UTC = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];

const PNL_CACHE_TTL_MS = 45 * 1000;
const INTEREST_EARNED_CACHE_TTL_MS = 5 * 60 * 1000;
const pnlReportCache = new Map<string, { data: any; expiresAt: number }>();
const pnlInFlight = new Map<string, Promise<any>>();
const interestEarnedCache = new Map<string, { value: number; expiresAt: number }>();
const interestEarnedInFlight = new Map<string, Promise<number>>();

export function invalidatePnlCache(branchId?: any) {
  if (!branchId) {
    pnlReportCache.clear();
    interestEarnedCache.clear();
    return;
  }
  const bStr = String(branchId);
  for (const key of Array.from(pnlReportCache.keys())) {
    if (key.startsWith(`${bStr}|`) || key.includes(bStr) || key.startsWith('ALL|')) {
      pnlReportCache.delete(key);
    }
  }
  for (const key of Array.from(interestEarnedCache.keys())) {
    if (key.startsWith(`${bStr}|`) || key.startsWith('ALL|')) {
      interestEarnedCache.delete(key);
    }
  }
}

onLedgerCacheInvalidate((branchId) => invalidatePnlCache(branchId));

function getLoanIdsNeedingInstallments(payments: any[]): string[] {
  const needed = new Set<string>();
  for (const p of payments) {
    if (!p.loanId) continue;
    if (!p.allocations || p.allocations.length === 0) {
      needed.add(String(p.loanId));
      continue;
    }
    for (const a of p.allocations) {
      const tot = a.amount || (a.principalPortion || 0) + (a.interestPortion || 0) + (a.savingsPortion || 0);
      if (tot <= 0) continue;
      const portSum = (a.principalPortion || 0) + (a.interestPortion || 0) + (a.savingsPortion || 0);
      if (!(portSum === tot && portSum > 0)) {
        needed.add(String(p.loanId));
        break;
      }
    }
  }
  return Array.from(needed);
}

async function runScopedByTenant<T>(
  branchId: any,
  fn: (scopedBranchId: any) => Promise<T>,
  mergeFn: (pl: T, md: T) => T,
  allowedBranchIds?: string[]
): Promise<T> {
  if (branchId) {
    return (await withTenant(String(branchId), () => fn(branchId))) as T;
  }
  const activeBranches = await getCachedActiveBranches();
  const candidates = activeBranches.filter((b: any) => {
    const bId = String(b._id);
    if (allowedBranchIds !== undefined && !allowedBranchIds.includes(bId)) return false;
    if (!isBranchTenantReady(b)) return false;
    return true;
  });

  if (candidates.length === 0) {
    return (await withPrimary(() => fn(undefined))) as T;
  }

  const results = (await Promise.all(
    candidates.map((b: any) => withTenant(String(b._id), () => fn(b._id)))
  )) as T[];
  let merged: T = results[0];
  for (let i = 1; i < results.length; i++) {
    merged = mergeFn(merged, results[i]);
  }
  return merged;
}

const sortDescByDate = <T extends Record<string, any>>(items: T[], field: string): T[] =>
  [...items].sort((a, b) => {
    const tA = a[field] ? new Date(a[field]).getTime() : 0;
    const tB = b[field] ? new Date(b[field]).getTime() : 0;
    if (tB !== tA) return tB - tA;
    return (b.createdAt ? new Date(b.createdAt).getTime() : 0) - (a.createdAt ? new Date(a.createdAt).getTime() : 0);
  });

const toIstDateKeyStr = (d?: Date | string | null): string => {
  if (!d) return '';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return '';
  return new Date(dt.getTime() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
};

function computeRouteDayMetrics(
  groups: any[],
  loans: any[],
  instsByLoan: Map<string, any[]>,
  allDayPayments: any[],
  startOfDay: Date,
  endOfDay: Date,
  dateKey: string,
  collectionMode: 'LIVE' | 'OVERDUE' | 'ALL' = 'ALL',
  allocsByInstId?: Map<string, Array<{ paymentDate: number; amount: number }>>
) {
  const startTs = startOfDay.getTime();
  const endTs = endOfDay.getTime();
  const groupIdsSet = new Set(groups.map(g => String(g._id)));

  const onRoutePayments = allDayPayments.filter(p => groupIdsSet.has(String(p.groupId?._id || p.groupId)));
  const offRoutePayments = allDayPayments.filter(p => !groupIdsSet.has(String(p.groupId?._id || p.groupId)));

  const payByLoan = new Map<string, any[]>();
  for (const p of onRoutePayments) {
    const k = String(p.loanId?._id || p.loanId);
    if (!payByLoan.has(k)) payByLoan.set(k, []);
    payByLoan.get(k)!.push(p);
  }

  let dayExp = 0;
  let dayRouteColl = 0;
  let dayShortfall = 0;
  let dayBorrowers = 0;
  const groupList: any[] = [];
  const pendingItems: any[] = [];

  for (const grp of groups) {
    const grpIdStr = String(grp._id);
    const grpLoans = loans.filter(l => String(l.groupId) === grpIdStr);
    const grpPays = onRoutePayments.filter(p => String(p.groupId?._id || p.groupId) === grpIdStr);
    const grpColl = grpPays.reduce((s, p) => s + (p.amount || 0), 0);

    let grpExp = 0;
    let grpRemaining = 0;

    for (const l of grpLoans) {
      const lPays = payByLoan.get(String(l._id)) || [];
      const paidOnDate = lPays.reduce((s, p) => s + (p.amount || 0), 0);
      const lInsts = [...(instsByLoan.get(String(l._id)) || [])].sort(
        (a, b) => (a.installmentNumber || 0) - (b.installmentNumber || 0)
      );

      const lDisb = l.disbursedDate ? new Date(l.disbursedDate).getTime() : 0;
      if (lDisb > endTs && paidOnDate <= 0) continue;

      const outTotal = l.outstandingTotal || 0;
      const scheduledThisWeek = lInsts.find(i => {
        const d = new Date(i.dueDate).getTime();
        return d >= startTs && d <= endTs;
      });
      const regularWeekly = scheduledThisWeek
        ? (Number(scheduledThisWeek.expectedAmount) || Number(scheduledThisWeek.balanceAmount) || 0)
        : (lInsts.find(i => i.balanceAmount > 0)?.expectedAmount || lInsts[0]?.expectedAmount || 0);

      const isClosed = l.status === 'CLOSED' || l.status === 'SETTLED' || outTotal <= 0;
      const unpaidInsts = lInsts.filter(i => i.status !== 'PAID' && i.status !== 'DISCOUNT' && i.status !== 'WAIVED' && i.balanceAmount > 0);
      const lastInst = lInsts[lInsts.length - 1];
      const lastDueKey = lastInst?.dueDate ? toIstDateKeyStr(lastInst.dueDate) : '';
      const isLastInstCrossed = !isClosed && (l.status === 'CLOSED_OD' || Boolean(lastDueKey && dateKey > lastDueKey));
      const isBadDebt = l.status === 'BAD_DEBT' || lInsts.some((i: any) => i.status === 'BAD_DEBT');

      const scheduledOnRouteList = lInsts.filter((i: any) => {
        const d = new Date(i.dueDate).getTime();
        return d >= startTs && d <= endTs;
      });
      const routeAssignedExpected = scheduledOnRouteList.reduce(
        (sum: number, i: any) => sum + Math.max(0, Number(i.expectedAmount) || 0),
        0
      );
      const routeAssignedRemaining = scheduledOnRouteList.reduce((sum: number, i: any) => {
        const instExp = Math.max(0, Number(i.expectedAmount) || 0);
        const curPaid = Math.max(0, Number(i.paidAmount) || 0);
        const allocs = allocsByInstId?.get(String(i._id));
        let paidAsOfEnd = 0;
        if (allocs && allocs.length > 0) {
          const totalAlloc = allocs.reduce((s, a) => s + a.amount, 0);
          const allocAsOfEnd = allocs.reduce((s, a) => (a.paymentDate <= endTs ? s + a.amount : s), 0);
          const legacyPaid = Math.max(0, curPaid - totalAlloc);
          const legacyPaidAsOfEnd =
            legacyPaid > 0 && (!i.paidDate || new Date(i.paidDate).getTime() <= endTs) ? legacyPaid : 0;
          paidAsOfEnd = allocAsOfEnd + legacyPaidAsOfEnd;
        } else if (curPaid > 0 && (!i.paidDate || new Date(i.paidDate).getTime() <= endTs)) {
          paidAsOfEnd = curPaid;
        }
        return sum + Math.max(0, instExp - paidAsOfEnd);
      }, 0);

      const totalOverdueDue = Math.min(
        outTotal,
        unpaidInsts
          .filter((i: any) => new Date(i.dueDate).getTime() <= endTs)
          .reduce((sum: number, i: any) => sum + Math.max(0, Number(i.balanceAmount) || 0), 0)
      );

      let loanExpected = 0;
      let pendingAmt = 0;

      if (!isBadDebt) {
        if (isClosed) {
          // Match Collections: closed loan only counts scheduled due if payment occurred on this route date
          if (paidOnDate > 0) {
            loanExpected = routeAssignedExpected;
          }
          pendingAmt = 0;
        } else {
          const useOverdue = collectionMode === 'OVERDUE' || (collectionMode === 'ALL' && isLastInstCrossed);
          if (collectionMode === 'LIVE') {
            if (!isLastInstCrossed) {
              loanExpected = routeAssignedExpected;
              pendingAmt = Math.min(outTotal, routeAssignedRemaining);
            }
          } else if (collectionMode === 'OVERDUE') {
            if (isLastInstCrossed) {
              pendingAmt = totalOverdueDue;
              loanExpected = totalOverdueDue + paidOnDate;
            }
          } else if (useOverdue) {
            pendingAmt = totalOverdueDue;
            loanExpected = totalOverdueDue + paidOnDate;
          } else {
            loanExpected = routeAssignedExpected;
            pendingAmt = Math.min(outTotal, routeAssignedRemaining);
          }
        }
      }

      grpExp += loanExpected;
      grpRemaining += pendingAmt;

      if (pendingAmt > 0) {
        const overdueWeeks = unpaidInsts.filter((i: any) => new Date(i.dueDate).getTime() < startTs || i.status === 'OVERDUE').length;
        const targetInst = scheduledThisWeek || unpaidInsts[0];
        pendingItems.push({
          _id: `${String(l._id)}-${dateKey}`,
          loanId: l._id,
          loanNumber: l.loanNumber || '',
          customerId: l.customerId,
          groupId: {
            _id: grp._id,
            groupCode: grp.groupCode,
            name: grp.name,
            collectionDay: grp.collectionDay,
            staffName: grp.staffName
          },
          branchId: l.branchId || grp.branchId,
          collectorName: l.assignedStaffName || grp.staffName || 'Staff',
          installmentNumber: targetInst?.installmentNumber || null,
          dueDate: targetInst?.dueDate || startOfDay,
          expectedAmount: scheduledThisWeek?.expectedAmount || regularWeekly,
          paidAmount: paidOnDate,
          pendingAmount: pendingAmt,
          overdueWeeks,
          overdueType: isLastInstCrossed ? 'CLOSED_OD' : (overdueWeeks > 0 ? 'LIVE_OD' : null),
          outstandingTotal: outTotal
        });
      }
    }

    dayExp += grpExp;
    dayRouteColl += grpColl;
    dayShortfall += grpRemaining;
    dayBorrowers += grpLoans.length;

    const grpEff = grpExp > 0 ? Math.round((grpColl / grpExp) * 100) : (grpColl > 0 ? 100 : 0);
    groupList.push({
      groupId: grp._id,
      groupCode: grp.groupCode,
      groupName: grp.name,
      day: grp.collectionDay,
      dateKey,
      area: grp.area || '',
      collector: grp.staffName || '',
      branchName: grp.branchId?.name || '',
      borrowersCount: grpLoans.length,
      expected: grpExp,
      collected: grpColl,
      shortfall: grpRemaining,
      efficiency: grpEff,
      status: grpColl >= grpExp && grpExp > 0 ? 'TARGET ACHIEVED' : (grpColl > 0 ? 'PARTIAL' : (grpExp === 0 ? 'NO DUES' : 'PENDING'))
    });
  }

  const offRouteCollected = offRoutePayments.reduce((s, p) => s + (p.amount || 0), 0);
  return {
    expectedDue: dayExp,
    routeCollected: dayRouteColl,
    offRouteCollected,
    dayCollected: dayRouteColl + offRouteCollected,
    shortfall: dayShortfall,
    groupsCount: groups.length,
    borrowersCount: dayBorrowers,
    groupList,
    pendingItems
  };
}

function computeRangeInstallmentMetrics(
  loans: any[],
  installments: any[],
  paymentsInRange: any[],
  rangeStart: Date,
  rangeEnd: Date,
  rangeStartDateKey: string,
  rangeEndDateKey: string,
  collectionMode: 'LIVE' | 'OVERDUE' | 'ALL' = 'LIVE',
  allocsByInstId?: Map<string, Array<{ paymentDate: number; amount: number }>>,
  options?: { statusFilter?: string }
) {
  const startTs = rangeStart.getTime();
  const endTs = rangeEnd.getTime();

  const instsByLoan = new Map<string, any[]>();
  for (const inst of installments) {
    const k = String(inst.loanId);
    if (!instsByLoan.has(k)) instsByLoan.set(k, []);
    instsByLoan.get(k)!.push(inst);
  }

  const paidByLoan = new Map<string, number>();
  for (const p of paymentsInRange) {
    const k = String(p.loanId?._id || p.loanId);
    paidByLoan.set(k, (paidByLoan.get(k) || 0) + (p.amount || 0));
  }

  let expectedDue = 0;
  let shortfall = 0;
  const byDay = new Map<string, { expectedDue: number; shortfall: number }>();
  const addDay = (dk: string, exp: number, sf: number) => {
    if (!dk) return;
    const prev = byDay.get(dk) || { expectedDue: 0, shortfall: 0 };
    prev.expectedDue += exp;
    prev.shortfall += sf;
    byDay.set(dk, prev);
  };

  for (const l of loans) {
    const lIdStr = String(l._id);
    const lInsts = [...(instsByLoan.get(lIdStr) || [])].sort(
      (a, b) => (a.installmentNumber || 0) - (b.installmentNumber || 0)
    );
    const paidInRange = paidByLoan.get(lIdStr) || 0;
    const lDisb = l.disbursedDate ? new Date(l.disbursedDate).getTime() : 0;
    if (lDisb > endTs && paidInRange <= 0) continue;

    const isBadDebt = l.status === 'BAD_DEBT' || lInsts.some((i: any) => i.status === 'BAD_DEBT');
    if (isBadDebt && options?.statusFilter !== 'BAD_DEBT') continue;

    const outTotal = l.outstandingTotal || 0;
    const isClosed = l.status === 'CLOSED' || l.status === 'SETTLED' || outTotal <= 0;
    const lastInst = lInsts[lInsts.length - 1];
    const lastDueKey = lastInst?.dueDate ? toIstDateKeyStr(lastInst.dueDate) : '';
    const isLastInstCrossed = !isClosed && (l.status === 'CLOSED_OD' || Boolean(lastDueKey && rangeStartDateKey > lastDueKey));

    let loanExpected = 0;
    let loanShortfall = 0;

    if (isClosed) {
      for (const inst of lInsts) {
        const dueMs = inst.dueDate ? new Date(inst.dueDate).getTime() : 0;
        if (dueMs < startTs || dueMs > endTs) continue;
        const curPaid = Math.max(0, Number(inst.paidAmount) || 0);
        const rawExp = Math.max(0, Number(inst.expectedAmount) || 0);
        const instExp = (inst.status === 'WAIVED' || inst.status === 'DISCOUNT') ? Math.min(rawExp, curPaid) : rawExp;
        const allocs = allocsByInstId?.get(String(inst._id));
        let paidDuringRange = 0;
        if (allocs && allocs.length > 0) {
          const totalAlloc = allocs.reduce((s, a) => s + a.amount, 0);
          const allocInRange = allocs.reduce((s, a) => (a.paymentDate >= startTs && a.paymentDate <= endTs ? s + a.amount : s), 0);
          const legacyPaid = Math.max(0, curPaid - totalAlloc);
          const paidDateMs = inst.paidDate ? new Date(inst.paidDate).getTime() : 0;
          const legacyInRange = (legacyPaid > 0 && paidDateMs >= startTs && paidDateMs <= endTs) ? legacyPaid : 0;
          paidDuringRange = allocInRange + legacyInRange;
        } else if (curPaid > 0 && inst.paidDate) {
          const paidDateMs = new Date(inst.paidDate).getTime();
          if (paidDateMs >= startTs && paidDateMs <= endTs) paidDuringRange = curPaid;
        }
        if (paidDuringRange > 0) {
          loanExpected += instExp;
          addDay(getUtcDayBounds(inst.dueDate).dateKey, instExp, 0);
        }
      }
    } else if (isLastInstCrossed) {
      if (collectionMode === 'OVERDUE' || collectionMode === 'ALL') {
        const unpaidInsts = lInsts.filter((i: any) => i.status !== 'PAID' && i.status !== 'DISCOUNT' && i.status !== 'WAIVED' && i.balanceAmount > 0);
        const totalOverdueDue = Math.min(
          outTotal,
          unpaidInsts
            .filter((i: any) => new Date(i.dueDate).getTime() <= endTs)
            .reduce((sum: number, i: any) => sum + Math.max(0, Number(i.balanceAmount) || 0), 0)
        );
        loanShortfall = totalOverdueDue;
        loanExpected = totalOverdueDue + paidInRange;
        addDay(rangeEndDateKey, loanExpected, loanShortfall);
      }
    } else if (collectionMode === 'LIVE' || collectionMode === 'ALL') {
      const perDayForLoan: Array<{ dk: string; exp: number; sf: number }> = [];
      let rawLoanSf = 0;
      for (const inst of lInsts) {
        const dueMs = inst.dueDate ? new Date(inst.dueDate).getTime() : 0;
        if (dueMs < startTs || dueMs > endTs) continue;
        const curPaid = Math.max(0, Number(inst.paidAmount) || 0);
        const rawExp = Math.max(0, Number(inst.expectedAmount) || 0);
        const instExp = (inst.status === 'WAIVED' || inst.status === 'DISCOUNT') ? Math.min(rawExp, curPaid) : rawExp;
        const allocs = allocsByInstId?.get(String(inst._id));
        let paidAsOfEnd = 0;
        if (allocs && allocs.length > 0) {
          const totalAlloc = allocs.reduce((s, a) => s + a.amount, 0);
          const allocAsOfEnd = allocs.reduce((s, a) => (a.paymentDate <= endTs ? s + a.amount : s), 0);
          const legacyPaid = Math.max(0, curPaid - totalAlloc);
          const legacyPaidAsOfEnd =
            legacyPaid > 0 && (!inst.paidDate || new Date(inst.paidDate).getTime() <= endTs) ? legacyPaid : 0;
          paidAsOfEnd = allocAsOfEnd + legacyPaidAsOfEnd;
        } else if (curPaid > 0 && (!inst.paidDate || new Date(inst.paidDate).getTime() <= endTs)) {
          paidAsOfEnd = curPaid;
        }
        const rem = Math.max(0, instExp - paidAsOfEnd);
        loanExpected += instExp;
        rawLoanSf += rem;
        perDayForLoan.push({ dk: getUtcDayBounds(inst.dueDate).dateKey, exp: instExp, sf: rem });
      }
      loanShortfall = Math.min(outTotal, rawLoanSf);
      let remCap = loanShortfall;
      for (const dItem of perDayForLoan) {
        const cappedSf = Math.min(dItem.sf, remCap);
        remCap = Math.max(0, remCap - cappedSf);
        addDay(dItem.dk, dItem.exp, cappedSf);
      }
    }

    expectedDue += loanExpected;
    shortfall += loanShortfall;
  }

  return { expectedDue, shortfall, byDay };
}

async function fetchAndComputeRangeInstallmentMetrics(params: {
  baseQuery: any;
  staffCriteria: any;
  statusFilter: string;
  paymentsInRange: any[];
  rangeStart: Date;
  rangeEnd: Date;
  rangeStartDateKey: string;
  rangeEndDateKey: string;
  collectionMode: 'LIVE' | 'OVERDUE' | 'ALL';
}) {
  const {
    baseQuery,
    staffCriteria,
    statusFilter,
    paymentsInRange,
    rangeStart,
    rangeEnd,
    rangeStartDateKey,
    rangeEndDateKey,
    collectionMode
  } = params;

  const paidLoanIds = Array.from(
    new Set(paymentsInRange.map(p => p.loanId).filter(Boolean).map((id: any) => String(id)))
  );
  const instPaidLoanIds = await Installment.distinct('loanId', {
    ...baseQuery,
    dueDate: { $gte: rangeStart, $lte: rangeEnd },
    paidDate: { $gte: rangeStart, $lte: rangeEnd }
  });
  const extraLoanIds = Array.from(new Set([...paidLoanIds, ...instPaidLoanIds.map((id: any) => String(id))]));

  const candidateLoans = await Loan.find({
    ...baseQuery,
    $and: [
      {
        $or: [
          { status: { $in: ['ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD', ...(statusFilter === 'BAD_DEBT' ? ['BAD_DEBT'] : [])] } },
          ...(extraLoanIds.length > 0 ? [{ _id: { $in: extraLoanIds } }] : []),
          { closedDate: { $gte: rangeStart } }
        ]
      },
      {
        $or: [
          { disbursedDate: { $lte: rangeEnd } },
          { disbursedDate: null }
        ]
      }
    ]
  })
    .select('_id status assignedStaffId assignedStaffName groupId outstandingTotal disbursedDate')
    .lean();

  const relevantLoans = candidateLoans.filter((l: any) => matchesLoanCriteria(l, staffCriteria, statusFilter));
  const relevantLoanIds = relevantLoans.map((l: any) => l._id);

  const [rangeInstallments, rangeLoanPays] = relevantLoanIds.length > 0
    ? await Promise.all([
        Installment.find({
          loanId: { $in: relevantLoanIds },
          status: { $nin: ['WAIVED', 'DISCOUNT'] }
        })
          .select('_id loanId installmentNumber dueDate paidDate expectedAmount paidAmount balanceAmount status')
          .lean(),
        Payment.find({ loanId: { $in: relevantLoanIds }, isReversed: false })
          .select('paymentDate allocations')
          .lean()
      ])
    : [[], []];

  const allocsByInstId = new Map<string, Array<{ paymentDate: number; amount: number }>>();
  for (const p of rangeLoanPays as any[]) {
    const payMs = p.paymentDate ? new Date(p.paymentDate).getTime() : 0;
    for (const alloc of p.allocations || []) {
      if (!alloc?.installmentId) continue;
      const ik = String(alloc.installmentId);
      if (!allocsByInstId.has(ik)) allocsByInstId.set(ik, []);
      allocsByInstId.get(ik)!.push({ paymentDate: payMs, amount: Number(alloc.amount || 0) });
    }
  }

  return computeRangeInstallmentMetrics(
    relevantLoans,
    rangeInstallments,
    paymentsInRange,
    rangeStart,
    rangeEnd,
    rangeStartDateKey,
    rangeEndDateKey,
    collectionMode,
    allocsByInstId,
    { statusFilter }
  );
}

async function resolveReportBranchLabel(branchId?: string): Promise<string> {
  if (!branchId || branchId === 'ALL') return 'All Branches (Consolidated)';
  const b = await withPrimary(() =>
    Branch.findById(branchId).select('name code').lean()
  ).catch(() => null);
  return b ? `${(b as any).name}${(b as any).code ? ` (${(b as any).code})` : ''}` : String(branchId);
}

function buildPaymentExportRows(payments: any[]) {
  const rows: Array<Record<string, any>> = payments.map((p: any, idx: number) => {
    const groupDay = String(p.groupId?.collectionDay || '').toUpperCase();
    const payDay = p.paymentDate ? DAY_NAMES_UTC[new Date(p.paymentDate).getUTCDay()] : '';
    const isOffRoute =
      typeof p.isOffRoute === 'boolean'
        ? p.isOffRoute
        : Boolean(groupDay && groupDay !== 'MONTHLY' && payDay && groupDay !== payDay);

    const directTag = (p.directToOfficeCa || p.isDirectOfficeCa)
      ? `Direct Office CA${p.referenceNo ? ` (${p.referenceNo})` : ''}`
      : (p.referenceNo ? `Ref: ${p.referenceNo}` : '');

    const tags = [
      directTag,
      isOffRoute ? 'Off-Route' : '',
      (p.isCarriedOverFromPrevDay || p.isCarriedOver || p.carriedFromPrevDay) ? 'Prev Day Carryover' : ''
    ]
      .filter(Boolean)
      .join(' • ');
    return {
      'S.No': idx + 1,
      'Date': formatIstDmy(p.paymentDate) !== '-' ? formatIstDmy(p.paymentDate) : formatUtcDmy(p.paymentDate),
      'Collected Time (IST)': formatIstTime(p.createdAt || p.paymentDate),
      'Receipt #': p.receiptNumber || '',
      'Loan Account': formatShortLoanNumber(p.loanNumber || p.loanId?.loanNumber || '') || '-',
      'Branch': p.branchId?.name || '',
      'Group': p.groupId ? (p.groupId.name || '') : '',
      'Day': p.groupId?.collectionDay || '',
      'Borrower': p.customerId?.name || '',
      'Phone': p.customerId?.phone || '',
      'Amount Collected (₹)': p.amount || 0,
      'Payment Mode': p.paymentMethod || 'CASH',
      'Collector': p.collectorId?.name || p.collectorName || 'Staff',
      'Tags / Direct CA': tags || '-',
      'Remarks': p.remarks || ''
    };
  });

  if (rows.length > 0) {
    const totAmt = payments.reduce((s, p) => s + (Number(p.amount) || 0), 0);
    const cashAmt = payments
      .filter((p) => String(p.paymentMethod || 'CASH').toUpperCase() === 'CASH')
      .reduce((s, p) => s + (Number(p.amount) || 0), 0);
    const digAmt = totAmt - cashAmt;
    rows.push({
      'S.No': '',
      'Date': 'TOTAL',
      'Collected Time (IST)': '',
      'Receipt #': `${payments.length} Receipts`,
      'Loan Account': '',
      'Branch': '',
      'Group': '',
      'Day': '',
      'Borrower': '',
      'Phone': '',
      'Amount Collected (₹)': totAmt,
      'Payment Mode': `Cash: ₹${cashAmt.toLocaleString('en-IN')} | Digital: ₹${digAmt.toLocaleString('en-IN')}`,
      'Collector': '',
      'Tags / Direct CA': '',
      'Remarks': ''
    });
  }
  return rows;
}

function buildPendingCollectionsExportRows(pendingItems: any[]) {
  const rows: Array<Record<string, any>> = pendingItems.map((item: any, idx: number) => ({
    'S.No': idx + 1,
    'Branch': item.branchId?.name || '',
    'Group': item.groupId?.name || '',
    'Route Day': item.groupId?.collectionDay || '',
    'Loan Account': formatShortLoanNumber(item.loanNumber || '') || '-',
    'Borrower': item.customerId?.name || '',
    'Phone': item.customerId?.phone || '',
    'Installment #': item.installmentNumber ? `W${item.installmentNumber}` : '-',
    'Due Date': formatUtcDmy(item.dueDate),
    'Expected (₹)': Number(item.expectedAmount || 0),
    'Paid Today (₹)': Number(item.paidAmount || 0),
    'Pending Due (₹)': Number(item.pendingAmount || 0),
    'Overdue Weeks': Number(item.overdueWeeks || 0),
    'Status': item.overdueType === 'CLOSED_OD' ? 'CLOSED OD' : (item.overdueType === 'LIVE_OD' ? 'LIVE OD' : 'PENDING'),
    'Collector': item.collectorName || item.groupId?.staffName || 'Staff'
  }));

  if (rows.length > 0) {
    rows.push({
      'S.No': '',
      'Branch': 'TOTAL',
      'Group': `${pendingItems.length} Borrowers`,
      'Route Day': '',
      'Loan Account': '',
      'Borrower': '',
      'Phone': '',
      'Installment #': '',
      'Due Date': '',
      'Expected (₹)': pendingItems.reduce((s, i) => s + Number(i.expectedAmount || 0), 0),
      'Paid Today (₹)': pendingItems.reduce((s, i) => s + Number(i.paidAmount || 0), 0),
      'Pending Due (₹)': pendingItems.reduce((s, i) => s + Number(i.pendingAmount || 0), 0),
      'Overdue Weeks': '',
      'Status': '',
      'Collector': ''
    });
  }
  return rows;
}

function formatExportLoanStatus(status?: string | null): string {
  const s = String(status || '').trim().toUpperCase();
  if (s === 'LIVE_OD') return 'PENDING';
  if (s === 'CLOSED_OD') return 'OVERDUE';
  if (s === 'BAD_DEBT') return 'BAD DEBTS';
  if (s === 'PENDING_VERIFICATION') return 'PENDING VERIFICATION';
  return s || 'ACTIVE';
}

function appendSimpleExcelSheet(
  wb: ExcelJS.Workbook,
  sheetName: string,
  rows: Array<Record<string, any>>,
  currencyKeys?: Set<string>
) {
  const ws = wb.addWorksheet(sheetName, { views: [{ showGridLines: true }] });
  if (!rows || rows.length === 0) return;

  const keys = Object.keys(rows[0]);
  const headerRow = ws.addRow(keys);
  headerRow.height = 24;
  headerRow.eachCell((cell) => {
    cell.font = { bold: true, size: 10, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF251B14' } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFD6D3D1' } },
      bottom: { style: 'thin', color: { argb: 'FFD6D3D1' } },
      left: { style: 'thin', color: { argb: 'FFD6D3D1' } },
      right: { style: 'thin', color: { argb: 'FFD6D3D1' } }
    };
  });

  const colMaxLen = keys.map((k) => k.length);
  rows.forEach((rowObj, rIdx) => {
    const vals = keys.map((k) => rowObj[k] ?? '');
    const r = ws.addRow(vals);
    const labelStr = String(vals[0] ?? '').toUpperCase();
    const isTotalRow =
      rIdx === rows.length - 1 &&
      (labelStr.startsWith('TOTAL') || String(vals[1] ?? '').toUpperCase().startsWith('TOTAL'));

    vals.forEach((v, cIdx) => {
      const k = keys[cIdx];
      const cell = r.getCell(cIdx + 1);
      const strLen = String(v ?? '').length;
      if (strLen > colMaxLen[cIdx]) colMaxLen[cIdx] = Math.min(48, strLen);

      const isCurrencyCol =
        currencyKeys?.has(k) ||
        k.includes('(₹)') ||
        (keys.length === 2 &&
          typeof v === 'number' &&
          !/Count|Receipts|Loans Given|Groups|Borrowers/i.test(String(vals[0] || '')));

      if (typeof v === 'number' && isCurrencyCol) {
        cell.numFmt = '₹#,##0';
      }
      cell.font = { bold: isTotalRow, size: 10, color: { argb: 'FF1C1917' } };
      if (isTotalRow) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
      }
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE7E5E4' } },
        bottom: { style: 'thin', color: { argb: 'FFE7E5E4' } },
        left: { style: 'thin', color: { argb: 'FFE7E5E4' } },
        right: { style: 'thin', color: { argb: 'FFE7E5E4' } }
      };
    });
  });

  ws.columns = colMaxLen.map((len) => ({ width: Math.max(12, Math.min(50, len + 4)) }));
}

function appendGroupedDisbursementsSheet(
  wb: ExcelJS.Workbook,
  disbursements: any[],
  emptyText: string
) {
  const ws = wb.addWorksheet('Disbursements', {
    views: [{ showGridLines: true }],
    properties: { outlineLevelRow: 1 }
  });

  if (!disbursements || disbursements.length === 0) {
    ws.addRow([emptyText]);
    ws.getColumn(1).width = 40;
    return;
  }

  const groupMap = new Map<
    string,
    {
      groupName: string;
      groupCode: string | number;
      collectionDay: string;
      staffName: string;
      branchName: string;
      firstDate: string;
      lastDate: string;
      minTs: number;
      maxTs: number;
      principal: number;
      interest: number;
      docCharges: number;
      savings: number;
      totalPayable: number;
      members: any[];
    }
  >();

  for (const d of disbursements) {
    const bId = String(d.branchId?._id || d.branchId || 'BR');
    const gId = d.groupId?._id ? String(d.groupId._id) : '';
    const gName = d.groupId?.name || 'Ungrouped / Individual';
    const key = `${bId}::${gId || gName}`;
    const dTs = d.disbursedDate ? new Date(d.disbursedDate).getTime() : 0;
    let grp = groupMap.get(key);
    if (!grp) {
      grp = {
        groupName: gName,
        groupCode: d.groupId?.groupCode ?? '',
        collectionDay: d.groupId?.collectionDay || '',
        staffName: d.groupId?.staffName || d.assignedStaffName || '-',
        branchName: d.branchId?.name || '',
        firstDate: formatUtcDmy(d.disbursedDate),
        lastDate: formatUtcDmy(d.disbursedDate),
        minTs: dTs || Number.MAX_SAFE_INTEGER,
        maxTs: dTs || 0,
        principal: 0,
        interest: 0,
        docCharges: 0,
        savings: 0,
        totalPayable: 0,
        members: []
      };
      groupMap.set(key, grp);
    }
    grp.members.push(d);
    grp.principal += Number(d.principal || 0);
    grp.interest += Number(d.interestAmount || 0);
    grp.docCharges += Number(d.docCharges || 0);
    grp.savings += Number(d.savingsAmount || 0);
    grp.totalPayable += Number(d.totalPayable || 0);
    if (dTs > 0) {
      if (dTs < grp.minTs) {
        grp.minTs = dTs;
        grp.firstDate = formatUtcDmy(d.disbursedDate);
      }
      if (dTs > grp.maxTs) {
        grp.maxTs = dTs;
        grp.lastDate = formatUtcDmy(d.disbursedDate);
      }
    }
  }

  const groups = Array.from(groupMap.values());
  const grandPrin = groups.reduce((s, g) => s + g.principal, 0);
  const grandInt = groups.reduce((s, g) => s + g.interest, 0);
  const grandDoc = groups.reduce((s, g) => s + g.docCharges, 0);
  const grandSav = groups.reduce((s, g) => s + g.savings, 0);
  const grandPayable = groups.reduce((s, g) => s + g.totalPayable, 0);

  const titleRow = ws.addRow([
    `LOANS DISBURSED REGISTER — GROUP SUMMARY & MEMBER DETAILS (${groups.length} ${groups.length === 1 ? 'Group' : 'Groups'} • ${disbursements.length} ${disbursements.length === 1 ? 'Loan' : 'Loans'})`
  ]);
  ws.mergeCells(1, 1, 1, 12);
  titleRow.height = 26;
  const titleCell = ws.getCell(1, 1);
  titleCell.font = { bold: true, size: 12, color: { argb: 'FFFBBF24' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF251B14' } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'center' };

  const headers = [
    'Grp / Loan Account',
    'Date',
    'Branch',
    'Group / Member Name',
    'Staff / Customer Phone',
    'Members / Tenure',
    'Principal (₹)',
    'Interest (₹)',
    'Doc Charges (₹)',
    'Savings (₹)',
    'Total Payable (₹)',
    'Status'
  ];
  const hdrRow = ws.addRow(headers);
  hdrRow.height = 24;
  hdrRow.eachCell((cell) => {
    cell.font = { bold: true, size: 10, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF34271E' } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFD6D3D1' } },
      bottom: { style: 'thin', color: { argb: 'FFD6D3D1' } },
      left: { style: 'thin', color: { argb: 'FFD6D3D1' } },
      right: { style: 'thin', color: { argb: 'FFD6D3D1' } }
    };
  });

  const borderCell: Partial<ExcelJS.Borders> = {
    top: { style: 'thin', color: { argb: 'FFD6D3D1' } },
    bottom: { style: 'thin', color: { argb: 'FFD6D3D1' } },
    left: { style: 'thin', color: { argb: 'FFD6D3D1' } },
    right: { style: 'thin', color: { argb: 'FFD6D3D1' } }
  };

  groups.forEach((g, gIdx) => {
    g.members.sort((a: any, b: any) =>
      String(a.customerId?.name || '').localeCompare(String(b.customerId?.name || ''))
    );
    const dateRangeStr = g.firstDate === g.lastDate ? g.firstDate : `${g.firstDate} – ${g.lastDate}`;
    const groupLabel = `${g.groupName}${g.collectionDay ? ` • ${g.collectionDay}` : ''}`;

    const grpRow = ws.addRow([
      `GRP ${gIdx + 1}`,
      dateRangeStr,
      g.branchName,
      groupLabel,
      `Staff: ${g.staffName}`,
      `${g.members.length} ${g.members.length === 1 ? 'Member' : 'Members'}`,
      g.principal,
      g.interest,
      g.docCharges,
      g.savings,
      g.totalPayable,
      'GROUP TOTAL'
    ]);
    grpRow.height = 22;
    for (let c = 1; c <= 12; c++) {
      const cell = grpRow.getCell(c);
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
      cell.font = { bold: true, size: 10, color: { argb: 'FF78350F' } };
      cell.border = borderCell;
      if (c >= 7 && c <= 11) cell.numFmt = '₹#,##0';
    }
    grpRow.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
    grpRow.getCell(6).alignment = { horizontal: 'center', vertical: 'middle' };
    grpRow.getCell(12).alignment = { horizontal: 'center', vertical: 'middle' };

    g.members.forEach((d: any) => {
      const isMon =
        String(d.repaymentFrequency || '').toUpperCase() === 'MONTHLY' ||
        String(d.collectionDay || d.groupId?.collectionDay || '').toUpperCase() === 'MONTHLY';
      const tenureNum = d.tenureWeeks || d.tenure || 0;
      const tenureStr = `${tenureNum} ${isMon ? (tenureNum === 1 ? 'Month' : 'Months') : (tenureNum === 1 ? 'Week' : 'Weeks')}`;

      const memRow = ws.addRow([
        `   ↳ ${formatShortLoanNumber(d.loanNumber)}`,
        formatUtcDmy(d.disbursedDate),
        d.branchId?.name || g.branchName || '',
        `   ${d.customerId?.name || '-'}`,
        d.customerId?.phone || '-',
        tenureStr,
        Number(d.principal || 0),
        Number(d.interestAmount || 0),
        Number(d.docCharges || 0),
        Number(d.savingsAmount || 0),
        Number(d.totalPayable || 0),
        formatExportLoanStatus(d.status)
      ]);
      memRow.outlineLevel = 1;
      memRow.height = 19;
      for (let c = 1; c <= 12; c++) {
        const cell = memRow.getCell(c);
        cell.font = { size: 9.5, color: { argb: 'FF292524' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFDF9' } };
        cell.border = borderCell;
        if (c >= 7 && c <= 11) cell.numFmt = '₹#,##0';
      }
      memRow.getCell(12).alignment = { horizontal: 'center', vertical: 'middle' };
    });
  });

  const totRow = ws.addRow([
    'TOTAL',
    '',
    '',
    `${groups.length} ${groups.length === 1 ? 'Group' : 'Groups'}`,
    '',
    `${disbursements.length} ${disbursements.length === 1 ? 'Loan' : 'Loans'}`,
    grandPrin,
    grandInt,
    grandDoc,
    grandSav,
    grandPayable,
    ''
  ]);
  totRow.height = 24;
  for (let c = 1; c <= 12; c++) {
    const cell = totRow.getCell(c);
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFDE68A' } };
    cell.font = { bold: true, size: 10.5, color: { argb: 'FF251B14' } };
    cell.border = borderCell;
    if (c >= 7 && c <= 11) cell.numFmt = '₹#,##0';
  }
  totRow.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
  totRow.getCell(6).alignment = { horizontal: 'center', vertical: 'middle' };

  ws.columns = [
    { width: 22 },
    { width: 14 },
    { width: 18 },
    { width: 32 },
    { width: 24 },
    { width: 16 },
    { width: 16 },
    { width: 14 },
    { width: 15 },
    { width: 14 },
    { width: 17 },
    { width: 15 }
  ];
}

function buildExpenseExportRows(expenses: any[]) {
  const rows: Array<Record<string, any>> = expenses.map((e: any, idx: number) => ({
    'S.No': idx + 1,
    'Date': formatUtcDmy(e.expenseDate),
    'Voucher #': e.voucherNumber || '-',
    'DR / CR': e.voucherType || 'DR',
    'Category': e.category || '',
    'Branch': e.branchId?.name || '',
    'Amount (₹)': e.amount || 0,
    'Paid Via': e.paymentMethod || 'CASH',
    'Staff': e.staffName || '',
    'Status': e.status || 'APPROVED',
    'Description': e.description || '',
    'Bill Ref': e.billRef || ''
  }));

  if (rows.length > 0) {
    rows.push({
      'S.No': '',
      'Date': 'TOTAL',
      'Voucher #': `${expenses.length} Vouchers`,
      'DR / CR': '',
      'Category': '',
      'Branch': '',
      'Amount (₹)': expenses.reduce((s, e) => s + Number(e.amount || 0), 0),
      'Paid Via': '',
      'Staff': '',
      'Status': '',
      'Description': '',
      'Bill Ref': ''
    });
  }
  return rows;
}

export interface ReportFilter {
  branchId?: string;
  allowedBranchIds?: string[];
  startDate?: string | Date;
  endDate?: string | Date;
  date?: string | Date;
  groupId?: string;
  collectionDay?: string;
  year?: number;
  month?: number;
  staffId?: string;
  status?: string;
  mode?: 'LIVE' | 'OVERDUE' | 'ALL';
  search?: string;
  dayFilter?: string;
  expenseCategory?: string;
  expenseSearch?: string;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
}

async function getCollectorUserMap(): Promise<Map<string, { _id: any; name: string; role: string }>> {
  const users = await withPrimary(() => User.find({}).select('_id name username role').lean()).catch(() => []);
  const map = new Map<string, { _id: any; name: string; role: string }>();
  for (const u of users as any[]) {
    map.set(String(u._id), { _id: u._id, name: u.name || u.username || 'Staff', role: u.role || '' });
  }
  return map;
}

function enrichPaymentCollectors(payments: any[], userMap: Map<string, { _id: any; name: string; role: string }>): any[] {
  return payments.map((p: any) => {
    const rawColId = p.collectorId?._id || p.collectorId;
    const u = rawColId ? userMap.get(String(rawColId)) : undefined;
    const assignedStaff = (p.loanId as any)?.assignedStaffName || (p.groupId as any)?.staffName || '';
    const existingName = typeof p.collectorId === 'object' ? p.collectorId?.name : '';
    const resolvedName = existingName || u?.name || assignedStaff || 'Staff';
    return {
      ...p,
      collectorName: resolvedName,
      collectorId: rawColId ? { _id: rawColId, name: resolvedName } : { name: resolvedName }
    };
  });
}

interface StaffCriteria {
  staffId: string;
  staffGroupIds: Set<string>;
  nameSet: Set<string>;
}

async function resolveStaffCriteria(staffId?: string): Promise<StaffCriteria | null> {
  if (!staffId || staffId === 'ALL') return null;
  const [user, staffGroups] = await Promise.all([
    withPrimary(() => User.findById(staffId).select('_id name username').lean()).catch(() => null),
    Group.find({ staffId }).select('_id').lean().catch(() => [])
  ]);
  const nameSet = new Set(
    [user?.name, user?.username].filter(Boolean).map((s: any) => String(s).trim().toLowerCase())
  );
  return {
    staffId: String(staffId),
    staffGroupIds: new Set((staffGroups as any[]).map((g) => String(g._id))),
    nameSet
  };
}

function matchesLoanCriteria(loan: any, staff: StaffCriteria | null, statusFilter?: string): boolean {
  if (statusFilter && statusFilter !== 'ALL' && loan?.status !== statusFilter) return false;
  if (!staff) return true;
  const assignedId = String(loan?.assignedStaffId?._id || loan?.assignedStaffId || '');
  if (assignedId && assignedId === staff.staffId) return true;
  const gId = String(loan?.groupId?._id || loan?.groupId || '');
  if (gId && staff.staffGroupIds.has(gId)) return true;
  const assignedName = String(loan?.assignedStaffName || loan?.groupId?.staffName || '').trim().toLowerCase();
  if (assignedName && staff.nameSet.has(assignedName)) return true;
  return false;
}

function matchesPaymentCriteria(
  p: any,
  staff: StaffCriteria | null,
  statusFilter?: string
): boolean {
  const loanObj = p.loanId && typeof p.loanId === 'object' ? p.loanId : null;
  if (statusFilter && statusFilter !== 'ALL') {
    if (!loanObj || loanObj.status !== statusFilter) return false;
  }
  if (!staff) return true;
  const collectorId = String(p.collectorId?._id || p.collectorId || '');
  if (collectorId) return collectorId === staff.staffId;
  if (loanObj && matchesLoanCriteria(loanObj, staff, 'ALL')) return true;
  return false;
}

function matchesExpenseCriteria(e: any, staff: StaffCriteria | null): boolean {
  if (!staff) return true;
  const eStaffId = String(e.staffId?._id || e.staffId || '');
  if (eStaffId && eStaffId === staff.staffId) return true;
  const eStaffName = String(e.staffName || '').trim().toLowerCase();
  return Boolean(eStaffName && staff.nameSet.has(eStaffName));
}

function formatUtcDmy(d?: Date | string | null): string {
  if (!d) return '-';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return '-';
  return `${String(dt.getUTCDate()).padStart(2, '0')}/${String(dt.getUTCMonth() + 1).padStart(2, '0')}/${dt.getUTCFullYear()}`;
}

function waterfallSplit(amt: number, capP: number, capI: number, capS: number) {
  let p = Math.min(amt, Math.max(0, capP));
  let rem = amt - p;
  const i = Math.min(rem, Math.max(0, capI));
  rem -= i;
  const s = Math.min(rem, Math.max(0, capS));
  rem -= s;
  if (rem > 0) p += rem;
  return { p, i, s };
}

function categorizeExpenseBucket(category?: string, travelKM?: number): 'salaries' | 'rent' | 'fuel' | 'general' {
  const c = (category || '').toLowerCase();
  if (
    c.includes('salary') ||
    c.includes('salaries') ||
    c.includes('incentive') ||
    c.includes('wages') ||
    c.includes('allowance') ||
    c.includes('bonus')
  ) {
    return 'salaries';
  }
  if (c.includes('rent') || c.includes('electricity') || c.includes('utility') || c.includes('utilities')) {
    return 'rent';
  }
  if (c.includes('fuel') || c.includes('petrol') || c.includes('diesel') || c.includes('travel') || (travelKM && travelKM > 0)) {
    return 'fuel';
  }
  return 'general';
}

function toExcelCol(colNum: number): string {
  let n = colNum;
  let col = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    col = String.fromCharCode(65 + rem) + col;
    n = Math.floor((n - 1) / 26);
  }
  return col;
}

function filterAndSortPnlRows(rows: any[], filter: ReportFilter): any[] {
  let res = [...(rows || [])];
  const dayFilter = String(filter.dayFilter || '').trim().toUpperCase();
  if (dayFilter && dayFilter !== 'ALL') {
    res = res.filter((r) => String(r.collectionDay || '').toUpperCase() === dayFilter);
  }
  const searchQ = String(filter.search || '').trim().toLowerCase();
  if (searchQ) {
    res = res.filter((r) =>
      [
        r.customerName,
        r.groupName,
        r.staffName,
        r.branchName,
        r.loanNo,
        formatShortLoanNumber(r.loanNo || ''),
        r.groupCode !== undefined && r.groupCode !== null ? String(r.groupCode) : ''
      ]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(searchQ))
    );
  }
  if (filter.sortBy) {
    const dir = filter.sortDir === 'desc' ? -1 : 1;
    const key = filter.sortBy;
    res.sort((a, b) => {
      const av = a[key];
      const bv = b[key];
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir;
      if (key === 'loanDate') {
        const parseD = (s: string) => {
          const m = String(s || '').match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
          return m ? Date.UTC(+m[3], +m[2] - 1, +m[1]) : 0;
        };
        return (parseD(av) - parseD(bv)) * dir;
      }
      return String(av ?? '').localeCompare(String(bv ?? '')) * dir;
    });
  }
  return res;
}

function filterPnlExpenseRows(rows: any[], filter: ReportFilter): any[] {
  let res = [...(rows || [])];
  const catFilter = String(filter.expenseCategory || '').trim().toLowerCase();
  if (catFilter && catFilter !== 'all') {
    const buckets = new Set(['fuel', 'rent', 'salaries', 'general']);
    res = res.filter((e) => {
      const part = String(e.particulars || '').toLowerCase();
      return buckets.has(catFilter)
        ? String(e.bucket || '').toLowerCase() === catFilter || part.includes(catFilter)
        : part === catFilter || part.includes(catFilter);
    });
  }
  const q = String(filter.expenseSearch || '').trim().toLowerCase();
  if (q) {
    res = res.filter((e) =>
      [e.particulars, e.remarks, e.staffName, e.voucherNumber, e.branchName, e.paymentMethod]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q))
    );
  }
  return res;
}

function appendPnlExpensesExcelSheet(
  wb: ExcelJS.Workbook,
  expenseRows: any[],
  periodLabel: string,
  branchName: string
) {
  const ws = wb.addWorksheet('Expenses', { views: [{ showGridLines: true }] });
  const headers = [
    'S.NO',
    'DATE',
    'VOUCHER #',
    'DR / CR',
    'BRANCH',
    'PARTICULARS',
    'STAFF / METHOD',
    'STATUS',
    'AMT (₹)',
    'REMARKS'
  ];

  const titleRow = ws.addRow([
    `EXPENSES ${periodLabel} - ${(branchName || 'ALL BRANCHES').toUpperCase()} (${expenseRows.length} ${expenseRows.length === 1 ? 'Voucher' : 'Vouchers'})`
  ]);
  ws.mergeCells(1, 1, 1, headers.length);
  titleRow.height = 24;
  const tc = ws.getCell(1, 1);
  tc.font = { bold: true, size: 11, color: { argb: 'FFFBBF24' } };
  tc.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF251B14' } };
  tc.alignment = { vertical: 'middle', horizontal: 'center' };

  const hdrRow = ws.addRow(headers);
  hdrRow.height = 22;
  const thinBorder: Partial<ExcelJS.Borders> = {
    top: { style: 'thin', color: { argb: 'FFD6D3D1' } },
    bottom: { style: 'thin', color: { argb: 'FFD6D3D1' } },
    left: { style: 'thin', color: { argb: 'FFD6D3D1' } },
    right: { style: 'thin', color: { argb: 'FFD6D3D1' } }
  };
  hdrRow.eachCell((cell) => {
    cell.font = { bold: true, size: 10, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF34271E' } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = thinBorder;
  });

  let totExp = 0;
  expenseRows.forEach((e: any, idx: number) => {
    const staffMethod = [e.staffName, e.paymentMethod || 'CASH'].filter(Boolean).join(' • ');
    const amt = Number(e.amount || 0);
    totExp += amt;
    const row = ws.addRow([
      idx + 1,
      e.date,
      e.voucherNumber || '-',
      e.voucherType || 'DR',
      e.branchName || '',
      e.particulars || '',
      staffMethod || 'CASH',
      e.status || 'APPROVED',
      amt,
      e.remarks || ''
    ]);
    row.height = 19;
    row.eachCell({ includeEmpty: true }, (cell, cIdx) => {
      cell.font = { size: 9.5, color: { argb: 'FF1C1917' } };
      cell.border = thinBorder;
      if (cIdx === 9) cell.numFmt = '₹#,##0';
    });
  });

  const totRow = ws.addRow([
    '',
    'TOTAL',
    `${expenseRows.length} Vouchers`,
    '',
    '',
    '',
    '',
    '',
    expenseRows.length > 0 ? { formula: `SUM(I3:I${expenseRows.length + 2})`, result: totExp } : 0,
    ''
  ]);
  totRow.height = 22;
  for (let c = 1; c <= headers.length; c++) {
    const cell = totRow.getCell(c);
    cell.font = { bold: true, size: 10, color: { argb: 'FF251B14' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
    cell.border = thinBorder;
    if (c === 9) cell.numFmt = '₹#,##0';
  }

  ws.columns = [
    { width: 7 },
    { width: 13 },
    { width: 18 },
    { width: 9 },
    { width: 16 },
    { width: 26 },
    { width: 22 },
    { width: 12 },
    { width: 15 },
    { width: 46 }
  ];
}

function buildPnlExpenseRow(e: any, idx: number) {
  return {
    sNo: idx + 1,
    id: String(e._id),
    date: formatUtcDmy(e.expenseDate),
    expenseDateRaw: e.expenseDate ? new Date(e.expenseDate).getTime() : 0,
    particulars: (e.category || '').toUpperCase(),
    bucket: categorizeExpenseBucket(e.category, e.travelKM),
    amount: e.amount || 0,
    remarks: e.description || '',
    staffName: e.staffName || '',
    paymentMethod: e.paymentMethod || 'CASH',
    branchName: e.branchId?.name || '',
    voucherNumber: e.voucherNumber || '',
    voucherType: e.voucherType || 'DR',
    status: e.status || 'APPROVED'
  };
}

// Helper to breakdown payments into principal, interest, and savings portions
export async function calculatePaymentBreakdown(payments: any[]) {
  if (!payments || payments.length === 0) {
    return { collectedPrincipal: 0, collectedInterest: 0, collectedSavings: 0 };
  }

  const allInstIds: string[] = [];
  const allLoanIds: string[] = [];
  for (const p of payments) {
    if (p.loanId) allLoanIds.push(String(p.loanId));
    if (p.allocations && p.allocations.length > 0) {
      for (const a of p.allocations) {
        if (a.installmentId) allInstIds.push(String(a.installmentId));
      }
    }
  }

  const [installments, loans] = await Promise.all([
    allLoanIds.length > 0
      ? Installment.find({ loanId: { $in: allLoanIds } }).select('_id loanId installmentNumber allocatedPrincipal allocatedInterest allocatedSavings expectedAmount').lean()
      : (allInstIds.length > 0
          ? Installment.find({ _id: { $in: allInstIds } }).select('_id loanId installmentNumber allocatedPrincipal allocatedInterest allocatedSavings expectedAmount').lean()
          : []),
    allLoanIds.length > 0
      ? Loan.find({ _id: { $in: allLoanIds } }).select('_id principal interestAmount savingsAmount totalPayable').lean()
      : []
  ]);

  const instMap = new Map<string, any>();
  const instByLoanWeekMap = new Map<string, any>();
  installments.forEach(i => {
    instMap.set(String(i._id), i);
    if (i.loanId && i.installmentNumber) {
      instByLoanWeekMap.set(`${String(i.loanId)}_${i.installmentNumber}`, i);
    }
  });

  const loanMap = new Map<string, any>();
  loans.forEach(l => loanMap.set(String(l._id), l));

  const instUsedMap = new Map<string, { p: number; i: number; s: number }>();
  const loanUsedMap = new Map<string, { p: number; i: number; s: number }>();

  let collectedPrincipal = 0;
  let collectedInterest = 0;
  let collectedSavings = 0;

  for (const p of payments) {
    const payAmt = p.amount || 0;
    if (payAmt <= 0) continue;
    const pLoanId = p.loanId ? String(p.loanId) : '';

    if (p.allocations && p.allocations.length > 0) {
      for (const a of p.allocations) {
        const aAmt = a.amount || 0;
        if (aAmt <= 0) continue;

        const inst = (a.installmentId ? instMap.get(String(a.installmentId)) : null)
          || (p.loanId && a.installmentNumber ? instByLoanWeekMap.get(`${String(p.loanId)}_${a.installmentNumber}`) : null);
        const instKey = inst ? String(inst._id) : '';
        const used = instKey ? (instUsedMap.get(instKey) || { p: 0, i: 0, s: 0 }) : { p: 0, i: 0, s: 0 };

        const portSum = (a.principalPortion || 0) + (a.interestPortion || 0) + (a.savingsPortion || 0);
        if (portSum === aAmt && portSum > 0) {
          collectedPrincipal += a.principalPortion;
          collectedInterest += a.interestPortion;
          collectedSavings += a.savingsPortion || 0;
          if (instKey) {
            used.p += a.principalPortion;
            used.i += a.interestPortion;
            used.s += a.savingsPortion || 0;
            instUsedMap.set(instKey, used);
          }
          if (pLoanId) {
            const lu = loanUsedMap.get(pLoanId) || { p: 0, i: 0, s: 0 };
            lu.p += a.principalPortion;
            lu.i += a.interestPortion;
            lu.s += a.savingsPortion || 0;
            loanUsedMap.set(pLoanId, lu);
          }
          continue;
        }

        const l = !inst && p.loanId ? loanMap.get(String(p.loanId)) : null;
        const capSrc = inst || l;
        const capP = capSrc ? Math.max(0, ((inst ? inst.allocatedPrincipal : capSrc.principal) || 0) - used.p) : aAmt;
        const capI = capSrc ? Math.max(0, ((inst ? inst.allocatedInterest : capSrc.interestAmount) || 0) - used.i) : 0;
        const capS = capSrc ? Math.max(0, ((inst ? inst.allocatedSavings : capSrc.savingsAmount) || 0) - used.s) : 0;
        const split = waterfallSplit(aAmt, capP, capI, capS);
        collectedPrincipal += split.p;
        collectedInterest += split.i;
        collectedSavings += split.s;
        if (instKey) {
          used.p += split.p;
          used.i += split.i;
          used.s += split.s;
          instUsedMap.set(instKey, used);
        }
        if (pLoanId) {
          const lu = loanUsedMap.get(pLoanId) || { p: 0, i: 0, s: 0 };
          lu.p += split.p;
          lu.i += split.i;
          lu.s += split.s;
          loanUsedMap.set(pLoanId, lu);
        }
      }
    } else {
      const l = pLoanId ? loanMap.get(pLoanId) : null;
      const lu = pLoanId ? (loanUsedMap.get(pLoanId) || { p: 0, i: 0, s: 0 }) : { p: 0, i: 0, s: 0 };
      const split = waterfallSplit(
        payAmt,
        l ? Math.max(0, (l.principal || 0) - lu.p) : payAmt,
        l ? Math.max(0, (l.interestAmount || 0) - lu.i) : 0,
        l ? Math.max(0, (l.savingsAmount || 0) - lu.s) : 0
      );
      collectedPrincipal += split.p;
      collectedInterest += split.i;
      collectedSavings += split.s;
      if (pLoanId) {
        lu.p += split.p;
        lu.i += split.i;
        lu.s += split.s;
        loanUsedMap.set(pLoanId, lu);
      }
    }
  }

  return { collectedPrincipal, collectedInterest, collectedSavings };
}

async function augmentPaymentsWithLedgerReceipts(
  baseQuery: any,
  realPeriodPayments: any[],
  startDate?: Date | null,
  endDate?: Date | null,
  scopedLoanIds?: any[],
  options: { populateRefs?: boolean; includePriorBeforeStart?: boolean; preloadedAllPayments?: any[] } = {}
): Promise<{ payments: any[]; priorPayments: any[] }> {
  if (scopedLoanIds && scopedLoanIds.length === 0) {
    return { payments: realPeriodPayments, priorPayments: [] };
  }

  const instCandidateQuery: any = {
    ...baseQuery,
    paidAmount: { $gt: 0 },
    status: { $nin: ['DISCOUNT', 'WAIVED'] }
  };
  if (scopedLoanIds && scopedLoanIds.length > 0) {
    instCandidateQuery.loanId = { $in: scopedLoanIds };
  }
  if (startDate && endDate && !options.includePriorBeforeStart) {
    instCandidateQuery.$or = [
      { paidDate: { $gte: startDate, $lte: endDate } },
      { paidDate: null, dueDate: { $gte: startDate, $lte: endDate } }
    ];
  } else if (endDate && options.includePriorBeforeStart) {
    instCandidateQuery.$or = [
      { paidDate: { $lte: endDate } },
      { paidDate: null, dueDate: { $lte: endDate } }
    ];
  }

  const candidateLoanIds = await Installment.distinct('loanId', instCandidateQuery);
  if (!candidateLoanIds || candidateLoanIds.length === 0) {
    return { payments: realPeriodPayments, priorPayments: [] };
  }

  const preloadedPays = options.preloadedAllPayments;
  const [instPaidAgg, realPaidAgg] = await Promise.all([
    Installment.aggregate([
      { $match: { loanId: { $in: candidateLoanIds }, paidAmount: { $gt: 0 } } },
      { $group: { _id: '$loanId', total: { $sum: { $ifNull: ['$paidAmount', 0] } } } }
    ]),
    preloadedPays
      ? Promise.resolve(null)
      : Payment.aggregate([
          { $match: { loanId: { $in: candidateLoanIds }, isReversed: false } },
          { $group: { _id: '$loanId', total: { $sum: { $ifNull: ['$amount', 0] } } } }
        ])
  ]);

  const instPaidSumByLoan = new Map<string, number>();
  for (const row of instPaidAgg as any[]) {
    if (row?._id) instPaidSumByLoan.set(String(row._id), Number(row.total) || 0);
  }

  const preloadedRealPaysByLoan = new Map<string, any[]>();
  const realPaidSumByLoan = new Map<string, number>();
  if (preloadedPays) {
    for (const p of preloadedPays) {
      const lid = String(p.loanId);
      let arr = preloadedRealPaysByLoan.get(lid);
      if (!arr) {
        arr = [];
        preloadedRealPaysByLoan.set(lid, arr);
      }
      arr.push(p);
      realPaidSumByLoan.set(lid, (realPaidSumByLoan.get(lid) || 0) + (Number(p.amount) || 0));
    }
  } else {
    for (const row of (realPaidAgg || []) as any[]) {
      if (row?._id) realPaidSumByLoan.set(String(row._id), Number(row.total) || 0);
    }
  }

  const uncoveredLoanIds = candidateLoanIds.filter((id: any) => {
    const lid = String(id);
    return (instPaidSumByLoan.get(lid) || 0) > (realPaidSumByLoan.get(lid) || 0) + 0.01;
  });
  if (uncoveredLoanIds.length === 0) {
    return { payments: realPeriodPayments, priorPayments: [] };
  }

  const loanMetaQuery = Loan.find({ _id: { $in: uncoveredLoanIds } })
    .select('_id loanNumber branchId customerId groupId status totalPaid assignedStaffId assignedStaffName repaymentFrequency collectionDay loanDate createdAt');
  if (options.populateRefs) {
    loanMetaQuery
      .populate('customerId', 'name phone')
      .populate('groupId', 'name collectionDay groupCode staffId staffName')
      .populate('branchId', 'name');
  }

  const [uncoveredLoans, uncoveredInsts, uncoveredRealPays] = await Promise.all([
    loanMetaQuery.lean(),
    Installment.find({ loanId: { $in: uncoveredLoanIds }, paidAmount: { $gt: 0 } })
      .select('_id loanId installmentNumber dueDate paidDate paidAmount status remarks')
      .sort({ installmentNumber: 1 })
      .lean(),
    preloadedPays
      ? Promise.resolve(null)
      : Payment.find({ loanId: { $in: uncoveredLoanIds }, isReversed: false })
          .select('_id loanId amount paymentDate createdAt paymentMethod receiptNumber allocations')
          .lean()
  ]);

  const instsByLoan = new Map<string, any[]>();
  for (const inst of uncoveredInsts) {
    const lid = String(inst.loanId);
    let arr = instsByLoan.get(lid);
    if (!arr) {
      arr = [];
      instsByLoan.set(lid, arr);
    }
    arr.push(inst);
  }

  const realPaysByLoan = new Map<string, any[]>();
  if (preloadedPays) {
    for (const id of uncoveredLoanIds) {
      const lid = String(id);
      realPaysByLoan.set(lid, preloadedRealPaysByLoan.get(lid) || []);
    }
  } else {
    for (const p of uncoveredRealPays || []) {
      const lid = String(p.loanId);
      let arr = realPaysByLoan.get(lid);
      if (!arr) {
        arr = [];
        realPaysByLoan.set(lid, arr);
      }
      arr.push(p);
    }
  }

  const startTs = startDate ? startDate.getTime() : null;
  const endTs = endDate ? endDate.getTime() : null;
  const syntheticPeriod: any[] = [];
  const syntheticPrior: any[] = [];

  for (const loan of uncoveredLoans) {
    const lid = String(loan._id);
    const loanInsts = instsByLoan.get(lid) || [];
    const loanRealPays = realPaysByLoan.get(lid) || [];
    const isClosedOrSettled = loan.status === 'CLOSED' || loan.status === 'SETTLED';
    const realTotal = realPaidSumByLoan.get(lid) || 0;
    const loanTotalPaid = Number(loan.totalPaid || 0);
    if (isClosedOrSettled && realTotal >= loanTotalPaid - 0.01) {
      continue;
    }
    const instByNum = new Map<number, any>(loanInsts.map((i: any) => [Number(i.installmentNumber), i]));

    const merged = mergeLedgerReceipts(loan, loanInsts, loanRealPays);
    for (const row of merged) {
      if (!row.isSyntheticLedger) continue;
      if (String(row.paymentMethod || '').toUpperCase() === 'DISCOUNT') continue;

      const payTs = row.paymentDate ? new Date(row.paymentDate).getTime() : 0;
      const inPeriod = !(startTs !== null && endTs !== null) || (payTs >= startTs && payTs <= endTs);
      const isPrior = Boolean(options.includePriorBeforeStart && startTs !== null && payTs < startTs);
      if (!inPeriod && !isPrior) continue;

      const m = String(row.receiptNumber || '').match(/LEDGER-[WM](\d+)/i);
      const instNo = m ? parseInt(m[1], 10) : 0;
      const matchedInst = instNo > 0 ? instByNum.get(instNo) : undefined;

      const enrichedRow: any = {
        ...row,
        branchId: loan.branchId,
        loanNumber: loan.loanNumber || '',
        loanId: options.populateRefs
          ? {
              _id: loan._id,
              loanNumber: loan.loanNumber || '',
              status: loan.status,
              assignedStaffId: loan.assignedStaffId,
              assignedStaffName: loan.assignedStaffName,
              groupId: loan.groupId
            }
          : loan._id,
        allocations: matchedInst
          ? [{
              installmentId: matchedInst._id,
              installmentNumber: matchedInst.installmentNumber,
              amount: row.amount
            }]
          : []
      };

      if (inPeriod) {
        syntheticPeriod.push(enrichedRow);
      } else if (isPrior) {
        syntheticPrior.push(enrichedRow);
      }
    }
  }

  const combined = [...realPeriodPayments, ...syntheticPeriod];
  combined.sort((a: any, b: any) => new Date(b.paymentDate || b.createdAt || 0).getTime() - new Date(a.paymentDate || a.createdAt || 0).getTime());
  return { payments: combined, priorPayments: syntheticPrior };
}

export class ReportService {
  // 1. Daily / Date-Range Report Data Compiler & Excel Export
  public static async compileDailyData(filter: ReportFilter) {
    const startBounds = getUtcDayBounds(filter.startDate || filter.date);
    const endBounds = getUtcDayBounds(filter.endDate || filter.date);
    const startOfDay = startBounds.startOfDay;
    const endOfDay = endBounds.endOfDay;
    const isDateRange = startBounds.dateKey !== endBounds.dateKey;

    const rawMode = String(filter.mode || 'LIVE').toUpperCase();
    const pendingMode: 'LIVE' | 'OVERDUE' | 'ALL' =
      rawMode === 'LIVE' || rawMode === 'OVERDUE' ? (rawMode as 'LIVE' | 'OVERDUE') : 'ALL';
    const collectorUserMap = await getCollectorUserMap();
    const compileTenant = async (scopedBranchId: any) => {
      const baseQuery: any = {};
      if (scopedBranchId) baseQuery.branchId = scopedBranchId;
      const statusFilter = filter.status && filter.status !== 'ALL' ? String(filter.status) : '';
      const staffCriteria = await resolveStaffCriteria(filter.staffId);

      const [rawPayments, rawDisbursements, rawExpenses] = await Promise.all([
        Payment.find({
          ...baseQuery,
          isReversed: false,
          paymentDate: { $gte: startOfDay, $lte: endOfDay }
        })
          .populate('customerId', 'name phone')
          .populate('groupId', 'name collectionDay groupCode staffId staffName')
          .populate('collectorId', 'name')
          .populate('loanId', 'loanNumber status assignedStaffId assignedStaffName groupId')
          .populate('branchId', 'name')
          .sort({ paymentDate: -1, createdAt: -1 })
          .lean(),
        Loan.find({
          ...baseQuery,
          status: { $in: DISBURSED_LOAN_STATUSES },
          disbursedDate: { $gte: startOfDay, $lte: endOfDay }
        })
          .populate('customerId', 'name phone')
          .populate('groupId', 'name collectionDay groupCode staffId staffName')
          .populate('branchId', 'name')
          .sort({ disbursedDate: -1, createdAt: -1 })
          .lean(),
        Expense.find({
          ...baseQuery,
          expenseDate: { $gte: startOfDay, $lte: endOfDay },
          status: 'APPROVED'
        })
          .populate('branchId', 'name')
          .sort({ expenseDate: -1, createdAt: -1 })
          .lean()
      ]);

      const { payments: mergedDailyPayments } = await augmentPaymentsWithLedgerReceipts(
        baseQuery,
        rawPayments,
        startOfDay,
        endOfDay,
        undefined,
        { populateRefs: true }
      );
      const payments = enrichPaymentCollectors(
        mergedDailyPayments.filter((p: any) => matchesPaymentCriteria(p, staffCriteria, statusFilter)),
        collectorUserMap
      )
        .map((p: any) => ({ ...p, loanNumber: p.loanId?.loanNumber || p.loanNumber || '', loanId: p.loanId?._id || p.loanId }))
        .filter(isInflowPayment);
      const disbursements = rawDisbursements.filter((d: any) => matchesLoanCriteria(d, staffCriteria, statusFilter));
      const expenses = statusFilter
        ? []
        : rawExpenses.filter((e: any) => !isTakeToCoverEntry(e) && matchesExpenseCriteria(e, staffCriteria));

      const totalCollected = payments.reduce((sum, p) => sum + (p.amount || 0), 0);
      const totalCash = payments.filter(p => p.paymentMethod === 'CASH').reduce((sum, p) => sum + (p.amount || 0), 0);
      const totalDigital = payments
        .filter(p => !NON_DIGITAL_PAYMENT_METHODS.has(String(p.paymentMethod || 'CASH').toUpperCase()))
        .reduce((sum, p) => sum + (p.amount || 0), 0);
      const totalDisbursed = disbursements.reduce((sum, d) => sum + (d.principal || 0), 0);
      const totalInterestGiven = disbursements.reduce((sum, d) => sum + (d.interestAmount || 0), 0);
      const totalDocCharges = disbursements.reduce((sum, d) => sum + (d.docCharges || 0), 0);
      const totalExpenses = expenses.reduce((sum, e) => sum + (e.amount || 0), 0);
      const { collectedPrincipal, collectedInterest, collectedSavings } = await calculatePaymentBreakdown(payments);

      let expectedDue = 0;
      let shortfall = 0;
      let routeCollected = 0;
      let pendingCollections: any[] = [];

      if (isDateRange) {
        const rangeMetrics = await fetchAndComputeRangeInstallmentMetrics({
          baseQuery,
          staffCriteria,
          statusFilter,
          paymentsInRange: payments,
          rangeStart: startOfDay,
          rangeEnd: endOfDay,
          rangeStartDateKey: startBounds.dateKey,
          rangeEndDateKey: endBounds.dateKey,
          collectionMode: pendingMode
        });
        expectedDue = rangeMetrics.expectedDue;
        shortfall = rangeMetrics.shortfall;
        routeCollected = totalCollected;
      } else {
        const targetWeekday = DAY_NAMES_UTC[startOfDay.getUTCDay()] || 'MONDAY';
        const paymentGroupIds = payments.map(p => (p.groupId as any)?._id || p.groupId).filter(Boolean);
        const rawSingleRouteGroups = await Group.find({
          ...baseQuery,
          collectionDay: { $in: [targetWeekday, 'MONTHLY'] },
          $or: [{ status: { $ne: 'CLOSED' } }, { _id: { $in: paymentGroupIds } }]
        }).populate('branchId', 'name').lean();
        const rawSingleRouteGroupIds = rawSingleRouteGroups.map(g => g._id);

        const rawSingleRouteLoans = await Loan.find({
          ...baseQuery,
          groupId: { $in: rawSingleRouteGroupIds },
          $or: [
            { status: { $in: ['ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD', 'BAD_DEBT'] } },
            { _id: { $in: payments.map(p => p.loanId).filter(Boolean) } }
          ]
        })
          .select('-weekSplit -weeksAmountSplit -verification -notes')
          .populate('customerId', 'name phone')
          .populate('branchId', 'name')
          .lean();

        const matchedRouteGroups = rawSingleRouteGroups.filter((g: any) => {
          if (g.collectionDay !== 'MONTHLY') return true;
          const gLoans = rawSingleRouteLoans.filter((l: any) => String(l.groupId) === String(g._id));
          const hasPay = paymentGroupIds.some((pid) => String(pid) === String(g._id));
          return hasPay || doesMonthlyScheduleMatchDate(g, gLoans, startOfDay);
        });
        const matchedGroupIdSet = new Set(matchedRouteGroups.map((g: any) => String(g._id)));
        const singleRouteLoans = rawSingleRouteLoans.filter(
          (l: any) => matchedGroupIdSet.has(String(l.groupId)) && matchesLoanCriteria(l, staffCriteria, statusFilter)
        );
        const activeGroupSet = new Set(singleRouteLoans.map((l: any) => String(l.groupId)));
        const singleRouteGroups = (staffCriteria || statusFilter)
          ? matchedRouteGroups.filter((g: any) => activeGroupSet.has(String(g._id)) || (staffCriteria && !statusFilter && staffCriteria.staffGroupIds.has(String(g._id))))
          : matchedRouteGroups;

        const singleInsts = await Installment.find({ loanId: { $in: singleRouteLoans.map(l => l._id) } })
          .select('_id loanId installmentNumber dueDate paidDate expectedAmount paidAmount balanceAmount status')
          .lean();
        const instByLoan = new Map<string, any[]>();
        for (const i of singleInsts) {
          const k = String(i.loanId);
          if (!instByLoan.has(k)) instByLoan.set(k, []);
          instByLoan.get(k)!.push(i);
        }

        const singleLoanIds = singleRouteLoans.map(l => l._id);
        const allLoanPays = singleLoanIds.length > 0
          ? await Payment.find({ loanId: { $in: singleLoanIds }, isReversed: false })
              .select('paymentDate allocations')
              .lean()
          : [];
        const allocsByInstId = new Map<string, Array<{ paymentDate: number; amount: number }>>();
        for (const p of allLoanPays as any[]) {
          const payMs = p.paymentDate ? new Date(p.paymentDate).getTime() : 0;
          for (const alloc of p.allocations || []) {
            if (!alloc?.installmentId) continue;
            const ik = String(alloc.installmentId);
            if (!allocsByInstId.has(ik)) allocsByInstId.set(ik, []);
            allocsByInstId.get(ik)!.push({ paymentDate: payMs, amount: Number(alloc.amount || 0) });
          }
        }

        const metrics = computeRouteDayMetrics(
          singleRouteGroups,
          singleRouteLoans,
          instByLoan,
          payments,
          startOfDay,
          endOfDay,
          startBounds.dateKey,
          pendingMode,
          allocsByInstId
        );
        expectedDue = metrics.expectedDue;
        routeCollected = metrics.routeCollected;
        shortfall = metrics.shortfall;
        pendingCollections = metrics.pendingItems || [];
      }

      const offRouteCollected = Math.max(0, totalCollected - routeCollected);
      return {
        payments,
        pendingCollections,
        disbursements,
        expenses,
        summary: {
          expectedDue,
          collectedAmount: totalCollected,
          routeCollected,
          offRouteCollected,
          shortfall,
          totalLoanGiven: totalDisbursed,
          disbursementCount: disbursements.length,
          interestGiven: totalInterestGiven,
          collectedPrincipal,
          collectedInterest,
          collectedSavings,
          docCharges: totalDocCharges,
          totalCollected: totalCollected + totalDocCharges,
          totalDisbursed,
          totalCash,
          totalDigital,
          totalExpenses,
          netCashflow: (totalCollected + totalDocCharges) - totalDisbursed - totalExpenses
        }
      };
    };

    const data = await runScopedByTenant(filter.branchId, compileTenant, (pl, md) => {
      const mergedSummary = { ...pl.summary };
      for (const k of Object.keys(pl.summary) as Array<keyof typeof pl.summary>) {
        mergedSummary[k] = (pl.summary[k] || 0) + (md.summary[k] || 0);
      }
      return {
        payments: sortDescByDate([...pl.payments, ...md.payments], 'paymentDate'),
        pendingCollections: [...(pl.pendingCollections || []), ...(md.pendingCollections || [])],
        disbursements: sortDescByDate([...pl.disbursements, ...md.disbursements], 'disbursedDate'),
        expenses: sortDescByDate([...pl.expenses, ...md.expenses], 'expenseDate'),
        summary: mergedSummary
      };
    }, filter.allowedBranchIds);

    return {
      date: isDateRange ? `${startBounds.dateKey} to ${endBounds.dateKey}` : startBounds.dateKey,
      isDateRange,
      startDate: startBounds.dateKey,
      endDate: endBounds.dateKey,
      ...data
    };
  }

  public static async generateDailyReport(filter: ReportFilter): Promise<Buffer> {
    const [data, branchScope] = await Promise.all([
      this.compileDailyData(filter),
      resolveReportBranchLabel(filter.branchId)
    ]);
    const s = data.summary;
    const modeLabel = String(filter.mode || 'LIVE').toUpperCase();

    const summaryRows = [
      { 'Metric': 'Branch Scope', 'Amount / Count': branchScope },
      { 'Metric': 'Reporting Period', 'Amount / Count': data.date },
      { 'Metric': 'Report Mode', 'Amount / Count': modeLabel },
      { 'Metric': 'Exported At (IST)', 'Amount / Count': formatIstDateTime(new Date()) },
      { 'Metric': 'Expected Due', 'Amount / Count': s.expectedDue },
      { 'Metric': 'Collected Amount (Repayments)', 'Amount / Count': s.collectedAmount },
      { 'Metric': 'Receipts Count', 'Amount / Count': data.payments.length },
      { 'Metric': 'Route Collected (On Scheduled Day)', 'Amount / Count': s.routeCollected },
      { 'Metric': 'Off-Route / Late Recoveries', 'Amount / Count': s.offRouteCollected },
      { 'Metric': 'Route Shortfall', 'Amount / Count': s.shortfall },
      { 'Metric': 'Cash Collections', 'Amount / Count': s.totalCash },
      { 'Metric': 'Digital / Bank Collections', 'Amount / Count': s.totalDigital },
      { 'Metric': 'Total Loan Given (Principal)', 'Amount / Count': s.totalLoanGiven },
      { 'Metric': 'Total Loans Given Count', 'Amount / Count': s.disbursementCount },
      { 'Metric': 'Contractual Interest', 'Amount / Count': s.interestGiven },
      { 'Metric': 'Collected Principal', 'Amount / Count': s.collectedPrincipal },
      { 'Metric': 'Collected Interest', 'Amount / Count': s.collectedInterest },
      { 'Metric': 'Collected Savings', 'Amount / Count': s.collectedSavings },
      { 'Metric': 'Document Charges (Collected Upfront)', 'Amount / Count': s.docCharges },
      { 'Metric': 'Total Collected Inflows (Repayments + Doc Charges)', 'Amount / Count': s.totalCollected },
      { 'Metric': 'Approved Operational Expenses', 'Amount / Count': s.totalExpenses },
      { 'Metric': 'Approved Vouchers Count', 'Amount / Count': data.expenses.length },
      { 'Metric': 'Net Cashflow', 'Amount / Count': s.netCashflow },
      ...(!data.isDateRange ? [{ 'Metric': 'Pending Collections Count', 'Amount / Count': (data.pendingCollections || []).length }] : [])
    ];

    const paymentRows = buildPaymentExportRows(data.payments);
    const expRows = buildExpenseExportRows(data.expenses);
    const pendingRows = !data.isDateRange ? buildPendingCollectionsExportRows(data.pendingCollections || []) : [];

    const wb = new ExcelJS.Workbook();
    appendSimpleExcelSheet(wb, 'KPI Summary', summaryRows);
    appendSimpleExcelSheet(wb, 'Collections', paymentRows.length > 0 ? paymentRows : [{ 'Info': 'No collections in this period' }]);
    if (!data.isDateRange) {
      appendSimpleExcelSheet(wb, 'Pending Collections', pendingRows.length > 0 ? pendingRows : [{ 'Info': 'No pending route dues for this date' }]);
    }
    appendGroupedDisbursementsSheet(wb, data.disbursements, 'No disbursements in this period');
    appendSimpleExcelSheet(wb, 'Expenses', expRows.length > 0 ? expRows : [{ 'Info': 'No expenses in this period' }]);

    const buf = await wb.xlsx.writeBuffer();
    return Buffer.from(buf);
  }

  // 2. Weekly Report Compiler & Excel Export
  public static async compileWeeklyData(filter: ReportFilter) {
    const dateRanges = WEEKDAYS_MON_SUN.map(d => {
      const r = getRouteDateForWeekday(d);
      return { day: d, dateKey: r.startOfDay.toISOString().split('T')[0], ...r };
    });
    const minStartOfDay = new Date(Math.min(...dateRanges.map(r => r.startOfDay.getTime())));
    const maxEndOfDay = new Date(Math.max(...dateRanges.map(r => r.endOfDay.getTime())));
    const weekStartDate = dateRanges[0].dateKey;
    const weekEndDate = dateRanges[dateRanges.length - 1].dateKey;

    const rawMode = String(filter.mode || 'LIVE').toUpperCase();
    const weeklyMode: 'LIVE' | 'OVERDUE' | 'ALL' =
      rawMode === 'OVERDUE' || rawMode === 'ALL' ? (rawMode as 'OVERDUE' | 'ALL') : 'LIVE';

    const collectorUserMap = await getCollectorUserMap();
    const computeTenant = async (scopedBranchId: any) => {
      const baseQuery: any = {};
      if (scopedBranchId) baseQuery.branchId = scopedBranchId;
      const statusFilter = filter.status && filter.status !== 'ALL' ? String(filter.status) : '';
      const staffCriteria = await resolveStaffCriteria(filter.staffId);

      const [rawAllPayments, rawAllDisbursements, rawAllExpenses] = await Promise.all([
        Payment.find({
          ...baseQuery,
          paymentDate: { $gte: minStartOfDay, $lte: maxEndOfDay },
          isReversed: false
        })
          .populate('customerId', 'name phone')
          .populate('groupId', 'name collectionDay groupCode staffId staffName')
          .populate('collectorId', 'name')
          .populate('loanId', 'loanNumber status assignedStaffId assignedStaffName groupId')
          .populate('branchId', 'name')
          .sort({ paymentDate: -1, createdAt: -1 })
          .lean(),
        Loan.find({
          ...baseQuery,
          status: { $in: DISBURSED_LOAN_STATUSES },
          disbursedDate: { $gte: minStartOfDay, $lte: maxEndOfDay }
        })
          .populate('customerId', 'name phone')
          .populate('groupId', 'name collectionDay groupCode staffId staffName')
          .populate('branchId', 'name')
          .sort({ disbursedDate: -1, createdAt: -1 })
          .lean(),
        Expense.find({
          ...baseQuery,
          expenseDate: { $gte: minStartOfDay, $lte: maxEndOfDay },
          status: 'APPROVED'
        })
          .populate('branchId', 'name')
          .sort({ expenseDate: -1, createdAt: -1 })
          .lean()
      ]);

      const { payments: mergedWeeklyPayments } = await augmentPaymentsWithLedgerReceipts(
        baseQuery,
        rawAllPayments,
        minStartOfDay,
        maxEndOfDay,
        undefined,
        { populateRefs: true }
      );
      const allPayments = enrichPaymentCollectors(
        mergedWeeklyPayments.filter((p: any) => matchesPaymentCriteria(p, staffCriteria, statusFilter)),
        collectorUserMap
      )
        .map((p: any) => ({ ...p, loanNumber: p.loanId?.loanNumber || p.loanNumber || '', loanId: p.loanId?._id || p.loanId }))
        .filter(isInflowPayment);
      const allDisbursements = rawAllDisbursements.filter((d: any) => matchesLoanCriteria(d, staffCriteria, statusFilter));
      const allExpenses = statusFilter
        ? []
        : rawAllExpenses.filter((e: any) => !isTakeToCoverEntry(e) && matchesExpenseCriteria(e, staffCriteria));

      const paidGroupIds = allPayments.map(p => (p.groupId as any)?._id || p.groupId).filter(Boolean);
      const paidLoanIds = allPayments.map(p => p.loanId).filter(Boolean);

      const rawAllGroups = await Group.find({
        ...baseQuery,
        $or: [
          { collectionDay: { $in: WEEKDAYS_MON_SUN }, status: { $ne: 'CLOSED' } },
          { collectionDay: 'MONTHLY', status: { $ne: 'CLOSED' } },
          ...(paidGroupIds.length > 0 ? [{ _id: { $in: paidGroupIds } }] : [])
        ]
      })
        .populate('branchId', 'name')
        .sort({ groupCode: 1 })
        .lean();
      const rawAllGroupIds = rawAllGroups.map(g => g._id);

      const rawAllLoans = await Loan.find({
        groupId: { $in: rawAllGroupIds },
        $and: [
          {
            $or: [
              { status: { $in: ['ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD', 'BAD_DEBT'] } },
              { _id: { $in: paidLoanIds } }
            ]
          },
          {
            $or: [
              { disbursedDate: { $lte: maxEndOfDay } },
              { disbursedDate: null }
            ]
          }
        ]
      }).lean();

      const allLoans = rawAllLoans.filter((l: any) => matchesLoanCriteria(l, staffCriteria, statusFilter));
      const matchingWeeklyGrpIds = new Set(allLoans.map((l: any) => String(l.groupId)));
      const allGroups = (staffCriteria || statusFilter)
        ? rawAllGroups.filter((g: any) => matchingWeeklyGrpIds.has(String(g._id)) || (staffCriteria && !statusFilter && staffCriteria.staffGroupIds.has(String(g._id))))
        : rawAllGroups;

      const weeklyLoanIds = allLoans.map(l => l._id);
      const [allInstallments, allWeeklyLoanPays] = weeklyLoanIds.length > 0
        ? await Promise.all([
            Installment.find({ loanId: { $in: weeklyLoanIds } })
              .select('_id loanId installmentNumber dueDate paidDate expectedAmount paidAmount balanceAmount status')
              .lean(),
            Payment.find({ loanId: { $in: weeklyLoanIds }, isReversed: false })
              .select('paymentDate allocations')
              .lean()
          ])
        : [[], []];

      const weeklyAllocsByInstId = new Map<string, Array<{ paymentDate: number; amount: number }>>();
      for (const p of allWeeklyLoanPays as any[]) {
        const payMs = p.paymentDate ? new Date(p.paymentDate).getTime() : 0;
        for (const alloc of p.allocations || []) {
          if (!alloc?.installmentId) continue;
          const ik = String(alloc.installmentId);
          if (!weeklyAllocsByInstId.has(ik)) weeklyAllocsByInstId.set(ik, []);
          weeklyAllocsByInstId.get(ik)!.push({ paymentDate: payMs, amount: Number(alloc.amount || 0) });
        }
      }

      const instsByLoan = new Map<string, any[]>();
      for (const inst of allInstallments) {
        const key = String(inst.loanId);
        let arr = instsByLoan.get(key);
        if (!arr) {
          arr = [];
          instsByLoan.set(key, arr);
        }
        arr.push(inst);
      }

      const daysBreakdown: any[] = [];
      let weeklyExpected = 0;
      let weeklyRouteCollected = 0;
      let weeklyOffRouteCollected = 0;
      let weeklyShortfall = 0;
      let totalScheduledGroups = 0;
      let totalActiveBorrowers = 0;

      for (const { day, dateKey, startOfDay, endOfDay } of dateRanges) {
        const dayStartTs = startOfDay.getTime();
        const dayEndTs = endOfDay.getTime();
        const dayPayments = allPayments.filter(p => {
          const t = new Date(p.paymentDate).getTime();
          return t >= dayStartTs && t <= dayEndTs;
        });
        const dayPaidGroupIds = new Set(dayPayments.map(p => String((p.groupId as any)?._id || p.groupId)));
        const groups = allGroups.filter(g => {
          const grpLoans = allLoans.filter((l: any) => String(l.groupId) === String(g._id));
          const isScheduledDay = g.collectionDay === day
            || (g.collectionDay === 'MONTHLY' && (dayPaidGroupIds.has(String(g._id)) || doesMonthlyScheduleMatchDate(g, grpLoans, startOfDay)));
          return isScheduledDay && (g.status !== 'CLOSED' || dayPaidGroupIds.has(String(g._id)));
        });

        const metrics = computeRouteDayMetrics(
          groups,
          allLoans,
          instsByLoan,
          dayPayments,
          startOfDay,
          endOfDay,
          dateKey,
          weeklyMode,
          weeklyAllocsByInstId
        );

        const dayDisbursements = allDisbursements.filter(l => {
          if (!l.disbursedDate) return false;
          const t = new Date(l.disbursedDate).getTime();
          return t >= dayStartTs && t <= dayEndTs;
        });
        const dayDisbAmt = dayDisbursements.reduce((s, l) => s + (l.principal || 0), 0);
        const dayDocCharges = dayDisbursements.reduce((s, l) => s + (l.docCharges || 0), 0);

        const dayExpenses = allExpenses.filter(e => {
          if (!e.expenseDate) return false;
          const t = new Date(e.expenseDate).getTime();
          return t >= dayStartTs && t <= dayEndTs;
        });
        const dayExpAmt = dayExpenses.reduce((s, e) => s + (e.amount || 0), 0);

        weeklyExpected += metrics.expectedDue;
        weeklyRouteCollected += metrics.routeCollected;
        weeklyOffRouteCollected += metrics.offRouteCollected;
        weeklyShortfall += metrics.shortfall;
        totalScheduledGroups += metrics.groupsCount;
        totalActiveBorrowers += metrics.borrowersCount;

        daysBreakdown.push({
          day,
          dateKey,
          groupsCount: metrics.groupsCount,
          borrowersCount: metrics.borrowersCount,
          expected: metrics.expectedDue,
          routeCollected: metrics.routeCollected,
          offRouteCollected: metrics.offRouteCollected,
          collected: metrics.dayCollected,
          shortfall: metrics.shortfall,
          routeEfficiency: metrics.expectedDue > 0 ? Math.round((metrics.routeCollected / metrics.expectedDue) * 100) : (metrics.routeCollected > 0 ? 100 : 0),
          efficiency: metrics.expectedDue > 0 ? Math.round((metrics.dayCollected / metrics.expectedDue) * 100) : (metrics.dayCollected > 0 ? 100 : 0),
          disbursedAmount: dayDisbAmt,
          disbursedCount: dayDisbursements.length,
          docCharges: dayDocCharges,
          expensesAmount: dayExpAmt,
          expenseCount: dayExpenses.length,
          groups: metrics.groupList
        });
      }

      const weeklyCollected = allPayments.reduce((s, p) => s + (p.amount || 0), 0);
      const totalCash = allPayments.filter(p => p.paymentMethod === 'CASH').reduce((s, p) => s + (p.amount || 0), 0);
      const totalDigital = allPayments
        .filter(p => !NON_DIGITAL_PAYMENT_METHODS.has(String(p.paymentMethod || 'CASH').toUpperCase()))
        .reduce((s, p) => s + (p.amount || 0), 0);
      const weeklyDisbursedAmount = allDisbursements.reduce((s, d) => s + (d.principal || 0), 0);
      const weeklyInterestGiven = allDisbursements.reduce((s, d) => s + (d.interestAmount || 0), 0);
      const weeklyDocCharges = allDisbursements.reduce((s, d) => s + (d.docCharges || 0), 0);
      const totalExpenses = allExpenses.reduce((s, e) => s + (e.amount || 0), 0);
      const { collectedPrincipal, collectedInterest, collectedSavings } = await calculatePaymentBreakdown(allPayments);

      return {
        summary: {
          expectedDue: weeklyExpected,
          collectedAmount: weeklyCollected,
          routeCollected: weeklyRouteCollected,
          offRouteCollected: weeklyOffRouteCollected,
          weeklyExpected,
          weeklyCollected,
          weeklyShortfall,
          shortfall: weeklyShortfall,
          routeEfficiency: weeklyExpected > 0 ? Math.round((weeklyRouteCollected / weeklyExpected) * 100) : (weeklyRouteCollected > 0 ? 100 : 0),
          overallEfficiency: weeklyExpected > 0 ? Math.round((weeklyCollected / weeklyExpected) * 100) : (weeklyCollected > 0 ? 100 : 0),
          totalScheduledGroups,
          totalActiveBorrowers,
          totalLoanGiven: weeklyDisbursedAmount,
          weeklyDisbursedAmount,
          weeklyDisbursedCount: allDisbursements.length,
          disbursementCount: allDisbursements.length,
          interestGiven: weeklyInterestGiven,
          collectedPrincipal,
          collectedInterest,
          collectedSavings,
          docCharges: weeklyDocCharges,
          totalCollected: weeklyCollected + weeklyDocCharges,
          totalCash,
          totalDigital,
          totalExpenses,
          netCashflow: (weeklyCollected + weeklyDocCharges) - weeklyDisbursedAmount - totalExpenses
        },
        days: daysBreakdown,
        payments: allPayments,
        disbursements: allDisbursements,
        expenses: allExpenses
      };
    };

    const data = await runScopedByTenant(filter.branchId, computeTenant, (pl, md) => {
      const mergedDays = WEEKDAYS_MON_SUN.map((day, idx) => {
        const pDay = pl.days[idx];
        const mDay = md.days[idx];
        const expected = (pDay?.expected || 0) + (mDay?.expected || 0);
        const routeCollected = (pDay?.routeCollected || 0) + (mDay?.routeCollected || 0);
        const offRouteCollected = (pDay?.offRouteCollected || 0) + (mDay?.offRouteCollected || 0);
        const collected = routeCollected + offRouteCollected;
        return {
          day,
          dateKey: pDay?.dateKey || mDay?.dateKey,
          groupsCount: (pDay?.groupsCount || 0) + (mDay?.groupsCount || 0),
          borrowersCount: (pDay?.borrowersCount || 0) + (mDay?.borrowersCount || 0),
          expected,
          routeCollected,
          offRouteCollected,
          collected,
          shortfall: (pDay?.shortfall || 0) + (mDay?.shortfall || 0),
          routeEfficiency: expected > 0 ? Math.round((routeCollected / expected) * 100) : (routeCollected > 0 ? 100 : 0),
          efficiency: expected > 0 ? Math.round((collected / expected) * 100) : (collected > 0 ? 100 : 0),
          disbursedAmount: (pDay?.disbursedAmount || 0) + (mDay?.disbursedAmount || 0),
          disbursedCount: (pDay?.disbursedCount || 0) + (mDay?.disbursedCount || 0),
          docCharges: (pDay?.docCharges || 0) + (mDay?.docCharges || 0),
          expensesAmount: (pDay?.expensesAmount || 0) + (mDay?.expensesAmount || 0),
          expenseCount: (pDay?.expenseCount || 0) + (mDay?.expenseCount || 0),
          groups: [...(pDay?.groups || []), ...(mDay?.groups || [])]
        };
      });

      const weeklyExpected = (pl.summary.weeklyExpected || 0) + (md.summary.weeklyExpected || 0);
      const weeklyCollected = (pl.summary.weeklyCollected || 0) + (md.summary.weeklyCollected || 0);
      const weeklyRouteCollected = (pl.summary.routeCollected || 0) + (md.summary.routeCollected || 0);
      return {
        summary: {
          ...pl.summary,
          expectedDue: weeklyExpected,
          collectedAmount: weeklyCollected,
          routeCollected: weeklyRouteCollected,
          offRouteCollected: (pl.summary.offRouteCollected || 0) + (md.summary.offRouteCollected || 0),
          weeklyExpected,
          weeklyCollected,
          weeklyShortfall: (pl.summary.weeklyShortfall || 0) + (md.summary.weeklyShortfall || 0),
          shortfall: (pl.summary.shortfall || 0) + (md.summary.shortfall || 0),
          routeEfficiency: weeklyExpected > 0 ? Math.round((weeklyRouteCollected / weeklyExpected) * 100) : (weeklyRouteCollected > 0 ? 100 : 0),
          overallEfficiency: weeklyExpected > 0 ? Math.round((weeklyCollected / weeklyExpected) * 100) : (weeklyCollected > 0 ? 100 : 0),
          totalScheduledGroups: (pl.summary.totalScheduledGroups || 0) + (md.summary.totalScheduledGroups || 0),
          totalActiveBorrowers: (pl.summary.totalActiveBorrowers || 0) + (md.summary.totalActiveBorrowers || 0),
          totalLoanGiven: (pl.summary.totalLoanGiven || 0) + (md.summary.totalLoanGiven || 0),
          weeklyDisbursedAmount: (pl.summary.weeklyDisbursedAmount || 0) + (md.summary.weeklyDisbursedAmount || 0),
          weeklyDisbursedCount: (pl.summary.weeklyDisbursedCount || 0) + (md.summary.weeklyDisbursedCount || 0),
          disbursementCount: (pl.summary.disbursementCount || 0) + (md.summary.disbursementCount || 0),
          interestGiven: (pl.summary.interestGiven || 0) + (md.summary.interestGiven || 0),
          collectedPrincipal: (pl.summary.collectedPrincipal || 0) + (md.summary.collectedPrincipal || 0),
          collectedInterest: (pl.summary.collectedInterest || 0) + (md.summary.collectedInterest || 0),
          collectedSavings: (pl.summary.collectedSavings || 0) + (md.summary.collectedSavings || 0),
          docCharges: (pl.summary.docCharges || 0) + (md.summary.docCharges || 0),
          totalCollected: (pl.summary.totalCollected || 0) + (md.summary.totalCollected || 0),
          totalCash: (pl.summary.totalCash || 0) + (md.summary.totalCash || 0),
          totalDigital: (pl.summary.totalDigital || 0) + (md.summary.totalDigital || 0),
          totalExpenses: (pl.summary.totalExpenses || 0) + (md.summary.totalExpenses || 0),
          netCashflow: (pl.summary.netCashflow || 0) + (md.summary.netCashflow || 0)
        },
        days: mergedDays,
        payments: sortDescByDate([...pl.payments, ...md.payments], 'paymentDate'),
        disbursements: sortDescByDate([...pl.disbursements, ...md.disbursements], 'disbursedDate'),
        expenses: sortDescByDate([...pl.expenses, ...md.expenses], 'expenseDate')
      };
    }, filter.allowedBranchIds);

    return {
      weekStartDate,
      weekEndDate,
      ...data
    };
  }

  public static async generateWeeklyReport(filter: ReportFilter): Promise<Buffer> {
    const [data, branchScope] = await Promise.all([
      this.compileWeeklyData(filter),
      resolveReportBranchLabel(filter.branchId)
    ]);
    const s = data.summary;
    const modeLabel = String(filter.mode || 'LIVE').toUpperCase();

    const weeklyKpiRows = [
      { 'Metric': 'Branch Scope', 'Amount / Count': branchScope },
      { 'Metric': 'Week Period (Mon-Sun)', 'Amount / Count': `${data.weekStartDate} to ${data.weekEndDate}` },
      { 'Metric': 'Report Mode', 'Amount / Count': modeLabel },
      { 'Metric': 'Exported At (IST)', 'Amount / Count': formatIstDateTime(new Date()) },
      { 'Metric': 'Total Scheduled Groups', 'Amount / Count': s.totalScheduledGroups },
      { 'Metric': 'Total Active Borrowers', 'Amount / Count': s.totalActiveBorrowers },
      { 'Metric': 'Expected Due', 'Amount / Count': s.expectedDue },
      { 'Metric': 'Collected Amount (All Week Repayments)', 'Amount / Count': s.collectedAmount },
      { 'Metric': 'Receipts Count', 'Amount / Count': data.payments.length },
      { 'Metric': 'On-Route Collected', 'Amount / Count': s.routeCollected },
      { 'Metric': 'Off-Route / Late Recoveries', 'Amount / Count': s.offRouteCollected },
      { 'Metric': 'Shortfall', 'Amount / Count': s.shortfall },
      { 'Metric': 'Cash Collections', 'Amount / Count': s.totalCash },
      { 'Metric': 'Digital / Bank Collections', 'Amount / Count': s.totalDigital },
      { 'Metric': 'Total Loan Given (Principal)', 'Amount / Count': s.totalLoanGiven },
      { 'Metric': 'Total Loans Given Count', 'Amount / Count': s.disbursementCount },
      { 'Metric': 'Contractual Interest', 'Amount / Count': s.interestGiven },
      { 'Metric': 'Collected Principal', 'Amount / Count': s.collectedPrincipal },
      { 'Metric': 'Collected Interest', 'Amount / Count': s.collectedInterest },
      { 'Metric': 'Collected Savings', 'Amount / Count': s.collectedSavings },
      { 'Metric': 'Document Charges (Collected Upfront)', 'Amount / Count': s.docCharges },
      { 'Metric': 'Total Collected Inflows (Repayments + Doc Charges)', 'Amount / Count': s.totalCollected },
      { 'Metric': 'Approved Operational Expenses', 'Amount / Count': s.totalExpenses },
      { 'Metric': 'Approved Vouchers Count', 'Amount / Count': data.expenses.length },
      { 'Metric': 'Net Cashflow', 'Amount / Count': s.netCashflow },
      { 'Metric': 'Overall Route Efficiency', 'Amount / Count': `${s.routeEfficiency}%` }
    ];

    const summaryRows: any[] = data.days.map((d: any) => ({
      'Route Day': d.day,
      'Date': d.dateKey,
      'Scheduled Groups': d.groupsCount,
      'Active Borrowers': d.borrowersCount,
      'Target Expected (₹)': d.expected,
      'On-Route Collected (₹)': d.routeCollected,
      'Off-Route Recoveries (₹)': d.offRouteCollected,
      'Total Day Collected (₹)': d.collected,
      'Shortfall Balance (₹)': d.shortfall,
      'Loans Given': d.disbursedCount || 0,
      'Disbursed (₹)': d.disbursedAmount,
      'Expenses (₹)': d.expensesAmount,
      'Route Efficiency %': `${d.routeEfficiency}%`
    }));
    summaryRows.push({
      'Route Day': 'TOTAL / WEEKLY CONSOLIDATED',
      'Date': `${data.weekStartDate} to ${data.weekEndDate}`,
      'Scheduled Groups': s.totalScheduledGroups,
      'Active Borrowers': s.totalActiveBorrowers,
      'Target Expected (₹)': s.expectedDue,
      'On-Route Collected (₹)': s.routeCollected,
      'Off-Route Recoveries (₹)': s.offRouteCollected,
      'Total Day Collected (₹)': s.collectedAmount,
      'Shortfall Balance (₹)': s.shortfall,
      'Loans Given': s.disbursementCount,
      'Disbursed (₹)': s.totalLoanGiven,
      'Expenses (₹)': s.totalExpenses,
      'Route Efficiency %': `${s.routeEfficiency}%`
    });

    const groupRows: any[] = [];
    for (const d of data.days) {
      for (const g of d.groups || []) {
        groupRows.push({
          'Day': d.day,
          'Date': d.dateKey,
          'Branch': g.branchName || '',
          'Group No': formatShortGroupCode(g.groupCode) || g.groupCode,
          'Group Name': g.groupName,
          'Area': g.area || '',
          'Collector': g.collector || '',
          'Borrowers': g.borrowersCount,
          'Expected (₹)': g.expected,
          'On-Route Collected (₹)': g.collected,
          'Shortfall (₹)': g.shortfall,
          'Status': g.status
        });
      }
    }
    if (groupRows.length > 0) {
      groupRows.push({
        'Day': 'TOTAL',
        'Date': `${groupRows.length} Group Entries`,
        'Branch': '',
        'Group No': '',
        'Group Name': '',
        'Area': '',
        'Collector': '',
        'Borrowers': groupRows.reduce((acc, r) => acc + (Number(r['Borrowers']) || 0), 0),
        'Expected (₹)': groupRows.reduce((acc, r) => acc + (Number(r['Expected (₹)']) || 0), 0),
        'On-Route Collected (₹)': groupRows.reduce((acc, r) => acc + (Number(r['On-Route Collected (₹)']) || 0), 0),
        'Shortfall (₹)': groupRows.reduce((acc, r) => acc + (Number(r['Shortfall (₹)']) || 0), 0),
        'Status': ''
      });
    }

    const paymentRows = buildPaymentExportRows(data.payments);
    const expRows = buildExpenseExportRows(data.expenses);

    const wb = new ExcelJS.Workbook();
    appendSimpleExcelSheet(wb, 'Weekly KPI Summary', weeklyKpiRows);
    appendSimpleExcelSheet(wb, 'Weekly Route Breakdown', summaryRows);
    appendSimpleExcelSheet(wb, 'Route Groups Register', groupRows.length > 0 ? groupRows : [{ 'Info': 'No scheduled groups' }]);
    appendSimpleExcelSheet(wb, 'Collections', paymentRows.length > 0 ? paymentRows : [{ 'Info': 'No collections this week' }]);
    appendGroupedDisbursementsSheet(wb, data.disbursements, 'No disbursements this week');
    appendSimpleExcelSheet(wb, 'Expenses', expRows.length > 0 ? expRows : [{ 'Info': 'No expenses this week' }]);

    const buf = await wb.xlsx.writeBuffer();
    return Buffer.from(buf);
  }

  // 3. Monthly Report Compiler & Excel Export
  public static async compileMonthlyData(filter: ReportFilter) {
    const istNow = new Date(Date.now() + 5.5 * 3600 * 1000);
    const year = Number(filter.year) || istNow.getUTCFullYear();
    const month = Number(filter.month) || (istNow.getUTCMonth() + 1);
    const { startOfMonth, endOfMonth, startDateKey, endDateKey } = getUtcMonthBounds(year, month);

    const rawMode = String(filter.mode || 'LIVE').toUpperCase();
    const monthlyMode: 'LIVE' | 'OVERDUE' | 'ALL' =
      rawMode === 'OVERDUE' || rawMode === 'ALL' ? (rawMode as 'OVERDUE' | 'ALL') : 'LIVE';

    const collectorUserMap = await getCollectorUserMap();
    const compileTenant = async (scopedBranchId: any) => {
      const baseQuery: any = {};
      if (scopedBranchId) baseQuery.branchId = scopedBranchId;
      const statusFilter = filter.status && filter.status !== 'ALL' ? String(filter.status) : '';
      const staffCriteria = await resolveStaffCriteria(filter.staffId);

      let instLoanScope: any = null;
      if (staffCriteria || statusFilter) {
        const matchedLoans = await Loan.find(baseQuery).select('_id status assignedStaffId assignedStaffName groupId').lean();
        instLoanScope = matchedLoans
          .filter((l: any) => matchesLoanCriteria(l, staffCriteria, statusFilter))
          .map((l: any) => l._id);
      }

      const [rawLoansDisbursed, rawPayments, rawExpenses, closedLoansCount] = await Promise.all([
        Loan.find({
          ...baseQuery,
          status: { $in: DISBURSED_LOAN_STATUSES },
          disbursedDate: { $gte: startOfMonth, $lte: endOfMonth }
        })
          .populate('customerId', 'name phone')
          .populate('groupId', 'name collectionDay groupCode staffId staffName')
          .populate('branchId', 'name')
          .sort({ disbursedDate: -1, createdAt: -1 })
          .lean(),
        Payment.find({
          ...baseQuery,
          isReversed: false,
          paymentDate: { $gte: startOfMonth, $lte: endOfMonth }
        })
          .populate('customerId', 'name phone')
          .populate('groupId', 'name collectionDay groupCode staffId staffName')
          .populate('collectorId', 'name')
          .populate('loanId', 'loanNumber status assignedStaffId assignedStaffName groupId')
          .populate('branchId', 'name')
          .sort({ paymentDate: -1, createdAt: -1 })
          .lean(),
        Expense.find({
          ...baseQuery,
          expenseDate: { $gte: startOfMonth, $lte: endOfMonth },
          status: 'APPROVED'
        })
          .populate('branchId', 'name')
          .sort({ expenseDate: -1, createdAt: -1 })
          .lean(),
        Loan.countDocuments({
          ...baseQuery,
          ...(instLoanScope ? { _id: { $in: instLoanScope } } : {}),
          closedDate: { $gte: startOfMonth, $lte: endOfMonth },
          status: { $in: ['CLOSED', 'SETTLED'] }
        })
      ]);

      const loansDisbursed = rawLoansDisbursed.filter((l: any) => matchesLoanCriteria(l, staffCriteria, statusFilter));
      const { payments: mergedMonthlyPayments } = await augmentPaymentsWithLedgerReceipts(
        baseQuery,
        rawPayments,
        startOfMonth,
        endOfMonth,
        undefined,
        { populateRefs: true }
      );
      const payments = enrichPaymentCollectors(
        mergedMonthlyPayments.filter((p: any) => matchesPaymentCriteria(p, staffCriteria, statusFilter)),
        collectorUserMap
      )
        .map((p: any) => ({ ...p, loanNumber: p.loanId?.loanNumber || p.loanNumber || '', loanId: p.loanId?._id || p.loanId }))
        .filter(isInflowPayment);
      const expenses = statusFilter
        ? []
        : rawExpenses.filter((e: any) => !isTakeToCoverEntry(e) && matchesExpenseCriteria(e, staffCriteria));

      const totalPrincipalDisbursed = loansDisbursed.reduce((sum, l) => sum + (l.principal || 0), 0);
      const totalDocCharges = loansDisbursed.reduce((sum, l) => sum + (l.docCharges || 0), 0);
      const totalInterestGiven = loansDisbursed.reduce((sum, l) => sum + (l.interestAmount || 0), 0);
      const totalSavingsCollected = loansDisbursed.reduce((sum, l) => sum + (l.savingsAmount || 0), 0);
      const totalCollected = payments.reduce((sum, p) => sum + (p.amount || 0), 0);
      const totalCash = payments.filter(p => p.paymentMethod === 'CASH').reduce((sum, p) => sum + (p.amount || 0), 0);
      const totalDigital = payments
        .filter(p => !NON_DIGITAL_PAYMENT_METHODS.has(String(p.paymentMethod || 'CASH').toUpperCase()))
        .reduce((sum, p) => sum + (p.amount || 0), 0);
      const totalExpenses = expenses.reduce((sum, e) => sum + (e.amount || 0), 0);
      const { collectedPrincipal, collectedInterest, collectedSavings } = await calculatePaymentBreakdown(payments);

      const monthlyRangeMetrics = await fetchAndComputeRangeInstallmentMetrics({
        baseQuery,
        staffCriteria,
        statusFilter,
        paymentsInRange: payments,
        rangeStart: startOfMonth,
        rangeEnd: endOfMonth,
        rangeStartDateKey: startDateKey,
        rangeEndDateKey: endDateKey,
        collectionMode: monthlyMode
      });
      const targetToCollect = monthlyRangeMetrics.expectedDue;
      const monthlyShortfall = monthlyRangeMetrics.shortfall;

      // Build day-by-day activity map across the month
      const dayMap = new Map<string, any>();
      const ensureDay = (dk: string) => {
        if (!dayMap.has(dk)) {
          const dUtc = new Date(`${dk}T12:00:00.000Z`);
          dayMap.set(dk, {
            dateKey: dk,
            weekday: DAY_NAMES_UTC[dUtc.getUTCDay()] || '',
            collectionCount: 0,
            collectedAmount: 0,
            cashAmount: 0,
            digitalAmount: 0,
            disbursementCount: 0,
            disbursedAmount: 0,
            docCharges: 0,
            expenseCount: 0,
            expensesAmount: 0,
            expectedDue: 0,
            shortfall: 0,
            netCashflow: 0
          });
        }
        return dayMap.get(dk)!;
      };

      for (const p of payments) {
        const dk = getUtcDayBounds(p.paymentDate).dateKey;
        const row = ensureDay(dk);
        row.collectionCount += 1;
        row.collectedAmount += p.amount || 0;
        if (p.paymentMethod === 'CASH') row.cashAmount += p.amount || 0;
        else if (!NON_DIGITAL_PAYMENT_METHODS.has(String(p.paymentMethod || '').toUpperCase())) row.digitalAmount += p.amount || 0;
      }
      for (const l of loansDisbursed) {
        if (!l.disbursedDate) continue;
        const dk = getUtcDayBounds(l.disbursedDate).dateKey;
        const row = ensureDay(dk);
        row.disbursementCount += 1;
        row.disbursedAmount += l.principal || 0;
        row.docCharges += l.docCharges || 0;
      }
      for (const e of expenses) {
        if (!e.expenseDate) continue;
        const dk = getUtcDayBounds(e.expenseDate).dateKey;
        const row = ensureDay(dk);
        row.expenseCount += 1;
        row.expensesAmount += e.amount || 0;
      }
      for (const [dk, m] of monthlyRangeMetrics.byDay.entries()) {
        const row = ensureDay(dk);
        row.expectedDue += m.expectedDue;
        row.shortfall += m.shortfall;
      }

      const dailyBreakdown = Array.from(dayMap.values())
        .map(r => ({
          ...r,
          netCashflow: (r.collectedAmount + r.docCharges) - r.disbursedAmount - r.expensesAmount
        }))
        .sort((a, b) => a.dateKey.localeCompare(b.dateKey));

      return {
        loansDisbursed,
        payments,
        expenses,
        dailyBreakdown,
        summary: {
          expectedDue: targetToCollect,
          collectedAmount: totalCollected,
          shortfall: monthlyShortfall,
          totalLoanGiven: totalPrincipalDisbursed,
          disbursementCount: loansDisbursed.length,
          interestGiven: totalInterestGiven,
          collectedPrincipal,
          collectedInterest,
          collectedSavings,
          docCharges: totalDocCharges,
          totalCollected: totalCollected + totalDocCharges,
          totalCash,
          totalDigital,
          totalPrincipalDisbursed,
          totalSavingsCollected,
          targetToCollect,
          totalExpenses,
          closedLoansCount
        }
      };
    };

    const data = await runScopedByTenant(filter.branchId, compileTenant, (pl, md) => {
      const mergedSummary = { ...pl.summary };
      for (const k of Object.keys(pl.summary) as Array<keyof typeof pl.summary>) {
        mergedSummary[k] = (pl.summary[k] || 0) + (md.summary[k] || 0);
      }
      const dayMap = new Map<string, any>();
      for (const row of [...pl.dailyBreakdown, ...md.dailyBreakdown]) {
        const existing = dayMap.get(row.dateKey);
        if (!existing) {
          dayMap.set(row.dateKey, { ...row });
        } else {
          existing.collectionCount += row.collectionCount;
          existing.collectedAmount += row.collectedAmount;
          existing.cashAmount += row.cashAmount;
          existing.digitalAmount += row.digitalAmount;
          existing.disbursementCount += row.disbursementCount;
          existing.disbursedAmount += row.disbursedAmount;
          existing.docCharges += row.docCharges;
          existing.expenseCount += row.expenseCount;
          existing.expensesAmount += row.expensesAmount;
          existing.expectedDue += row.expectedDue;
          existing.shortfall += row.shortfall;
          existing.netCashflow += row.netCashflow;
        }
      }
      return {
        loansDisbursed: sortDescByDate([...pl.loansDisbursed, ...md.loansDisbursed], 'disbursedDate'),
        payments: sortDescByDate([...pl.payments, ...md.payments], 'paymentDate'),
        expenses: sortDescByDate([...pl.expenses, ...md.expenses], 'expenseDate'),
        dailyBreakdown: Array.from(dayMap.values()).sort((a, b) => a.dateKey.localeCompare(b.dateKey)),
        summary: mergedSummary
      };
    }, filter.allowedBranchIds);

    const recoveryPercentage = data.summary.targetToCollect > 0
      ? Math.round((data.summary.collectedAmount / data.summary.targetToCollect) * 100)
      : (data.summary.collectedAmount > 0 ? 100 : 0);
    const netCashflow = data.summary.totalCollected - (data.summary.totalPrincipalDisbursed + data.summary.totalExpenses);

    return {
      year,
      month,
      monthName: new Date(Date.UTC(year, month - 1, 1)).toLocaleString('en-US', { month: 'long', timeZone: 'UTC' }),
      startDate: startDateKey,
      endDate: endDateKey,
      summary: {
        ...data.summary,
        recoveryPercentage,
        netOperationalSurplus: netCashflow,
        netCashflow
      },
      dailyBreakdown: data.dailyBreakdown,
      payments: data.payments,
      loansDisbursed: data.loansDisbursed,
      expenses: data.expenses
    };
  }

  public static async generateMonthlyReport(filter: ReportFilter): Promise<Buffer> {
    const [data, branchScope] = await Promise.all([
      this.compileMonthlyData(filter),
      resolveReportBranchLabel(filter.branchId)
    ]);
    const s = data.summary;
    const modeLabel = String(filter.mode || 'LIVE').toUpperCase();

    const summary = [
      { 'Metric': 'Branch Scope', 'Value': branchScope },
      { 'Metric': 'Reporting Month', 'Value': `${data.monthName} ${data.year}` },
      { 'Metric': 'Report Mode', 'Value': modeLabel },
      { 'Metric': 'Exported At (IST)', 'Value': formatIstDateTime(new Date()) },
      { 'Metric': 'Expected Due (Target to Collect)', 'Value': s.targetToCollect },
      { 'Metric': 'Collected Amount (Repayments)', 'Value': s.collectedAmount },
      { 'Metric': 'Receipts Count', 'Value': data.payments.length },
      { 'Metric': 'Monthly Shortfall', 'Value': s.shortfall },
      { 'Metric': 'Cash Collections', 'Value': s.totalCash },
      { 'Metric': 'Digital / Bank Collections', 'Value': s.totalDigital },
      { 'Metric': 'Total Loan Given (Principal)', 'Value': s.totalPrincipalDisbursed },
      { 'Metric': 'Total Loans Given Count', 'Value': s.disbursementCount },
      { 'Metric': 'Closed / Settled Loans Count', 'Value': s.closedLoansCount },
      { 'Metric': 'Contractual Interest', 'Value': s.interestGiven },
      { 'Metric': 'Collected Principal', 'Value': s.collectedPrincipal },
      { 'Metric': 'Collected Interest', 'Value': s.collectedInterest },
      { 'Metric': 'Collected Savings', 'Value': s.collectedSavings },
      { 'Metric': 'Document Charges (Collected Upfront)', 'Value': s.docCharges },
      { 'Metric': 'Total Collected Inflows (Repayments + Doc Charges)', 'Value': s.totalCollected },
      { 'Metric': 'Approved Operational Expenses', 'Value': s.totalExpenses },
      { 'Metric': 'Approved Vouchers Count', 'Value': data.expenses.length },
      { 'Metric': 'Recovery Efficiency', 'Value': `${s.recoveryPercentage}%` },
      { 'Metric': 'Net Monthly Operating Surplus', 'Value': s.netOperationalSurplus }
    ];

    const dailyRows: Array<Record<string, any>> = data.dailyBreakdown.map((d: any) => ({
      'Date': d.dateKey,
      'Day': d.weekday,
      'Receipts': d.collectionCount,
      'Collections (₹)': d.collectedAmount,
      'Cash (₹)': d.cashAmount,
      'Digital (₹)': d.digitalAmount,
      'Loans Given': d.disbursementCount,
      'Disbursed (₹)': d.disbursedAmount,
      'Doc Charges (₹)': d.docCharges,
      'Expenses (₹)': d.expensesAmount,
      'Scheduled Due (₹)': d.expectedDue,
      'Shortfall (₹)': d.shortfall,
      'Net Day Cashflow (₹)': d.netCashflow
    }));
    if (dailyRows.length > 0) {
      dailyRows.push({
        'Date': 'TOTAL',
        'Day': `${dailyRows.length} Days`,
        'Receipts': dailyRows.reduce((acc, r) => acc + (Number(r['Receipts']) || 0), 0),
        'Collections (₹)': dailyRows.reduce((acc, r) => acc + (Number(r['Collections (₹)']) || 0), 0),
        'Cash (₹)': dailyRows.reduce((acc, r) => acc + (Number(r['Cash (₹)']) || 0), 0),
        'Digital (₹)': dailyRows.reduce((acc, r) => acc + (Number(r['Digital (₹)']) || 0), 0),
        'Loans Given': dailyRows.reduce((acc, r) => acc + (Number(r['Loans Given']) || 0), 0),
        'Disbursed (₹)': dailyRows.reduce((acc, r) => acc + (Number(r['Disbursed (₹)']) || 0), 0),
        'Doc Charges (₹)': dailyRows.reduce((acc, r) => acc + (Number(r['Doc Charges (₹)']) || 0), 0),
        'Expenses (₹)': dailyRows.reduce((acc, r) => acc + (Number(r['Expenses (₹)']) || 0), 0),
        'Scheduled Due (₹)': dailyRows.reduce((acc, r) => acc + (Number(r['Scheduled Due (₹)']) || 0), 0),
        'Shortfall (₹)': dailyRows.reduce((acc, r) => acc + (Number(r['Shortfall (₹)']) || 0), 0),
        'Net Day Cashflow (₹)': dailyRows.reduce((acc, r) => acc + (Number(r['Net Day Cashflow (₹)']) || 0), 0)
      });
    }

    const paymentRows = buildPaymentExportRows(data.payments);
    const expRows = buildExpenseExportRows(data.expenses);

    const wb = new ExcelJS.Workbook();
    appendSimpleExcelSheet(wb, 'Monthly Financial Summary', summary);
    appendSimpleExcelSheet(wb, 'Day-Wise Breakdown', dailyRows.length > 0 ? dailyRows : [{ 'Info': 'No activity in this month' }]);
    appendSimpleExcelSheet(wb, 'Collections', paymentRows.length > 0 ? paymentRows : [{ 'Info': 'No collections in this month' }]);
    appendGroupedDisbursementsSheet(wb, data.loansDisbursed, 'No loans disbursed in this month');
    appendSimpleExcelSheet(wb, 'Expenses', expRows.length > 0 ? expRows : [{ 'Info': 'No expenses in this month' }]);

    const buf = await wb.xlsx.writeBuffer();
    return Buffer.from(buf);
  }

  // 4. Pending EMI Report Excel Export (Strict Canonical Alignment with Pending Page)
  public static async generatePendingEmiReport(filter: ReportFilter): Promise<Buffer> {
    const baseOpts = {
      weekday: filter.collectionDay && filter.collectionDay !== 'ALL' ? filter.collectionDay : undefined,
      staffId: filter.staffId && filter.staffId !== 'ALL' ? filter.staffId : undefined,
      status: filter.status && filter.status !== 'ALL' ? filter.status : undefined,
      startDate: filter.startDate,
      endDate: filter.endDate
    };
    const [result, branchScope] = await Promise.all([
      runScopedByTenant(
        filter.branchId,
        (scopedBranchId) => getPendingOverdueRegister({ ...baseOpts, branchId: scopedBranchId }),
        (plRes, mdRes) => ({
          followUps: [...plRes.followUps, ...mdRes.followUps],
          summary: {
            ...plRes.summary,
            totalActualPending: (plRes.summary.totalActualPending || 0) + (mdRes.summary.totalActualPending || 0),
            totalBalancePending: (plRes.summary.totalBalancePending || 0) + (mdRes.summary.totalBalancePending || 0),
            totalCustomerKnown: (plRes.summary.totalCustomerKnown || 0) + (mdRes.summary.totalCustomerKnown || 0),
            totalRecords: (plRes.summary.totalRecords || 0) + (mdRes.summary.totalRecords || 0),
            totalOverdueCount: (plRes.summary.totalOverdueCount || 0) + (mdRes.summary.totalOverdueCount || 0),
            totalLiveOdCount: (plRes.summary.totalLiveOdCount || 0) + (mdRes.summary.totalLiveOdCount || 0),
            totalClosedOdCount: (plRes.summary.totalClosedOdCount || 0) + (mdRes.summary.totalClosedOdCount || 0),
            totalBadDebtsCount: (plRes.summary.totalBadDebtsCount || 0) + (mdRes.summary.totalBadDebtsCount || 0),
            totalBadDebtsAmount: (plRes.summary.totalBadDebtsAmount || 0) + (mdRes.summary.totalBadDebtsAmount || 0),
            totalSavings: (plRes.summary.totalSavings || 0) + (mdRes.summary.totalSavings || 0)
          }
        }),
        filter.allowedBranchIds
      ),
      resolveReportBranchLabel(filter.branchId)
    ]);

    const searchQ = String(filter.search || '').trim().toLowerCase();
    const filteredFollowUps = searchQ
      ? result.followUps.filter((f: any) =>
          [
            f.customerName,
            f.customerPhone,
            f.nomineeName,
            f.nomineePhone,
            f.groupName,
            f.staffName,
            f.loanNumber,
            formatShortLoanNumber(f.loanNumber || ''),
            f.remarks
          ]
            .filter(Boolean)
            .some((v) => String(v).toLowerCase().includes(searchQ))
        )
      : result.followUps;

    const formatPendingEmiStatus = (rawSt?: string | null): string => {
      const s = String(rawSt || '').trim().toUpperCase();
      if (s === 'LIVE_OD') return 'PENDING';
      if (s === 'CLOSED_OD') return 'OVERDUE';
      if (s === 'BAD_DEBT') return 'BAD DEBTS';
      return formatExportLoanStatus(rawSt);
    };

    const kpiRows = [
      { 'Metric': 'Branch Scope', 'Value': branchScope },
      { 'Metric': 'Route Day Filter', 'Value': filter.collectionDay || 'ALL' },
      { 'Metric': 'Status Filter', 'Value': filter.status || 'ALL' },
      ...(searchQ ? [{ 'Metric': 'Search Filter', 'Value': String(filter.search).trim() }] : []),
      { 'Metric': 'Exported At (IST)', 'Value': formatIstDateTime(new Date()) },
      { 'Metric': 'Total Overdue Borrowers', 'Value': filteredFollowUps.length },
      { 'Metric': 'LIVE OD Count', 'Value': filteredFollowUps.filter((f: any) => String(f.status || '').toUpperCase() === 'LIVE_OD').length },
      { 'Metric': 'CLOSED OD Count', 'Value': filteredFollowUps.filter((f: any) => String(f.status || '').toUpperCase() === 'CLOSED_OD').length },
      { 'Metric': 'BAD DEBTS Count', 'Value': filteredFollowUps.filter((f: any) => String(f.status || '').toUpperCase() === 'BAD_DEBT').length },
      { 'Metric': 'Total Actual Pending (₹)', 'Value': filteredFollowUps.reduce((s: number, f: any) => s + Number(f.actualPending || 0), 0) },
      { 'Metric': 'Total Balance Pending (₹)', 'Value': filteredFollowUps.reduce((s: number, f: any) => s + Number(f.balancePending || 0), 0) },
      { 'Metric': 'Total Customer Known Due (₹)', 'Value': filteredFollowUps.reduce((s: number, f: any) => s + Number(f.customerKnown ?? f.actualPending ?? 0), 0) },
      { 'Metric': 'Total Bad Debts Principal (₹)', 'Value': result.summary.totalBadDebtsAmount || 0 },
      { 'Metric': 'Total Savings Accumulated (₹)', 'Value': filteredFollowUps.reduce((s: number, f: any) => s + Number(f.totalSavings || 0), 0) }
    ];

    const rows: Array<Record<string, any>> = filteredFollowUps.map((f: any, idx: number) => {
      const cnt = f.overdueWeeks || 1;
      const isMon = String(f.repaymentFrequency || '').toUpperCase() === 'MONTHLY' || String(f.collectionDay || '').toUpperCase() === 'MONTHLY';
      return {
        'S.No': idx + 1,
        'Branch': f.branchName || '',
        'Loan Account': formatShortLoanNumber(f.loanNumber || '') || '-',
        'Borrower Name': f.customerName || '',
        'Group Name': f.groupName || '',
        'Route Day': f.collectionDay || '',
        'Primary Phone': f.customerPhone || '',
        'Nominee Name': f.nomineeName || '-',
        'Nominee Phone': f.nomineePhone || '-',
        'Principal (₹)': Number(f.principal || 0),
        'Total Savings (₹)': Number(f.totalSavings || 0),
        'Overdue Period': `${cnt}${isMon ? 'M' : 'W'} (${cnt} ${isMon ? (cnt === 1 ? 'Month' : 'Months') : (cnt === 1 ? 'Week' : 'Weeks')})`,
        'Actual Pending Amount (₹)': Number(f.actualPending || 0),
        'Balance Pending (₹)': Number(f.balancePending || 0),
        'Customer Known Due (₹)': Number(f.customerKnown ?? f.actualPending ?? 0),
        'Next Follow-Up (IST)': f.nextFollowUpDate ? formatIstDmy(f.nextFollowUpDate) : '-',
        'Assigned Staff': f.staffName || 'Staff',
        'Staff Remarks': f.remarks || 'Follow-up pending',
        'Status': formatPendingEmiStatus(f.status)
      };
    });

    if (rows.length > 0) {
      rows.push({
        'S.No': '',
        'Branch': '',
        'Loan Account': '',
        'Borrower Name': `TOTAL (${rows.length} Borrowers)`,
        'Group Name': '',
        'Route Day': '',
        'Primary Phone': '',
        'Nominee Name': '',
        'Nominee Phone': '',
        'Principal (₹)': rows.reduce((s, r) => s + (Number(r['Principal (₹)']) || 0), 0),
        'Total Savings (₹)': rows.reduce((s, r) => s + (Number(r['Total Savings (₹)']) || 0), 0),
        'Overdue Period': '',
        'Actual Pending Amount (₹)': rows.reduce((s, r) => s + (Number(r['Actual Pending Amount (₹)']) || 0), 0),
        'Balance Pending (₹)': rows.reduce((s, r) => s + (Number(r['Balance Pending (₹)']) || 0), 0),
        'Customer Known Due (₹)': rows.reduce((s, r) => s + (Number(r['Customer Known Due (₹)']) || 0), 0),
        'Next Follow-Up (IST)': '',
        'Assigned Staff': '',
        'Staff Remarks': '',
        'Status': ''
      });
    }

    const wb = new ExcelJS.Workbook();
    appendSimpleExcelSheet(wb, 'KPI Summary', kpiRows);
    appendSimpleExcelSheet(wb, 'Pending EMI Follow-Up', rows.length > 0 ? rows : [{ 'Info': 'No pending EMI records found' }]);
    const buf = await wb.xlsx.writeBuffer();
    return Buffer.from(buf);
  }

  public static invalidateInterestEarnedCache(branchId?: any): void {
    invalidatePnlCache(branchId);
  }

  // Lightweight Dashboard helper: computes exact P&L interestEarned without populates or row allocations
  public static async compileInterestEarnedFast(filter: { branchId?: string; endDate?: string; cutoffAt?: Date; excludeLoanIds?: string[]; forceRefresh?: boolean }): Promise<number> {
    const useCache = process.env.NODE_ENV !== 'test' && !filter.forceRefresh && !(filter.excludeLoanIds && filter.excludeLoanIds.length > 0);
    const cacheKey = `${filter.branchId || 'ALL'}|${filter.endDate || 'ALL'}|${filter.cutoffAt ? filter.cutoffAt.getTime() : 'FULL'}`;
    if (useCache) {
      const cached = interestEarnedCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        return cached.value;
      }
      const inFlight = interestEarnedInFlight.get(cacheKey);
      if (inFlight) {
        return inFlight;
      }
    }

    const computePromise = (async (): Promise<number> => {
      if (filter.branchId) {
        return withTenant(String(filter.branchId), () => this._compileInterestEarnedForTenant(filter));
      }
      const activeBranches = await getCachedActiveBranches();
      const branchesToCompile = activeBranches.filter((b: any) => isBranchTenantReady(b));
      if (branchesToCompile.length === 0) {
        return withPrimary(() => this._compileInterestEarnedForTenant(filter));
      }
      const totals = await Promise.all(
        branchesToCompile.map((b: any) =>
          withTenant(String(b._id), () => this._compileInterestEarnedForTenant({ ...filter, branchId: String(b._id) }))
        )
      );
      return totals.reduce((s, n) => s + (Number(n) || 0), 0);
    })();

    if (useCache) {
      interestEarnedInFlight.set(cacheKey, computePromise);
    }

    try {
      const value = await computePromise;
      if (useCache) {
        interestEarnedCache.set(cacheKey, { value, expiresAt: Date.now() + INTEREST_EARNED_CACHE_TTL_MS });
      }
      return value;
    } finally {
      if (useCache) {
        interestEarnedInFlight.delete(cacheKey);
      }
    }
  }

  private static async _compileInterestEarnedForTenant(filter: { branchId?: string; endDate?: string; cutoffAt?: Date; excludeLoanIds?: string[] }): Promise<number> {
    const baseQuery: any = {};
    if (filter.branchId) baseQuery.branchId = filter.branchId;

    let s: Date | null = null;
    let e: Date | null = null;
    if (filter.endDate) {
      s = getUtcDayBounds('1970-01-01').startOfDay;
      e = getUtcDayBounds(filter.endDate).endOfDay;
    }

    const loanSelect = '_id status totalPaid principal interestAmount savingsAmount';
    const paymentSelect = '_id loanId paymentDate amount paymentMethod allocations receiptNumber remarks';
    const instSelect = 'loanId installmentNumber allocatedPrincipal allocatedInterest allocatedSavings';

    const rawLoans = await Loan.find({ ...baseQuery, status: { $in: DISBURSED_LOAN_STATUSES } })
      .select(loanSelect)
      .lean();
    const excludeSet = filter.excludeLoanIds?.length ? new Set(filter.excludeLoanIds.map(String)) : null;
    const loans = excludeSet ? rawLoans.filter((l: any) => !excludeSet.has(String(l._id))) : rawLoans;
    if (loans.length === 0) return 0;

    const scopedLoanIds = loans.map((l: any) => l._id);
    const cutoffAt = filter.cutoffAt ? new Date(filter.cutoffAt) : null;
    const cutoffDayStart = cutoffAt
      ? getUtcDayBounds(filter.endDate || new Date(cutoffAt.getTime() + 5.5 * 3600 * 1000).toISOString().split('T')[0]).startOfDay
      : null;

    const periodCond: any[] = s && e
      ? [
          { $gte: ['$paymentDate', s] },
          { $lte: ['$paymentDate', e] },
          ...(cutoffAt && cutoffDayStart
            ? [
                {
                  $or: [
                    { $lt: ['$paymentDate', cutoffDayStart] },
                    { $lte: ['$createdAt', cutoffAt] },
                    {
                      $and: [
                        { $eq: [{ $ifNull: ['$collectorId', null] }, null] },
                        { $regexMatch: { input: { $ifNull: ['$receiptNumber', ''] }, regex: '^RCP-', options: 'i' } }
                      ]
                    }
                  ]
                }
              ]
            : [])
        ]
      : [];
    const instCandDateCond: any[] = s && e
      ? [{
          $or: [
            { $and: [{ $gte: ['$paidDate', s] }, { $lte: ['$paidDate', e] }] },
            { $and: [{ $eq: [{ $ifNull: ['$paidDate', null] }, null] }, { $gte: ['$dueDate', s] }, { $lte: ['$dueDate', e] }] }
          ]
        }]
      : [];
    const synthPaidDateCond: any[] = s && e
      ? [{ $gte: ['$paidDate', s] }, { $lte: ['$paidDate', e] }]
      : [];

    const allocTotExpr = {
      $ifNull: [
        '$$a.amount',
        {
          $add: [
            { $ifNull: ['$$a.principalPortion', 0] },
            { $ifNull: ['$$a.interestPortion', 0] },
            { $ifNull: ['$$a.savingsPortion', 0] }
          ]
        }
      ]
    };
    const allocPortSumExpr = {
      $add: [
        { $ifNull: ['$$a.principalPortion', 0] },
        { $ifNull: ['$$a.interestPortion', 0] },
        { $ifNull: ['$$a.savingsPortion', 0] }
      ]
    };

    const [payAgg, instAgg] = await Promise.all([
      Payment.aggregate([
        { $match: { loanId: { $in: scopedLoanIds }, isReversed: false } },
        {
          $project: {
            loanId: 1,
            amount: { $ifNull: ['$amount', 0] },
            isDiscount: { $eq: [{ $toUpper: { $ifNull: ['$paymentMethod', ''] } }, 'DISCOUNT'] },
            inPeriod: periodCond.length > 0 ? { $and: periodCond } : { $literal: true },
            allocs: { $ifNull: ['$allocations', []] }
          }
        },
        {
          $project: {
            loanId: 1,
            amount: 1,
            isDiscount: 1,
            inPeriod: 1,
            allocCount: { $size: '$allocs' },
            payInterestSum: {
              $sum: {
                $map: {
                  input: '$allocs',
                  as: 'a',
                  in: {
                    $cond: [
                      {
                        $and: [
                          { $gt: [allocTotExpr, 0] },
                          { $eq: [allocPortSumExpr, allocTotExpr] },
                          { $gt: [allocPortSumExpr, 0] }
                        ]
                      },
                      { $ifNull: ['$$a.interestPortion', 0] },
                      0
                    ]
                  }
                }
              }
            },
            badAllocCount: {
              $size: {
                $filter: {
                  input: '$allocs',
                  as: 'a',
                  cond: {
                    $and: [
                      { $gt: [allocTotExpr, 0] },
                      {
                        $not: [
                          {
                            $and: [
                              { $eq: [allocPortSumExpr, allocTotExpr] },
                              { $gt: [allocPortSumExpr, 0] }
                            ]
                          }
                        ]
                      }
                    ]
                  }
                }
              }
            }
          }
        },
        {
          $group: {
            _id: '$loanId',
            allRealTotal: { $sum: '$amount' },
            periodAllocInterest: {
              $sum: { $cond: [{ $and: ['$inPeriod', { $not: '$isDiscount' }] }, '$payInterestSum', 0] }
            },
            needsFallback: {
              $max: {
                $cond: [
                  {
                    $and: [
                      '$inPeriod',
                      { $not: '$isDiscount' },
                      { $or: [{ $eq: ['$allocCount', 0] }, { $gt: ['$badAllocCount', 0] }] }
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
      Installment.aggregate([
        { $match: { loanId: { $in: scopedLoanIds }, paidAmount: { $gt: 0 } } },
        {
          $group: {
            _id: '$loanId',
            instPaidSum: { $sum: { $ifNull: ['$paidAmount', 0] } },
            instInPeriodCandCount: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $not: [{ $in: ['$status', ['DISCOUNT', 'WAIVED']] }] },
                      ...instCandDateCond
                    ]
                  },
                  1,
                  0
                ]
              }
            },
            nullPaidDateCount: {
              $sum: {
                $cond: [
                  { $and: [{ $ne: ['$status', 'DISCOUNT'] }, { $eq: [{ $ifNull: ['$paidDate', null] }, null] }] },
                  1,
                  0
                ]
              }
            },
            synthInterest: {
              $sum: {
                $cond: [
                  { $and: [{ $ne: ['$status', 'DISCOUNT'] }, ...synthPaidDateCond] },
                  {
                    $min: [
                      { $max: [0, { $ifNull: ['$allocatedInterest', 0] }] },
                      {
                        $max: [
                          0,
                          {
                            $subtract: [
                              { $ifNull: ['$paidAmount', 0] },
                              { $max: [0, { $ifNull: ['$allocatedPrincipal', 0] }] }
                            ]
                          }
                        ]
                      }
                    ]
                  },
                  0
                ]
              }
            }
          }
        }
      ])
    ]);

    const payAggMap = new Map<string, any>(payAgg.map((r: any) => [String(r._id), r]));
    const instAggMap = new Map<string, any>(instAgg.map((r: any) => [String(r._id), r]));

    let grandI = 0;
    const fallbackLoanIds: any[] = [];

    for (const l of loans as any[]) {
      const lid = String(l._id);
      const pStat = payAggMap.get(lid);
      const iStat = instAggMap.get(lid);
      const realTotal = pStat ? Number(pStat.allRealTotal) || 0 : 0;

      if (pStat?.needsFallback) {
        fallbackLoanIds.push(l._id);
        continue;
      }

      const hasUncoveredInPeriod = Boolean(
        iStat &&
        iStat.instInPeriodCandCount > 0 &&
        Number(iStat.instPaidSum || 0) > realTotal + 0.01
      );

      if (hasUncoveredInPeriod) {
        if (realTotal === 0 && !(s && e && iStat.nullPaidDateCount > 0)) {
          const isClosedOrSettled = ['CLOSED', 'SETTLED'].includes(String(l.status || '').toUpperCase());
          const loanTotalPaid = Number(l.totalPaid);
          if (!(isClosedOrSettled && Number.isFinite(loanTotalPaid) && realTotal >= loanTotalPaid - 0.01)) {
            grandI += Number(iStat.synthInterest) || 0;
          }
        } else {
          fallbackLoanIds.push(l._id);
        }
        continue;
      }

      if (pStat?.periodAllocInterest) {
        grandI += Number(pStat.periodAllocInterest) || 0;
      }
    }

    if (fallbackLoanIds.length === 0) {
      return grandI;
    }

    const fallbackLoans = loans.filter((l: any) => fallbackLoanIds.some((id) => String(id) === String(l._id)));
    const fallbackPayQuery: any = { loanId: { $in: fallbackLoanIds }, isReversed: false };
    if (s && e) fallbackPayQuery.paymentDate = { $gte: s, $lte: e };
    if (cutoffAt && cutoffDayStart) {
      fallbackPayQuery.$or = [
        { paymentDate: { $lt: cutoffDayStart } },
        { createdAt: { $lte: cutoffAt } },
        { receiptNumber: { $regex: /^RCP-/i }, collectorId: null }
      ];
    }

    const payments = await Payment.find(fallbackPayQuery).select(paymentSelect).sort({ paymentDate: 1, _id: 1 }).lean();

    const paymentsByFallbackLoan = new Map<string, any[]>();
    for (const p of payments) {
      const lid = String(p.loanId);
      let arr = paymentsByFallbackLoan.get(lid);
      if (!arr) {
        arr = [];
        paymentsByFallbackLoan.set(lid, arr);
      }
      arr.push(p);
    }

    const cleanMixedLoanIds: any[] = [];
    const fullFallbackLoanIds: any[] = [];
    const fullFallbackPayments: any[] = [];
    const cleanTouchedInstIdSet = new Set<string>();

    for (const fl of fallbackLoans as any[]) {
      const lid = String(fl._id);
      const lPays = paymentsByFallbackLoan.get(lid) || [];
      const hasOnlyIdAllocs = lPays.every(
        (p) =>
          String(p.paymentMethod || '').toUpperCase() === 'DISCOUNT' ||
          (Array.isArray(p.allocations) &&
            p.allocations.length > 0 &&
            p.allocations.every((a: any) => Boolean(a?.installmentId)))
      );

      if (!s && !e && hasOnlyIdAllocs) {
        cleanMixedLoanIds.push(fl._id);
        for (const p of lPays) {
          for (const a of p.allocations || []) {
            if (a?.installmentId) cleanTouchedInstIdSet.add(String(a.installmentId));
          }
        }
      } else {
        fullFallbackLoanIds.push(fl._id);
        fullFallbackPayments.push(...lPays);
      }
    }

    const loanById = new Map<string, any>(fallbackLoans.map((l: any) => [String(l._id), l]));

    if (cleanMixedLoanIds.length > 0) {
      const touchedInstObjIds = Array.from(cleanTouchedInstIdSet).map((id) => new mongoose.Types.ObjectId(id));
      const [untouchedAgg, touchedInsts] = await Promise.all([
        Installment.aggregate([
          {
            $match: {
              loanId: { $in: cleanMixedLoanIds },
              paidAmount: { $gt: 0 },
              status: { $ne: 'DISCOUNT' },
              ...(touchedInstObjIds.length > 0 ? { _id: { $nin: touchedInstObjIds } } : {})
            }
          },
          {
            $group: {
              _id: '$loanId',
              synthInterest: {
                $sum: {
                  $min: [
                    { $max: [0, { $ifNull: ['$allocatedInterest', 0] }] },
                    {
                      $max: [
                        0,
                        {
                          $subtract: [
                            { $ifNull: ['$paidAmount', 0] },
                            { $max: [0, { $ifNull: ['$allocatedPrincipal', 0] }] }
                          ]
                        }
                      ]
                    }
                  ]
                }
              }
            }
          }
        ]),
        touchedInstObjIds.length > 0
          ? Installment.find({ _id: { $in: touchedInstObjIds } })
              .select('_id loanId installmentNumber dueDate paidDate paidAmount status allocatedPrincipal allocatedInterest allocatedSavings')
              .lean()
          : Promise.resolve([])
      ]);

      const untouchedIntMap = new Map<string, number>(
        untouchedAgg.map((r: any) => [String(r._id), Number(r.synthInterest) || 0])
      );
      const touchedInstMap = new Map<string, any>(touchedInsts.map((i: any) => [String(i._id), i]));
      const coveredByInstId = new Map<string, number>();

      for (const lidObj of cleanMixedLoanIds) {
        const lid = String(lidObj);
        const lObj = loanById.get(lid);
        const lPays = paymentsByFallbackLoan.get(lid) || [];
        const pStat = payAggMap.get(lid);
        const realTotal = pStat ? Number(pStat.allRealTotal) || 0 : 0;
        const iStat = instAggMap.get(lid);
        const hasUncovered = Number(iStat?.instPaidSum || 0) > realTotal + 0.01;
        const isClosedOrSettled = ['CLOSED', 'SETTLED'].includes(String(lObj?.status || '').toUpperCase());
        const loanTotalPaid = Number(lObj?.totalPaid);
        const skipSynthetic =
          !hasUncovered ||
          (isClosedOrSettled && Number.isFinite(loanTotalPaid) && realTotal >= loanTotalPaid - 0.01);

        if (!skipSynthetic) {
          grandI += untouchedIntMap.get(lid) || 0;
        }

        const instUsed = new Map<string, { p: number; i: number; s: number }>();
        for (const p of lPays) {
          if (String(p.paymentMethod || '').toUpperCase() === 'DISCOUNT') continue;
          for (const a of p.allocations || []) {
            const iid = a?.installmentId ? String(a.installmentId) : '';
            if (iid && (Number(a.amount) || 0) > 0) {
              coveredByInstId.set(iid, (coveredByInstId.get(iid) || 0) + (Number(a.amount) || 0));
            }
          }
        }

        if (!skipSynthetic) {
          const touchedForLoan = touchedInsts.filter((inst: any) => String(inst.loanId) === lid);
          for (const inst of touchedForLoan) {
            const iid = String(inst._id);
            const paidAmt = Number(inst.paidAmount) || 0;
            const covered = coveredByInstId.get(iid) || 0;
            const remaining = Math.round((paidAmt - covered) * 100) / 100;
            if (paidAmt > 0 && remaining > 0 && inst.status !== 'DISCOUNT') {
              const capP = Math.max(0, inst.allocatedPrincipal || 0);
              const capI = Math.max(0, inst.allocatedInterest || 0);
              const capS = Math.max(0, inst.allocatedSavings || 0);
              const sp = waterfallSplit(remaining, capP, capI, capS);
              grandI += sp.i;
              instUsed.set(iid, { p: sp.p, i: sp.i, s: sp.s });
            }
          }
        }

        for (const p of lPays) {
          if (String(p.paymentMethod || '').toUpperCase() === 'DISCOUNT') continue;
          for (const a of p.allocations || []) {
            const tot = a.amount || (a.principalPortion || 0) + (a.interestPortion || 0) + (a.savingsPortion || 0);
            if (tot <= 0) continue;
            const iid = String(a.installmentId);
            const inst = touchedInstMap.get(iid);
            const used = instUsed.get(iid) || { p: 0, i: 0, s: 0 };
            const portSum = (a.principalPortion || 0) + (a.interestPortion || 0) + (a.savingsPortion || 0);
            if (portSum === tot && portSum > 0) {
              grandI += a.interestPortion;
              used.p += a.principalPortion;
              used.i += a.interestPortion;
              used.s += a.savingsPortion || 0;
              instUsed.set(iid, used);
            } else {
              const capP = Math.max(0, (inst ? inst.allocatedPrincipal : (lObj?.principal || 0)) - used.p);
              const capI = Math.max(0, (inst ? inst.allocatedInterest : (lObj?.interestAmount || 0)) - used.i);
              const capS = Math.max(0, (inst ? inst.allocatedSavings : (lObj?.savingsAmount || 0)) - used.s);
              const sp = waterfallSplit(tot, capP, capI, capS);
              grandI += sp.i;
              used.p += sp.p;
              used.i += sp.i;
              used.s += sp.s;
              instUsed.set(iid, used);
            }
          }
        }
      }
    }

    if (fullFallbackLoanIds.length === 0) {
      return grandI;
    }

    const { payments: augmentedPayments } = await augmentPaymentsWithLedgerReceipts(
      baseQuery,
      fullFallbackPayments,
      s,
      e,
      fullFallbackLoanIds,
      { includePriorBeforeStart: false, preloadedAllPayments: (!s && !e) ? fullFallbackPayments : undefined }
    );
    const sortedPayments = augmentedPayments.sort(
      (a: any, b: any) => new Date(a.paymentDate || a.createdAt || 0).getTime() - new Date(b.paymentDate || b.createdAt || 0).getTime()
    );

    const needingInstIds = getLoanIdsNeedingInstallments(sortedPayments).filter(id => loanById.has(id));
    const loanInstallments = needingInstIds.length > 0
      ? await Installment.find({ loanId: { $in: needingInstIds } }).select(instSelect).lean()
      : [];

    const instById = new Map<string, any>();
    const instByLoanWeek = new Map<string, any>();
    const instsByLoan = new Map<string, any[]>();
    for (const inst of loanInstallments) {
      instById.set(String(inst._id), inst);
      instByLoanWeek.set(`${inst.loanId}_${inst.installmentNumber}`, inst);
      const lid = String(inst.loanId);
      let arr = instsByLoan.get(lid);
      if (!arr) {
        arr = [];
        instsByLoan.set(lid, arr);
      }
      arr.push(inst);
    }
    for (const arr of instsByLoan.values()) {
      arr.sort((a: any, b: any) => (a.installmentNumber || 0) - (b.installmentNumber || 0));
    }

    const instUsedMap = new Map<string, { p: number; i: number; s: number }>();
    const loanUsedMap = new Map<string, { p: number; i: number; s: number }>();

    for (const p of sortedPayments) {
      if (String((p as any).paymentMethod || '').toUpperCase() === 'DISCOUNT') continue;
      const lId = String(p.loanId);
      const lObj = loanById.get(lId);
      if (!lObj) continue;

      if (p.allocations && p.allocations.length > 0) {
        for (const a of p.allocations) {
          const emiW = a.installmentNumber || 1;
          const tot = a.amount || (a.principalPortion || 0) + (a.interestPortion || 0) + (a.savingsPortion || 0);
          if (tot <= 0) continue;

          const inst = (a.installmentId ? instById.get(String(a.installmentId)) : null) || instByLoanWeek.get(`${lId}_${emiW}`);
          const instKey = inst ? String(inst._id) : '';
          const used = instKey ? (instUsedMap.get(instKey) || { p: 0, i: 0, s: 0 }) : (loanUsedMap.get(lId) || { p: 0, i: 0, s: 0 });
          const portSum = (a.principalPortion || 0) + (a.interestPortion || 0) + (a.savingsPortion || 0);
          if (portSum === tot && portSum > 0) {
            grandI += a.interestPortion;
            used.p += a.principalPortion;
            used.i += a.interestPortion;
            used.s += a.savingsPortion || 0;
            if (instKey) instUsedMap.set(instKey, used);
            else loanUsedMap.set(lId, used);
            continue;
          }

          const capP = Math.max(0, (inst ? inst.allocatedPrincipal : (lObj.principal || 0)) - used.p);
          const capI = Math.max(0, (inst ? inst.allocatedInterest : (lObj.interestAmount || 0)) - used.i);
          const capS = Math.max(0, (inst ? inst.allocatedSavings : (lObj.savingsAmount || 0)) - used.s);
          const split = waterfallSplit(tot, capP, capI, capS);
          grandI += split.i;
          used.p += split.p;
          used.i += split.i;
          used.s += split.s;
          if (instKey) {
            instUsedMap.set(instKey, used);
            const lUsed = loanUsedMap.get(lId) || { p: 0, i: 0, s: 0 };
            lUsed.p += split.p;
            lUsed.i += split.i;
            lUsed.s += split.s;
            loanUsedMap.set(lId, lUsed);
          } else {
            loanUsedMap.set(lId, used);
          }
        }
      } else {
        let startW = 1;
        const wMatch = (p.receiptNumber || p.remarks || '').match(/W(\d+)/i);
        if (wMatch) startW = parseInt(wMatch[1], 10);
        let remAmt = p.amount || 0;
        if (remAmt <= 0) continue;
        const allLoanInsts = instsByLoan.get(lId) || [];
        const orderedInsts = [
          ...allLoanInsts.filter((inst: any) => (inst.installmentNumber || 0) >= startW),
          ...allLoanInsts.filter((inst: any) => (inst.installmentNumber || 0) < startW)
        ];
        for (const inst of orderedInsts) {
          if (remAmt <= 0) break;
          const instKey = String(inst._id);
          const used = instUsedMap.get(instKey) || { p: 0, i: 0, s: 0 };
          const capP = Math.max(0, (inst.allocatedPrincipal || 0) - used.p);
          const capI = Math.max(0, (inst.allocatedInterest || 0) - used.i);
          const capS = Math.max(0, (inst.allocatedSavings || 0) - used.s);
          const instRemCap = capP + capI + capS;
          if (instRemCap <= 0) continue;
          const chunk = Math.min(remAmt, instRemCap);
          const sp = waterfallSplit(chunk, capP, capI, capS);
          grandI += sp.i;
          used.p += sp.p;
          used.i += sp.i;
          used.s += sp.s;
          instUsedMap.set(instKey, used);
          const lUsed = loanUsedMap.get(lId) || { p: 0, i: 0, s: 0 };
          lUsed.p += sp.p;
          lUsed.i += sp.i;
          lUsed.s += sp.s;
          loanUsedMap.set(lId, lUsed);
          remAmt -= chunk;
        }
        if (remAmt > 0) {
          const used = loanUsedMap.get(lId) || { p: 0, i: 0, s: 0 };
          const capP = Math.max(0, (lObj.principal || 0) - used.p);
          const capI = Math.max(0, (lObj.interestAmount || 0) - used.i);
          const capS = Math.max(0, (lObj.savingsAmount || 0) - used.s);
          const sp = waterfallSplit(remAmt, capP, capI, capS);
          grandI += sp.i;
          used.p += sp.p;
          used.i += sp.i;
          used.s += sp.s;
          loanUsedMap.set(lId, used);
        }
      }
    }

    return grandI;
  }

  // 5. Profit & Loss Shared Data Compiler & Excel Generators
  public static async compileProfitLossData(filter: ReportFilter & { forceRefresh?: boolean }) {
    const useCache = process.env.NODE_ENV !== 'test' && !filter.forceRefresh;
    const scopeKey = filter.branchId || (filter.allowedBranchIds !== undefined ? (filter.allowedBranchIds.join(',') || 'NONE') : 'ALL');
    const cacheKey = `${scopeKey}|${filter.startDate || 'ALL'}|${filter.endDate || 'ALL'}|${filter.staffId || 'ALL'}|${filter.status || 'ALL'}`;
    const now = Date.now();
    if (useCache) {
      const cached = pnlReportCache.get(cacheKey);
      if (cached && cached.expiresAt > now) {
        return cached.data;
      }
      const existingInFlight = pnlInFlight.get(cacheKey);
      if (existingInFlight) {
        return existingInFlight;
      }
    }

    const computePromise = (async () => {
      let result: any;
      if (filter.branchId) {
        result = await withTenant(String(filter.branchId), () => this._compileProfitLossForTenant(filter));
      } else {
        const activeBranches = await getCachedActiveBranches();
        const branchesToCompile = activeBranches.filter((b: any) => {
          const bId = String(b._id);
          if (filter.allowedBranchIds !== undefined && !filter.allowedBranchIds.includes(bId)) return false;
          if (!isBranchTenantReady(b)) return false;
          return true;
        });

        const branchDatasets = branchesToCompile.length > 0
          ? await Promise.all(branchesToCompile.map((b: any) =>
              withTenant(String(b._id), () => this._compileProfitLossForTenant({ ...filter, branchId: String(b._id) }))
            ))
          : (activeBranches.length === 0 ? [await withPrimary(() => this._compileProfitLossForTenant(filter))] : []);

        if (branchDatasets.length === 0) {
          result = {
            branchName: 'No Accessible Branches',
            periodLabel: `${filter.startDate || 'All'} to ${filter.endDate || 'Present'}`,
            maxWeeks: 0,
            weekMode: 'ACTUAL',
            weekRanges: [],
            summary: {
              revenue: { docCharges: 0, interestEarned: 0, totalRevenue: 0 },
              expenses: { fuel: 0, rent: 0, salaries: 0, general: 0, totalExpenses: 0 },
              badDebtCount: 0,
              badDebtLoss: 0,
              netProfit: 0,
              netProfitAfterBadDebt: 0,
              profitMargin: 0
            },
            totals: {
              totalPrinDisbursed: 0,
              totalPortfolioPrincipal: 0,
              disbursedInPeriodCount: 0,
              totalExpected: 0,
              totalPrincipalCollected: 0,
              totalInterestCollected: 0,
              totalSavingsCollected: 0,
              totalRepaymentsCollected: 0,
              totalDocCharges: 0,
              totalLoansCount: 0
            },
            pnlRows: [],
            expenseRows: [],
            badDebtRows: []
          };
        } else if (branchDatasets.length === 1) {
          result = branchDatasets[0];
        } else {
          const totalRevenue = branchDatasets.reduce((s, d) => s + (d.summary.revenue.totalRevenue || 0), 0);
          const totalExpenses = branchDatasets.reduce((s, d) => s + (d.summary.expenses.totalExpenses || 0), 0);
          const badDebtLoss = branchDatasets.reduce((s, d) => s + (d.summary.badDebtLoss || 0), 0);
          const badDebtCount = branchDatasets.reduce((s, d) => s + (d.summary.badDebtCount || 0), 0);
          const netProfit = totalRevenue - totalExpenses;
          const netProfitAfterBadDebt = netProfit - badDebtLoss;
          const profitMargin = totalRevenue > 0 ? Math.round((netProfit / totalRevenue) * 100) : 0;

          const mergedPnlRows = branchDatasets.flatMap(d => d.pnlRows).sort((a: any, b: any) => {
            const gComp = (a.groupName || '').localeCompare(b.groupName || '');
            if (gComp !== 0) return gComp;
            if (a.customerName.includes('HEAD') && !b.customerName.includes('HEAD')) return -1;
            if (!a.customerName.includes('HEAD') && b.customerName.includes('HEAD')) return 1;
            return a.sNo - b.sNo;
          });
          mergedPnlRows.forEach((r: any, idx: number) => { r.sNo = idx + 1; });

          const mergedExpenseRows = branchDatasets.flatMap(d => d.expenseRows).sort(
            (a: any, b: any) => (a.expenseDateRaw || 0) - (b.expenseDateRaw || 0)
          );
          mergedExpenseRows.forEach((e: any, idx: number) => { e.sNo = idx + 1; });

          result = {
            branchName: 'All Branches (Consolidated)',
            periodLabel: branchDatasets[0].periodLabel,
            maxWeeks: Math.max(...branchDatasets.map(d => d.maxWeeks || 0)),
            weekMode: branchDatasets[0].weekMode,
            weekRanges: branchDatasets[0].weekRanges,
            summary: {
              revenue: {
                docCharges: branchDatasets.reduce((s, d) => s + (d.summary.revenue.docCharges || 0), 0),
                interestEarned: branchDatasets.reduce((s, d) => s + (d.summary.revenue.interestEarned || 0), 0),
                totalRevenue
              },
              expenses: {
                fuel: branchDatasets.reduce((s, d) => s + (d.summary.expenses.fuel || 0), 0),
                rent: branchDatasets.reduce((s, d) => s + (d.summary.expenses.rent || 0), 0),
                salaries: branchDatasets.reduce((s, d) => s + (d.summary.expenses.salaries || 0), 0),
                general: branchDatasets.reduce((s, d) => s + (d.summary.expenses.general || 0), 0),
                totalExpenses
              },
              badDebtCount,
              badDebtLoss,
              netProfit,
              netProfitAfterBadDebt,
              profitMargin
            },
            totals: {
              totalPrinDisbursed: branchDatasets.reduce((s, d) => s + (d.totals.totalPrinDisbursed || 0), 0),
              totalPortfolioPrincipal: branchDatasets.reduce((s, d) => s + (d.totals.totalPortfolioPrincipal || 0), 0),
              disbursedInPeriodCount: branchDatasets.reduce((s, d) => s + (d.totals.disbursedInPeriodCount || 0), 0),
              totalExpected: branchDatasets.reduce((s, d) => s + (d.totals.totalExpected || 0), 0),
              totalPrincipalCollected: branchDatasets.reduce((s, d) => s + (d.totals.totalPrincipalCollected || 0), 0),
              totalInterestCollected: branchDatasets.reduce((s, d) => s + (d.totals.totalInterestCollected || 0), 0),
              totalSavingsCollected: branchDatasets.reduce((s, d) => s + (d.totals.totalSavingsCollected || 0), 0),
              totalRepaymentsCollected: branchDatasets.reduce((s, d) => s + (d.totals.totalRepaymentsCollected || 0), 0),
              totalDocCharges: branchDatasets.reduce((s, d) => s + (d.totals.totalDocCharges || 0), 0),
              totalLoansCount: mergedPnlRows.length
            },
            pnlRows: mergedPnlRows,
            expenseRows: mergedExpenseRows
          };
        }
      }

      if (useCache) {
        pnlReportCache.set(cacheKey, { data: result, expiresAt: Date.now() + PNL_CACHE_TTL_MS });
      }
      return result;
    })();

    if (useCache) {
      pnlInFlight.set(cacheKey, computePromise);
      try {
        return await computePromise;
      } finally {
        pnlInFlight.delete(cacheKey);
      }
    }
    return computePromise;
  }

  private static async _compileProfitLossForTenant(filter: ReportFilter) {
    const baseQuery: any = {};
    if (filter.branchId) baseQuery.branchId = filter.branchId;

    let s: Date | null = null;
    let e: Date | null = null;
    let periodLabel = 'ALL-TIME';

    if (filter.startDate && filter.endDate) {
      const startBounds = getUtcDayBounds(filter.startDate);
      const endBounds = getUtcDayBounds(filter.endDate);
      s = startBounds.startOfDay;
      e = endBounds.endOfDay;
      periodLabel = `${startBounds.dateKey} to ${endBounds.dateKey}`;
    }

    const loanSelect = '_id loanNumber branchId customerId groupId disbursedDate closedDate status principal interestAmount savingsAmount docCharges totalPayable totalPaid tenureWeeks groupNo assignedStaffId assignedStaffName';
    const paymentSelect = '_id loanId paymentDate createdAt amount paymentMethod allocations receiptNumber remarks collectorId';
    const expenseSelect = '_id expenseDate category travelKM amount description staffId staffName paymentMethod branchId billRef voucherNumber voucherType status';
    const instSelect = 'loanId installmentNumber expectedAmount allocatedPrincipal allocatedInterest allocatedSavings';
    const statusFilter = filter.status && filter.status !== 'ALL' ? String(filter.status) : '';
    const staffCriteria = await resolveStaffCriteria(filter.staffId);

    const loanQuery: any = { ...baseQuery, status: { $in: DISBURSED_LOAN_STATUSES } };
    const paymentQuery: any = { ...baseQuery, isReversed: false };
    const expenseQuery: any = { ...baseQuery, status: 'APPROVED' };

    const branchPromise = filter.branchId
      ? withPrimary(() => Branch.findById(filter.branchId).select('name code').lean())
      : Promise.resolve(null);

    let branchDoc: any;
    let loans: any[];
    let payments: any[];
    let expenses: any[];

    if (s && e) {
      paymentQuery.paymentDate = { $gte: s, $lte: e };
      expenseQuery.expenseDate = { $gte: s, $lte: e };

      let instPaidLoanIds: any[] = [];
      [branchDoc, payments, expenses, instPaidLoanIds] = await Promise.all([
        branchPromise,
        Payment.find(paymentQuery).select(paymentSelect).sort({ paymentDate: 1, _id: 1 }).lean(),
        Expense.find(expenseQuery).select(expenseSelect).populate('branchId', 'name').sort({ expenseDate: 1 }).lean(),
        Installment.distinct('loanId', {
          ...baseQuery,
          paidAmount: { $gt: 0 },
          status: { $nin: ['DISCOUNT', 'WAIVED'] },
          $or: [
            { paidDate: { $gte: s, $lte: e } },
            { paidDate: null, dueDate: { $gte: s, $lte: e } }
          ]
        })
      ]);

      const paidLoanIds = Array.from(
        new Set([...payments.map((p: any) => p.loanId), ...instPaidLoanIds].filter(Boolean).map((id: any) => String(id)))
      );
      if (paidLoanIds.length > 0) {
        loanQuery.$or = [
          { _id: { $in: paidLoanIds } },
          { disbursedDate: { $gte: s, $lte: e } },
          { closedDate: { $gte: s, $lte: e } }
        ];
      } else {
        loanQuery.$or = [
          { disbursedDate: { $gte: s, $lte: e } },
          { closedDate: { $gte: s, $lte: e } }
        ];
      }

      loans = await Loan.find(loanQuery)
        .select(loanSelect)
        .populate('customerId', 'name')
        .populate('groupId', 'name collectionDay groupCode headCustomerId headName staffId staffName')
        .populate('assignedStaffId', 'name')
        .populate('branchId', 'name')
        .sort({ disbursedDate: 1 })
        .lean();
    } else {
      [branchDoc, loans, payments, expenses] = await Promise.all([
        branchPromise,
        Loan.find(loanQuery)
          .select(loanSelect)
          .populate('customerId', 'name')
          .populate('groupId', 'name collectionDay groupCode headCustomerId headName staffId staffName')
          .populate('assignedStaffId', 'name')
          .populate('branchId', 'name')
          .sort({ disbursedDate: 1 })
          .lean(),
        Payment.find(paymentQuery).select(paymentSelect).sort({ paymentDate: 1, _id: 1 }).lean(),
        Expense.find(expenseQuery).select(expenseSelect).populate('branchId', 'name').sort({ expenseDate: 1 }).lean()
      ]);
    }

    expenses = expenses.filter((e: any) => !isTakeToCoverEntry(e));
    if (staffCriteria || statusFilter) {
      loans = loans.filter((l: any) => matchesLoanCriteria(l, staffCriteria, statusFilter));
      const allowedLoanIds = new Set(loans.map((l: any) => String(l._id)));
      payments = payments.filter((p: any) => allowedLoanIds.has(String(p.loanId)));
      expenses = statusFilter ? [] : expenses.filter((e: any) => matchesExpenseCriteria(e, staffCriteria));
    }

    const scopedLoanIds = loans.map((l: any) => l._id);
    const isDateRange = Boolean(s && e);
    const { payments: augmentedPayments, priorPayments: syntheticPriorPayments } = await augmentPaymentsWithLedgerReceipts(
      baseQuery,
      payments,
      s,
      e,
      scopedLoanIds,
      { includePriorBeforeStart: isDateRange }
    );
    payments = augmentedPayments.sort(
      (a: any, b: any) => new Date(a.paymentDate || a.createdAt || 0).getTime() - new Date(b.paymentDate || b.createdAt || 0).getTime()
    );

    const priorRealPayments = (isDateRange && s && loans.length > 0)
      ? await Payment.find({
          loanId: { $in: scopedLoanIds },
          isReversed: false,
          paymentDate: { $lt: s }
        })
          .select(paymentSelect)
          .sort({ paymentDate: 1, _id: 1 })
          .lean()
      : [];
    const priorPayments = [...priorRealPayments, ...syntheticPriorPayments].sort(
      (a: any, b: any) => new Date(a.paymentDate || a.createdAt || 0).getTime() - new Date(b.paymentDate || b.createdAt || 0).getTime()
    );

    const loanIdSet = new Set(loans.map((l: any) => String(l._id)));
    const needingInstIds = getLoanIdsNeedingInstallments([...payments, ...priorPayments]).filter(id => loanIdSet.has(id));
    const loanInstallments = needingInstIds.length > 0
      ? await Installment.find({ loanId: { $in: needingInstIds } }).select(instSelect).lean()
      : [];

    const branchName = branchDoc?.name || 'All Branches (Consolidated)';

    const instById = new Map<string, any>();
    const instByLoanWeek = new Map<string, any>();
    const instsByLoan = new Map<string, any[]>();
    for (const inst of loanInstallments) {
      instById.set(String(inst._id), inst);
      instByLoanWeek.set(`${inst.loanId}_${inst.installmentNumber}`, inst);
      const lid = String(inst.loanId);
      let arr = instsByLoan.get(lid);
      if (!arr) {
        arr = [];
        instsByLoan.set(lid, arr);
      }
      arr.push(inst);
    }
    for (const arr of instsByLoan.values()) {
      arr.sort((a: any, b: any) => (a.installmentNumber || 0) - (b.installmentNumber || 0));
    }

    // Track cumulative allocations per installment & per loan across prior + current payments
    const instUsedMap = new Map<string, { p: number; i: number; s: number }>();
    const loanUsedMap = new Map<string, { p: number; i: number; s: number }>();
    const priorPrinByLoan = new Map<string, number>();

    const applyUnallocatedPayment = (
      p: any,
      startW: number,
      lIdStr: string,
      lObj: any,
      weekCollector?: (emiW: number, split: { p: number; i: number; s: number }, chunk: number) => void
    ): number => {
      let remAmt = p.amount || 0;
      if (remAmt <= 0) return 0;
      let totalPAdded = 0;
      const allLoanInsts = instsByLoan.get(lIdStr) || [];
      const orderedInsts = [
        ...allLoanInsts.filter((inst: any) => (inst.installmentNumber || 0) >= startW),
        ...allLoanInsts.filter((inst: any) => (inst.installmentNumber || 0) < startW)
      ];
      for (const inst of orderedInsts) {
        if (remAmt <= 0) break;
        const instKey = String(inst._id);
        const used = instUsedMap.get(instKey) || { p: 0, i: 0, s: 0 };
        const capP = Math.max(0, (inst.allocatedPrincipal || 0) - used.p);
        const capI = Math.max(0, (inst.allocatedInterest || 0) - used.i);
        const capS = Math.max(0, (inst.allocatedSavings || 0) - used.s);
        const instRemCap = capP + capI + capS;
        if (instRemCap <= 0) continue;

        const chunk = Math.min(remAmt, instRemCap);
        const sp = waterfallSplit(chunk, capP, capI, capS);
        used.p += sp.p;
        used.i += sp.i;
        used.s += sp.s;
        instUsedMap.set(instKey, used);
        const lUsed = loanUsedMap.get(lIdStr) || { p: 0, i: 0, s: 0 };
        lUsed.p += sp.p;
        lUsed.i += sp.i;
        lUsed.s += sp.s;
        loanUsedMap.set(lIdStr, lUsed);
        totalPAdded += sp.p;
        if (weekCollector) weekCollector(inst.installmentNumber || startW, sp, chunk);
        remAmt -= chunk;
      }
      if (remAmt > 0) {
        const used = loanUsedMap.get(lIdStr) || { p: 0, i: 0, s: 0 };
        const capP = Math.max(0, (lObj?.principal || 0) - used.p);
        const capI = Math.max(0, (lObj?.interestAmount || 0) - used.i);
        const capS = Math.max(0, (lObj?.savingsAmount || 0) - used.s);
        const sp = waterfallSplit(remAmt, capP, capI, capS);
        used.p += sp.p;
        used.i += sp.i;
        used.s += sp.s;
        loanUsedMap.set(lIdStr, used);
        totalPAdded += sp.p;
        if (weekCollector) weekCollector(startW, sp, remAmt);
      }
      return totalPAdded;
    };

    if (isDateRange && priorPayments.length > 0) {
      const loanMapById = new Map<string, any>(loans.map((l: any) => [String(l._id), l]));
      const priorIdxByLoan = new Map<string, number>();
      for (const pp of priorPayments) {
        if (String((pp as any).paymentMethod || '').toUpperCase() === 'DISCOUNT') continue;
        const lIdStr = String(pp.loanId);
        const lObj = loanMapById.get(lIdStr);
        const priorIdx = priorIdxByLoan.get(lIdStr) || 0;
        priorIdxByLoan.set(lIdStr, priorIdx + 1);
        if (pp.allocations && pp.allocations.length > 0) {
          for (const a of pp.allocations) {
            const emiW = a.installmentNumber || 1;
            const tot = a.amount || (a.principalPortion || 0) + (a.interestPortion || 0) + (a.savingsPortion || 0);
            if (tot <= 0) continue;
            const inst = (a.installmentId ? instById.get(String(a.installmentId)) : null) || instByLoanWeek.get(`${lIdStr}_${emiW}`);
            const instKey = inst ? String(inst._id) : '';
            const used = instKey ? (instUsedMap.get(instKey) || { p: 0, i: 0, s: 0 }) : (loanUsedMap.get(lIdStr) || { p: 0, i: 0, s: 0 });
            const portSum = (a.principalPortion || 0) + (a.interestPortion || 0) + (a.savingsPortion || 0);
            if (portSum === tot && portSum > 0) {
              used.p += a.principalPortion;
              used.i += a.interestPortion;
              used.s += a.savingsPortion || 0;
              priorPrinByLoan.set(lIdStr, (priorPrinByLoan.get(lIdStr) || 0) + a.principalPortion);
            } else {
              const capP = Math.max(0, (inst ? inst.allocatedPrincipal : (lObj?.principal || 0)) - used.p);
              const capI = Math.max(0, (inst ? inst.allocatedInterest : (lObj?.interestAmount || 0)) - used.i);
              const capS = Math.max(0, (inst ? inst.allocatedSavings : (lObj?.savingsAmount || 0)) - used.s);
              const sp = waterfallSplit(tot, capP, capI, capS);
              used.p += sp.p;
              used.i += sp.i;
              used.s += sp.s;
              priorPrinByLoan.set(lIdStr, (priorPrinByLoan.get(lIdStr) || 0) + sp.p);
            }
            if (instKey) instUsedMap.set(instKey, used);
            else loanUsedMap.set(lIdStr, used);
            if (instKey) {
              const lUsed = loanUsedMap.get(lIdStr) || { p: 0, i: 0, s: 0 };
              if (portSum === tot && portSum > 0) {
                lUsed.p += a.principalPortion;
                lUsed.i += a.interestPortion;
                lUsed.s += a.savingsPortion || 0;
              } else {
                lUsed.p += used.p > 0 ? Math.min(a.principalPortion || tot, used.p) : 0;
              }
              loanUsedMap.set(lIdStr, lUsed);
            }
          }
        } else if ((pp.amount || 0) > 0) {
          let startW = 1;
          const wMatch = (pp.receiptNumber || pp.remarks || '').match(/W(\d+)/i);
          if (wMatch) startW = parseInt(wMatch[1], 10);
          const pAdded = applyUnallocatedPayment(pp, startW, lIdStr, lObj);
          priorPrinByLoan.set(lIdStr, (priorPrinByLoan.get(lIdStr) || 0) + pAdded);
        }
      }
    }

    // Map payments into weekly breakdown per loan using canonical waterfall logic
    const paymentBreakdownByLoan = new Map<string, Map<number, { p: number; i: number; s: number; tot: number }>>();
    const paymentsByLoan = new Map<string, any[]>();
    for (const p of payments) {
      if (String((p as any).paymentMethod || '').toUpperCase() === 'DISCOUNT') continue;
      const lId = String(p.loanId);
      if (!paymentsByLoan.has(lId)) paymentsByLoan.set(lId, []);
      paymentsByLoan.get(lId)!.push(p);
    }

    const MS_PER_DAY = 24 * 60 * 60 * 1000;
    const rangeDays = isDateRange ? Math.max(1, Math.floor((e!.getTime() - s!.getTime()) / MS_PER_DAY) + 1) : 0;
    const rangeWeeks = isDateRange ? Math.max(1, Math.ceil(rangeDays / 7)) : 0;

    const weekRanges: Record<number, string> = {};
    if (isDateRange && s && e) {
      const fmtShort = (dt: Date) =>
        dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: 'UTC' });
      for (let w = 1; w <= rangeWeeks; w++) {
        const wStart = new Date(s.getTime() + (w - 1) * 7 * MS_PER_DAY);
        const wEnd = new Date(Math.min(e.getTime(), wStart.getTime() + 6 * MS_PER_DAY));
        weekRanges[w] = `${fmtShort(wStart)} – ${fmtShort(wEnd)}`;
      }
    }

    const resolveWeekBucket = (payDate: Date | string, emiWeek: number): number => {
      if (isDateRange && s) {
        const dayOffset = Math.floor((new Date(payDate).getTime() - s.getTime()) / MS_PER_DAY);
        return Math.max(1, Math.min(rangeWeeks, Math.floor(dayOffset / 7) + 1));
      }
      return emiWeek;
    };

    for (const l of loans) {
      const lId = String(l._id);
      const loanPayments = paymentsByLoan.get(lId) || [];
      if (!paymentBreakdownByLoan.has(lId)) {
        paymentBreakdownByLoan.set(lId, new Map());
      }
      const loanWeeks = paymentBreakdownByLoan.get(lId)!;

      loanPayments.forEach((p, payIdx) => {
        if (p.allocations && p.allocations.length > 0) {
          for (const a of p.allocations) {
            const emiW = a.installmentNumber || 1;
            const w = resolveWeekBucket(p.paymentDate, emiW);
            if (!loanWeeks.has(w)) {
              loanWeeks.set(w, { p: 0, i: 0, s: 0, tot: 0 });
            }
            const cell = loanWeeks.get(w)!;
            const tot = a.amount || (a.principalPortion || 0) + (a.interestPortion || 0) + (a.savingsPortion || 0);
            if (tot <= 0) continue;

            const inst = (a.installmentId ? instById.get(String(a.installmentId)) : null) || instByLoanWeek.get(`${lId}_${emiW}`);
            const instKey = inst ? String(inst._id) : '';
            const used = instKey ? (instUsedMap.get(instKey) || { p: 0, i: 0, s: 0 }) : (loanUsedMap.get(lId) || { p: 0, i: 0, s: 0 });
            const portSum = (a.principalPortion || 0) + (a.interestPortion || 0) + (a.savingsPortion || 0);
            if (portSum === tot && portSum > 0) {
              cell.p += a.principalPortion;
              cell.i += a.interestPortion;
              cell.s += a.savingsPortion || 0;
              cell.tot += tot;
              used.p += a.principalPortion;
              used.i += a.interestPortion;
              used.s += a.savingsPortion || 0;
              if (instKey) instUsedMap.set(instKey, used);
              else loanUsedMap.set(lId, used);
              continue;
            }

            const capP = Math.max(0, (inst ? inst.allocatedPrincipal : (l.principal || 0)) - used.p);
            const capI = Math.max(0, (inst ? inst.allocatedInterest : (l.interestAmount || 0)) - used.i);
            const capS = Math.max(0, (inst ? inst.allocatedSavings : (l.savingsAmount || 0)) - used.s);
            const split = waterfallSplit(tot, capP, capI, capS);

            used.p += split.p;
            used.i += split.i;
            used.s += split.s;
            if (instKey) instUsedMap.set(instKey, used);
            else loanUsedMap.set(lId, used);
            if (instKey) {
              const lUsed = loanUsedMap.get(lId) || { p: 0, i: 0, s: 0 };
              lUsed.p += split.p;
              lUsed.i += split.i;
              lUsed.s += split.s;
              loanUsedMap.set(lId, lUsed);
            }

            cell.p += split.p;
            cell.i += split.i;
            cell.s += split.s;
            cell.tot += tot;
          }
        } else {
          let startW = 1;
          const wMatch = (p.receiptNumber || p.remarks || '').match(/W(\d+)/i);
          if (wMatch) startW = parseInt(wMatch[1], 10);
          applyUnallocatedPayment(p, startW, lId, l, (emiW, split, chunk) => {
            const w = resolveWeekBucket(p.paymentDate, emiW);
            if (!loanWeeks.has(w)) {
              loanWeeks.set(w, { p: 0, i: 0, s: 0, tot: 0 });
            }
            const cell = loanWeeks.get(w)!;
            cell.p += split.p;
            cell.i += split.i;
            cell.s += split.s;
            cell.tot += chunk;
          });
        }
      });
    }

    // In Date-Range mode, show exact calendar week span (e.g. 5 wks for month, 64 wks for 64-week range).
    // In All-Time mode, cover at least 50 weeks and any longer loan tenure / payment week.
    let maxWeeks = isDateRange ? rangeWeeks : 32;
    if (!isDateRange) {
      for (const l of loans) {
        if ((l.tenureWeeks || 0) > maxWeeks) maxWeeks = l.tenureWeeks;
      }
      for (const [_, weeks] of paymentBreakdownByLoan) {
        for (const w of weeks.keys()) {
          if (w > maxWeeks) maxWeeks = w;
        }
      }
    }
    const reportWeeks = isDateRange ? rangeWeeks : Math.max(maxWeeks, 50);

    let totalDocCharges = 0;
    let totalPrinDisbursed = 0;
    let totalPortfolioPrincipal = 0;
    let disbursedInPeriodCount = 0;
    let totalExpected = 0;
    let badDebtCount = 0;
    let badDebtLoss = 0;
    let grandP = 0, grandI = 0, grandS = 0, grandTot = 0;

    const pnlRows = loans.map((l: any, idx: number) => {
      const lId = String(l._id);
      const weeksMap = paymentBreakdownByLoan.get(lId) || new Map();
      const weeksObj: Record<number, { p: number; i: number; s: number; tot: number }> = {};
      let rowP = 0, rowI = 0, rowS = 0, rowTot = 0;

      for (let w = 1; w <= reportWeeks; w++) {
        const wk = weeksMap.get(w);
        if (wk) {
          weeksObj[w] = wk;
          rowP += wk.p;
          rowI += wk.i;
          rowS += wk.s;
          rowTot += wk.tot;
        }
      }

      const disbursedTs = l.disbursedDate ? new Date(l.disbursedDate).getTime() : 0;
      const isDisbursedInPeriod = !(s && e) || (disbursedTs >= s.getTime() && disbursedTs <= e.getTime());
      const docChg = isDisbursedInPeriod ? (l.docCharges || 0) : 0;

      if (isDisbursedInPeriod) {
        totalPrinDisbursed += l.principal || 0;
        disbursedInPeriodCount += 1;
      }
      totalPortfolioPrincipal += l.principal || 0;
      totalDocCharges += docChg;
      totalExpected += l.totalPayable || 0;
      grandP += rowP;
      grandI += rowI;
      grandS += rowS;
      grandTot += rowTot;

      if (l.status === 'BAD_DEBT') {
        const closedTs = l.closedDate ? new Date(l.closedDate).getTime() : disbursedTs;
        const isBadDebtInPeriod = !(s && e) || (closedTs >= s.getTime() && closedTs <= e.getTime());
        if (isBadDebtInPeriod) {
          badDebtCount += 1;
          const lifetimePrinPaid = (priorPrinByLoan.get(lId) || 0) + rowP;
          badDebtLoss += Number(l.outstandingPrincipal) > 0
            ? Number(l.outstandingPrincipal)
            : Math.max(0, (l.principal || 0) - lifetimePrinPaid);
        }
      }

      const loanDateStr = formatUtcDmy(l.disbursedDate);
      const isHead =
        (l.groupId?.headCustomerId && String(l.customerId?._id) === String(l.groupId.headCustomerId)) ||
        (l.groupId?.headName && l.customerId?.name?.trim().toLowerCase() === l.groupId.headName.trim().toLowerCase());
      const rawName = l.customerId?.name || 'Borrower';
      const customerDisplayName = isHead && !rawName.includes('HEAD') ? `${rawName} - HEAD` : rawName;

      return {
        sNo: idx + 1,
        loanId: lId,
        loanNo: l.loanNumber || '',
        branchName: (l.branchId as any)?.name || '',
        customerName: customerDisplayName,
        groupName: l.groupId?.name || 'Group',
        groupCode: l.groupId?.groupCode ?? (l as any).groupNo ?? '',
        collectionDay: l.groupId?.collectionDay || 'MONDAY',
        loanDate: loanDateStr,
        status: l.status,
        staffName: (l.assignedStaffId as any)?.name || l.assignedStaffName || (l.groupId as any)?.staffName || 'Staff',
        isDisbursedInPeriod,
        principalAmt: l.principal || 0,
        totalCollAmt: l.totalPayable || 0,
        totalPrincipal: rowP,
        totalInterest: rowI,
        totalSavings: rowS,
        totalCollected: rowTot,
        docCharge: docChg,
        weeks: weeksObj
      };
    });

    pnlRows.sort((a: any, b: any) => {
      const gComp = (a.groupName || '').localeCompare(b.groupName || '');
      if (gComp !== 0) return gComp;
      if (a.customerName.includes('HEAD') && !b.customerName.includes('HEAD')) return -1;
      if (!a.customerName.includes('HEAD') && b.customerName.includes('HEAD')) return 1;
      return a.sNo - b.sNo;
    });
    pnlRows.forEach((r: any, idx: number) => { r.sNo = idx + 1; });

    const expenseRows = expenses.map((e: any, idx: number) => buildPnlExpenseRow(e, idx));

    let fuelExpenses = 0;
    let rentExpenses = 0;
    let salaryExpenses = 0;
    let generalExpenses = 0;
    for (const e of expenseRows) {
      if (e.bucket === 'fuel') fuelExpenses += e.amount;
      else if (e.bucket === 'rent') rentExpenses += e.amount;
      else if (e.bucket === 'salaries') salaryExpenses += e.amount;
      else generalExpenses += e.amount;
    }

    const totalOperatingExpenses = fuelExpenses + rentExpenses + salaryExpenses + generalExpenses;
    const totalOperatingRevenue = totalDocCharges + grandI;
    const netOperatingProfit = totalOperatingRevenue - totalOperatingExpenses;
    const netProfitAfterBadDebt = netOperatingProfit - badDebtLoss;
    const profitMargin = totalOperatingRevenue > 0 ? Math.round((netOperatingProfit / totalOperatingRevenue) * 100) : 0;

    return {
      branchName,
      periodLabel,
      maxWeeks: reportWeeks,
      weekMode: isDateRange ? 'CALENDAR_RANGE' : 'LOAN_EMI',
      weekRanges,
      summary: {
        revenue: {
          docCharges: totalDocCharges,
          interestEarned: grandI,
          totalRevenue: totalOperatingRevenue
        },
        expenses: {
          fuel: fuelExpenses,
          rent: rentExpenses,
          salaries: salaryExpenses,
          general: generalExpenses,
          totalExpenses: totalOperatingExpenses
        },
        badDebtCount,
        badDebtLoss,
        netProfit: netOperatingProfit,
        netProfitAfterBadDebt,
        profitMargin
      },
      totals: {
        totalPrinDisbursed,
        totalPortfolioPrincipal,
        disbursedInPeriodCount,
        totalExpected,
        totalPrincipalCollected: grandP,
        totalInterestCollected: grandI,
        totalSavingsCollected: grandS,
        totalRepaymentsCollected: grandTot,
        totalDocCharges,
        totalLoansCount: pnlRows.length
      },
      pnlRows,
      expenseRows
    };
  }

  // 5a. Profit & Loss Full Workbook Export (.xlsx)
  public static async generateProfitLossReport(filter: ReportFilter): Promise<Buffer> {
    const data = await this.compileProfitLossData(filter);
    const wb = new ExcelJS.Workbook();
    const maxWeeks = data.maxWeeks || 0;
    const filteredPnlRows = filterAndSortPnlRows(data.pnlRows || [], filter);
    const filteredExpRows = filterPnlExpenseRows(data.expenseRows || [], filter);

    const thinBorder: Partial<ExcelJS.Borders> = {
      top: { style: 'thin', color: { argb: 'FFD6D3D1' } },
      bottom: { style: 'thin', color: { argb: 'FFD6D3D1' } },
      left: { style: 'thin', color: { argb: 'FFD6D3D1' } },
      right: { style: 'thin', color: { argb: 'FFD6D3D1' } }
    };

    // -------------------------------------------------------------------------
    // SHEET 1: LOAN P&L REGISTER
    // -------------------------------------------------------------------------
    const sheetName = `${(data.branchName || 'PUNJAI PULIYAMPATTI').slice(0, 20)} P&L`;
    const wsPnl = wb.addWorksheet(sheetName, { views: [{ showGridLines: true }] });

    const r1: any[] = ['S.NO', 'LOAN NO', 'BRANCH', 'GROUP NO', 'NAME', 'GROUP NAME', 'STAFF', 'LOAN DATE', 'COLL DAY'];
    const r2: any[] = ['', '', '', '', '', '', '', '', ''];

    for (let w = 1; w <= maxWeeks; w++) {
      const wkLabel = (data as any).weekMode === 'CALENDAR_RANGE' && (data as any).weekRanges?.[w]
        ? `${w} WEEK (${(data as any).weekRanges[w]})`
        : `${w} WEEK`;
      r1.push(wkLabel, '', '', '');
      r2.push('PRINCIPAL', 'INTEREST', 'SAVINGS', 'TOTAL');
    }

    r1.push('PRINCIPAL AMT', 'TOTAL COLL AMT', 'TOTAL', '', '', '', 'DOCUMENT CHARGE', 'STATUS', 'COUNT');
    r2.push('', '', 'PRINCIPAL', 'INTEREST', 'SAVINGS', 'TOTAL', '', '', '');

    const hdrRow1 = wsPnl.addRow(r1);
    const hdrRow2 = wsPnl.addRow(r2);
    hdrRow1.height = 22;
    hdrRow2.height = 20;

    const FIXED_COLS = 9;
    for (let c = 1; c <= FIXED_COLS; c++) {
      wsPnl.mergeCells(1, c, 2, c);
    }
    for (let w = 1; w <= maxWeeks; w++) {
      const sc1 = FIXED_COLS + 1 + (w - 1) * 4;
      wsPnl.mergeCells(1, sc1, 1, sc1 + 3);
    }

    const baseCol = FIXED_COLS + 1 + maxWeeks * 4;
    const prinAmtCol = baseCol;
    const totCollAmtCol = baseCol + 1;
    const totStartCol = baseCol + 2;
    const totIntCol = baseCol + 3;
    const totSavCol = baseCol + 4;
    const totRowCol = baseCol + 5;
    const docChgCol = baseCol + 6;
    const statusCol = baseCol + 7;
    const countCol = baseCol + 8;

    wsPnl.mergeCells(1, prinAmtCol, 2, prinAmtCol);
    wsPnl.mergeCells(1, totCollAmtCol, 2, totCollAmtCol);
    wsPnl.mergeCells(1, totStartCol, 1, totRowCol);
    wsPnl.mergeCells(1, docChgCol, 2, docChgCol);
    wsPnl.mergeCells(1, statusCol, 2, statusCol);
    wsPnl.mergeCells(1, countCol, 2, countCol);

    for (let c = 1; c <= countCol; c++) {
      for (const hr of [hdrRow1, hdrRow2]) {
        const cell = hr.getCell(c);
        cell.font = { bold: true, size: 9.5, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF251B14' } };
        cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
        cell.border = thinBorder;
      }
    }

    let sumPrinAmt = 0;
    let sumTotCollAmt = 0;
    let sumRowP = 0;
    let sumRowI = 0;
    let sumRowS = 0;
    let sumRowTot = 0;
    let sumDocChg = 0;

    filteredPnlRows.forEach((row: any, idx: number) => {
      const rowNum = idx + 3;
      const vals: any[] = [
        idx + 1,
        formatShortLoanNumber(row.loanNo || '') || '-',
        row.branchName || '',
        formatShortGroupCode(row.groupCode) || '',
        row.customerName || '',
        row.groupName || '',
        row.staffName || '',
        row.loanDate || '',
        row.collectionDay || ''
      ];

      const prinCols: string[] = [];
      const intCols: string[] = [];
      const savCols: string[] = [];
      const totCols: string[] = [];

      for (let w = 1; w <= maxWeeks; w++) {
        const sc1 = FIXED_COLS + 1 + (w - 1) * 4;
        const pL = toExcelCol(sc1);
        const iL = toExcelCol(sc1 + 1);
        const sL = toExcelCol(sc1 + 2);
        const tL = toExcelCol(sc1 + 3);
        prinCols.push(`${pL}${rowNum}`);
        intCols.push(`${iL}${rowNum}`);
        savCols.push(`${sL}${rowNum}`);
        totCols.push(`${tL}${rowNum}`);

        const wk = row.weeks?.[w];
        if (wk && (wk.p || wk.i || wk.s || wk.tot)) {
          const wkTot = wk.tot || (wk.p + wk.i + wk.s);
          vals.push(wk.p || 0, wk.i || 0, wk.s || 0, { formula: `SUM(${pL}${rowNum}:${sL}${rowNum})`, result: wkTot });
        } else {
          vals.push(null, null, null, null);
        }
      }

      const rPrinAmt = Number(row.principalAmt || 0);
      const rTotCollAmt = Number(row.totalCollAmt || 0);
      const rP = Number(row.totalPrincipal || 0);
      const rI = Number(row.totalInterest || 0);
      const rS = Number(row.totalSavings || 0);
      const rTot = Number(row.totalCollected || 0);
      const rDoc = Number(row.docCharge || 0);

      sumPrinAmt += rPrinAmt;
      sumTotCollAmt += rTotCollAmt;
      sumRowP += rP;
      sumRowI += rI;
      sumRowS += rS;
      sumRowTot += rTot;
      sumDocChg += rDoc;

      vals.push(
        rPrinAmt,
        rTotCollAmt,
        prinCols.length > 0 ? { formula: `SUM(${prinCols.join(',')})`, result: rP } : rP,
        intCols.length > 0 ? { formula: `SUM(${intCols.join(',')})`, result: rI } : rI,
        savCols.length > 0 ? { formula: `SUM(${savCols.join(',')})`, result: rS } : rS,
        totCols.length > 0 ? { formula: `SUM(${totCols.join(',')})`, result: rTot } : rTot,
        rDoc,
        formatExportLoanStatus(row.status),
        1
      );

      const exRow = wsPnl.addRow(vals);
      exRow.height = 19;
      for (let c = 1; c <= countCol; c++) {
        const cell = exRow.getCell(c);
        cell.font = { size: 9.5, color: { argb: 'FF1C1917' } };
        cell.border = thinBorder;
        if (c >= 10 && c <= docChgCol) cell.numFmt = '₹#,##0';
      }
    });

    const lastLoanRowNum = filteredPnlRows.length + 2;
    const totalRowNum = lastLoanRowNum + 1;

    const totalVals: any[] = ['', '', '', '', 'TOTAL', `${filteredPnlRows.length} Loans`, '', '', ''];
    for (let w = 1; w <= maxWeeks; w++) {
      const sc1 = FIXED_COLS + 1 + (w - 1) * 4;
      for (let o = 0; o < 4; o++) {
        const colL = toExcelCol(sc1 + o);
        const wField = o === 0 ? 'p' : o === 1 ? 'i' : o === 2 ? 's' : 'tot';
        const wSum = filteredPnlRows.reduce((acc, r) => acc + Number(r.weeks?.[w]?.[wField] || 0), 0);
        totalVals.push(
          filteredPnlRows.length > 0
            ? { formula: `SUM(${colL}3:${colL}${lastLoanRowNum})`, result: wSum }
            : 0
        );
      }
    }

    const pushTotalFormula = (col1Based: number, resVal: number) => {
      const colL = toExcelCol(col1Based);
      totalVals.push(
        filteredPnlRows.length > 0
          ? { formula: `SUM(${colL}3:${colL}${lastLoanRowNum})`, result: resVal }
          : 0
      );
    };
    pushTotalFormula(prinAmtCol, sumPrinAmt);
    pushTotalFormula(totCollAmtCol, sumTotCollAmt);
    pushTotalFormula(totStartCol, sumRowP);
    pushTotalFormula(totIntCol, sumRowI);
    pushTotalFormula(totSavCol, sumRowS);
    pushTotalFormula(totRowCol, sumRowTot);
    pushTotalFormula(docChgCol, sumDocChg);
    totalVals.push('');
    totalVals.push(
      filteredPnlRows.length > 0
        ? { formula: `COUNT(${toExcelCol(docChgCol)}3:${toExcelCol(docChgCol)}${lastLoanRowNum})`, result: filteredPnlRows.length }
        : 0
    );

    const totExRow = wsPnl.addRow(totalVals);
    totExRow.height = 23;
    for (let c = 1; c <= countCol; c++) {
      const cell = totExRow.getCell(c);
      cell.font = { bold: true, size: 10, color: { argb: 'FF251B14' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFDE68A' } };
      cell.border = thinBorder;
      if (c >= 10 && c <= docChgCol) cell.numFmt = '₹#,##0';
    }

    wsPnl.addRow([]);
    wsPnl.addRow([]);

    const docRowNum = totalRowNum + 3;
    const intRowNum = totalRowNum + 4;
    const docRow = wsPnl.getRow(docRowNum);
    docRow.getCell(totCollAmtCol).value = 'DOCUMENT CHARGE';
    docRow.getCell(totCollAmtCol).font = { bold: true, size: 10 };
    docRow.getCell(totSavCol).value =
      filteredPnlRows.length > 0
        ? { formula: `+${toExcelCol(docChgCol)}${totalRowNum}`, result: sumDocChg }
        : 0;
    docRow.getCell(totSavCol).numFmt = '₹#,##0';
    docRow.getCell(totSavCol).font = { bold: true, size: 10 };

    const intRow = wsPnl.getRow(intRowNum);
    intRow.getCell(totCollAmtCol).value = 'INTEREST';
    intRow.getCell(totCollAmtCol).font = { bold: true, size: 10 };
    intRow.getCell(totSavCol).value =
      filteredPnlRows.length > 0
        ? { formula: `+${toExcelCol(totIntCol)}${totalRowNum}`, result: sumRowI }
        : 0;
    intRow.getCell(totSavCol).numFmt = '₹#,##0';
    intRow.getCell(totSavCol).font = { bold: true, size: 10 };

    const netRevRow = wsPnl.getRow(totalRowNum + 5);
    netRevRow.getCell(totCollAmtCol).value = 'INT & DOCUMENT CHARGE';
    netRevRow.getCell(totCollAmtCol).font = { bold: true, size: 10, color: { argb: 'FF14532D' } };
    netRevRow.getCell(totSavCol).value = {
      formula: `SUM(${toExcelCol(totSavCol)}${docRowNum}:${toExcelCol(totSavCol)}${intRowNum})`,
      result: sumDocChg + sumRowI
    };
    netRevRow.getCell(totSavCol).numFmt = '₹#,##0';
    netRevRow.getCell(totSavCol).font = { bold: true, size: 10.5, color: { argb: 'FF14532D' } };

    const colWidths: Array<{ width: number }> = [
      { width: 7 },
      { width: 16 },
      { width: 14 },
      { width: 10 },
      { width: 24 },
      { width: 24 },
      { width: 18 },
      { width: 13 },
      { width: 13 }
    ];
    for (let w = 1; w <= maxWeeks; w++) {
      colWidths.push({ width: 11 }, { width: 11 }, { width: 10 }, { width: 11 });
    }
    colWidths.push(
      { width: 15 },
      { width: 15 },
      { width: 13 },
      { width: 13 },
      { width: 12 },
      { width: 13 },
      { width: 16 },
      { width: 14 },
      { width: 9 }
    );
    wsPnl.columns = colWidths;

    // -------------------------------------------------------------------------
    // SHEET 2: EXPENSES REGISTER
    // -------------------------------------------------------------------------
    appendPnlExpensesExcelSheet(wb, filteredExpRows, data.periodLabel, data.branchName);

    // -------------------------------------------------------------------------
    // SHEET 3: EXECUTIVE P&L FINANCIAL STATEMENT
    // -------------------------------------------------------------------------
    const wsStmt = wb.addWorksheet('P&L Statement', { views: [{ showGridLines: true }] });
    const activeFilterNote = [
      filter.dayFilter && filter.dayFilter !== 'ALL' ? `Day: ${filter.dayFilter}` : '',
      filter.search ? `Loan Search: ${filter.search}` : '',
      filter.expenseCategory && filter.expenseCategory !== 'ALL' ? `Exp Cat: ${filter.expenseCategory}` : '',
      filter.expenseSearch ? `Exp Search: ${filter.expenseSearch}` : ''
    ]
      .filter(Boolean)
      .join(' | ') || 'None';

    const revDoc = Number(data.summary?.revenue?.docCharges || 0);
    const revInt = Number(data.summary?.revenue?.interestEarned || 0);
    const revTot = Number(data.summary?.revenue?.totalRevenue || 0);
    const expFuel = Number(data.summary?.expenses?.fuel || 0);
    const expRent = Number(data.summary?.expenses?.rent || 0);
    const expSal = Number(data.summary?.expenses?.salaries || 0);
    const expGen = Number(data.summary?.expenses?.general || 0);
    const expTot = Number(data.summary?.expenses?.totalExpenses || 0);
    const netProfit = Number(data.summary?.netProfit || 0);
    const badDebtLoss = Number(data.summary?.badDebtLoss || 0);
    const netAfterBd = Number(data.summary?.netProfitAfterBadDebt ?? netProfit);

    const stmtRows: any[][] = [
      ['VIGO MFI - PROFIT & LOSS FINANCIAL STATEMENT'],
      ['Branch Scope:', data.branchName, 'Reporting Period:', data.periodLabel],
      ['Loans Disbursed in Period:', data.totals?.disbursedInPeriodCount || 0, 'Principal Disbursed (₹):', data.totals?.totalPrinDisbursed || 0],
      ['Exported At (IST):', formatIstDateTime(new Date()), 'Active Filters:', activeFilterNote],
      [],
      ['OPERATING INFLOWS & REVENUE', 'AMOUNT (₹)'],
      ['Documentation & Processing Fees (Upfront)', revDoc],
      ['Repayment Interest Realized', revInt],
      ['TOTAL OPERATING REVENUE', { formula: 'SUM(B7:B8)', result: revTot }],
      [],
      ['OPERATING OUTFLOWS & EXPENDITURE', 'AMOUNT (₹)'],
      ['Route Travel & Fuel Reimbursements', expFuel],
      ['Branch Rent & Electricity Utilities', expRent],
      ['Staff Salaries, Allowances & Field Incentives', expSal],
      ['Printing, Stationery & General Admin', expGen],
      ['TOTAL OPERATING EXPENDITURES', { formula: 'SUM(B12:B15)', result: expTot }],
      [],
      ['NET FINANCIAL PERFORMANCE', 'AMOUNT (₹) / %'],
      ['NET OPERATING PROFIT / SURPLUS', { formula: 'B9-B16', result: netProfit }],
      ['OPERATING PROFIT MARGIN', `${data.summary?.profitMargin || 0}%`],
      [`BAD DEBTS AT-RISK PRINCIPAL (${data.summary?.badDebtCount || 0} Loans)`, badDebtLoss],
      ['NET PROFIT AFTER BAD DEBTS EXPOSURE', { formula: 'B19-B21', result: netAfterBd }]
    ];

    stmtRows.forEach((r, idx) => {
      const row = wsStmt.addRow(r);
      const r1Idx = idx + 1;
      if (r1Idx === 1) {
        wsStmt.mergeCells(1, 1, 1, 4);
        row.height = 26;
        const c = row.getCell(1);
        c.font = { bold: true, size: 12, color: { argb: 'FFFBBF24' } };
        c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF251B14' } };
        c.alignment = { vertical: 'middle', horizontal: 'center' };
      } else if ([6, 11, 18].includes(r1Idx)) {
        row.height = 22;
        for (let c = 1; c <= 2; c++) {
          const cell = row.getCell(c);
          cell.font = { bold: true, size: 10, color: { argb: 'FFFFFFFF' } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF34271E' } };
          cell.border = thinBorder;
        }
      } else if ([9, 16, 19, 22].includes(r1Idx)) {
        row.height = 21;
        for (let c = 1; c <= 2; c++) {
          const cell = row.getCell(c);
          cell.font = { bold: true, size: 10, color: { argb: 'FF251B14' } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
          cell.border = thinBorder;
          if (c === 2) cell.numFmt = '₹#,##0';
        }
      } else if (r.length >= 2) {
        row.height = 19;
        for (let c = 1; c <= Math.max(2, r.length); c++) {
          const cell = row.getCell(c);
          cell.font = { size: 10, bold: r1Idx <= 4 && c % 2 === 1 };
          cell.border = thinBorder;
          if ((r1Idx === 3 && c === 4) || (r1Idx > 5 && c === 2 && r1Idx !== 20)) {
            cell.numFmt = '₹#,##0';
          }
        }
      }
    });
    wsStmt.columns = [{ width: 46 }, { width: 24 }, { width: 24 }, { width: 24 }];

    const buf = await wb.xlsx.writeBuffer();
    return Buffer.from(buf);
  }

  // 5b. Standalone Expenses Excel Export (Lightweight — queries Expenses only)
  public static async generateExpensesReport(filter: ReportFilter): Promise<Buffer> {
    const branchName = await resolveReportBranchLabel(filter.branchId);

    let startDateObj: Date | null = null;
    let endDateObj: Date | null = null;
    let periodLabel = 'ALL-TIME';
    if (filter.startDate && filter.endDate) {
      const sb = getUtcDayBounds(filter.startDate);
      const eb = getUtcDayBounds(filter.endDate);
      startDateObj = sb.startOfDay;
      endDateObj = eb.endOfDay;
      periodLabel = `${sb.dateKey} to ${eb.dateKey}`;
    }

    const staffCriteria = await resolveStaffCriteria(filter.staffId);
    const expenseRows = await runScopedByTenant(
      filter.branchId,
      async (scopedBranchId) => {
        const expQuery: any = { status: 'APPROVED' };
        if (scopedBranchId) expQuery.branchId = scopedBranchId;
        if (startDateObj && endDateObj) expQuery.expenseDate = { $gte: startDateObj, $lte: endDateObj };
        const rows = (await Expense.find(expQuery).populate('branchId', 'name').sort({ expenseDate: 1 }).lean())
          .filter((e: any) => !isTakeToCoverEntry(e) && matchesExpenseCriteria(e, staffCriteria));
        return rows.map((e: any, idx: number) => buildPnlExpenseRow(e, idx));
      },
      (pl, md) => {
        const combined = [...pl, ...md].sort((a, b) => (a.expenseDateRaw || 0) - (b.expenseDateRaw || 0));
        combined.forEach((e, idx) => { e.sNo = idx + 1; });
        return combined;
      },
      filter.allowedBranchIds
    );

    const filteredExpenses = filterPnlExpenseRows(expenseRows, {
      ...filter,
      expenseSearch: filter.expenseSearch || filter.search
    });
    const wb = new ExcelJS.Workbook();
    appendPnlExpensesExcelSheet(wb, filteredExpenses, periodLabel, branchName);
    const buf = await wb.xlsx.writeBuffer();
    return Buffer.from(buf);
  }

  // 6. Branch Wise Report Shared Compiler & Excel Export
  public static async getBranchWiseSummaryData(allowedBranchIds?: string[]) {
    const allBranches = await withPrimary(() => Branch.find({ active: true }).sort({ name: 1 }).lean());
    const branches = allBranches.filter((b: any) => {
      const bId = String(b._id);
      if (!isBranchTenantReady(b)) return false;
      if (allowedBranchIds !== undefined && !allowedBranchIds.includes(bId)) return false;
      return true;
    });
    const branchStats: any[] = [];
    const todayDateKey = getIstTodayDateKey();

    for (const b of branches) {
      await withTenant(String(b._id), async () => {
        const branchObjId = b._id instanceof mongoose.Types.ObjectId ? b._id : new mongoose.Types.ObjectId(String(b._id));
        const activeStatusList = [...ACTIVE_PORTFOLIO_STATUSES];
        const overdueStatusList = [...OVERDUE_STATUSES];

        const [loanAggRows, paymentAggRows, rawExpenses, groups, ledger] = await Promise.all([
          Loan.aggregate([
            { $match: { branchId: branchObjId, status: { $in: [...DISBURSED_LOAN_STATUSES] } } },
            {
              $group: {
                _id: null,
                disbursed: { $sum: { $ifNull: ['$principal', 0] } },
                docChargesTotal: { $sum: { $ifNull: ['$docCharges', 0] } },
                loanCollected: { $sum: { $ifNull: ['$totalPaid', 0] } },
                borrowersCount: {
                  $sum: { $cond: [{ $in: ['$status', activeStatusList] }, 1, 0] }
                },
                outstanding: {
                  $sum: { $cond: [{ $in: ['$status', activeStatusList] }, { $ifNull: ['$outstandingTotal', 0] }, 0] }
                },
                overdueAmt: {
                  $sum: { $cond: [{ $in: ['$status', overdueStatusList] }, { $ifNull: ['$outstandingTotal', 0] }, 0] }
                }
              }
            }
          ]),
          Payment.aggregate([
            {
              $match: {
                branchId: branchObjId,
                isReversed: false,
                paymentMethod: { $nin: ['DISCOUNT', 'discount'] }
              }
            },
            {
              $group: {
                _id: null,
                payCollected: { $sum: { $ifNull: ['$amount', 0] } }
              }
            }
          ]),
          Expense.find({ branchId: b._id, status: 'APPROVED' })
            .select('amount category description')
            .lean(),
          Group.countDocuments({ branchId: b._id }),
          getFullDailyLedger(b._id, todayDateKey, true, b.code).catch(() => null)
        ]);
        const expenses = rawExpenses.filter((e: any) => !isTakeToCoverEntry(e));
        const lAgg = loanAggRows[0] || {};
        const pAgg = paymentAggRows[0] || {};

        const disbursed = Number(lAgg.disbursed || 0);
        const docChargesTotal = Number(lAgg.docChargesTotal || 0);
        const payCollected = Number(pAgg.payCollected || 0);
        const loanCollected = Number(lAgg.loanCollected || 0);
        const collected = payCollected > 0 ? Math.max(payCollected, loanCollected) : loanCollected;
        const borrowersCount = Number(lAgg.borrowersCount || 0);
        const outstanding = Number(lAgg.outstanding || 0);
        const overdueAmt = Number(lAgg.overdueAmt || 0);
        const totalExp = expenses.reduce((sum: number, e: any) => sum + (e.amount || 0), 0);
        const liveCashBalance = ledger ? (ledger.closingBalance || 0) : (b.cashBalance || 0);
        const caTotal = Array.isArray((b as any).currentAccounts)
          ? (b as any).currentAccounts.reduce((s: number, ca: any) => s + Number(ca?.balance || 0), 0)
          : 0;
        const totalBankBalance = Number(b.bankBalance || 0) + caTotal;

        branchStats.push({
          branchId: b._id,
          code: b.code,
          name: b.name,
          address: b.address,
          phone: b.phone,
          cashBalance: liveCashBalance,
          bankBalance: totalBankBalance,
          docChargesTotal,
          groupsCount: groups,
          borrowersCount,
          disbursedAmount: disbursed,
          collectedAmount: collected,
          outstandingAmount: outstanding,
          overdueAmount: overdueAmt,
          overduePercent: outstanding > 0 ? Math.round((overdueAmt / outstanding) * 100) : 0,
          expensesAmount: totalExp,
          netBalance: (collected + docChargesTotal) - (disbursed + totalExp)
        });
      });
    }

    const consolidated = {
      totalBranches: branches.length,
      totalGroups: branchStats.reduce((sum, b) => sum + b.groupsCount, 0),
      totalBorrowers: branchStats.reduce((sum, b) => sum + b.borrowersCount, 0),
      totalDisbursed: branchStats.reduce((sum, b) => sum + b.disbursedAmount, 0),
      totalDocCharges: branchStats.reduce((sum, b) => sum + (b.docChargesTotal || 0), 0),
      totalCollected: branchStats.reduce((sum, b) => sum + b.collectedAmount, 0),
      totalOutstanding: branchStats.reduce((sum, b) => sum + b.outstandingAmount, 0),
      totalOverdue: branchStats.reduce((sum, b) => sum + b.overdueAmount, 0),
      totalExpenses: branchStats.reduce((sum, b) => sum + b.expensesAmount, 0),
      totalCashBalance: branchStats.reduce((sum, b) => sum + b.cashBalance, 0),
      totalBankBalance: branchStats.reduce((sum, b) => sum + b.bankBalance, 0)
    };

    return { branches: branchStats, consolidated };
  }

  public static async generateBranchWiseReport(allowedBranchIds?: string[]): Promise<Buffer> {
    const { branches: branchStats, consolidated } = await this.getBranchWiseSummaryData(allowedBranchIds);

    const rows: any[] = branchStats.map((b: any) => ({
      'Branch Code': b.code,
      'Branch Name': b.name,
      'Phone': b.phone || '-',
      'Address': b.address || '-',
      'Cash In Hand (₹)': b.cashBalance,
      'Bank Balance (₹)': b.bankBalance,
      'Active Groups': b.groupsCount,
      'Active Borrowers': b.borrowersCount,
      'Total Disbursed (₹)': b.disbursedAmount,
      'Doc Charges (₹)': b.docChargesTotal || 0,
      'Total Collected (₹)': b.collectedAmount,
      'Total Outstanding (₹)': b.outstandingAmount,
      'Overdue Amount (₹)': b.overdueAmount,
      'Overdue %': `${b.overduePercent}%`,
      'Operating Expenses (₹)': b.expensesAmount,
      'Net Operational Balance (₹)': b.netBalance
    }));

    rows.push({
      'Branch Code': 'TOTAL',
      'Branch Name': 'ALL BRANCHES CONSOLIDATED',
      'Phone': '',
      'Address': '',
      'Cash In Hand (₹)': consolidated.totalCashBalance,
      'Bank Balance (₹)': consolidated.totalBankBalance,
      'Active Groups': consolidated.totalGroups,
      'Active Borrowers': consolidated.totalBorrowers,
      'Total Disbursed (₹)': consolidated.totalDisbursed,
      'Doc Charges (₹)': consolidated.totalDocCharges,
      'Total Collected (₹)': consolidated.totalCollected,
      'Total Outstanding (₹)': consolidated.totalOutstanding,
      'Overdue Amount (₹)': consolidated.totalOverdue,
      'Overdue %': consolidated.totalOutstanding > 0 ? `${Math.round((consolidated.totalOverdue / consolidated.totalOutstanding) * 100)}%` : '0%',
      'Operating Expenses (₹)': consolidated.totalExpenses,
      'Net Operational Balance (₹)': (consolidated.totalCollected + consolidated.totalDocCharges) - (consolidated.totalDisbursed + consolidated.totalExpenses)
    });

    const wb = new ExcelJS.Workbook();
    appendSimpleExcelSheet(wb, 'Branch Wise Performance', rows);
    const buf = await wb.xlsx.writeBuffer();
    return Buffer.from(buf);
  }

  // Legacy Excel Export Helpers (Preserved for compatibility)
  public static async generateCollectionReport(filter: ReportFilter): Promise<Buffer> {
    return this.generateDailyReport(filter);
  }

  public static async generateLoanPortfolioReport(filter: ReportFilter): Promise<Buffer> {
    const statusFilter = filter.status && filter.status !== 'ALL' ? String(filter.status) : '';
    const staffCriteria = await resolveStaffCriteria(filter.staffId);
    const loans = await runScopedByTenant(
      filter.branchId,
      async (scopedBranchId) => {
        const query: any = {};
        if (scopedBranchId) query.branchId = scopedBranchId;
        const raw = await Loan.find(query)
          .populate('customerId', 'customerId name phone area')
          .populate('groupId', 'name collectionDay staffName')
          .populate('assignedStaffId', 'name')
          .populate('branchId', 'name')
          .sort({ createdAt: -1 })
          .lean();
        return raw.filter((l: any) => {
          if (!matchesLoanCriteria(l, staffCriteria, statusFilter)) return false;
          if (filter.collectionDay && filter.collectionDay !== 'ALL') {
            if (String(l.groupId?.collectionDay || '').toUpperCase() !== String(filter.collectionDay).toUpperCase()) return false;
          }
          if (filter.search) {
            const q = String(filter.search).trim().toLowerCase();
            const match = [
              l.loanNumber,
              formatShortLoanNumber(l.loanNumber || ''),
              l.customerId?.customerId,
              formatShortCustomerId(l.customerId?.customerId || ''),
              l.customerId?.name,
              l.customerId?.phone,
              l.groupId?.name
            ].some((v) => String(v || '').toLowerCase().includes(q));
            if (!match) return false;
          }
          return true;
        });
      },
      (pl, md) => sortDescByDate([...pl, ...md], 'disbursedDate'),
      filter.allowedBranchIds
    );

    const rows: Array<Record<string, any>> = loans.map((l: any, idx: number) => {
      const isMon = String(l.repaymentFrequency || '').toUpperCase() === 'MONTHLY' || String(l.groupId?.collectionDay || '').toUpperCase() === 'MONTHLY';
      const tenureNum = l.tenureWeeks || 0;
      const tenureLabel = `${tenureNum} ${isMon ? (tenureNum === 1 ? 'Month' : 'Months') : (tenureNum === 1 ? 'Week' : 'Weeks')}`;
      return {
        'S.No': idx + 1,
        'Loan Account': formatShortLoanNumber(l.loanNumber),
        'Customer ID': formatShortCustomerId(l.customerId?.customerId) || '',
        'Customer': l.customerId?.name || '',
        'Phone': l.customerId?.phone || '-',
        'Area': l.customerId?.area || '',
        'Branch': l.branchId?.name || '',
        'Group': l.groupId?.name || '',
        'Collection Day': l.groupId?.collectionDay || '',
        'Assigned Staff': l.assignedStaffId?.name || l.assignedStaffName || l.groupId?.staffName || 'Staff',
        'Cycle': l.cycle || 1,
        'Product Type': l.productType || '',
        'Tenure': tenureLabel,
        'Disbursed Date': formatUtcDmy(l.disbursedDate),
        'Closed Date': l.closedDate ? formatUtcDmy(l.closedDate) : '-',
        'Principal (₹)': l.principal || 0,
        'Interest (₹)': l.interestAmount || 0,
        'Doc Charges (₹)': l.docCharges || 0,
        'Savings (₹)': l.savingsAmount || 0,
        'Savings Returned': l.savingsReturned === true ? 'Returned' : (l.savingsReturned === false ? 'Held' : '-'),
        'Total Payable (₹)': l.totalPayable || 0,
        'Total Paid (₹)': l.totalPaid || 0,
        'Balance (₹)': l.outstandingTotal || 0,
        'Status': formatExportLoanStatus(l.status)
      };
    });

    if (rows.length > 0) {
      rows.push({
        'S.No': '',
        'Loan Account': 'TOTAL',
        'Customer ID': `${rows.length} Loans`,
        'Customer': '',
        'Phone': '',
        'Area': '',
        'Branch': '',
        'Group': '',
        'Collection Day': '',
        'Assigned Staff': '',
        'Cycle': '',
        'Product Type': '',
        'Tenure': '',
        'Disbursed Date': '',
        'Closed Date': '',
        'Principal (₹)': rows.reduce((s, r) => s + Number(r['Principal (₹)'] || 0), 0),
        'Interest (₹)': rows.reduce((s, r) => s + Number(r['Interest (₹)'] || 0), 0),
        'Doc Charges (₹)': rows.reduce((s, r) => s + Number(r['Doc Charges (₹)'] || 0), 0),
        'Savings (₹)': rows.reduce((s, r) => s + Number(r['Savings (₹)'] || 0), 0),
        'Savings Returned': '',
        'Total Payable (₹)': rows.reduce((s, r) => s + Number(r['Total Payable (₹)'] || 0), 0),
        'Total Paid (₹)': rows.reduce((s, r) => s + Number(r['Total Paid (₹)'] || 0), 0),
        'Balance (₹)': rows.reduce((s, r) => s + Number(r['Balance (₹)'] || 0), 0),
        'Status': ''
      });
    }

    const wb = new ExcelJS.Workbook();
    appendSimpleExcelSheet(wb, 'Loan Portfolio', rows.length > 0 ? rows : [{ 'Info': 'No loans found' }]);
    const buf = await wb.xlsx.writeBuffer();
    return Buffer.from(buf);
  }

  public static async generatePendingReport(filter: ReportFilter): Promise<Buffer> {
    return this.generatePendingEmiReport(filter);
  }

  public static async generateCashbookReport(filter: ReportFilter): Promise<Buffer> {
    const startBounds = filter.startDate
      ? getUtcDayBounds(filter.startDate)
      : (filter.date ? getUtcDayBounds(filter.date) : null);
    const endBounds = filter.endDate
      ? getUtcDayBounds(filter.endDate)
      : (filter.date ? getUtcDayBounds(filter.date) : null);

    const txs = await runScopedByTenant(
      filter.branchId,
      async (scopedBranchId) => {
        const query: any = {};
        if (scopedBranchId) query.branchId = scopedBranchId;
        if (startBounds || endBounds) {
          query.transactionDate = {};
          if (startBounds) query.transactionDate.$gte = startBounds.startOfDay;
          if (endBounds) query.transactionDate.$lte = endBounds.endOfDay;
        }
        return CashTransaction.find(query)
          .populate('branchId', 'name')
          .sort({ transactionDate: 1 })
          .lean();
      },
      (pl, md) => [...pl, ...md].sort((a: any, b: any) => new Date(a.transactionDate).getTime() - new Date(b.transactionDate).getTime()),
      filter.allowedBranchIds
    );

    const rows: Array<Record<string, any>> = txs.map((t: any, idx: number) => ({
      'S.No': idx + 1,
      'Date': formatIstDmy(t.transactionDate) !== '-' ? formatIstDmy(t.transactionDate) : formatUtcDmy(t.transactionDate),
      'Time (IST)': formatIstTime(t.createdAt || t.transactionDate),
      'Branch': t.branchId?.name || '',
      'Account': t.accountType,
      'Particulars / Category': t.category,
      'V.No': t.vNo || '',
      'Credit (₹)': t.type === 'CREDIT' ? t.amount : 0,
      'Debit (₹)': t.type === 'DEBIT' ? t.amount : 0,
      'Running Balance (₹)': t.runningBalance ?? 0,
      'Description': t.description || ''
    }));

    if (rows.length > 0) {
      const totCr = txs.filter((t: any) => t.type === 'CREDIT').reduce((s: number, t: any) => s + Number(t.amount || 0), 0);
      const totDr = txs.filter((t: any) => t.type === 'DEBIT').reduce((s: number, t: any) => s + Number(t.amount || 0), 0);
      rows.push({
        'S.No': '',
        'Date': 'TOTAL',
        'Time (IST)': `${rows.length} Txns`,
        'Branch': '',
        'Account': '',
        'Particulars / Category': '',
        'V.No': '',
        'Credit (₹)': totCr,
        'Debit (₹)': totDr,
        'Running Balance (₹)': '',
        'Description': `Net Movement: ₹${(totCr - totDr).toLocaleString('en-IN')}`
      });
    }

    const wb = new ExcelJS.Workbook();
    appendSimpleExcelSheet(wb, 'Cashbook Ledger', rows.length > 0 ? rows : [{ 'Info': 'No cashbook transactions found' }]);
    const buf = await wb.xlsx.writeBuffer();
    return Buffer.from(buf);
  }
}
