import { Router, Request, Response } from 'express';
import { CashTransaction } from '../models/CashTransaction';
import { Branch } from '../models/Branch';
import { Payment } from '../models/Payment';
import { Installment } from '../models/Installment';
import { User } from '../models/User';
import { Loan } from '../models/Loan';
import { Expense } from '../models/Expense';
import { Denomination } from '../models/Denomination';
import { BranchTransfer } from '../models/BranchTransfer';
import { DailyLedgerSnapshot } from '../models/DailyLedgerSnapshot';
import { recordCashbookEntry } from '../services/cashbookService';
import { generateCashbookExcel } from '../services/cashbookExportService';
import { authenticate } from '../middleware/auth';
import {
  assertBranchActionPermission,
  enforceBranchScope,
  getRequestTargetBranchId,
  requirePagePermission
} from '../middleware/roles';
import { getSecondaryConnection, isSecondaryBranch, withTenant } from '../config/tenantContext';
import { attachBranchRef, mapAcrossBranches, mapAcrossUserBranches, resolveScopedBranchId } from '../utils/branchScope';
import { getUserPagePermission, hasMinPermission } from '../utils/permissions';
import { getIstTodayNoonUtc } from '../utils/dateUtils';

export const isTakeToCoverEntry = (item: any): boolean => {
  const s = `${item?.particulars || ''} ${item?.category || ''} ${item?.details || ''} ${item?.description || ''} ${item?.vNo || ''}`;
  return /\b(TAKE|TAKR|GIVE)\s*TO\s*V?COVER|COVER\s*ADJUSTMENT/i.test(s);
};

const router = Router();

router.use(authenticate);
router.use(enforceBranchScope);

// Helper to determine if two branch identifiers point to the same branch
const isSameBranch = (b1: any, b2: any): boolean => {
  if (!b1 || !b2) return false;
  const s1 = String(b1._id || b1).trim();
  const s2 = String(b2._id || b2).trim();
  if (!s1 || !s2) return false;
  if (s1 === s2) return true;
  // Only match by tenant cluster when BOTH explicitly identify the secondary branch cluster
  const sec1 = isSecondaryBranch(s1);
  const sec2 = isSecondaryBranch(s2);
  if (sec1 && sec2) return true;
  return false;
};

// Helper to calculate previous day date string (YYYY-MM-DD)
const getPreviousDateKey = (dateKey: string): string => {
  const d = new Date(`${dateKey}T12:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().split('T')[0];
};

// Helper to calculate next day date string (YYYY-MM-DD)
const getNextDateKey = (dateKey: string): string => {
  const d = new Date(`${dateKey}T12:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().split('T')[0];
};

// Helper to resolve a single concrete branchId (for single-branch writes)
const getTargetBranchId = async (req: Request, branchIdParam?: any) => {
  if (branchIdParam && branchIdParam !== 'undefined' && branchIdParam !== 'null' && branchIdParam !== '' && branchIdParam !== 'ALL') {
    return String(branchIdParam).trim();
  }
  const reqTarget = getRequestTargetBranchId(req);
  if (reqTarget && reqTarget !== 'ALL') {
    return reqTarget;
  }
  if (req.user?.branchId) {
    return req.user.branchId;
  }
  return null;
};

// Helper to calculate transactions for a single date (parallel queries; summaryOnly skips .populate())
const computeSingleDayTransactions = async (
  branchId: any,
  dateKey: string,
  _branchCode?: string,
  summaryOnly = false
) => {
  const startOfDay = new Date(`${dateKey}T00:00:00.000Z`);
  const endOfDay = new Date(`${dateKey}T23:59:59.999Z`);

  const loanQuery: any = {
    branchId,
    excludeFromCashbook: { $ne: true },
    status: { $in: ['ACTIVE', 'DISBURSED', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD', 'CLOSED', 'SETTLED', 'BAD_DEBT'] },
    disbursedDate: { $gte: startOfDay, $lte: endOfDay }
  };

  const [cashTxList, payments, disbursements, expenses] = await Promise.all([
    summaryOnly
      ? CashTransaction.find({ branchId, transactionDate: { $gte: startOfDay, $lte: endOfDay } })
          .select('type category relatedEntityType relatedEntityId amount description')
          .lean()
      : CashTransaction.find({ branchId, transactionDate: { $gte: startOfDay, $lte: endOfDay } })
          .sort({ createdAt: 1 })
          .lean(),
    summaryOnly
      ? Payment.find({ branchId, paymentDate: { $gte: startOfDay, $lte: endOfDay }, isReversed: false })
          .select('amount paymentMethod remarks referenceNo receiptNumber createdAt')
          .lean()
      : Payment.find({ branchId, paymentDate: { $gte: startOfDay, $lte: endOfDay }, isReversed: false })
          .populate('customerId', 'name phone')
          .populate('groupId', 'name groupCode collectionDay staffId staffName')
          .populate('collectorId', 'name')
          .populate('loanId', 'status')
          .sort({ createdAt: -1 })
          .lean(),
    summaryOnly
      ? Loan.find(loanQuery).select('principal docCharges').lean()
      : Loan.find(loanQuery)
          .populate('customerId', 'name phone')
          .populate('groupId', 'name groupCode staffId staffName')
          .populate('assignedStaffId', 'name')
          .sort({ createdAt: -1 })
          .lean(),
    summaryOnly
      ? Expense.find({ branchId, expenseDate: { $gte: startOfDay, $lte: endOfDay }, status: 'APPROVED' })
          .select('amount category description')
          .lean()
      : Expense.find({ branchId, expenseDate: { $gte: startOfDay, $lte: endOfDay }, status: 'APPROVED' })
          .sort({ createdAt: -1 })
          .lean()
  ]);

  const cashSettlementPaymentIds = new Set(
    cashTxList
      .filter((t) => t.relatedEntityType === 'SETTLEMENT' && t.relatedEntityId)
      .map((t) => String(t.relatedEntityId))
  );
  const isSettlement = (p: any) => {
    if (cashSettlementPaymentIds.has(String(p._id))) return true;
    const method = String(p.paymentMethod || '').toUpperCase();
    if (method === 'SETTLEMENT') return true;
    const rcp = String(p.receiptNumber || '').toUpperCase();
    if (rcp.startsWith('SETTLE')) return true;
    return false;
  };

  const routePayments = payments.filter(p => !isSettlement(p));
  const collectionsTotal = routePayments.reduce((sum, p) => sum + (p.amount || 0), 0);

  const credits: any[] = [];
  const debits: any[] = [];

  if (collectionsTotal > 0 || routePayments.length > 0) {
    credits.push({
      particulars: 'COLLECTION AMOUNT RECEIVED',
      category: 'ROUTE_COLLECTION',
      entityType: 'COLLECTION',
      amount: collectionsTotal,
      details: summaryOnly ? '' : `${routePayments.length} Route Collections Received`
    });
  }

  // Map loaded expense IDs to prevent duplicate additions
  const loadedExpenseIds = new Set(expenses.map(e => String(e._id)));

  // Add Document Charges received for disbursed loans (Credit / Inflow)
  if (disbursements.length > 0) {
    disbursements.forEach(d => {
      if (d.docCharges && d.docCharges > 0) {
        const groupName = (d.groupId as any)?.name ? `${(d.groupId as any).name.toUpperCase()}` : 'GROUP';
        credits.push({
          particulars: `${groupName} DOCUMENT CHARGE RECEIVED`,
          category: 'DOC_CHARGES',
          entityType: 'DOC_CHARGES',
          amount: d.docCharges,
          details: summaryOnly ? '' : `Document charge for loan #${d.loanNumber} (${(d.customerId as any)?.name || 'Customer'})`
        });
      }
    });
  }

  // Add Expenses from Expense collection (Negative amounts are Inflows / Recoveries, Positive amounts are Outflows)
  expenses.forEach(e => {
    if (isTakeToCoverEntry(e)) return;
    if (e.amount < 0) {
      credits.push({
        particulars: `RECOVERY / INCOMING: ${e.category || 'EXPENSE'}`,
        category: e.category,
        entityType: 'EXPENSE',
        amount: Math.abs(e.amount),
        details: e.description,
        vNo: e.billRef
      });
    } else {
      debits.push({
        particulars: e.category || 'EXPENSE',
        category: e.category,
        entityType: 'EXPENSE',
        amount: e.amount,
        details: e.description,
        vNo: e.billRef
      });
    }
  });

  const isLinkedExpenseIds = new Set(expenses.map(e => String(e._id)));
  const remainingCashTxs = !summaryOnly
    ? cashTxList.filter(t => !isTakeToCoverEntry(t) && !(t.relatedEntityId && isLinkedExpenseIds.has(String(t.relatedEntityId))))
    : [];

  const txEntityMetaMap = new Map<string, { customerName: string; groupLabel: string }>();
  if (remainingCashTxs.length > 0) {
    const formatGrpLabel = (g: any) => {
      const name = String(g?.name || '').trim();
      const code = g?.groupCode !== undefined && g?.groupCode !== null ? String(g.groupCode) : '';
      if (!name && !code) return '';
      if (code && !name.includes(code)) return `${name} (#${code})`;
      return name || `Group #${code}`;
    };

    for (const p of payments) {
      const cName = String((p.customerId as any)?.name || '').trim();
      const gLabel = formatGrpLabel(p.groupId);
      if (cName || gLabel) {
        const meta = { customerName: cName, groupLabel: gLabel };
        txEntityMetaMap.set(String(p._id), meta);
        if (p.receiptNumber) txEntityMetaMap.set(String(p.receiptNumber), meta);
      }
    }

    for (const d of disbursements) {
      const cName = String((d.customerId as any)?.name || '').trim();
      const gLabel = formatGrpLabel(d.groupId);
      if (cName || gLabel) {
        const meta = { customerName: cName, groupLabel: gLabel };
        txEntityMetaMap.set(String(d._id), meta);
        if (d.loanNumber) txEntityMetaMap.set(String(d.loanNumber), meta);
      }
    }

    const unresolvedIds: any[] = [];
    const unresolvedVnos: string[] = [];
    for (const t of remainingCashTxs) {
      const idKey = t.relatedEntityId ? String(t.relatedEntityId) : '';
      const vKey = (t as any).vNo ? String((t as any).vNo).trim() : '';
      if (idKey && !txEntityMetaMap.has(idKey)) unresolvedIds.push(t.relatedEntityId);
      if (vKey && !txEntityMetaMap.has(vKey)) unresolvedVnos.push(vKey);
    }

    if (unresolvedIds.length > 0 || unresolvedVnos.length > 0) {
      const [extraPayments, extraLoans] = await Promise.all([
        Payment.find({
          $or: [
            ...(unresolvedIds.length > 0 ? [{ _id: { $in: unresolvedIds } }] : []),
            ...(unresolvedVnos.length > 0 ? [{ receiptNumber: { $in: unresolvedVnos } }] : [])
          ]
        })
          .select('_id receiptNumber customerId groupId')
          .populate('customerId', 'name')
          .populate('groupId', 'name groupCode')
          .lean(),
        Loan.find({
          $or: [
            ...(unresolvedIds.length > 0 ? [{ _id: { $in: unresolvedIds } }] : []),
            ...(unresolvedVnos.length > 0 ? [{ loanNumber: { $in: unresolvedVnos } }] : [])
          ]
        })
          .select('_id loanNumber customerId groupId')
          .populate('customerId', 'name')
          .populate('groupId', 'name groupCode')
          .lean()
      ]);

      for (const ep of extraPayments) {
        const meta = {
          customerName: String((ep.customerId as any)?.name || '').trim(),
          groupLabel: formatGrpLabel(ep.groupId)
        };
        if (meta.customerName || meta.groupLabel) {
          txEntityMetaMap.set(String(ep._id), meta);
          if (ep.receiptNumber) txEntityMetaMap.set(String(ep.receiptNumber), meta);
        }
      }
      for (const el of extraLoans) {
        const meta = {
          customerName: String((el.customerId as any)?.name || '').trim(),
          groupLabel: formatGrpLabel(el.groupId)
        };
        if (meta.customerName || meta.groupLabel) {
          txEntityMetaMap.set(String(el._id), meta);
          if (el.loanNumber) txEntityMetaMap.set(String(el.loanNumber), meta);
        }
      }
    }
  }

  const formatCashTxRow = (t: any, fallbackTitle: string) => {
    const idKey = t.relatedEntityId ? String(t.relatedEntityId) : '';
    const vKey = t.vNo ? String(t.vNo).trim() : '';
    const meta = (idKey ? txEntityMetaMap.get(idKey) : undefined) || (vKey ? txEntityMetaMap.get(vKey) : undefined);
    const cat = String(t.category || '').trim();
    const desc = String(t.description || '').trim();
    const actorTag = meta ? [meta.customerName, meta.groupLabel].filter(Boolean).join(' • ') : '';
    const baseTitle = cat || desc || fallbackTitle;
    const particulars = actorTag && meta?.customerName && !baseTitle.toLowerCase().includes(meta.customerName.toLowerCase())
      ? `${baseTitle} — ${actorTag}`
      : baseTitle;
    return {
      particulars,
      category: t.category,
      entityType: t.relatedEntityType || 'CASH_TX',
      amount: t.amount,
      details: desc || cat,
      vNo: t.vNo
    };
  };

  // Add other credits from cash transactions (deduplicating collections, doc charges, and linked expenses)
  const routePayIds = new Set(routePayments.map((p: any) => String(p._id)));
  const routePayRcpts = new Set(routePayments.map((p: any) => String(p.receiptNumber || '').toUpperCase()).filter(Boolean));
  cashTxList.filter(t => t.type === 'CREDIT' && !isTakeToCoverEntry(t)).forEach(t => {
    const cat = (t.category || '').toUpperCase();
    const isMatchedPayTx =
      (t.relatedEntityId && routePayIds.has(String(t.relatedEntityId))) ||
      (t.vNo && routePayRcpts.has(String(t.vNo).toUpperCase()));
    const isCollection = isMatchedPayTx || (t.relatedEntityType === 'COLLECTION' && (collectionsTotal > 0 || routePayments.length > 0));
    const isDocCharge = cat.includes('DOCUMENT CHARGE') || cat.includes('DOC_CHARGE');
    const isLinkedExpense = t.relatedEntityId && loadedExpenseIds.has(String(t.relatedEntityId));

    if (isCollection) return;
    if (isDocCharge && disbursements.some(d => d.docCharges && d.docCharges > 0)) return;
    if (isLinkedExpense) return;

    credits.push(formatCashTxRow(t, 'CASH RECEIPT'));
  });

  // Add Loan Disbursements (Debits / Payments Outflows ONLY - full principal)
  if (disbursements.length > 0) {
    disbursements.forEach(d => {
      const groupName = (d.groupId as any)?.name ? `${(d.groupId as any).name.toUpperCase()}` : 'GROUP';
      debits.push({
        particulars: `${groupName} LOAN PAID`,
        category: 'LOAN_DISBURSEMENT',
        entityType: 'LOAN_DISBURSEMENT',
        amount: d.principal,
        details: summaryOnly ? '' : `Account #${d.loanNumber} Disbursed (${(d.customerId as any)?.name || 'Customer'})`
      });
    });
  }

  const disbursedLoanIds = new Set(disbursements.map(d => String(d._id)));

  // Add other debits from cash transactions (deduplicating loans and linked expenses)
  cashTxList.filter(t => t.type === 'DEBIT' && !isTakeToCoverEntry(t)).forEach(t => {
    const cat = (t.category || '').toUpperCase();
    const isLoan =
      t.relatedEntityType === 'LOAN_DISBURSEMENT'
        ? (!t.relatedEntityId || disbursedLoanIds.has(String(t.relatedEntityId)) || disbursements.length > 0)
        : (cat.endsWith('LOAN PAID') && disbursements.length > 0);
    const isLinkedExpense = t.relatedEntityId && loadedExpenseIds.has(String(t.relatedEntityId));

    if (isLoan) return;
    if (isLinkedExpense) return;

    debits.push(formatCashTxRow(t, 'CASH PAYMENT'));
  });

  const totalCredits = credits.reduce((s, c) => s + c.amount, 0);
  const totalDebits = debits.reduce((s, d) => s + d.amount, 0);

  return {
    credits,
    debits,
    totalCredits,
    totalDebits,
    payments: summaryOnly ? undefined : payments,
    disbursements: summaryOnly ? undefined : disbursements,
    expenses: summaryOnly ? undefined : expenses.filter(e => !isTakeToCoverEntry(e))
  };
};

// In-memory TTL cache + MongoDB persistent snapshot invalidation
const DAILY_CLOSING_CACHE_TTL_MS = 30 * 1000;
const dailyClosingCache = new Map<string, { value: number; expiresAt: number }>();

const getCachedDailyClosing = (key: string): number | undefined => {
  const hit = dailyClosingCache.get(key);
  if (!hit) return undefined;
  if (hit.expiresAt <= Date.now()) {
    dailyClosingCache.delete(key);
    return undefined;
  }
  return hit.value;
};

const setCachedDailyClosing = (key: string, value: number) => {
  dailyClosingCache.set(key, { value, expiresAt: Date.now() + DAILY_CLOSING_CACHE_TTL_MS });
};

const ledgerInvalidationListeners = new Set<(branchId?: any) => void>();

export const onLedgerCacheInvalidate = (listener: (branchId?: any) => void) => {
  ledgerInvalidationListeners.add(listener);
};

const resolveMinCutoffDateKey = (fromDate?: Date | string | null): string | undefined => {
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

const ledgerVersionByBranch = new Map<string, number>();
let globalLedgerVersion = 0;

export const invalidateLedgerCache = async (branchId?: any, fromDate?: Date | string | null): Promise<void> => {
  const cutoffKey = resolveMinCutoffDateKey(fromDate);
  let pendingDelete: Promise<any> = Promise.resolve();

  if (branchId) {
    const bIdStr = String((branchId as any)?._id || branchId);
    ledgerVersionByBranch.set(bIdStr, (ledgerVersionByBranch.get(bIdStr) || 0) + 1);
    const prefix = `${bIdStr}:`;
    for (const key of dailyClosingCache.keys()) {
      if (key.startsWith(prefix)) {
        const dKey = key.slice(prefix.length);
        if (!cutoffKey || dKey >= cutoffKey) {
          dailyClosingCache.delete(key);
        }
      }
    }
    const snapQuery: any = cutoffKey
      ? { branchId: bIdStr, dateKey: { $gte: cutoffKey }, isHistorical: { $ne: true } }
      : { branchId: bIdStr, isHistorical: { $ne: true } };
    pendingDelete = withTenant(bIdStr, () => DailyLedgerSnapshot.deleteMany(snapQuery)).catch(() => {});
  } else {
    if (!cutoffKey) {
      dailyClosingCache.clear();
    } else {
      for (const key of dailyClosingCache.keys()) {
        const dKey = key.split(':')[1] || '';
        if (dKey >= cutoffKey) dailyClosingCache.delete(key);
      }
    }
    const snapQuery: any = cutoffKey
      ? { dateKey: { $gte: cutoffKey }, isHistorical: { $ne: true } }
      : { isHistorical: { $ne: true } };
    pendingDelete = Promise.all([
      withTenant('PP', () => DailyLedgerSnapshot.deleteMany(snapQuery)),
      getSecondaryConnection() ? withTenant('SECONDARY', () => DailyLedgerSnapshot.deleteMany(snapQuery)) : Promise.resolve()
    ]).catch(() => {});
    globalLedgerVersion++;
  }

  await pendingDelete;

  for (const listener of ledgerInvalidationListeners) {
    try {
      listener(branchId);
    } catch {
      // ignore listener errors
    }
  }
};

const computeSingleDayLedger = async (
  branchId: any,
  dateKey: string,
  openingBalance: number,
  branchCode?: string,
  summaryOnly = false
) => {
  const tx = await computeSingleDayTransactions(branchId, dateKey, branchCode, summaryOnly);
  const closingBalance = openingBalance + tx.totalCredits - tx.totalDebits;
  return {
    dateKey,
    openingBalance,
    credits: tx.credits,
    debits: tx.debits,
    totalCredits: tx.totalCredits,
    totalDebits: tx.totalDebits,
    closingBalance,
    payments: tx.payments,
    disbursements: tx.disbursements,
    expenses: tx.expenses
  };
};

// Persists closed past-day ledger snapshots so opening balance stays O(1) after months/years
const persistClosedSnapshots = (branchId: any, snapshots: Array<{
  dateKey: string;
  openingBalance: number;
  totalCredits: number;
  totalDebits: number;
  closingBalance: number;
}>, expectedVersion?: { branchVer: number; globalVer: number }) => {
  if (snapshots.length === 0) return;
  if (expectedVersion) {
    const curBranchVer = ledgerVersionByBranch.get(String(branchId)) || 0;
    if (curBranchVer !== expectedVersion.branchVer || globalLedgerVersion !== expectedVersion.globalVer) {
      return;
    }
  }
  const ops = snapshots.map(s => ({
    updateOne: {
      filter: { branchId, dateKey: s.dateKey },
      update: {
        $set: {
          openingBalance: s.openingBalance,
          totalCredits: s.totalCredits,
          totalDebits: s.totalDebits,
          closingBalance: s.closingBalance
        }
      },
      upsert: true
    }
  }));
  DailyLedgerSnapshot.bulkWrite(ops, { ordered: false }).catch(() => {});
};

// Computes cumulative closing balance up to `upToDateKey` dynamically from MongoDB snapshots and live collections
const computeBranchClosingUpTo = async (branchId: any, upToDateKey: string, branchCode: string): Promise<number> => {
  const capBranchVer = ledgerVersionByBranch.get(String(branchId)) || 0;
  const capGlobalVer = globalLedgerVersion;
  const todayDateKey = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
  const targetCacheKey = `${String(branchId)}:${upToDateKey}`;
  if (upToDateKey < todayDateKey) {
    const cachedBal = getCachedDailyClosing(targetCacheKey);
    if (cachedBal !== undefined) return cachedBal;
  }

  const latestHist = await DailyLedgerSnapshot.findOne({ branchId, isHistorical: true })
    .sort({ dateKey: -1 })
    .lean();

  if (latestHist && upToDateKey <= latestHist.dateKey) {
    const histSnap = latestHist.dateKey === upToDateKey
      ? latestHist
      : await DailyLedgerSnapshot.findOne({
          branchId,
          dateKey: { $lte: upToDateKey },
          isHistorical: true
        })
          .sort({ dateKey: -1 })
          .lean();
    const bal = histSnap ? histSnap.closingBalance : 0;
    setCachedDailyClosing(targetCacheKey, bal);
    return bal;
  }

  const latestSnap = await DailyLedgerSnapshot.findOne({
    branchId,
    dateKey: { $lte: upToDateKey }
  })
    .sort({ dateKey: -1 })
    .lean();

  if (latestSnap && latestSnap.dateKey === upToDateKey && upToDateKey < todayDateKey) {
    setCachedDailyClosing(targetCacheKey, latestSnap.closingBalance);
    return latestSnap.closingBalance;
  }

  let currentClosing = latestSnap ? latestSnap.closingBalance : 0;
  const anchorDateKey = latestSnap ? latestSnap.dateKey : null;
  const afterPrevStart = anchorDateKey ? new Date(`${getNextDateKey(anchorDateKey)}T00:00:00.000Z`) : null;
  const endOfPrev = new Date(`${upToDateKey}T23:59:59.999Z`);

  const dateFilter = (field: string) =>
    afterPrevStart
      ? { [field]: { $gte: afterPrevStart, $lte: endOfPrev } }
      : { [field]: { $lte: endOfPrev } };

  const [txDates, payDates, loanDates, expDates] = await Promise.all([
    CashTransaction.find({ branchId, ...dateFilter('transactionDate') }).select('transactionDate').lean(),
    Payment.find({ branchId, isReversed: false, ...dateFilter('paymentDate') }).select('paymentDate').lean(),
    Loan.find({
      branchId,
      excludeFromCashbook: { $ne: true },
      status: { $in: ['ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD', 'CLOSED', 'SETTLED', 'BAD_DEBT'] },
      ...dateFilter('disbursedDate')
    }).select('disbursedDate').lean(),
    Expense.find({ branchId, status: 'APPROVED', ...dateFilter('expenseDate') }).select('expenseDate').lean()
  ]);

  const toUtcKey = (dt: any): string | null => {
    if (!dt) return null;
    const d = new Date(dt);
    if (isNaN(d.getTime())) return null;
    return d.toISOString().split('T')[0];
  };

  const dateSet = new Set<string>();
  const minKey = latestSnap ? getNextDateKey(latestSnap.dateKey) : '';
  const collectKey = (dt: any) => {
    const k = toUtcKey(dt);
    if (k && k <= upToDateKey && (!minKey || k >= minKey)) dateSet.add(k);
  };
  for (const x of txDates) collectKey(x.transactionDate);
  for (const x of payDates) collectKey(x.paymentDate);
  for (const x of loanDates) collectKey(x.disbursedDate);
  for (const x of expDates) collectKey(x.expenseDate);

  const sortedDates = Array.from(dateSet).sort();
  const snapshotsToPersist: Array<{
    dateKey: string;
    openingBalance: number;
    totalCredits: number;
    totalDebits: number;
    closingBalance: number;
  }> = [];

  for (const dKey of sortedDates) {
    const cacheKey = `${String(branchId)}:${dKey}`;
    const cachedDay = dKey < todayDateKey ? getCachedDailyClosing(cacheKey) : undefined;
    if (cachedDay !== undefined) {
      currentClosing = cachedDay;
    } else {
      const dayOpening = currentClosing;
      const dayLedger = await computeSingleDayLedger(branchId, dKey, dayOpening, branchCode, true);
      currentClosing = dayLedger.closingBalance;
      if (dKey < todayDateKey) {
        setCachedDailyClosing(cacheKey, currentClosing);
        snapshotsToPersist.push({
          dateKey: dKey,
          openingBalance: dayOpening,
          totalCredits: dayLedger.totalCredits,
          totalDebits: dayLedger.totalDebits,
          closingBalance: currentClosing
        });
      }
    }
  }

  // Also checkpoint upToDateKey if it's a closed past day with zero activity after sortedDates
  if (upToDateKey < todayDateKey && !dateSet.has(upToDateKey) && (!latestSnap || latestSnap.dateKey < upToDateKey)) {
    setCachedDailyClosing(targetCacheKey, currentClosing);
    snapshotsToPersist.push({
      dateKey: upToDateKey,
      openingBalance: currentClosing,
      totalCredits: 0,
      totalDebits: 0,
      closingBalance: currentClosing
    });
  }

  persistClosedSnapshots(branchId, snapshotsToPersist, { branchVer: capBranchVer, globalVer: capGlobalVer });
  return currentClosing;
};

// Full Ledger generator for a date (pass summaryOnly = true when only opening/closing totals are needed)
export const getFullDailyLedger = async (branchId: any, dateKey: string, summaryOnly = false, knownBranchCode?: string) => {
  const capBranchVer = ledgerVersionByBranch.get(String(branchId)) || 0;
  const capGlobalVer = globalLedgerVersion;
  let branchCode = knownBranchCode || '';
  if (!branchCode) {
    const branch = await withTenant('PP', () => Branch.findById(branchId).select('code').lean());
    branchCode = branch?.code || '';
  }
  const todayDateKey = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0];

  const [exactHist, latestHist] = await Promise.all([
    DailyLedgerSnapshot.findOne({ branchId, dateKey, isHistorical: true }).lean(),
    DailyLedgerSnapshot.findOne({ branchId, isHistorical: true }).sort({ dateKey: -1 }).lean()
  ]);

  if (exactHist) {
    const credits = (exactHist.credits || []).filter((c: any) => !isTakeToCoverEntry(c));
    const debits = (exactHist.debits || []).filter((d: any) => !isTakeToCoverEntry(d));
    const totalCredits = credits.reduce((s: number, c: any) => s + (c.amount || 0), 0);
    const totalDebits = debits.reduce((s: number, d: any) => s + (d.amount || 0), 0);
    return {
      dateKey,
      openingBalance: exactHist.openingBalance,
      credits,
      debits,
      totalCredits,
      totalDebits,
      closingBalance: exactHist.closingBalance,
      payments: [],
      disbursements: [],
      expenses: []
    };
  }

  if (latestHist && dateKey <= latestHist.dateKey) {
    const prevHist = await DailyLedgerSnapshot.findOne({
      branchId,
      dateKey: { $lte: dateKey },
      isHistorical: true
    })
      .sort({ dateKey: -1 })
      .lean();
    const carryBal = prevHist ? prevHist.closingBalance : 0;
    return {
      dateKey,
      openingBalance: carryBal,
      credits: [],
      debits: [],
      totalCredits: 0,
      totalDebits: 0,
      closingBalance: carryBal,
      payments: [],
      disbursements: [],
      expenses: []
    };
  }

  const prevDateKey = getPreviousDateKey(dateKey);
  const openingBalance = await computeBranchClosingUpTo(branchId, prevDateKey, branchCode);
  const ledger = await computeSingleDayLedger(branchId, dateKey, openingBalance, branchCode, summaryOnly);
  if (dateKey < todayDateKey) {
    setCachedDailyClosing(`${String(branchId)}:${dateKey}`, ledger.closingBalance);
    persistClosedSnapshots(branchId, [{
      dateKey,
      openingBalance: ledger.openingBalance,
      totalCredits: ledger.totalCredits,
      totalDebits: ledger.totalDebits,
      closingBalance: ledger.closingBalance
    }], { branchVer: capBranchVer, globalVer: capGlobalVer });
  }
  return ledger;
};

// Helper to fetch and resolve all branch transfers active on this ledger date
export const getTransfersForDate = async (branchId: any, dateKey: string) => {
  const startOfDay = new Date(`${dateKey}T00:00:00.000Z`);
  const endOfDay = new Date(`${dateKey}T23:59:59.999Z`);

  const branch = await withTenant('PP', () => Branch.findById(branchId));
  const branchName = branch?.name || 'Branch';

  const cashTxList = await CashTransaction.find({
    branchId,
    transactionDate: { $gte: startOfDay, $lte: endOfDay }
  }).lean();

  const transferTx = cashTxList.filter(t =>
    !isTakeToCoverEntry(t) && (
      t.relatedEntityType === 'BRANCH_TRANSFER' ||
      (t.category && t.category.toUpperCase().includes('TRANSFER')) ||
      (t.description && /Transfer (to|from)/i.test(t.description))
    )
  );

  const transferEntityIds = transferTx.map(t => t.relatedEntityId).filter(Boolean);

  const [localBtDocs, legacyPlBtDocs] = await Promise.all([
    BranchTransfer.find({
      $or: [
        { _id: { $in: transferEntityIds } },
        {
          $or: [{ sourceBranchId: branchId }, { destinationBranchId: branchId }],
          transferDate: { $gte: startOfDay, $lte: endOfDay }
        }
      ]
    })
      .sort({ transferDate: -1, createdAt: -1 })
      .lean(),
    getSecondaryConnection() && isSecondaryBranch(String(branchId))
      ? withTenant('PP', () =>
          BranchTransfer.find({
            $or: [
              { _id: { $in: transferEntityIds } },
              {
                $or: [{ sourceBranchId: branchId }, { destinationBranchId: branchId }],
                transferDate: { $gte: startOfDay, $lte: endOfDay },
                direction: { $exists: false }
              }
            ]
          })
            .sort({ transferDate: -1, createdAt: -1 })
            .lean()
        )
      : Promise.resolve([])
  ]);

  const allBranchesForLookup = await withTenant('PP', () => Branch.find({}).select('_id name code').lean());
  const branchRefById = new Map<string, any>(allBranchesForLookup.map((b: any) => [String(b._id), b]));

  const btMap = new Map<string, any>();
  for (const b of [...legacyPlBtDocs, ...localBtDocs]) {
    btMap.set(String(b._id), {
      ...b,
      sourceBranchId: branchRefById.get(String((b.sourceBranchId as any)?._id || b.sourceBranchId)) || b.sourceBranchId,
      destinationBranchId: branchRefById.get(String((b.destinationBranchId as any)?._id || b.destinationBranchId)) || b.destinationBranchId
    });
  }
  const btDocs = Array.from(btMap.values());

  const items: any[] = [];
  const handledBtIds = new Set<string>();

  transferTx.forEach(tx => {
    const bt = tx.relatedEntityId ? btMap.get(String(tx.relatedEntityId)) : null;
    if (bt) {
      if (handledBtIds.has(String(bt._id))) return;
      handledBtIds.add(String(bt._id));
      const isOutgoing = String(bt.sourceBranchId?._id || bt.sourceBranchId) === String(branchId);
      items.push({
        id: String(bt._id),
        transferNumber: bt.transferNumber || `TRF-${dateKey.replace(/-/g, '').slice(2)}-${items.length + 1}`,
        counterpartTransferNumber: bt.counterpartTransferNumber || '',
        transferDate: dateKey,
        direction: isOutgoing ? 'OUTGOING (OUT)' : 'INCOMING (IN)',
        isOutgoing,
        status: bt.status || 'COMPLETED',
        sendingBranch: (bt.sourceBranchId as any)?.name || (isOutgoing ? branchName : 'Other Branch'),
        receivingBranch: (bt.destinationBranchId as any)?.name || (isOutgoing ? 'Other Branch' : branchName),
        accountType: bt.accountType || 'CASH',
        amount: bt.amount,
        purpose: bt.purpose || tx.description || 'Inter-branch transfer',
        remarks: tx.description || bt.purpose || '-'
      });
    } else {
      const isCredit = tx.type === 'CREDIT';
      items.push({
        id: String(tx._id),
        transferNumber: tx.vNo || `TRF-${dateKey.replace(/-/g, '').slice(2)}-${items.length + 1}`,
        transferDate: dateKey,
        direction: isCredit ? 'INCOMING (IN)' : 'OUTGOING (OUT)',
        isOutgoing: !isCredit,
        status: 'COMPLETED',
        sendingBranch: isCredit ? 'Other Branch' : branchName,
        receivingBranch: isCredit ? branchName : 'Other Branch',
        accountType: tx.accountType || 'CASH',
        amount: tx.amount,
        purpose: tx.description || tx.category || 'Inter-branch transfer',
        remarks: tx.description || '-'
      });
    }
  });

  // Also include any btDocs for this date that may not have had a separate cashTx
  // Wait: skip unaccepted INCOMING PENDING transfers so receiver's vault/ledger is only credited upon acceptance
  btDocs.forEach(bt => {
    if (!handledBtIds.has(String(bt._id))) {
      const isOutgoing = String(bt.sourceBranchId?._id || bt.sourceBranchId) === String(branchId);
      if (bt.status === 'CANCELLED') return;
      if (bt.status === 'PENDING' && (!isOutgoing || bt.direction === 'INCOMING')) return;
      handledBtIds.add(String(bt._id));
      items.push({
        id: String(bt._id),
        transferNumber: bt.transferNumber || `TRF-${dateKey.replace(/-/g, '').slice(2)}-${items.length + 1}`,
        counterpartTransferNumber: bt.counterpartTransferNumber || '',
        transferDate: dateKey,
        direction: isOutgoing ? 'OUTGOING (OUT)' : 'INCOMING (IN)',
        isOutgoing,
        status: bt.status || 'COMPLETED',
        sendingBranch: (bt.sourceBranchId as any)?.name || (isOutgoing ? branchName : 'Other Branch'),
        receivingBranch: (bt.destinationBranchId as any)?.name || (isOutgoing ? 'Other Branch' : branchName),
        accountType: bt.accountType || 'CASH',
        amount: bt.amount,
        purpose: bt.purpose || 'Inter-branch transfer',
        remarks: bt.purpose || '-'
      });
    }
  });

  return items;
};

// Helper to build consolidated vs single-branch ledger & transfers
const getScopedDailyLedgerAndTransfers = async (targetBranchId: string | undefined, dateKey: string, req?: Request) => {
  const perBranch = req
    ? await mapAcrossUserBranches(req, targetBranchId, 'cashbook', async (branch) => {
        const [ledger, transfers] = await Promise.all([
          getFullDailyLedger(branch._id, dateKey, false, branch.code),
          getTransfersForDate(branch._id, dateKey)
        ]);
        return { branch, ledger, transfers };
      })
    : await mapAcrossBranches(targetBranchId, async (branch) => {
        const [ledger, transfers] = await Promise.all([
          getFullDailyLedger(branch._id, dateKey, false, branch.code),
          getTransfersForDate(branch._id, dateKey)
        ]);
        return { branch, ledger, transfers };
      });

  if (perBranch.length === 1) {
    const single = perBranch[0];
    return {
      isConsolidated: false,
      branch: single.branch,
      branchName: single.branch?.name || 'Branch',
      branchCode: single.branch?.code || 'PP',
      ledger: single.ledger,
      transfers: single.transfers
    };
  }

  const tagEntries = (items: any[], branch: any) =>
    (items || []).map((item: any) => ({
      ...item,
      branchName: item.branchName || branch?.name || '',
      branchCode: item.branchCode || branch?.code || '',
      particulars: branch?.code && item.particulars && !String(item.particulars).startsWith(`[${branch.code}]`)
        ? `[${branch.code}] ${item.particulars}`
        : item.particulars
    }));

  const seenTrf = new Set<string>();
  const transfers = perBranch
    .flatMap(b => b.transfers || [])
    .filter((t: any) => {
      const pairNums = [t.transferNumber, t.counterpartTransferNumber].filter(Boolean).sort().join('|');
      const key = pairNums || String(t.id || '');
      if (!key || seenTrf.has(key)) return false;
      seenTrf.add(key);
      return true;
    });

  const openingBalance = perBranch.reduce((s, b) => s + (b.ledger?.openingBalance || 0), 0);
  const closingBalance = perBranch.reduce((s, b) => s + (b.ledger?.closingBalance || 0), 0);
  const totalCredits = perBranch.reduce((s, b) => s + (b.ledger?.totalCredits || 0), 0);
  const totalDebits = perBranch.reduce((s, b) => s + (b.ledger?.totalDebits || 0), 0);

  return {
    isConsolidated: true,
    branch: null,
    branchName: 'All Branches (Consolidated)',
    branchCode: 'ALL',
    ledger: {
      dateKey,
      openingBalance,
      closingBalance,
      totalCredits,
      totalDebits,
      credits: perBranch.flatMap(b => tagEntries(b.ledger?.credits, b.branch)),
      debits: perBranch.flatMap(b => tagEntries(b.ledger?.debits, b.branch)),
      payments: perBranch.flatMap(b => (b.ledger?.payments || []).map((p: any) => attachBranchRef(p, b.branch))),
      disbursements: perBranch.flatMap(b => (b.ledger?.disbursements || []).map((d: any) => attachBranchRef(d, b.branch))),
      expenses: perBranch.flatMap(b => (b.ledger?.expenses || []).map((e: any) => attachBranchRef(e, b.branch)))
    },
    transfers
  };
};

// Daily double-entry cashbook ledger view (Opening balance, Inflows, Outflows, Closing balance)
router.get('/daily-ledger', requirePagePermission('cashbook', 'VIEW'), async (req: Request, res: Response) => {
  try {
    const targetBranchId = resolveScopedBranchId(req, req.query.branchId, 'cashbook');
    const dateStr = req.query.date as string;
    const todayDateKey = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
    const dateKey = dateStr || todayDateKey;

    const { isConsolidated, branchName, ledger, transfers } = await getScopedDailyLedgerAndTransfers(targetBranchId, dateKey, req);

    const totalReceiptsSide = ledger.openingBalance + ledger.totalCredits;
    const totalPaymentsSide = ledger.totalDebits + ledger.closingBalance;

    res.json({
      success: true,
      date: dateKey,
      branchName,
      isConsolidated,
      openingBalance: ledger.openingBalance,
      closingBalance: ledger.closingBalance,
      credits: ledger.credits,
      debits: ledger.debits,
      transfers,
      payments: ledger.payments || [],
      disbursements: ledger.disbursements || [],
      expenses: ledger.expenses || [],
      summary: {
        totalCredits: ledger.totalCredits,
        totalDebits: ledger.totalDebits,
        netCashFlow: ledger.totalCredits - ledger.totalDebits,
        totalReceiptsSide,
        totalPaymentsSide,
        isTallied: Math.round(totalReceiptsSide) === Math.round(totalPaymentsSide)
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Daily Cashbook & Vault Tally Workbook (.xlsx) Export
router.get('/export', requirePagePermission('cashbook', 'VIEW'), async (req: Request, res: Response) => {
  try {
    const targetBranchId = resolveScopedBranchId(req, req.query.branchId, 'cashbook');
    const dateStr = req.query.date as string;
    const todayDateKey = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
    const dateKey = dateStr || todayDateKey;

    const startOfDay = new Date(`${dateKey}T00:00:00.000Z`);
    const endOfDay = new Date(`${dateKey}T23:59:59.999Z`);

    const { branchName, branchCode, ledger, transfers } = await getScopedDailyLedgerAndTransfers(targetBranchId, dateKey, req);
    const totalReceiptsSide = ledger.openingBalance + ledger.totalCredits;
    const totalPaymentsSide = ledger.totalDebits + ledger.closingBalance;
    const isTallied = Math.round(totalReceiptsSide) === Math.round(totalPaymentsSide);

    const perBranchDetails = await mapAcrossUserBranches(req, targetBranchId, 'cashbook', async (branch) => {
      const bQuery = branch._id ? { branchId: branch._id } : {};
      const exportLoanQuery: any = {
        ...bQuery,
        excludeFromCashbook: { $ne: true },
        disbursedDate: { $gte: startOfDay, $lte: endOfDay },
        status: { $in: ['ACTIVE', 'DISBURSED', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD', 'CLOSED', 'SETTLED', 'BAD_DEBT'] }
      };
      const [denomDoc, payments, disbursements, rawExpenses] = await Promise.all([
        Denomination.findOne({ ...bQuery, date: { $gte: startOfDay, $lte: endOfDay } }).lean(),
        Payment.find({ ...bQuery, paymentDate: { $gte: startOfDay, $lte: endOfDay }, isReversed: false })
          .populate('customerId', 'name phone')
          .populate('groupId', 'name dayOfWeek collectionDay meetingDay groupCode')
          .populate('collectorId', 'name')
          .sort({ createdAt: -1 })
          .lean(),
        Loan.find(exportLoanQuery)
          .populate('customerId', 'name phone aadharNumber')
          .populate('groupId', 'name dayOfWeek collectionDay meetingDay groupCode')
          .sort({ createdAt: -1 })
          .lean(),
        Expense.find({ ...bQuery, expenseDate: { $gte: startOfDay, $lte: endOfDay }, status: 'APPROVED' })
          .populate('staffId', 'name')
          .sort({ createdAt: -1 })
          .lean()
      ]);
      const expenses = rawExpenses.filter((e: any) => !isTakeToCoverEntry(e));
      return { denomDoc, payments, disbursements, expenses };
    });

    const systemBalance = ledger.closingBalance;
    const denomDocs = perBranchDetails.map(d => d.denomDoc).filter(Boolean) as any[];
    let denom: any;
    if (denomDocs.length === 0) {
      denom = {
        notes500: 0, notes200: 0, notes100: 0, notes50: 0, notes20: 0, notes10: 0,
        coins: 0, sbAcc: 0, caAcc: 0, totalPhysicalCash: 0, totalCounted: 0,
        systemBalance, variance: -systemBalance, isTallied: false
      };
    } else {
      const sumNum = (f: string) => denomDocs.reduce((s, d) => s + (Number(d[f]) || 0), 0);
      const totalCounted = sumNum('totalCounted');
      denom = {
        notes500: sumNum('notes500'),
        notes200: sumNum('notes200'),
        notes100: sumNum('notes100'),
        notes50: sumNum('notes50'),
        notes20: sumNum('notes20'),
        notes10: sumNum('notes10'),
        coins: sumNum('coins'),
        sbAcc: sumNum('sbAcc'),
        caAcc: sumNum('caAcc'),
        totalPhysicalCash: sumNum('totalPhysicalCash'),
        totalCounted,
        systemBalance,
        variance: totalCounted - systemBalance,
        isTallied: Math.abs(totalCounted - systemBalance) < 1
      };
    }

    const payments = perBranchDetails.flatMap(d => d.payments);
    const disbursements = perBranchDetails.flatMap(d => d.disbursements);
    const expenses = perBranchDetails.flatMap(d => d.expenses);

    // 7. Partner Cash Flow Transactions from ledger credits & debits
    const partnerCredits = (ledger.credits || [])
      .filter((c: any) => c.entityType === 'ADJUSTMENT' || c.entityType === 'CASH_TX' || c.category?.includes('PARTNER') || c.particulars?.includes('PARTNER') || c.details?.includes('Partner:'))
      .map((c: any, idx: number) => ({
        vNo: c.vNo || `PTS-${dateKey.replace(/-/g, '').slice(2)}-${String(idx + 1).padStart(2, '0')}`,
        type: 'CREDIT',
        category: c.category || 'PARTNER CAPITAL',
        particulars: c.particulars,
        details: c.details,
        amount: c.amount,
        partnerName: c.details?.match(/\[Partner:\s*([^\]]+)\]/)?.[1] || c.particulars?.replace(/.*PARTNER.*-\s*/i, '') || 'Partner'
      }));

    const partnerDebits = (ledger.debits || [])
      .filter((d: any) => d.entityType === 'ADJUSTMENT' || d.entityType === 'CASH_TX' || d.category?.includes('PARTNER') || d.particulars?.includes('PARTNER') || d.details?.includes('Partner:'))
      .map((d: any, idx: number) => ({
        vNo: d.vNo || `PTS-${dateKey.replace(/-/g, '').slice(2)}-${String(idx + 1).padStart(2, '0')}`,
        type: 'DEBIT',
        category: d.category || 'PARTNER DRAWINGS',
        particulars: d.particulars,
        details: d.details,
        amount: d.amount,
        partnerName: d.details?.match(/\[Partner:\s*([^\]]+)\]/)?.[1] || d.particulars?.replace(/.*PARTNER.*-\s*/i, '') || 'Partner'
      }));

    const partnerTransactions = [...partnerCredits, ...partnerDebits];

    const buffer = await generateCashbookExcel({
      branchName,
      branchCode,
      dateKey,
      ledger: {
        ...ledger,
        totalReceiptsSide,
        totalPaymentsSide,
        isTallied
      },
      denomination: denom,
      payments,
      disbursements,
      expenses,
      transfers,
      partnerTransactions
    });

    const filename = `VIGO_Cashbook_${branchCode}_${dateKey}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Helper to compute exact collected totals per collection staff for a specific branch + IST date
const normalizeStaffNameKey = (name?: string) =>
  String(name || '').toUpperCase().replace(/\./g, ' ').trim().replace(/\s+/g, ' ');

async function computeStaffCollectedTotalsForDate(
  branchId: any,
  startOfDay: Date,
  endOfDay: Date
): Promise<Record<string, {
  staffName: string;
  total: number;
  todayCollectedTotal: number;
  carriedForwardTotal: number;
  postCloseNextDayTotal: number;
  cashTotal: number;
  digitalTotal: number;
  closedAt: Date | null;
}>> {
  const [staffUsers, todayDenomDoc, prevDenomDoc] = await Promise.all([
    withTenant('PP', () =>
      User.find({ ...(branchId ? { branchId } : {}), role: 'COLLECTION_STAFF', active: true })
        .select('_id name username')
        .lean()
    ),
    branchId ? Denomination.findOne({ branchId, date: { $gte: startOfDay, $lte: endOfDay } }).select('staffDenominations').lean() : Promise.resolve(null),
    branchId
      ? Denomination.findOne({ branchId, date: { $lt: startOfDay }, 'staffDenominations.approvalStatus': 'APPROVED' })
          .sort({ date: -1 })
          .select('date staffDenominations')
          .lean()
      : Promise.resolve(null)
  ]);
  const prevStart = (prevDenomDoc as any)?.date
    ? new Date(new Date((prevDenomDoc as any).date).setUTCHours(0, 0, 0, 0))
    : new Date(startOfDay.getTime() - 24 * 3600 * 1000);
  const prevEnd = new Date(startOfDay.getTime() - 1);

  const byId = new Map<string, string>();
  const byNormName = new Map<string, string>();
  const staffMeta: Array<{ normKey: string; firstToken: string; displayName: string }> = [];
  for (const su of staffUsers as any[]) {
    const disp = String(su.name || su.username || '').trim();
    const nk = normalizeStaffNameKey(disp);
    if (!nk) continue;
    byId.set(String(su._id), nk);
    byNormName.set(nk, nk);
    const uname = normalizeStaffNameKey(su.username);
    if (uname) byNormName.set(uname, nk);
    staffMeta.push({ normKey: nk, firstToken: nk.split(' ')[0] || nk, displayName: disp });
  }

  const resolveStaffKey = (loanObj: any, grpObj: any, collectorObj?: any): string | null => {
    const colId = collectorObj?._id || collectorObj;
    if (colId && byId.has(String(colId))) return byId.get(String(colId))!;
    const colNm = normalizeStaffNameKey(collectorObj?.name);
    if (colNm) {
      if (byNormName.has(colNm)) return byNormName.get(colNm)!;
      const colFirst = colNm.split(' ')[0];
      const colMatches = staffMeta.filter((m) => m.firstToken === colFirst);
      if (colMatches.length === 1) return colMatches[0].normKey;
    }

    const candidatesId = [loanObj?.assignedStaffId, grpObj?.staffId];
    for (const cid of candidatesId) {
      if (cid && byId.has(String(cid))) return byId.get(String(cid))!;
    }
    const candidatesName = [loanObj?.assignedStaffName, grpObj?.staffName];
    for (const nm of candidatesName) {
      const nk = normalizeStaffNameKey(nm);
      if (!nk) continue;
      if (byNormName.has(nk)) return byNormName.get(nk)!;
      const first = nk.split(' ')[0];
      const matches = staffMeta.filter((m) => m.firstToken === first);
      if (matches.length === 1) return matches[0].normKey;
    }
    const fallback = normalizeStaffNameKey(collectorObj?.name || loanObj?.assignedStaffName || grpObj?.staffName);
    return fallback || null;
  };

  const todayClosedAtMap = new Map<string, Date>();
  for (const sd of ((todayDenomDoc as any)?.staffDenominations || [])) {
    if (sd.approvalStatus === 'APPROVED' && sd.closedAt) {
      const sk = normalizeStaffNameKey(sd.staffName);
      if (sk) todayClosedAtMap.set(sk, new Date(sd.closedAt));
    }
  }
  const prevClosedAtMap = new Map<string, Date>();
  for (const sd of ((prevDenomDoc as any)?.staffDenominations || [])) {
    if (sd.approvalStatus === 'APPROVED' && sd.closedAt) {
      const sk = normalizeStaffNameKey(sd.staffName);
      if (sk) prevClosedAtMap.set(sk, new Date(sd.closedAt));
    }
  }

  const [dayPayments, dayLedgerInsts, prevDayPayments] = await Promise.all([
    Payment.find({
      ...(branchId ? { branchId } : {}),
      paymentDate: { $gte: startOfDay, $lte: endOfDay },
      isReversed: false
    })
      .select('amount paymentMethod loanId groupId collectorId createdAt paymentDate')
      .populate('loanId', 'assignedStaffId assignedStaffName')
      .populate('groupId', 'staffId staffName')
      .populate('collectorId', '_id name username')
      .lean(),
    Installment.find({
      ...(branchId ? { branchId } : {}),
      paidDate: { $gte: startOfDay, $lte: endOfDay },
      paidAmount: { $gt: 0 },
      status: { $nin: ['DISCOUNT', 'WAIVED'] }
    })
      .select('paidAmount loanId groupId')
      .populate('loanId', 'assignedStaffId assignedStaffName')
      .populate('groupId', 'staffId staffName')
      .lean(),
    prevClosedAtMap.size > 0
      ? Payment.find({
          ...(branchId ? { branchId } : {}),
          paymentDate: { $gte: prevStart, $lte: prevEnd },
          isReversed: false
        })
          .select('amount paymentMethod loanId groupId collectorId createdAt paymentDate')
          .populate('loanId', 'assignedStaffId assignedStaffName')
          .populate('groupId', 'staffId staffName')
          .populate('collectorId', '_id name username')
          .lean()
      : Promise.resolve([])
  ]);

  const result: Record<string, {
    staffName: string;
    total: number;
    todayCollectedTotal: number;
    carriedForwardTotal: number;
    postCloseNextDayTotal: number;
    cashTotal: number;
    digitalTotal: number;
    closedAt: Date | null;
  }> = {};
  const ensureStaffEntry = (key: string, displayName: string) => {
    if (!result[key]) {
      result[key] = {
        staffName: displayName,
        total: 0,
        todayCollectedTotal: 0,
        carriedForwardTotal: 0,
        postCloseNextDayTotal: 0,
        cashTotal: 0,
        digitalTotal: 0,
        closedAt: todayClosedAtMap.get(key) || null
      };
    }
    return result[key];
  };
  for (const m of staffMeta) {
    ensureStaffEntry(m.normKey, m.displayName);
  }

  const getClosedAtForKey = (map: Map<string, Date>, key: string): Date | undefined => {
    if (map.has(key)) return map.get(key);
    const first = key.split(' ')[0];
    for (const [k, dt] of map.entries()) {
      if (k.split(' ')[0] === first) return dt;
    }
    return undefined;
  };

  for (const pp of prevDayPayments as any[]) {
    const key = resolveStaffKey(pp.loanId, pp.groupId, pp.collectorId);
    if (!key) continue;
    const prevClosedAt = getClosedAtForKey(prevClosedAtMap, key);
    if (!prevClosedAt) continue;
    const recordedMs = new Date(pp.createdAt || pp.paymentDate).getTime();
    if (recordedMs > prevClosedAt.getTime()) {
      const rawName = String(pp.loanId?.assignedStaffName || pp.groupId?.staffName || pp.collectorId?.name || key).trim();
      const entry = ensureStaffEntry(key, rawName);
      const amt = Number(pp.amount || 0);
      entry.carriedForwardTotal += amt;
      entry.total += amt;
      if (String(pp.paymentMethod || 'CASH').toUpperCase() === 'CASH') {
        entry.cashTotal += amt;
      } else {
        entry.digitalTotal += amt;
      }
    }
  }

  const coveredLoanIds = new Set<string>();
  for (const p of dayPayments as any[]) {
    const lid = String(p.loanId?._id || p.loanId || '');
    if (lid) coveredLoanIds.add(lid);
    const key = resolveStaffKey(p.loanId, p.groupId, p.collectorId);
    if (!key) continue;
    const rawName = String(p.loanId?.assignedStaffName || p.groupId?.staffName || p.collectorId?.name || key).trim();
    const entry = ensureStaffEntry(key, rawName);
    const amt = Number(p.amount || 0);
    const todayClosedAt = getClosedAtForKey(todayClosedAtMap, key);
    const recordedMs = new Date(p.createdAt || p.paymentDate).getTime();
    if (todayClosedAt && recordedMs > todayClosedAt.getTime()) {
      entry.postCloseNextDayTotal += amt;
      continue;
    }
    entry.todayCollectedTotal += amt;
    entry.total += amt;
    if (String(p.paymentMethod || 'CASH').toUpperCase() === 'CASH') {
      entry.cashTotal += amt;
    } else {
      entry.digitalTotal += amt;
    }
  }

  for (const inst of dayLedgerInsts as any[]) {
    const lid = String(inst.loanId?._id || inst.loanId || '');
    if (lid && coveredLoanIds.has(lid)) continue;
    const key = resolveStaffKey(inst.loanId, inst.groupId);
    if (!key) continue;
    const rawName = String(inst.loanId?.assignedStaffName || inst.groupId?.staffName || key).trim();
    const entry = ensureStaffEntry(key, rawName);
    const amt = Number(inst.paidAmount || 0);
    entry.todayCollectedTotal += amt;
    entry.total += amt;
    entry.cashTotal += amt;
  }

  return result;
}

// Denominations endpoints (Accessible via either 'cashbook' or 'collections')
router.get('/denominations', async (req: Request, res: Response) => {
  try {
    const targetBranchId = resolveScopedBranchId(req, req.query.branchId);
    const branchKey = targetBranchId || getRequestTargetBranchId(req) || req.user?.branchId || 'ALL';
    if (req.user?.role !== 'MAIN_ADMIN') {
      const canCashbook = hasMinPermission(getUserPagePermission(req.user, 'cashbook', branchKey), 'VIEW');
      const canCollections = hasMinPermission(getUserPagePermission(req.user, 'collections', branchKey), 'VIEW');
      if (!canCashbook && !canCollections) {
        res.status(403).json({ success: false, message: 'Forbidden: Denomination view requires Cashbook or Collections VIEW permission' });
        return;
      }
    }
    const dateStr = req.query.date as string;
    const todayDateKey = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
    const dateKey = dateStr || todayDateKey;

    const startOfDay = new Date(`${dateKey}T00:00:00.000Z`);
    const endOfDay = new Date(`${dateKey}T23:59:59.999Z`);

    const perBranch = await mapAcrossBranches(targetBranchId, async (branch) => {
      const [ledger, doc, staffExpected] = await Promise.all([
        getFullDailyLedger(branch._id, dateKey, true, branch.code),
        Denomination.findOne({
          ...(branch._id ? { branchId: branch._id } : {}),
          date: { $gte: startOfDay, $lte: endOfDay }
        }).lean(),
        computeStaffCollectedTotalsForDate(branch._id, startOfDay, endOfDay)
      ]);
      return { branch, closingBalance: ledger.closingBalance, doc, staffExpected };
    });

    const currentSystemBalance = perBranch.reduce((s, r) => s + (r.closingBalance || 0), 0);
    const mergedStaffExpected: Record<string, {
      staffName: string;
      total: number;
      todayCollectedTotal: number;
      carriedForwardTotal: number;
      postCloseNextDayTotal: number;
      cashTotal: number;
      digitalTotal: number;
      closedAt: Date | null;
    }> = {};
    for (const r of perBranch) {
      for (const [k, v] of Object.entries(r.staffExpected || {})) {
        if (!mergedStaffExpected[k]) {
          mergedStaffExpected[k] = { ...v };
        } else {
          mergedStaffExpected[k].total += v.total;
          mergedStaffExpected[k].todayCollectedTotal += v.todayCollectedTotal;
          mergedStaffExpected[k].carriedForwardTotal += v.carriedForwardTotal;
          mergedStaffExpected[k].postCloseNextDayTotal += v.postCloseNextDayTotal;
          mergedStaffExpected[k].cashTotal += v.cashTotal;
          mergedStaffExpected[k].digitalTotal += v.digitalTotal;
        }
      }
    }

    if (perBranch.length === 1) {
      let denom: any = perBranch[0].doc;
      if (!denom) {
        denom = {
          branchId: targetBranchId,
          date: startOfDay,
          notes500: 0, notes200: 0, notes100: 0, notes50: 0, notes20: 0, notes10: 0,
          coins: 0, sbAcc: 0, caAcc: 0, staffDenominations: [],
          totalPhysicalCash: 0, totalCounted: 0,
          systemBalance: currentSystemBalance,
          variance: -currentSystemBalance,
          isTallied: false
        };
      } else {
        denom.systemBalance = currentSystemBalance;
        denom.variance = (denom.totalCounted || 0) - currentSystemBalance;
        denom.isTallied = Math.abs(denom.variance) < 1;
      }
      res.json({ success: true, denomination: denom, currentSystemBalance, staffExpectedCollections: mergedStaffExpected, isConsolidated: false });
      return;
    }

    const docs = perBranch.map(r => r.doc).filter(Boolean) as any[];
    const sumField = (f: string) => docs.reduce((s, d) => s + (Number(d[f]) || 0), 0);
    const totalPhysicalCash = sumField('totalPhysicalCash');
    const totalCounted = sumField('totalCounted');
    const variance = totalCounted - currentSystemBalance;

    const denom = {
      branchId: null,
      date: startOfDay,
      notes500: sumField('notes500'),
      notes200: sumField('notes200'),
      notes100: sumField('notes100'),
      notes50: sumField('notes50'),
      notes20: sumField('notes20'),
      notes10: sumField('notes10'),
      coins: sumField('coins'),
      sbAcc: sumField('sbAcc'),
      caAcc: sumField('caAcc'),
      staffDenominations: docs.flatMap(d => d.staffDenominations || []),
      totalPhysicalCash,
      totalCounted,
      systemBalance: currentSystemBalance,
      variance,
      isTallied: Math.abs(variance) < 1
    };

    res.json({ success: true, denomination: denom, currentSystemBalance, staffExpectedCollections: mergedStaffExpected, isConsolidated: true });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.post('/denominations', async (req: Request, res: Response) => {
  try {
    const branchId = await getTargetBranchId(req, req.body.branchId);
    if (!branchId) {
      res.status(400).json({ success: false, message: 'Please select a specific branch to save denominations' });
      return;
    }

    const staffOnlyReq = Boolean(req.body?.staffOnly);
    if (req.user?.role !== 'MAIN_ADMIN') {
      const cashEdit = hasMinPermission(getUserPagePermission(req.user, 'cashbook', branchId), 'EDIT');
      const colEdit = hasMinPermission(getUserPagePermission(req.user, 'collections', branchId), 'EDIT');
      const allowed = staffOnlyReq ? (colEdit || cashEdit) : (cashEdit || colEdit);
      if (!allowed) {
        res.status(403).json({
          success: false,
          message: `Forbidden: Saving denominations in this branch requires EDIT permission on ${staffOnlyReq ? 'Collections' : 'Cashbook'}`
        });
        return;
      }
    }
    const {
      date,
      notes500 = 0,
      notes200 = 0,
      notes100 = 0,
      notes50 = 0,
      notes20 = 0,
      notes10 = 0,
      coins = 0,
      sbAcc = 0,
      caAcc = 0,
      staffDenominations = [],
      staffOnly = false,
      vaultOnly = false,
      notes
    } = req.body;

    const todayDateKey = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
    let dateKey = todayDateKey;
    if (date !== undefined && date !== null && String(date).trim() !== '') {
      const rawDateStr = String(date).trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(rawDateStr)) {
        dateKey = rawDateStr;
      } else {
        const parsedDt = new Date(rawDateStr);
        if (isNaN(parsedDt.getTime())) {
          res.status(400).json({ success: false, message: 'Invalid date format. Expected YYYY-MM-DD.' });
          return;
        }
        dateKey = new Date(parsedDt.getTime() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
      }
    }

    if (dateKey < todayDateKey) {
      res.status(403).json({
        success: false,
        message: `Locked: Denomination records for yesterday and previous days (${dateKey}) cannot be altered. Only today (${todayDateKey}) or upcoming dates can be updated.`
      });
      return;
    }

    const startOfDay = new Date(`${dateKey}T00:00:00.000Z`);
    const endOfDay = new Date(`${dateKey}T23:59:59.999Z`);

    const updated = await withTenant(branchId, async () => {
      const [ledger, expectedMap, existingDoc] = await Promise.all([
        getFullDailyLedger(branchId, dateKey),
        computeStaffCollectedTotalsForDate(branchId, startOfDay, endOfDay),
        Denomination.findOne({ branchId, date: { $gte: startOfDay, $lte: endOfDay } })
      ]);
      const systemBalance = ledger.closingBalance;
      const isCollectionStaffUser = req.user?.role === 'COLLECTION_STAFF';
      const userNormName = normalizeStaffNameKey(req.user?.name || req.user?.username);
      const userFirstToken = userNormName.split(' ')[0] || '';

      const n500 = staffOnly && existingDoc ? (existingDoc.notes500 || 0) : Number(notes500);
      const n200 = staffOnly && existingDoc ? (existingDoc.notes200 || 0) : Number(notes200);
      const n100 = staffOnly && existingDoc ? (existingDoc.notes100 || 0) : Number(notes100);
      const n50 = staffOnly && existingDoc ? (existingDoc.notes50 || 0) : Number(notes50);
      const n20 = staffOnly && existingDoc ? (existingDoc.notes20 || 0) : Number(notes20);
      const n10 = staffOnly && existingDoc ? (existingDoc.notes10 || 0) : Number(notes10);
      const nCoins = staffOnly && existingDoc ? (existingDoc.coins || 0) : Number(coins);
      const nSb = staffOnly && existingDoc ? (existingDoc.sbAcc || 0) : Number(sbAcc);
      const nCa = staffOnly && existingDoc ? (existingDoc.caAcc || 0) : Number(caAcc);

      const physicalCash =
        (n500 * 500) +
        (n200 * 200) +
        (n100 * 100) +
        (n50 * 50) +
        (n20 * 20) +
        (n10 * 10) +
        nCoins;

      const totalCounted = physicalCash + nSb + nCa;
      const variance = totalCounted - systemBalance;
      const isTallied = Math.abs(variance) < 1;

      const resolveExpectedEntry = (rawName: string) => {
        const key = normalizeStaffNameKey(rawName);
        if (expectedMap[key]) return expectedMap[key];
        const first = key.split(' ')[0];
        const firstMatch = Object.entries(expectedMap).find(([k]) => k.split(' ')[0] === first);
        return firstMatch ? firstMatch[1] : null;
      };

      const computeEntryTotal = (entry: any) =>
        (Number(entry.notes500 || 0) * 500) +
        (Number(entry.notes200 || 0) * 200) +
        (Number(entry.notes100 || 0) * 100) +
        (Number(entry.notes50 || 0) * 50) +
        (Number(entry.notes20 || 0) * 20) +
        (Number(entry.notes10 || 0) * 10) +
        Number(entry.coins || 0) +
        Number(entry.sbAcc || 0) +
        Number(entry.caAcc || 0);

      const existingMap = new Map<string, any>();
      if (existingDoc?.staffDenominations) {
        for (const s of existingDoc.staffDenominations as any[]) {
          existingMap.set(normalizeStaffNameKey(s.staffName), s.toObject ? s.toObject() : s);
        }
      }

      const incomingList = vaultOnly ? [] : (Array.isArray(staffDenominations) ? staffDenominations : []);
      const staffMap = new Map<string, any>(existingMap);

      for (const incoming of incomingList) {
        const key = normalizeStaffNameKey(incoming.staffName);
        if (!key) continue;

        if (isCollectionStaffUser) {
          const isOwnEntry = key === userNormName || (userFirstToken && key.split(' ')[0] === userFirstToken);
          if (!isOwnEntry) {
            const err: any = new Error(`You can only submit denomination handover for your own account (${req.user?.name}).`);
            err.statusCode = 403;
            throw err;
          }
        }

        const existingEntry = existingMap.get(key);
        if (isCollectionStaffUser && existingEntry?.approvalStatus === 'APPROVED') {
          const err: any = new Error(`Your denomination handover for ${dateKey} is already approved by ${existingEntry.approvedByName || 'Manager'} and cannot be altered.`);
          err.statusCode = 400;
          throw err;
        }

        const entryTotal = computeEntryTotal(incoming);
        const expectedEntryObj = resolveExpectedEntry(incoming.staffName);
        const expectedTotal = Number(expectedEntryObj?.total || 0);

        if (isCollectionStaffUser || entryTotal > 0) {
          if (Math.abs(entryTotal - expectedTotal) >= 1) {
            const diff = entryTotal - expectedTotal;
            const err: any = new Error(
              `Denomination total for ${incoming.staffName} (₹${entryTotal.toLocaleString('en-IN')}) must match collected amount (₹${expectedTotal.toLocaleString('en-IN')}). Difference: ${diff > 0 ? '+' : ''}₹${diff.toLocaleString('en-IN')}.`
            );
            err.statusCode = 400;
            throw err;
          }
        }

        const mergedEntry: any = {
          staffName: incoming.staffName,
          notes500: Number(incoming.notes500 || 0),
          notes200: Number(incoming.notes200 || 0),
          notes100: Number(incoming.notes100 || 0),
          notes50: Number(incoming.notes50 || 0),
          notes20: Number(incoming.notes20 || 0),
          notes10: Number(incoming.notes10 || 0),
          coins: Number(incoming.coins || 0),
          sbAcc: Number(incoming.sbAcc || 0),
          caAcc: Number(incoming.caAcc || 0),
          total: entryTotal,
          expectedCollectionTotal: expectedTotal,
          carriedForwardFromPrevDay: Number(expectedEntryObj?.carriedForwardTotal || 0)
        };

        if (isCollectionStaffUser) {
          mergedEntry.approvalStatus = 'PENDING';
          mergedEntry.closedAt = undefined;
          mergedEntry.submittedById = req.user?.id;
          mergedEntry.submittedAt = new Date();
          mergedEntry.approvedById = undefined;
          mergedEntry.approvedByName = '';
          mergedEntry.approvedAt = undefined;
          mergedEntry.rejectionReason = '';
        } else {
          const numsChanged =
            !existingEntry ||
            Number(existingEntry.total || 0) !== entryTotal ||
            Number(existingEntry.notes500 || 0) !== mergedEntry.notes500 ||
            Number(existingEntry.sbAcc || 0) !== mergedEntry.sbAcc ||
            Number(existingEntry.caAcc || 0) !== mergedEntry.caAcc;

          if ((existingEntry?.approvalStatus === 'PENDING' || existingEntry?.approvalStatus === 'REJECTED') && !numsChanged) {
            mergedEntry.approvalStatus = existingEntry.approvalStatus;
            mergedEntry.closedAt = existingEntry.closedAt;
            mergedEntry.submittedById = existingEntry.submittedById;
            mergedEntry.submittedAt = existingEntry.submittedAt;
            mergedEntry.rejectionReason = existingEntry.rejectionReason || '';
          } else if (entryTotal > 0 || existingEntry?.approvalStatus === 'APPROVED') {
            mergedEntry.approvalStatus = 'APPROVED';
            mergedEntry.closedAt = existingEntry?.closedAt || new Date();
            mergedEntry.approvedById = req.user?.id;
            mergedEntry.approvedByName = req.user?.name || 'Manager';
            mergedEntry.approvedAt = new Date();
            mergedEntry.rejectionReason = '';
          } else {
            mergedEntry.approvalStatus = existingEntry?.approvalStatus || 'PENDING';
            mergedEntry.closedAt = existingEntry?.closedAt;
          }
        }

        staffMap.set(key, mergedEntry);
      }

      const finalStaffDenominations = Array.from(staffMap.values());

      return Denomination.findOneAndUpdate(
        { branchId, date: { $gte: startOfDay, $lte: endOfDay } },
        {
          $set: {
            branchId,
            date: startOfDay,
            notes500: n500,
            notes200: n200,
            notes100: n100,
            notes50: n50,
            notes20: n20,
            notes10: n10,
            coins: nCoins,
            sbAcc: nSb,
            caAcc: nCa,
            staffDenominations: finalStaffDenominations,
            totalPhysicalCash: physicalCash,
            totalCounted,
            systemBalance,
            variance,
            isTallied,
            notes: staffOnly && existingDoc ? existingDoc.notes : notes,
            createdById: req.user?.id
          }
        },
        { upsert: true, new: true }
      );
    });

    res.json({ success: true, denomination: updated });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// Manager / Admin review (Approve / Reject) of a collection staff's submitted denomination handover
router.post('/denominations/review', async (req: Request, res: Response) => {
  try {
    const branchId = await getTargetBranchId(req, req.body.branchId);
    if (!branchId) {
      res.status(400).json({ success: false, message: 'Please select a specific branch to review denominations' });
      return;
    }
    const role = req.user?.role || '';
    if (!['MAIN_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER'].includes(role)) {
      res.status(403).json({ success: false, message: 'Only Branch Manager or Admin can approve or reject staff denominations' });
      return;
    }

    const { date, staffName, action, rejectionReason = '' } = req.body;
    if (!staffName || (action !== 'APPROVE' && action !== 'REJECT')) {
      res.status(400).json({ success: false, message: 'staffName and action (APPROVE or REJECT) are required' });
      return;
    }

    const todayDateKey = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
    const dateKey = date ? (typeof date === 'string' ? date.split('T')[0] : new Date(date).toISOString().split('T')[0]) : todayDateKey;
    const startOfDay = new Date(`${dateKey}T00:00:00.000Z`);
    const endOfDay = new Date(`${dateKey}T23:59:59.999Z`);

    const updated = await withTenant(branchId, async () => {
      const [doc, expectedMap] = await Promise.all([
        Denomination.findOne({ branchId, date: { $gte: startOfDay, $lte: endOfDay } }),
        computeStaffCollectedTotalsForDate(branchId, startOfDay, endOfDay)
      ]);
      if (!doc) {
        const err: any = new Error('No denomination submission found for this date');
        err.statusCode = 404;
        throw err;
      }

      const targetKey = normalizeStaffNameKey(staffName);
      const idx = (doc.staffDenominations || []).findIndex((s: any) => normalizeStaffNameKey(s.staffName) === targetKey);
      if (idx === -1) {
        const err: any = new Error(`No denomination handover found for ${staffName} on this date`);
        err.statusCode = 404;
        throw err;
      }

      const entry: any = doc.staffDenominations[idx];
      const expectedTotal =
        expectedMap[targetKey]?.total ??
        Object.entries(expectedMap).find(([k]) => k.split(' ')[0] === targetKey.split(' ')[0])?.[1]?.total ??
        0;

      if (action === 'APPROVE' && Math.abs(Number(entry.total || 0) - expectedTotal) >= 1) {
        const err: any = new Error(
          `Cannot approve: ${entry.staffName} handover total (₹${Number(entry.total || 0).toLocaleString('en-IN')}) does not match collected amount (₹${expectedTotal.toLocaleString('en-IN')}).`
        );
        err.statusCode = 400;
        throw err;
      }

      entry.expectedCollectionTotal = expectedTotal;
      entry.carriedForwardFromPrevDay = Number(
        (expectedMap[targetKey]?.carriedForwardTotal ??
          Object.entries(expectedMap).find(([k]) => k.split(' ')[0] === targetKey.split(' ')[0])?.[1]?.carriedForwardTotal) || 0
      );
      entry.approvalStatus = action === 'APPROVE' ? 'APPROVED' : 'REJECTED';
      entry.closedAt = action === 'APPROVE' ? (entry.closedAt || new Date()) : undefined;
      entry.approvedById = req.user?.id;
      entry.approvedByName = req.user?.name || 'Manager';
      entry.approvedAt = new Date();
      entry.rejectionReason = action === 'REJECT' ? String(rejectionReason || '').trim() : '';
      doc.markModified('staffDenominations');
      await doc.save();
      return doc;
    });

    res.json({ success: true, denomination: updated, message: `Staff denomination ${action === 'APPROVE' ? 'approved' : 'rejected'} successfully` });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

router.get('/', requirePagePermission('cashbook', 'VIEW'), async (req: Request, res: Response) => {
  try {
    const { branchId, accountType, startDate, endDate, category, page = 1, limit = 100 } = req.query;
    const targetBranchId = resolveScopedBranchId(req, branchId, 'cashbook');
    const baseQuery: any = {};

    if (accountType) baseQuery.accountType = accountType;
    if (category) {
      const escapedCat = String(category).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      baseQuery.category = new RegExp(escapedCat, 'i');
    }

    if (startDate || endDate) {
      baseQuery.transactionDate = {};
      if (startDate) baseQuery.transactionDate.$gte = new Date(String(startDate).includes('T') ? String(startDate) : `${String(startDate).trim()}T00:00:00.000Z`);
      if (endDate) baseQuery.transactionDate.$lte = new Date(String(endDate).includes('T') ? String(endDate) : `${String(endDate).trim()}T23:59:59.999Z`);
    }

    const p = Math.max(1, parseInt(String(page)) || 1);
    const l = Math.max(1, parseInt(String(limit)) || 100);
    const skip = (p - 1) * l;
    const isConsolidated = !targetBranchId;

    const perBranch = await mapAcrossUserBranches(req, targetBranchId, 'cashbook', async (branch) => {
      const query: any = { ...baseQuery };
      if (branch._id) query.branchId = branch._id;
      const total = await CashTransaction.countDocuments(query);
      const txs = await CashTransaction.find(query)
        .populate('branchId', 'name code cashBalance bankBalance')
        .populate('createdById', 'name username')
        .sort({ transactionDate: -1, createdAt: -1 })
        .skip(isConsolidated ? 0 : skip)
        .limit(isConsolidated ? skip + l : l)
        .lean();

      const branchDoc = branch._id ? await withTenant('PP', () => Branch.findById(branch._id).select('cashBalance bankBalance').lean()) : null;
      return {
        total,
        transactions: txs.map((t: any) => attachBranchRef(t, branch)),
        cashBalance: branchDoc?.cashBalance ?? branch.cashBalance ?? 0,
        bankBalance: branchDoc?.bankBalance ?? branch.bankBalance ?? 0
      };
    });

    const total = perBranch.reduce((s, r) => s + r.total, 0);
    const currentCash = perBranch.reduce((s, r) => s + (r.cashBalance || 0), 0);
    const currentBank = perBranch.reduce((s, r) => s + (r.bankBalance || 0), 0);

    let transactions = perBranch.flatMap(r => r.transactions);
    if (perBranch.length > 1) {
      transactions.sort((a: any, b: any) => {
        const dDiff = new Date(b.transactionDate || 0).getTime() - new Date(a.transactionDate || 0).getTime();
        if (dDiff !== 0) return dDiff;
        return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
      });
      transactions = transactions.slice(skip, skip + l);
    }

    res.json({
      success: true,
      transactions,
      currentCash,
      currentBank,
      pagination: {
        page: p,
        limit: l,
        total,
        pages: Math.ceil(total / l)
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Manual adjustment / journal entry (Requires DELETE permission - creating entries comes under DELETE)
router.post('/entry', requirePagePermission('cashbook', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const { type, accountType = 'CASH', category, amount, vNo, description, transactionDate } = req.body;
    const reqTarget = getRequestTargetBranchId(req);
    const branchId = (reqTarget && reqTarget !== 'ALL' ? reqTarget : '') || req.user?.branchId;

    if (!branchId || String(branchId) === 'ALL') {
      res.status(400).json({ success: false, message: 'Please select a specific branch before recording a cashbook entry' });
      return;
    }
    if (!assertBranchActionPermission(req, res, 'cashbook', 'DELETE', branchId)) return;
    if (!type || !category || !amount) {
      res.status(400).json({ success: false, message: 'Missing required cashbook fields' });
      return;
    }

    const tx = await recordCashbookEntry({
      branchId,
      transactionDate: transactionDate ? new Date(transactionDate) : getIstTodayNoonUtc(),
      type,
      accountType,
      category,
      amount: parseFloat(amount),
      vNo,
      description,
      relatedEntityType: 'ADJUSTMENT',
      createdById: req.user?.id
    });

    await invalidateLedgerCache(branchId, tx.transactionDate);

    res.status(201).json({ success: true, transaction: tx });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
