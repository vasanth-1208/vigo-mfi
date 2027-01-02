import { Router, Request, Response } from 'express';
import { Payment } from '../models/Payment';
import { Installment } from '../models/Installment';
import { Loan } from '../models/Loan';
import { Group } from '../models/Group';
import { Customer } from '../models/Customer';
import { Branch } from '../models/Branch';
import { FollowUp } from '../models/FollowUp';
import { User } from '../models/User';
import { CashTransaction } from '../models/CashTransaction';
import { Expense } from '../models/Expense';
import { CollectionDeletionRequest } from '../models/CollectionDeletionRequest';
import { AuditLog } from '../models/AuditLog';
import { adjustBranchCurrentAccountBalance, recordCashbookEntry, recordSavingsReturnRefundOnClosure } from '../services/cashbookService';
import { getNextReceiptNumber } from '../services/receiptService';
import { createNotification } from '../services/notificationService';
import { invalidateLedgerCache, onLedgerCacheInvalidate, validateStaffCashCoversSavingsRefund } from './cashbookRoutes';
import { tenantContext, withPrimary, withTenant } from '../config/tenantContext';
import { attachBranchRef, findTenantForId, mapAcrossUserBranches, resolveScopedBranchId } from '../utils/branchScope';
import { authenticate } from '../middleware/auth';
import {
  assertBranchActionPermission,
  enforceBranchScope,
  extractBranchIdString,
  getRequestTargetBranchId,
  requirePagePermission
} from '../middleware/roles';
import { getUserPagePermission, hasMinPermission } from '../utils/permissions';
import { parseGeoLocation } from '../utils/locationParser';
import {
  ACTIVE_PORTFOLIO_STATUSES,
  getIstTodayDateKey,
  isLastInstallmentCrossed,
  isOverdueLoanStatus,
  resolveOverdueLoanStatus
} from '../utils/loanStatus';
import { doesMonthlyScheduleMatchDate, getIstTodayNoonUtc, getIstTodayStartUtc } from '../utils/dateUtils';
import { formatShortLoanNumber } from '../utils/loanNumberSearch';
import { archiveDeletedRecord, formatAuditFieldValue } from '../utils/auditLogger';

const router = Router();

router.use(authenticate);
router.use(enforceBranchScope);
router.use((req: Request, res: Response, next) => {
  if (req.path.startsWith('/reversal-requests')) {
    if (req.user?.role === 'MAIN_ADMIN') {
      next();
      return;
    }
    const reqTarget = getRequestTargetBranchId(req);
    const targetBranchId = reqTarget || extractBranchIdString(req.user?.branchId) || 'ALL';
    const hasLogsView = hasMinPermission(getUserPagePermission(req.user, 'logs', targetBranchId), 'VIEW');
    const hasCollectionsView = hasMinPermission(getUserPagePermission(req.user, 'collections', targetBranchId), 'VIEW');
    if (hasLogsView || hasCollectionsView) {
      next();
      return;
    }
    res.status(403).json({
      success: false,
      message: "Forbidden: You do not have VIEW access to 'logs' or 'collections' in this branch"
    });
    return;
  }
  requirePagePermission('collections', 'VIEW')(req, res, next);
});

const COLLECTIONS_CACHE_TTL_MS = 5 * 60 * 1000;
const collectionsSheetCache = new Map<string, { payload: any; expiresAt: number }>();

/**
 * Clear cached collection route sheets immediately on writes so updates appear without delay.
 */
export function invalidateCollectionsCache(branchId?: any) {
  if (!branchId) {
    collectionsSheetCache.clear();
    return;
  }
  const bStr = String((branchId as any)?._id || branchId);
  for (const key of collectionsSheetCache.keys()) {
    if (key.includes(`:${bStr}:`) || key.includes(':ALL:') || key.startsWith(`${bStr.toUpperCase()}:`)) {
      collectionsSheetCache.delete(key);
    }
  }
}

onLedgerCacheInvalidate((branchId, _cutoffKey, slices) => {
  if (!slices || slices.length === 0 || slices.some((s) => s === 'portfolio' || s === 'todayRoute' || s === 'overdue')) {
    invalidateCollectionsCache(branchId);
  }
});

const getCollectionsTenantKey = (req: Request): string => {
  const store = tenantContext.getStore();
  if (store?.branchId) return String(store.branchId);
  const branchHint = String(req.query.branchId || req.headers['x-branch-id'] || req.user?.branchId || '').trim();
  return branchHint || 'PRIMARY';
};

const ROUTE_LOAN_SELECT =
  '_id groupId customerId loanNumber principal disbursedDate savingsAmount outstandingTotal status collectionDay repaymentFrequency monthlyScheduleType monthlyDayOfMonth monthlyWeekOrdinal monthlyWeekday tenureWeeks nomineePhone nomineeName assignedStaffId assignedStaffName';
const ROUTE_CUSTOMER_SELECT = 'name phone customerId nomineePhone nomineeName location';
const ROUTE_PAYMENT_SELECT = '_id loanId groupId amount paymentDate createdAt receiptNumber paymentMethod';
const ROUTE_INST_EXPR = {
  _id: '$_id',
  installmentNumber: '$installmentNumber',
  dueDate: '$dueDate',
  paidDate: '$paidDate',
  expectedAmount: '$expectedAmount',
  balanceAmount: '$balanceAmount',
  paidAmount: '$paidAmount',
  status: '$status',
  allocatedPrincipal: '$allocatedPrincipal',
  allocatedInterest: '$allocatedInterest',
  allocatedSavings: '$allocatedSavings'
};

async function resolveSheetStaffFilter(req: Request, queryStaffId: any) {
  const effectiveStaffId = req.user?.role === 'COLLECTION_STAFF'
    ? (req.user?.id || req.user?._id)
    : (queryStaffId && queryStaffId !== 'ALL' && queryStaffId !== 'undefined' && queryStaffId !== 'null' ? String(queryStaffId) : null);

  let staffNameRegexes: RegExp[] = [];
  let groupStaffOr: any[] | null = null;

  if (effectiveStaffId) {
    const staffUser = (req.user?.role === 'COLLECTION_STAFF' && (String(req.user?.id) === String(effectiveStaffId) || String(req.user?._id) === String(effectiveStaffId)))
      ? req.user
      : await User.findById(effectiveStaffId).select('_id username name').lean();

    if (staffUser) {
      const staffUsername = staffUser.username || '';
      const staffName = staffUser.name || '';
      const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const nameParts = staffName.split(' ').filter(Boolean);
      staffNameRegexes = [
        ...(staffUsername ? [new RegExp(`^${esc(staffUsername)}$`, 'i')] : []),
        ...(staffName ? [new RegExp(`^${esc(staffName)}$`, 'i')] : []),
        ...nameParts.map((p: string) => new RegExp(`^${esc(p)}$`, 'i'))
      ];

      const assignedLoanGroupIds = await Loan.find({
        $or: [
          { assignedStaffId: staffUser.id || staffUser._id },
          { assignedStaffName: { $in: staffNameRegexes } }
        ],
        status: { $in: [...ACTIVE_PORTFOLIO_STATUSES] }
      }).distinct('groupId');

      groupStaffOr = [
        { staffId: staffUser.id || staffUser._id },
        { staffName: { $in: staffNameRegexes } },
        { _id: { $in: assignedLoanGroupIds } }
      ];
    }
  }

  return { effectiveStaffId, staffNameRegexes, groupStaffOr };
}

async function fetchInstallmentsByLoanForRoute(
  allLoanIds: any[],
  rangeStart: Date,
  rangeEnd: Date,
  todayMidnight: Date
): Promise<Map<string, any[]>> {
  const installmentsByLoan = new Map<string, any[]>();
  if (allLoanIds.length === 0) return installmentsByLoan;

  const unpaidCutoff = new Date(Math.max(rangeEnd.getTime(), todayMidnight.getTime()));

  // Let Atlas prune past PAID installments and weeks beyond the next 10 upcoming installments
  const aggResults = await Installment.aggregate([
    { $match: { loanId: { $in: allLoanIds } } },
    { $sort: { loanId: 1, installmentNumber: 1 } },
    {
      $group: {
        _id: '$loanId',
        firstInst: { $first: ROUTE_INST_EXPR },
        lastInst: { $last: ROUTE_INST_EXPR },
        relevantInsts: {
          $push: {
            $cond: [
              {
                $or: [
                  { $and: [{ $gte: ['$dueDate', rangeStart] }, { $lte: ['$dueDate', rangeEnd] }] },
                  { $and: [{ $gte: ['$paidDate', rangeStart] }, { $lte: ['$paidDate', rangeEnd] }] },
                  {
                    $and: [
                      { $ne: ['$status', 'PAID'] },
                      { $ne: ['$status', 'BAD_DEBT'] },
                      { $gt: ['$balanceAmount', 0] },
                      {
                        $or: [
                          { $lte: ['$dueDate', unpaidCutoff] },
                          { $eq: ['$status', 'OVERDUE'] }
                        ]
                      }
                    ]
                  }
                ]
              },
              ROUTE_INST_EXPR,
              '$$REMOVE'
            ]
          }
        },
        futureUnpaid: {
          $push: {
            $cond: [
              {
                $and: [
                  { $ne: ['$status', 'PAID'] },
                  { $gt: ['$balanceAmount', 0] },
                  { $ne: ['$status', 'OVERDUE'] },
                  { $ne: ['$status', 'BAD_DEBT'] },
                  { $gt: ['$dueDate', unpaidCutoff] }
                ]
              },
              ROUTE_INST_EXPR,
              '$$REMOVE'
            ]
          }
        }
      }
    },
    {
      $project: {
        firstInst: 1,
        lastInst: 1,
        relevantInsts: 1,
        futureUnpaid: 1
      }
    }
  ]);

  for (const row of aggResults) {
    const mergedById = new Map<string, any>();
    const addDoc = (doc: any) => {
      if (doc && doc._id) mergedById.set(String(doc._id), doc);
    };
    addDoc(row.firstInst);
    for (const inst of row.relevantInsts || []) addDoc(inst);
    for (const inst of row.futureUnpaid || []) addDoc(inst);
    addDoc(row.lastInst);

    const sorted = Array.from(mergedById.values()).sort((a, b) => a.installmentNumber - b.installmentNumber);
    installmentsByLoan.set(String(row._id), sorted);
  }

  return installmentsByLoan;
}

async function fetchRouteEntities(opts: {
  groupIds: any[];
  paymentDateFilter: any;
  overdueExtraPaymentFilter?: any;
  rangeStart: Date;
  rangeEnd: Date;
  todayMidnight: Date;
  effectiveStaffId: any;
  staffNameRegexes: RegExp[];
}) {
  const { groupIds, paymentDateFilter, overdueExtraPaymentFilter, rangeStart, rangeEnd, todayMidnight, effectiveStaffId, staffNameRegexes } = opts;

  if (!groupIds || groupIds.length === 0) {
    return {
      loansByGroup: new Map<string, any[]>(),
      paymentsByGroup: new Map<string, any[]>(),
      installmentsByLoan: new Map<string, any[]>(),
      pendingReversalPaymentIds: new Set<string>(),
      offDatePaymentByInstId: new Map<string, any>(),
      paymentAllocsByInstId: new Map<string, Array<{ paymentDate: Date; amount: number }>>(),
      latestPaymentByLoanId: new Map<string, any>(),
      overduePaymentsByGroup: new Map<string, any[]>()
    };
  }

  const baseLoanAnd: any[] = [
    {
      $or: [
        { disbursedDate: { $lte: rangeEnd } },
        { disbursedDate: null }
      ]
    },
    { status: { $in: [...ACTIVE_PORTFOLIO_STATUSES, 'BAD_DEBT'] } }
  ];
  if (effectiveStaffId) {
    baseLoanAnd.push({
      $or: [
        { assignedStaffId: effectiveStaffId },
        { assignedStaffName: { $in: staffNameRegexes } },
        { assignedStaffId: null }
      ]
    });
  }

  // Run Payment + active Loan queries concurrently instead of waiting sequentially
  const [allRoutePayments, extraOverduePayments, activeLoans] = await Promise.all([
    Payment.find({
      groupId: { $in: groupIds },
      ...paymentDateFilter,
      isReversed: false
    })
      .select(ROUTE_PAYMENT_SELECT)
      .lean(),
    overdueExtraPaymentFilter
      ? Payment.find({
          groupId: { $in: groupIds },
          ...overdueExtraPaymentFilter,
          isReversed: false
        })
          .select(ROUTE_PAYMENT_SELECT)
          .lean()
      : Promise.resolve([] as any[]),
    Loan.find({ groupId: { $in: groupIds }, $and: baseLoanAnd })
      .select(ROUTE_LOAN_SELECT)
      .populate('customerId', ROUTE_CUSTOMER_SELECT)
      .lean()
  ]);

  const activeLoanIdSet = new Set(activeLoans.map(l => String(l._id)));
  const missingPaidLoanIds = Array.from(
    new Set([...allRoutePayments, ...extraOverduePayments].map(p => p.loanId).filter(Boolean).map(String))
  ).filter(id => !activeLoanIdSet.has(id));

  let allLoans = activeLoans;
  if (missingPaidLoanIds.length > 0) {
    const extraPaidLoans = await Loan.find({
      _id: { $in: missingPaidLoanIds },
      groupId: { $in: groupIds }
    })
      .select(ROUTE_LOAN_SELECT)
      .populate('customerId', ROUTE_CUSTOMER_SELECT)
      .lean();
    allLoans = [...activeLoans, ...extraPaidLoans];
  }

  // Also include CLOSED / SETTLED loans in these groups that had an installment due or paid in [rangeStart, rangeEnd]
  const fetchedLoanIdsSet = new Set(allLoans.map(l => String(l._id)));
  const closedLoanQuery: any = {
    groupId: { $in: groupIds },
    status: { $in: ['CLOSED', 'SETTLED'] }
  };
  if (effectiveStaffId) {
    closedLoanQuery.$or = [
      { assignedStaffId: effectiveStaffId },
      { assignedStaffName: { $in: staffNameRegexes } },
      { assignedStaffId: null }
    ];
  }
  const closedIdDocs = await Loan.find(closedLoanQuery).select('_id').lean();
  const candidateClosedIds = closedIdDocs
    .map(d => d._id)
    .filter(id => !fetchedLoanIdsSet.has(String(id)));
  if (candidateClosedIds.length > 0) {
    const matchedClosedIds = await Installment.distinct('loanId', {
      loanId: { $in: candidateClosedIds },
      $or: [
        { dueDate: { $gte: rangeStart, $lte: rangeEnd } },
        { paidDate: { $gte: rangeStart, $lte: rangeEnd } }
      ]
    });
    if (matchedClosedIds.length > 0) {
      const closedRouteLoans = await Loan.find({ _id: { $in: matchedClosedIds } })
        .select(ROUTE_LOAN_SELECT)
        .populate('customerId', ROUTE_CUSTOMER_SELECT)
        .lean();
      allLoans = [...allLoans, ...closedRouteLoans];
    }
  }

  const allLoanIds = allLoans.map(l => l._id);
  const [installmentsByLoan, latestLoanPayAgg] = await Promise.all([
    fetchInstallmentsByLoanForRoute(allLoanIds, rangeStart, rangeEnd, todayMidnight),
    allLoanIds.length > 0
      ? Payment.aggregate([
          { $match: { loanId: { $in: allLoanIds }, isReversed: false } },
          { $sort: { paymentDate: -1, createdAt: -1 } },
          {
            $group: {
              _id: '$loanId',
              doc: {
                $first: {
                  _id: '$_id',
                  loanId: '$loanId',
                  amount: '$amount',
                  receiptNumber: '$receiptNumber',
                  paymentDate: '$paymentDate',
                  paymentMethod: '$paymentMethod'
                }
              }
            }
          }
        ])
      : Promise.resolve([] as any[])
  ]);
  const latestPaymentByLoanId = new Map<string, any>();
  for (const row of latestLoanPayAgg) {
    if (row?._id && row?.doc) {
      latestPaymentByLoanId.set(String(row._id), row.doc);
    }
  }

  const routePaidLoanIdSet = new Set(allRoutePayments.map(p => String(p.loanId)));
  const scheduledPaidInstIds: any[] = [];
  const offDateInstIdSet = new Set<string>();
  for (const [lId, instList] of installmentsByLoan.entries()) {
    for (const inst of instList) {
      if ((inst.paidAmount > 0 || inst.status === 'PAID') && inst.dueDate) {
        const dTime = new Date(inst.dueDate).getTime();
        const isInRange = dTime >= rangeStart.getTime() && dTime <= rangeEnd.getTime();
        const isActivePartial = inst.status === 'PARTIAL' || (Number(inst.paidAmount || 0) > 0 && Number(inst.balanceAmount || 0) > 0);
        if (isInRange || isActivePartial) {
          scheduledPaidInstIds.push(inst._id);
          if (isInRange && !routePaidLoanIdSet.has(lId) && inst.status === 'PAID') {
            offDateInstIdSet.add(String(inst._id));
          }
        }
      }
    }
  }

  const offDatePayments =
    scheduledPaidInstIds.length > 0
      ? await Payment.find({
          'allocations.installmentId': { $in: scheduledPaidInstIds },
          isReversed: false
        })
          .select('loanId amount receiptNumber paymentDate paymentMethod createdAt allocations.installmentId allocations.amount')
          .sort({ paymentDate: -1, createdAt: -1 })
          .lean()
      : [];

  const offDatePaymentByInstId = new Map<string, any>();
  const paymentAllocsByInstId = new Map<string, Array<{ paymentDate: Date; amount: number }>>();
  const scheduledPaidIdSet = new Set(scheduledPaidInstIds.map(String));
  for (const p of offDatePayments) {
    const pDate = new Date((p as any).paymentDate);
    for (const alloc of (p as any).allocations || []) {
      const iKey = String(alloc.installmentId || '');
      if (scheduledPaidIdSet.has(iKey)) {
        if (offDateInstIdSet.has(iKey) && !offDatePaymentByInstId.has(iKey)) {
          offDatePaymentByInstId.set(iKey, p);
        }
        if (!paymentAllocsByInstId.has(iKey)) paymentAllocsByInstId.set(iKey, []);
        paymentAllocsByInstId.get(iKey)!.push({
          paymentDate: pDate,
          amount: Math.max(0, Number(alloc.amount) || 0)
        });
      }
    }
  }

  const allPaymentIdsToCheck = [
    ...allRoutePayments.map(p => p._id),
    ...extraOverduePayments.map(p => p._id),
    ...offDatePayments.map(p => p._id),
    ...Array.from(latestPaymentByLoanId.values()).map((p: any) => p._id)
  ].filter(Boolean);

  const pendingReversalDocs =
    allPaymentIdsToCheck.length > 0
      ? await CollectionDeletionRequest.find({
          paymentId: { $in: allPaymentIdsToCheck },
          status: 'PENDING'
        })
          .select('paymentId')
          .lean()
      : [];

  const pendingReversalPaymentIds = new Set<string>(
    pendingReversalDocs.map((r: any) => String(r.paymentId))
  );

  const loansByGroup = new Map<string, any[]>();
  allLoans.forEach(l => {
    const gid = String(l.groupId);
    if (!loansByGroup.has(gid)) loansByGroup.set(gid, []);
    loansByGroup.get(gid)!.push(l);
  });

  const paymentsByGroup = new Map<string, any[]>();
  allRoutePayments.forEach(p => {
    const gid = String(p.groupId);
    if (!paymentsByGroup.has(gid)) paymentsByGroup.set(gid, []);
    paymentsByGroup.get(gid)!.push(p);
  });

  const overduePaymentsByGroup = new Map<string, any[]>();
  extraOverduePayments.forEach(p => {
    const gid = String(p.groupId);
    if (!overduePaymentsByGroup.has(gid)) overduePaymentsByGroup.set(gid, []);
    overduePaymentsByGroup.get(gid)!.push(p);
  });

  return {
    loansByGroup,
    paymentsByGroup,
    installmentsByLoan,
    pendingReversalPaymentIds,
    offDatePaymentByInstId,
    paymentAllocsByInstId,
    latestPaymentByLoanId,
    overduePaymentsByGroup
  };
}

/**
 * Calculates the exact target date for a given collection weekday in the current operational week.
 * Assumes Monday-to-Sunday operational week cycle.
 */
export function getRouteDateForWeekday(weekday: string, refDate: Date = new Date()): { targetDate: Date; startOfDay: Date; endOfDay: Date } {
  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const istDate = new Date(refDate.getTime() + istOffsetMs);

  const dayOfWeek = istDate.getUTCDay(); // 0=Sun, 1=Mon, 2=Tue, 3=Wed, 4=Thu, 5=Fri, 6=Sat
  const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;

  const mondayYear = istDate.getUTCFullYear();
  const mondayMonth = istDate.getUTCMonth();
  const mondayDay = istDate.getUTCDate() + diffToMonday;

  const dayOffsets: Record<string, number> = {
    MONDAY: 0,
    TUESDAY: 1,
    WEDNESDAY: 2,
    THURSDAY: 3,
    FRIDAY: 4,
    SATURDAY: 5,
    SUNDAY: 6
  };

  const offset = dayOffsets[weekday.toUpperCase()] ?? 0;

  if (weekday.toUpperCase() === 'MONTHLY') {
    const y = istDate.getUTCFullYear();
    const m = istDate.getUTCMonth();
    const d = istDate.getUTCDate();
    const lastDayOfMonth = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    return {
      targetDate: new Date(Date.UTC(y, m, d, 12, 0, 0)),
      startOfDay: new Date(Date.UTC(y, m, 1, 0, 0, 0, 0)),
      endOfDay: new Date(Date.UTC(y, m, lastDayOfMonth, 23, 59, 59, 999))
    };
  }

  const targetDate = new Date(Date.UTC(mondayYear, mondayMonth, mondayDay + offset, 12, 0, 0));
  const startOfDay = new Date(Date.UTC(mondayYear, mondayMonth, mondayDay + offset, 0, 0, 0, 0));
  const endOfDay = new Date(Date.UTC(mondayYear, mondayMonth, mondayDay + offset, 23, 59, 59, 999));

  return { targetDate, startOfDay, endOfDay };
}

function resolveCollectedSavingsRefund(loan: any, insts: any[]): { isSavingsCollected: boolean; refundAmt: number } {
  const savingsAmt = Number(loan?.savingsAmount) || 0;
  if (savingsAmt <= 0) return { isSavingsCollected: false, refundAmt: 0 };
  let collectedSavings = 0;
  let hasAllocSav = false;
  for (const si of insts || []) {
    const aS = Number(si?.allocatedSavings) || 0;
    if (aS > 0) hasAllocSav = true;
    const nonSav = (Number(si?.allocatedPrincipal) || 0) + (Number(si?.allocatedInterest) || 0);
    collectedSavings += Math.min(aS, Math.max(0, (Number(si?.paidAmount) || 0) - nonSav));
  }
  const isSavingsCollected =
    Number(loan?.totalPayable || 0) > (Number(loan?.principal || 0) + Number(loan?.interestAmount || 0)) ||
    hasAllocSav;
  const refundAmt = hasAllocSav ? Math.min(savingsAmt, collectedSavings) : savingsAmt;
  return { isSavingsCollected, refundAmt };
}

function buildRouteMemberRows(
  loans: any[],
  routePayments: any[],
  installmentsByLoan: Map<string, any[]>,
  startOfDay: Date,
  endOfDay: Date,
  todayMidnight: Date,
  collectionDay?: string,
  collectionMode: 'LIVE' | 'OVERDUE' | 'ALL' = 'ALL',
  todayIstKey: string = getIstTodayDateKey(),
  pendingReversalPaymentIds?: Set<string>,
  offDatePaymentByInstId?: Map<string, any>,
  paymentAllocsByInstId?: Map<string, Array<{ paymentDate: Date; amount: number }>>,
  latestPaymentByLoanId?: Map<string, any>,
  overdueExtraPayments?: any[]
) {
  let groupExpected = 0;
  let groupCollected = 0;
  let groupOutstanding = 0;
  let groupRemaining = 0;
  let groupLiveRemaining = 0;
  let groupPaidAfterRoute = 0;
  let liveMembersCount = 0;
  let overdueMembersCount = 0;
  const memberRows: any[] = [];

  const todayIstEndMs = new Date(`${todayIstKey}T18:29:59.999Z`).getTime();
  const todayUtcEndMs = new Date(`${todayIstKey}T23:59:59.999Z`).getTime();
  const isFutureRoute = startOfDay.getTime() > todayMidnight.getTime();

  for (const l of loans) {
    const outTotal = l.outstandingTotal || 0;
    const loanInsts = (installmentsByLoan.get(String(l._id)) || []).slice().sort((a, b) => a.installmentNumber - b.installmentNumber);
    const isLoanClosedOrSettled = (l.status === 'CLOSED' || l.status === 'SETTLED' || outTotal <= 0);
    const lastDueDate = loanInsts.length > 0 ? loanInsts[loanInsts.length - 1]?.dueDate || null : null;
    const isOverdueLoanCandidate = l.status === 'CLOSED_OD' || isLastInstallmentCrossed(lastDueDate, todayIstKey);
    const isLastInstCrossed = !isLoanClosedOrSettled && isOverdueLoanCandidate;

    const useOverduePaymentWindow = Boolean(overdueExtraPayments) && (collectionMode === 'OVERDUE' || isOverdueLoanCandidate);
    const sourcePayments = useOverduePaymentWindow ? overdueExtraPayments! : routePayments;
    const loanPayments = sourcePayments
      .filter(p => String(p.loanId) === String(l._id))
      .sort((a, b) => new Date(a.paymentDate || a.createdAt || 0).getTime() - new Date(b.paymentDate || b.createdAt || 0).getTime());
    const paidOnRouteDate = loanPayments.reduce((sum, p) => sum + (p.amount || 0), 0);
    const lastPayment = loanPayments.length > 0 ? loanPayments[loanPayments.length - 1] : null;

    // Ledger-imported collections on this route date (used only on current/past dates when Payment docs don't exist)
    const paidInstsOnRoute = !isFutureRoute
      ? loanInsts.filter(i => {
          if (!i.paidDate || !(i.paidAmount > 0)) return false;
          const pt = new Date(i.paidDate).getTime();
          if (pt >= startOfDay.getTime() && pt <= endOfDay.getTime()) return true;
          return useOverduePaymentWindow && pt >= todayMidnight.getTime() && pt <= todayUtcEndMs;
        })
      : [];
    const ledgerPaidOnRouteAmt = paidInstsOnRoute.reduce((sum, i) => sum + (i.paidAmount || 0), 0);
    const effectivePaidOnRouteDate = paidOnRouteDate > 0 ? paidOnRouteDate : ledgerPaidOnRouteAmt;

    // Rule: If viewing date is strictly before the loan disbursement date and no payments occurred on this date, this loan did not exist yet!
    const loanDisbursedTime = l.disbursedDate ? new Date(l.disbursedDate).getTime() : 0;
    if (loanDisbursedTime > endOfDay.getTime() && effectivePaidOnRouteDate <= 0) {
      continue;
    }

    // 1. Regular contractual weekly installment amount & route-date assigned totals
    const scheduledOnRouteList = loanInsts.filter(i => {
      const d = new Date(i.dueDate).getTime();
      return d >= startOfDay.getTime() && d <= endOfDay.getTime();
    });
    const scheduledThisWeek = scheduledOnRouteList[0];
    const getEffectiveRouteInstExpected = (i: any): number => {
      const rawExp = Math.max(0, Number(i.expectedAmount) || 0);
      if (i.status === 'WAIVED' || i.status === 'DISCOUNT') {
        return Math.min(rawExp, Math.max(0, Number(i.paidAmount) || 0));
      }
      return rawExp;
    };
    const routeAssignedExpected = scheduledOnRouteList.reduce((sum, i) => sum + getEffectiveRouteInstExpected(i), 0);
    const routeAssignedRemaining = scheduledOnRouteList.reduce((sum, i) => {
      const instExp = getEffectiveRouteInstExpected(i);
      const curPaid = Math.max(0, Number(i.paidAmount) || 0);
      const allocs = paymentAllocsByInstId?.get(String(i._id));
      let paidAsOfEnd = 0;
      if (allocs && allocs.length > 0) {
        const totalAlloc = allocs.reduce((s, a) => s + a.amount, 0);
        const allocAsOfEnd = allocs.reduce(
          (s, a) => (a.paymentDate.getTime() <= endOfDay.getTime() ? s + a.amount : s),
          0
        );
        const legacyPaid = Math.max(0, curPaid - totalAlloc);
        const legacyPaidAsOfEnd =
          legacyPaid > 0 && (!i.paidDate || new Date(i.paidDate).getTime() <= endOfDay.getTime())
            ? legacyPaid
            : 0;
        paidAsOfEnd = allocAsOfEnd + legacyPaidAsOfEnd;
      } else if (curPaid > 0) {
        if (!i.paidDate || new Date(i.paidDate).getTime() <= endOfDay.getTime()) {
          paidAsOfEnd = curPaid;
        }
      }
      return sum + Math.max(0, instExp - paidAsOfEnd);
    }, 0);
    const routeLiveRemaining = isLoanClosedOrSettled
      ? 0
      : scheduledOnRouteList.reduce((sum, i) => sum + Math.max(0, Number(i.balanceAmount) || 0), 0);
    const closedOnOrBeforeRouteEnd = Boolean(
      isLoanClosedOrSettled &&
      l.closedDate &&
      new Date(l.closedDate).getTime() <= endOfDay.getTime()
    );
    const paidAfterRouteDateAmt = isLoanClosedOrSettled
      ? (closedOnOrBeforeRouteEnd ? 0 : Math.max(0, routeAssignedRemaining))
      : Math.max(0, routeAssignedRemaining - routeLiveRemaining);
    let paidAfterRouteAt: Date | null = null;
    if (paidAfterRouteDateAmt > 0) {
      for (const i of scheduledOnRouteList) {
        const allocs = paymentAllocsByInstId?.get(String(i._id)) || [];
        for (const a of allocs) {
          if (a.paymentDate && a.paymentDate.getTime() > endOfDay.getTime()) {
            if (!paidAfterRouteAt || a.paymentDate.getTime() > paidAfterRouteAt.getTime()) {
              paidAfterRouteAt = a.paymentDate;
            }
          }
        }
        if (!paidAfterRouteAt && i.paidDate && new Date(i.paidDate).getTime() > endOfDay.getTime()) {
          paidAfterRouteAt = new Date(i.paidDate);
        }
      }
    }
    const regularWeeklyAmount = scheduledThisWeek?.expectedAmount || loanInsts.find(i => i.balanceAmount > 0)?.expectedAmount || loanInsts[0]?.expectedAmount || 0;

    // For CLOSED/SETTLED loans without payment on this route date:
    // Keep them on LIVE/ALL historical route sheets ONLY if they had a scheduled installment on this route date
    // and closed/settled after this route date (so Paid Later & Route Shortfall stay accurate).
    const wasClosedAfterRouteDate = Boolean(
      isLoanClosedOrSettled &&
      effectivePaidOnRouteDate <= 0 &&
      collectionMode !== 'OVERDUE' &&
      routeAssignedExpected > 0 &&
      (paidAfterRouteDateAmt > 0 || (l.closedDate && new Date(l.closedDate).getTime() > endOfDay.getTime()))
    );
    if (isLoanClosedOrSettled && effectivePaidOnRouteDate <= 0 && !wasClosedAfterRouteDate) {
      continue;
    }

    if (isLastInstCrossed) overdueMembersCount++;
    else liveMembersCount++;

    const keepPaidClosedInOverdue =
      collectionMode === 'OVERDUE' && isLoanClosedOrSettled && effectivePaidOnRouteDate > 0 && isOverdueLoanCandidate;
    if (collectionMode === 'LIVE' && isLastInstCrossed) {
      continue;
    }
    if (collectionMode === 'OVERDUE' && !isLastInstCrossed && !keepPaidClosedInOverdue) {
      continue;
    }

    groupOutstanding += outTotal;

    const isBadDebt = l.status === 'BAD_DEBT' || loanInsts.some(i => i.status === 'BAD_DEBT');

    // 2. Unpaid installments in strict chronological FIFO order
    const unpaidInsts = loanInsts.filter(i => i.status !== 'PAID' && (i.balanceAmount > 0));
    const nextUnpaidInst = unpaidInsts[0];
    const duesUpToThisWeek = unpaidInsts.filter(i => new Date(i.dueDate).getTime() <= endOfDay.getTime());
    const isScheduledPaidOffDate =
      !isLoanClosedOrSettled &&
      !isBadDebt &&
      Boolean(scheduledThisWeek && scheduledThisWeek.status === 'PAID' && duesUpToThisWeek.length === 0 && effectivePaidOnRouteDate === 0);
    const isScheduledPartialOnly =
      !isLoanClosedOrSettled &&
      Boolean(scheduledThisWeek && scheduledThisWeek.status === 'PARTIAL' && effectivePaidOnRouteDate === 0 && duesUpToThisWeek.length <= 1);

    let instToDisplay = nextUnpaidInst;
    let isPaidToday = false;
    let expAmt = 0;
    let instStatus: string = 'PENDING';
    let overdueWeeks = 0;
    let totalDueUpToToday = 0;
    let effectiveTodayPaid = effectivePaidOnRouteDate;

    let resolvedLastPayment = lastPayment;

    const currentWeekRemaining = scheduledThisWeek ? Math.max(0, Number(scheduledThisWeek.balanceAmount) || 0) : 0;
    const isCurrentWeekPaid = Boolean(
      scheduledThisWeek && (scheduledThisWeek.status === 'PAID' || currentWeekRemaining <= 0)
    );
    const pastDueInstsAll = unpaidInsts.filter(
      i => new Date(i.dueDate).getTime() < todayMidnight.getTime() || i.status === 'OVERDUE'
    );

    if (isBadDebt && !isLoanClosedOrSettled) {
      instToDisplay = scheduledThisWeek || nextUnpaidInst || loanInsts[loanInsts.length - 1];
      instStatus = 'BAD_DEBT';
      const targetDue = scheduledThisWeek ? currentWeekRemaining : (nextUnpaidInst ? Math.max(0, Number(nextUnpaidInst.balanceAmount) || 0) : regularWeeklyAmount);
      if (effectivePaidOnRouteDate > 0) {
        isPaidToday = scheduledThisWeek ? isCurrentWeekPaid : effectivePaidOnRouteDate >= targetDue;
        expAmt = scheduledThisWeek ? currentWeekRemaining : Math.max(0, targetDue - effectivePaidOnRouteDate);
      } else {
        isPaidToday = scheduledThisWeek ? (!isFutureRoute && isCurrentWeekPaid) : false;
        expAmt = targetDue;
      }
      overdueWeeks = 0;
    } else if (isLoanClosedOrSettled) {
      instToDisplay = paidInstsOnRoute[paidInstsOnRoute.length - 1] || scheduledThisWeek || loanInsts[loanInsts.length - 1];
      instStatus = 'PAID';
      isPaidToday = effectivePaidOnRouteDate > 0;
      expAmt = 0;
      overdueWeeks = 0;
      effectiveTodayPaid = effectivePaidOnRouteDate;
    } else if (effectivePaidOnRouteDate > 0) {
      // Payments were recorded on this route date (either via Payment receipts or ledger paidDate)
      if (scheduledThisWeek) {
        instToDisplay = scheduledThisWeek;
        overdueWeeks = pastDueInstsAll.length;
        isPaidToday = isCurrentWeekPaid;
        expAmt = currentWeekRemaining;
        if (overdueWeeks > 0) {
          instStatus = isLastInstCrossed ? 'CLOSED_OD' : 'LIVE_OD';
        } else if (isCurrentWeekPaid) {
          instStatus = 'PAID';
        } else if (scheduledThisWeek.status === 'PARTIAL' || (scheduledThisWeek.paidAmount || 0) > 0) {
          instStatus = 'PARTIAL';
        } else {
          instStatus = 'PENDING';
        }
      } else if (duesUpToThisWeek.length === 0) {
        isPaidToday = true;
        instStatus = 'PAID';
        const paidTodayInst = loanInsts.filter(i => i.paidDate && new Date(i.paidDate).getTime() >= startOfDay.getTime() && new Date(i.paidDate).getTime() <= endOfDay.getTime()).pop();
        instToDisplay = paidTodayInst || loanInsts[loanInsts.length - 1];
        expAmt = 0;
        overdueWeeks = 0;
      } else {
        // Customer paid partially or arrears, and has no scheduled installment on this route date (e.g. CLOSED_OD)
        isPaidToday = false;
        instToDisplay = duesUpToThisWeek[0];

        const pastDueRemaining = duesUpToThisWeek.filter(i => new Date(i.dueDate).getTime() < todayMidnight.getTime() || i.status === 'OVERDUE');
        overdueWeeks = pastDueRemaining.length;

        if (overdueWeeks > 0) {
          instStatus = isLastInstCrossed ? 'CLOSED_OD' : 'LIVE_OD';
        } else if (instToDisplay.status === 'PARTIAL') {
          instStatus = 'PARTIAL';
        } else {
          instStatus = 'PENDING';
        }

        expAmt = Math.max(0, Number(instToDisplay.balanceAmount) || 0);
      }
    } else {
      if (isScheduledPaidOffDate) {
        // Installment scheduled for this route week is already marked PAID on an off-date
        instToDisplay = scheduledThisWeek;
        instStatus = 'PAID';
        expAmt = 0;
        overdueWeeks = 0;
        if (!resolvedLastPayment && offDatePaymentByInstId) {
          resolvedLastPayment = offDatePaymentByInstId.get(String(scheduledThisWeek!._id)) || null;
        }
        isPaidToday = !isFutureRoute;
        effectiveTodayPaid = 0;
      } else if (scheduledThisWeek && isCurrentWeekPaid) {
        // Current week installment IS paid (possibly off-date), while earlier prior weeks are still overdue
        instToDisplay = scheduledThisWeek;
        overdueWeeks = pastDueInstsAll.length;
        isPaidToday = !isFutureRoute;
        effectiveTodayPaid = 0;
        expAmt = 0;
        if (!resolvedLastPayment && offDatePaymentByInstId) {
          resolvedLastPayment = offDatePaymentByInstId.get(String(scheduledThisWeek._id)) || null;
        }
        instStatus = overdueWeeks > 0 ? (isLastInstCrossed ? 'CLOSED_OD' : 'LIVE_OD') : 'PAID';
      } else if (!nextUnpaidInst) {
        // All installments cleared up to date
        instStatus = 'PAID';
        instToDisplay = loanInsts[loanInsts.length - 1];
        expAmt = 0;
        overdueWeeks = 0;
        isPaidToday = false;
        effectiveTodayPaid = 0;
      } else if (scheduledThisWeek) {
        // Active route customer with unpaid/partial current-week installment: show & charge ONLY this week's remaining balance
        instToDisplay = scheduledThisWeek;
        expAmt = currentWeekRemaining;
        totalDueUpToToday = duesUpToThisWeek.reduce((sum, i) => sum + (Number(i.balanceAmount) || 0), 0);
        overdueWeeks = pastDueInstsAll.length;

        if (overdueWeeks > 0 || isOverdueLoanStatus(l.status)) {
          instStatus = isLastInstCrossed ? 'CLOSED_OD' : 'LIVE_OD';
        } else if (scheduledThisWeek.status === 'PARTIAL' || (scheduledThisWeek.paidAmount || 0) > 0) {
          instStatus = 'PARTIAL';
        } else {
          instStatus = 'PENDING';
        }
      } else {
        // No installment scheduled on this route date (e.g. CLOSED_OD or post-tenure overdue)
        instToDisplay = nextUnpaidInst;
        expAmt = Math.max(0, Number(nextUnpaidInst.balanceAmount) || 0);

        // Total dues up to this week (FIFO cumulative dues for presets/balance)
        totalDueUpToToday = duesUpToThisWeek.reduce((sum, i) => sum + i.balanceAmount, 0);
        if (totalDueUpToToday === 0) {
          totalDueUpToToday = nextUnpaidInst.balanceAmount;
        }

        // Count overdue weeks (due before todayMidnight)
        overdueWeeks = pastDueInstsAll.length;

        if (overdueWeeks > 0 || isOverdueLoanStatus(l.status)) {
          instStatus = isLastInstCrossed ? 'CLOSED_OD' : 'LIVE_OD';
        } else if (nextUnpaidInst.status === 'PARTIAL') {
          instStatus = 'PARTIAL';
        } else {
          instStatus = 'PENDING';
        }
      }
    }

    // Strict route-date totals (for LIVE & ALL modes), and total overdue totals for OVERDUE mode:
    const balanceDueUpToToday = Math.min(
      outTotal,
      unpaidInsts
        .filter(i => i.dueDate && new Date(i.dueDate).getTime() <= todayIstEndMs)
        .reduce((sum, i) => sum + Math.max(0, Number(i.balanceAmount) || 0), 0)
    );
    const totalOverdueDue = Math.min(outTotal, balanceDueUpToToday || totalDueUpToToday || expAmt);

    // In OVERDUE mode, apply overdue logic; in ALL mode, apply LIVE logic to live accounts and OVERDUE logic to CLOSED_OD accounts
    const useOverdueGroupTotals =
      collectionMode === 'OVERDUE' || (collectionMode === 'ALL' && (isLastInstCrossed || keepPaidClosedInOverdue || (isLoanClosedOrSettled && effectivePaidOnRouteDate > 0 && isOverdueLoanCandidate)));
    if (useOverdueGroupTotals) {
      groupCollected += effectivePaidOnRouteDate;
      groupRemaining += totalOverdueDue;
      groupLiveRemaining += totalOverdueDue;
      groupExpected += totalOverdueDue + effectivePaidOnRouteDate;
    } else {
      groupExpected += routeAssignedExpected;
      groupCollected += effectivePaidOnRouteDate;
      groupRemaining += routeAssignedRemaining;
      groupLiveRemaining += routeLiveRemaining;
      groupPaidAfterRoute += paidAfterRouteDateAmt;
    }

    if (!resolvedLastPayment && latestPaymentByLoanId) {
      resolvedLastPayment = latestPaymentByLoanId.get(String(l._id)) || null;
    }

    const toIstKeyLocal = (dtVal: any): string => {
      if (!dtVal) return '';
      const dt = new Date(dtVal);
      if (isNaN(dt.getTime())) return '';
      return new Date(dt.getTime() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
    };
    const todayKeyLocal = toIstKeyLocal(todayMidnight);
    const oldestDueDateForAge =
      (!isLoanClosedOrSettled && !isPaidToday && expAmt > 0)
        ? (pastDueInstsAll[0]?.dueDate || nextUnpaidInst?.dueDate || instToDisplay?.dueDate || null)
        : null;
    const oldestDueKeyLocal = toIstKeyLocal(oldestDueDateForAge);
    const daysNotPaid =
      oldestDueKeyLocal && todayKeyLocal && oldestDueKeyLocal < todayKeyLocal
        ? Math.max(
            1,
            Math.round(
              (new Date(`${todayKeyLocal}T00:00:00Z`).getTime() -
                new Date(`${oldestDueKeyLocal}T00:00:00Z`).getTime()) /
                86400000
            )
          )
        : 0;
    const isInstPartiallyPaid = Boolean(
      instToDisplay && (instToDisplay.status === 'PARTIAL' || (Number(instToDisplay.paidAmount || 0) > 0 && Number(instToDisplay.balanceAmount || 0) > 0))
    );
    const instLastPaidDate = isInstPartiallyPaid
      ? (paymentAllocsByInstId?.get(String(instToDisplay._id))?.[0]?.paymentDate ||
        instToDisplay?.paidDate ||
        resolvedLastPayment?.paymentDate ||
        null)
      : null;

    memberRows.push({
      loanId: l._id,
      loanNumber: l.loanNumber,
      principal: Number(l.principal || 0),
      customer: l.customerId,
      installmentNumber: instToDisplay?.installmentNumber || null,
      installmentId: instToDisplay?._id || null,
      dueDate: instToDisplay?.dueDate || null,
      paidDate: instToDisplay?.paidDate || null,
      instLastPaidDate,
      daysNotPaid,
      paidCreatedAt: lastPayment?.createdAt || resolvedLastPayment?.createdAt || null,
      installmentStatus: instStatus,
      overdueType: (overdueWeeks > 0 || isOverdueLoanStatus(l.status)) ? (isLastInstCrossed ? 'CLOSED_OD' : 'LIVE_OD') : null,
      loanStatus: l.status,
      isLastInstallmentCrossed: isLastInstCrossed,
      lastInstallmentDueDate: lastDueDate,
      isBadDebt,
      overdueWeeks,
      collectionDay: collectionDay || l.collectionDay,
      repaymentFrequency: l.repaymentFrequency || ((collectionDay || l.collectionDay) === 'MONTHLY' ? 'MONTHLY' : 'WEEKLY'),
      monthlyScheduleType: l.monthlyScheduleType,
      isPaidToday,
      isCurrentPeriodPaid: isLoanClosedOrSettled || (scheduledThisWeek ? isCurrentWeekPaid : isPaidToday),
      hasScheduledOnRoute: Boolean(scheduledThisWeek),
      isPrePaid: false,
      installmentExpected: regularWeeklyAmount,
      routeExpected: routeAssignedExpected,
      routeRemaining: routeAssignedRemaining,
      liveRemaining: useOverdueGroupTotals ? totalOverdueDue : routeLiveRemaining,
      paidAfterRouteDate: useOverdueGroupTotals ? 0 : paidAfterRouteDateAmt,
      paidAfterRouteAt: useOverdueGroupTotals ? null : paidAfterRouteAt,
      installmentPaid: instToDisplay?.paidAmount || (isPaidToday ? effectiveTodayPaid : 0),
      allocatedPrincipal: instToDisplay?.allocatedPrincipal || 0,
      allocatedInterest: instToDisplay?.allocatedInterest || 0,
      allocatedSavings: instToDisplay?.allocatedSavings || 0,
      expectedAmount: expAmt,
      totalOverdueDue,
      balanceDueUpToToday,
      todayPaid: effectiveTodayPaid,
      outstandingTotal: outTotal,
      savingsAmount: Number(l.savingsAmount) || 0,
      tenureWeeks: l.tenureWeeks,
      nomineePhone: l.nomineePhone || (l.customerId as any)?.nomineePhone || '',
      nomineeName: l.nomineeName || (l.customerId as any)?.nomineeName || '',
      lastPaymentId: resolvedLastPayment?._id || null,
      lastReceiptNumber: resolvedLastPayment?.receiptNumber || '',
      lastPaymentAmount: resolvedLastPayment?.amount || 0,
      lastPaymentDate: resolvedLastPayment?.paymentDate || null,
      lastPaymentCreatedAt: resolvedLastPayment?.createdAt || null,
      lastPaymentMethod: resolvedLastPayment?.paymentMethod || '',
      reversalPending: Boolean(resolvedLastPayment && pendingReversalPaymentIds?.has(String(resolvedLastPayment._id))),
      upcomingInstallments: unpaidInsts.map(i => ({
        _id: i._id,
        installmentNumber: i.installmentNumber,
        dueDate: i.dueDate,
        expectedAmount: i.expectedAmount,
        paidAmount: Number(i.paidAmount) || 0,
        balanceAmount: i.balanceAmount,
        status: i.status || 'PENDING',
        allocatedPrincipal: i.allocatedPrincipal || 0,
        allocatedInterest: i.allocatedInterest || 0,
        allocatedSavings: i.allocatedSavings || 0
      }))
    });
  }

  // Ensure Bad Debts are shown at the very last place of each group's member list
  // In OVERDUE / ALL modes, place CLOSED_OD accounts sorted most recently finished first by lastInstallmentDueDate DESC
  memberRows.sort((a, b) => {
    const aBad = (a.installmentStatus === 'BAD_DEBT' || a.isBadDebt) ? 1 : 0;
    const bBad = (b.installmentStatus === 'BAD_DEBT' || b.isBadDebt) ? 1 : 0;
    if (aBad !== bBad) return aBad - bBad;
    if (collectionMode === 'OVERDUE' || collectionMode === 'ALL') {
      const aClosedOd = a.isLastInstallmentCrossed ? 1 : 0;
      const bClosedOd = b.isLastInstallmentCrossed ? 1 : 0;
      if (aClosedOd !== bClosedOd) return aClosedOd - bClosedOd;
      if (aClosedOd === 1 && bClosedOd === 1) {
        const aTime = a.lastInstallmentDueDate ? new Date(a.lastInstallmentDueDate).getTime() : 0;
        const bTime = b.lastInstallmentDueDate ? new Date(b.lastInstallmentDueDate).getTime() : 0;
        if (aTime !== bTime) return bTime - aTime;
      }
    }
    return 0;
  });

  return {
    groupExpected,
    groupCollected,
    groupOutstanding,
    groupRemaining,
    groupLiveRemaining,
    groupPaidAfterRoute,
    liveMembersCount,
    overdueMembersCount,
    memberRows
  };
}

async function computeCollectedEntriesForPeriod(opts: {
  branchId?: any;
  periodStart: Date;
  periodEnd: Date;
  effectiveStaffId: any;
  staffNameRegexes: RegExp[];
  offRouteWeekdayStr?: string;
}) {
  const { branchId, periodStart, periodEnd, effectiveStaffId, staffNameRegexes, offRouteWeekdayStr } = opts;
  const collPayQuery: any = {
    paymentDate: { $gte: periodStart, $lte: periodEnd },
    isReversed: false
  };
  if (branchId) collPayQuery.branchId = branchId;

  const [markedPayments, ledgerInsts] = await Promise.all([
    Payment.find(collPayQuery)
      .select('amount receiptNumber paymentMethod currentAccountId directToOfficeCa referenceNo paymentDate createdAt collectorId collectionLocation loanId groupId customerId installmentNumbers')
      .populate('customerId', 'name phone customerId')
      .populate({
        path: 'loanId',
        select: 'loanNumber assignedStaffId assignedStaffName customerId collectionDay',
        populate: { path: 'customerId', select: 'name phone customerId' }
      })
      .populate('groupId', 'name groupCode branchId collectionDay staffId staffName')
      .populate('collectorId', 'name')
      .lean(),
    Installment.find({
      ...(branchId ? { branchId } : {}),
      paidDate: { $gte: periodStart, $lte: periodEnd },
      paidAmount: { $gt: 0 },
      status: { $nin: ['DISCOUNT', 'WAIVED'] }
    })
      .select('paidAmount paidDate installmentNumber loanId groupId')
      .populate({
        path: 'loanId',
        select: 'loanNumber assignedStaffId assignedStaffName customerId collectionDay',
        populate: { path: 'customerId', select: 'name phone customerId' }
      })
      .populate('groupId', 'name groupCode branchId collectionDay staffId staffName')
      .lean()
  ]);

  const markedPayIds = (markedPayments as any[]).map(p => p._id).filter(Boolean);
  const pendingRevDocs =
    markedPayIds.length > 0
      ? await CollectionDeletionRequest.find({ paymentId: { $in: markedPayIds }, status: 'PENDING' }).select('paymentId').lean()
      : [];
  const pendingRevSet = new Set<string>(pendingRevDocs.map((r: any) => String(r.paymentId)));

  const markedPayLoanSet = new Set(
    (markedPayments as any[]).map(p => String(p.loanId?._id || p.loanId)).filter(Boolean)
  );
  const matchesCollStaff = (loanObj: any, grpObj: any, collId?: any) => {
    if (!effectiveStaffId) return true;
    const loanStaffId = loanObj?.assignedStaffId ? String(loanObj.assignedStaffId) : '';
    const loanStaffName = String(loanObj?.assignedStaffName || '');
    const grpStaffId = grpObj?.staffId ? String(grpObj.staffId) : '';
    const grpStaffName = String(grpObj?.staffName || '');
    const collStaffId = collId ? String(collId?._id || collId) : '';
    const staffIdStr = String(effectiveStaffId);
    const matchesName = (nm: string) => staffNameRegexes.some((rx) => rx.test(nm));
    return (
      loanStaffId === staffIdStr ||
      grpStaffId === staffIdStr ||
      collStaffId === staffIdStr ||
      matchesName(loanStaffName) ||
      matchesName(grpStaffName)
    );
  };

  let collectedTotal = 0;
  const membersSet = new Set<string>();
  const entries: any[] = [];

  for (const p of markedPayments as any[]) {
    if (!matchesCollStaff(p.loanId, p.groupId, p.collectorId)) continue;
    collectedTotal += p.amount || 0;
    const custObj = p.customerId && typeof p.customerId === 'object' ? p.customerId : p.loanId?.customerId;
    const mKey = String(custObj?._id || p.customerId || p.loanId?.customerId?._id || p.loanId?.customerId || p.loanId?._id || p.loanId || '');
    if (mKey) membersSet.add(mKey);
    const grpDay = String(p.groupId?.collectionDay || p.loanId?.collectionDay || '').toUpperCase();
    const assignedIdStr = p.loanId?.assignedStaffId
      ? String(p.loanId.assignedStaffId)
      : (p.groupId?.staffId ? String(p.groupId.staffId) : '');
    const assignedNameStr = String(p.loanId?.assignedStaffName || p.groupId?.staffName || p.collectorId?.name || 'Branch Staff').trim();
    const collectorIdStr = p.collectorId?._id ? String(p.collectorId._id) : (p.collectorId ? String(p.collectorId) : '');
    const collectorNameStr = String(p.collectorId?.name || '').trim();
    const isMarkedByOther = Boolean(
      collectorNameStr &&
      (assignedIdStr && collectorIdStr
        ? collectorIdStr !== assignedIdStr
        : collectorNameStr.toLowerCase() !== assignedNameStr.toLowerCase())
    );
    entries.push({
      id: String(p._id),
      branchId: String(p.groupId?.branchId || branchId || ''),
      reversalPending: pendingRevSet.has(String(p._id)),
      receiptNumber: p.receiptNumber || '',
      loanId: String(p.loanId?._id || p.loanId || ''),
      loanNumber: p.loanId?.loanNumber || '',
      customerId: String(custObj?._id || ''),
      customerName: custObj?.name || 'Customer',
      customerPhone: custObj?.phone || '',
      groupId: String(p.groupId?._id || p.groupId || ''),
      groupName: p.groupId?.name || 'Unknown Group',
      groupCode: p.groupId?.groupCode || null,
      collectionDay: grpDay,
      repaymentFrequency: String(p.loanId?.repaymentFrequency || (grpDay === 'MONTHLY' ? 'MONTHLY' : 'WEEKLY')).toUpperCase(),
      isOffRoute: Boolean(offRouteWeekdayStr && grpDay && grpDay !== offRouteWeekdayStr && (offRouteWeekdayStr === 'MONTHLY' || grpDay !== 'MONTHLY')),
      staffName: assignedNameStr,
      assignedStaffName: assignedNameStr,
      collectorName: collectorNameStr,
      isMarkedByOther,
      collectionLocation:
        p.collectionLocation?.lat != null && p.collectionLocation?.lng != null
          ? p.collectionLocation
          : null,
      installmentNumbers: Array.isArray(p.installmentNumbers) ? p.installmentNumbers : [],
      paymentMethod: String(p.paymentMethod || 'CASH').toUpperCase(),
      directToOfficeCa: Boolean(p.directToOfficeCa),
      referenceNo: p.referenceNo || '',
      paymentDate: p.paymentDate || p.createdAt,
      recordedAt: p.createdAt || p.paymentDate,
      amount: Number(p.amount || 0)
    });
  }

  for (const inst of ledgerInsts as any[]) {
    const lid = String(inst.loanId?._id || inst.loanId || '');
    if (lid && markedPayLoanSet.has(lid)) continue;
    if (!matchesCollStaff(inst.loanId, inst.groupId)) continue;
    collectedTotal += inst.paidAmount || 0;
    const custObj = inst.loanId?.customerId && typeof inst.loanId.customerId === 'object' ? inst.loanId.customerId : null;
    const mKey = String(custObj?._id || inst.loanId?.customerId || lid);
    if (mKey) membersSet.add(mKey);
    const grpDay = String(inst.groupId?.collectionDay || inst.loanId?.collectionDay || '').toUpperCase();
    entries.push({
      id: `LEDGER-${inst._id}`,
      receiptNumber: 'LEDGER',
      loanId: lid,
      loanNumber: inst.loanId?.loanNumber || '',
      customerId: String(custObj?._id || ''),
      customerName: custObj?.name || 'Customer',
      customerPhone: custObj?.phone || '',
      groupId: String(inst.groupId?._id || inst.groupId || ''),
      groupName: inst.groupId?.name || 'Unknown Group',
      groupCode: inst.groupId?.groupCode || null,
      collectionDay: grpDay,
      repaymentFrequency: String(inst.loanId?.repaymentFrequency || (grpDay === 'MONTHLY' ? 'MONTHLY' : 'WEEKLY')).toUpperCase(),
      isOffRoute: Boolean(offRouteWeekdayStr && grpDay && grpDay !== offRouteWeekdayStr && (offRouteWeekdayStr === 'MONTHLY' || grpDay !== 'MONTHLY')),
      staffName: inst.loanId?.assignedStaffName || inst.groupId?.staffName || 'Branch Staff',
      installmentNumbers: inst.installmentNumber ? [inst.installmentNumber] : [],
      paymentMethod: 'CASH',
      paymentDate: inst.paidDate,
      recordedAt: inst.paidDate,
      amount: Number(inst.paidAmount || 0)
    });
  }

  return { collectedTotal, membersSet, entries };
}

// Active Collection Staff list for route filtering
router.get('/staff-list', async (req: Request, res: Response) => {
  try {
    const branchFilter: any = {};
    const targetBranch = resolveScopedBranchId(req, req.query.branchId, 'collections');
    if (targetBranch) {
      branchFilter.branchId = targetBranch;
    }

    const staff = await withPrimary(() =>
      User.find({ ...branchFilter, role: 'COLLECTION_STAFF', active: true })
        .select('_id name username role branchId phone')
        .sort({ name: 1 })
        .lean()
    );

    res.json({ success: true, staff });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Daily route collection sheet
router.get('/daily-sheet', async (req: Request, res: Response) => {
  try {
    const { weekday = 'MONDAY', branchId, staffId: queryStaffId, date: customDateStr, collectionDate: customCollDateStr, mode = 'LIVE' } = req.query;
    const rawMode = String(mode || 'LIVE').toUpperCase();
    const collectionMode: 'LIVE' | 'OVERDUE' | 'ALL' =
      rawMode === 'OVERDUE' || rawMode === 'ALL' ? (rawMode as 'OVERDUE' | 'ALL') : 'LIVE';
    const weekdayStr = String(weekday).toUpperCase();
    const targetBranchId = resolveScopedBranchId(req, branchId, 'collections');

    let refDate = new Date();
    if (customDateStr && typeof customDateStr === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(customDateStr)) {
      const parts = customDateStr.split('-');
      refDate = new Date(Date.UTC(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10), 12, 0, 0));
    }

    const todayIstKey = getIstTodayDateKey();
    const collectionDateKey =
      customCollDateStr && typeof customCollDateStr === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(customCollDateStr)
        ? customCollDateStr
        : todayIstKey;
    const collDayStart = new Date(`${collectionDateKey}T00:00:00.000Z`);
    const collDayEnd = new Date(`${collectionDateKey}T23:59:59.999Z`);

    const { targetDate, startOfDay, endOfDay } = getRouteDateForWeekday(weekdayStr, refDate);
    const targetDateKey = targetDate.toISOString().split('T')[0];
    const refDateKey = refDate.toISOString().split('T')[0];
    const scopeKey = targetBranchId ? `${getCollectionsTenantKey(req)}:daily:${targetBranchId}` : 'ALL:daily:ALL';
    const effectiveStaffCacheKey = req.user?.role === 'COLLECTION_STAFF'
      ? String(req.user?.id || req.user?._id || 'STAFF')
      : String(queryStaffId || 'ALL');
    const cacheKey = `${scopeKey}:${collectionMode}:${weekdayStr}:${effectiveStaffCacheKey}:${targetDateKey}:${refDateKey}:${collectionDateKey}`;

    const forceRefresh = req.headers['x-force-refresh'] === '1';
    const cached = forceRefresh ? undefined : collectionsSheetCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.json(cached.payload);
      return;
    }

    const targetDayStart = new Date(refDate);
    targetDayStart.setUTCHours(0, 0, 0, 0);
    const targetDayEnd = new Date(refDate);
    targetDayEnd.setUTCHours(23, 59, 59, 999);

    const rangeStart = new Date(Math.min(startOfDay.getTime(), targetDayStart.getTime()));
    const rangeEnd = new Date(Math.max(endOfDay.getTime(), targetDayEnd.getTime()));
    const todayMidnight = new Date(`${todayIstKey}T00:00:00.000Z`);

    let totalModeLive = 0;
    let totalModeOverdue = 0;
    let collectedOnCollectionDateTotal = 0;
    const collectedMembersOnDateSet = new Set<string>();
    const collectedOnDateEntries: any[] = [];

    const perBranchGroupSummaries = await mapAcrossUserBranches(req, targetBranchId, 'collections', async (branch) => {
      const { effectiveStaffId, staffNameRegexes, groupStaffOr } = await resolveSheetStaffFilter(req, queryStaffId);
      const isMonthlyRoute = weekdayStr === 'MONTHLY';
      const query: any = {
        collectionDay: isMonthlyRoute ? 'MONTHLY' : { $in: [weekdayStr, 'MONTHLY'] }
      };
      if (branch._id) query.branchId = branch._id;
      if (groupStaffOr) query.$or = groupStaffOr;

      const [periodStats, groups] = await Promise.all([
        computeCollectedEntriesForPeriod({
          branchId: branch._id,
          periodStart: collDayStart,
          periodEnd: collDayEnd,
          effectiveStaffId,
          staffNameRegexes,
          offRouteWeekdayStr: weekdayStr
        }),
        Group.find(query)
          .select('groupCode name branchId headName headPhone collectionDay monthlyScheduleType monthlyDayOfMonth monthlyWeekOrdinal monthlyWeekday area staffName staffId cycle status totalMembers')
          .sort({ groupCode: 1 })
          .lean()
      ]);
      collectedOnCollectionDateTotal += periodStats.collectedTotal;
      periodStats.membersSet.forEach((mKey) => collectedMembersOnDateSet.add(mKey));
      collectedOnDateEntries.push(...periodStats.entries);
      if (groups.length === 0) return [];

      const groupIds = groups.map(g => g._id);
      const todayUtcEnd = new Date(`${todayIstKey}T23:59:59.999Z`);
      const hasDifferentToday = endOfDay.getTime() < todayMidnight.getTime() || startOfDay.getTime() > todayUtcEnd.getTime();
      const {
        loansByGroup,
        paymentsByGroup,
        installmentsByLoan,
        pendingReversalPaymentIds,
        offDatePaymentByInstId,
        paymentAllocsByInstId,
        latestPaymentByLoanId,
        overduePaymentsByGroup
      } = await fetchRouteEntities({
        groupIds,
        paymentDateFilter: { paymentDate: { $gte: startOfDay, $lte: endOfDay } },
        overdueExtraPaymentFilter: hasDifferentToday
          ? {
              $or: [
                { paymentDate: { $gte: startOfDay, $lte: endOfDay } },
                { paymentDate: { $gte: todayMidnight, $lte: todayUtcEnd } }
              ]
            }
          : undefined,
        rangeStart: startOfDay,
        rangeEnd: endOfDay,
        todayMidnight,
        effectiveStaffId,
        staffNameRegexes
      });

      const summaries: any[] = [];
      for (const grp of groups) {
        const grpLoans = loansByGroup.get(String(grp._id)) || [];
        const grpPayments = paymentsByGroup.get(String(grp._id)) || [];
        const grpOverduePayments = hasDifferentToday ? (overduePaymentsByGroup?.get(String(grp._id)) || []) : grpPayments;
        if (!isMonthlyRoute && grp.collectionDay === 'MONTHLY') {
          if (!doesMonthlyScheduleMatchDate(grp, grpLoans, targetDate) && grpPayments.length === 0) {
            continue;
          }
        }
        if (req.user?.role === 'COLLECTION_STAFF' && grpLoans.length === 0) {
          continue;
        }

        const {
          groupExpected,
          groupCollected,
          groupOutstanding,
          groupRemaining,
          groupLiveRemaining,
          groupPaidAfterRoute,
          liveMembersCount,
          overdueMembersCount,
          memberRows
        } = buildRouteMemberRows(
          grpLoans,
          grpPayments,
          installmentsByLoan,
          startOfDay,
          endOfDay,
          todayMidnight,
          grp.collectionDay,
          collectionMode,
          todayIstKey,
          pendingReversalPaymentIds,
          offDatePaymentByInstId,
          paymentAllocsByInstId,
          latestPaymentByLoanId,
          grpOverduePayments
        );

        totalModeLive += liveMembersCount;
        totalModeOverdue += overdueMembersCount;

        if (memberRows.length === 0 && (collectionMode !== 'ALL' || groupCollected === 0)) {
          continue;
        }

        const latestLastInstallmentDate = memberRows.reduce(
          (maxT: number, m: any) => Math.max(maxT, m.lastInstallmentDueDate ? new Date(m.lastInstallmentDueDate).getTime() : 0),
          0
        );
        const dueUpToTodayTotal = memberRows.reduce((sum: number, m: any) => {
          if (m.isBadDebt || m.installmentStatus === 'BAD_DEBT' || m.isCurrentPeriodPaid) return sum;
          return sum + Math.max(0, Number(m.balanceDueUpToToday || 0));
        }, 0);

        summaries.push({
          group: attachBranchRef(grp, branch),
          expectedTotal: groupExpected,
          collectedToday: groupCollected,
          remainingDue: groupRemaining,
          liveRemainingDue: groupLiveRemaining,
          paidAfterRoute: groupPaidAfterRoute,
          dueUpToTodayTotal,
          outstandingTotal: groupOutstanding,
          latestLastInstallmentDate,
          members: memberRows
        });
      }
      return summaries;
    });

    const groupSummaries = perBranchGroupSummaries
      .flat()
      .sort((a: any, b: any) => {
        if (collectionMode === 'OVERDUE') {
          const diff = (b.latestLastInstallmentDate || 0) - (a.latestLastInstallmentDate || 0);
          if (diff !== 0) return diff;
        }
        return Number(a.group?.groupCode || 0) - Number(b.group?.groupCode || 0);
      });

    collectedOnDateEntries.sort((a, b) => new Date(b.recordedAt || b.paymentDate || 0).getTime() - new Date(a.recordedAt || a.paymentDate || 0).getTime());

    const payload = {
      success: true,
      mode: collectionMode,
      modeCounts: {
        live: totalModeLive,
        overdue: totalModeOverdue,
        all: totalModeLive + totalModeOverdue
      },
      weekday: weekdayStr,
      targetDate: targetDateKey,
      collectionDate: collectionDateKey,
      collectedOnCollectionDate: collectedOnCollectionDateTotal,
      collectedMembersCount: collectedMembersOnDateSet.size,
      collectedEntries: collectedOnDateEntries,
      groups: groupSummaries
    };
    collectionsSheetCache.set(cacheKey, { payload, expiresAt: Date.now() + COLLECTIONS_CACHE_TTL_MS });
    res.json(payload);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Weekly consolidated route collection sheet (Manager & Admin)
router.get('/weekly-sheet', async (req: Request, res: Response) => {
  try {
    const { branchId, staffId: queryStaffId, date: customDateStr, mode = 'LIVE' } = req.query;
    const rawMode = String(mode || 'LIVE').toUpperCase();
    const collectionMode: 'LIVE' | 'OVERDUE' | 'ALL' =
      rawMode === 'OVERDUE' || rawMode === 'ALL' ? (rawMode as 'OVERDUE' | 'ALL') : 'LIVE';
    const targetBranchId = resolveScopedBranchId(req, branchId, 'collections');

    let refDate = new Date();
    if (customDateStr && typeof customDateStr === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(customDateStr)) {
      const parts = customDateStr.split('-');
      refDate = new Date(Date.UTC(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10), 12, 0, 0));
    }

    const { startOfDay: weekStart } = getRouteDateForWeekday('MONDAY', refDate);
    const { endOfDay: weekEnd } = getRouteDateForWeekday('SUNDAY', refDate);
    const weekStartKey = weekStart.toISOString().split('T')[0];

    const scopeKey = targetBranchId ? `${getCollectionsTenantKey(req)}:weekly:${targetBranchId}` : 'ALL:weekly:ALL';
    const effectiveStaffCacheKey = req.user?.role === 'COLLECTION_STAFF'
      ? String(req.user?.id || req.user?._id || 'STAFF')
      : String(queryStaffId || 'ALL');
    const cacheKey = `${scopeKey}:${collectionMode}:${effectiveStaffCacheKey}:${weekStartKey}`;

    const forceRefresh = req.headers['x-force-refresh'] === '1';
    const cached = forceRefresh ? undefined : collectionsSheetCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.json(cached.payload);
      return;
    }

    const weekdays = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];
    const todayIstKey = getIstTodayDateKey();
    const todayMidnight = new Date(`${todayIstKey}T00:00:00.000Z`);

    let totalModeLive = 0;
    let totalModeOverdue = 0;

    const perBranchWeekly = await mapAcrossUserBranches(req, targetBranchId, 'collections', async (branch) => {
      const { effectiveStaffId, staffNameRegexes, groupStaffOr } = await resolveSheetStaffFilter(req, queryStaffId);
      const baseQuery: any = {};
      if (branch._id) baseQuery.branchId = branch._id;
      if (groupStaffOr) baseQuery.$or = groupStaffOr;

      const [groups, weeklyPeriodStats] = await Promise.all([
        Group.find({ ...baseQuery, collectionDay: { $in: [...weekdays, 'MONTHLY'] } })
          .select('groupCode name branchId headName headPhone collectionDay monthlyScheduleType monthlyDayOfMonth monthlyWeekOrdinal monthlyWeekday area staffName staffId cycle status totalMembers')
          .sort({ groupCode: 1 })
          .lean(),
        computeCollectedEntriesForPeriod({
          branchId: branch._id,
          periodStart: weekStart,
          periodEnd: weekEnd,
          effectiveStaffId,
          staffNameRegexes
        })
      ]);
      const groupIds = groups.map(g => g._id);

      const {
        loansByGroup,
        paymentsByGroup,
        installmentsByLoan,
        pendingReversalPaymentIds,
        offDatePaymentByInstId,
        paymentAllocsByInstId,
        latestPaymentByLoanId
      } = await fetchRouteEntities({
        groupIds,
        paymentDateFilter: { paymentDate: { $gte: weekStart, $lte: weekEnd } },
        rangeStart: weekStart,
        rangeEnd: weekEnd,
        todayMidnight,
        effectiveStaffId,
        staffNameRegexes
      });

      const daysData: Record<string, any> = {};
      const allGroupsList: any[] = [];
      let weeklyExpected = 0;
      let weeklyCollected = 0;
      let weeklyRemaining = 0;
      let weeklyLiveRemaining = 0;
      let weeklyPaidAfterRoute = 0;
      let weeklyOutstanding = 0;
      let totalMembers = 0;

      for (const day of weekdays) {
        const { targetDate: dayTargetDate, startOfDay, endOfDay } = getRouteDateForWeekday(day, refDate);
        const dayGroups = groups.filter(g => {
          if (g.collectionDay === day) return true;
          if (g.collectionDay === 'MONTHLY') {
            const grpLoans = loansByGroup.get(String(g._id)) || [];
            const grpAllPay = paymentsByGroup.get(String(g._id)) || [];
            const hasPay = grpAllPay.some(p => {
              const t = new Date(p.paymentDate).getTime();
              return t >= startOfDay.getTime() && t <= endOfDay.getTime();
            });
            return hasPay || doesMonthlyScheduleMatchDate(g, grpLoans, dayTargetDate);
          }
          return false;
        });
        const dayGroupSummaries: any[] = [];
        let dayExpected = 0;
        let dayCollected = 0;
        let dayRemaining = 0;
        let dayLiveRemaining = 0;
        let dayPaidAfterRoute = 0;
        let dayMembers = 0;

        for (const grp of dayGroups) {
          const grpLoans = loansByGroup.get(String(grp._id)) || [];
          if (req.user?.role === 'COLLECTION_STAFF' && grpLoans.length === 0) {
            continue;
          }

          const grpAllPayments = paymentsByGroup.get(String(grp._id)) || [];
          const dayPayments = grpAllPayments.filter(p => {
            const t = new Date(p.paymentDate).getTime();
            return t >= startOfDay.getTime() && t <= endOfDay.getTime();
          });

          const {
            groupExpected,
            groupCollected: grpColl,
            groupOutstanding,
            groupRemaining,
            groupLiveRemaining,
            groupPaidAfterRoute,
            liveMembersCount,
            overdueMembersCount,
            memberRows
          } = buildRouteMemberRows(
            grpLoans,
            dayPayments,
            installmentsByLoan,
            startOfDay,
            endOfDay,
            todayMidnight,
            day,
            collectionMode,
            todayIstKey,
            pendingReversalPaymentIds,
            offDatePaymentByInstId,
            paymentAllocsByInstId,
            latestPaymentByLoanId,
            grpAllPayments
          );

          totalModeLive += liveMembersCount;
          totalModeOverdue += overdueMembersCount;

          if (memberRows.length === 0 && (collectionMode !== 'ALL' || grpColl === 0)) {
            continue;
          }

          const latestLastInstallmentDate = memberRows.reduce(
            (maxT: number, m: any) => Math.max(maxT, m.lastInstallmentDueDate ? new Date(m.lastInstallmentDueDate).getTime() : 0),
            0
          );
          const dueUpToTodayTotal = memberRows.reduce((sum: number, m: any) => {
            if (m.isBadDebt || m.installmentStatus === 'BAD_DEBT' || m.isCurrentPeriodPaid) return sum;
            return sum + Math.max(0, Number(m.balanceDueUpToToday || 0));
          }, 0);

          const summaryItem = {
            group: attachBranchRef(grp, branch),
            collectionDay: day,
            expectedTotal: groupExpected,
            collectedToday: grpColl,
            remainingDue: groupRemaining,
            liveRemainingDue: groupLiveRemaining,
            paidAfterRoute: groupPaidAfterRoute,
            dueUpToTodayTotal,
            outstandingTotal: groupOutstanding,
            latestLastInstallmentDate,
            members: memberRows
          };

          dayGroupSummaries.push(summaryItem);
          allGroupsList.push(summaryItem);

          dayExpected += groupExpected;
          dayCollected += grpColl;
          dayRemaining += groupRemaining;
          dayLiveRemaining += groupLiveRemaining;
          dayPaidAfterRoute += groupPaidAfterRoute;
          dayMembers += memberRows.length;
          weeklyOutstanding += groupOutstanding;
        }

        weeklyExpected += dayExpected;
        weeklyCollected += dayCollected;
        weeklyRemaining += dayRemaining;
        weeklyLiveRemaining += dayLiveRemaining;
        weeklyPaidAfterRoute += dayPaidAfterRoute;
        totalMembers += dayMembers;

        daysData[day] = {
          expected: dayExpected,
          collected: dayCollected,
          remaining: dayRemaining,
          liveRemaining: dayLiveRemaining,
          paidAfterRoute: dayPaidAfterRoute,
          groupsCount: dayGroupSummaries.length,
          membersCount: dayMembers,
          groups: dayGroupSummaries
        };
      }

      return {
        weeklyExpected,
        weeklyCollected: weeklyPeriodStats.collectedTotal,
        weeklyCollectedMembersCount: weeklyPeriodStats.membersSet.size,
        collectedEntries: weeklyPeriodStats.entries,
        weeklyRemaining,
        weeklyLiveRemaining,
        weeklyPaidAfterRoute,
        weeklyOutstanding,
        totalMembers,
        daysData,
        allGroupsList
      };
    });

    const sortGroupsList = (a: any, b: any) => {
      if (collectionMode === 'OVERDUE') {
        const diff = (b.latestLastInstallmentDate || 0) - (a.latestLastInstallmentDate || 0);
        if (diff !== 0) return diff;
      }
      return Number(a.group?.groupCode || 0) - Number(b.group?.groupCode || 0);
    };

    const days: Record<string, any> = {};
    for (const day of weekdays) {
      const dayGroups = perBranchWeekly
        .flatMap(b => b.daysData[day]?.groups || [])
        .sort(sortGroupsList);
      days[day] = {
        expected: perBranchWeekly.reduce((s, b) => s + (b.daysData[day]?.expected || 0), 0),
        collected: perBranchWeekly.reduce((s, b) => s + (b.daysData[day]?.collected || 0), 0),
        remaining: perBranchWeekly.reduce((s, b) => s + (b.daysData[day]?.remaining || 0), 0),
        liveRemaining: perBranchWeekly.reduce((s, b) => s + (b.daysData[day]?.liveRemaining || 0), 0),
        paidAfterRoute: perBranchWeekly.reduce((s, b) => s + (b.daysData[day]?.paidAfterRoute || 0), 0),
        groupsCount: perBranchWeekly.reduce((s, b) => s + (b.daysData[day]?.groupsCount || 0), 0),
        membersCount: perBranchWeekly.reduce((s, b) => s + (b.daysData[day]?.membersCount || 0), 0),
        groups: dayGroups
      };
    }

    const allGroupsList = perBranchWeekly
      .flatMap(b => b.allGroupsList)
      .sort(sortGroupsList);

    const weeklyCollectedEntries = perBranchWeekly
      .flatMap(b => b.collectedEntries || [])
      .sort((a: any, b: any) => new Date(b.recordedAt || b.paymentDate || 0).getTime() - new Date(a.recordedAt || a.paymentDate || 0).getTime());

    const payload = {
      success: true,
      mode: collectionMode,
      modeCounts: {
        live: totalModeLive,
        overdue: totalModeOverdue,
        all: totalModeLive + totalModeOverdue
      },
      weeklySummary: {
        weeklyExpected: perBranchWeekly.reduce((s, b) => s + b.weeklyExpected, 0),
        weeklyCollected: perBranchWeekly.reduce((s, b) => s + b.weeklyCollected, 0),
        collectedMembersCount: perBranchWeekly.reduce((s, b) => s + (b.weeklyCollectedMembersCount || 0), 0),
        weeklyRemaining: perBranchWeekly.reduce((s, b) => s + b.weeklyRemaining, 0),
        weeklyLiveRemaining: perBranchWeekly.reduce((s, b) => s + b.weeklyLiveRemaining, 0),
        weeklyPaidAfterRoute: perBranchWeekly.reduce((s, b) => s + b.weeklyPaidAfterRoute, 0),
        weeklyOutstanding: perBranchWeekly.reduce((s, b) => s + b.weeklyOutstanding, 0),
        totalGroups: allGroupsList.length,
        totalMembers: perBranchWeekly.reduce((s, b) => s + b.totalMembers, 0)
      },
      collectedEntries: weeklyCollectedEntries,
      days,
      groups: allGroupsList
    };
    collectionsSheetCache.set(cacheKey, { payload, expiresAt: Date.now() + COLLECTIONS_CACHE_TTL_MS });
    res.json(payload);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Staff-wise Collections breakdown (Manager & Admin)
router.get('/staff-summary', async (req: Request, res: Response) => {
  try {
    const { branchId, weekday } = req.query;
    const targetBranchId = resolveScopedBranchId(req, branchId, 'collections');

    const dayNamesIst = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
    const istTodayWeekday = dayNamesIst[new Date(Date.now() + 5.5 * 3600 * 1000).getUTCDay()];
    const targetDay = (weekday && weekday !== 'WEEKLY' && weekday !== 'ALL') ? String(weekday).toUpperCase() : istTodayWeekday;
    const { targetDate, startOfDay, endOfDay } = getRouteDateForWeekday(targetDay);

    const groupDayFilter: any = {};
    if (weekday && weekday !== 'WEEKLY' && weekday !== 'ALL') {
      const up = String(weekday).toUpperCase();
      groupDayFilter.collectionDay = up === 'MONTHLY' ? 'MONTHLY' : { $in: [up, 'MONTHLY'] };
    }

    const perBranchStaff = await mapAcrossUserBranches(req, targetBranchId, 'collections', async (branch) => {
      const branchFilter: any = branch._id ? { branchId: branch._id } : {};
      const staffList = await withPrimary(() =>
        User.find({ ...branchFilter, active: true }).select('-passwordHash').sort({ role: 1, name: 1 })
      );

      const rawBranchGroups = await Group.find({
        ...branchFilter,
        ...groupDayFilter
      }).sort({ collectionDay: 1, groupCode: 1 }).lean();

      const allBranchGroups = (weekday && weekday !== 'WEEKLY' && weekday !== 'ALL' && String(weekday).toUpperCase() !== 'MONTHLY')
        ? rawBranchGroups.filter(g => g.collectionDay !== 'MONTHLY' || doesMonthlyScheduleMatchDate(g, [], targetDate))
        : rawBranchGroups;

      const allBranchGroupIds = allBranchGroups.map(g => g._id);

      const [allBranchLoans, allTodayPayments, allTodayLedgerInsts] = allBranchGroupIds.length > 0
        ? await Promise.all([
            Loan.find({
              groupId: { $in: allBranchGroupIds },
              status: { $in: [...ACTIVE_PORTFOLIO_STATUSES] }
            })
              .select('_id groupId assignedStaffId assignedStaffName outstandingTotal')
              .lean(),
            Payment.find({
              groupId: { $in: allBranchGroupIds },
              paymentDate: { $gte: startOfDay, $lte: endOfDay },
              isReversed: false
            })
              .select('_id groupId loanId collectorId amount')
              .lean(),
            Installment.find({
              groupId: { $in: allBranchGroupIds },
              paidDate: { $gte: startOfDay, $lte: endOfDay },
              paidAmount: { $gt: 0 },
              status: { $nin: ['DISCOUNT', 'WAIVED'] }
            }).select('loanId groupId paidAmount').lean()
          ])
        : [[], [], []];

      const allBranchLoanIds = allBranchLoans.map(l => l._id);
      const allActiveInsts = allBranchLoanIds.length > 0
        ? await Installment.find({
            loanId: { $in: allBranchLoanIds },
            status: { $in: ['PENDING', 'PARTIAL', 'OVERDUE'] }
          })
            .select('_id loanId installmentNumber dueDate balanceAmount')
            .sort({ installmentNumber: 1 })
            .lean()
        : [];

      const loansByGroupId = new Map<string, any[]>();
      allBranchLoans.forEach(l => {
        const gid = String(l.groupId);
        if (!loansByGroupId.has(gid)) loansByGroupId.set(gid, []);
        loansByGroupId.get(gid)!.push(l);
      });

      const paymentsByGroupId = new Map<string, any[]>();
      const paidTodayLoanSet = new Set<string>();
      allTodayPayments.forEach(p => {
        const gid = String(p.groupId);
        if (p.loanId) paidTodayLoanSet.add(String(p.loanId));
        if (!paymentsByGroupId.has(gid)) paymentsByGroupId.set(gid, []);
        paymentsByGroupId.get(gid)!.push(p);
      });
      allTodayLedgerInsts.forEach((inst: any) => {
        const lid = String(inst.loanId || '');
        if (lid && paidTodayLoanSet.has(lid)) return;
        const gid = String(inst.groupId);
        if (!paymentsByGroupId.has(gid)) paymentsByGroupId.set(gid, []);
        paymentsByGroupId.get(gid)!.push({
          loanId: inst.loanId,
          groupId: inst.groupId,
          amount: inst.paidAmount || 0,
          isSyntheticLedger: true
        });
      });

      const nextInstByLoanId = new Map<string, any>();
      allActiveInsts.forEach(i => {
        const lid = String(i.loanId);
        if (!nextInstByLoanId.has(lid)) {
          nextInstByLoanId.set(lid, i);
        }
      });

      const staffMatchLookup = staffList.map((staff) => {
        const staffIdStr = String(staff._id);
        const staffUsername = (staff.username || '').toLowerCase().trim();
        const staffName = (staff.name || '').toLowerCase().trim();
        return { staff, staffIdStr, staffUsername, staffName };
      });

      const resolveOwnerId = (grp: any, loan?: any): string | null => {
        if (loan?.assignedStaffId) return String(loan.assignedStaffId);
        if (loan?.assignedStaffName) {
          const low = String(loan.assignedStaffName).toLowerCase().trim();
          const m = staffMatchLookup.find(s => (s.staffUsername && low === s.staffUsername) || (s.staffName && low === s.staffName));
          if (m) return m.staffIdStr;
        }
        if (grp?.staffId) return String(grp.staffId);
        if (grp?.staffName) {
          const low = String(grp.staffName).toLowerCase().trim();
          const m = staffMatchLookup.find(s => (s.staffUsername && low === s.staffUsername) || (s.staffName && low === s.staffName));
          if (m) return m.staffIdStr;
        }
        return null;
      };

      const summaries: any[] = [];
      for (const { staff, staffIdStr } of staffMatchLookup) {
        let staffExpected = 0;
        let staffCollected = 0;
        let staffTotalBorrowers = 0;
        let staffTotalOutstanding = 0;
        const groupBreakdowns = [];

        for (const grp of allBranchGroups) {
          const allGrpLoans = loansByGroupId.get(String(grp._id)) || [];
          const ownedLoans = allGrpLoans.filter(l => resolveOwnerId(grp, l) === staffIdStr);
          const grpPayments = paymentsByGroupId.get(String(grp._id)) || [];
          const ownedPayments = grpPayments.filter(p => {
            if (p.collectorId) return String(p.collectorId) === staffIdStr;
            const loanMatch = ownedLoans.some(l => String(l._id) === String(p.loanId));
            return loanMatch || (allGrpLoans.length === 0 && resolveOwnerId(grp) === staffIdStr);
          });

          if (ownedLoans.length === 0 && ownedPayments.length === 0 && resolveOwnerId(grp) !== staffIdStr) {
            continue;
          }

          const grpColl = ownedPayments.reduce((sum, p) => sum + (p.amount || 0), 0);
          let grpExp = 0;
          let grpOut = 0;

          for (const l of ownedLoans) {
            const nextInst = nextInstByLoanId.get(String(l._id));
            if (nextInst && (!nextInst.dueDate || new Date(nextInst.dueDate).getTime() <= endOfDay.getTime())) {
              grpExp += nextInst.balanceAmount || 0;
            }
            grpOut += (l.outstandingTotal || 0);
          }

          staffExpected += grpExp;
          staffCollected += grpColl;
          staffTotalBorrowers += ownedLoans.length;
          staffTotalOutstanding += grpOut;

          groupBreakdowns.push({
            groupId: grp._id,
            groupCode: grp.groupCode,
            groupName: grp.name,
            collectionDay: grp.collectionDay,
            area: grp.area,
            borrowersCount: ownedLoans.length,
            expectedAmount: grpExp,
            collectedToday: grpColl,
            remainingDue: Math.max(0, grpExp - grpColl)
          });
        }

        summaries.push({
          staffId: staff._id,
          name: staff.name,
          username: staff.username,
          role: staff.role,
          phone: staff.phone || '',
          totalGroups: groupBreakdowns.length,
          totalBorrowers: staffTotalBorrowers,
          expectedAmount: staffExpected,
          collectedToday: staffCollected,
          shortfall: Math.max(0, staffExpected - staffCollected),
          outstandingTotal: staffTotalOutstanding,
          efficiencyPercent: staffExpected > 0 ? Math.round((staffCollected / staffExpected) * 100) : (staffCollected > 0 ? 100 : 0),
          groups: groupBreakdowns
        });
      }
      return summaries;
    });

    const staffMap = new Map<string, any>();
    for (const s of perBranchStaff.flat()) {
      const k = String(s.staffId);
      const existing = staffMap.get(k);
      if (!existing) {
        staffMap.set(k, { ...s, groups: [...s.groups] });
      } else {
        existing.totalGroups += s.totalGroups;
        existing.totalBorrowers += s.totalBorrowers;
        existing.expectedAmount += s.expectedAmount;
        existing.collectedToday += s.collectedToday;
        existing.shortfall = Math.max(0, existing.expectedAmount - existing.collectedToday);
        existing.outstandingTotal += s.outstandingTotal;
        existing.efficiencyPercent = existing.expectedAmount > 0 ? Math.round((existing.collectedToday / existing.expectedAmount) * 100) : (existing.collectedToday > 0 ? 100 : 0);
        existing.groups.push(...s.groups);
      }
    }

    const staffSummaries = Array.from(staffMap.values());
    const totalExpected = staffSummaries.reduce((sum, s) => sum + s.expectedAmount, 0);
    const totalCollected = staffSummaries.reduce((sum, s) => sum + s.collectedToday, 0);

    res.json({
      success: true,
      staffSummaries,
      totals: {
        totalExpected,
        totalCollected,
        totalShortfall: Math.max(0, totalExpected - totalCollected),
        efficiencyPercent: totalExpected > 0 ? Math.round((totalCollected / totalExpected) * 100) : 0
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

interface SingleCollectionInput {
  loanId: string;
  amount: any;
  paymentMethod?: string;
  referenceNo?: string;
  remarks?: string;
  collectionDate?: string;
  installmentId?: string;
  currentAccountId?: string;
  clientMutationId?: string;
  actionType?: 'COLLECT' | 'ADVANCE';
  expectedInstallmentBalance?: number;
  forceApplyNextInstallment?: boolean;
  checkConflicts?: boolean;
  targetInstallmentOnly?: boolean;
  returnSavings?: boolean;
  savingsReturnSource?: 'BRANCH_VAULT' | 'STAFF_HANDOVER' | string | null;
  collectionSource?: 'BRANCH_VAULT' | 'STAFF_HANDOVER' | string | null;
  collectionLocation?: unknown;
  user: any;
}

interface SingleCollectionResult {
  status: 'SYNCED' | 'ALREADY_SYNCED' | 'CONFLICT' | 'FAILED';
  payment?: any;
  updatedLoan?: {
    outstandingTotal: number;
    totalPaid: number;
    status: string;
  };
  conflictReason?: string;
  message?: string;
  existingPaymentInfo?: {
    receiptNumber?: string;
    amount?: number;
    paidAt?: any;
    collectorName?: string;
  };
}

const loanCollectionLocks = new Map<string, Promise<any>>();
async function withLoanCollectionLock<T>(loanId: string, fn: () => Promise<T>): Promise<T> {
  const key = String(loanId || '');
  const prev = loanCollectionLocks.get(key) || Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((res) => { release = res; });
  const next = prev.then(() => gate, () => gate);
  loanCollectionLocks.set(key, next);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (loanCollectionLocks.get(key) === next) {
      loanCollectionLocks.delete(key);
    }
  }
}

/** Normalize an incoming GPS payload or return undefined if missing/invalid. */
function buildValidCollectionLocation(rawLocation: any) {
  const parsed = parseGeoLocation(rawLocation);
  if (!parsed || parsed === 'INVALID') return undefined;
  return {
    lat: parsed.lat,
    lng: parsed.lng,
    ...(parsed.accuracy !== undefined ? { accuracy: parsed.accuracy } : {}),
    capturedAt: parsed.capturedAt || new Date(),
    isCachedFallback: Boolean(parsed.isCachedFallback)
  };
}

/** Reject COLLECTION_STAFF collection submissions when live GPS coordinates are absent or invalid. */
function isStaffLocationMissing(user: any, validLoc: any): string | null {
  if (user?.role === 'COLLECTION_STAFF' && !validLoc) {
    return 'Live GPS location is required for collection staff before marking paid.';
  }
  return null;
}

async function processSingleCollection(input: SingleCollectionInput): Promise<SingleCollectionResult> {
  return withLoanCollectionLock(String(input.loanId || ''), () => processSingleCollectionImpl(input));
}

async function processSingleCollectionImpl(input: SingleCollectionInput): Promise<SingleCollectionResult> {
  const {
    loanId,
    amount,
    paymentMethod = 'CASH',
    referenceNo = '',
    remarks = '',
    collectionDate,
    installmentId,
    currentAccountId,
    clientMutationId,
    actionType = 'COLLECT',
    expectedInstallmentBalance,
    forceApplyNextInstallment = false,
    checkConflicts = false,
    targetInstallmentOnly = false,
    returnSavings = true,
    savingsReturnSource = null,
    collectionSource = null,
    collectionLocation,
    user
  } = input;
  const validCollectionLocation = buildValidCollectionLocation(collectionLocation);
  const shouldReturnSavings = returnSavings !== false && String(returnSavings) !== 'false';
  const rawSavSrc = String(savingsReturnSource || '').trim().toUpperCase();
  const resolvedCashSavSource: 'BRANCH_VAULT' | 'STAFF_HANDOVER' | null =
    shouldReturnSavings && paymentMethod === 'CASH'
      ? (user?.role === 'COLLECTION_STAFF'
          ? 'STAFF_HANDOVER'
          : rawSavSrc === 'STAFF_HANDOVER'
          ? 'STAFF_HANDOVER'
          : 'BRANCH_VAULT')
      : null;
  const rawColSrc = String(collectionSource || '').trim().toUpperCase();
  const resolvedCashColSource: 'BRANCH_VAULT' | 'STAFF_HANDOVER' | null =
    paymentMethod === 'CASH' && user?.role !== 'COLLECTION_STAFF'
      ? (rawColSrc === 'BRANCH_VAULT' || rawColSrc === 'OFFICE'
          ? 'BRANCH_VAULT'
          : rawColSrc === 'STAFF_HANDOVER' || rawColSrc === 'STAFF'
          ? 'STAFF_HANDOVER'
          : null)
      : null;

  // Reject query-operator objects (e.g. { $ne: null }) before they reach a database filter
  if (clientMutationId && typeof clientMutationId !== 'string') {
    return { status: 'FAILED', message: 'Invalid clientMutationId' };
  }
  const payAmt = parseFloat(amount);
  if (!loanId || !Number.isFinite(payAmt) || payAmt <= 0) {
    return { status: 'FAILED', message: 'Valid loanId and amount are required' };
  }
  const gpsErr = isStaffLocationMissing(user, validCollectionLocation);
  if (gpsErr) {
    return { status: 'FAILED', message: gpsErr };
  }

  // 1. Idempotency check: prevent duplicate records on network retry or re-sync
  if (clientMutationId) {
    const existingByMutation = await Payment.findOne({ clientMutationId });
    if (existingByMutation) {
      const existingLoan = await Loan.findById(existingByMutation.loanId);
      return {
        status: 'ALREADY_SYNCED',
        message: 'Already synced previously',
        payment: existingByMutation,
        updatedLoan: existingLoan
          ? {
              outstandingTotal: existingLoan.outstandingTotal,
              totalPaid: existingLoan.totalPaid,
              status: existingLoan.status
            }
          : undefined
      };
    }
  }

  const loan = await Loan.findById(loanId).populate('groupId');
  if (!loan) {
    return { status: 'FAILED', message: 'Loan not found' };
  }

  // Branch authorization check: user must have EDIT+ on 'collections' for loan's branch
  if (!hasMinPermission(getUserPagePermission(user, 'collections', loan.branchId), 'EDIT')) {
    return { status: 'FAILED', message: 'Forbidden: EDIT permission on Collections is required for this branch' };
  }

  if (loan.status === 'CLOSED' || loan.status === 'SETTLED' || (loan.outstandingTotal || 0) <= 0) {
    return {
      status: checkConflicts ? 'CONFLICT' : 'FAILED',
      conflictReason: 'LOAN_CLOSED',
      message: `Cannot record collection on ${loan.status.toLowerCase()} loan (${formatShortLoanNumber(loan.loanNumber)})`
    };
  }

  // Parse collection date (defaulting to current IST noon to avoid UTC boundary shifts)
  let paymentDate = getIstTodayNoonUtc();
  if (collectionDate) {
    const parsedDate = new Date(String(collectionDate).includes('T') ? collectionDate : `${collectionDate}T12:00:00.000Z`);
    if (!isNaN(parsedDate.getTime())) {
      paymentDate = parsedDate;
    }
  }

  // 2. Conflict Detection for Offline Sync (flag for review instead of silently overwriting/double-charging)
  if (checkConflicts && !forceApplyNextInstallment) {
    const getRecentPaymentInfo = async () => {
      const recent = await Payment.findOne({ loanId: loan._id, isReversed: false })
        .sort({ createdAt: -1 })
        .populate('collectorId', 'name')
        .lean();
      if (!recent) return undefined;
      return {
        receiptNumber: recent.receiptNumber,
        amount: recent.amount,
        paidAt: recent.paymentDate || recent.createdAt,
        collectorName: (recent.collectorId as any)?.name || 'Staff/Manager'
      };
    };

    if (installmentId) {
      const targetInst = await Installment.findById(installmentId);
      if (targetInst) {
        const instUnitLabel = (loan.repaymentFrequency === 'MONTHLY' || loan.collectionDay === 'MONTHLY') ? 'Month' : 'Week';
        if (targetInst.status === 'PAID' || (targetInst.balanceAmount || 0) <= 0) {
          const existingPaymentInfo = await getRecentPaymentInfo();
          return {
            status: 'CONFLICT',
            conflictReason: 'INSTALLMENT_ALREADY_PAID',
            message: `${instUnitLabel} #${targetInst.installmentNumber} was already marked paid while offline${existingPaymentInfo?.receiptNumber ? ` (${existingPaymentInfo.receiptNumber})` : ''}.`,
            existingPaymentInfo
          };
        }

        // Detect if a partial payment was made online after staff synced their offline sheet
        if (
          expectedInstallmentBalance !== undefined &&
          expectedInstallmentBalance !== null &&
          targetInst.balanceAmount < expectedInstallmentBalance
        ) {
          const existingPaymentInfo = await getRecentPaymentInfo();
          return {
            status: 'CONFLICT',
            conflictReason: 'PARTIAL_PAYMENT_CHANGED',
            message: `${instUnitLabel} #${targetInst.installmentNumber} remaining due changed online from ₹${expectedInstallmentBalance} to ₹${targetInst.balanceAmount}.`,
            existingPaymentInfo
          };
        }
      }
    } else if (actionType === 'COLLECT') {
      const dayStart = new Date(paymentDate);
      dayStart.setUTCHours(0, 0, 0, 0);
      const dayEnd = new Date(paymentDate);
      dayEnd.setUTCHours(23, 59, 59, 999);
      const existingToday = await Payment.findOne({
        loanId: loan._id,
        isReversed: false,
        paymentDate: { $gte: dayStart, $lte: dayEnd }
      })
        .populate('collectorId', 'name')
        .lean();
      if (existingToday) {
        return {
          status: 'CONFLICT',
          conflictReason: 'DUPLICATE_SAME_DAY_COLLECTION',
          message: `A payment of ₹${existingToday.amount} was already recorded on this date (${existingToday.receiptNumber}).`,
          existingPaymentInfo: {
            receiptNumber: existingToday.receiptNumber,
            amount: existingToday.amount,
            paidAt: existingToday.paymentDate || existingToday.createdAt,
            collectorName: (existingToday.collectorId as any)?.name || 'Staff/Manager'
          }
        };
      }
    }
  }

  // Allocate payment across pending installments (either strict current-week target or FIFO)
  let pendingInstallments: any[] = [];
  if (targetInstallmentOnly && installmentId && !forceApplyNextInstallment) {
    const targeted = await Installment.findOne({
      _id: installmentId,
      loanId: loan._id,
      status: { $in: ['PENDING', 'PARTIAL', 'OVERDUE', 'BAD_DEBT'] }
    });
    if (!targeted || (targeted.balanceAmount || 0) <= 0) {
      return {
        status: checkConflicts ? 'CONFLICT' : 'FAILED',
        conflictReason: 'INSTALLMENT_ALREADY_PAID',
        message: 'Selected current-week installment is already paid.'
      };
    }
    pendingInstallments = [targeted];
  } else {
    pendingInstallments = await Installment.find({
      loanId: loan._id,
      status: { $in: loan.status === 'BAD_DEBT' ? ['PENDING', 'PARTIAL', 'OVERDUE', 'BAD_DEBT'] : ['PENDING', 'PARTIAL', 'OVERDUE'] }
    }).sort({ installmentNumber: 1 });

    if (installmentId && !forceApplyNextInstallment) {
      const targetIdx = pendingInstallments.findIndex(i => String(i._id) === String(installmentId));
      if (targetIdx > 0) {
        if (actionType === 'ADVANCE') {
          pendingInstallments = [
            ...pendingInstallments.slice(targetIdx),
            ...pendingInstallments.slice(0, targetIdx)
          ];
        } else {
          const target = pendingInstallments.splice(targetIdx, 1)[0];
          pendingInstallments.unshift(target);
        }
      }
    }
  }

  const maxAllocatable = pendingInstallments.reduce((sum, inst) => sum + Math.max(0, Number(inst.balanceAmount) || 0), 0);
  const effectiveMaxCollectable = Math.min(Number(loan.outstandingTotal) || 0, maxAllocatable);
  if (maxAllocatable <= 0 || effectiveMaxCollectable <= 0) {
    return {
      status: checkConflicts ? 'CONFLICT' : 'FAILED',
      conflictReason: 'LOAN_CLOSED',
      message: 'No unpaid installments with remaining balance exist on this loan.'
    };
  }
  if (payAmt > effectiveMaxCollectable + 0.01) {
    return {
      status: checkConflicts ? 'CONFLICT' : 'FAILED',
      conflictReason: 'OVERPAYMENT',
      message: `Amount ₹${payAmt} exceeds remaining collectible balance ₹${effectiveMaxCollectable}.`
    };
  }

  if (
    resolvedCashSavSource === 'STAFF_HANDOVER' &&
    user?.role !== 'COLLECTION_STAFF' &&
    Number(loan.savingsAmount) > 0 &&
    Math.max(0, loan.outstandingTotal - payAmt) <= 0
  ) {
    const preInstsForSav = await Installment.find({ loanId: loan._id, status: { $ne: 'WAIVED' } })
      .select('paidAmount allocatedPrincipal allocatedInterest allocatedSavings')
      .lean();
    const { isSavingsCollected, refundAmt } = resolveCollectedSavingsRefund(loan, preInstsForSav as any[]);
    if (isSavingsCollected && refundAmt > 0) {
      try {
        await validateStaffCashCoversSavingsRefund({
          branchId: loan.branchId,
          loan,
          transactionDate: paymentDate,
          refundAmt,
          currentCashInflow: resolvedCashColSource === 'BRANCH_VAULT' ? 0 : payAmt,
          allowNegativeOutOfPocket: true
        });
      } catch (valErr: any) {
        return {
          status: 'FAILED',
          message: valErr?.message || 'Insufficient open staff handover cash for savings refund.'
        };
      }
    }
  }

  let remainingToAllocate = payAmt;
  const allocations: any[] = [];

  for (const inst of pendingInstallments) {
    if (remainingToAllocate <= 0) break;

    const dueOnInst = inst.balanceAmount;
    const allocateAmt = Math.min(remainingToAllocate, dueOnInst);

    inst.paidAmount += allocateAmt;
    inst.balanceAmount -= allocateAmt;
    remainingToAllocate -= allocateAmt;

    inst.paidDate = paymentDate;
    if (inst.balanceAmount <= 0) {
      inst.status = 'PAID';
    } else {
      inst.status = 'PARTIAL';
    }
    await inst.save();

    // Waterfall allocation without rounding: first fill principal, then interest, then savings
    const prevPaid = (inst.paidAmount || 0) - allocateAmt;
    const prevP = Math.min(prevPaid, inst.allocatedPrincipal || 0);
    const prevI = Math.min(Math.max(0, prevPaid - prevP), inst.allocatedInterest || 0);
    const prevS = Math.min(Math.max(0, prevPaid - prevP - prevI), inst.allocatedSavings || 0);

    const capP = Math.max(0, (inst.allocatedPrincipal || 0) - prevP);
    const capI = Math.max(0, (inst.allocatedInterest || 0) - prevI);
    const capS = Math.max(0, (inst.allocatedSavings || 0) - prevS);

    let principalPortion = Math.min(allocateAmt, capP);
    let rem = allocateAmt - principalPortion;
    let interestPortion = Math.min(rem, capI);
    rem -= interestPortion;
    let savingsPortion = Math.min(rem, capS);
    rem -= savingsPortion;
    if (rem > 0) {
      principalPortion += rem;
    }

    allocations.push({
      installmentId: inst._id,
      installmentNumber: inst.installmentNumber,
      amount: allocateAmt,
      principalPortion,
      interestPortion,
      savingsPortion
    });
  }

  if (allocations.length === 0) {
    return { status: 'FAILED', message: 'Failed to allocate payment across loan installments' };
  }

  // Generate unique collision-proof receipt number with atomic retry
  let payment: any;
  let attempts = 0;
  while (attempts < 5) {
    try {
      const loanBranch = await withPrimary(() => Branch.findById(loan.branchId));
      const receiptNumber = await getNextReceiptNumber(loanBranch?.code || 'PP');
      payment = await Payment.create({
        receiptNumber,
        ...(clientMutationId ? { clientMutationId } : {}),
        loanId: loan._id,
        customerId: loan.customerId,
        groupId: loan.groupId,
        branchId: loan.branchId,
        collectorId: user?.id,
        ...(validCollectionLocation ? { collectionLocation: validCollectionLocation } : {}),
        paymentDate: paymentDate,
        amount: payAmt,
        paymentMethod,
        ...(currentAccountId ? { currentAccountId } : {}),
        directToOfficeCa: false,
        ...(resolvedCashColSource ? { collectionSource: resolvedCashColSource } : {}),
        referenceNo,
        remarks,
        allocations
      });
      break;
    } catch (err: any) {
      if (err.code === 11000) {
        // Check if collision happened specifically on clientMutationId from a simultaneous race
        if (clientMutationId) {
          const raced = await Payment.findOne({ clientMutationId });
          if (raced) {
            return {
              status: 'ALREADY_SYNCED',
              message: 'Already synced simultaneously',
              payment: raced
            };
          }
        }
        attempts++;
        continue;
      }
      throw err;
    }
  }
  if (!payment) {
    throw new Error('Failed to generate unique receipt number');
  }

  // Update loan outstanding with exact waterfall allocations
  loan.totalPaid += payAmt;
  loan.outstandingTotal = Math.max(0, loan.outstandingTotal - payAmt);

  const totalAllocP = allocations.reduce((sum, a) => sum + (a.principalPortion || 0), 0);
  const totalAllocI = allocations.reduce((sum, a) => sum + (a.interestPortion || 0), 0);
  loan.outstandingPrincipal = Math.max(0, (loan.outstandingPrincipal || 0) - totalAllocP);
  loan.outstandingInterest = Math.max(0, (loan.outstandingInterest || 0) - totalAllocI);

  if (loan.outstandingTotal <= 0) {
    loan.status = 'CLOSED';
    loan.closedDate = paymentDate;
  } else if (loan.status === 'BAD_DEBT') {
    loan.status = 'BAD_DEBT';
  } else if (isOverdueLoanStatus(loan.status)) {
    const todayMidnight = getIstTodayStartUtc();
    const remainingPastDue = await Installment.countDocuments({
      loanId: loan._id,
      balanceAmount: { $gt: 0 },
      $or: [
        { status: { $in: ['OVERDUE', 'BAD_DEBT'] } },
        { dueDate: { $lt: todayMidnight } }
      ]
    });
    if (remainingPastDue === 0) {
      loan.status = 'ACTIVE';
    } else {
      loan.status = await resolveOverdueLoanStatus(loan._id);
    }
  }
  await loan.save();
  if (loan.status === 'CLOSED') {
    await syncGroupAndCustomerAfterLoanStateChange(loan);
  }

  // Record cashbook inflow immediately for CASH & UPI; BANK_TRANSFER (CA) credits Bank/CA only upon Manager S1/S2 approval
  if (paymentMethod !== 'BANK_TRANSFER') {
    await recordCashbookEntry({
      branchId: loan.branchId,
      transactionDate: paymentDate,
      type: 'CREDIT',
      accountType: paymentMethod === 'CASH' ? 'CASH' : 'BANK',
      category: `${(loan.groupId as any)?.name || 'LOAN'} COLLECTION RECEIVED`,
      amount: payAmt,
      vNo: payment.receiptNumber,
      relatedEntityType: 'COLLECTION',
      relatedEntityId: payment._id,
      description: `Collection receipt ${payment.receiptNumber} (${paymentMethod}). Remarks: ${remarks}`,
      createdById: user?.id
    });
  }

  // Record savings return refund outflow when normal weekly/monthly installments finish and close the loan
  const savingsAmt = Number(loan.savingsAmount) || 0;
  if (loan.status === 'CLOSED' && savingsAmt > 0) {
    const paidInstsForSav = await Installment.find({ loanId: loan._id, status: { $ne: 'WAIVED' } })
      .select('paidAmount allocatedPrincipal allocatedInterest allocatedSavings')
      .lean();
    const { isSavingsCollected, refundAmt } = resolveCollectedSavingsRefund(loan, paidInstsForSav as any[]);
    if (isSavingsCollected && refundAmt > 0) {
      if (shouldReturnSavings) {
        loan.savingsReturned = true;
        loan.savingsReturnedDate = paymentDate;
        loan.savingsReturnMethod = paymentMethod;
        (loan as any).savingsReturnCurrentAccountId =
          paymentMethod === 'BANK_TRANSFER' && currentAccountId ? currentAccountId : null;
        (loan as any).savingsReturnedBy = user?.id || null;
        (loan as any).savingsReturnSource = resolvedCashSavSource;
        await loan.save();
        await recordSavingsReturnRefundOnClosure({
          branchId: loan.branchId,
          loanId: loan._id,
          loanNumber: loan.loanNumber,
          groupName: (loan.groupId as any)?.name || loan.groupName || 'GROUP',
          savingsAmount: refundAmt,
          transactionDate: paymentDate,
          accountType: paymentMethod === 'CASH' ? 'CASH' : 'BANK',
          paymentMethod,
          currentAccountId,
          referenceNo,
          createdById: user?.id,
          savingsReturnSource: resolvedCashSavSource
        });
      } else {
        loan.savingsReturned = false;
        loan.savingsReturnedDate = null;
        loan.savingsReturnMethod = '';
        (loan as any).savingsReturnCurrentAccountId = null;
        (loan as any).savingsReturnedBy = null;
        (loan as any).savingsReturnSource = null;
        await loan.save();
      }
    }
  }

  // Resolve or reduce any active follow-up specifically for this loan
  const activeFollowUps = await FollowUp.find({
    loanId: loan._id,
    status: { $nin: ['RESOLVED', 'BAD_DEBT'] }
  });
  for (const fu of activeFollowUps) {
    const nextPending = Math.max(0, (fu.actualPending || 0) - payAmt);
    fu.actualPending = nextPending;
    if (typeof fu.customerKnown === 'number') {
      fu.customerKnown = Math.max(0, fu.customerKnown - payAmt);
    }
    if (nextPending <= 0) {
      fu.status = 'RESOLVED';
    }
    await fu.save();
  }

  await invalidateLedgerCache(loan.branchId, payment.paymentDate, ['portfolio', 'todayRoute', 'cashbook', 'overdue', 'interest']);

  return {
    status: 'SYNCED',
    message: 'Collection recorded successfully',
    payment,
    updatedLoan: {
      outstandingTotal: loan.outstandingTotal,
      totalPaid: loan.totalPaid,
      status: loan.status
    }
  };
}

// Record payment collection (Requires EDIT permission on 'collections')
router.post('/record', requirePagePermission('collections', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const {
      loanId,
      amount,
      paymentMethod = 'CASH',
      referenceNo = '',
      remarks = '',
      collectionDate,
      installmentId,
      currentAccountId,
      clientMutationId,
      actionType = 'COLLECT',
      targetInstallmentOnly = false,
      returnSavings = true,
      savingsReturnSource = null,
      collectionSource = null,
      collectionLocation
    } = req.body;

    const result = await processSingleCollection({
      loanId,
      amount,
      paymentMethod,
      referenceNo,
      remarks,
      collectionDate,
      installmentId,
      currentAccountId,
      clientMutationId,
      actionType: actionType === 'ADVANCE' ? 'ADVANCE' : 'COLLECT',
      checkConflicts: false,
      targetInstallmentOnly: Boolean(targetInstallmentOnly),
      returnSavings,
      savingsReturnSource,
      collectionSource,
      collectionLocation,
      user: req.user
    });

    if (result.status === 'FAILED') {
      const code = result.message?.includes('not found') ? 404 : result.message?.includes('Forbidden') ? 403 : 400;
      res.status(code).json({ success: false, message: result.message });
      return;
    }

    res.status(201).json({
      success: true,
      alreadySynced: result.status === 'ALREADY_SYNCED',
      message: result.message || 'Collection recorded successfully',
      payment: result.payment,
      updatedLoan: result.updatedLoan
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Idempotent Conflict-Aware Batch Sync for Offline Collection Staff Outbox (Requires EDIT permission)
router.post('/sync-batch', requirePagePermission('collections', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const { items } = req.body;
    if (!Array.isArray(items) || items.length === 0) {
      res.status(400).json({ success: false, message: 'No offline items provided to sync' });
      return;
    }

    const results: any[] = [];
    for (const item of items) {
      try {
        if (!item.clientMutationId) {
          results.push({
            clientMutationId: item.clientMutationId || 'unknown',
            status: 'FAILED',
            message: 'Missing clientMutationId'
          });
          continue;
        }

        let targetTenant = item.branchId && String(item.branchId) !== 'ALL' ? String(item.branchId) : '';
        if (!targetTenant && item.loanId) {
          const locLoan = await findTenantForId<any>(() => Loan.findById(item.loanId).select('_id branchId').lean());
          if (locLoan) targetTenant = locLoan.tenant;
        }
        const runSyncItem = () =>
          processSingleCollection({
            loanId: item.loanId,
            amount: item.amount,
            paymentMethod: 'CASH', // Offline collections are strictly CASH only
            remarks: item.remarks ? `${item.remarks} (Offline Sync)` : 'Offline field cash collection',
            collectionDate: item.collectionDate,
            installmentId: item.installmentId,
            clientMutationId: item.clientMutationId,
            actionType: item.actionType || 'COLLECT',
            expectedInstallmentBalance: item.expectedInstallmentBalance,
            forceApplyNextInstallment: Boolean(item.forceApplyNextInstallment),
            targetInstallmentOnly: Boolean(item.targetInstallmentOnly),
            returnSavings: item.returnSavings,
            savingsReturnSource: item.savingsReturnSource,
            collectionSource: item.collectionSource,
            collectionLocation: item.collectionLocation,
            checkConflicts: true,
            user: req.user
          });
        const resItem = targetTenant ? await withTenant(targetTenant, runSyncItem) : await runSyncItem();

        results.push({
          clientMutationId: item.clientMutationId,
          status: resItem.status,
          receiptNumber: resItem.payment?.receiptNumber,
          payment: resItem.payment,
          updatedLoan: resItem.updatedLoan,
          conflictReason: resItem.conflictReason,
          message: resItem.message,
          existingPaymentInfo: resItem.existingPaymentInfo
        });
      } catch (err: any) {
        results.push({
          clientMutationId: item.clientMutationId,
          status: 'FAILED',
          message: err.message || 'Unexpected error syncing item'
        });
      }
    }

    res.json({
      success: true,
      results
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Fast 1-click Collect Entire Group (Requires EDIT permission)
router.post('/record-group', requirePagePermission('collections', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const { groupId, weekday, paymentMethod = 'CASH', referenceNo = '', currentAccountId = '', remarks = 'Full group collection', collectionDate, mode = 'LIVE', date: customDateStr, returnSavings = true, returnSavingsByLoan = {}, savingsReturnSource = null, savingsReturnSourceByLoan = {}, collectionSource = null, collectionSourceByLoan = {}, collectionLocation } = req.body;
    const validGrpLocation = buildValidCollectionLocation(collectionLocation);
    if (!groupId) {
      res.status(400).json({ success: false, message: 'Valid groupId is required' });
      return;
    }
    const grpGpsErr = isStaffLocationMissing(req.user, validGrpLocation);
    if (grpGpsErr) {
      res.status(400).json({ success: false, message: grpGpsErr });
      return;
    }

    const grp = await Group.findById(groupId);
    if (!grp) {
      res.status(404).json({ success: false, message: 'Group not found' });
      return;
    }
    if (!assertBranchActionPermission(req, res, 'collections', 'EDIT', grp.branchId)) return;

    const targetWeekday = weekday || grp.collectionDay || 'MONDAY';
    let refDate = new Date();
    if (customDateStr && typeof customDateStr === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(customDateStr)) {
      const parts = customDateStr.split('-');
      refDate = new Date(Date.UTC(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10), 12, 0, 0));
    }
    const routeInfo = getRouteDateForWeekday(targetWeekday, refDate);
    const { startOfDay, endOfDay } = routeInfo;
    const todayIstKey = getIstTodayDateKey();
    const rawMode = String(mode || 'LIVE').toUpperCase();
    const collectionMode: 'LIVE' | 'OVERDUE' | 'ALL' =
      rawMode === 'OVERDUE' || rawMode === 'ALL' ? (rawMode as 'OVERDUE' | 'ALL') : 'LIVE';

    // Target installment is matched against the route schedule, while physical cash is stamped on collectionDate
    let paymentDate = getIstTodayNoonUtc();
    if (collectionDate) {
      const parsedDate = new Date(String(collectionDate).includes('T') ? collectionDate : `${collectionDate}T12:00:00.000Z`);
      if (!isNaN(parsedDate.getTime())) {
        paymentDate = parsedDate;
      }
    }

    const loanFilter: any = {
      groupId: grp._id,
      status: { $in: [...ACTIVE_PORTFOLIO_STATUSES] },
      $or: [{ disbursedDate: { $lte: endOfDay } }, { disbursedDate: null }]
    };
    if (req.user?.role === 'COLLECTION_STAFF') {
      const { effectiveStaffId, staffNameRegexes } = await resolveSheetStaffFilter(req, undefined);
      if (effectiveStaffId) {
        loanFilter.$and = [{
          $or: [
            { assignedStaffId: effectiveStaffId },
            { assignedStaffName: { $in: staffNameRegexes } },
            { assignedStaffId: null }
          ]
        }];
      }
    }

    const [loanBranch, loans] = await Promise.all([
      withPrimary(() => Branch.findById(grp.branchId).select('code').lean()),
      Loan.find(loanFilter)
    ]);

    const groupLoanIds = loans.map(l => l._id);
    const allInsts = groupLoanIds.length > 0
      ? await Installment.find({
          loanId: { $in: groupLoanIds }
        }).sort({ installmentNumber: 1 })
      : [];

    const instsByLoan = new Map<string, any[]>();
    for (const inst of allInsts) {
      const lid = String(inst.loanId);
      if (!instsByLoan.has(lid)) instsByLoan.set(lid, []);
      instsByLoan.get(lid)!.push(inst);
    }

    const branchCode = loanBranch?.code || 'PP';
    const recordedPayments: any[] = [];
    let groupTotalCollected = 0;

    for (const loan of loans) {
      const loanInsts = instsByLoan.get(String(loan._id)) || [];
      const lastDueDate = loanInsts.length > 0 ? loanInsts[loanInsts.length - 1]?.dueDate || null : null;
      const isLastInstCrossed = loan.status === 'CLOSED_OD' || isLastInstallmentCrossed(lastDueDate, todayIstKey);
      if (collectionMode === 'LIVE' && isLastInstCrossed) continue;
      if (collectionMode === 'OVERDUE' && !isLastInstCrossed) continue;

      // Collect ONLY the current route installment when scheduled on this date; otherwise oldest unpaid up to endOfDay
      const scheduledThisWeek = loanInsts.find(i => {
        const t = new Date(i.dueDate).getTime();
        return t >= startOfDay.getTime() && t <= endOfDay.getTime();
      });
      let targetInst: any = null;
      if (scheduledThisWeek) {
        if (scheduledThisWeek.status !== 'PAID' && (scheduledThisWeek.balanceAmount || 0) > 0) {
          targetInst = scheduledThisWeek;
        }
      } else {
        const unpaidInstsDue = loanInsts.filter(
          i => i.status !== 'PAID' && (i.balanceAmount > 0) && new Date(i.dueDate).getTime() <= endOfDay.getTime()
        );
        targetInst = unpaidInstsDue[0] || null;
      }

      if (!targetInst) {
        continue;
      }
      const instsToPay = [targetInst];
      const payAmt = Math.min(loan.outstandingTotal, targetInst.balanceAmount);

      if (payAmt <= 0) continue;

      const grpSavAmt = Number(loan.savingsAmount) || 0;
      const grpRetChoice = returnSavingsByLoan && Object.prototype.hasOwnProperty.call(returnSavingsByLoan, String(loan._id))
        ? returnSavingsByLoan[String(loan._id)]
        : returnSavings;
      const grpShouldRet = grpRetChoice !== false && grpRetChoice !== 'false';
      const rawGrpSavSrc = String(
        (savingsReturnSourceByLoan && Object.prototype.hasOwnProperty.call(savingsReturnSourceByLoan, String(loan._id))
          ? savingsReturnSourceByLoan[String(loan._id)]
          : savingsReturnSource) || ''
      ).trim().toUpperCase();
      const grpEffSavSource: 'BRANCH_VAULT' | 'STAFF_HANDOVER' | null =
        grpShouldRet && paymentMethod === 'CASH'
          ? (req.user?.role === 'COLLECTION_STAFF'
              ? 'STAFF_HANDOVER'
              : rawGrpSavSrc === 'STAFF_HANDOVER'
              ? 'STAFF_HANDOVER'
              : 'BRANCH_VAULT')
          : null;

      const rawGrpColSrc = String(
        (collectionSourceByLoan && Object.prototype.hasOwnProperty.call(collectionSourceByLoan, String(loan._id))
          ? collectionSourceByLoan[String(loan._id)]
          : collectionSource) || ''
      ).trim().toUpperCase();
      const grpEffColSource: 'BRANCH_VAULT' | 'STAFF_HANDOVER' | null =
        paymentMethod === 'CASH' && req.user?.role !== 'COLLECTION_STAFF'
          ? (rawGrpColSrc === 'BRANCH_VAULT' || rawGrpColSrc === 'OFFICE'
              ? 'BRANCH_VAULT'
              : rawGrpColSrc === 'STAFF_HANDOVER' || rawGrpColSrc === 'STAFF'
              ? 'STAFF_HANDOVER'
              : null)
          : null;

      if (
        grpEffSavSource === 'STAFF_HANDOVER' &&
        req.user?.role !== 'COLLECTION_STAFF' &&
        grpSavAmt > 0 &&
        loan.outstandingTotal - payAmt <= 0
      ) {
        const { isSavingsCollected, refundAmt } = resolveCollectedSavingsRefund(loan, loanInsts as any[]);
        if (isSavingsCollected && refundAmt > 0) {
          await validateStaffCashCoversSavingsRefund({
            branchId: loan.branchId,
            loan,
            transactionDate: paymentDate,
            refundAmt,
            currentCashInflow: grpEffColSource === 'BRANCH_VAULT' ? 0 : payAmt,
            allowNegativeOutOfPocket: true
          });
        }
      }

      let remainingToAlloc = payAmt;
      const allocations: any[] = [];
      let totalAllocP = 0;
      let totalAllocI = 0;

      for (const inst of instsToPay) {
        if (remainingToAlloc <= 0) break;
        const alloc = Math.min(remainingToAlloc, inst.balanceAmount);
        const prevPaid = inst.paidAmount || 0;
        inst.paidAmount += alloc;
        inst.balanceAmount -= alloc;
        remainingToAlloc -= alloc;
        inst.paidDate = paymentDate;
        if (inst.balanceAmount <= 0) {
          inst.status = 'PAID';
        } else {
          inst.status = 'PARTIAL';
        }
        await inst.save();

        // Waterfall allocation without rounding: first fill principal, then interest, then savings
        const prevP = Math.min(prevPaid, inst.allocatedPrincipal || 0);
        const prevI = Math.min(Math.max(0, prevPaid - prevP), inst.allocatedInterest || 0);
        const prevS = Math.min(Math.max(0, prevPaid - prevP - prevI), inst.allocatedSavings || 0);

        const capP = Math.max(0, (inst.allocatedPrincipal || 0) - prevP);
        const capI = Math.max(0, (inst.allocatedInterest || 0) - prevI);
        const capS = Math.max(0, (inst.allocatedSavings || 0) - prevS);

        let principalPortion = Math.min(alloc, capP);
        let rem = alloc - principalPortion;
        let interestPortion = Math.min(rem, capI);
        rem -= interestPortion;
        let savingsPortion = Math.min(rem, capS);
        rem -= savingsPortion;
        if (rem > 0) {
          principalPortion += rem;
        }

        totalAllocP += principalPortion;
        totalAllocI += interestPortion;

        allocations.push({
          installmentId: inst._id,
          installmentNumber: inst.installmentNumber,
          amount: alloc,
          principalPortion,
          interestPortion,
          savingsPortion
        });
      }

      let payment: any;
      let attempts = 0;
      while (attempts < 5) {
        try {
          const receiptNumber = await getNextReceiptNumber(branchCode);
          payment = await Payment.create({
            receiptNumber,
            loanId: loan._id,
            customerId: loan.customerId,
            groupId: loan.groupId,
            branchId: loan.branchId,
            collectorId: req.user?.id,
            ...(validGrpLocation ? { collectionLocation: validGrpLocation } : {}),
            paymentDate,
            amount: payAmt,
            paymentMethod,
            ...(currentAccountId ? { currentAccountId } : {}),
            directToOfficeCa: false,
            ...(grpEffColSource ? { collectionSource: grpEffColSource } : {}),
            referenceNo: referenceNo || '',
            remarks: `${remarks} - W${instsToPay[0].installmentNumber}`,
            allocations
          });
          break;
        } catch (err: any) {
          if (err.code === 11000) {
            attempts++;
            continue;
          }
          throw err;
        }
      }
      if (!payment) {
        throw new Error('Failed to generate unique receipt number');
      }

      loan.totalPaid += payAmt;
      loan.outstandingTotal = Math.max(0, loan.outstandingTotal - payAmt);
      loan.outstandingInterest = Math.max(0, loan.outstandingInterest - totalAllocI);
      loan.outstandingPrincipal = Math.max(0, loan.outstandingPrincipal - totalAllocP);

      const wasAlreadyClosed = loan.status === 'CLOSED' || loan.status === 'SETTLED';
      if (loan.outstandingTotal <= 0) {
        loan.status = 'CLOSED';
        loan.closedDate = paymentDate;
      } else if (isOverdueLoanStatus(loan.status)) {
        const todayMidnight = getIstTodayStartUtc();
        const hasRemainingPastDue = loanInsts.some(
          (i: any) => (i.balanceAmount > 0) && (i.status === 'OVERDUE' || new Date(i.dueDate).getTime() < todayMidnight.getTime())
        );
        if (!hasRemainingPastDue) {
          loan.status = 'ACTIVE';
        } else {
          loan.status = await resolveOverdueLoanStatus(loan._id);
        }
      }
      await loan.save();
      if (!wasAlreadyClosed && loan.status === 'CLOSED') {
        await syncGroupAndCustomerAfterLoanStateChange(loan);
      }

      await FollowUp.updateMany(
        { loanId: loan._id, status: { $nin: ['RESOLVED', 'BAD_DEBT'] } },
        { $inc: { actualPending: -payAmt } }
      );
      await FollowUp.updateMany(
        { loanId: loan._id, status: { $nin: ['RESOLVED', 'BAD_DEBT'] }, actualPending: { $lte: 0 } },
        { $set: { actualPending: 0, balancePending: 0, status: 'RESOLVED' } }
      );

      if (paymentMethod !== 'BANK_TRANSFER') {
        await recordCashbookEntry({
          branchId: loan.branchId,
          transactionDate: paymentDate,
          type: 'CREDIT',
          accountType: paymentMethod === 'CASH' ? 'CASH' : 'BANK',
          category: `${grp.name} COLLECTION RECEIVED`,
          amount: payAmt,
          vNo: payment.receiptNumber,
          relatedEntityType: 'COLLECTION',
          relatedEntityId: payment._id,
          description: `Group collection receipt ${payment.receiptNumber} (${paymentMethod})`,
          createdById: req.user?.id
        });
      }

      const savingsAmt = Number(loan.savingsAmount) || 0;
      if (!wasAlreadyClosed && loan.status === 'CLOSED' && savingsAmt > 0) {
        const allLoanInstsForSav = await Installment.find({ loanId: loan._id, status: { $ne: 'WAIVED' } })
          .select('paidAmount allocatedPrincipal allocatedInterest allocatedSavings')
          .lean();
        const { isSavingsCollected, refundAmt } = resolveCollectedSavingsRefund(loan, allLoanInstsForSav as any[]);
        if (isSavingsCollected && refundAmt > 0) {
          const loanRetChoice = returnSavingsByLoan && Object.prototype.hasOwnProperty.call(returnSavingsByLoan, String(loan._id))
            ? returnSavingsByLoan[String(loan._id)]
            : returnSavings;
          const shouldRet = loanRetChoice !== false && loanRetChoice !== 'false';
          if (shouldRet) {
            loan.savingsReturned = true;
            loan.savingsReturnedDate = paymentDate;
            loan.savingsReturnMethod = paymentMethod;
            (loan as any).savingsReturnCurrentAccountId =
              paymentMethod === 'BANK_TRANSFER' && currentAccountId ? currentAccountId : null;
            (loan as any).savingsReturnedBy = req.user?.id || null;
            (loan as any).savingsReturnSource = grpEffSavSource;
            await loan.save();
            await recordSavingsReturnRefundOnClosure({
              branchId: loan.branchId,
              loanId: loan._id,
              loanNumber: loan.loanNumber,
              groupName: grp.name || loan.groupName || 'GROUP',
              savingsAmount: refundAmt,
              transactionDate: paymentDate,
              accountType: paymentMethod === 'CASH' ? 'CASH' : 'BANK',
              paymentMethod,
              currentAccountId,
              referenceNo,
              createdById: req.user?.id,
              savingsReturnSource: grpEffSavSource
            });
          } else {
            loan.savingsReturned = false;
            loan.savingsReturnedDate = null;
            loan.savingsReturnMethod = '';
            (loan as any).savingsReturnCurrentAccountId = null;
            (loan as any).savingsReturnedBy = null;
            (loan as any).savingsReturnSource = null;
            await loan.save();
          }
        }
      }

      recordedPayments.push(payment);
      groupTotalCollected += payAmt;
    }

    if (recordedPayments.length === 0) {
      res.status(400).json({
        success: false,
        message: 'No payable installments due for this group on this route'
      });
      return;
    }

    await invalidateLedgerCache(grp.branchId, paymentDate, ['portfolio', 'todayRoute', 'cashbook', 'overdue', 'interest']);

    res.status(201).json({
      success: true,
      message: `Group collection completed. Collected ₹${groupTotalCollected} across ${recordedPayments.length} customers`,
      count: recordedPayments.length,
      totalAmount: groupTotalCollected,
      payments: recordedPayments
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Printable receipt
router.get('/receipt/:receiptNumber', async (req: Request, res: Response) => {
  try {
    let payment = await Payment.findOne({ receiptNumber: req.params.receiptNumber })
      .populate('customerId', 'name phone customerId area')
      .populate('groupId', 'name collectionDay')
      .populate('branchId', 'name address phone')
      .populate('collectorId', 'name');

    if (!payment) {
      const found = await findTenantForId(() =>
        Payment.findOne({ receiptNumber: req.params.receiptNumber })
          .populate('customerId', 'name phone customerId area')
          .populate('groupId', 'name collectionDay')
          .populate('branchId', 'name address phone')
          .populate('collectorId', 'name')
      );
      if (found) payment = found.doc;
    }

    if (!payment) {
      res.status(404).json({ success: false, message: 'Receipt not found' });
      return;
    }
    if (!assertBranchActionPermission(req, res, 'collections', 'VIEW', payment.branchId)) return;

    res.json({ success: true, receipt: payment });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

/**
 * Syncs Group.totalMembers and Customer.status / activeGroupId after a loan closes or reopens.
 */
async function syncGroupAndCustomerAfterLoanStateChange(loan: any, preferredGroupId?: any): Promise<void> {
  if (!loan) return;
  const grpId = (loan.groupId as any)?._id || loan.groupId || null;
  if (grpId) {
    const activeCount = await Loan.countDocuments({
      groupId: grpId,
      status: { $in: [...ACTIVE_PORTFOLIO_STATUSES] }
    });
    await Group.findByIdAndUpdate(grpId, { totalMembers: activeCount });
  }
  const custId = (loan.customerId as any)?._id || loan.customerId || null;
  if (custId) {
    const cust = await Customer.findById(custId).select('status activeGroupId').lean();
    if (!cust || cust.status === 'BLOCKED') return;
    const otherActive = await Loan.findOne({
      customerId: custId,
      status: { $in: [...ACTIVE_PORTFOLIO_STATUSES] }
    })
      .select('groupId')
      .lean();
    const resolvedGroupId = otherActive
      ? (cust.activeGroupId || preferredGroupId || otherActive.groupId || null)
      : null;
    await Customer.findByIdAndUpdate(custId, {
      activeGroupId: resolvedGroupId,
      status: otherActive ? 'ACTIVE' : 'INACTIVE'
    });
  }
}

/**
 * Hard-deletes a Payment receipt + linked CashTransaction(s) (zero trace remaining in receipts/ledger),
 * restores all impacted Installment balances/dates/statuses, updates Loan balances/status and Branch vault/bank,
 * and invalidates ledger/dashboard/collections caches. Returns full installment revert summary for AuditLog.
 */
export async function hardDeleteAndRevertPayment(payment: any): Promise<{
  revertedInstallments: Array<{
    installmentId: any;
    installmentNumber: number | null;
    dueDate: Date | null;
    revertedAmount: number;
    principalPortion: number;
    interestPortion: number;
    savingsPortion: number;
    restoredStatus: string;
  }>;
  loanNumber: string;
  loanPreviousStatus: string;
  loanNewStatus: string;
}> {
  const revertedInstallments: Array<{
    installmentId: any;
    installmentNumber: number | null;
    dueDate: Date | null;
    revertedAmount: number;
    principalPortion: number;
    interestPortion: number;
    savingsPortion: number;
    restoredStatus: string;
  }> = [];

  let loanNumber = '';
  let loanPreviousStatus = '';
  let loanNewStatus = '';

  const loan = await Loan.findById(payment.loanId);
  if (loan) {
    loanNumber = loan.loanNumber;
    loanPreviousStatus = loan.status;
    loan.totalPaid = Math.max(0, (loan.totalPaid || 0) - payment.amount);
    loan.outstandingTotal = Math.min(
      loan.totalPayable || (loan.principal + (loan.interestAmount || 0)),
      (loan.outstandingTotal || 0) + payment.amount
    );

    let reversedP = 0;
    let reversedI = 0;

    const todayMidnight = new Date(`${new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0]}T00:00:00.000Z`);

    for (const alloc of payment.allocations || []) {
      reversedP += (alloc.principalPortion || 0);
      reversedI += (alloc.interestPortion || 0);
      const inst = await Installment.findById(alloc.installmentId);
      if (inst) {
        inst.paidAmount = Math.max(0, (inst.paidAmount || 0) - (alloc.amount || 0));
        inst.balanceAmount = Math.min(inst.expectedAmount, (inst.balanceAmount || 0) + (alloc.amount || 0));
        if (inst.paidAmount <= 0) {
          inst.paidDate = null;
          inst.status =
            loan.status === 'BAD_DEBT'
              ? 'BAD_DEBT'
              : new Date(inst.dueDate).getTime() < todayMidnight.getTime()
              ? 'OVERDUE'
              : 'PENDING';
        } else {
          const latestRemainingPayment = await Payment.findOne({
            _id: { $ne: payment._id },
            loanId: loan._id,
            isReversed: false,
            'allocations.installmentId': inst._id
          }).sort({ paymentDate: -1 }).select('paymentDate').lean();
          inst.paidDate = latestRemainingPayment?.paymentDate || null;
          inst.status =
            loan.status === 'BAD_DEBT'
              ? 'BAD_DEBT'
              : new Date(inst.dueDate).getTime() < todayMidnight.getTime()
              ? 'OVERDUE'
              : 'PARTIAL';
        }
        if (inst.balanceAmount > 0 && /^early settled/i.test(String(inst.remarks || '').trim())) {
          inst.remarks = '';
        }
        await inst.save();
        revertedInstallments.push({
          installmentId: inst._id,
          installmentNumber: inst.installmentNumber ?? null,
          dueDate: inst.dueDate || null,
          revertedAmount: alloc.amount || 0,
          principalPortion: alloc.principalPortion || 0,
          interestPortion: alloc.interestPortion || 0,
          savingsPortion: alloc.savingsPortion || 0,
          restoredStatus: inst.status
        });
      }
    }

    for (const waived of ((payment as any).waivedInstallments || [])) {
      const inst = await Installment.findById(waived.installmentId);
      if (inst) {
        const restoreAmt = Math.min(inst.expectedAmount, Number(waived.waivedAmount || 0));
        inst.balanceAmount = Math.min(inst.expectedAmount, Math.max(Number(inst.balanceAmount || 0), restoreAmt || Math.max(0, inst.expectedAmount - (inst.paidAmount || 0))));
        inst.paidDate = inst.paidAmount > 0 ? (waived.prevPaidDate || inst.paidDate || null) : null;
        inst.status =
          loan.status === 'BAD_DEBT'
            ? 'BAD_DEBT'
            : inst.paidAmount > 0
            ? (new Date(inst.dueDate).getTime() < todayMidnight.getTime() ? 'OVERDUE' : 'PARTIAL')
            : (new Date(inst.dueDate).getTime() < todayMidnight.getTime() ? 'OVERDUE' : 'PENDING');
        if (inst.balanceAmount > 0 && /^early settled/i.test(String(inst.remarks || '').trim())) {
          inst.remarks = '';
        }
        await inst.save();
        revertedInstallments.push({
          installmentId: inst._id,
          installmentNumber: inst.installmentNumber ?? null,
          dueDate: inst.dueDate || null,
          revertedAmount: 0,
          principalPortion: 0,
          interestPortion: 0,
          savingsPortion: 0,
          restoredStatus: inst.status
        });
      }
    }

    loan.outstandingPrincipal = Math.min(loan.principal, (loan.outstandingPrincipal || 0) + reversedP);
    loan.outstandingInterest = Math.min(loan.interestAmount || 0, (loan.outstandingInterest || 0) + reversedI);

    if (loan.status === 'CLOSED' || loan.status === 'SETTLED') {
      loan.closedDate = null;
    }
    if (loan.status !== 'BAD_DEBT') {
      const hasOverdueInst = await Installment.exists({
        loanId: loan._id,
        balanceAmount: { $gt: 0 },
        $or: [{ status: 'OVERDUE' }, { dueDate: { $lt: todayMidnight } }]
      });
      loan.status = hasOverdueInst ? await resolveOverdueLoanStatus(loan._id) : 'ACTIVE';
    }
    loanNewStatus = loan.status;
    await loan.save();

    // Restore FollowUp pending amount for this loan
    const fUps = await FollowUp.find({ loanId: loan._id, status: { $ne: 'BAD_DEBT' } });
    for (const fu of fUps) {
      fu.actualPending = Math.max(0, (fu.actualPending || 0) + payment.amount);
      if (fu.status === 'RESOLVED' && fu.actualPending > 0) {
        fu.status = loan.status === 'CLOSED_OD' ? 'CLOSED_OD' : 'LIVE_OD';
      }
      await fu.save();
    }

    // If reversing a settlement/closing payment reopened a CLOSED/SETTLED loan, restore Group.totalMembers and Customer.status/activeGroupId
    if (
      (loanPreviousStatus === 'CLOSED' || loanPreviousStatus === 'SETTLED') &&
      ACTIVE_PORTFOLIO_STATUSES.includes(loanNewStatus as any)
    ) {
      await syncGroupAndCustomerAfterLoanStateChange(loan, (loan.groupId as any)?._id || loan.groupId || null);
    }
  }

  // Check whether a BANK_TRANSFER payment was already credited to Bank/CA (approved S1/S2 or legacy) before deleting CashTransactions
  let hasCreditedBankTx = true;
  if (payment.paymentMethod === 'BANK_TRANSFER') {
    const existingBankCreditTx = await CashTransaction.findOne({
      branchId: payment.branchId,
      type: 'CREDIT',
      accountType: 'BANK',
      $or: [
        { relatedEntityId: payment._id },
        ...(payment.receiptNumber
          ? [{ vNo: payment.receiptNumber, relatedEntityType: { $in: ['COLLECTION', 'SETTLEMENT'] } }]
          : [])
      ]
    })
      .select('_id')
      .lean();
    hasCreditedBankTx = Boolean(existingBankCreditTx);
  }

  // Cleanly delete matching CashTransaction(s) by entity ID or exact voucher number (avoid substring regex false matches)
  await CashTransaction.deleteMany({
    branchId: payment.branchId,
    $or: [
      { relatedEntityId: payment._id },
      ...(payment.receiptNumber ? [{ vNo: payment.receiptNumber, relatedEntityType: { $in: ['COLLECTION', 'SETTLEMENT'] } }] : [])
    ]
  });

  // If reversing a payment reopened a CLOSED/SETTLED loan, also reverse its Savings Return Refund CashTransaction
  const prevSavingsReturnMethod = loan?.savingsReturnMethod || '';
  const prevSavingsReturnCaId = (loan as any)?.savingsReturnCurrentAccountId || (payment as any)?.currentAccountId || null;
  let reversedSavingsRefundCash = 0;
  let reversedSavingsRefundBank = 0;
  if (
    loan &&
    (loanPreviousStatus === 'CLOSED' || loanPreviousStatus === 'SETTLED') &&
    loanNewStatus !== 'CLOSED' &&
    loanNewStatus !== 'SETTLED'
  ) {
    loan.savingsReturned = undefined;
    loan.savingsReturnedDate = null;
    loan.savingsReturnMethod = '';
    (loan as any).savingsReturnCurrentAccountId = null;
    loan.savingsReturnRemarks = '';
    loan.savingsReturnedBy = null;
    (loan as any).savingsReturnSource = null;
    await loan.save();

    const savingsRefundFilter = {
      branchId: payment.branchId,
      relatedEntityType: 'SETTLEMENT' as const,
      relatedEntityId: loan._id,
      type: 'DEBIT' as const,
      category: /^SAVINGS RETURN REFUND/i
    };
    const refundTxs = await CashTransaction.find(savingsRefundFilter).lean();
    for (const rtx of refundTxs) {
      const rAmt = Number(rtx.amount) || 0;
      if (rtx.accountType === 'CASH') reversedSavingsRefundCash += rAmt;
      else reversedSavingsRefundBank += rAmt;
    }
    if (refundTxs.length > 0) {
      await CashTransaction.deleteMany(savingsRefundFilter);
    }
  }

  // Also reverse any auto-created Interest Discount Expense linked to this settlement receipt
  let reversedDiscountExpenseAmt = 0;
  if (payment.receiptNumber) {
    const linkedDiscountExpenses = await Expense.find({
      branchId: payment.branchId,
      billRef: payment.receiptNumber,
      category: { $in: ['INTEREST_DISCOUNT', 'INTEREST DISCOUNT'] }
    });
    for (const discExp of linkedDiscountExpenses) {
      reversedDiscountExpenseAmt += Number(discExp.amount) || 0;
      await CashTransaction.deleteMany({
        branchId: payment.branchId,
        relatedEntityType: 'EXPENSE',
        relatedEntityId: discExp._id
      });
      await Expense.findByIdAndDelete(discExp._id);
    }
    if (reversedDiscountExpenseAmt > 0 && loan) {
      await Loan.findByIdAndUpdate(loan._id, { $set: { earlySettlementDiscount: 0 } });
    }
  }

  // Adjust branch cash/bank balance: deduct full payment amount, restore reversed discount expense & savings refund outflows
  const netBranchDelta = payment.amount - reversedDiscountExpenseAmt;
  const branch = await withPrimary(() => Branch.findById(payment.branchId));
  if (branch) {
    if (payment.paymentMethod === 'CASH') {
      branch.cashBalance = (branch.cashBalance || 0) - netBranchDelta + reversedSavingsRefundCash;
      if (reversedSavingsRefundBank > 0) {
        branch.bankBalance = (branch.bankBalance || 0) + reversedSavingsRefundBank;
      }
    } else {
      const shouldRevertBankCollection = payment.paymentMethod !== 'BANK_TRANSFER' || hasCreditedBankTx;
      if (shouldRevertBankCollection) {
        branch.bankBalance = (branch.bankBalance || 0) - netBranchDelta + reversedSavingsRefundBank;
      } else if (reversedSavingsRefundBank > 0) {
        branch.bankBalance = (branch.bankBalance || 0) + reversedSavingsRefundBank;
      }
      if (reversedSavingsRefundCash > 0) {
        branch.cashBalance = (branch.cashBalance || 0) + reversedSavingsRefundCash;
      }
      if (
        shouldRevertBankCollection &&
        payment.paymentMethod === 'BANK_TRANSFER' &&
        Array.isArray(branch.currentAccounts) &&
        branch.currentAccounts.length > 0
      ) {
        let caIdx = (payment as any).currentAccountId
          ? branch.currentAccounts.findIndex((ca: any) => String(ca._id) === String((payment as any).currentAccountId))
          : branch.currentAccounts.findIndex((ca: any) => ca.accountNumber && String(payment.referenceNo || '').includes(String(ca.accountNumber).slice(-4)));
        if (caIdx < 0 && branch.currentAccounts.length === 1) caIdx = 0;
        if (caIdx !== -1) {
          (branch.currentAccounts[caIdx] as any).balance =
            Number((branch.currentAccounts[caIdx] as any).balance || 0) - netBranchDelta;
          branch.caUpdatedAt = new Date();
          branch.markModified('currentAccounts');
        }
      }
    }
    if (
      reversedSavingsRefundBank > 0 &&
      String(prevSavingsReturnMethod).toUpperCase() === 'BANK_TRANSFER' &&
      Array.isArray(branch.currentAccounts) &&
      branch.currentAccounts.length > 0
    ) {
      let retCaIdx = prevSavingsReturnCaId
        ? branch.currentAccounts.findIndex((ca: any) => String(ca._id) === String(prevSavingsReturnCaId))
        : -1;
      if (retCaIdx < 0 && payment.referenceNo) {
        retCaIdx = branch.currentAccounts.findIndex(
          (ca: any) => ca.accountNumber && String(payment.referenceNo || '').includes(String(ca.accountNumber).slice(-4))
        );
      }
      if (retCaIdx < 0 && branch.currentAccounts.length === 1) retCaIdx = 0;
      if (retCaIdx !== -1) {
        (branch.currentAccounts[retCaIdx] as any).balance =
          Number((branch.currentAccounts[retCaIdx] as any).balance || 0) + reversedSavingsRefundBank;
        branch.caUpdatedAt = new Date();
        branch.markModified('currentAccounts');
      }
    }
    await branch.save();
  }

  // Hard delete the Payment receipt BEFORE invalidating caches so refetches never see deleted payment
  await Payment.findByIdAndDelete(payment._id);

  await invalidateLedgerCache(payment.branchId, payment.paymentDate, ['portfolio', 'todayRoute', 'cashbook', 'overdue', 'interest']);
  collectionsSheetCache.clear();

  return { revertedInstallments, loanNumber, loanPreviousStatus, loanNewStatus };
}

// Reversal / Deletion Requests Workflow
router.get('/reversal-requests', async (req: Request, res: Response) => {
  try {
    const targetBranchId = resolveScopedBranchId(req, req.query.branchId);
    const statusFilter = String(req.query.status || 'ALL').toUpperCase();

    const lists = await mapAcrossUserBranches(req, targetBranchId, 'logs', async (branch) => {
      const canSeeLogs = req.user?.role === 'MAIN_ADMIN' || hasMinPermission(getUserPagePermission(req.user, 'logs', branch._id), 'VIEW');
      const canSeeCols = req.user?.role === 'MAIN_ADMIN' || hasMinPermission(getUserPagePermission(req.user, 'collections', branch._id), 'VIEW');
      if (!canSeeLogs && !canSeeCols) return [];
      const query: any = {};
      if (branch._id) query.branchId = branch._id;
      if (statusFilter !== 'ALL' && ['PENDING', 'APPROVED', 'REJECTED'].includes(statusFilter)) {
        query.status = statusFilter;
      }
      if (req.user?.role === 'COLLECTION_STAFF') {
        const myId = req.user.id || req.user._id;
        query.$or = [{ requestedById: myId }, { collectorId: myId }];
      }
      return CollectionDeletionRequest.find(query).sort({ createdAt: -1 }).limit(150).lean();
    });

    const requests = lists
      .flat()
      .sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    res.json({ success: true, requests });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Staff / User requests deletion of a marked collection entry -> awaits Manager / Branch Admin / Main Admin approval
router.post('/reversal-requests', requirePagePermission('collections', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const { paymentId, reason } = req.body;
    const cleanReason = String(reason || '').trim();
    if (!paymentId || !cleanReason) {
      res.status(400).json({ success: false, message: 'paymentId and a clear reason are required' });
      return;
    }

    const located = await findTenantForId<any>(async () => Payment.findById(paymentId));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Collection receipt not found' });
      return;
    }

    const payment: any = located.doc;
    if (!assertBranchActionPermission(req, res, 'collections', 'EDIT', payment.branchId)) return;

    const result = await withTenant(located.tenant, async () => {
      const existingPending = await CollectionDeletionRequest.findOne({
        paymentId: payment._id,
        status: 'PENDING'
      }).lean();
      if (existingPending) {
        return { duplicate: true };
      }

      const [loan, customer, group, collector, instDocs, branch] = await Promise.all([
        Loan.findById(payment.loanId).select('loanNumber').lean(),
        Customer.findById(payment.customerId).select('name customerId phone').lean(),
        payment.groupId ? Group.findById(payment.groupId).select('name groupCode').lean() : Promise.resolve(null),
        payment.collectorId ? withPrimary(() => User.findById(payment.collectorId).select('name').lean()) : Promise.resolve(null),
        Installment.find({
          _id: { $in: (payment.allocations || []).map((a: any) => a.installmentId).filter(Boolean) }
        })
          .select('_id installmentNumber dueDate')
          .lean(),
        withPrimary(() => Branch.findById(payment.branchId).select('_id name code').lean())
      ]);

      const instLookup = new Map<string, any>(instDocs.map((i: any) => [String(i._id), i]));
      const allocationsSnapshot = (payment.allocations || []).map((a: any) => {
        const inst = instLookup.get(String(a.installmentId));
        return {
          installmentId: a.installmentId,
          installmentNumber: inst?.installmentNumber ?? null,
          dueDate: inst?.dueDate || null,
          amount: a.amount || 0,
          principalPortion: a.principalPortion || 0,
          interestPortion: a.interestPortion || 0,
          savingsPortion: a.savingsPortion || 0
        };
      });

      const firstInst = allocationsSnapshot[0];

      const doc = await CollectionDeletionRequest.create({
        branchId: payment.branchId,
        paymentId: payment._id,
        receiptNumber: payment.receiptNumber || '',
        loanId: payment.loanId,
        loanNumber: loan?.loanNumber || '',
        customerId: payment.customerId,
        customerName: customer?.name || 'Customer',
        customerCode: (customer as any)?.customerId || '',
        customerPhone: customer?.phone || '',
        groupId: payment.groupId || null,
        groupName: group?.name || '',
        groupCode: group?.groupCode ?? null,
        installmentNumber: firstInst?.installmentNumber ?? null,
        installmentDueDate: firstInst?.dueDate || null,
        amount: payment.amount,
        paymentDate: payment.paymentDate,
        paymentMethod: payment.paymentMethod || 'CASH',
        allocationsSnapshot,
        collectorId: payment.collectorId || null,
        collectorName: collector?.name || 'Staff',
        requestedById: req.user!.id || req.user!._id,
        requestedByName: req.user!.name || 'User',
        requestedByRole: req.user!.role,
        reason: cleanReason,
        status: 'PENDING'
      });

      return { duplicate: false, doc, branch };
    });

    if ((result as any).duplicate) {
      res.status(400).json({ success: false, message: 'A deletion request for this collection is already pending approval.' });
      return;
    }

    const { doc, branch }: any = result;
    collectionsSheetCache.clear();

    await createNotification({
      recipientRoles: ['MAIN_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER'],
      recipientBranchId: payment.branchId,
      type: 'REVERSAL_REQUESTED',
      title: `Collection Deletion Request (${doc.receiptNumber})`,
      message: `${req.user!.name} requested deletion of ₹${Number(payment.amount || 0).toLocaleString('en-IN')} collection for ${doc.customerName} (${formatShortLoanNumber(doc.loanNumber)}). Reason: ${cleanReason}`,
      link: '/logs',
      relatedEntityId: String(doc._id),
      actorId: req.user!.id || req.user!._id,
      actorName: req.user!.name || '',
      actorBranchName: branch?.name || ''
    });

    res.status(201).json({
      success: true,
      request: doc,
      message: 'Collection deletion request submitted to Branch Manager / Admin for approval.'
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Approve a collection deletion request -> hard deletes Payment & CashTransaction, restores installment & balances, creates AuditLog
router.post('/reversal-requests/:id/approve', async (req: Request, res: Response) => {
  try {
    const role = req.user?.role;
    if (role !== 'MAIN_ADMIN' && role !== 'BRANCH_ADMIN' && role !== 'BRANCH_MANAGER') {
      res.status(403).json({
        success: false,
        message: 'Only Branch Manager, Branch Admin, or Main Admin can approve collection deletion requests'
      });
      return;
    }

    const located = await findTenantForId<any>(async () => CollectionDeletionRequest.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Deletion request not found' });
      return;
    }

    const delReq: any = located.doc;
    if (role !== 'MAIN_ADMIN') {
      if (getRequestTargetBranchId(req) === 'ALL') {
        res.status(403).json({ success: false, message: 'Forbidden: Consolidated All-Branches mode is read-only' });
        return;
      }
      const userBranchStr = String((req.user?.branchId as any)?._id || req.user?.branchId || '');
      if (!userBranchStr || userBranchStr !== String(delReq.branchId)) {
        res.status(403).json({ success: false, message: 'You can only approve requests in your own branch' });
        return;
      }
      const canApprove =
        (role === 'BRANCH_MANAGER' && hasMinPermission(getUserPagePermission(req.user, 'collections', delReq.branchId), 'EDIT')) ||
        hasMinPermission(getUserPagePermission(req.user, 'logs', delReq.branchId), 'EDIT') ||
        hasMinPermission(getUserPagePermission(req.user, 'collections', delReq.branchId), 'DELETE');
      if (!canApprove) {
        res.status(403).json({ success: false, message: 'Forbidden: Read-only users cannot approve deletion requests' });
        return;
      }
    }

    if (delReq.status !== 'PENDING') {
      res.status(400).json({ success: false, message: `Request is already ${delReq.status}` });
      return;
    }

    const reviewNotes = String(req.body?.reviewNotes || '').trim();

    const auditPayload = await withTenant(located.tenant, async () => {
      const payment = await Payment.findById(delReq.paymentId);
      let revertedInstallments: any[] = [];
      let loanPreviousStatus = '';
      let loanNewStatus = '';

      if (payment) {
        const resHard = await hardDeleteAndRevertPayment(payment);
        revertedInstallments = resHard.revertedInstallments;
        loanPreviousStatus = resHard.loanPreviousStatus;
        loanNewStatus = resHard.loanNewStatus;
      } else {
        revertedInstallments = (delReq.allocationsSnapshot || []).map((a: any) => ({
          installmentId: a.installmentId,
          installmentNumber: a.installmentNumber ?? null,
          dueDate: a.dueDate || null,
          revertedAmount: a.amount || 0,
          principalPortion: a.principalPortion || 0,
          interestPortion: a.interestPortion || 0,
          savingsPortion: a.savingsPortion || 0,
          restoredStatus: 'REVERTED'
        }));
      }

      delReq.status = 'APPROVED';
      delReq.reviewedById = (req.user!.id || req.user!._id) as any;
      delReq.reviewedByName = req.user!.name || 'Approver';
      delReq.reviewedByRole = req.user!.role;
      delReq.reviewedAt = new Date();
      delReq.reviewNotes = reviewNotes;
      await delReq.save();

      const [branch, loanDoc] = await Promise.all([
        withPrimary(() => Branch.findById(delReq.branchId).select('_id name code').lean()),
        delReq.loanId ? Loan.findById(delReq.loanId).select('repaymentFrequency collectionDay').lean() : Promise.resolve(null)
      ]);
      const isMonthlyLoanDoc = Boolean(
        loanDoc && (String((loanDoc as any).repaymentFrequency || '').toUpperCase() === 'MONTHLY' || String((loanDoc as any).collectionDay || '').toUpperCase() === 'MONTHLY')
      );
      const unitLabel = isMonthlyLoanDoc ? 'Month' : 'Week';
      const wkLabel = revertedInstallments.map((i: any) => (i.installmentNumber ? `${unitLabel} ${i.installmentNumber} (₹${i.revertedAmount})` : `₹${i.revertedAmount}`)).join(', ');
      const statusShift =
        loanPreviousStatus && loanNewStatus && loanPreviousStatus !== loanNewStatus
          ? `; loan status restored ${loanPreviousStatus} -> ${loanNewStatus}`
          : '';
      const changesSummary = `Deleted receipt ${delReq.receiptNumber} (₹${Number(delReq.amount || 0).toLocaleString('en-IN')}, ${delReq.paymentMethod || 'CASH'}) & ledger entry; restored ${wkLabel || 'installment'}${statusShift}.`;

      const logDoc = await AuditLog.create({
        branchId: delReq.branchId,
        branchName: branch?.name || '',
        branchCode: branch?.code || '',
        actionType: 'COLLECTION_DELETED',
        entityType: 'PAYMENT',
        receiptNumber: delReq.receiptNumber,
        loanId: delReq.loanId,
        loanNumber: delReq.loanNumber,
        amount: delReq.amount,
        paymentDate: delReq.paymentDate,
        paymentMethod: delReq.paymentMethod,
        requestedById: delReq.requestedById,
        requestedByName: delReq.requestedByName,
        requestedByRole: delReq.requestedByRole,
        approvedById: req.user!.id || req.user!._id,
        approvedByName: req.user!.name || 'Approver',
        approvedByRole: req.user!.role,
        collectorId: delReq.collectorId || null,
        collectorName: delReq.collectorName || '',
        customerId: delReq.customerId,
        customerName: delReq.customerName,
        customerCode: delReq.customerCode || '',
        customerPhone: delReq.customerPhone || '',
        groupId: delReq.groupId || null,
        groupName: delReq.groupName || '',
        groupCode: delReq.groupCode ?? null,
        installmentDetails: revertedInstallments,
        changesSummary,
        reason: delReq.reason,
        deletionRequestId: delReq._id
      });

      return { logDoc, branch };
    });

    await archiveDeletedRecord({
      tenant: located.tenant,
      branchId: delReq.branchId,
      sourcePage: 'Collections',
      entityType: 'PAYMENT',
      originalId: delReq.paymentId || delReq._id,
      recordLabel: delReq.receiptNumber || formatShortLoanNumber(delReq.loanNumber),
      req,
      amount: Number(delReq.amount || 0),
      reason: delReq.reason || '',
      summaryLines: [
        `Customer: ${delReq.customerName || ''}${delReq.customerPhone ? ` (${delReq.customerPhone})` : ''}`,
        `Loan: ${formatShortLoanNumber(delReq.loanNumber)} • Mode: ${delReq.paymentMethod || 'CASH'}`,
        `Paid On: ${formatAuditFieldValue(delReq.paymentDate, 'date')} • Collector: ${delReq.collectorName || '-'}`
      ],
      snapshot: delReq
    });

    await createNotification({
      recipientUserId: delReq.requestedById,
      type: 'REVERSAL_APPROVED',
      title: `Deletion Approved: ${delReq.receiptNumber}`,
      message: `${req.user!.name} approved deletion of ₹${Number(delReq.amount || 0).toLocaleString('en-IN')} receipt for ${delReq.customerName} (${formatShortLoanNumber(delReq.loanNumber)}). Receipt removed & installment restored.`,
      link: '/logs',
      relatedEntityId: String(auditPayload.logDoc._id),
      actorId: req.user!.id || req.user!._id,
      actorName: req.user!.name || '',
      actorBranchName: auditPayload.branch?.name || ''
    });

    res.json({
      success: true,
      request: delReq,
      log: auditPayload.logDoc,
      message: `Approved and deleted receipt ${delReq.receiptNumber}. Installment restored and audit log recorded.`
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Reject a collection deletion request
router.post('/reversal-requests/:id/reject', async (req: Request, res: Response) => {
  try {
    const role = req.user?.role;
    if (role !== 'MAIN_ADMIN' && role !== 'BRANCH_ADMIN' && role !== 'BRANCH_MANAGER') {
      res.status(403).json({
        success: false,
        message: 'Only Branch Manager, Branch Admin, or Main Admin can reject collection deletion requests'
      });
      return;
    }

    const located = await findTenantForId<any>(async () => CollectionDeletionRequest.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Deletion request not found' });
      return;
    }

    const delReq: any = located.doc;
    if (role !== 'MAIN_ADMIN') {
      if (getRequestTargetBranchId(req) === 'ALL') {
        res.status(403).json({ success: false, message: 'Forbidden: Consolidated All-Branches mode is read-only' });
        return;
      }
      const userBranchStr = String((req.user?.branchId as any)?._id || req.user?.branchId || '');
      if (!userBranchStr || userBranchStr !== String(delReq.branchId)) {
        res.status(403).json({ success: false, message: 'You can only review requests in your own branch' });
        return;
      }
      const canReject =
        (role === 'BRANCH_MANAGER' && hasMinPermission(getUserPagePermission(req.user, 'collections', delReq.branchId), 'EDIT')) ||
        hasMinPermission(getUserPagePermission(req.user, 'logs', delReq.branchId), 'EDIT') ||
        hasMinPermission(getUserPagePermission(req.user, 'collections', delReq.branchId), 'DELETE');
      if (!canReject) {
        res.status(403).json({ success: false, message: 'Forbidden: Read-only users cannot reject deletion requests' });
        return;
      }
    }

    if (delReq.status !== 'PENDING') {
      res.status(400).json({ success: false, message: `Request is already ${delReq.status}` });
      return;
    }

    delReq.status = 'REJECTED';
    delReq.reviewedById = (req.user!.id || req.user!._id) as any;
    delReq.reviewedByName = req.user!.name || 'Reviewer';
    delReq.reviewedByRole = req.user!.role;
    delReq.reviewedAt = new Date();
    delReq.reviewNotes = String(req.body?.reviewNotes || '').trim();
    await delReq.save();

    collectionsSheetCache.clear();

    await createNotification({
      recipientUserId: delReq.requestedById,
      type: 'REVERSAL_REJECTED',
      title: `Deletion Rejected: ${delReq.receiptNumber}`,
      message: `${req.user!.name} rejected deletion of ${delReq.receiptNumber} (${delReq.customerName}).${delReq.reviewNotes ? ` Note: ${delReq.reviewNotes}` : ''}`,
      link: '/logs',
      relatedEntityId: String(delReq._id),
      actorId: req.user!.id || req.user!._id,
      actorName: req.user!.name || ''
    });

    res.json({ success: true, request: delReq, message: 'Collection deletion request rejected.' });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Delete a collection deletion request (and its linked audit log) — STRICTLY MAIN ADMIN ONLY
router.delete('/reversal-requests/:id', async (req: Request, res: Response) => {
  try {
    if (req.user?.role !== 'MAIN_ADMIN') {
      res.status(403).json({
        success: false,
        message: 'Only Main Admin can delete collection deletion request history.'
      });
      return;
    }

    const located = await findTenantForId<any>(async () => CollectionDeletionRequest.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Collection deletion request not found' });
      return;
    }

    const delReq: any = located.doc;
    await archiveDeletedRecord({
      tenant: located.tenant,
      branchId: delReq.branchId,
      sourcePage: 'Logs',
      entityType: 'REVERSAL_REQUEST',
      originalId: delReq._id,
      recordLabel: delReq.receiptNumber || delReq.customerName || 'Reversal Request',
      req,
      amount: Number(delReq.amount || 0),
      reason: delReq.reason || '',
      summaryLines: [
        `Customer: ${delReq.customerName || ''} • Loan: ${formatShortLoanNumber(delReq.loanNumber)}`,
        `Status: ${delReq.status} • Requested By: ${delReq.requestedByName || ''}`
      ],
      snapshot: delReq
    });
    await withTenant(located.tenant, async () => {
      await CollectionDeletionRequest.deleteOne({ _id: delReq._id });
      const logOr: any[] = [{ deletionRequestId: delReq._id }];
      if (delReq.receiptNumber) {
        const byReceipt: any = { receiptNumber: delReq.receiptNumber };
        if (delReq.loanId) byReceipt.loanId = delReq.loanId;
        logOr.push(byReceipt);
      }
      await AuditLog.deleteMany({ $or: logOr });
    });

    res.json({ success: true, message: 'Collection deletion request and linked audit log deleted permanently.' });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Controlled Payment Reversal / Undo (Requires DELETE permission on 'collections')
router.post('/reverse/:id', requirePagePermission('collections', 'DELETE'), async (req: Request, res: Response) => {
  try {
    const located = await findTenantForId<any>(() => Payment.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Payment not found' });
      return;
    }
    const payment: any = located.doc;
    if (!assertBranchActionPermission(req, res, 'collections', 'DELETE', payment.branchId)) return;
    if ((payment as any).isReversed) {
      res.status(400).json({ success: false, message: 'Payment has already been reversed' });
      return;
    }

    if (req.user?.role === 'COLLECTION_STAFF') {
      const isOwner = String(payment.collectorId) === String(req.user?.id) || String(payment.collectorId) === String(req.user?._id);
      if (!isOwner) {
        res.status(403).json({ success: false, message: 'Field staff can only undo collections they personally recorded' });
        return;
      }
    }

    await withTenant(located.tenant, async () => {
      await hardDeleteAndRevertPayment(payment);
      await CollectionDeletionRequest.updateMany(
        { paymentId: payment._id, status: 'PENDING' },
        {
          $set: {
            status: 'APPROVED',
            reviewedById: (req.user?.id || req.user?._id) as any,
            reviewedByName: req.user?.name || 'Admin/Manager',
            reviewedByRole: req.user?.role || '',
            reviewedAt: new Date(),
            reviewNotes: 'Auto-approved via direct reversal'
          }
        }
      );
    });

    res.json({ success: true, message: 'Collection undone successfully. The installment has been restored to unpaid.' });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
