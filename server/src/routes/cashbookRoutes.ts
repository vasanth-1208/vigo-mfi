import { Router, Request, Response } from 'express';
import { CashTransaction } from '../models/CashTransaction';
import { Branch } from '../models/Branch';
import { Payment } from '../models/Payment';
import { User } from '../models/User';
import { Loan } from '../models/Loan';
import { Expense } from '../models/Expense';
import { Denomination } from '../models/Denomination';
import { BranchTransfer } from '../models/BranchTransfer';
import { DailyLedgerSnapshot } from '../models/DailyLedgerSnapshot';
import { Group } from '../models/Group';
import { Customer } from '../models/Customer';
import { TakeToCover } from '../models/TakeToCover';
import { CashBankNote } from '../models/CashBankNote';
import { DenominationChangeRequest } from '../models/DenominationChangeRequest';
import { adjustBranchCurrentAccountBalance, recordCashbookEntry } from '../services/cashbookService';
import { generateCashbookExcel, generateTakeToCoverExcel, generateCashBankNotesExcel } from '../services/cashbookExportService';
import { authenticate } from '../middleware/auth';
import {
  assertBranchActionPermission,
  enforceBranchScope,
  getRequestTargetBranchId,
  requirePagePermission
} from '../middleware/roles';
import { getAllTenantTargets, hasDedicatedConnection, withPrimary, withTenant } from '../config/tenantContext';
import { attachBranchRef, findTenantForId, mapAcrossBranches, mapAcrossUserBranches, resolveScopedBranchId } from '../utils/branchScope';
import { getUserPagePermission, hasMinPermission } from '../utils/permissions';
import { getIstTodayNoonUtc } from '../utils/dateUtils';
import { formatShortLoanNumber } from '../utils/loanNumberSearch';
import { archiveDeletedRecord, formatAuditFieldValue } from '../utils/auditLogger';
import { createNotification } from '../services/notificationService';
import { syncCashbookEntryToPartnerLedger } from './partnerRoutes';

export const isTakeToCoverEntry = (item: any): boolean => {
  const s = `${item?.particulars || ''} ${item?.category || ''} ${item?.details || ''} ${item?.description || ''} ${item?.vNo || ''}`;
  return /\b(TAKE|TAKR|GIVE)\s*TO\s*V?COVER|COVER\s*ADJUSTMENT/i.test(s);
};

const getIstDayKeyFromDate = (dt: any): string => {
  if (!dt) return '';
  const d = new Date(dt);
  if (isNaN(d.getTime())) return '';
  return new Date(d.getTime() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
};

const isBackdatedExpenseDoc = (exp: any, txCreatedAtByExpId?: Map<string, Date>): boolean => {
  if (!exp) return false;
  if (exp.isBackdatedRequest) return true;
  const expDayKey = getIstDayKeyFromDate(exp.expenseDate);
  if (!expDayKey) return false;
  const actionTime = (txCreatedAtByExpId && exp._id ? txCreatedAtByExpId.get(String(exp._id)) : undefined) || exp.createdAt;
  const actionDayKey = getIstDayKeyFromDate(actionTime);
  return Boolean(actionDayKey && expDayKey < actionDayKey);
};

const router = Router();

router.use(authenticate);
router.use(enforceBranchScope);

// Helper to determine if two branch identifiers point to the same branch
const isSameBranch = (b1: any, b2: any): boolean => {
  if (!b1 || !b2) return false;
  const s1 = String(b1._id || b1).trim();
  const s2 = String(b2._id || b2).trim();
  return Boolean(s1 && s2 && s1 === s2);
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

const IST_WEEKDAY_NAMES = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];

const normalizeStaffNameKey = (name?: string) =>
  String(name || '').toUpperCase().replace(/\./g, ' ').trim().replace(/\s+/g, ' ');

const classifyDenomPayMethod = (method?: string): 'CASH' | 'CA' | 'UPI' => {
  const m = String(method || 'CASH').toUpperCase();
  if (m === 'CASH') return 'CASH';
  if (m === 'BANK_TRANSFER' || m === 'CA' || m === 'BANK') return 'CA';
  return 'UPI';
};

function lookupUnambiguousStaffEntry<V>(
  entries: Iterable<[string, V]>,
  rawOrNormKey: string,
  exactGet?: (key: string) => V | undefined
): V | undefined {
  const key = rawOrNormKey;
  if (!key) return undefined;
  if (exactGet) {
    const exact = exactGet(key);
    if (exact !== undefined) return exact;
  }
  const first = key.split(' ')[0];
  const matches: Array<[string, V]> = [];
  for (const [k, v] of entries) {
    if (k === key) return v;
    if (first && k.split(' ')[0] === first && (!k.includes(' ') || !key.includes(' '))) {
      matches.push([k, v]);
    }
  }
  return matches.length === 1 ? matches[0][1] : undefined;
}

function isSameOrUnambiguousSingleWordStaff(keyA: string, keyB: string): boolean {
  if (!keyA || !keyB) return false;
  if (keyA === keyB) return true;
  if (!keyA.includes(' ') || !keyB.includes(' ')) {
    return keyA.split(' ')[0] === keyB.split(' ')[0];
  }
  return false;
}

interface BranchStaffResolver {
  byId: Map<string, string>;
  byNormName: Map<string, string>;
  userNameMap: Map<string, string>;
  userRoleById: Map<string, string>;
  staffMeta: Array<{ normKey: string; firstToken: string; displayName: string }>;
  resolveStaffKey: (loanObj: any, grpObj: any, collectorObj?: any) => string | null;
}

const resolveUserRoleFromMap = (
  rawUser: any,
  userRoleById: Map<string, string>,
  staffById: Map<string, string>
): string => {
  const uid = rawUser ? String(rawUser?._id || rawUser).trim() : '';
  if (uid && userRoleById.has(uid)) return userRoleById.get(uid)!;
  if (uid && staffById.has(uid)) return 'COLLECTION_STAFF';
  return String(rawUser?.role || '').trim();
};

interface OfficeVaultRefundSets {
  officeRefundLoanSet: Set<string>;
  officeExplicitVaultLoanSet: Set<string>;
  officeExplicitVaultPayIds: Set<string>;
}

const buildOfficeVaultRefundLoanSets = (
  txs: any[],
  resolver: Pick<BranchStaffResolver, 'byId' | 'userRoleById'>
): OfficeVaultRefundSets => {
  const officeRefundLoanSet = new Set<string>();
  const officeExplicitVaultLoanSet = new Set<string>();
  const officeExplicitVaultPayIds = new Set<string>();
  for (const tx of txs || []) {
    if (!tx || tx.relatedEntityType !== 'SETTLEMENT' || !tx.relatedEntityId) continue;
    if (tx.accountType && tx.accountType !== 'CASH') continue;
    const cat = String(tx.category || '');
    if (tx.type === 'CREDIT' && /^EARLY LOAN SETTLEMENT/i.test(cat)) {
      if (tx.savingsReturnSource === 'BRANCH_VAULT') {
        officeExplicitVaultPayIds.add(String(tx.relatedEntityId));
      }
      continue;
    }
    if (tx.type !== 'DEBIT') continue;
    if (!/^SAVINGS RETURN REFUND/i.test(cat)) continue;
    if (tx.savingsReturnSource === 'STAFF_HANDOVER') continue;
    const lidStr = String(tx.relatedEntityId);
    if (tx.savingsReturnSource === 'BRANCH_VAULT') {
      officeRefundLoanSet.add(lidStr);
      officeExplicitVaultLoanSet.add(lidStr);
      continue;
    }
    const creatorRole = resolveUserRoleFromMap(tx.createdById, resolver.userRoleById, resolver.byId);
    if (creatorRole && creatorRole !== 'COLLECTION_STAFF') {
      officeRefundLoanSet.add(lidStr);
    }
  }
  return { officeRefundLoanSet, officeExplicitVaultLoanSet, officeExplicitVaultPayIds };
};

async function buildBranchStaffResolver(branchId: any): Promise<BranchStaffResolver> {
  const allBranchUsers = await withPrimary(() =>
    User.find(branchId ? { $or: [{ branchId }, { branchId: null }, { role: 'MAIN_ADMIN' }] } : {})
      .select('_id name username role active')
      .lean()
  );

  const byId = new Map<string, string>();
  const byNormName = new Map<string, string>();
  const userNameMap = new Map<string, string>();
  const userRoleById = new Map<string, string>();
  const staffMeta: Array<{ normKey: string; firstToken: string; displayName: string }> = [];

  for (const u of allBranchUsers as any[]) {
    const uid = u?._id ? String(u._id) : '';
    const disp = String(u.name || u.username || '').trim();
    if (uid && disp) userNameMap.set(uid, disp);
    if (uid && u?.role) userRoleById.set(uid, String(u.role));
    if (u?.role !== 'COLLECTION_STAFF' || u?.active === false) continue;
    const nk = normalizeStaffNameKey(disp);
    if (!nk) continue;
    byId.set(uid, nk);
    byNormName.set(nk, nk);
    const uname = normalizeStaffNameKey(u.username);
    if (uname) byNormName.set(uname, nk);
    staffMeta.push({ normKey: nk, firstToken: nk.split(' ')[0] || nk, displayName: disp });
  }

  const resolveStaffKey = (loanObj: any, grpObj: any, collectorObj?: any): string | null => {
    const colId = collectorObj?._id || collectorObj;
    if (colId && byId.has(String(colId))) return byId.get(String(colId))!;
    const colNm = normalizeStaffNameKey(collectorObj?.name || (colId && userNameMap.get(String(colId))));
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

  return { byId, byNormName, userNameMap, userRoleById, staffMeta, resolveStaffKey };
}

interface DayCloseMeta {
  vaultClosedAt: Date | null;
  s1ClosedAtMap: Map<string, Date>;
  s2ClosedAtMap: Map<string, Date>;
  s1ApprovedSet: Set<string>;
  s2ApprovedSet: Set<string>;
  hasRolloverTrigger: boolean;
}

const parseDayCloseMeta = (denomDoc: any, staffResolver?: BranchStaffResolver): DayCloseMeta => {
  const vaultClosedAt = denomDoc?.vaultClosedAt ? new Date(denomDoc.vaultClosedAt) : null;
  const s1ClosedAtMap = new Map<string, Date>();
  const s2ClosedAtMap = new Map<string, Date>();
  const s1ApprovedSet = new Set<string>();
  const s2ApprovedSet = new Set<string>();

  const toCanonKey = (rawName: string): string => {
    const raw = normalizeStaffNameKey(rawName);
    if (!raw || !staffResolver) return raw;
    if (staffResolver.byNormName.has(raw)) return staffResolver.byNormName.get(raw)!;
    const first = raw.split(' ')[0];
    const matches = staffResolver.staffMeta.filter((m) => m.firstToken === first);
    return matches.length === 1 ? matches[0].normKey : raw;
  };

  for (const sd of (denomDoc?.staffDenominations || [])) {
    if (sd?.approvalStatus !== 'APPROVED') continue;
    const sk = toCanonKey(sd.staffName);
    if (!sk) continue;
    const sessNum = Number(sd.sessionNumber || 1) === 2 ? 2 : 1;
    if (sessNum === 2) {
      s2ApprovedSet.add(sk);
      if (sd.closedAt) s2ClosedAtMap.set(sk, new Date(sd.closedAt));
    } else {
      s1ApprovedSet.add(sk);
      if (sd.closedAt) s1ClosedAtMap.set(sk, new Date(sd.closedAt));
    }
  }

  return {
    vaultClosedAt,
    s1ClosedAtMap,
    s2ClosedAtMap,
    s1ApprovedSet,
    s2ApprovedSet,
    hasRolloverTrigger: Boolean(vaultClosedAt) || s2ClosedAtMap.size > 0
  };
};

const isStaffKeyInSet = (set: Set<string>, sk: string): boolean => {
  if (set.has(sk)) return true;
  for (const entry of set) {
    if (isSameOrUnambiguousSingleWordStaff(entry, sk)) return true;
  }
  return false;
};

const isSettlementPaymentDoc = (p: any, settlementIds?: Set<string>): boolean => {
  if (settlementIds && settlementIds.has(String(p._id))) return true;
  const method = String(p.paymentMethod || '').toUpperCase();
  if (method === 'SETTLEMENT') return true;
  const rcp = String(p.receiptNumber || '').toUpperCase();
  if (rcp.startsWith('SETTLE')) return true;
  return false;
};

// Master Data / historical register sync creates RCP-... receipts with collectorId: null & no CashTransaction;
// they must never create phantom After-Close carryover into future days' Staff Handovers or Cashbook.
const isMasterDataBackfillPayment = (p: any): boolean => {
  const rcp = String(p?.receiptNumber || '').toUpperCase();
  return rcp.startsWith('RCP-') && !p?.collectorId;
};

const ROLLOVER_ENGINE_START_DATE = '2026-12-17';
export const FULL_VAULT_FREEZE_START_DATE = '2026-12-17';

const getDisbursementEventTime = (d: any, txCreatedAtByLoanId?: Map<string, Date>): number => {
  const txDt = txCreatedAtByLoanId?.get(String(d._id));
  if (txDt) return txDt.getTime();
  const disbDt = d?.disbursedDate ? new Date(d.disbursedDate) : null;
  if (disbDt && d?.createdAt) {
    const dKey = disbDt.toISOString().split('T')[0];
    const cDt = new Date(d.createdAt);
    const cIstKey = new Date(cDt.getTime() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
    if (dKey === cIstKey) return cDt.getTime();
  }
  return new Date(d?.disbursedDate || d?.createdAt || 0).getTime();
};

const getExpenseEventTime = (e: any, txCreatedAtByExpId?: Map<string, Date>): number => {
  const txDt = txCreatedAtByExpId?.get(String(e._id));
  if (txDt) return txDt.getTime();
  return new Date(e?.updatedAt || e?.createdAt || e?.expenseDate || 0).getTime();
};

async function getRolledInVaultTransactionsForDate(
  branchId: any,
  dateKey: string,
  summaryOnly = false
): Promise<{
  prevDateKey: string;
  prevVaultClosedAt: Date | null;
  rolledCashTxs: any[];
  rolledDisbursements: any[];
  rolledExpenses: any[];
  rolledSettlementPayments: any[];
}> {
  const prevDateKey = getPreviousDateKey(dateKey);
  if (!branchId || prevDateKey < FULL_VAULT_FREEZE_START_DATE) {
    return {
      prevDateKey,
      prevVaultClosedAt: null,
      rolledCashTxs: [],
      rolledDisbursements: [],
      rolledExpenses: [],
      rolledSettlementPayments: []
    };
  }
  const prevStart = new Date(`${prevDateKey}T00:00:00.000Z`);
  const prevEnd = new Date(`${prevDateKey}T23:59:59.999Z`);
  const prevDenomDoc = await Denomination.findOne({
    branchId,
    date: { $gte: prevStart, $lte: prevEnd }
  })
    .select('vaultClosedAt')
    .lean();

  if (!prevDenomDoc?.vaultClosedAt) {
    return {
      prevDateKey,
      prevVaultClosedAt: null,
      rolledCashTxs: [],
      rolledDisbursements: [],
      rolledExpenses: [],
      rolledSettlementPayments: []
    };
  }

  const prevVaultClosedAt = new Date(prevDenomDoc.vaultClosedAt);
  const cutoffMs = prevVaultClosedAt.getTime();
  const prevLoanQuery: any = {
    branchId,
    excludeFromCashbook: { $ne: true },
    status: { $in: ['ACTIVE', 'DISBURSED', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD', 'CLOSED', 'SETTLED', 'BAD_DEBT'] },
    disbursedDate: { $gte: prevStart, $lte: prevEnd }
  };

  const [prevCashTxRaw, prevPaymentsRaw, prevDisbRaw, prevExpRaw] = await Promise.all([
    summaryOnly
      ? CashTransaction.find({ branchId, transactionDate: { $gte: prevStart, $lte: prevEnd } })
          .select('type category relatedEntityType relatedEntityId amount description createdAt transactionDate vNo')
          .lean()
      : CashTransaction.find({ branchId, transactionDate: { $gte: prevStart, $lte: prevEnd } })
          .sort({ createdAt: 1 })
          .lean(),
    summaryOnly
      ? Payment.find({ branchId, paymentDate: { $gte: prevStart, $lte: prevEnd }, isReversed: false })
          .select('amount paymentMethod remarks referenceNo receiptNumber directToOfficeCa currentAccountId createdAt paymentDate collectorId loanId groupId')
          .lean()
      : Payment.find({ branchId, paymentDate: { $gte: prevStart, $lte: prevEnd }, isReversed: false })
          .populate('customerId', 'name phone')
          .populate('groupId', 'name groupCode collectionDay staffId staffName')
          .populate('loanId', 'loanNumber status assignedStaffName assignedStaffId')
          .sort({ createdAt: -1 })
          .lean(),
    summaryOnly
      ? Loan.find(prevLoanQuery).select('principal docCharges disbursedDate createdAt').lean()
      : Loan.find(prevLoanQuery)
          .populate('customerId', 'name phone')
          .populate('groupId', 'name groupCode staffId staffName')
          .sort({ createdAt: -1 })
          .lean(),
    summaryOnly
      ? Expense.find({ branchId, expenseDate: { $gte: prevStart, $lte: prevEnd }, status: 'APPROVED' })
          .select('amount category description updatedAt createdAt expenseDate billRef isBackdatedRequest')
          .lean()
      : Expense.find({ branchId, expenseDate: { $gte: prevStart, $lte: prevEnd }, status: 'APPROVED' })
          .sort({ createdAt: -1 })
          .lean()
  ]);

  const txCreatedAtByLoanId = new Map<string, Date>();
  const txCreatedAtByExpId = new Map<string, Date>();
  const settleIds = new Set<string>();
  for (const tx of prevCashTxRaw as any[]) {
    if (tx?.relatedEntityType === 'SETTLEMENT' && tx?.relatedEntityId) {
      settleIds.add(String(tx.relatedEntityId));
    }
    if (!tx?.relatedEntityId || !tx?.createdAt) continue;
    const dt = new Date(tx.createdAt);
    const eid = String(tx.relatedEntityId);
    if (tx.relatedEntityType === 'EXPENSE') {
      const prev = txCreatedAtByExpId.get(eid);
      if (!prev || dt > prev) txCreatedAtByExpId.set(eid, dt);
    } else if (tx.relatedEntityType === 'LOAN_DISBURSEMENT' || tx.relatedEntityType === 'DISBURSEMENT') {
      const prev = txCreatedAtByLoanId.get(eid);
      if (!prev || dt > prev) txCreatedAtByLoanId.set(eid, dt);
    }
  }

  const prevBackdatedExpIds = new Set<string>(
    (prevExpRaw as any[])
      .filter((e) => isBackdatedExpenseDoc(e, txCreatedAtByExpId))
      .map((e) => String(e._id))
  );
  const isPrevBackdatedExpenseCashTx = (t: any): boolean =>
    t?.relatedEntityType === 'EXPENSE' &&
    (prevBackdatedExpIds.has(String(t?.relatedEntityId || '')) ||
      (Boolean(t?.transactionDate) && Boolean(t?.createdAt) && getIstDayKeyFromDate(t.transactionDate) < getIstDayKeyFromDate(t.createdAt)));

  const tagCarry = (item: any) => (summaryOnly ? item : { ...item, isCarriedOverFromPrevDay: true, carriedFromDate: prevDateKey });

  const rolledCashTxs = (prevCashTxRaw as any[])
    .filter((t) => !isTakeToCoverEntry(t) && !isPrevBackdatedExpenseCashTx(t) && t.createdAt && new Date(t.createdAt).getTime() > cutoffMs)
    .map(tagCarry);

  const rolledDisbursements = (prevDisbRaw as any[])
    .filter((d) => getDisbursementEventTime(d, txCreatedAtByLoanId) > cutoffMs)
    .map(tagCarry);

  const rolledExpenses = (prevExpRaw as any[])
    .filter((e) => !isTakeToCoverEntry(e) && !isBackdatedExpenseDoc(e, txCreatedAtByExpId) && getExpenseEventTime(e, txCreatedAtByExpId) > cutoffMs)
    .map(tagCarry);

  const rolledSettlementPayments = (prevPaymentsRaw as any[])
    .filter((p) => {
      if (!isSettlementPaymentDoc(p, settleIds)) return false;
      if (isMasterDataBackfillPayment(p)) return false;
      return new Date(p.createdAt || p.paymentDate || 0).getTime() > cutoffMs;
    })
    .map(tagCarry);

  return {
    prevDateKey,
    prevVaultClosedAt,
    rolledCashTxs,
    rolledDisbursements,
    rolledExpenses,
    rolledSettlementPayments
  };
}

const getRolloverLookbackStart = (dateKey: string): Date => {
  const fallbackStart = new Date(`${dateKey}T00:00:00.000Z`);
  fallbackStart.setUTCDate(fallbackStart.getUTCDate() - 365);
  return fallbackStart;
};

type RolloverReason = 'AFTER_VAULT_CLOSE' | 'AFTER_S2_CLOSE' | 'UNAPPROVED_HANDOVER';

const hasWorkflowDenomActivity = (denomDoc: any): boolean =>
  Boolean(denomDoc?.vaultClosedAt) ||
  Boolean(denomDoc?.isTallied) ||
  (Array.isArray(denomDoc?.staffDenominations) && denomDoc.staffDenominations.length > 0);

const hasSubmittedStaffDenomEntries = (denomDoc: any): boolean =>
  Array.isArray(denomDoc?.staffDenominations) &&
  denomDoc.staffDenominations.some(
    (sd: any) =>
      sd?.approvalStatus === 'APPROVED' ||
      Boolean(sd?.closedAt) ||
      Boolean(sd?.submittedByName) ||
      Number(sd?.total || 0) > 0
  );

const isEmptyUnclosedPastDay = (
  isPastDay: boolean,
  denomDoc: any,
  routePayments: any[]
): boolean => {
  if (!isPastDay) return false;
  if (denomDoc?.vaultClosedAt) return false;
  const hasS2Approved =
    Array.isArray(denomDoc?.staffDenominations) &&
    denomDoc.staffDenominations.some((sd: any) => Number(sd?.sessionNumber || 1) === 2 && sd?.approvalStatus === 'APPROVED');
  if (hasS2Approved) return false;
  if (hasSubmittedStaffDenomEntries(denomDoc)) return false;
  return !routePayments.some((p: any) => !isMasterDataBackfillPayment(p));
};

const isOfficeVaultClosurePayment = (
  payment: any,
  resolver: Pick<BranchStaffResolver, 'byId' | 'userRoleById'>,
  officeSets: OfficeVaultRefundSets,
  settlementIds?: Set<string>
): boolean => {
  if (!payment || payment.directToOfficeCa) return false;
  if (classifyDenomPayMethod(payment.paymentMethod) !== 'CASH') return false;
  const colRole = resolveUserRoleFromMap(payment.collectorId, resolver.userRoleById, resolver.byId);
  const explicitColSrc = String(payment.collectionSource || '').trim().toUpperCase();
  if (isSettlementPaymentDoc(payment, settlementIds)) {
    if (explicitColSrc === 'STAFF_HANDOVER') return false;
    if (explicitColSrc === 'BRANCH_VAULT' && (!colRole || colRole !== 'COLLECTION_STAFF')) return true;
    const pid = String(payment._id || payment.id || '');
    return Boolean(pid && officeSets.officeExplicitVaultPayIds.has(pid));
  }
  if (explicitColSrc === 'STAFF_HANDOVER') return false;
  if (explicitColSrc === 'BRANCH_VAULT') {
    return Boolean(!colRole || colRole !== 'COLLECTION_STAFF');
  }
  const lid = String(payment.loanId?._id || payment.loanId || '');
  if (!lid || !officeSets.officeRefundLoanSet.has(lid)) return false;
  return Boolean(colRole && colRole !== 'COLLECTION_STAFF');
};

const classifyPaymentRolloverOut = (
  payment: any,
  meta: DayCloseMeta,
  resolver: BranchStaffResolver,
  forceSession1Only = false,
  allowUnclosedCarryPassThrough = false,
  officeRefundSets?: OfficeVaultRefundSets,
  settlementIds?: Set<string>
): RolloverReason | null => {
  if (isMasterDataBackfillPayment(payment)) return null;
  if (!meta.hasRolloverTrigger && !allowUnclosedCarryPassThrough) return null;
  const recordedMs = new Date(payment.createdAt || payment.paymentDate).getTime();
  if (meta.vaultClosedAt && recordedMs > meta.vaultClosedAt.getTime()) {
    return 'AFTER_VAULT_CLOSE';
  }
  if (payment.directToOfficeCa) {
    return null;
  }
  if (officeRefundSets && isOfficeVaultClosurePayment(payment, resolver, officeRefundSets, settlementIds)) {
    return null;
  }
  if (allowUnclosedCarryPassThrough && forceSession1Only && !meta.vaultClosedAt && meta.s1ApprovedSet.size === 0 && (payment as any)?.isCarriedOverFromPrevDay) {
    return (payment as any).carryoverReason || 'UNAPPROVED_HANDOVER';
  }
  const sk = resolver.resolveStaffKey(payment.loanId, payment.groupId, payment.collectorId);
  const isKnownCollectionStaff = Boolean(sk && resolver.byNormName.has(sk));
  const isRegularBankTransfer = String(payment.paymentMethod || '').toUpperCase() === 'BANK_TRANSFER' && !payment.directToOfficeCa;
  if (!sk && !isRegularBankTransfer) return null;

  const s2ClosedAt = sk ? lookupUnambiguousStaffEntry(meta.s2ClosedAtMap.entries(), sk, (k) => meta.s2ClosedAtMap.get(k)) : undefined;
  if (!forceSession1Only && s2ClosedAt && recordedMs > s2ClosedAt.getTime()) {
    return 'AFTER_S2_CLOSE';
  }
  if ((meta.vaultClosedAt || allowUnclosedCarryPassThrough) && (isKnownCollectionStaff || isRegularBankTransfer)) {
    if (!sk) return 'UNAPPROVED_HANDOVER';
    if (forceSession1Only) {
      if (!isStaffKeyInSet(meta.s1ApprovedSet, sk)) return 'UNAPPROVED_HANDOVER';
    } else {
      const s1ClosedAt = lookupUnambiguousStaffEntry(meta.s1ClosedAtMap.entries(), sk, (k) => meta.s1ClosedAtMap.get(k));
      const belongsToS2 = Boolean(s1ClosedAt && recordedMs > s1ClosedAt.getTime());
      const approved = belongsToS2
        ? isStaffKeyInSet(meta.s2ApprovedSet, sk)
        : isStaffKeyInSet(meta.s1ApprovedSet, sk);
      if (!approved) return 'UNAPPROVED_HANDOVER';
    }
  }
  return null;
};

async function getRolledInPaymentsForDate(
  branchId: any,
  dateKey: string,
  summaryOnly = false,
  preloadedResolver?: BranchStaffResolver
): Promise<any[]> {
  if (!branchId) return [];
  const todayDateKey = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
  const maxLookbackDays = 365;
  const lookbackStart = getRolloverLookbackStart(dateKey);
  const lookbackStartKey = lookbackStart.toISOString().split('T')[0];
  const lookbackEnd = new Date(`${getPreviousDateKey(dateKey)}T23:59:59.999Z`);
  const workflowFloorStart = new Date(`${ROLLOVER_ENGINE_START_DATE}T00:00:00.000Z`);

  const [priorDenoms, earliestWorkflowDoc] = await Promise.all([
    Denomination.find({
      branchId,
      date: { $gte: lookbackStart, $lte: lookbackEnd }
    })
      .select('date vaultClosedAt isTallied staffDenominations')
      .lean(),
    Denomination.findOne({
      branchId,
      date: { $gte: workflowFloorStart, $lte: lookbackEnd },
      $or: [
        { vaultClosedAt: { $ne: null } },
        { isTallied: true },
        { 'staffDenominations.0': { $exists: true } }
      ]
    })
      .sort({ date: 1 })
      .select('date')
      .lean()
  ]);
  const earliestWorkflowDateKey = (earliestWorkflowDoc as any)?.date
    ? new Date((earliestWorkflowDoc as any).date).toISOString().split('T')[0]
    : null;

  const denomByKey = new Map<string, any>();
  for (const d of priorDenoms as any[]) {
    if (!d?.date) continue;
    denomByKey.set(new Date(d.date).toISOString().split('T')[0], d);
  }

  const rawChain: Array<{ dateKey: string; doc: any; hasTrigger: boolean; hasAutoRoll: boolean }> = [];
  let cursor = getPreviousDateKey(dateKey);

  for (let i = 0; i < maxLookbackDays; i++) {
    if (cursor < lookbackStartKey) break;
    const dDoc = denomByKey.get(cursor) || null;
    const rawMeta = dDoc ? parseDayCloseMeta(dDoc) : null;
    const hasTrigger = Boolean(rawMeta?.hasRolloverTrigger);
    const hasAutoRoll = cursor < todayDateKey && Boolean(earliestWorkflowDateKey) && cursor >= earliestWorkflowDateKey!;
    if (hasTrigger) {
      rawChain.unshift({ dateKey: cursor, doc: dDoc, hasTrigger: true, hasAutoRoll });
    } else if (cursor < todayDateKey) {
      // Past unclosed/unapproved days carry unapproved handovers forward automatically after midnight
      rawChain.unshift({ dateKey: cursor, doc: dDoc, hasTrigger: false, hasAutoRoll });
    } else {
      break;
    }
    cursor = getPreviousDateKey(cursor);
  }

  const firstTriggerIdx = rawChain.findIndex((item) => item.hasTrigger || item.hasAutoRoll);
  if (firstTriggerIdx === -1) return [];
  const chain = rawChain.slice(firstTriggerIdx);

  const activeSteps = chain.filter((s) => s.hasTrigger || s.hasAutoRoll);
  if (activeSteps.length === 0) return [];

  const minStart = new Date(`${chain[0].dateKey}T00:00:00.000Z`);
  const maxEnd = new Date(`${chain[chain.length - 1].dateKey}T23:59:59.999Z`);

  const [resolver, allSettleTxs, allRawPayments] = await Promise.all([
    preloadedResolver ? Promise.resolve(preloadedResolver) : buildBranchStaffResolver(branchId),
    CashTransaction.find({
      branchId,
      transactionDate: { $gte: minStart, $lte: maxEnd },
      relatedEntityType: 'SETTLEMENT'
    })
      .select('type category accountType createdById savingsReturnSource relatedEntityType relatedEntityId transactionDate')
      .lean(),
    summaryOnly
      ? Payment.find({ branchId, paymentDate: { $gte: minStart, $lte: maxEnd }, isReversed: false })
          .select('amount paymentMethod remarks referenceNo receiptNumber directToOfficeCa collectionSource currentAccountId createdAt paymentDate collectorId loanId groupId')
          .lean()
      : Payment.find({ branchId, paymentDate: { $gte: minStart, $lte: maxEnd }, isReversed: false })
          .populate('customerId', 'name phone')
          .populate('groupId', 'name groupCode collectionDay staffId staffName')
          .populate('loanId', 'loanNumber status assignedStaffName assignedStaffId')
          .sort({ createdAt: -1 })
          .lean()
  ]);

  if (summaryOnly && allRawPayments.length > 0) {
    const loanIdSet = new Set<string>();
    const grpIdSet = new Set<string>();
    for (const p of allRawPayments as any[]) {
      if (p.loanId && typeof p.loanId !== 'object') loanIdSet.add(String(p.loanId));
      if (p.groupId && typeof p.groupId !== 'object') grpIdSet.add(String(p.groupId));
    }
    const [loanMetaList, grpMetaList] = await Promise.all([
      loanIdSet.size > 0
        ? Loan.find({ _id: { $in: Array.from(loanIdSet) } }).select('assignedStaffId assignedStaffName').lean()
        : Promise.resolve([]),
      grpIdSet.size > 0
        ? Group.find({ _id: { $in: Array.from(grpIdSet) } }).select('staffId staffName').lean()
        : Promise.resolve([])
    ]);
    const loanMetaMap = new Map<string, any>((loanMetaList as any[]).map((l) => [String(l._id), l]));
    const grpMetaMap = new Map<string, any>((grpMetaList as any[]).map((g) => [String(g._id), g]));
    for (const p of allRawPayments as any[]) {
      if (p.loanId && typeof p.loanId !== 'object') p.loanId = loanMetaMap.get(String(p.loanId)) || p.loanId;
      if (p.groupId && typeof p.groupId !== 'object') p.groupId = grpMetaMap.get(String(p.groupId)) || p.groupId;
    }
  }

  const settleIdsByDay = new Map<string, Set<string>>();
  const settleTxsByDay = new Map<string, any[]>();
  for (const t of allSettleTxs as any[]) {
    if (!t?.transactionDate || !t?.relatedEntityId) continue;
    const dk = new Date(t.transactionDate).toISOString().split('T')[0];
    let set = settleIdsByDay.get(dk);
    if (!set) {
      set = new Set<string>();
      settleIdsByDay.set(dk, set);
    }
    set.add(String(t.relatedEntityId));
    let txArr = settleTxsByDay.get(dk);
    if (!txArr) {
      txArr = [];
      settleTxsByDay.set(dk, txArr);
    }
    txArr.push(t);
  }

  const paymentsByDay = new Map<string, any[]>();
  for (const p of allRawPayments as any[]) {
    if (!p?.paymentDate) continue;
    const dk = new Date(p.paymentDate).toISOString().split('T')[0];
    let arr = paymentsByDay.get(dk);
    if (!arr) {
      arr = [];
      paymentsByDay.set(dk, arr);
    }
    arr.push(p);
  }

  let carry: any[] = [];

  for (const step of chain) {
    if (carry.length === 0 && !step.hasTrigger && !step.hasAutoRoll) continue;
    const stepMeta = parseDayCloseMeta(step.doc, resolver);
    const stepIsPastDay = step.dateKey < todayDateKey;
    const stepSettleIds = settleIdsByDay.get(step.dateKey);
    const stepOfficeRefunds = buildOfficeVaultRefundLoanSets(settleTxsByDay.get(step.dateKey) || [], resolver);
    const stepRawPayments = paymentsByDay.get(step.dateKey) || [];
    const stepRoutePayments = stepRawPayments.filter((p) => !isSettlementPaymentDoc(p, stepSettleIds));
    const stepPassThrough = step.hasAutoRoll || isEmptyUnclosedPastDay(stepIsPastDay, step.doc, stepRoutePayments);

    const nextCarry: any[] = [];
    for (const cp of carry) {
      if (classifyPaymentRolloverOut(cp, stepMeta, resolver, true, stepPassThrough) !== null) {
        nextCarry.push(cp);
      }
    }

    if (step.hasTrigger || step.hasAutoRoll) {
      for (const p of stepRoutePayments) {
        const reason = classifyPaymentRolloverOut(p, stepMeta, resolver, false, step.hasAutoRoll, stepOfficeRefunds, stepSettleIds);
        if (reason) {
          nextCarry.push({
            ...p,
            isCarriedOverFromPrevDay: true,
            carriedFromDate: step.dateKey,
            carryoverReason: reason
          });
        }
      }
    }

    carry = nextCarry;
  }

  return carry;
}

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
  summaryOnly = false,
  maxCreatedAt?: Date,
  options?: { ignoreVaultFreeze?: boolean; overrideVaultClosedAt?: Date | null }
) => {
  const startOfDay = new Date(`${dateKey}T00:00:00.000Z`);
  const endOfDay = new Date(`${dateKey}T23:59:59.999Z`);
  const applyFullVaultFreeze = dateKey >= FULL_VAULT_FREEZE_START_DATE;

  const loanQuery: any = {
    branchId,
    excludeFromCashbook: { $ne: true },
    status: { $in: ['ACTIVE', 'DISBURSED', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD', 'CLOSED', 'SETTLED', 'BAD_DEBT'] },
    disbursedDate: { $gte: startOfDay, $lte: endOfDay }
  };

  const prevDateKey = getPreviousDateKey(dateKey);
  const lookbackStart = getRolloverLookbackStart(dateKey);
  const needTimestamps = Boolean(maxCreatedAt || applyFullVaultFreeze);

  const [rawCashTxList, rawPayments, rawDisbursements, rawExpenses, todayDenomDoc, hasPriorRolloverTriggerDoc, earliestWorkflowDoc, rolledInVault] = await Promise.all([
    summaryOnly
      ? CashTransaction.find({ branchId, transactionDate: { $gte: startOfDay, $lte: endOfDay } })
          .select(needTimestamps ? 'type category accountType createdById savingsReturnSource relatedEntityType relatedEntityId amount description createdAt transactionDate' : 'type category accountType createdById savingsReturnSource relatedEntityType relatedEntityId amount description')
          .lean()
      : CashTransaction.find({ branchId, transactionDate: { $gte: startOfDay, $lte: endOfDay } })
          .sort({ createdAt: 1 })
          .lean(),
    summaryOnly
      ? Payment.find({ branchId, paymentDate: { $gte: startOfDay, $lte: endOfDay }, isReversed: false })
          .select('amount paymentMethod remarks referenceNo receiptNumber directToOfficeCa collectionSource currentAccountId createdAt paymentDate collectorId loanId groupId')
          .lean()
      : Payment.find({ branchId, paymentDate: { $gte: startOfDay, $lte: endOfDay }, isReversed: false })
          .populate('customerId', 'name phone')
          .populate('groupId', 'name groupCode collectionDay staffId staffName')
          .populate('loanId', 'loanNumber status assignedStaffName assignedStaffId')
          .sort({ createdAt: -1 })
          .lean(),
    summaryOnly
      ? Loan.find(loanQuery).select(needTimestamps ? 'principal docCharges disbursedDate createdAt' : 'principal docCharges').lean()
      : Loan.find(loanQuery)
          .populate('customerId', 'name phone')
          .populate('groupId', 'name groupCode staffId staffName')
          .sort({ createdAt: -1 })
          .lean(),
    summaryOnly
      ? Expense.find({ branchId, expenseDate: { $gte: startOfDay, $lte: endOfDay }, status: 'APPROVED' })
          .select(needTimestamps ? 'amount category description updatedAt createdAt expenseDate isBackdatedRequest' : 'amount category description isBackdatedRequest')
          .lean()
      : Expense.find({ branchId, expenseDate: { $gte: startOfDay, $lte: endOfDay }, status: 'APPROVED' })
          .sort({ createdAt: -1 })
          .lean(),
    Denomination.findOne({ branchId, date: { $gte: startOfDay, $lte: endOfDay } })
      .select('vaultClosedAt isTallied staffDenominations')
      .lean(),
    Denomination.findOne({
      branchId,
      date: { $gte: lookbackStart, $lt: startOfDay },
      $or: [
        { vaultClosedAt: { $ne: null } },
        { isTallied: true },
        { 'staffDenominations.0': { $exists: true } }
      ]
    })
      .select('_id')
      .lean(),
    dateKey >= ROLLOVER_ENGINE_START_DATE
      ? Denomination.findOne({
          branchId,
          date: { $gte: new Date(`${ROLLOVER_ENGINE_START_DATE}T00:00:00.000Z`), $lte: endOfDay },
          $or: [
            { vaultClosedAt: { $ne: null } },
            { isTallied: true },
            { 'staffDenominations.0': { $exists: true } }
          ]
        })
          .select('_id')
          .lean()
      : Promise.resolve(null),
    prevDateKey >= FULL_VAULT_FREEZE_START_DATE
      ? getRolledInVaultTransactionsForDate(branchId, dateKey, summaryOnly)
      : Promise.resolve({ prevDateKey, prevVaultClosedAt: null, rolledCashTxs: [], rolledDisbursements: [], rolledExpenses: [], rolledSettlementPayments: [] })
  ]);

  const txCreatedAtByLoanId = new Map<string, Date>();
  const txCreatedAtByExpId = new Map<string, Date>();
  if (needTimestamps) {
    for (const tx of rawCashTxList as any[]) {
      if (!tx?.relatedEntityId || !tx?.createdAt) continue;
      const dt = new Date(tx.createdAt);
      const eid = String(tx.relatedEntityId);
      if (tx.relatedEntityType === 'EXPENSE') {
        const prev = txCreatedAtByExpId.get(eid);
        if (!prev || dt > prev) txCreatedAtByExpId.set(eid, dt);
      } else if (tx.relatedEntityType === 'LOAN_DISBURSEMENT' || tx.relatedEntityType === 'DISBURSEMENT') {
        const prev = txCreatedAtByLoanId.get(eid);
        if (!prev || dt > prev) txCreatedAtByLoanId.set(eid, dt);
      }
    }
  }

  const effectiveVaultClosedAtVal = options?.ignoreVaultFreeze
    ? null
    : (options?.overrideVaultClosedAt ?? (todayDenomDoc?.vaultClosedAt ? new Date(todayDenomDoc.vaultClosedAt) : null));
  const dayVaultClosedAt = (applyFullVaultFreeze && effectiveVaultClosedAtVal)
    ? new Date(effectiveVaultClosedAtVal)
    : null;
  let effectiveVaultCutoffMs: number | null = maxCreatedAt ? maxCreatedAt.getTime() : null;
  if (dayVaultClosedAt) {
    const vcMs = dayVaultClosedAt.getTime();
    effectiveVaultCutoffMs = effectiveVaultCutoffMs !== null ? Math.min(effectiveVaultCutoffMs, vcMs) : vcMs;
  }

  const filterAsOf = <T extends { createdAt?: Date | string }>(arr: T[], getTime?: (item: T) => number | Date | string | undefined): T[] => {
    if (effectiveVaultCutoffMs === null) return arr;
    const cutoffMs = effectiveVaultCutoffMs;
    return arr.filter((item) => {
      const ts = getTime ? getTime(item) : item.createdAt;
      if (ts === undefined || ts === null) return true;
      const ms = typeof ts === 'number' ? ts : new Date(ts).getTime();
      return !Number.isFinite(ms) || ms <= cutoffMs;
    });
  };

  const backdatedExpIds = new Set<string>(
    (rawExpenses as any[])
      .filter((e) => isBackdatedExpenseDoc(e, txCreatedAtByExpId))
      .map((e) => String(e._id))
  );
  const isDirectBackdatedExpenseTx = (t: any): boolean =>
    !maxCreatedAt &&
    t?.relatedEntityType === 'EXPENSE' &&
    (backdatedExpIds.has(String(t?.relatedEntityId || '')) ||
      (Boolean(t?.transactionDate) && Boolean(t?.createdAt) && getIstDayKeyFromDate(t.transactionDate) < getIstDayKeyFromDate(t.createdAt)));

  const filterRawAsOf = <T extends { createdAt?: Date | string }>(
    arr: T[],
    getTime?: (item: T) => number | Date | string | undefined,
    alwaysInclude?: (item: T) => boolean
  ): T[] => {
    if (effectiveVaultCutoffMs === null) return arr;
    const cutoffMs = effectiveVaultCutoffMs;
    return arr.filter((item) => {
      if (alwaysInclude && alwaysInclude(item)) return true;
      const ts = getTime ? getTime(item) : item.createdAt;
      if (ts === undefined || ts === null) return true;
      const ms = typeof ts === 'number' ? ts : new Date(ts).getTime();
      return !Number.isFinite(ms) || ms <= cutoffMs;
    });
  };

  const effectiveDenomForMeta = options?.overrideVaultClosedAt
    ? { ...(todayDenomDoc || {}), vaultClosedAt: options.overrideVaultClosedAt }
    : todayDenomDoc;
  const todayRawMeta = parseDayCloseMeta(effectiveDenomForMeta);
  const cashTxList = [
    ...filterAsOf(rolledInVault.rolledCashTxs as any[]),
    ...filterRawAsOf(rawCashTxList as any[], undefined, isDirectBackdatedExpenseTx)
  ];
  const payments = maxCreatedAt
    ? filterAsOf(rawPayments as any[])
    : (dayVaultClosedAt
        ? (rawPayments as any[]).filter((p: any) => isMasterDataBackfillPayment(p) || new Date(p.createdAt || p.paymentDate || 0).getTime() <= dayVaultClosedAt.getTime())
        : (rawPayments as any[]));
  const disbursements = [
    ...filterAsOf(rolledInVault.rolledDisbursements as any[]),
    ...filterAsOf(rawDisbursements as any[], (d: any) => getDisbursementEventTime(d, txCreatedAtByLoanId))
  ];
  const expenses = [
    ...filterAsOf(rolledInVault.rolledExpenses as any[]),
    ...filterRawAsOf(
      rawExpenses as any[],
      (e: any) => getExpenseEventTime(e, txCreatedAtByExpId),
      (e: any) => !maxCreatedAt && isBackdatedExpenseDoc(e, txCreatedAtByExpId)
    )
  ];

  // Resolve collector / staff names from Primary DB User collection (fixes tenant DB populate nulling primary user IDs)
  if (!summaryOnly && (payments.length > 0 || disbursements.length > 0)) {
    const userIdSet = new Set<string>();
    const addUid = (val: any) => {
      const s = val ? String((val as any)._id || val).trim() : '';
      if (/^[0-9a-fA-F]{24}$/.test(s)) userIdSet.add(s);
    };
    for (const p of payments as any[]) {
      addUid(p.collectorId);
      addUid(p.loanId?.assignedStaffId);
      addUid(p.groupId?.staffId);
    }
    for (const d of disbursements as any[]) {
      addUid(d.assignedStaffId);
      addUid(d.groupId?.staffId);
    }
    const userNameMap = new Map<string, string>();
    if (userIdSet.size > 0) {
      const usersList = await User.find({ _id: { $in: Array.from(userIdSet) } }).select('name').lean();
      for (const u of usersList as any[]) {
        if (u?._id && u?.name) userNameMap.set(String(u._id), u.name);
      }
    }
    for (const p of payments as any[]) {
      const cidStr = p.collectorId ? String((p.collectorId as any)._id || p.collectorId) : '';
      const loanStaffIdStr = p.loanId?.assignedStaffId ? String(p.loanId.assignedStaffId) : '';
      const groupStaffIdStr = p.groupId?.staffId ? String(p.groupId.staffId) : '';
      const resolvedName =
        (cidStr && userNameMap.get(cidStr)) ||
        (loanStaffIdStr && userNameMap.get(loanStaffIdStr)) ||
        (groupStaffIdStr && userNameMap.get(groupStaffIdStr)) ||
        p.loanId?.assignedStaffName ||
        p.groupId?.staffName ||
        '';
      if (resolvedName) {
        p.collectorId = cidStr ? { _id: cidStr, name: resolvedName } : { name: resolvedName };
        p.collectorName = resolvedName;
      }
    }
    for (const d of disbursements as any[]) {
      const sidStr = d.assignedStaffId ? String((d.assignedStaffId as any)._id || d.assignedStaffId) : '';
      const groupStaffIdStr = d.groupId?.staffId ? String(d.groupId.staffId) : '';
      const resolvedName =
        (sidStr && userNameMap.get(sidStr)) ||
        d.assignedStaffName ||
        (groupStaffIdStr && userNameMap.get(groupStaffIdStr)) ||
        d.groupId?.staffName ||
        '';
      if (resolvedName) {
        d.assignedStaffId = sidStr ? { _id: sidStr, name: resolvedName } : { name: resolvedName };
      }
    }
  }

  const cashSettlementPaymentIds = new Set(
    cashTxList
      .filter((t) => t.relatedEntityType === 'SETTLEMENT' && t.relatedEntityId)
      .map((t) => String(t.relatedEntityId))
  );
  const isSettlement = (p: any) => isSettlementPaymentDoc(p, cashSettlementPaymentIds);

  const rawRoutePayments = payments.filter(p => !isSettlement(p));
  const settlementPayments = [
    ...rolledInVault.rolledSettlementPayments,
    ...payments.filter(p => isSettlement(p))
  ];

  const todayDateKey = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
  const isPastDay = dateKey < todayDateKey;
  const hasPriorRolloverTrigger = Boolean(hasPriorRolloverTriggerDoc);
  const autoRollUnapprovedPastDay =
    isPastDay &&
    dateKey >= ROLLOVER_ENGINE_START_DATE &&
    (Boolean(earliestWorkflowDoc) || hasWorkflowDenomActivity(todayDenomDoc));

  let settledTodayRoutePayments: any[] = rawRoutePayments;
  let carriedInPayments: any[] = [];

  if (todayRawMeta.hasRolloverTrigger || hasPriorRolloverTrigger || autoRollUnapprovedPastDay) {
    const staffResolver = await buildBranchStaffResolver(branchId);
    const todayMeta = parseDayCloseMeta(effectiveDenomForMeta, staffResolver);

    if (summaryOnly && rawRoutePayments.length > 0 && (todayMeta.hasRolloverTrigger || autoRollUnapprovedPastDay)) {
      const loanIdSet = new Set<string>();
      const grpIdSet = new Set<string>();
      for (const p of rawRoutePayments as any[]) {
        if (p.loanId && typeof p.loanId !== 'object') loanIdSet.add(String(p.loanId));
        if (p.groupId && typeof p.groupId !== 'object') grpIdSet.add(String(p.groupId));
      }
      const [loanMetaList, grpMetaList] = await Promise.all([
        loanIdSet.size > 0 ? Loan.find({ _id: { $in: Array.from(loanIdSet) } }).select('assignedStaffId assignedStaffName').lean() : Promise.resolve([]),
        grpIdSet.size > 0 ? Group.find({ _id: { $in: Array.from(grpIdSet) } }).select('staffId staffName').lean() : Promise.resolve([])
      ]);
      const loanMetaMap = new Map<string, any>((loanMetaList as any[]).map(l => [String(l._id), l]));
      const grpMetaMap = new Map<string, any>((grpMetaList as any[]).map(g => [String(g._id), g]));
      for (const p of rawRoutePayments as any[]) {
        if (p.loanId && typeof p.loanId !== 'object') p.loanId = loanMetaMap.get(String(p.loanId)) || p.loanId;
        if (p.groupId && typeof p.groupId !== 'object') p.groupId = grpMetaMap.get(String(p.groupId)) || p.groupId;
      }
    }

    if ((todayMeta.hasRolloverTrigger || autoRollUnapprovedPastDay) && !options?.ignoreVaultFreeze) {
      const todayOfficeRefunds = buildOfficeVaultRefundLoanSets(cashTxList, staffResolver);
      settledTodayRoutePayments = rawRoutePayments.filter(
        (p: any) => classifyPaymentRolloverOut(p, todayMeta, staffResolver, false, autoRollUnapprovedPastDay, todayOfficeRefunds, cashSettlementPaymentIds) === null
      );
    }

    if (hasPriorRolloverTrigger || autoRollUnapprovedPastDay) {
      const canPassThroughEmptyPastDay = isEmptyUnclosedPastDay(isPastDay, todayDenomDoc, rawRoutePayments);
      const rollOutCarried = autoRollUnapprovedPastDay || canPassThroughEmptyPastDay;
      const rawCarried = await getRolledInPaymentsForDate(branchId, dateKey, summaryOnly, staffResolver);
      carriedInPayments = (!options?.ignoreVaultFreeze && (todayMeta.hasRolloverTrigger || rollOutCarried))
        ? rawCarried.filter((cp: any) => classifyPaymentRolloverOut(cp, todayMeta, staffResolver, true, rollOutCarried) === null)
        : rawCarried;

      if (!summaryOnly && carriedInPayments.length > 0) {
        const carryUids = new Set<string>();
        const addUid = (val: any) => {
          const s = val ? String((val as any)._id || val).trim() : '';
          if (/^[0-9a-fA-F]{24}$/.test(s)) carryUids.add(s);
        };
        for (const p of carriedInPayments) {
          addUid(p.collectorId);
          addUid(p.loanId?.assignedStaffId);
          addUid(p.groupId?.staffId);
        }
        const carryUserNames = new Map<string, string>(staffResolver.userNameMap);
        const missingUids = Array.from(carryUids).filter(id => !carryUserNames.has(id));
        if (missingUids.length > 0) {
          const uRows = await User.find({ _id: { $in: missingUids } }).select('name').lean();
          for (const u of uRows as any[]) {
            if (u?._id && u?.name) carryUserNames.set(String(u._id), u.name);
          }
        }
        for (const p of carriedInPayments) {
          const cidStr = p.collectorId ? String((p.collectorId as any)._id || p.collectorId) : '';
          const loanStaffIdStr = p.loanId?.assignedStaffId ? String(p.loanId.assignedStaffId) : '';
          const groupStaffIdStr = p.groupId?.staffId ? String(p.groupId.staffId) : '';
          const resolvedName =
            (cidStr && carryUserNames.get(cidStr)) ||
            (loanStaffIdStr && carryUserNames.get(loanStaffIdStr)) ||
            (groupStaffIdStr && carryUserNames.get(groupStaffIdStr)) ||
            p.loanId?.assignedStaffName ||
            p.groupId?.staffName ||
            '';
          if (resolvedName) {
            p.collectorId = cidStr ? { _id: cidStr, name: resolvedName } : { name: resolvedName };
            p.collectorName = resolvedName;
          }
        }
      }
    }
  }

  const ledgerWeekday = IST_WEEKDAY_NAMES[new Date(`${dateKey}T12:00:00.000Z`).getUTCDay()] || '';
  const enrichPaymentMeta = (p: any, isCarried: boolean) => {
    if (summaryOnly) return p;
    const dt = p.createdAt ? new Date(p.createdAt) : (p.paymentDate ? new Date(p.paymentDate) : null);
    const istDt = dt && !isNaN(dt.getTime()) ? new Date(dt.getTime() + 5.5 * 3600 * 1000) : null;
    const collectedWeekday = istDt ? IST_WEEKDAY_NAMES[istDt.getUTCDay()] : '';
    const groupDay = String((p.groupId as any)?.collectionDay || '').toUpperCase().trim();
    const referenceDay = isCarried ? collectedWeekday : ledgerWeekday;
    const isOffRoute = Boolean(groupDay && groupDay !== 'MONTHLY' && referenceDay && groupDay !== referenceDay);
    return {
      ...p,
      collectedAt: p.createdAt || p.paymentDate,
      collectedWeekday,
      isOffRoute,
      isCarriedOverFromPrevDay: isCarried,
      carriedFromDate: isCarried ? (p.carriedFromDate || prevDateKey) : null,
      carryoverReason: isCarried ? (p.carryoverReason || null) : null
    };
  };

  const finalTodayRoutePayments = settledTodayRoutePayments.map(p => enrichPaymentMeta(p, false));
  const finalCarriedRoutePayments = carriedInPayments.map(p => enrichPaymentMeta(p, true));
  const routePayments = [...finalCarriedRoutePayments, ...finalTodayRoutePayments];
  const finalPayments = [...routePayments, ...settlementPayments.map(p => enrichPaymentMeta(p, false))];
  if (!summaryOnly) {
    finalPayments.sort((a: any, b: any) => new Date(b.createdAt || b.paymentDate || 0).getTime() - new Date(a.createdAt || a.paymentDate || 0).getTime());
  }

  const todayCollectionsTotal = finalTodayRoutePayments.reduce((sum, p) => sum + (p.amount || 0), 0);
  const carriedCollectionsTotal = finalCarriedRoutePayments.reduce((sum, p) => sum + (p.amount || 0), 0);
  const directOfficeCaPayments = routePayments.filter((p: any) => Boolean(p.directToOfficeCa));
  const directOfficeCaAmount = directOfficeCaPayments.reduce((sum: number, p: any) => sum + (p.amount || 0), 0);
  const collectionsTotal = todayCollectionsTotal + carriedCollectionsTotal;

  const credits: any[] = [];
  const debits: any[] = [];

  if (collectionsTotal > 0 || routePayments.length > 0) {
    credits.push({
      particulars: 'COLLECTION AMOUNT RECEIVED',
      category: 'ROUTE_COLLECTION',
      entityType: 'COLLECTION',
      amount: collectionsTotal,
      details: summaryOnly ? '' : `${routePayments.length} Route Collections Received`,
      todayCollectionsCount: finalTodayRoutePayments.length,
      todayCollectionsAmount: todayCollectionsTotal,
      carriedOverFromPrevDayCount: finalCarriedRoutePayments.length,
      carriedOverFromPrevDayAmount: carriedCollectionsTotal,
      directOfficeCaCount: directOfficeCaPayments.length,
      directOfficeCaAmount
    });
  }

  // Map loaded expense IDs to prevent duplicate additions
  const loadedExpenseIds = new Set(expenses.map(e => String(e._id)));

  // Add Document Charges received for disbursed loans (Credit / Inflow)
  if (disbursements.length > 0) {
    disbursements.forEach(d => {
      if (d.docCharges && d.docCharges > 0) {
        const groupName = (d.groupId as any)?.name ? `${(d.groupId as any).name.toUpperCase()}` : 'GROUP';
        const carryNote = d.isCarriedOverFromPrevDay && d.carriedFromDate ? ` [Carried from ${d.carriedFromDate}]` : '';
        credits.push({
          particulars: `${groupName} DOCUMENT CHARGE RECEIVED`,
          category: 'DOC_CHARGES',
          entityType: 'DOC_CHARGES',
          amount: d.docCharges,
          details: summaryOnly ? '' : `Document charge for loan ${formatShortLoanNumber(d.loanNumber)} (${(d.customerId as any)?.name || 'Customer'})${carryNote}`
        });
      }
    });
  }

  // Add Expenses from Expense collection (Negative amounts are Inflows / Recoveries, Positive amounts are Outflows)
  expenses.forEach(e => {
    if (isTakeToCoverEntry(e)) return;
    const carryNote = e.isCarriedOverFromPrevDay && e.carriedFromDate ? ` [Carried from ${e.carriedFromDate}]` : '';
    if (e.amount < 0) {
      credits.push({
        particulars: `RECOVERY / INCOMING: ${e.category || 'EXPENSE'}`,
        category: e.category,
        entityType: 'EXPENSE',
        amount: Math.abs(e.amount),
        details: `${e.description || ''}${carryNote}`,
        vNo: e.billRef
      });
    } else {
      debits.push({
        particulars: e.category || 'EXPENSE',
        category: e.category,
        entityType: 'EXPENSE',
        amount: e.amount,
        details: `${e.description || ''}${carryNote}`,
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
      if (code && !name.includes(code)) return `${name} (${code})`;
      return name || `Group ${code}`;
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
    const carryNote = t.isCarriedOverFromPrevDay && t.carriedFromDate ? ` [Carried from ${t.carriedFromDate}]` : '';
    return {
      particulars,
      category: t.category,
      entityType: t.relatedEntityType || 'CASH_TX',
      amount: t.amount,
      details: `${desc || cat}${carryNote}`,
      vNo: t.vNo
    };
  };

  // Add other credits from cash transactions (deduplicating collections, doc charges, and linked expenses)
  const allRoutePayIds = new Set([
    ...rawRoutePayments.map((p: any) => String(p._id)),
    ...finalCarriedRoutePayments.map((p: any) => String(p._id))
  ]);
  const allRoutePayRcpts = new Set([
    ...rawRoutePayments.map((p: any) => String(p.receiptNumber || '').toUpperCase()).filter(Boolean),
    ...finalCarriedRoutePayments.map((p: any) => String(p.receiptNumber || '').toUpperCase()).filter(Boolean)
  ]);
  cashTxList.filter(t => t.type === 'CREDIT' && !isTakeToCoverEntry(t)).forEach(t => {
    const cat = (t.category || '').toUpperCase();
    const isDocCharge = cat.includes('DOCUMENT CHARGE') || cat.includes('DOC_CHARGE');
    const isMatchedPayTx =
      (t.relatedEntityId && allRoutePayIds.has(String(t.relatedEntityId))) ||
      (t.vNo && allRoutePayRcpts.has(String(t.vNo).toUpperCase()));
    const isCollection = isMatchedPayTx || (t.relatedEntityType === 'COLLECTION' && !isDocCharge);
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
      const carryNote = d.isCarriedOverFromPrevDay && d.carriedFromDate ? ` [Carried from ${d.carriedFromDate}]` : '';
      debits.push({
        particulars: `${groupName} LOAN PAID`,
        category: 'LOAN_DISBURSEMENT',
        entityType: 'LOAN_DISBURSEMENT',
        amount: d.principal,
        details: summaryOnly ? '' : `Account ${formatShortLoanNumber(d.loanNumber)} Disbursed (${(d.customerId as any)?.name || 'Customer'})${carryNote}`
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
    payments: summaryOnly ? undefined : finalPayments,
    disbursements: summaryOnly ? undefined : disbursements,
    expenses: summaryOnly ? undefined : expenses.filter(e => !isTakeToCoverEntry(e))
  };
};

/** Returns route collections carried into `dateKey` from prior days (`>= FULL_VAULT_FREEZE_START_DATE`), matching Cashbook rollover rules including multi-day holiday pass-throughs. */
export const getCarriedInRouteCollectionTotal = async (
  branchId: any,
  dateKey: string,
  cutoffAt?: Date | null
): Promise<number> => {
  if (!branchId || dateKey < FULL_VAULT_FREEZE_START_DATE) return 0;
  const prevKey = getPreviousDateKey(dateKey);
  if (prevKey < FULL_VAULT_FREEZE_START_DATE) return 0;
  const tx = await computeSingleDayTransactions(branchId, dateKey, undefined, true, cutoffAt || undefined);
  const rcCredit = (tx.credits || []).find((c: any) => c.category === 'ROUTE_COLLECTION');
  return Number(rcCredit?.carriedOverFromPrevDayAmount || 0);
};

// In-memory TTL cache + MongoDB persistent snapshot invalidation
const DAILY_CLOSING_CACHE_TTL_MS = 5 * 60 * 1000;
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

const ledgerInvalidationListeners = new Set<(branchId?: any, cutoffKey?: string, slices?: any[]) => void>();

export const onLedgerCacheInvalidate = (listener: (branchId?: any, cutoffKey?: string, slices?: any[]) => void) => {
  ledgerInvalidationListeners.add(listener);
};

const resolveMinCutoffDateKey = (fromDate?: Date | string | null): string | undefined => {
  if (!fromDate) return undefined;
  if (typeof fromDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(fromDate.trim())) {
    return fromDate.trim();
  }
  const d = new Date(fromDate);
  if (isNaN(d.getTime())) return undefined;
  return new Date(d.getTime() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
};

const ledgerVersionByBranch = new Map<string, number>();
let globalLedgerVersion = 0;

export const invalidateLedgerCache = async (
  branchId?: any,
  fromDate?: Date | string | null,
  slices?: any[]
): Promise<void> => {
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
    pendingDelete = Promise.all(
      getAllTenantTargets().map((t) => withTenant(t.key, () => DailyLedgerSnapshot.deleteMany(snapQuery)))
    ).catch(() => {});
    globalLedgerVersion++;
  }

  await pendingDelete;

  for (const listener of ledgerInvalidationListeners) {
    try {
      listener(branchId, cutoffKey, slices);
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

  const denomFilter = anchorDateKey
    ? { date: { $gte: new Date(`${anchorDateKey}T00:00:00.000Z`), $lte: endOfPrev } }
    : { date: { $lte: endOfPrev } };

  const [txDates, payDates, loanDates, expDates, closedDenomDates] = await Promise.all([
    CashTransaction.find({ branchId, ...dateFilter('transactionDate') }).select('transactionDate').lean(),
    Payment.find({ branchId, isReversed: false, ...dateFilter('paymentDate') }).select('paymentDate').lean(),
    Loan.find({
      branchId,
      excludeFromCashbook: { $ne: true },
      status: { $in: ['ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD', 'CLOSED', 'SETTLED', 'BAD_DEBT'] },
      ...dateFilter('disbursedDate')
    }).select('disbursedDate').lean(),
    Expense.find({ branchId, status: 'APPROVED', ...dateFilter('expenseDate') }).select('expenseDate').lean(),
    Denomination.find({
      branchId,
      ...denomFilter,
      $or: [
        { vaultClosedAt: { $ne: null } },
        { isTallied: true },
        { 'staffDenominations.0': { $exists: true } }
      ]
    }).select('date').lean()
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
  for (const x of closedDenomDates) {
    const k = toUtcKey((x as any).date);
    if (k) {
      let curK = k;
      for (let stepOffset = 0; stepOffset <= 30; stepOffset++) {
        if (curK > upToDateKey) break;
        if (!minKey || curK >= minKey) dateSet.add(curK);
        curK = getNextDateKey(curK);
      }
    }
  }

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
    const branch = await withPrimary(() => Branch.findById(branchId).select('code').lean());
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
  const prevDateKey = getPreviousDateKey(dateKey);

  const branch = await withPrimary(() => Branch.findById(branchId));
  const branchName = branch?.name || 'Branch';

  const [rawTodayCashTx, todayDenomDoc, prevVaultData] = await Promise.all([
    CashTransaction.find({
      branchId,
      transactionDate: { $gte: startOfDay, $lte: endOfDay }
    }).lean(),
    dateKey >= FULL_VAULT_FREEZE_START_DATE
      ? Denomination.findOne({ branchId, date: { $gte: startOfDay, $lte: endOfDay } }).select('vaultClosedAt').lean()
      : Promise.resolve(null),
    prevDateKey >= FULL_VAULT_FREEZE_START_DATE
      ? (async () => {
          const pStart = new Date(`${prevDateKey}T00:00:00.000Z`);
          const pEnd = new Date(`${prevDateKey}T23:59:59.999Z`);
          const pDenom = await Denomination.findOne({ branchId, date: { $gte: pStart, $lte: pEnd } }).select('vaultClosedAt').lean();
          if (!pDenom?.vaultClosedAt) return [];
          const vcMs = new Date(pDenom.vaultClosedAt).getTime();
          const pTxs = await CashTransaction.find({ branchId, transactionDate: { $gte: pStart, $lte: pEnd } }).lean();
          return (pTxs as any[]).filter((t) => t.createdAt && new Date(t.createdAt).getTime() > vcMs);
        })()
      : Promise.resolve([])
  ]);

  const todayVcMs = (dateKey >= FULL_VAULT_FREEZE_START_DATE && todayDenomDoc?.vaultClosedAt)
    ? new Date(todayDenomDoc.vaultClosedAt).getTime()
    : null;
  const excludedPostCloseBtIds = new Set<string>();
  const excludedPostCloseVNos = new Set<string>();
  if (todayVcMs !== null) {
    for (const t of rawTodayCashTx as any[]) {
      if (!t?.createdAt || new Date(t.createdAt).getTime() <= todayVcMs) continue;
      if (
        !isTakeToCoverEntry(t) &&
        (t.relatedEntityType === 'BRANCH_TRANSFER' ||
          (t.category && t.category.toUpperCase().includes('TRANSFER')) ||
          (t.description && /Transfer (to|from)/i.test(t.description)))
      ) {
        if (t.relatedEntityId) excludedPostCloseBtIds.add(String(t.relatedEntityId));
        if (t.vNo) excludedPostCloseVNos.add(String(t.vNo).trim().toUpperCase());
      }
    }
  }
  const prevCarriedTransferTxs = (prevVaultData as any[]).map((t) => ({ ...t, isCarriedOverFromPrevDay: true, carriedFromDate: prevDateKey }));
  const cashTxList = [
    ...prevCarriedTransferTxs,
    ...(todayVcMs !== null
      ? (rawTodayCashTx as any[]).filter((t) => !t.createdAt || new Date(t.createdAt).getTime() <= todayVcMs)
      : (rawTodayCashTx as any[]))
  ];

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
    hasDedicatedConnection(String(branchId))
      ? withPrimary(() =>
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

  const allBranchesForLookup = await withPrimary(() => Branch.find({}).select('_id name code').lean());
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
  // Wait: skip unaccepted INCOMING PENDING transfers so receiver's vault/ledger is only credited upon acceptance,
  // and skip transfers whose CashTransaction was frozen out after Today's Vault Close (`todayVcMs`).
  btDocs.forEach(bt => {
    if (!handledBtIds.has(String(bt._id))) {
      const isOutgoing = String(bt.sourceBranchId?._id || bt.sourceBranchId) === String(branchId);
      if (bt.status === 'CANCELLED') return;
      if (bt.status === 'PENDING' && (!isOutgoing || bt.direction === 'INCOMING')) return;
      if (excludedPostCloseBtIds.has(String(bt._id))) return;
      if (bt.transferNumber && excludedPostCloseVNos.has(String(bt.transferNumber).trim().toUpperCase())) return;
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
    if (req.headers['x-force-refresh'] === '1') {
      dailyClosingCache.clear();
    }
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
      const [denomDoc, disbursements, rawExpenses, breakdown, branchDoc] = await Promise.all([
        Denomination.findOne({ ...bQuery, date: { $gte: startOfDay, $lte: endOfDay } }).lean(),
        Loan.find(exportLoanQuery)
          .populate('customerId', 'name phone aadharNumber')
          .populate('groupId', 'name dayOfWeek collectionDay meetingDay groupCode staffName')
          .populate('assignedStaffId', 'name')
          .sort({ createdAt: -1 })
          .lean(),
        Expense.find({ ...bQuery, expenseDate: { $gte: startOfDay, $lte: endOfDay }, status: 'APPROVED' })
          .populate('staffId', 'name')
          .sort({ createdAt: -1 })
          .lean(),
        branch._id ? computeStaffAndDayBreakdown(branch._id, startOfDay, endOfDay) : Promise.resolve(null),
        branch._id
          ? withPrimary(() =>
              Branch.findById(branch._id)
                .select('bankBalance currentAccounts caUpdatedAt manualCaUpdatedAt')
                .lean()
            )
          : Promise.resolve(null)
      ]);
      const expenses = rawExpenses.filter((e: any) => !isTakeToCoverEntry(e));

      const cas = Array.isArray((branchDoc as any)?.currentAccounts) ? (branchDoc as any).currentAccounts : [];
      const liveBranchCaBalance =
        cas.length > 0
          ? cas.reduce((s: number, c: any) => s + (Number(c.balance) || 0), 0)
          : Number((branchDoc as any)?.bankBalance || 0);

      let effectiveVaultClosedAt: Date | null = (denomDoc as any)?.vaultClosedAt
        ? new Date((denomDoc as any).vaultClosedAt)
        : null;
      if (
        !effectiveVaultClosedAt &&
        (denomDoc as any)?.isTallied &&
        Number((denomDoc as any)?.totalCounted || 0) > 0 &&
        Math.abs(Number((denomDoc as any).totalCounted) - ledger.closingBalance) >= 1 &&
        (denomDoc as any)?.updatedAt
      ) {
        effectiveVaultClosedAt = new Date((denomDoc as any).updatedAt);
      }
      let postCloseVaultNet = 0;
      if (effectiveVaultClosedAt && branch._id) {
        const delta = await computePostCloseVaultDelta(branch._id, dateKey, branch.code, effectiveVaultClosedAt);
        postCloseVaultNet = delta.postCloseVaultNet;
      }

      let effectiveCaAcc = denomDoc ? Number((denomDoc as any).caAcc || 0) : 0;
      if (dateKey >= todayDateKey) {
        const caUpdatedAt = (branchDoc as any)?.caUpdatedAt ? new Date((branchDoc as any).caUpdatedAt) : null;
        const manualCaUpdatedAt = (branchDoc as any)?.manualCaUpdatedAt ? new Date((branchDoc as any).manualCaUpdatedAt) : null;
        const docUpdatedAt = (denomDoc as any)?.updatedAt ? new Date((denomDoc as any).updatedAt) : null;
        const docVaultClosedAt = (denomDoc as any)?.vaultClosedAt ? new Date((denomDoc as any).vaultClosedAt) : null;

        if (!denomDoc) {
          effectiveCaAcc = liveBranchCaBalance;
        } else if (!docVaultClosedAt) {
          if (
            (caUpdatedAt && (!docUpdatedAt || caUpdatedAt.getTime() >= docUpdatedAt.getTime()) && effectiveCaAcc !== liveBranchCaBalance) ||
            (effectiveCaAcc === 0 && liveBranchCaBalance > 0)
          ) {
            effectiveCaAcc = liveBranchCaBalance;
          }
        } else if (manualCaUpdatedAt && manualCaUpdatedAt.getTime() > docVaultClosedAt.getTime()) {
          effectiveCaAcc = liveBranchCaBalance;
        }
      }

      let pendingStaffCaTotal = 0;
      const savedStaffDenoms = Array.isArray((denomDoc as any)?.staffDenominations) ? (denomDoc as any).staffDenominations : [];
      const staffHandovers: any[] = [];
      const unapprovedStaffSessions: any[] = [];
      const isPastExportDate = dateKey < todayDateKey;
      for (const [staffK, info] of Object.entries(breakdown?.staffTotals || {})) {
        for (const sNum of [1, 2] as const) {
          const sessInfo: any = sNum === 2 ? info.session2 : info.session1;
          const sessExpected = Number(sessInfo?.total ?? (sNum === 1 ? info.total : 0) ?? 0);
          const sessCa = Number(sessInfo?.caTotal || 0);
          const savedEntry = savedStaffDenoms.find(
            (sd: any) =>
              isSameOrUnambiguousSingleWordStaff(normalizeStaffNameKey(sd.staffName), staffK) &&
              (Number(sd.sessionNumber || 1) === 2 ? 2 : 1) === sNum
          );
          if (sessCa > 0 && savedEntry?.approvalStatus !== 'APPROVED') {
            pendingStaffCaTotal += sessCa;
          }
          if (sessExpected > 0 && savedEntry?.approvalStatus !== 'APPROVED') {
            unapprovedStaffSessions.push({
              staffName: info.staffName,
              sessionNumber: sNum,
              label: `${info.staffName} (S${sNum})`,
              amount: sessExpected,
              status: savedEntry?.approvalStatus || (isPastExportDate ? 'UNAPPROVED (NOT SUBMITTED)' : 'NOT SUBMITTED')
            });
          }
          const sessClosedAt = sessInfo?.closedAt || (sNum === 1 ? info.s1ClosedAt : info.s2ClosedAt) || savedEntry?.closedAt || null;
          const exportStatus = savedEntry?.approvalStatus
            ? (isPastExportDate && sessExpected > 0 && savedEntry.approvalStatus !== 'APPROVED'
                ? (savedEntry.approvalStatus === 'REJECTED' ? 'REJECTED • UNAPPROVED' : 'UNAPPROVED')
                : savedEntry.approvalStatus)
            : (sNum === 2 && !info.s1ClosedAt
                ? 'WAIT FOR S1'
                : (isPastExportDate && sessExpected > 0 ? 'UNAPPROVED (NOT SUBMITTED)' : 'NOT SUBMITTED'));
          staffHandovers.push({
            branchName: branch?.name || '',
            staffName: info.staffName,
            sessionNumber: sNum,
            approvalStatus: exportStatus,
            isPastDayLocked: isPastExportDate && sessExpected > 0 && savedEntry?.approvalStatus !== 'APPROVED',
            expectedTotal: sessExpected,
            grossTotal: Number(sessInfo?.grossTotal ?? sessExpected),
            savingsRefundDeduction: Number(sessInfo?.savingsRefundDeduction || 0),
            carriedForwardTotal: sNum === 1 ? Number(info.carriedForwardTotal || 0) : 0,
            postCloseNextDayTotal: sNum === 2 ? Number(info.postCloseNextDayTotal || 0) : 0,
            submittedTotal: Number(savedEntry?.total || 0),
            caExpected: sessCa,
            caSubmitted: Number(savedEntry?.caAcc || 0),
            submittedByName: savedEntry?.submittedByName || '',
            closedAt: savedEntry?.approvalStatus === 'APPROVED' ? sessClosedAt : null,
            remarks: savedEntry?.remarks || ''
          });
        }
      }

      const breakdownPaymentsMap = new Map<string, any>();
      for (const bp of breakdown?.collectionBreakdown?.payments || []) {
        if (bp.id) breakdownPaymentsMap.set(String(bp.id), bp);
      }
      const carriedInPayments = (breakdown?.collectionBreakdown?.carriedInPayments || []).map((cp: any) => ({
        ...cp,
        branchName: branch?.name || ''
      }));

      const cbPayments = breakdown?.collectionBreakdown?.payments || [];
      return {
        denomDoc,
        disbursements,
        expenses,
        vaultClosedAt: effectiveVaultClosedAt,
        vaultClosedByName: (denomDoc as any)?.vaultClosedByName || breakdown?.collectionBreakdown?.vaultClosedByName || '',
        liveBranchCaBalance,
        effectiveCaAcc,
        pendingStaffCaTotal,
        postCloseVaultNet,
        afterAnyCloseTotal: cbPayments.filter((p: any) => p.isAfterAnyClose).reduce((s: number, p: any) => s + Number(p.amount || 0), 0),
        beforeCloseTotal: cbPayments.filter((p: any) => !p.isAfterAnyClose && !p.unapprovedRolledOut).reduce((s: number, p: any) => s + Number(p.amount || 0), 0),
        unapprovedRolloutTotal: cbPayments.filter((p: any) => Boolean(p.unapprovedRolledOut)).reduce((s: number, p: any) => s + Number(p.amount || 0), 0),
        carriedInTotal: Number(breakdown?.collectionBreakdown?.carriedInTotal || 0),
        directOfficeCaTotal: cbPayments.filter((p: any) => Boolean(p.directToOfficeCa)).reduce((s: number, p: any) => s + Number(p.amount || 0), 0),
        directOfficeCaCount: cbPayments.filter((p: any) => Boolean(p.directToOfficeCa)).length,
        totalDayCollected: cbPayments.reduce((s: number, p: any) => s + Number(p.amount || 0), 0),
        staffHandovers,
        unapprovedStaffSessions,
        breakdownPaymentsMap,
        carriedInPayments
      };
    });

    const systemBalance = ledger.closingBalance;
    const denomDocs = perBranchDetails.map(d => d.denomDoc).filter(Boolean) as any[];
    const totalPostCloseVaultNet = perBranchDetails.reduce((s, d) => s + (d.postCloseVaultNet || 0), 0);
    const totalLiveBranchCaBalance = perBranchDetails.reduce((s, d) => s + (d.liveBranchCaBalance || 0), 0);
    const totalEffectiveCaAcc = perBranchDetails.reduce((s, d) => s + (d.effectiveCaAcc || 0), 0);
    const totalPendingStaffCaTotal = perBranchDetails.reduce((s, d) => s + (d.pendingStaffCaTotal || 0), 0);
    const totalAfterAnyClose = perBranchDetails.reduce((s, d) => s + (d.afterAnyCloseTotal || 0), 0);
    const closedAtEntry = perBranchDetails.find(d => d.vaultClosedAt);
    const unapprovedStaffSessions = perBranchDetails.flatMap(d => d.unapprovedStaffSessions || []);
    const isPastExportDate = dateKey < todayDateKey;
    const savedNotes = denomDocs.map(d => String(d.notes || '').trim()).filter(Boolean).join(' | ');

    let denom: any;
    if (denomDocs.length === 0) {
      const effectiveSysBal = systemBalance - totalPostCloseVaultNet;
      denom = {
        notes500: 0, notes200: 0, notes100: 0, notes50: 0, notes20: 0, notes10: 0,
        coins: 0, sbAcc: 0, caAcc: totalEffectiveCaAcc, totalPhysicalCash: 0, totalCounted: totalEffectiveCaAcc,
        systemBalance: effectiveSysBal,
        variance: totalEffectiveCaAcc - effectiveSysBal,
        isTallied: Math.abs(totalEffectiveCaAcc - effectiveSysBal) < 1,
        vaultClosedAt: null,
        vaultClosedByName: '',
        liveBranchCaBalance: totalLiveBranchCaBalance,
        pendingStaffCaTotal: totalPendingStaffCaTotal,
        postCloseVaultNet: totalPostCloseVaultNet,
        afterAnyCloseTotal: totalAfterAnyClose,
        isPastDate: isPastExportDate,
        notes: savedNotes,
        unapprovedStaffSessions
      };
    } else {
      const sumNum = (f: string) => denomDocs.reduce((s, d) => s + (Number(d[f]) || 0), 0);
      const effectiveSysBal = systemBalance - totalPostCloseVaultNet;
      const totalPhysicalCash = sumNum('totalPhysicalCash');
      const sbAcc = sumNum('sbAcc');
      const totalCounted = totalPhysicalCash + sbAcc + totalEffectiveCaAcc;
      denom = {
        notes500: sumNum('notes500'),
        notes200: sumNum('notes200'),
        notes100: sumNum('notes100'),
        notes50: sumNum('notes50'),
        notes20: sumNum('notes20'),
        notes10: sumNum('notes10'),
        coins: sumNum('coins'),
        sbAcc,
        caAcc: totalEffectiveCaAcc,
        totalPhysicalCash,
        totalCounted,
        systemBalance: effectiveSysBal,
        variance: totalCounted - effectiveSysBal,
        isTallied: Math.abs(totalCounted - effectiveSysBal) < 1,
        vaultClosedAt: closedAtEntry?.vaultClosedAt || null,
        vaultClosedByName: closedAtEntry?.vaultClosedByName || '',
        liveBranchCaBalance: totalLiveBranchCaBalance,
        pendingStaffCaTotal: totalPendingStaffCaTotal,
        postCloseVaultNet: totalPostCloseVaultNet,
        afterAnyCloseTotal: totalAfterAnyClose,
        isPastDate: isPastExportDate,
        notes: savedNotes,
        unapprovedStaffSessions
      };
    }

    const mergedBreakdownMap = new Map<string, any>();
    for (const d of perBranchDetails) {
      for (const [k, v] of d.breakdownPaymentsMap.entries()) {
        mergedBreakdownMap.set(k, v);
      }
    }
    const payments = (ledger.payments || []).map((p: any) => {
      const bp = p?._id ? mergedBreakdownMap.get(String(p._id)) : undefined;
      return bp
        ? {
            ...p,
            sessionNumber: bp.sessionNumber,
            sessionTag: bp.sessionTag,
            afterStaffClose: bp.afterStaffClose,
            afterVaultClose: bp.afterVaultClose,
            isAfterAnyClose: bp.isAfterAnyClose,
            unapprovedRolledOut: bp.unapprovedRolledOut,
            directToOfficeCa: bp.directToOfficeCa,
            carriedFromDate: bp.carriedFromDate,
            carryoverReason: bp.carryoverReason
          }
        : p;
    });
    const carriedInPayments = perBranchDetails.flatMap(d => d.carriedInPayments || []);
    const collectionSummary = {
      totalDayCollected: perBranchDetails.reduce((s, d) => s + (d.totalDayCollected || 0), 0),
      carriedInTotal: perBranchDetails.reduce((s, d) => s + (d.carriedInTotal || 0), 0),
      beforeCloseTotal: perBranchDetails.reduce((s, d) => s + (d.beforeCloseTotal || 0), 0),
      unapprovedRolloutTotal: perBranchDetails.reduce((s, d) => s + (d.unapprovedRolloutTotal || 0), 0),
      afterAnyCloseTotal: totalAfterAnyClose,
      directOfficeCaTotal: perBranchDetails.reduce((s, d) => s + (d.directOfficeCaTotal || 0), 0),
      directOfficeCaCount: perBranchDetails.reduce((s, d) => s + (d.directOfficeCaCount || 0), 0)
    };
    const staffHandovers = perBranchDetails.flatMap(d => d.staffHandovers || []);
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
        vNo: d.vNo || `PTR-${dateKey.replace(/-/g, '').slice(2)}-${String(idx + 1).padStart(2, '0')}`,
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
      staffHandovers,
      payments,
      carriedInPayments,
      collectionSummary,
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

async function computePostCloseVaultDelta(
  branchId: any,
  dateKey: string,
  branchCode: string | undefined,
  vaultClosedAt: Date
) {
  if (dateKey >= FULL_VAULT_FREEZE_START_DATE) {
    return { postCloseVaultCredits: 0, postCloseVaultDebits: 0, postCloseVaultNet: 0 };
  }
  const [fullDay, asOfClose] = await Promise.all([
    computeSingleDayTransactions(branchId, dateKey, branchCode, true, undefined, { ignoreVaultFreeze: true }),
    computeSingleDayTransactions(branchId, dateKey, branchCode, true, vaultClosedAt)
  ]);
  const postCloseVaultCredits = Math.max(0, fullDay.totalCredits - asOfClose.totalCredits);
  const postCloseVaultDebits = Math.max(0, fullDay.totalDebits - asOfClose.totalDebits);
  const postCloseVaultNet =
    (fullDay.totalCredits - fullDay.totalDebits) - (asOfClose.totalCredits - asOfClose.totalDebits);
  return {
    postCloseVaultCredits,
    postCloseVaultDebits,
    postCloseVaultNet
  };
}

interface DenomPaymentEntry {
  id: string;
  receiptNumber: string;
  loanId: string;
  loanNumber: string;
  customerName: string;
  customerPhone: string;
  groupName: string;
  assignedStaffName?: string;
  collectedByName?: string;
  staffName: string;
  staffKey: string;
  paymentMethod: string;
  directToOfficeCa?: boolean;
  referenceNo?: string;
  currentAccountId?: string | null;
  amount: number;
  paymentDate: Date;
  recordedAt: Date;
  afterStaffClose: boolean;
  afterVaultClose: boolean;
  isAfterAnyClose: boolean;
  unapprovedRolledOut?: boolean;
  staffClosedAt: Date | null;
  vaultClosedAt: Date | null;
  sessionNumber: 1 | 2;
  sessionTag: 'SESSION_1' | 'SESSION_2' | 'POST_CLOSE' | 'DIRECT_OFFICE_CA' | 'OFFICE_COUNTER' | 'CARRIED_IN';
}

export interface StaffSessionBreakdown {
  sessionNumber: 1 | 2;
  unlocked: boolean;
  grossTotal: number;
  savingsRefundDeduction: number;
  total: number;
  submittableTotal?: number;
  reimburseAmount?: number;
  todayCollectedTotal: number;
  carriedForwardTotal: number;
  cashTotal: number;
  caTotal: number;
  upiTotal: number;
  digitalTotal: number;
  closedAt: Date | null;
}

function parseStrictSessionNumber(rawVal: any): 1 | 2 {
  if (rawVal === undefined || rawVal === null || String(rawVal).trim() === '') return 1;
  const num = Number(rawVal);
  if (num !== 1 && num !== 2) {
    const err: any = new Error(`Invalid sessionNumber (${rawVal}). Only Session 1 or Session 2 is supported.`);
    err.statusCode = 400;
    throw err;
  }
  return num;
}

export interface StaffDaySummary {
  staffName: string;
  grossTotal: number;
  savingsRefundDeduction: number;
  total: number;
  submittableTotal?: number;
  reimburseAmount?: number;
  todayCollectedTotal: number;
  carriedForwardTotal: number;
  postCloseNextDayTotal: number;
  cashTotal: number;
  caTotal: number;
  upiTotal: number;
  digitalTotal: number;
  closedAt: Date | null;
  s1ClosedAt: Date | null;
  s2ClosedAt: Date | null;
  session1: StaffSessionBreakdown;
  session2: StaffSessionBreakdown;
}

async function computeStaffAndDayBreakdown(
  branchId: any,
  startOfDay: Date,
  endOfDay: Date
) {
  const [breakdownResolver, todayDenomDoc, prevDenomDocs] = await Promise.all([
    buildBranchStaffResolver(branchId),
    branchId
      ? Denomination.findOne({ branchId, date: { $gte: startOfDay, $lte: endOfDay } })
          .select('staffDenominations vaultClosedAt vaultClosedByName')
          .lean()
      : Promise.resolve(null),
    branchId
      ? Denomination.find({ branchId, date: { $lt: startOfDay } })
          .sort({ date: -1 })
          .limit(30)
          .select('date staffDenominations vaultClosedAt')
          .lean()
      : Promise.resolve([])
  ]);

  const { byId, byNormName, userNameMap, userRoleById, staffMeta, resolveStaffKey } = breakdownResolver;

  const todaySession1ClosedAtMap = new Map<string, Date>();
  const todaySession2ClosedAtMap = new Map<string, Date>();
  for (const sd of ((todayDenomDoc as any)?.staffDenominations || [])) {
    if (sd.approvalStatus === 'APPROVED' && sd.closedAt) {
      const sk = normalizeStaffNameKey(sd.staffName);
      if (!sk) continue;
      const sessNum = Number(sd.sessionNumber || 1) === 2 ? 2 : 1;
      const dt = new Date(sd.closedAt);
      if (sessNum === 2) {
        todaySession2ClosedAtMap.set(sk, dt);
      } else {
        todaySession1ClosedAtMap.set(sk, dt);
      }
    }
  }
  const immediatePrevKey = getPreviousDateKey(startOfDay.toISOString().split('T')[0]);
  const prevClosedByStaff = new Map<string, { start: Date; end: Date; closedAt: Date }>();
  let minPrevStart: Date | null = null;
  let maxPrevEnd: Date | null = null;
  let latestLaterVaultCloseMs = 0;
  for (const doc of (prevDenomDocs as any[]) || []) {
    if (!doc?.date) continue;
    const dStr = new Date(doc.date).toISOString().split('T')[0];
    if (dStr !== immediatePrevKey || Boolean(doc.vaultClosedAt)) continue;
    const dStart = new Date(`${dStr}T00:00:00.000Z`);
    const dEnd = new Date(`${dStr}T23:59:59.999Z`);
    if (latestLaterVaultCloseMs > 0 && dEnd.getTime() <= latestLaterVaultCloseMs) {
      break;
    }
    const docLatestByStaff = new Map<string, Date>();
    for (const sd of (doc.staffDenominations || [])) {
      if (sd.approvalStatus !== 'APPROVED' || !sd.closedAt) continue;
      const rawSk = normalizeStaffNameKey(sd.staffName);
      if (!rawSk) continue;
      const canonSk =
        byNormName.get(rawSk) ||
        (() => {
          const first = rawSk.split(' ')[0];
          const matches = staffMeta.filter((m) => m.firstToken === first);
          return matches.length === 1 ? matches[0].normKey : rawSk;
        })();
      const dt = new Date(sd.closedAt);
      if (latestLaterVaultCloseMs > 0 && dt.getTime() <= latestLaterVaultCloseMs) continue;
      const prevDt = docLatestByStaff.get(canonSk);
      if (!prevDt || dt.getTime() > prevDt.getTime()) {
        docLatestByStaff.set(canonSk, dt);
      }
    }
    for (const [canonSk, latestDt] of docLatestByStaff.entries()) {
      if (!prevClosedByStaff.has(canonSk)) {
        prevClosedByStaff.set(canonSk, { start: dStart, end: dEnd, closedAt: latestDt });
        if (!minPrevStart || dStart < minPrevStart) minPrevStart = dStart;
        if (!maxPrevEnd || dEnd > maxPrevEnd) maxPrevEnd = dEnd;
      }
    }
    if (doc.vaultClosedAt) {
      const vMs = new Date(doc.vaultClosedAt).getTime();
      if (vMs > latestLaterVaultCloseMs) latestLaterVaultCloseMs = vMs;
    }
  }
  const vaultClosedAtRaw = (todayDenomDoc as any)?.vaultClosedAt ? new Date((todayDenomDoc as any).vaultClosedAt) : null;
  const vaultClosedByName = String((todayDenomDoc as any)?.vaultClosedByName || '');

  const [dayPayments, prevDayPayments, sameDaySettlementTxs] = await Promise.all([
    Payment.find({
      ...(branchId ? { branchId } : {}),
      paymentDate: { $gte: startOfDay, $lte: endOfDay },
      isReversed: false
    })
      .select('amount receiptNumber paymentMethod remarks currentAccountId directToOfficeCa collectionSource referenceNo loanId groupId customerId collectorId createdAt paymentDate')
      .populate('customerId', 'name phone')
      .populate({
        path: 'loanId',
        select: 'loanNumber assignedStaffId assignedStaffName customerId savingsReturnedBy savingsReturnSource',
        populate: { path: 'customerId', select: 'name phone' }
      })
      .populate('groupId', 'name groupCode staffId staffName')
      .populate('collectorId', '_id name username role')
      .lean(),
    prevClosedByStaff.size > 0 && minPrevStart && maxPrevEnd
      ? Payment.find({
          ...(branchId ? { branchId } : {}),
          paymentDate: { $gte: minPrevStart, $lte: maxPrevEnd },
          isReversed: false
        })
          .select('amount paymentMethod directToOfficeCa collectionSource receiptNumber currentAccountId referenceNo loanId groupId collectorId createdAt paymentDate')
          .populate('loanId', 'assignedStaffId assignedStaffName')
          .populate('groupId', 'name staffId staffName')
          .populate('collectorId', '_id name username role')
          .lean()
      : Promise.resolve([]),
    CashTransaction.find({
      ...(branchId ? { branchId } : {}),
      transactionDate: { $gte: startOfDay, $lte: endOfDay },
      accountType: { $in: ['CASH', 'BANK'] },
      relatedEntityType: 'SETTLEMENT',
      $or: [
        { type: 'DEBIT', category: /^SAVINGS RETURN REFUND/i },
        { type: 'CREDIT', category: /^EARLY LOAN SETTLEMENT/i }
      ]
    })
      .select('type amount category accountType relatedEntityType relatedEntityId createdById savingsReturnSource createdAt')
      .lean()
  ]);

  const getClosedAtForKey = (map: Map<string, Date>, key: string): Date | undefined =>
    lookupUnambiguousStaffEntry(map.entries(), key, (k) => map.get(k));

  const result: Record<string, StaffDaySummary> = {};
  const ensureStaffEntry = (key: string, displayName: string) => {
    if (!result[key]) {
      const s1ClosedAt = getClosedAtForKey(todaySession1ClosedAtMap, key) || null;
      const s2ClosedAt = getClosedAtForKey(todaySession2ClosedAtMap, key) || null;
      result[key] = {
        staffName: displayName,
        grossTotal: 0,
        savingsRefundDeduction: 0,
        total: 0,
        todayCollectedTotal: 0,
        carriedForwardTotal: 0,
        postCloseNextDayTotal: 0,
        cashTotal: 0,
        caTotal: 0,
        upiTotal: 0,
        digitalTotal: 0,
        closedAt: s2ClosedAt || s1ClosedAt || null,
        s1ClosedAt,
        s2ClosedAt,
        session1: {
          sessionNumber: 1,
          unlocked: true,
          grossTotal: 0,
          savingsRefundDeduction: 0,
          total: 0,
          todayCollectedTotal: 0,
          carriedForwardTotal: 0,
          cashTotal: 0,
          caTotal: 0,
          upiTotal: 0,
          digitalTotal: 0,
          closedAt: s1ClosedAt
        },
        session2: {
          sessionNumber: 2,
          unlocked: Boolean(s1ClosedAt),
          grossTotal: 0,
          savingsRefundDeduction: 0,
          total: 0,
          todayCollectedTotal: 0,
          carriedForwardTotal: 0,
          cashTotal: 0,
          caTotal: 0,
          upiTotal: 0,
          digitalTotal: 0,
          closedAt: s2ClosedAt
        }
      };
    }
    return result[key];
  };
  for (const m of staffMeta) {
    ensureStaffEntry(m.normKey, m.displayName);
  }

  const getPrevInfoForKey = (key: string): { start: Date; end: Date; closedAt: Date } | undefined =>
    lookupUnambiguousStaffEntry(prevClosedByStaff.entries(), key, (k) => prevClosedByStaff.get(k));

  const addToSessionTotals = (sess: StaffSessionBreakdown, amt: number, methodKind: 'CASH' | 'CA' | 'UPI', isCarried = false) => {
    if (isCarried) sess.carriedForwardTotal += amt;
    else sess.todayCollectedTotal += amt;
    sess.grossTotal += amt;
    sess.total += amt;
    if (methodKind === 'CASH') sess.cashTotal += amt;
    else {
      sess.digitalTotal += amt;
      if (methodKind === 'CA') sess.caTotal += amt;
      else sess.upiTotal += amt;
    }
  };

  const sessionCaPayments: Record<string, Array<{
    _id: any;
    amount: number;
    receiptNumber: string;
    currentAccountId: any;
    referenceNo: string;
    paymentDate: Date;
    groupName: string;
    isRolledIn: boolean;
  }>> = {};
  const pushSessionCaPayment = (staffKey: string, sessNum: 1 | 2, payObj: any, isRolledIn: boolean) => {
    const sk = `${staffKey}::${sessNum}`;
    if (!sessionCaPayments[sk]) sessionCaPayments[sk] = [];
    sessionCaPayments[sk].push({
      _id: payObj._id,
      amount: Number(payObj.amount || 0),
      receiptNumber: String(payObj.receiptNumber || ''),
      currentAccountId: payObj.currentAccountId || null,
      referenceNo: String(payObj.referenceNo || ''),
      paymentDate: payObj.paymentDate ? new Date(payObj.paymentDate) : new Date(payObj.createdAt || startOfDay),
      groupName: String(payObj.groupId?.name || 'LOAN').trim(),
      isRolledIn
    });
  };

  const settlementCreditPayIds = new Set<string>();
  const sameDayAnyCashRefundByLoan = new Map<string, number>();
  const sameDayStaffRefundByLoan = new Map<string, { amount: number; explicitStaffSource: boolean; createdMs: number }>();
  const allRefundTxs: any[] = [];
  const officeRefundSets = buildOfficeVaultRefundLoanSets(sameDaySettlementTxs as any[], breakdownResolver);
  for (const stx of (sameDaySettlementTxs as any[])) {
    const eid = stx?.relatedEntityId ? String(stx.relatedEntityId) : '';
    if (!eid) continue;
    if (stx.type === 'CREDIT' && stx.accountType === 'CASH') {
      settlementCreditPayIds.add(eid);
    } else if (stx.type === 'DEBIT' && /^SAVINGS RETURN REFUND/i.test(String(stx.category || ''))) {
      allRefundTxs.push(stx);
      if (stx.accountType && stx.accountType !== 'CASH') continue;
      const amt = Number(stx.amount) || 0;
      sameDayAnyCashRefundByLoan.set(eid, (sameDayAnyCashRefundByLoan.get(eid) || 0) + amt);
      const creatorRole = resolveUserRoleFromMap(stx.createdById, userRoleById, byId);
      const isStaffRefund =
        stx.savingsReturnSource === 'STAFF_HANDOVER' ||
        (stx.savingsReturnSource !== 'BRANCH_VAULT' && (!creatorRole || creatorRole === 'COLLECTION_STAFF'));
      if (isStaffRefund) {
        const prev = sameDayStaffRefundByLoan.get(eid);
        const crMs = stx.createdAt ? new Date(stx.createdAt).getTime() : 0;
        sameDayStaffRefundByLoan.set(eid, {
          amount: (prev?.amount || 0) + amt,
          explicitStaffSource: Boolean(prev?.explicitStaffSource || stx.savingsReturnSource === 'STAFF_HANDOVER'),
          createdMs: Math.max(prev?.createdMs || 0, crMs)
        });
      }
    }
  }

  const dayDateKey = startOfDay.toISOString().split('T')[0];
  const todayDateKey = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
  const isPastDay = dayDateKey < todayDateKey;
  const todayMetaForRoll = parseDayCloseMeta(todayDenomDoc, breakdownResolver);
  const hasWorkflowInWindow =
    hasWorkflowDenomActivity(todayDenomDoc) ||
    ((prevDenomDocs as any[]) || []).some(
      (d: any) =>
        d?.date &&
        new Date(d.date).toISOString().split('T')[0] >= ROLLOVER_ENGINE_START_DATE &&
        hasWorkflowDenomActivity(d)
    );
  const autoRollUnapprovedPastDay =
    isPastDay && dayDateKey >= ROLLOVER_ENGINE_START_DATE && hasWorkflowInWindow;
  const dayNonSettlePayments = (dayPayments as any[]).filter((p: any) => !isSettlementPaymentDoc(p, settlementCreditPayIds));
  const canPassThroughEmptyPastDay = isEmptyUnclosedPastDay(isPastDay, todayDenomDoc, dayNonSettlePayments);
  const rawRolloverCarried = branchId ? await getRolledInPaymentsForDate(branchId, dayDateKey, false, breakdownResolver) : [];
  const rawRolloverIdSet = new Set(rawRolloverCarried.map((cp: any) => String(cp._id)));
  const rolloverCarriedRaw = canPassThroughEmptyPastDay ? [] : rawRolloverCarried;
  const rolledInIdSet = new Set(rolloverCarriedRaw.map((cp: any) => String(cp._id)));

  const countedPrevIds = new Set<string>();
  for (const pp of prevDayPayments as any[]) {
    if (pp.directToOfficeCa || isMasterDataBackfillPayment(pp)) continue;
    if (canPassThroughEmptyPastDay || rawRolloverIdSet.has(String(pp._id))) continue;
    const key = resolveStaffKey(pp.loanId, pp.groupId, pp.collectorId);
    if (!key) continue;
    const prevInfo = getPrevInfoForKey(key);
    if (!prevInfo) continue;
    const payDateMs = new Date(pp.paymentDate).getTime();
    if (payDateMs < prevInfo.start.getTime() || payDateMs > prevInfo.end.getTime()) continue;
    const recordedMs = new Date(pp.createdAt || pp.paymentDate).getTime();
    if (recordedMs > prevInfo.closedAt.getTime()) {
      countedPrevIds.add(String(pp._id));
      const rawName = String(pp.loanId?.assignedStaffName || pp.groupId?.staffName || pp.collectorId?.name || key).trim();
      const entry = ensureStaffEntry(key, rawName);
      const amt = Number(pp.amount || 0);
      const methodKind = classifyDenomPayMethod(pp.paymentMethod);
      entry.carriedForwardTotal += amt;
      entry.grossTotal += amt;
      entry.total += amt;
      if (methodKind === 'CASH') entry.cashTotal += amt;
      else {
        entry.digitalTotal += amt;
        if (methodKind === 'CA') {
          entry.caTotal += amt;
          pushSessionCaPayment(key, 1, pp, rolledInIdSet.has(String(pp._id)));
        } else entry.upiTotal += amt;
      }
      addToSessionTotals(entry.session1, amt, methodKind, true);
    }
  }

  const carriedInEntries: any[] = [];
  for (const cp of rolloverCarriedRaw) {
    const key = resolveStaffKey(cp.loanId, cp.groupId, cp.collectorId) || 'BRANCH_STAFF';
    const rawName = String(cp.loanId?.assignedStaffName || cp.groupId?.staffName || cp.collectorId?.name || (key === 'BRANCH_STAFF' ? 'Branch Staff' : key)).trim();
    const amt = Number(cp.amount || 0);
    const methodKind = classifyDenomPayMethod(cp.paymentMethod);
    const custObj = cp.customerId && typeof cp.customerId === 'object' ? cp.customerId : cp.loanId?.customerId;
    const carriedUnapprovedRolledOut =
      !cp.directToOfficeCa &&
      (todayMetaForRoll.hasRolloverTrigger || autoRollUnapprovedPastDay) &&
      classifyPaymentRolloverOut(cp, todayMetaForRoll, breakdownResolver, true, autoRollUnapprovedPastDay) === 'UNAPPROVED_HANDOVER';
    carriedInEntries.push({
      id: String(cp._id),
      receiptNumber: cp.receiptNumber || '',
      loanId: String(cp.loanId?._id || cp.loanId || ''),
      loanNumber: cp.loanId?.loanNumber || '',
      customerName: custObj?.name || 'Customer',
      customerPhone: custObj?.phone || '',
      groupName: cp.groupId?.name || 'Unknown Group',
      staffName: rawName,
      staffKey: key,
      paymentMethod: String(cp.paymentMethod || 'CASH').toUpperCase(),
      directToOfficeCa: Boolean(cp.directToOfficeCa),
      referenceNo: cp.referenceNo || '',
      currentAccountId: cp.currentAccountId ? String(cp.currentAccountId) : null,
      amount: amt,
      paymentDate: cp.paymentDate || cp.createdAt,
      recordedAt: new Date(cp.createdAt || cp.paymentDate),
      afterStaffClose: false,
      afterVaultClose: false,
      isAfterAnyClose: false,
      unapprovedRolledOut: carriedUnapprovedRolledOut,
      isCarriedIn: true,
      carriedFromDate: cp.carriedFromDate || getPreviousDateKey(dayDateKey),
      carryoverReason: cp.carryoverReason || null,
      staffClosedAt: null,
      vaultClosedAt: null,
      sessionNumber: 1 as const,
      sessionTag: 'CARRIED_IN' as const
    });
    if (key !== 'BRANCH_STAFF' && !cp.directToOfficeCa && !countedPrevIds.has(String(cp._id))) {
      countedPrevIds.add(String(cp._id));
      const entry = ensureStaffEntry(key, rawName);
      entry.carriedForwardTotal += amt;
      entry.grossTotal += amt;
      entry.total += amt;
      if (methodKind === 'CASH') entry.cashTotal += amt;
      else {
        entry.digitalTotal += amt;
        if (methodKind === 'CA') {
          entry.caTotal += amt;
          pushSessionCaPayment(key, 1, cp, true);
        } else entry.upiTotal += amt;
      }
      addToSessionTotals(entry.session1, amt, methodKind, true);
    }
  }

  const cashSettlementSessionByLoan = new Map<string, { staffKey: string; sessionNumber: 1 | 2; refundAmt: number }>();

  const breakdownPayments: DenomPaymentEntry[] = [];
  let totalDayCollected = 0;
  let beforeCloseTotal = 0;
  let afterAnyCloseTotal = 0;
  let afterStaffCloseTotal = 0;
  let afterVaultCloseTotal = 0;

  for (const p of dayPayments as any[]) {
    const lid = String(p.loanId?._id || p.loanId || '');
    const key = resolveStaffKey(p.loanId, p.groupId, p.collectorId) || 'BRANCH_STAFF';
    const colIdStr = p.collectorId ? String((p.collectorId as any)._id || p.collectorId) : '';
    const colDisplayName = String((colIdStr && userNameMap.get(colIdStr)) || p.collectorId?.name || '').trim();
    const rawName = String(p.loanId?.assignedStaffName || p.groupId?.staffName || colDisplayName || (key === 'BRANCH_STAFF' ? 'Branch Staff' : key)).trim();
    const amt = Number(p.amount || 0);
    const isDirectCa = Boolean(p.directToOfficeCa);
    const methodKind = classifyDenomPayMethod(p.paymentMethod);
    const isExplicitSettle =
      settlementCreditPayIds.has(String(p._id)) ||
      String(p.paymentMethod || '').toUpperCase() === 'SETTLEMENT' ||
      String(p.receiptNumber || '').toUpperCase().startsWith('SETTLE') ||
      /^Early Settlement/i.test(String(p.remarks || ''));
    const isOfficeVaultClosure =
      !isDirectCa &&
      methodKind === 'CASH' &&
      isOfficeVaultClosurePayment(p, breakdownResolver, officeRefundSets, settlementCreditPayIds);

    const s1ClosedAt = !isDirectCa && !isOfficeVaultClosure && key !== 'BRANCH_STAFF' ? getClosedAtForKey(todaySession1ClosedAtMap, key) : undefined;
    const s2ClosedAt = !isDirectCa && !isOfficeVaultClosure && key !== 'BRANCH_STAFF' ? getClosedAtForKey(todaySession2ClosedAtMap, key) : undefined;
    const latestStaffClosedAt = s2ClosedAt || s1ClosedAt || undefined;
    const recordedAtDt = new Date(p.createdAt || p.paymentDate);
    const recordedMs = recordedAtDt.getTime();

    const afterVaultClose = Boolean(vaultClosedAtRaw && recordedMs > vaultClosedAtRaw.getTime());

    let sessionNumber: 1 | 2 = 1;
    let sessionTag: 'SESSION_1' | 'SESSION_2' | 'POST_CLOSE' | 'DIRECT_OFFICE_CA' | 'OFFICE_COUNTER' = isDirectCa
      ? 'DIRECT_OFFICE_CA'
      : isOfficeVaultClosure
      ? (afterVaultClose ? 'POST_CLOSE' : 'OFFICE_COUNTER')
      : 'SESSION_1';
    if (!isDirectCa && !isOfficeVaultClosure && s1ClosedAt && recordedMs > s1ClosedAt.getTime()) {
      sessionNumber = 2;
      if ((s2ClosedAt && recordedMs > s2ClosedAt.getTime()) || afterVaultClose) {
        sessionTag = 'POST_CLOSE';
      } else {
        sessionTag = 'SESSION_2';
      }
    } else if (!isDirectCa && !isOfficeVaultClosure && afterVaultClose) {
      sessionTag = 'POST_CLOSE';
    }

    const afterStaffClose = !isDirectCa && !isOfficeVaultClosure && Boolean(latestStaffClosedAt && recordedMs > latestStaffClosedAt.getTime());
    const isAfterAnyClose = afterStaffClose || afterVaultClose;
    const unapprovedRolledOut =
      !isDirectCa &&
      !isOfficeVaultClosure &&
      !isAfterAnyClose &&
      !isSettlementPaymentDoc(p, settlementCreditPayIds) &&
      (todayMetaForRoll.hasRolloverTrigger || autoRollUnapprovedPastDay) &&
      classifyPaymentRolloverOut(p, todayMetaForRoll, breakdownResolver, false, autoRollUnapprovedPastDay, officeRefundSets, settlementCreditPayIds) === 'UNAPPROVED_HANDOVER';

    const custObj = p.customerId && typeof p.customerId === 'object' ? p.customerId : p.loanId?.customerId;
    breakdownPayments.push({
      id: String(p._id),
      receiptNumber: p.receiptNumber || '',
      loanId: lid,
      loanNumber: p.loanId?.loanNumber || '',
      customerName: custObj?.name || 'Customer',
      customerPhone: custObj?.phone || '',
      groupName: p.groupId?.name || 'Unknown Group',
      assignedStaffName: rawName !== 'Branch Staff' ? rawName : (p.loanId?.assignedStaffName || p.groupId?.staffName || '—'),
      collectedByName: colDisplayName || rawName,
      staffName: isOfficeVaultClosure ? (colDisplayName ? `${colDisplayName} (Office)` : 'Office Vault') : rawName,
      staffKey: isOfficeVaultClosure ? 'OFFICE_COUNTER' : key,
      paymentMethod: String(p.paymentMethod || 'CASH').toUpperCase(),
      directToOfficeCa: isDirectCa,
      referenceNo: p.referenceNo || '',
      currentAccountId: p.currentAccountId ? String(p.currentAccountId) : null,
      amount: amt,
      paymentDate: p.paymentDate || p.createdAt,
      recordedAt: recordedAtDt,
      afterStaffClose,
      afterVaultClose,
      isAfterAnyClose,
      unapprovedRolledOut,
      staffClosedAt: latestStaffClosedAt || null,
      vaultClosedAt: vaultClosedAtRaw,
      sessionNumber,
      sessionTag
    });

    totalDayCollected += amt;
    if (afterStaffClose) afterStaffCloseTotal += amt;
    if (afterVaultClose) afterVaultCloseTotal += amt;
    if (isAfterAnyClose) afterAnyCloseTotal += amt;
    else if (!unapprovedRolledOut) beforeCloseTotal += amt;

    if (isDirectCa || isOfficeVaultClosure || key === 'BRANCH_STAFF') continue;
    const entry = ensureStaffEntry(key, rawName);

    if (sessionTag === 'SESSION_1') {
      addToSessionTotals(entry.session1, amt, methodKind, false);
      entry.todayCollectedTotal += amt;
      entry.grossTotal += amt;
      entry.total += amt;
      if (methodKind === 'CASH') entry.cashTotal += amt;
      else {
        entry.digitalTotal += amt;
        if (methodKind === 'CA') {
          entry.caTotal += amt;
          pushSessionCaPayment(key, 1, p, false);
        } else entry.upiTotal += amt;
      }
    } else if (sessionTag === 'SESSION_2') {
      addToSessionTotals(entry.session2, amt, methodKind, false);
      if (methodKind === 'CA') {
        pushSessionCaPayment(key, 2, p, false);
      }
      if (!s2ClosedAt) {
        entry.postCloseNextDayTotal += amt;
      }
    } else {
      entry.postCloseNextDayTotal += amt;
    }

    if (
      lid &&
      methodKind === 'CASH' &&
      (sessionTag === 'SESSION_1' || sessionTag === 'SESSION_2') &&
      !/Held for later return/i.test(String(p.remarks || ''))
    ) {
      const savRetBy = (p.loanId as any)?.savingsReturnedBy;
      const savRetRole = savRetBy ? resolveUserRoleFromMap(savRetBy, userRoleById, byId) : '';
      const staffRefundInfo = sameDayStaffRefundByLoan.get(lid);
      const returnedByExplicitVault = Boolean(
        officeRefundSets.officeExplicitVaultPayIds.has(String(p._id)) ||
        (!isExplicitSettle && officeRefundSets.officeExplicitVaultLoanSet.has(lid)) ||
        ((p.loanId as any)?.savingsReturnSource === 'BRANCH_VAULT' && !staffRefundInfo?.explicitStaffSource)
      );
      const returnedByNonStaffLegacy = Boolean(savRetBy && (!savRetRole || savRetRole !== 'COLLECTION_STAFF') && !staffRefundInfo?.explicitStaffSource);
      const applicableRefund = returnedByExplicitVault || returnedByNonStaffLegacy
        ? 0
        : isExplicitSettle
        ? (sameDayAnyCashRefundByLoan.get(lid) || 0)
        : (staffRefundInfo?.amount || 0);
      if (applicableRefund > 0) {
        const prevMatch = cashSettlementSessionByLoan.get(lid);
        // Match explicit settlements or field-staff closure refunds; prefer explicit settlement or S2/latest closure payment
        if (!prevMatch || isExplicitSettle || sessionNumber >= prevMatch.sessionNumber) {
          cashSettlementSessionByLoan.set(lid, { staffKey: key, sessionNumber, refundAmt: applicableRefund });
        }
      }
    }
  }

  const deductedRefundTargetByLoan = new Map<string, { staffName: string; staffKey: string; sessionNumber: 1 | 2; deductedAmount: number }>();

  for (const [loanIdStr, target] of cashSettlementSessionByLoan.entries()) {
    if (!target || !(target.refundAmt > 0)) continue;
    const entry = result[target.staffKey];
    if (!entry) continue;
    const sessObj = target.sessionNumber === 2 ? entry.session2 : entry.session1;
    const ded = target.refundAmt;
    sessObj.savingsRefundDeduction += ded;
    sessObj.cashTotal -= ded;
    sessObj.total -= ded;
    if (target.sessionNumber === 1) {
      entry.savingsRefundDeduction += ded;
      entry.cashTotal -= ded;
      entry.total -= ded;
    }
    deductedRefundTargetByLoan.set(loanIdStr, {
      staffName: entry.staffName,
      staffKey: target.staffKey,
      sessionNumber: target.sessionNumber,
      deductedAmount: ded
    });
  }

  // Standalone /return-savings (no same-day payment) where Manager explicitly selected STAFF_HANDOVER
  const standaloneStaffRefundIds = Array.from(sameDayStaffRefundByLoan.entries())
    .filter(([lid, info]) => !cashSettlementSessionByLoan.has(lid) && info.explicitStaffSource && info.amount > 0)
    .map(([lid]) => lid);
  const allRefundLoanIds = Array.from(new Set(allRefundTxs.map((t) => String(t.relatedEntityId || '')).filter(Boolean)));
  const refundLoanDocs = allRefundLoanIds.length > 0
    ? await Loan.find({ _id: { $in: allRefundLoanIds } })
        .select('loanNumber customerId groupId assignedStaffId assignedStaffName savingsReturnMethod savingsReturnSource savingsReturnedBy')
        .populate('customerId', 'name phone')
        .populate('groupId', 'name groupCode staffId staffName')
        .lean()
    : [];
  const refundLoanMap = new Map<string, any>((refundLoanDocs as any[]).map((l) => [String(l._id), l]));

  for (const lid of standaloneStaffRefundIds) {
    const info = sameDayStaffRefundByLoan.get(lid);
    const lDoc = refundLoanMap.get(lid);
    if (!info || !lDoc) continue;
    if (vaultClosedAtRaw && info.createdMs > vaultClosedAtRaw.getTime()) continue;
    const sk = resolveStaffKey(lDoc, lDoc.groupId);
    if (!sk || !result[sk]) continue;
    const entry = result[sk];
    const s1ClosedAt = getClosedAtForKey(todaySession1ClosedAtMap, sk);
    const s2ClosedAt = getClosedAtForKey(todaySession2ClosedAtMap, sk);
    const targetSessNum: 1 | 2 = s1ClosedAt && info.createdMs > s1ClosedAt.getTime() ? 2 : 1;
    if (targetSessNum === 2 && s2ClosedAt && info.createdMs > s2ClosedAt.getTime()) continue;
    const sessObj = targetSessNum === 2 ? entry.session2 : entry.session1;
    const ded = info.amount;
    sessObj.savingsRefundDeduction += ded;
    sessObj.cashTotal -= ded;
    sessObj.total -= ded;
    if (targetSessNum === 1) {
      entry.savingsRefundDeduction += ded;
      entry.cashTotal -= ded;
      entry.total -= ded;
    }
    deductedRefundTargetByLoan.set(lid, {
      staffName: entry.staffName,
      staffKey: sk,
      sessionNumber: targetSessNum,
      deductedAmount: ded
    });
  }

  for (const entry of Object.values(result)) {
    for (const s of [entry.session1, entry.session2]) {
      s.submittableTotal = Math.max(0, Number(s.cashTotal || 0)) + Number(s.digitalTotal || 0);
      s.reimburseAmount = Math.max(0, -Number(s.cashTotal || 0));
    }
    entry.submittableTotal = Math.max(0, Number(entry.cashTotal || 0)) + Number(entry.digitalTotal || 0);
    entry.reimburseAmount = Math.max(0, -Number(entry.cashTotal || 0));
  }

  const savingsRefunds = allRefundTxs.map((stx: any) => {
    const lid = String(stx.relatedEntityId || '');
    const lDoc = refundLoanMap.get(lid);
    const dedInfo = deductedRefundTargetByLoan.get(lid);
    const creatorIdStr = stx.createdById ? String(stx.createdById._id || stx.createdById) : '';
    const issuedByName = (creatorIdStr && userNameMap.get(creatorIdStr)) || 'Branch Manager';
    const issuedByRole = resolveUserRoleFromMap(stx.createdById, userRoleById, byId) || '';
    const assignedStaffKey = lDoc ? (resolveStaffKey(lDoc, lDoc.groupId) || '') : '';
    const assignedStaffName =
      (assignedStaffKey && result[assignedStaffKey]?.staffName) ||
      lDoc?.assignedStaffName ||
      lDoc?.groupId?.staffName ||
      '—';
    const custObj = lDoc?.customerId && typeof lDoc.customerId === 'object' ? lDoc.customerId : null;
    const grpObj = lDoc?.groupId && typeof lDoc.groupId === 'object' ? lDoc.groupId : null;
    const acctType = stx.accountType || 'CASH';
    const recordedDt = stx.createdAt ? new Date(stx.createdAt) : startOfDay;
    const afterVault = Boolean(vaultClosedAtRaw && recordedDt.getTime() > vaultClosedAtRaw.getTime());
    const effSource: 'STAFF_HANDOVER' | 'BRANCH_VAULT' | 'BANK_CA' =
      acctType !== 'CASH'
        ? 'BANK_CA'
        : dedInfo && dedInfo.deductedAmount > 0
        ? 'STAFF_HANDOVER'
        : 'BRANCH_VAULT';
    return {
      id: String(stx._id),
      loanId: lid,
      loanNumber: lDoc?.loanNumber || stx.vNo || '',
      customerName: custObj?.name || 'Customer',
      customerPhone: custObj?.phone || '',
      groupName: grpObj?.name || String(stx.category || '').replace(/^SAVINGS RETURN REFUND\s*-\s*/i, '') || 'Group',
      assignedStaffName,
      assignedStaffKey,
      issuedByName,
      issuedByRole,
      accountType: acctType,
      paymentMethod: lDoc?.savingsReturnMethod || (acctType === 'BANK' ? 'BANK_TRANSFER' : 'CASH'),
      amount: Number(stx.amount || 0),
      recordedAt: recordedDt,
      afterVaultClose: afterVault,
      savingsReturnSource: effSource,
      deductedFromStaff: Boolean(dedInfo && dedInfo.deductedAmount > 0),
      deductedStaffName: dedInfo?.staffName || '',
      deductedSessionNumber: dedInfo?.sessionNumber || null,
      deductedAmount: dedInfo?.deductedAmount || 0
    };
  });
  savingsRefunds.sort((a, b) => new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime());

  const officeCounterPre = breakdownPayments.filter((p) => p.sessionTag === 'OFFICE_COUNTER' && !p.afterVaultClose);
  const officeCounterPost = breakdownPayments.filter((p) => p.staffKey === 'OFFICE_COUNTER' && p.afterVaultClose);
  const directCaPre = breakdownPayments.filter((p) => Boolean(p.directToOfficeCa) && !p.afterVaultClose);
  const vaultRefundPre = savingsRefunds.filter((r) => r.savingsReturnSource === 'BRANCH_VAULT' && !r.afterVaultClose);
  const vaultRefundPost = savingsRefunds.filter((r) => r.savingsReturnSource === 'BRANCH_VAULT' && r.afterVaultClose);
  const officeCounterCashTotal = officeCounterPre.reduce((s, p) => s + Number(p.amount || 0), 0);
  const vaultRefundTotal = vaultRefundPre.reduce((s, r) => s + Number(r.amount || 0), 0);
  const officeSummary = {
    officeCounterCount: officeCounterPre.length,
    officeCounterCashTotal,
    directOfficeCaCount: directCaPre.length,
    directOfficeCaTotal: directCaPre.reduce((s, p) => s + Number(p.amount || 0), 0),
    vaultRefundCount: vaultRefundPre.length,
    vaultRefundTotal,
    postCloseOfficeCounterTotal: officeCounterPost.reduce((s, p) => s + Number(p.amount || 0), 0),
    postCloseVaultRefundTotal: vaultRefundPost.reduce((s, r) => s + Number(r.amount || 0), 0),
    netOfficeCashImpact: officeCounterCashTotal - vaultRefundTotal
  };

  breakdownPayments.sort((a, b) => new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime());

  return {
    staffTotals: result,
    sessionCaPayments,
    collectionBreakdown: {
      vaultClosedAt: vaultClosedAtRaw,
      vaultClosedByName,
      totalDayCollected,
      beforeCloseTotal,
      afterAnyCloseTotal,
      afterStaffCloseTotal,
      afterVaultCloseTotal,
      carriedInTotal: carriedInEntries.reduce((s, e) => s + Number(e.amount || 0), 0),
      carriedInPayments: carriedInEntries,
      payments: breakdownPayments,
      savingsRefunds,
      officeSummary
    }
  };
}

export async function validateStaffCashCoversSavingsRefund(opts: {
  branchId: any;
  loan: any;
  transactionDate: Date;
  refundAmt: number;
  currentCashInflow?: number;
  allowNegativeOutOfPocket?: boolean;
}): Promise<void> {
  const { branchId, loan, transactionDate, refundAmt, currentCashInflow = 0, allowNegativeOutOfPocket = false } = opts;
  if (!(refundAmt > 0)) return;
  const dateKey = new Date(transactionDate || Date.now()).toISOString().split('T')[0];
  const startOfDay = new Date(`${dateKey}T00:00:00.000Z`);
  const endOfDay = new Date(`${dateKey}T23:59:59.999Z`);
  const resolver = await buildBranchStaffResolver(branchId);
  const staffKey = resolver.resolveStaffKey(loan, loan?.groupId);
  if (!staffKey || !resolver.byNormName.has(staffKey)) {
    const err: any = new Error('Cannot deduct savings refund from staff handover: loan is not assigned to an active field collection staff. Choose "Paid from Branch Vault" instead.');
    err.statusCode = 400;
    throw err;
  }
  const { staffTotals } = await computeStaffAndDayBreakdown(branchId, startOfDay, endOfDay);
  const entry =
    staffTotals[staffKey] ||
    lookupUnambiguousStaffEntry(
      Object.entries(staffTotals).map(([k, v]) => [k, v] as [string, StaffDaySummary]),
      staffKey
    );
  if (entry?.s2ClosedAt) {
    const err: any = new Error(`Cannot deduct ₹${refundAmt.toLocaleString('en-IN')} from ${entry.staffName}'s handover: Session #1 and Session #2 on ${dateKey} are already approved. Choose "Paid from Branch Vault" instead.`);
    err.statusCode = 400;
    throw err;
  }
  const activeSessNum: 1 | 2 = entry?.s1ClosedAt ? 2 : 1;
  const activeSess = activeSessNum === 2 ? entry?.session2 : entry?.session1;
  const availableCash = Number(activeSess?.cashTotal || 0) + Math.max(0, Number(currentCashInflow || 0));
  if (!allowNegativeOutOfPocket && availableCash + 0.001 < refundAmt) {
    const err: any = new Error(
      `Cannot deduct ₹${refundAmt.toLocaleString('en-IN')} from ${entry?.staffName || staffKey}'s Session #${activeSessNum} cash handover: available cash is only ₹${Math.max(0, availableCash).toLocaleString('en-IN')}. Choose "Paid from Branch Vault" instead.`
    );
    err.statusCode = 400;
    throw err;
  }
}

async function computeStaffCollectedTotalsForDate(
  branchId: any,
  startOfDay: Date,
  endOfDay: Date
) {
  const { staffTotals } = await computeStaffAndDayBreakdown(branchId, startOfDay, endOfDay);
  return staffTotals;
}

// Denominations endpoints (Accessible via either 'cashbook' or 'collections')
router.get('/denominations', async (req: Request, res: Response) => {
  try {
    if (req.headers['x-force-refresh'] === '1') {
      dailyClosingCache.clear();
    }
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
      const [ledger, doc, breakdown, branchDoc] = await Promise.all([
        getFullDailyLedger(branch._id, dateKey, true, branch.code),
        Denomination.findOne({
          ...(branch._id ? { branchId: branch._id } : {}),
          date: { $gte: startOfDay, $lte: endOfDay }
        }).lean(),
        computeStaffAndDayBreakdown(branch._id, startOfDay, endOfDay),
        branch._id
          ? withPrimary(() =>
              Branch.findById(branch._id)
                .select('bankBalance currentAccounts caUpdatedAt manualCaUpdatedAt')
                .lean()
            )
          : Promise.resolve(null)
      ]);

      const cas = Array.isArray((branchDoc as any)?.currentAccounts) ? (branchDoc as any).currentAccounts : [];
      const liveBranchCaBalance =
        cas.length > 0
          ? cas.reduce((s: number, c: any) => s + (Number(c.balance) || 0), 0)
          : Number((branchDoc as any)?.bankBalance || 0);

      const fullLedgerClosingBalance = ledger.closingBalance;
      let effectiveVaultClosedAt: Date | null = (doc as any)?.vaultClosedAt
        ? new Date((doc as any).vaultClosedAt)
        : null;
      if (
        !effectiveVaultClosedAt &&
        (doc as any)?.isTallied &&
        Number((doc as any)?.totalCounted || 0) > 0 &&
        Math.abs(Number((doc as any).totalCounted) - fullLedgerClosingBalance) >= 1 &&
        (doc as any)?.updatedAt
      ) {
        effectiveVaultClosedAt = new Date((doc as any).updatedAt);
      }

      let postCloseVaultNet = 0;
      let postCloseVaultCredits = 0;
      let postCloseVaultDebits = 0;
      if (effectiveVaultClosedAt) {
        const delta = await computePostCloseVaultDelta(
          branch._id,
          dateKey,
          branch.code,
          effectiveVaultClosedAt
        );
        postCloseVaultNet = delta.postCloseVaultNet;
        postCloseVaultCredits = delta.postCloseVaultCredits;
        postCloseVaultDebits = delta.postCloseVaultDebits;

        if (!(doc as any)?.vaultClosedAt && postCloseVaultNet !== 0 && breakdown.collectionBreakdown) {
          const closeMs = effectiveVaultClosedAt.getTime();
          breakdown.collectionBreakdown.vaultClosedAt = effectiveVaultClosedAt;
          for (const bp of breakdown.collectionBreakdown.payments || []) {
            if (new Date(bp.recordedAt).getTime() > closeMs) {
              bp.afterVaultClose = true;
              bp.isAfterAnyClose = true;
            }
          }
        }
      }

      const vaultExpectedBalance =
        dateKey >= FULL_VAULT_FREEZE_START_DATE
          ? fullLedgerClosingBalance
          : (fullLedgerClosingBalance - postCloseVaultNet);

      let unfrozenClosingBalance = vaultExpectedBalance;
      if (effectiveVaultClosedAt && dateKey >= FULL_VAULT_FREEZE_START_DATE && dateKey >= todayDateKey) {
        const unfrozenTx = await computeSingleDayTransactions(branch._id, dateKey, branch.code, true, undefined, { overrideVaultClosedAt: new Date() });
        unfrozenClosingBalance = (ledger.openingBalance || 0) + unfrozenTx.totalCredits - unfrozenTx.totalDebits;
      }
      const pendingRecloseNet = unfrozenClosingBalance - vaultExpectedBalance;

      let effectiveCaAcc = doc ? Number((doc as any).caAcc || 0) : 0;
      let caAutoSynced = false;
      if (dateKey >= todayDateKey) {
        const caUpdatedAt = (branchDoc as any)?.caUpdatedAt ? new Date((branchDoc as any).caUpdatedAt) : null;
        const manualCaUpdatedAt = (branchDoc as any)?.manualCaUpdatedAt ? new Date((branchDoc as any).manualCaUpdatedAt) : null;
        const docUpdatedAt = (doc as any)?.updatedAt ? new Date((doc as any).updatedAt) : null;
        const docVaultClosedAt = (doc as any)?.vaultClosedAt ? new Date((doc as any).vaultClosedAt) : null;

        if (!doc) {
          effectiveCaAcc = liveBranchCaBalance;
          caAutoSynced = liveBranchCaBalance !== 0;
        } else if (!docVaultClosedAt) {
          if (
            (caUpdatedAt && (!docUpdatedAt || caUpdatedAt.getTime() >= docUpdatedAt.getTime()) && effectiveCaAcc !== liveBranchCaBalance) ||
            (effectiveCaAcc === 0 && liveBranchCaBalance > 0)
          ) {
            effectiveCaAcc = liveBranchCaBalance;
            caAutoSynced = true;
          }
        } else if (
          dateKey >= todayDateKey &&
          manualCaUpdatedAt &&
          manualCaUpdatedAt.getTime() > docVaultClosedAt.getTime()
        ) {
          effectiveCaAcc = liveBranchCaBalance;
          caAutoSynced = true;
        }
      }

      let patchedDoc = doc ? { ...(doc as any) } : null;
      if (patchedDoc) {
        patchedDoc.caAcc = effectiveCaAcc;
        const pCash = Number(patchedDoc.totalPhysicalCash || 0);
        const pSb = Number(patchedDoc.sbAcc || 0);
        patchedDoc.totalCounted = pCash + pSb + effectiveCaAcc;
        patchedDoc.systemBalance = vaultExpectedBalance;
        patchedDoc.variance = patchedDoc.totalCounted - vaultExpectedBalance;
        patchedDoc.isTallied = Math.abs(patchedDoc.variance) < 1;
        patchedDoc.postCloseVaultNet = postCloseVaultNet;
      }

      let pendingStaffCaTotal = 0;
      let approvedStaffCaTotal = 0;
      const savedStaffDenoms = Array.isArray((doc as any)?.staffDenominations) ? (doc as any).staffDenominations : [];
      for (const [staffK, info] of Object.entries(breakdown.staffTotals || {})) {
        for (const sNum of [1, 2] as const) {
          const sessCa = Number((sNum === 2 ? info.session2?.caTotal : info.session1?.caTotal) || 0);
          if (sessCa <= 0) continue;
          const savedEntry = savedStaffDenoms.find(
            (sd: any) =>
              isSameOrUnambiguousSingleWordStaff(normalizeStaffNameKey(sd.staffName), staffK) &&
              (Number(sd.sessionNumber || 1) === 2 ? 2 : 1) === sNum
          );
          if (savedEntry?.approvalStatus === 'APPROVED') {
            approvedStaffCaTotal += sessCa;
          } else {
            pendingStaffCaTotal += sessCa;
          }
        }
      }

      return {
        branch,
        closingBalance: vaultExpectedBalance,
        unfrozenClosingBalance,
        pendingRecloseNet,
        fullLedgerClosingBalance,
        postCloseVaultNet,
        postCloseVaultCredits,
        postCloseVaultDebits,
        liveBranchCaBalance,
        pendingStaffCaTotal,
        approvedStaffCaTotal,
        caAutoSynced,
        effectiveCaAcc,
        doc: patchedDoc,
        staffExpected: breakdown.staffTotals,
        collectionBreakdown: breakdown.collectionBreakdown
      };
    });

    const isCollectionStaffUser = req.user?.role === 'COLLECTION_STAFF';
    const userNormName = normalizeStaffNameKey(req.user?.name || req.user?.username);

    const rawPayments = perBranch.flatMap(r => r.collectionBreakdown?.payments || []);
    const visiblePayments = isCollectionStaffUser
      ? rawPayments.filter(p => isSameOrUnambiguousSingleWordStaff(p.staffKey, userNormName))
      : rawPayments;
    visiblePayments.sort((a, b) => new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime());

    const rawCarriedInPayments = perBranch.flatMap(r => (r.collectionBreakdown as any)?.carriedInPayments || []);
    const visibleCarriedIn = isCollectionStaffUser
      ? rawCarriedInPayments.filter((p: any) => isSameOrUnambiguousSingleWordStaff(p.staffKey, userNormName))
      : rawCarriedInPayments;
    visibleCarriedIn.sort((a: any, b: any) => new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime());

    const rawSavingsRefunds = perBranch.flatMap(r => (r.collectionBreakdown as any)?.savingsRefunds || []);
    const visibleSavingsRefunds = isCollectionStaffUser
      ? rawSavingsRefunds.filter((sr: any) => isSameOrUnambiguousSingleWordStaff(sr.deductedStaffName ? normalizeStaffNameKey(sr.deductedStaffName) : sr.assignedStaffKey, userNormName))
      : rawSavingsRefunds;
    visibleSavingsRefunds.sort((a: any, b: any) => new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime());

    const mergedBreakdown = {
      vaultClosedAt: perBranch.length === 1 ? (perBranch[0].collectionBreakdown?.vaultClosedAt || null) : null,
      vaultClosedByName: perBranch.length === 1 ? (perBranch[0].collectionBreakdown?.vaultClosedByName || '') : '',
      totalDayCollected: visiblePayments.reduce((s, p) => s + p.amount, 0),
      beforeCloseTotal: visiblePayments.filter(p => !p.isAfterAnyClose && !p.unapprovedRolledOut).reduce((s, p) => s + p.amount, 0),
      unapprovedRolloutTotal: visiblePayments.filter(p => Boolean(p.unapprovedRolledOut)).reduce((s, p) => s + p.amount, 0),
      afterAnyCloseTotal: visiblePayments.filter(p => p.isAfterAnyClose).reduce((s, p) => s + p.amount, 0),
      afterStaffCloseTotal: visiblePayments.filter(p => p.afterStaffClose).reduce((s, p) => s + p.amount, 0),
      afterVaultCloseTotal: visiblePayments.filter(p => p.afterVaultClose).reduce((s, p) => s + p.amount, 0),
      carriedInTotal: visibleCarriedIn.reduce((s: number, p: any) => s + p.amount, 0),
      carriedInPayments: visibleCarriedIn,
      directOfficeCaTotal: visiblePayments.filter(p => Boolean(p.directToOfficeCa)).reduce((s, p) => s + p.amount, 0),
      directOfficeCaCount: visiblePayments.filter(p => Boolean(p.directToOfficeCa)).length,
      payments: visiblePayments,
      savingsRefunds: visibleSavingsRefunds,
      savingsRefundSummary: {
        count: visibleSavingsRefunds.length,
        totalAmount: visibleSavingsRefunds.reduce((s: number, r: any) => s + Number(r.amount || 0), 0),
        staffDeductedTotal: visibleSavingsRefunds.reduce((s: number, r: any) => s + Number(r.deductedAmount || 0), 0),
        branchVaultTotal: visibleSavingsRefunds.filter((r: any) => r.savingsReturnSource === 'BRANCH_VAULT').reduce((s: number, r: any) => s + Number(r.amount || 0), 0),
        bankTotal: visibleSavingsRefunds.filter((r: any) => r.savingsReturnSource === 'BANK_CA').reduce((s: number, r: any) => s + Number(r.amount || 0), 0)
      },
      officeSummary: isCollectionStaffUser
        ? undefined
        : perBranch.reduce(
            (acc, r) => {
              const os: any = (r.collectionBreakdown as any)?.officeSummary;
              if (!os) return acc;
              acc.officeCounterCount += Number(os.officeCounterCount || 0);
              acc.officeCounterCashTotal += Number(os.officeCounterCashTotal || 0);
              acc.directOfficeCaCount += Number(os.directOfficeCaCount || 0);
              acc.directOfficeCaTotal += Number(os.directOfficeCaTotal || 0);
              acc.vaultRefundCount += Number(os.vaultRefundCount || 0);
              acc.vaultRefundTotal += Number(os.vaultRefundTotal || 0);
              acc.postCloseOfficeCounterTotal += Number(os.postCloseOfficeCounterTotal || 0);
              acc.postCloseVaultRefundTotal += Number(os.postCloseVaultRefundTotal || 0);
              acc.netOfficeCashImpact += Number(os.netOfficeCashImpact || 0);
              return acc;
            },
            {
              officeCounterCount: 0,
              officeCounterCashTotal: 0,
              directOfficeCaCount: 0,
              directOfficeCaTotal: 0,
              vaultRefundCount: 0,
              vaultRefundTotal: 0,
              postCloseOfficeCounterTotal: 0,
              postCloseVaultRefundTotal: 0,
              netOfficeCashImpact: 0
            }
          )
    };

    const currentSystemBalance = perBranch.reduce((s, r) => s + (r.closingBalance || 0), 0);
    const unfrozenClosingBalance = perBranch.reduce((s, r) => s + (r.unfrozenClosingBalance ?? r.closingBalance ?? 0), 0);
    const pendingRecloseNet = perBranch.reduce((s, r) => s + (r.pendingRecloseNet || 0), 0);
    const fullLedgerClosingBalance = perBranch.reduce((s, r) => s + (r.fullLedgerClosingBalance || 0), 0);
    const postCloseVaultNet = perBranch.reduce((s, r) => s + (r.postCloseVaultNet || 0), 0);
    const postCloseVaultCredits = perBranch.reduce((s, r) => s + (r.postCloseVaultCredits || 0), 0);
    const postCloseVaultDebits = perBranch.reduce((s, r) => s + (r.postCloseVaultDebits || 0), 0);
    const liveBranchCaBalance = perBranch.reduce((s, r) => s + (r.liveBranchCaBalance || 0), 0);
    const pendingStaffCaTotal = perBranch.reduce((s, r) => s + (r.pendingStaffCaTotal || 0), 0);
    const approvedStaffCaTotal = perBranch.reduce((s, r) => s + (r.approvedStaffCaTotal || 0), 0);
    const caAutoSynced = perBranch.some(r => r.caAutoSynced);

    const mergeSess = (a: StaffSessionBreakdown, b: StaffSessionBreakdown): StaffSessionBreakdown => {
      const baseCash = Number(a.cashTotal || 0) + Number(b.cashTotal || 0);
      const baseDigital = Number(a.digitalTotal || 0) + Number(b.digitalTotal || 0);
      return {
        sessionNumber: a.sessionNumber,
        unlocked: a.unlocked || b.unlocked,
        grossTotal: (a.grossTotal || 0) + (b.grossTotal || 0),
        savingsRefundDeduction: (a.savingsRefundDeduction || 0) + (b.savingsRefundDeduction || 0),
        total: a.total + b.total,
        submittableTotal: Math.max(0, baseCash) + baseDigital,
        reimburseAmount: Math.max(0, -baseCash),
        todayCollectedTotal: a.todayCollectedTotal + b.todayCollectedTotal,
        carriedForwardTotal: a.carriedForwardTotal + b.carriedForwardTotal,
        cashTotal: baseCash,
        caTotal: a.caTotal + b.caTotal,
        upiTotal: a.upiTotal + b.upiTotal,
        digitalTotal: baseDigital,
        closedAt: a.closedAt || b.closedAt
      };
    };

    const mergedStaffExpected: Record<string, StaffDaySummary> = {};
    for (const r of perBranch) {
      for (const [k, v] of Object.entries(r.staffExpected || {})) {
        if (!mergedStaffExpected[k]) {
          mergedStaffExpected[k] = {
            ...v,
            session1: { ...v.session1 },
            session2: { ...v.session2 }
          };
        } else {
          mergedStaffExpected[k].grossTotal = (mergedStaffExpected[k].grossTotal || 0) + (v.grossTotal || 0);
          mergedStaffExpected[k].savingsRefundDeduction = (mergedStaffExpected[k].savingsRefundDeduction || 0) + (v.savingsRefundDeduction || 0);
          mergedStaffExpected[k].total += v.total;
          mergedStaffExpected[k].todayCollectedTotal += v.todayCollectedTotal;
          mergedStaffExpected[k].carriedForwardTotal += v.carriedForwardTotal;
          mergedStaffExpected[k].postCloseNextDayTotal += v.postCloseNextDayTotal;
          mergedStaffExpected[k].cashTotal += v.cashTotal;
          mergedStaffExpected[k].caTotal += v.caTotal;
          mergedStaffExpected[k].upiTotal += v.upiTotal;
          mergedStaffExpected[k].digitalTotal += v.digitalTotal;
          mergedStaffExpected[k].s1ClosedAt = mergedStaffExpected[k].s1ClosedAt || v.s1ClosedAt;
          mergedStaffExpected[k].s2ClosedAt = mergedStaffExpected[k].s2ClosedAt || v.s2ClosedAt;
          mergedStaffExpected[k].closedAt = mergedStaffExpected[k].s2ClosedAt || mergedStaffExpected[k].s1ClosedAt;
          mergedStaffExpected[k].session1 = mergeSess(mergedStaffExpected[k].session1, v.session1);
          mergedStaffExpected[k].session2 = mergeSess(mergedStaffExpected[k].session2, v.session2);
          mergedStaffExpected[k].submittableTotal =
            Math.max(0, mergedStaffExpected[k].cashTotal) + mergedStaffExpected[k].digitalTotal;
          mergedStaffExpected[k].reimburseAmount = Math.max(0, -mergedStaffExpected[k].cashTotal);
        }
      }
    }

    if (perBranch.length === 1) {
      let denom: any = perBranch[0].doc;
      const effCa = perBranch[0].effectiveCaAcc;
      if (!denom) {
        denom = {
          branchId: targetBranchId,
          date: startOfDay,
          notes500: 0, notes200: 0, notes100: 0, notes50: 0, notes20: 0, notes10: 0,
          coins: 0, sbAcc: 0, caAcc: effCa, staffDenominations: [],
          totalPhysicalCash: 0, totalCounted: effCa,
          systemBalance: currentSystemBalance,
          variance: effCa - currentSystemBalance,
          isTallied: Math.abs(effCa - currentSystemBalance) < 1,
          postCloseVaultNet
        };
      }
      res.json({
        success: true,
        denomination: denom,
        currentSystemBalance,
        unfrozenClosingBalance,
        pendingRecloseNet,
        fullLedgerClosingBalance,
        postCloseVaultNet,
        postCloseVaultCredits,
        postCloseVaultDebits,
        liveBranchCaBalance,
        pendingStaffCaTotal,
        approvedStaffCaTotal,
        caAutoSynced,
        staffExpectedCollections: mergedStaffExpected,
        collectionBreakdown: mergedBreakdown,
        isConsolidated: false
      });
      return;
    }

    const docs = perBranch.map(r => r.doc).filter(Boolean) as any[];
    const sumField = (f: string) => docs.reduce((s, d) => s + (Number(d[f]) || 0), 0);
    const totalPhysicalCash = sumField('totalPhysicalCash');
    const sbAccSum = sumField('sbAcc');
    const caAccSum = perBranch.reduce((s, r) => s + (Number(r.effectiveCaAcc) || 0), 0);
    const totalCounted = totalPhysicalCash + sbAccSum + caAccSum;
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
      sbAcc: sbAccSum,
      caAcc: caAccSum,
      staffDenominations: docs.flatMap(d => d.staffDenominations || []),
      totalPhysicalCash,
      totalCounted,
      systemBalance: currentSystemBalance,
      variance,
      isTallied: Math.abs(variance) < 1,
      postCloseVaultNet
    };

    res.json({
      success: true,
      denomination: denom,
      currentSystemBalance,
      unfrozenClosingBalance,
      pendingRecloseNet,
      fullLedgerClosingBalance,
      postCloseVaultNet,
      postCloseVaultCredits,
      postCloseVaultDebits,
      liveBranchCaBalance,
      pendingStaffCaTotal,
      approvedStaffCaTotal,
      caAutoSynced,
      staffExpectedCollections: mergedStaffExpected,
      collectionBreakdown: mergedBreakdown,
      isConsolidated: true
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

const resolveStaffSnapshot = async (staffId?: any, staffName?: any): Promise<{ staffId: any; staffName: string }> => {
  const cleanId = staffId && staffId !== 'undefined' && staffId !== 'null' ? String(staffId).trim() : '';
  const cleanName = String(staffName || '').trim();
  if (cleanId && /^[0-9a-fA-F]{24}$/.test(cleanId)) {
    const userDoc: any = await withPrimary(() => User.findById(cleanId).select('_id name username').lean());
    if (!userDoc) {
      const err: any = new Error('Selected staff member was not found');
      err.statusCode = 404;
      throw err;
    }
    return { staffId: userDoc._id, staffName: String(userDoc.name || userDoc.username || cleanName).trim() };
  }
  return { staffId: null, staffName: cleanName };
};

async function executeSaveDenomination(params: {
  branchId: any;
  dateKey: string;
  body: any;
  actingUser: { id?: any; name?: string; username?: string; role?: string };
}) {
  const { branchId, dateKey, body, actingUser } = params;
  const {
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
  } = body || {};

  const startOfDay = new Date(`${dateKey}T00:00:00.000Z`);
  const endOfDay = new Date(`${dateKey}T23:59:59.999Z`);

  const updated = await withTenant(branchId, async () => {
    const [ledger, expectedMap, existingDoc] = await Promise.all([
      getFullDailyLedger(branchId, dateKey),
      computeStaffCollectedTotalsForDate(branchId, startOfDay, endOfDay),
      Denomination.findOne({ branchId, date: { $gte: startOfDay, $lte: endOfDay } })
    ]);
    const fullClosingBalance = ledger.closingBalance;
    const nowVc = new Date();
    let fullUnfrozenClosingBalance = fullClosingBalance;
    if (dateKey >= FULL_VAULT_FREEZE_START_DATE && existingDoc?.vaultClosedAt) {
      const unfrozenTx = await computeSingleDayTransactions(branchId, dateKey, undefined, true, undefined, { overrideVaultClosedAt: nowVc });
      fullUnfrozenClosingBalance = (ledger.openingBalance || 0) + unfrozenTx.totalCredits - unfrozenTx.totalDebits;
    }
    const isCollectionStaffUser = actingUser?.role === 'COLLECTION_STAFF';
    const userNormName = normalizeStaffNameKey(actingUser?.name || actingUser?.username);

    const n500 = staffOnly && existingDoc ? (existingDoc.notes500 || 0) : Number(notes500);
    const n200 = staffOnly && existingDoc ? (existingDoc.notes200 || 0) : Number(notes200);
    const n100 = staffOnly && existingDoc ? (existingDoc.notes100 || 0) : Number(notes100);
    const n50 = staffOnly && existingDoc ? (existingDoc.notes50 || 0) : Number(notes50);
    const n20 = staffOnly && existingDoc ? (existingDoc.notes20 || 0) : Number(notes20);
    const n10 = staffOnly && existingDoc ? (existingDoc.notes10 || 0) : Number(notes10);
    const nCoins = staffOnly && existingDoc ? (existingDoc.coins || 0) : Number(coins);
    const nSb = staffOnly && existingDoc ? (existingDoc.sbAcc || 0) : Number(sbAcc);
    const nCa = staffOnly && existingDoc ? (existingDoc.caAcc || 0) : Number(caAcc);

    const vaultNums = [n500, n200, n100, n50, n20, n10, nCoins, nSb, nCa];
    if (!staffOnly && vaultNums.some((v) => !Number.isFinite(v) || v < 0)) {
      const err: any = new Error('Vault denomination note counts, coins, and bank balances cannot be negative.');
      err.statusCode = 400;
      throw err;
    }

    const physicalCash =
      (n500 * 500) +
      (n200 * 200) +
      (n100 * 100) +
      (n50 * 50) +
      (n20 * 20) +
      (n10 * 10) +
      nCoins;

    const totalCounted = physicalCash + nSb + nCa;

    let postCloseVaultNet = 0;
    let systemBalance = fullClosingBalance;
    let nextVaultClosedAt: Date | undefined = existingDoc?.vaultClosedAt;

    if (existingDoc?.vaultClosedAt) {
      const matchesFrozenOrUnfrozen =
        Math.abs(totalCounted - fullClosingBalance) < 1 ||
        Math.abs(totalCounted - fullUnfrozenClosingBalance) < 1;
      if (!staffOnly && !isCollectionStaffUser && (matchesFrozenOrUnfrozen || body?.recloseVault === true || body?.certifyVault === true)) {
        nextVaultClosedAt = nowVc;
        postCloseVaultNet = 0;
        systemBalance = dateKey >= FULL_VAULT_FREEZE_START_DATE ? fullUnfrozenClosingBalance : fullClosingBalance;
      } else {
        const delta = await computePostCloseVaultDelta(branchId, dateKey, undefined, new Date(existingDoc.vaultClosedAt));
        postCloseVaultNet = delta.postCloseVaultNet;
        systemBalance = dateKey >= FULL_VAULT_FREEZE_START_DATE
          ? fullClosingBalance
          : (fullClosingBalance - postCloseVaultNet);
      }
    } else if (
      existingDoc?.isTallied &&
      Number(existingDoc?.totalCounted || 0) > 0 &&
      Math.abs(Number(existingDoc.totalCounted) - fullClosingBalance) >= 1 &&
      existingDoc?.updatedAt
    ) {
      const preservedCloseAt = new Date(existingDoc.updatedAt);
      if (!staffOnly && !isCollectionStaffUser && (Math.abs(totalCounted - fullClosingBalance) < 1 || body?.recloseVault === true)) {
        nextVaultClosedAt = new Date();
        postCloseVaultNet = 0;
        systemBalance = fullClosingBalance;
      } else {
        nextVaultClosedAt = preservedCloseAt;
        const delta = await computePostCloseVaultDelta(branchId, dateKey, undefined, preservedCloseAt);
        postCloseVaultNet = delta.postCloseVaultNet;
        systemBalance = fullClosingBalance - postCloseVaultNet;
      }
    } else if (
      !staffOnly &&
      !isCollectionStaffUser &&
      totalCounted > 0 &&
      (Math.abs(totalCounted - fullClosingBalance) < 1 || body?.recloseVault === true || body?.certifyVault === true)
    ) {
      nextVaultClosedAt = new Date();
    }

    const variance = totalCounted - systemBalance;
    const isTallied = Math.abs(variance) < 1;

    if (body?.sessionNumber !== undefined && body?.sessionNumber !== null && String(body.sessionNumber).trim() !== '') {
      parseStrictSessionNumber(body.sessionNumber);
    }

    const resolveExpectedEntry = (rawName: string) => {
      const key = normalizeStaffNameKey(rawName);
      if (expectedMap[key]) return expectedMap[key];
      return lookupUnambiguousStaffEntry(Object.entries(expectedMap), key) || null;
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
        const sess = Number(s.sessionNumber || 1) === 2 ? 2 : 1;
        existingMap.set(`${normalizeStaffNameKey(s.staffName)}::${sess}`, s.toObject ? s.toObject() : s);
      }
    }

    const incomingList = vaultOnly ? [] : (Array.isArray(staffDenominations) ? staffDenominations : []);
    const staffMap = new Map<string, any>(existingMap);

    for (const incoming of incomingList) {
      const key = normalizeStaffNameKey(incoming.staffName);
      if (!key) continue;
      const sessNum: 1 | 2 = parseStrictSessionNumber(
        incoming.sessionNumber !== undefined && incoming.sessionNumber !== null && String(incoming.sessionNumber).trim() !== ''
          ? incoming.sessionNumber
          : body?.sessionNumber
      );
      const mapKey = `${key}::${sessNum}`;

      if (isCollectionStaffUser) {
        const isOwnEntry = isSameOrUnambiguousSingleWordStaff(key, userNormName);
        if (!isOwnEntry) {
          const err: any = new Error(`You can only submit denomination handover for your own account (${actingUser?.name}).`);
          err.statusCode = 403;
          throw err;
        }
      }

      if (sessNum === 2) {
        const s1Entry = staffMap.get(`${key}::1`) || existingMap.get(`${key}::1`);
        if (!s1Entry || s1Entry.approvalStatus !== 'APPROVED') {
          const err: any = new Error(
            `Session #1 handover for ${incoming.staffName} must be approved before submitting Session #2.`
          );
          err.statusCode = 400;
          throw err;
        }
      }

      const existingEntry = existingMap.get(mapKey);
      if (isCollectionStaffUser && existingEntry?.approvalStatus === 'APPROVED') {
        const err: any = new Error(`Your Session #${sessNum} denomination handover for ${dateKey} is already approved by ${existingEntry.approvedByName || 'Manager'} and cannot be altered.`);
        err.statusCode = 400;
        throw err;
      }

      const incomingCounts = [
        Number(incoming.notes500 || 0),
        Number(incoming.notes200 || 0),
        Number(incoming.notes100 || 0),
        Number(incoming.notes50 || 0),
        Number(incoming.notes20 || 0),
        Number(incoming.notes10 || 0),
        Number(incoming.coins || 0),
        Number(incoming.sbAcc || 0),
        Number(incoming.caAcc || 0)
      ];
      if (incomingCounts.some((v) => !Number.isFinite(v) || v < 0)) {
        const err: any = new Error(`Staff denomination note/coin counts and balances for ${incoming.staffName} cannot be negative.`);
        err.statusCode = 400;
        throw err;
      }

      const entryTotal = computeEntryTotal(incoming);
      const expectedEntryObj = resolveExpectedEntry(incoming.staffName);
      const expectedSessObj = sessNum === 2 ? expectedEntryObj?.session2 : expectedEntryObj?.session1;
      const expectedTotal = Number(expectedSessObj?.total ?? (sessNum === 1 ? expectedEntryObj?.total : 0) ?? 0);
      const expectedCashTotal = Number(expectedSessObj?.cashTotal ?? (sessNum === 1 ? expectedEntryObj?.cashTotal : 0) ?? 0);
      const expectedDigitalTotal = Number(expectedSessObj?.digitalTotal ?? (sessNum === 1 ? expectedEntryObj?.digitalTotal : 0) ?? 0);
      const expectedSubmittableTotal = expectedCashTotal < 0 ? expectedDigitalTotal : expectedTotal;
      const expectedCaTotal = Number(expectedSessObj?.caTotal ?? (sessNum === 1 ? expectedEntryObj?.caTotal : 0) ?? 0);
      const enteredCaAcc = Number(incoming.caAcc || 0);
      const physicalSubmitted =
        (Number(incoming.notes500 || 0) * 500) +
        (Number(incoming.notes200 || 0) * 200) +
        (Number(incoming.notes100 || 0) * 100) +
        (Number(incoming.notes50 || 0) * 50) +
        (Number(incoming.notes20 || 0) * 20) +
        (Number(incoming.notes10 || 0) * 10) +
        Number(incoming.coins || 0);

      if (isCollectionStaffUser || entryTotal > 0 || Boolean((incoming as any)?.explicitSubmit)) {
        if (expectedCashTotal < 0 && physicalSubmitted > 0) {
          const err: any = new Error(
            `Session #${sessNum} cash handover for ${incoming.staffName} is negative (Office owes ₹${Math.abs(expectedCashTotal).toLocaleString('en-IN')}). Submit ₹0 cash notes.`
          );
          err.statusCode = 400;
          throw err;
        }
        if (Math.abs(entryTotal - expectedSubmittableTotal) >= 1) {
          const diff = entryTotal - expectedSubmittableTotal;
          const err: any = new Error(
            `Session #${sessNum} denomination total for ${incoming.staffName} (₹${entryTotal.toLocaleString('en-IN')}) must match collected amount (₹${expectedSubmittableTotal.toLocaleString('en-IN')}). Difference: ${diff > 0 ? '+' : ''}₹${diff.toLocaleString('en-IN')}.`
          );
          err.statusCode = 400;
          throw err;
        }
        if (Math.abs(enteredCaAcc - expectedCaTotal) >= 1) {
          const err: any = new Error(
            `Session #${sessNum} CA Acc for ${incoming.staffName} (₹${enteredCaAcc.toLocaleString('en-IN')}) must match collected CA amount (₹${expectedCaTotal.toLocaleString('en-IN')}).`
          );
          err.statusCode = 400;
          throw err;
        }
      }

      const incomingRemarks = typeof incoming.remarks === 'string' ? incoming.remarks.trim() : (existingEntry?.remarks || '');
      const mergedEntry: any = {
        staffName: incoming.staffName,
        sessionNumber: sessNum,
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
        carriedForwardFromPrevDay: sessNum === 1 ? Number(expectedEntryObj?.carriedForwardTotal || 0) : 0,
        remarks: incomingRemarks
      };

      const numsOrRemarksChanged =
        !existingEntry ||
        Number(existingEntry.total || 0) !== entryTotal ||
        Number(existingEntry.notes500 || 0) !== mergedEntry.notes500 ||
        Number(existingEntry.notes200 || 0) !== mergedEntry.notes200 ||
        Number(existingEntry.notes100 || 0) !== mergedEntry.notes100 ||
        Number(existingEntry.notes50 || 0) !== mergedEntry.notes50 ||
        Number(existingEntry.notes20 || 0) !== mergedEntry.notes20 ||
        Number(existingEntry.notes10 || 0) !== mergedEntry.notes10 ||
        Number(existingEntry.coins || 0) !== mergedEntry.coins ||
        Number(existingEntry.sbAcc || 0) !== mergedEntry.sbAcc ||
        Number(existingEntry.caAcc || 0) !== mergedEntry.caAcc ||
        String(existingEntry.remarks || '').trim() !== incomingRemarks;

      const submitterName = String(actingUser?.name || actingUser?.username || (isCollectionStaffUser ? 'Staff' : 'Manager')).trim();

      if (isCollectionStaffUser) {
        mergedEntry.approvalStatus = 'PENDING';
        mergedEntry.closedAt = undefined;
        mergedEntry.submittedById = actingUser?.id;
        mergedEntry.submittedByName = submitterName;
        mergedEntry.submittedAt = new Date();
        mergedEntry.approvedById = undefined;
        mergedEntry.approvedByName = '';
        mergedEntry.approvedAt = undefined;
        mergedEntry.rejectionReason = '';
      } else if (!numsOrRemarksChanged && existingEntry) {
        mergedEntry.approvalStatus = existingEntry.approvalStatus || 'PENDING';
        mergedEntry.closedAt = existingEntry.closedAt;
        mergedEntry.submittedById = existingEntry.submittedById;
        mergedEntry.submittedByName = existingEntry.submittedByName || '';
        mergedEntry.submittedAt = existingEntry.submittedAt;
        mergedEntry.approvedById = existingEntry.approvedById;
        mergedEntry.approvedByName = existingEntry.approvedByName || '';
        mergedEntry.approvedAt = existingEntry.approvedAt;
        mergedEntry.rejectionReason = existingEntry.rejectionReason || '';
      } else {
        mergedEntry.approvalStatus = 'PENDING';
        mergedEntry.closedAt = undefined;
        mergedEntry.submittedById = actingUser?.id;
        mergedEntry.submittedByName = submitterName;
        mergedEntry.submittedAt = new Date();
        mergedEntry.approvedById = undefined;
        mergedEntry.approvedByName = '';
        mergedEntry.approvedAt = undefined;
        mergedEntry.rejectionReason = '';
      }

      staffMap.set(mapKey, mergedEntry);
    }

    const finalStaffDenominations = Array.from(staffMap.values());
    const shouldStampVaultClose = Boolean(nextVaultClosedAt) && !staffOnly && !isCollectionStaffUser;
    const nextVaultClosedByName = shouldStampVaultClose
      ? (actingUser?.name || existingDoc?.vaultClosedByName || 'Manager')
      : (existingDoc?.vaultClosedByName || '');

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
          postCloseVaultNet,
          ...(nextVaultClosedAt ? { vaultClosedAt: nextVaultClosedAt } : {}),
          vaultClosedByName: nextVaultClosedByName,
          notes: staffOnly && existingDoc ? existingDoc.notes : notes,
          createdById: actingUser?.id
        }
      },
      { upsert: true, new: true }
    );
  });

  const vaultFreezeChanged = Boolean(updated?.vaultClosedAt) && !staffOnly && actingUser?.role !== 'COLLECTION_STAFF';
  await invalidateLedgerCache(branchId, startOfDay, vaultFreezeChanged ? undefined : ['cashbook']);
  return { updated, vaultFreezeChanged };
}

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

    const todayDateKey = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
    let dateKey = todayDateKey;
    const rawDateInput = req.body?.date;
    if (rawDateInput !== undefined && rawDateInput !== null && String(rawDateInput).trim() !== '') {
      const rawDateStr = String(rawDateInput).trim();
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
      const role = req.user?.role || '';
      if (role !== 'MAIN_ADMIN' && role !== 'BRANCH_ADMIN') {
        res.status(403).json({
          success: false,
          message: `Locked: Previous-day denominations (${dateKey}) can only be requested by Branch Admin for Main Admin approval, or updated directly by Main Admin.`
        });
        return;
      }

      if (role === 'BRANCH_ADMIN') {
        const n500 = Number(req.body.notes500 || 0);
        const n200 = Number(req.body.notes200 || 0);
        const n100 = Number(req.body.notes100 || 0);
        const n50 = Number(req.body.notes50 || 0);
        const n20 = Number(req.body.notes20 || 0);
        const n10 = Number(req.body.notes10 || 0);
        const nCoins = Number(req.body.coins || 0);
        const nSb = Number(req.body.sbAcc || 0);
        const nCa = Number(req.body.caAcc || 0);
        if (!staffOnlyReq && [n500, n200, n100, n50, n20, n10, nCoins, nSb, nCa].some((v) => !Number.isFinite(v) || v < 0)) {
          res.status(400).json({ success: false, message: 'Vault denomination note counts, coins, and bank balances cannot be negative.' });
          return;
        }
        const physicalCash = (n500 * 500) + (n200 * 200) + (n100 * 100) + (n50 * 50) + (n20 * 20) + (n10 * 10) + nCoins;
        const totalCounted = physicalCash + nSb + nCa;
        const startOfDay = new Date(`${dateKey}T00:00:00.000Z`);

        const { requestDoc, branchName } = await withTenant(branchId, async () => {
          const [ledger, br] = await Promise.all([
            getFullDailyLedger(branchId, dateKey),
            withPrimary(() => Branch.findById(branchId).select('name code').lean())
          ]);
          const systemBalance = Number(ledger?.closingBalance || 0);
          const variance = totalCounted - systemBalance;
          const sanitizedPayload = {
            date: dateKey,
            notes500: n500,
            notes200: n200,
            notes100: n100,
            notes50: n50,
            notes20: n20,
            notes10: n10,
            coins: nCoins,
            sbAcc: nSb,
            caAcc: nCa,
            staffDenominations: Array.isArray(req.body.staffDenominations) ? req.body.staffDenominations : [],
            staffOnly: staffOnlyReq,
            vaultOnly: Boolean(req.body.vaultOnly),
            recloseVault: Boolean(req.body.recloseVault),
            certifyVault: Boolean(req.body.certifyVault),
            sessionNumber: req.body.sessionNumber,
            notes: String(req.body.notes || '').trim()
          };
          const createdReq = await DenominationChangeRequest.create({
            branchId,
            date: startOfDay,
            dateKey,
            requestPayload: sanitizedPayload,
            requestedById: req.user?.id,
            requestedByName: req.user?.name || req.user?.username || 'Branch Admin',
            requestedByRole: role,
            status: 'PENDING',
            totalPhysicalCash: physicalCash,
            totalCounted,
            systemBalance,
            variance,
            notes: sanitizedPayload.notes
          });
          return {
            requestDoc: createdReq,
            branchName: br?.name || br?.code || 'Branch'
          };
        });

        await createNotification({
          recipientRoles: ['MAIN_ADMIN'],
          recipientBranchId: branchId,
          type: 'SYSTEM',
          title: `Previous-Day Denomination Approval (${dateKey})`,
          message: `${req.user?.name || 'Branch Admin'} requested to submit/resubmit ${dateKey} denomination for ${branchName} (Counted: ₹${totalCounted.toLocaleString('en-IN')}).`,
          link: `/cashbook/tally?date=${dateKey}`
        }).catch(() => {});

        res.status(201).json({
          success: true,
          pendingApproval: true,
          request: requestDoc,
          message: `Previous-day denomination request (${dateKey}) submitted for Main Admin approval.`
        });
        return;
      }
    }

    const result = await executeSaveDenomination({
      branchId,
      dateKey,
      body: req.body,
      actingUser: {
        id: req.user?.id,
        name: req.user?.name,
        username: req.user?.username,
        role: req.user?.role
      }
    });

    res.json({ success: true, denomination: result.updated });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

router.get('/denominations/previous-day-requests', requirePagePermission('cashbook', 'VIEW'), async (req: Request, res: Response) => {
  try {
    const targetBranchId = resolveScopedBranchId(req, req.query.branchId, 'cashbook');
    const dateKey = String(req.query.dateKey || req.query.date || '').trim().split('T')[0];
    const status = String(req.query.status || '').trim().toUpperCase();

    const query: any = {};
    if (dateKey && /^\d{4}-\d{2}-\d{2}$/.test(dateKey)) query.dateKey = dateKey;
    if (['PENDING', 'APPROVED', 'REJECTED'].includes(status)) query.status = status;

    const perBranch = await mapAcrossUserBranches(req, targetBranchId, 'cashbook', async (branch) => {
      const docs = await DenominationChangeRequest.find({ branchId: branch._id, ...query })
        .sort({ createdAt: -1 })
        .limit(100)
        .lean();
      return docs.map((d: any) => attachBranchRef(d, branch));
    });

    const requests = perBranch
      .flat()
      .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());

    res.json({ success: true, requests });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

router.put('/denominations/previous-day-requests/:id/review', async (req: Request, res: Response) => {
  try {
    if (req.user?.role !== 'MAIN_ADMIN') {
      res.status(403).json({
        success: false,
        message: 'Forbidden: Only Main Admin can approve or reject previous-day denomination requests.'
      });
      return;
    }

    const action = String(req.body?.action || '').trim().toUpperCase();
    const reviewNotes = String(req.body?.reviewNotes || '').trim();
    if (action !== 'APPROVE' && action !== 'REJECT') {
      res.status(400).json({ success: false, message: 'Valid action (APPROVE or REJECT) is required.' });
      return;
    }

    const located = await findTenantForId<any>(() => DenominationChangeRequest.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Previous-day denomination request not found.' });
      return;
    }
    const reqDoc: any = located.doc;
    if (reqDoc.status !== 'PENDING') {
      res.status(400).json({ success: false, message: `Request is already ${reqDoc.status}.` });
      return;
    }

    let savedDenomination: any = null;
    if (action === 'APPROVE') {
      const result = await executeSaveDenomination({
        branchId: reqDoc.branchId,
        dateKey: reqDoc.dateKey,
        body: reqDoc.requestPayload || {},
        actingUser: {
          id: req.user?.id,
          name: `${reqDoc.requestedByName || 'Branch Admin'} (Approved by ${req.user?.name || 'Main Admin'})`,
          username: '',
          role: 'BRANCH_ADMIN'
        }
      });
      savedDenomination = result.updated;
    }

    await withTenant(located.tenant, async () => {
      reqDoc.status = action === 'APPROVE' ? 'APPROVED' : 'REJECTED';
      reqDoc.reviewedById = req.user?.id as any;
      reqDoc.reviewedByName = req.user?.name || req.user?.username || 'Main Admin';
      reqDoc.reviewedAt = new Date();
      reqDoc.reviewNotes = reviewNotes;
      await reqDoc.save();
    });

    if (reqDoc.requestedById) {
      await createNotification({
        recipientUserId: reqDoc.requestedById,
        recipientBranchId: reqDoc.branchId,
        type: 'SYSTEM',
        title: `Previous-Day Denomination ${action === 'APPROVE' ? 'Approved' : 'Rejected'} (${reqDoc.dateKey})`,
        message: `${req.user?.name || 'Main Admin'} ${action === 'APPROVE' ? 'approved' : 'rejected'} your ${reqDoc.dateKey} denomination submission.${reviewNotes ? ` Note: ${reviewNotes}` : ''}`,
        link: `/cashbook/tally?date=${reqDoc.dateKey}`
      }).catch(() => {});
    }

    res.json({
      success: true,
      request: reqDoc,
      denomination: savedDenomination,
      message: `Request ${action === 'APPROVE' ? 'approved and denomination applied' : 'rejected'}.`
    });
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
    if (role !== 'MAIN_ADMIN') {
      const cashbookLevel = getUserPagePermission(req.user, 'cashbook', branchId);
      const collectionsLevel = getUserPagePermission(req.user, 'collections', branchId);
      if (!hasMinPermission(cashbookLevel, 'EDIT') && !hasMinPermission(collectionsLevel, 'EDIT')) {
        res.status(403).json({
          success: false,
          message: "Forbidden: Approving or rejecting staff denominations requires EDIT permission on 'cashbook' or 'collections' in this branch"
        });
        return;
      }
    }

    const { date, staffName, action, rejectionReason = '', sessionNumber = 1 } = req.body;
    const sessNum: 1 | 2 = parseStrictSessionNumber(sessionNumber);
    if (!staffName || (action !== 'APPROVE' && action !== 'REJECT')) {
      res.status(400).json({ success: false, message: 'staffName and action (APPROVE or REJECT) are required' });
      return;
    }

    const todayDateKey = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
    const dateKey = date ? (typeof date === 'string' ? date.split('T')[0] : new Date(date).toISOString().split('T')[0]) : todayDateKey;
    if (dateKey < todayDateKey) {
      res.status(403).json({
        success: false,
        message: `Locked: Past-date staff denominations (${dateKey}) cannot be approved or rejected after midnight. Any unapproved amounts automatically roll forward to the next day.`
      });
      return;
    }
    const startOfDay = new Date(`${dateKey}T00:00:00.000Z`);
    const endOfDay = new Date(`${dateKey}T23:59:59.999Z`);

    let earliestInvalidateDate: Date = startOfDay;
    const updated = await withTenant(branchId, async () => {
      const [existingReviewDoc, breakdown] = await Promise.all([
        Denomination.findOne({ branchId, date: { $gte: startOfDay, $lte: endOfDay } }),
        computeStaffAndDayBreakdown(branchId, startOfDay, endOfDay)
      ]);
      const expectedMap = breakdown.staffTotals;
      let doc = existingReviewDoc;
      const targetKey = normalizeStaffNameKey(staffName);

      let matchedKey = '';
      let matchedExpected: StaffDaySummary | undefined;
      if (expectedMap[targetKey]) {
        matchedKey = targetKey;
        matchedExpected = expectedMap[targetKey];
      } else {
        const resolvedPair = lookupUnambiguousStaffEntry(
          Object.entries(expectedMap).map(([k, v]) => [k, { key: k, summary: v }] as [string, { key: string; summary: StaffDaySummary }]),
          targetKey
        );
        if (resolvedPair) {
          matchedKey = resolvedPair.key;
          matchedExpected = resolvedPair.summary;
        }
      }
      const expectedSess = sessNum === 2 ? matchedExpected?.session2 : matchedExpected?.session1;
      const expectedTotal = Number(expectedSess?.total ?? (sessNum === 1 ? matchedExpected?.total : 0) ?? 0);
      const expectedCashTotal = Number(expectedSess?.cashTotal ?? (sessNum === 1 ? matchedExpected?.cashTotal : 0) ?? 0);
      const expectedDigitalTotal = Number(expectedSess?.digitalTotal ?? (sessNum === 1 ? matchedExpected?.digitalTotal : 0) ?? 0);
      const expectedSubmittableTotal = expectedCashTotal < 0 ? expectedDigitalTotal : expectedTotal;
      const expectedCaTotal = Number(expectedSess?.caTotal ?? (sessNum === 1 ? matchedExpected?.caTotal : 0) ?? 0);

      let idx = doc
        ? (doc.staffDenominations || []).findIndex(
            (s: any) =>
              normalizeStaffNameKey(s.staffName) === targetKey &&
              (Number(s.sessionNumber || 1) === 2 ? 2 : 1) === sessNum
          )
        : -1;

      if (idx === -1) {
        if (action === 'APPROVE' && expectedCashTotal < 0 && expectedDigitalTotal === 0) {
          if (sessNum === 2) {
            const s1Entry = (doc?.staffDenominations || []).find(
              (s: any) =>
                normalizeStaffNameKey(s.staffName) === targetKey &&
                (Number(s.sessionNumber || 1) === 2 ? 2 : 1) === 1
            );
            if (!s1Entry || s1Entry.approvalStatus !== 'APPROVED') {
              const err: any = new Error(`Session #1 handover for ${staffName} must be approved before settling Session #2.`);
              err.statusCode = 400;
              throw err;
            }
          }
          if (!doc) {
            doc = new Denomination({
              branchId,
              date: startOfDay,
              notes500: 0, notes200: 0, notes100: 0, notes50: 0, notes20: 0, notes10: 0,
              coins: 0, sbAcc: 0, caAcc: 0,
              staffDenominations: []
            });
          }
          doc.staffDenominations.push({
            staffName: matchedExpected?.staffName || staffName,
            sessionNumber: sessNum,
            notes500: 0, notes200: 0, notes100: 0, notes50: 0, notes20: 0, notes10: 0,
            coins: 0, sbAcc: 0, caAcc: 0,
            total: 0,
            expectedCollectionTotal: expectedTotal,
            carriedForwardFromPrevDay: sessNum === 1 ? Number(matchedExpected?.carriedForwardTotal || 0) : 0,
            submittedById: req.user?.id,
            submittedByName: req.user?.name || 'Manager',
            submittedAt: new Date(),
            remarks: `Excess savings refund settled & approved by Office (Reimburse ₹${Math.abs(expectedCashTotal).toLocaleString('en-IN')})`
          } as any);
          idx = doc.staffDenominations.length - 1;
        } else if (!doc) {
          const err: any = new Error('No denomination submission found for this date');
          err.statusCode = 404;
          throw err;
        } else {
          const err: any = new Error(`No Session #${sessNum} denomination handover found for ${staffName} on this date`);
          err.statusCode = 404;
          throw err;
        }
      }

      if (!doc) {
        const err: any = new Error('No denomination submission found for this date');
        err.statusCode = 404;
        throw err;
      }

      const entry: any = doc.staffDenominations[idx];

      if (action === 'APPROVE') {
        if (Math.abs(Number(entry.total || 0) - expectedSubmittableTotal) >= 1) {
          const err: any = new Error(
            `Cannot approve: ${entry.staffName} Session #${sessNum} handover total (₹${Number(entry.total || 0).toLocaleString('en-IN')}) does not match collected amount (₹${expectedSubmittableTotal.toLocaleString('en-IN')}).`
          );
          err.statusCode = 400;
          throw err;
        }
        if (Math.abs(Number(entry.caAcc || 0) - expectedCaTotal) >= 1) {
          const err: any = new Error(
            `Cannot approve: ${entry.staffName} Session #${sessNum} CA Acc (₹${Number(entry.caAcc || 0).toLocaleString('en-IN')}) does not match collected CA amount (₹${expectedCaTotal.toLocaleString('en-IN')}).`
          );
          err.statusCode = 400;
          throw err;
        }
      }

      if (!doc.vaultClosedAt && doc.isTallied && Number(doc.totalCounted || 0) > 0 && doc.updatedAt) {
        doc.vaultClosedAt = new Date(doc.updatedAt);
      }
      entry.sessionNumber = sessNum;
      entry.expectedCollectionTotal = expectedTotal;
      entry.carriedForwardFromPrevDay = sessNum === 1 ? Number(matchedExpected?.carriedForwardTotal || 0) : 0;
      entry.approvalStatus = action === 'APPROVE' ? 'APPROVED' : 'REJECTED';
      entry.closedAt = action === 'APPROVE' ? (entry.closedAt || new Date()) : undefined;
      entry.approvedById = req.user?.id;
      entry.approvedByName = req.user?.name || 'Manager';
      entry.approvedAt = new Date();
      entry.rejectionReason = action === 'REJECT' ? String(rejectionReason || '').trim() : '';
      doc.markModified('staffDenominations');
      await doc.save();

      let creditedCaInReview = false;
      if (action === 'APPROVE' && matchedKey) {
        const caPays = breakdown.sessionCaPayments?.[`${matchedKey}::${sessNum}`] || [];
        let creditedAnyCa = false;
        for (const cp of caPays) {
          if (!cp?._id || !(Number(cp.amount) > 0)) continue;
          const alreadyCredited = await CashTransaction.exists({
            branchId,
            relatedEntityType: 'COLLECTION',
            relatedEntityId: cp._id,
            accountType: 'BANK'
          });
          if (alreadyCredited) continue;
          const txDate = cp.isRolledIn
            ? new Date(`${dateKey}T12:00:00.000Z`)
            : (cp.paymentDate || new Date(`${dateKey}T12:00:00.000Z`));
          if (txDate < earliestInvalidateDate) {
            earliestInvalidateDate = txDate;
          }
          await recordCashbookEntry({
            branchId,
            transactionDate: txDate,
            type: 'CREDIT',
            accountType: 'BANK',
            category: `${cp.groupName || 'LOAN'} COLLECTION RECEIVED`,
            amount: Number(cp.amount),
            vNo: cp.receiptNumber || '',
            relatedEntityType: 'COLLECTION',
            relatedEntityId: cp._id,
            description: `Collection receipt ${cp.receiptNumber || ''} (BANK_TRANSFER) — Approved S${sessNum} (${entry.staffName})`,
            createdById: req.user?.id
          });
          await adjustBranchCurrentAccountBalance(branchId, {
            currentAccountId: cp.currentAccountId,
            referenceNo: cp.referenceNo,
            delta: Number(cp.amount),
            fallbackSingleCa: true
          });
          creditedAnyCa = true;
          creditedCaInReview = true;
        }
        if (creditedAnyCa && !doc.vaultClosedAt) {
          const freshBranch: any = await withPrimary(() =>
            Branch.findById(branchId).select('bankBalance currentAccounts').lean()
          );
          if (freshBranch) {
            const cas = Array.isArray(freshBranch.currentAccounts) ? freshBranch.currentAccounts : [];
            const liveCa = cas.length > 0
              ? cas.reduce((s: number, c: any) => s + (Number(c.balance) || 0), 0)
              : Number(freshBranch.bankBalance || 0);
            doc.caAcc = liveCa;
            doc.totalCounted = Number(doc.totalPhysicalCash || 0) + Number(doc.sbAcc || 0) + liveCa;
            doc.variance = doc.totalCounted - Number(doc.systemBalance || 0);
            doc.isTallied = Math.abs(doc.variance) < 1;
            await doc.save();
          }
        }
      }

      return { doc, reviewCreditedCa: creditedCaInReview };
    });

    const reviewCreditedCa = Boolean((updated as any)?.reviewCreditedCa);
    const updatedDoc = (updated as any)?.doc || updated;
    await invalidateLedgerCache(branchId, earliestInvalidateDate, reviewCreditedCa ? undefined : ['cashbook']);

    let finalDenom: any = updatedDoc;
    if (updatedDoc && (Number((updatedDoc as any).totalCounted || 0) > 0 || (updatedDoc as any).vaultClosedAt || (updatedDoc as any).notes)) {
      finalDenom = await withTenant(String(branchId), async () => {
        const doc: any = await Denomination.findById((updatedDoc as any)._id);
        if (!doc) return updated;
        const [freshLedger, freshBreakdown] = await Promise.all([
          getFullDailyLedger(branchId, dateKey, true),
          computeStaffAndDayBreakdown(branchId, startOfDay, endOfDay)
        ]);
        let effSysBal = Number(freshLedger.closingBalance || 0);
        if (doc.vaultClosedAt) {
          const postDelta = await computePostCloseVaultDelta(branchId, dateKey, undefined, new Date(doc.vaultClosedAt));
          effSysBal -= postDelta.postCloseVaultNet;
        }
        doc.systemBalance = effSysBal;
        doc.variance = Number(doc.totalCounted || 0) - effSysBal;
        doc.isTallied = Math.abs(doc.variance) < 1;

        const curNotes = String(doc.notes || '').trim();
        const isAutoNote =
          !curNotes ||
          curNotes.startsWith('Unapproved staff handover(s)') ||
          curNotes.startsWith('Counted cash includes unapproved staff rollover') ||
          curNotes.startsWith('Unapproved staff rollover:') ||
          curNotes.startsWith('Vault tally variance of ₹');

        if (isAutoNote) {
          const remainingSessions: string[] = [];
          let remainingUnapprovedTotal = 0;
          for (const [nKey, sInfo] of Object.entries<any>(freshBreakdown.staffTotals || {})) {
            ([1, 2] as const).forEach((sn) => {
              const sessObj = sn === 2 ? sInfo?.session2 : sInfo?.session1;
              const amt = Number(sessObj?.total || 0);
              if (amt <= 0) return;
              const sv = (doc.staffDenominations || []).find(
                (sd: any) =>
                  isSameOrUnambiguousSingleWordStaff(normalizeStaffNameKey(sd.staffName), nKey) &&
                  (Number(sd.sessionNumber || 1) === 2 ? 2 : 1) === sn
              );
              if (sv?.approvalStatus !== 'APPROVED') {
                remainingUnapprovedTotal += amt;
                remainingSessions.push(`${sInfo.staffName} (S${sn}) ₹${amt.toLocaleString('en-IN')} (${sv?.approvalStatus || 'NOT SUBMITTED'})`);
              }
            });
          }

          if (remainingSessions.length > 0 && !doc.isTallied) {
            const listText = remainingSessions.join(', ');
            if (!doc.vaultClosedAt && doc.variance < 0 && Math.abs(doc.variance + remainingUnapprovedTotal) < 1) {
              doc.notes = `Unapproved staff handover(s) not submitted/approved: ${listText} — matches ₹${Math.abs(doc.variance).toLocaleString('en-IN')} variance.`;
            } else if (!doc.vaultClosedAt) {
              const remSigned = doc.variance + remainingUnapprovedTotal;
              doc.notes = `Unapproved staff handover(s): ${listText}. Remaining ₹${Math.abs(remSigned).toLocaleString('en-IN')} ${remSigned < 0 ? 'uncounted / lower' : 'higher'} in vault count.`;
            } else if (doc.variance > 0 && Math.abs(doc.variance - remainingUnapprovedTotal) < 1) {
              doc.notes = `Counted cash includes unapproved staff rollover (${listText}) that moved to tomorrow because S1/S2 was not approved.`;
            } else {
              doc.notes = `Unapproved staff rollover: ${listText}. Vault variance: ₹${Math.abs(doc.variance).toLocaleString('en-IN')} (${doc.variance > 0 ? 'higher' : 'lower'}).`;
            }
          } else if (!doc.isTallied) {
            doc.notes = `Vault tally variance of ₹${Math.abs(doc.variance).toLocaleString('en-IN')} (${doc.variance > 0 ? 'higher' : 'lower'} than system balance).`;
          } else if (remainingSessions.length > 0) {
            doc.notes = `Unapproved staff handover(s) carried to tomorrow: ${remainingSessions.join(', ')}.`;
          } else {
            doc.notes = '';
          }
        }
        await doc.save();
        return doc;
      });
    }

    res.json({ success: true, denomination: finalDenom, message: `Session #${sessNum} staff denomination ${action === 'APPROVE' ? 'approved' : 'rejected'} successfully` });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// ============================================================================
// Take to Cover Amount — Standalone memo ledger per branch (zero ledger/loan impact)
// ============================================================================
const parseTakeToCoverDate = (rawDate: any): { date: Date; dateKey: string } => {
  const todayKey = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
  let dateKey = todayKey;
  if (typeof rawDate === 'string' && rawDate.trim()) {
    const clean = rawDate.trim().split('T')[0];
    if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
      dateKey = clean;
    } else {
      const parsed = new Date(rawDate);
      if (!isNaN(parsed.getTime())) {
        dateKey = new Date(parsed.getTime() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
      }
    }
  } else if (rawDate instanceof Date && !isNaN(rawDate.getTime())) {
    dateKey = new Date(rawDate.getTime() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
  }
  return { date: new Date(`${dateKey}T12:00:00.000Z`), dateKey };
};

router.get('/take-to-cover', requirePagePermission('cashbook', 'VIEW'), async (req: Request, res: Response) => {
  try {
    const targetBranchId = resolveScopedBranchId(req, req.query.branchId, 'cashbook');
    const search = String(req.query.search || '').trim();
    const startDate = String(req.query.startDate || '').trim();
    const endDate = String(req.query.endDate || '').trim();
    const staffIdFilter = String(req.query.staffId || '').trim();

    const baseQuery: any = {};
    if (startDate || endDate) {
      baseQuery.dateKey = {};
      if (startDate) baseQuery.dateKey.$gte = startDate.split('T')[0];
      if (endDate) baseQuery.dateKey.$lte = endDate.split('T')[0];
    }
    if (staffIdFilter && /^[0-9a-fA-F]{24}$/.test(staffIdFilter)) {
      baseQuery.staffId = staffIdFilter;
    }
    if (search) {
      const esc = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const rx = new RegExp(esc, 'i');
      baseQuery.$or = [{ customerName: rx }, { groupName: rx }, { staffName: rx }, { remarks: rx }];
    }

    const perBranch = await mapAcrossUserBranches(req, targetBranchId, 'cashbook', async (branch) => {
      const docs = await TakeToCover.find({ branchId: branch._id, ...baseQuery })
        .sort({ dateKey: -1, createdAt: 1 })
        .lean();
      return docs.map((d: any) => attachBranchRef(d, branch));
    });

    const entries = perBranch
      .flat()
      .sort((a: any, b: any) => {
        const dk = String(b.dateKey || '').localeCompare(String(a.dateKey || ''));
        if (dk !== 0) return dk;
        return new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime();
      });

    const totalAmount = entries.reduce((s: number, e: any) => s + Number(e.amount || 0), 0);
    const totalCredit = entries.reduce((s: number, e: any) => (Number(e.amount || 0) > 0 ? s + Number(e.amount || 0) : s), 0);
    const totalDebit = entries.reduce((s: number, e: any) => (Number(e.amount || 0) < 0 ? s + Math.abs(Number(e.amount || 0)) : s), 0);
    res.json({ success: true, entries, totalAmount, totalCredit, totalDebit });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

router.get('/take-to-cover/export', requirePagePermission('cashbook', 'VIEW'), async (req: Request, res: Response) => {
  try {
    const targetBranchId = resolveScopedBranchId(req, req.query.branchId, 'cashbook');
    const search = String(req.query.search || '').trim();
    const startDate = String(req.query.startDate || '').trim();
    const endDate = String(req.query.endDate || '').trim();
    const staffIdFilter = String(req.query.staffId || '').trim();

    const baseQuery: any = {};
    if (startDate || endDate) {
      baseQuery.dateKey = {};
      if (startDate) baseQuery.dateKey.$gte = startDate.split('T')[0];
      if (endDate) baseQuery.dateKey.$lte = endDate.split('T')[0];
    }
    if (staffIdFilter && /^[0-9a-fA-F]{24}$/.test(staffIdFilter)) {
      baseQuery.staffId = staffIdFilter;
    }
    if (search) {
      const esc = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const rx = new RegExp(esc, 'i');
      baseQuery.$or = [{ customerName: rx }, { groupName: rx }, { staffName: rx }, { remarks: rx }];
    }

    const perBranch = await mapAcrossUserBranches(req, targetBranchId, 'cashbook', async (branch) => {
      const docs = await TakeToCover.find({ branchId: branch._id, ...baseQuery })
        .sort({ dateKey: -1, createdAt: 1 })
        .lean();
      return {
        branchCode: branch.code || branch.name,
        entries: docs.map((d: any) => attachBranchRef(d, branch))
      };
    });

    const entries = perBranch
      .flatMap((b) => b.entries)
      .sort((a: any, b: any) => {
        const dk = String(b.dateKey || '').localeCompare(String(a.dateKey || ''));
        if (dk !== 0) return dk;
        return new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime();
      });

    const totalAmount = entries.reduce((s: number, e: any) => s + Number(e.amount || 0), 0);
    const totalCredit = entries.reduce((s: number, e: any) => (Number(e.amount || 0) > 0 ? s + Number(e.amount || 0) : s), 0);
    const totalDebit = entries.reduce((s: number, e: any) => (Number(e.amount || 0) < 0 ? s + Math.abs(Number(e.amount || 0)) : s), 0);
    const branchLabel = perBranch.length === 1 ? (perBranch[0].branchCode || 'BRANCH') : 'ALL_BRANCHES';
    const todayKey = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0];

    const buffer = await generateTakeToCoverExcel({
      branchLabel,
      entries,
      totalAmount,
      totalCredit,
      totalDebit,
      search: search || undefined
    });

    const filename = `VIGO_TakeToCover_${branchLabel}_${todayKey}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

router.post('/take-to-cover', requirePagePermission('cashbook', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const branchId = await getTargetBranchId(req, req.body.branchId);
    if (!branchId) {
      res.status(400).json({ success: false, message: 'Please select a specific branch before adding a Take to Cover entry' });
      return;
    }
    if (!assertBranchActionPermission(req, res, 'cashbook', 'EDIT', branchId)) return;

    const { date: rawDate, groupId, groupName, customerId, customerName, staffId, staffName, amount, remarks } = req.body;
    const cleanGroupId = groupId ? String(groupId).trim() : '';
    const cleanCustomerId = customerId ? String(customerId).trim() : '';
    const cleanGroupName = String(groupName || '').trim();
    const cleanCustomerName = String(customerName || '').trim();
    const cleanRemarks = String(remarks || '').trim();
    const parsedAmt = Number(amount);

    if ((!cleanGroupId && !cleanGroupName) || (!cleanCustomerId && !cleanCustomerName)) {
      res.status(400).json({ success: false, message: 'Group and Customer (or Other name) are required' });
      return;
    }
    if (!Number.isFinite(parsedAmt) || parsedAmt === 0) {
      res.status(400).json({ success: false, message: 'Valid non-zero Amount is required' });
      return;
    }
    if (!cleanRemarks) {
      res.status(400).json({ success: false, message: 'Remarks are required' });
      return;
    }

    const staffSnap = await resolveStaffSnapshot(staffId, staffName);
    const { date, dateKey } = parseTakeToCoverDate(rawDate);
    const created = await withTenant(branchId, async () => {
      const [grp, cust] = await Promise.all([
        cleanGroupId ? Group.findOne({ _id: cleanGroupId, branchId }).select('_id name').lean() : Promise.resolve(null),
        cleanCustomerId ? Customer.findOne({ _id: cleanCustomerId, branchId }).select('_id name').lean() : Promise.resolve(null)
      ]);
      if ((cleanGroupId && !grp) || (cleanCustomerId && !cust)) {
        const err: any = new Error('Selected Group or Customer was not found in this branch');
        err.statusCode = 404;
        throw err;
      }
      return TakeToCover.create({
        branchId,
        date,
        dateKey,
        groupId: grp ? grp._id : null,
        groupName: grp ? grp.name : cleanGroupName,
        customerId: cust ? cust._id : null,
        customerName: cust ? cust.name : cleanCustomerName,
        staffId: staffSnap.staffId,
        staffName: staffSnap.staffName,
        amount: parsedAmt,
        remarks: cleanRemarks,
        createdById: req.user?.id,
        createdByName: req.user?.name || req.user?.username || 'Staff'
      });
    });

    res.status(201).json({ success: true, entry: created });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

router.put('/take-to-cover/:id', requirePagePermission('cashbook', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const branchId = await getTargetBranchId(req, req.body.branchId || req.query.branchId);
    if (!branchId) {
      res.status(400).json({ success: false, message: 'Please select a specific branch to update a Take to Cover entry' });
      return;
    }
    if (!assertBranchActionPermission(req, res, 'cashbook', 'EDIT', branchId)) return;

    const { date: rawDate, groupId, groupName, customerId, customerName, staffId, staffName, amount, remarks } = req.body;
    const cleanGroupId = groupId ? String(groupId).trim() : '';
    const cleanCustomerId = customerId ? String(customerId).trim() : '';
    const cleanGroupName = String(groupName || '').trim();
    const cleanCustomerName = String(customerName || '').trim();
    const cleanRemarks = String(remarks || '').trim();
    const parsedAmt = Number(amount);

    if ((!cleanGroupId && !cleanGroupName) || (!cleanCustomerId && !cleanCustomerName)) {
      res.status(400).json({ success: false, message: 'Group and Customer (or Other name) are required' });
      return;
    }
    if (!Number.isFinite(parsedAmt) || parsedAmt === 0) {
      res.status(400).json({ success: false, message: 'Valid non-zero Amount is required' });
      return;
    }
    if (!cleanRemarks) {
      res.status(400).json({ success: false, message: 'Remarks are required' });
      return;
    }

    const staffSnap = await resolveStaffSnapshot(staffId, staffName);
    const { date, dateKey } = parseTakeToCoverDate(rawDate);
    const updated = await withTenant(branchId, async () => {
      const [existing, grp, cust] = await Promise.all([
        TakeToCover.findOne({ _id: req.params.id, branchId }),
        cleanGroupId ? Group.findOne({ _id: cleanGroupId, branchId }).select('_id name').lean() : Promise.resolve(null),
        cleanCustomerId ? Customer.findOne({ _id: cleanCustomerId, branchId }).select('_id name').lean() : Promise.resolve(null)
      ]);
      if (!existing) {
        const err: any = new Error('Take to Cover entry not found');
        err.statusCode = 404;
        throw err;
      }
      if ((cleanGroupId && !grp) || (cleanCustomerId && !cust)) {
        const err: any = new Error('Selected Group or Customer was not found in this branch');
        err.statusCode = 404;
        throw err;
      }
      existing.date = date;
      existing.dateKey = dateKey;
      existing.groupId = (grp ? grp._id : null) as any;
      existing.groupName = grp ? grp.name : cleanGroupName;
      existing.customerId = (cust ? cust._id : null) as any;
      existing.customerName = cust ? cust.name : cleanCustomerName;
      existing.staffId = staffSnap.staffId;
      existing.staffName = staffSnap.staffName;
      existing.amount = parsedAmt;
      existing.remarks = cleanRemarks;
      existing.updatedById = req.user?.id as any;
      existing.updatedByName = req.user?.name || req.user?.username || 'Staff';
      await existing.save();
      return existing;
    });

    res.json({ success: true, entry: updated });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

router.delete('/take-to-cover/:id', requirePagePermission('cashbook', 'DELETE'), async (req: Request, res: Response) => {
  try {
    const branchId = await getTargetBranchId(req, req.query.branchId || req.body?.branchId);
    if (!branchId) {
      res.status(400).json({ success: false, message: 'Please select a specific branch to delete a Take to Cover entry' });
      return;
    }
    if (!assertBranchActionPermission(req, res, 'cashbook', 'DELETE', branchId)) return;

    const deleted = await withTenant(branchId, () =>
      TakeToCover.findOneAndDelete({ _id: req.params.id, branchId })
    );
    if (!deleted) {
      res.status(404).json({ success: false, message: 'Take to Cover entry not found' });
      return;
    }

    await archiveDeletedRecord({
      tenant: branchId,
      branchId,
      sourcePage: 'Cashbook',
      entityType: 'TAKE_TO_COVER',
      originalId: deleted._id,
      recordLabel: `${deleted.customerName} (${deleted.dateKey})`,
      req,
      amount: Number(deleted.amount || 0),
      reason: deleted.remarks || '',
      summaryLines: [
        `Group: ${deleted.groupName || ''} • Customer: ${deleted.customerName || ''}${deleted.staffName ? ` • Staff: ${deleted.staffName}` : ''}`,
        `Amount: ${formatAuditFieldValue(deleted.amount, 'currency')} • Date: ${formatAuditFieldValue(deleted.date, 'date')}`,
        deleted.remarks ? `Remarks: ${deleted.remarks}` : ''
      ],
      snapshot: deleted
    });

    res.json({ success: true, message: 'Take to Cover entry deleted' });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// ============================================================================
// Cash <-> Bank Notes — Unlinked Memo Register with Entry-Time Live Balances
// ============================================================================
const computeLiveCashBankBalances = async (branchId: any) => {
  const todayKey = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
  const [ledger, branchDoc] = await Promise.all([
    withTenant(branchId, () => getFullDailyLedger(branchId, todayKey)).catch(() => null),
    withPrimary(() => Branch.findById(branchId).select('name code cashBalance bankBalance currentAccounts').lean())
  ]);
  const cas = Array.isArray((branchDoc as any)?.currentAccounts) ? (branchDoc as any).currentAccounts : [];
  const cashBalance = Number(ledger?.closingBalance ?? (branchDoc as any)?.cashBalance ?? 0);
  const bankBalance = cas.length > 0
    ? cas.reduce((s: number, c: any) => s + (Number(c.balance) || 0), 0)
    : Number((branchDoc as any)?.bankBalance || 0);
  return {
    cashBalance,
    bankBalance,
    currentAccounts: cas.map((c: any) => ({
      _id: String(c._id || ''),
      label: String(c.label || 'Bank / CA'),
      accountNumber: String(c.accountNumber || ''),
      balance: Number(c.balance || 0)
    }))
  };
};

router.get('/cash-bank-notes', requirePagePermission('cashbook', 'VIEW'), async (req: Request, res: Response) => {
  try {
    const targetBranchId = resolveScopedBranchId(req, req.query.branchId, 'cashbook');
    const search = String(req.query.search || '').trim();
    const startDate = String(req.query.startDate || '').trim();
    const endDate = String(req.query.endDate || '').trim();
    const direction = String(req.query.direction || '').trim().toUpperCase();

    const baseQuery: any = {};
    if (startDate || endDate) {
      baseQuery.dateKey = {};
      if (startDate) baseQuery.dateKey.$gte = startDate.split('T')[0];
      if (endDate) baseQuery.dateKey.$lte = endDate.split('T')[0];
    }
    if (direction === 'CASH_TO_BANK' || direction === 'BANK_TO_CASH') {
      baseQuery.direction = direction;
    }
    if (search) {
      const esc = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const rx = new RegExp(esc, 'i');
      baseQuery.$or = [{ staffName: rx }, { bankAccountLabel: rx }, { remarks: rx }, { createdByName: rx }];
    }

    const perBranch = await mapAcrossUserBranches(req, targetBranchId, 'cashbook', async (branch) => {
      const [docs, live] = await Promise.all([
        CashBankNote.find({ branchId: branch._id, ...baseQuery })
          .sort({ dateKey: -1, createdAt: -1 })
          .lean(),
        computeLiveCashBankBalances(branch._id)
      ]);
      return {
        live,
        entries: docs.map((d: any) => attachBranchRef(d, branch))
      };
    });

    const entries = perBranch
      .flatMap((b) => b.entries)
      .sort((a: any, b: any) => {
        const dk = String(b.dateKey || '').localeCompare(String(a.dateKey || ''));
        if (dk !== 0) return dk;
        return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
      });

    const cashToBankTotal = entries.reduce((s: number, e: any) => (e.direction === 'CASH_TO_BANK' ? s + Number(e.amount || 0) : s), 0);
    const bankToCashTotal = entries.reduce((s: number, e: any) => (e.direction === 'BANK_TO_CASH' ? s + Number(e.amount || 0) : s), 0);
    const liveCashBalance = perBranch.reduce((s: number, b) => s + Number(b.live?.cashBalance || 0), 0);
    const liveBankBalance = perBranch.reduce((s: number, b) => s + Number(b.live?.bankBalance || 0), 0);
    const currentAccounts = perBranch.length === 1 ? (perBranch[0].live?.currentAccounts || []) : [];

    res.json({
      success: true,
      entries,
      cashToBankTotal,
      bankToCashTotal,
      liveBalances: {
        cashBalance: liveCashBalance,
        bankBalance: liveBankBalance,
        currentAccounts
      }
    });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

router.get('/cash-bank-notes/export', requirePagePermission('cashbook', 'VIEW'), async (req: Request, res: Response) => {
  try {
    const targetBranchId = resolveScopedBranchId(req, req.query.branchId, 'cashbook');
    const search = String(req.query.search || '').trim();
    const startDate = String(req.query.startDate || '').trim();
    const endDate = String(req.query.endDate || '').trim();
    const direction = String(req.query.direction || '').trim().toUpperCase();

    const baseQuery: any = {};
    if (startDate || endDate) {
      baseQuery.dateKey = {};
      if (startDate) baseQuery.dateKey.$gte = startDate.split('T')[0];
      if (endDate) baseQuery.dateKey.$lte = endDate.split('T')[0];
    }
    if (direction === 'CASH_TO_BANK' || direction === 'BANK_TO_CASH') {
      baseQuery.direction = direction;
    }
    if (search) {
      const esc = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const rx = new RegExp(esc, 'i');
      baseQuery.$or = [{ staffName: rx }, { bankAccountLabel: rx }, { remarks: rx }, { createdByName: rx }];
    }

    const perBranch = await mapAcrossUserBranches(req, targetBranchId, 'cashbook', async (branch) => {
      const docs = await CashBankNote.find({ branchId: branch._id, ...baseQuery })
        .sort({ dateKey: -1, createdAt: -1 })
        .lean();
      return {
        branchCode: branch.code || branch.name,
        entries: docs.map((d: any) => attachBranchRef(d, branch))
      };
    });

    const entries = perBranch
      .flatMap((b) => b.entries)
      .sort((a: any, b: any) => {
        const dk = String(b.dateKey || '').localeCompare(String(a.dateKey || ''));
        if (dk !== 0) return dk;
        return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
      });

    const cashToBankTotal = entries.reduce((s: number, e: any) => (e.direction === 'CASH_TO_BANK' ? s + Number(e.amount || 0) : s), 0);
    const bankToCashTotal = entries.reduce((s: number, e: any) => (e.direction === 'BANK_TO_CASH' ? s + Number(e.amount || 0) : s), 0);
    const branchLabel = perBranch.length === 1 ? (perBranch[0].branchCode || 'BRANCH') : 'ALL_BRANCHES';
    const todayKey = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0];

    const buffer = await generateCashBankNotesExcel({
      branchLabel,
      entries,
      cashToBankTotal,
      bankToCashTotal,
      search: search || undefined
    });

    const filename = `Vigo_CashBankNotes_${branchLabel}_${todayKey}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

router.post('/cash-bank-notes', requirePagePermission('cashbook', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const branchId = await getTargetBranchId(req, req.body.branchId);
    if (!branchId) {
      res.status(400).json({ success: false, message: 'Please select a specific branch before adding a Cash <-> Bank note' });
      return;
    }
    if (!assertBranchActionPermission(req, res, 'cashbook', 'EDIT', branchId)) return;

    const { date: rawDate, direction, amount, bankAccountId, bankAccountLabel, staffId, staffName, remarks } = req.body;
    const dir = String(direction || '').trim().toUpperCase();
    const parsedAmt = Number(amount);
    if (dir !== 'CASH_TO_BANK' && dir !== 'BANK_TO_CASH') {
      res.status(400).json({ success: false, message: 'Direction must be CASH_TO_BANK or BANK_TO_CASH' });
      return;
    }
    if (!Number.isFinite(parsedAmt) || parsedAmt <= 0) {
      res.status(400).json({ success: false, message: 'Valid positive Amount is required' });
      return;
    }

    const [staffSnap, liveBalances] = await Promise.all([
      resolveStaffSnapshot(staffId, staffName),
      computeLiveCashBankBalances(branchId)
    ]);

    const cleanBankId = bankAccountId ? String(bankAccountId).trim() : '';
    const matchedCa = cleanBankId
      ? liveBalances.currentAccounts.find((c: any) => String(c._id) === cleanBankId)
      : undefined;
    const resolvedBankLabel = matchedCa
      ? `${matchedCa.label}${matchedCa.accountNumber ? ` (${matchedCa.accountNumber})` : ''}`
      : (String(bankAccountLabel || '').trim() || 'Branch Bank / CA');

    const { date, dateKey } = parseTakeToCoverDate(rawDate);
    const created = await withTenant(branchId, () =>
      CashBankNote.create({
        branchId,
        date,
        dateKey,
        direction: dir,
        amount: parsedAmt,
        bankAccountId: matchedCa?._id || cleanBankId || '',
        bankAccountLabel: resolvedBankLabel,
        staffId: staffSnap.staffId,
        staffName: staffSnap.staffName,
        remarks: String(remarks || '').trim(),
        liveCashBalanceAtEntry: liveBalances.cashBalance,
        liveBankBalanceAtEntry: matchedCa ? Number(matchedCa.balance || 0) : liveBalances.bankBalance,
        createdById: req.user?.id,
        createdByName: req.user?.name || req.user?.username || 'Staff'
      })
    );

    res.status(201).json({ success: true, entry: created, liveBalances });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

router.put('/cash-bank-notes/:id', requirePagePermission('cashbook', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const branchId = await getTargetBranchId(req, req.body.branchId || req.query.branchId);
    if (!branchId) {
      res.status(400).json({ success: false, message: 'Please select a specific branch to update a Cash <-> Bank note' });
      return;
    }
    if (!assertBranchActionPermission(req, res, 'cashbook', 'EDIT', branchId)) return;

    const { date: rawDate, direction, amount, bankAccountId, bankAccountLabel, staffId, staffName, remarks } = req.body;
    const dir = String(direction || '').trim().toUpperCase();
    const parsedAmt = Number(amount);
    if (dir !== 'CASH_TO_BANK' && dir !== 'BANK_TO_CASH') {
      res.status(400).json({ success: false, message: 'Direction must be CASH_TO_BANK or BANK_TO_CASH' });
      return;
    }
    if (!Number.isFinite(parsedAmt) || parsedAmt <= 0) {
      res.status(400).json({ success: false, message: 'Valid positive Amount is required' });
      return;
    }

    const [staffSnap, liveBalances] = await Promise.all([
      resolveStaffSnapshot(staffId, staffName),
      computeLiveCashBankBalances(branchId)
    ]);

    const cleanBankId = bankAccountId ? String(bankAccountId).trim() : '';
    const matchedCa = cleanBankId
      ? liveBalances.currentAccounts.find((c: any) => String(c._id) === cleanBankId)
      : undefined;
    const resolvedBankLabel = matchedCa
      ? `${matchedCa.label}${matchedCa.accountNumber ? ` (${matchedCa.accountNumber})` : ''}`
      : (String(bankAccountLabel || '').trim() || 'Branch Bank / CA');

    const { date, dateKey } = parseTakeToCoverDate(rawDate);
    const updated = await withTenant(branchId, async () => {
      const existing = await CashBankNote.findOne({ _id: req.params.id, branchId });
      if (!existing) {
        const err: any = new Error('Cash <-> Bank note entry not found');
        err.statusCode = 404;
        throw err;
      }
      existing.date = date;
      existing.dateKey = dateKey;
      existing.direction = dir as any;
      existing.amount = parsedAmt;
      existing.bankAccountId = matchedCa?._id || cleanBankId || '';
      existing.bankAccountLabel = resolvedBankLabel;
      existing.staffId = staffSnap.staffId;
      existing.staffName = staffSnap.staffName;
      existing.remarks = String(remarks || '').trim();
      existing.updatedById = req.user?.id as any;
      existing.updatedByName = req.user?.name || req.user?.username || 'Staff';
      await existing.save();
      return existing;
    });

    res.json({ success: true, entry: updated });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

router.delete('/cash-bank-notes/:id', requirePagePermission('cashbook', 'DELETE'), async (req: Request, res: Response) => {
  try {
    const branchId = await getTargetBranchId(req, req.query.branchId || req.body?.branchId);
    if (!branchId) {
      res.status(400).json({ success: false, message: 'Please select a specific branch to delete a Cash <-> Bank note' });
      return;
    }
    if (!assertBranchActionPermission(req, res, 'cashbook', 'DELETE', branchId)) return;

    const deleted = await withTenant(branchId, () =>
      CashBankNote.findOneAndDelete({ _id: req.params.id, branchId })
    );
    if (!deleted) {
      res.status(404).json({ success: false, message: 'Cash <-> Bank note entry not found' });
      return;
    }

    await archiveDeletedRecord({
      tenant: branchId,
      branchId,
      sourcePage: 'Cashbook',
      entityType: 'CASH_BANK_NOTE',
      originalId: deleted._id,
      recordLabel: `${deleted.direction === 'CASH_TO_BANK' ? 'Cash -> Bank' : 'Bank -> Cash'} (${deleted.dateKey})`,
      req,
      amount: Number(deleted.amount || 0),
      reason: deleted.remarks || '',
      summaryLines: [
        `Direction: ${deleted.direction} • Amount: ${formatAuditFieldValue(deleted.amount, 'currency')} • Account: ${deleted.bankAccountLabel || 'Branch Bank / CA'}`,
        `Entry Live Bal: Cash ₹${Number(deleted.liveCashBalanceAtEntry || 0).toLocaleString('en-IN')} • Bank ₹${Number(deleted.liveBankBalanceAtEntry || 0).toLocaleString('en-IN')}`,
        deleted.remarks ? `Remarks: ${deleted.remarks}` : ''
      ],
      snapshot: deleted
    });

    res.json({ success: true, message: 'Cash <-> Bank note entry deleted' });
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

      const branchDoc = branch._id ? await withPrimary(() => Branch.findById(branch._id).select('cashBalance bankBalance').lean()) : null;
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

// Manual adjustment / journal entry (Requires EDIT permission on 'cashbook')
router.post('/entry', requirePagePermission('cashbook', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const { type, accountType = 'CASH', category, amount, vNo, description, transactionDate, partnerId, partnerName, partnerPurpose, currentAccountId } = req.body;
    const reqTarget = getRequestTargetBranchId(req);
    const branchId = (reqTarget && reqTarget !== 'ALL' ? reqTarget : '') || req.user?.branchId;

    if (!branchId || String(branchId) === 'ALL') {
      res.status(400).json({ success: false, message: 'Please select a specific branch before recording a cashbook entry' });
      return;
    }
    if (!assertBranchActionPermission(req, res, 'cashbook', 'EDIT', branchId)) return;
    const parsedAmt = parseFloat(String(amount));
    const cleanType = String(type || '').toUpperCase();
    const cleanAccountType = String(accountType || 'CASH').toUpperCase() === 'BANK' ? 'BANK' : 'CASH';

    if (!type || !category || !Number.isFinite(parsedAmt) || parsedAmt <= 0 || !['CREDIT', 'DEBIT'].includes(cleanType)) {
      res.status(400).json({ success: false, message: 'Valid cashbook entry type, category, and positive amount are required' });
      return;
    }

    if (cleanType === 'DEBIT') {
      const branchDoc = await withPrimary(() =>
        Branch.findById(branchId).select('cashBalance bankBalance').lean()
      );
      if (!branchDoc) {
        res.status(404).json({ success: false, message: 'Branch not found' });
        return;
      }
      const availableBal =
        cleanAccountType === 'CASH' ? Number(branchDoc.cashBalance || 0) : Number(branchDoc.bankBalance || 0);
      if (parsedAmt > Math.max(0, availableBal)) {
        res.status(400).json({
          success: false,
          message: `Insufficient branch ${cleanAccountType === 'CASH' ? 'vault cash' : 'bank'} balance (₹${Math.max(0, availableBal).toLocaleString('en-IN')} available) for ₹${parsedAmt.toLocaleString('en-IN')} withdrawal`
        });
        return;
      }
    }

    const entryDate = transactionDate ? new Date(transactionDate) : getIstTodayNoonUtc();
    const istKey = new Date(entryDate.getTime() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
    let resolvedVNo = String(vNo || '').trim();
    if (!resolvedVNo) {
      const dayStart = new Date(`${istKey}T00:00:00.000Z`);
      const dayEnd = new Date(`${istKey}T23:59:59.999Z`);
      const existingCount = await withTenant(String(branchId), () =>
        CashTransaction.countDocuments({
          branchId,
          type: cleanType,
          transactionDate: { $gte: dayStart, $lte: dayEnd }
        })
      );
      const prefix = cleanType === 'DEBIT' ? 'PTR' : 'PTS';
      resolvedVNo = `${prefix}-${istKey.replace(/-/g, '').slice(2)}-${String(existingCount + 1).padStart(2, '0')}`;
    }

    const tx = await recordCashbookEntry({
      branchId,
      transactionDate: entryDate,
      type: cleanType as 'CREDIT' | 'DEBIT',
      accountType: cleanAccountType,
      category,
      amount: parsedAmt,
      vNo: resolvedVNo,
      description,
      relatedEntityType: 'ADJUSTMENT',
      createdById: req.user?.id
    });

    if (cleanAccountType === 'BANK' && currentAccountId) {
      await adjustBranchCurrentAccountBalance(branchId, {
        currentAccountId,
        delta: cleanType === 'CREDIT' ? parsedAmt : -parsedAmt,
        fallbackSingleCa: true
      }).catch(() => {});
    }

    const isPartnerEntry =
      Boolean(partnerId || partnerName) ||
      /PARTNER/i.test(String(category || '')) ||
      /\[Partner:\s*[^\]]+\]/i.test(String(description || ''));
    if (isPartnerEntry) {
      const branchMeta = await withPrimary(() => Branch.findById(branchId).select('_id name code').lean()).catch(() => null);
      await syncCashbookEntryToPartnerLedger({
        tx,
        branch: branchMeta || { _id: branchId, name: '' },
        tenantKey: String(branchId),
        partnerId: partnerId ? String(partnerId) : undefined,
        partnerName: partnerName ? String(partnerName) : undefined,
        purpose: partnerPurpose,
        currentAccountId: currentAccountId ? String(currentAccountId) : undefined,
        user: req.user
      }).catch((err) => {
        console.warn('[Cashbook] Partner sync warning:', err?.message);
      });
    }

    await invalidateLedgerCache(branchId, tx.transactionDate, ['cashbook']);

    res.status(201).json({ success: true, transaction: tx });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
