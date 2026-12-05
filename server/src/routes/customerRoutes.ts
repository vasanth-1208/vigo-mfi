import { Router, Request, Response } from 'express';
import mongoose from 'mongoose';
import { Customer } from '../models/Customer';
import { Branch } from '../models/Branch';
import { Group } from '../models/Group';
import { Loan } from '../models/Loan';
import { Installment } from '../models/Installment';
import { Payment } from '../models/Payment';
import { FollowUp } from '../models/FollowUp';
import { getNextCustomerId } from '../services/customerService';
import { authenticate } from '../middleware/auth';
import {
  assertBranchActionPermission,
  enforceBranchScope,
  getRequestTargetBranchId,
  requirePagePermission
} from '../middleware/roles';
import { tenantContext, withTenant, isSecondaryBranch } from '../config/tenantContext';
import { attachBranchRef, findTenantForId, mapAcrossUserBranches, resolveScopedBranchId } from '../utils/branchScope';
import { invalidateDashboardCache } from './dashboardRoutes';
import { mergeLedgerReceipts } from '../utils/ledgerReceipts';
import { syncTenantOverdueLoanStatuses } from '../utils/loanStatus';

const customerOverdueSyncMap = new Map<string, number>();
const CUSTOMER_OD_SYNC_COOLDOWN_MS = 5 * 60 * 1000;

const router = Router();

router.use(authenticate);
router.use(enforceBranchScope);

const isLoanActiveStatus = (status?: string) => status === 'ACTIVE' || status === 'OVERDUE' || status === 'LIVE_OD' || status === 'CLOSED_OD';

const LOAN_DISPLAY_PRIORITY: Record<string, number> = {
  LIVE_OD: 8,
  CLOSED_OD: 7,
  BAD_DEBT: 6,
  ACTIVE: 5,
  APPROVED: 4,
  VERIFIED: 4,
  PENDING_VERIFICATION: 3,
  SUBMITTED: 3,
  DISBURSED: 2,
  CLOSED: 1,
  SETTLED: 0
};

function getLoanPriorityScore(loan: any, preferredStatus?: string): number {
  if (!loan) return -1;
  if (preferredStatus && loan.status === preferredStatus) return 100;
  return LOAN_DISPLAY_PRIORITY[loan.status] ?? 1;
}

async function fetchBucketedCustomers(
  bucketQueries: any[],
  sortObj: any,
  skip: number,
  limit: number
): Promise<any[]> {
  if (skip === 0) {
    const results: any[] = [];
    let remaining = limit;
    for (let i = 0; i < bucketQueries.length && remaining > 0; i++) {
      const docs = await Customer.find(bucketQueries[i])
        .populate('branchId', 'name code')
        .populate('activeGroupId', 'name collectionDay groupCode staffId staffName')
        .sort(sortObj)
        .limit(remaining)
        .lean();
      results.push(...docs);
      remaining -= docs.length;
    }
    return results;
  }

  const counts = await Promise.all(bucketQueries.map((q) => Customer.countDocuments(q)));
  const results: any[] = [];
  let offset = skip;
  let remaining = limit;

  for (let i = 0; i < bucketQueries.length && remaining > 0; i++) {
    const bucketCount = counts[i];
    if (offset >= bucketCount) {
      offset -= bucketCount;
      continue;
    }
    const docs = await Customer.find(bucketQueries[i])
      .populate('branchId', 'name code')
      .populate('activeGroupId', 'name collectionDay groupCode staffId staffName')
      .sort(sortObj)
      .skip(offset)
      .limit(remaining)
      .lean();
    results.push(...docs);
    remaining -= docs.length;
    offset = 0;
  }

  return results;
}

router.get('/', requirePagePermission('customers', 'VIEW'), async (req: Request, res: Response) => {
  try {
    const { search, area, branchId, page = 1, limit = 100, sortBy = 'id_asc', status, staffId, assignedStaffId } = req.query;
    const targetBranchId = resolveScopedBranchId(req, branchId, 'customers');
    const baseQuery: any = {};
    const statusFilter = status && status !== 'ALL' ? String(status) : '';
    const staffFilter = (staffId && staffId !== 'ALL' ? String(staffId) : '') ||
      (assignedStaffId && assignedStaffId !== 'ALL' ? String(assignedStaffId) : '');

    const hasAreaFilter = Boolean(area && area !== 'ALL' && String(area).trim() !== '');
    if (hasAreaFilter) {
      baseQuery.area = area;
    }

    const hasSearchFilter = Boolean(search && String(search).trim() !== '');
    if (hasSearchFilter) {
      const escapedSearch = String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const searchRegex = new RegExp(escapedSearch, 'i');
      baseQuery.$or = [
        { name: searchRegex },
        { phone: searchRegex },
        { customerId: searchRegex },
        { area: searchRegex }
      ];
    }

    const hasAnyFilter = hasAreaFilter || hasSearchFilter || Boolean(statusFilter) || Boolean(staffFilter);

    const p = Math.max(1, parseInt(String(page)) || 1);
    let l = limit === 'all' || limit === 'ALL' || limit === '0' ? 5000 : (parseInt(String(limit)) || 100);
    if (l <= 0) l = 100;

    const sortStr = String(sortBy || 'id_asc');
    let sortObj: any = { customerId: 1 };
    if (sortStr === 'id_desc') sortObj = { customerId: -1 };
    else if (sortStr === 'name_asc') sortObj = { name: 1 };
    else if (sortStr === 'name_desc') sortObj = { name: -1 };
    else if (sortStr === 'newest') sortObj = { createdAt: -1 };
    else if (sortStr === 'oldest') sortObj = { createdAt: 1 };

    const skip = (p - 1) * l;
    const useDefaultActiveFirst = !hasAnyFilter && sortStr === 'id_asc';
    const useExplicitStatusSort = sortStr === 'status_asc' || sortStr === 'status_desc';
    const isConsolidated = !targetBranchId;

    const perBranchResults = await mapAcrossUserBranches(req, branchId, 'customers', async (branch) => {
      const syncKey = String(branch._id || branch.code || 'PP');
      const now = Date.now();
      if (now - (customerOverdueSyncMap.get(syncKey) || 0) >= CUSTOMER_OD_SYNC_COOLDOWN_MS) {
        customerOverdueSyncMap.set(syncKey, now);
        await syncTenantOverdueLoanStatuses(branch._id).catch(() => {});
      }

      const query: any = { ...baseQuery };
      const loanScopeQuery: any = {};
      if (branch._id) {
        query.branchId = branch._id;
        loanScopeQuery.branchId = branch._id;
      }

      if (staffFilter) {
        const staffGroupIds = await Group.find({ ...loanScopeQuery, staffId: staffFilter }).distinct('_id');
        const [loanCustIds, grpCustIds] = await Promise.all([
          Loan.distinct('customerId', {
            ...loanScopeQuery,
            $or: [
              { assignedStaffId: staffFilter },
              ...(staffGroupIds.length > 0 ? [{ groupId: { $in: staffGroupIds } }] : [])
            ]
          }),
          staffGroupIds.length > 0
            ? Customer.distinct('_id', { ...loanScopeQuery, activeGroupId: { $in: staffGroupIds } })
            : Promise.resolve([])
        ]);
        const allowedSet = new Set([...loanCustIds, ...grpCustIds].map((id: any) => String(id)));
        const allowedIds = Array.from(allowedSet).map((id) => new mongoose.Types.ObjectId(id));
        query._id = { $in: allowedIds };
      }

      if (statusFilter) {
        if (statusFilter === 'NO_LOAN') {
          const allLoanCustIds = await Loan.distinct('customerId', loanScopeQuery);
          const excluded = new Set(allLoanCustIds.map((id: any) => String(id)));
          if (query._id?.$in) {
            query._id = { $in: query._id.$in.filter((id: any) => !excluded.has(String(id))) };
          } else {
            query._id = { $nin: allLoanCustIds };
          }
        } else if (statusFilter === 'CLOSED' || statusFilter === 'SETTLED') {
          const [statusCustIds, liveCustIds] = await Promise.all([
            Loan.distinct('customerId', { ...loanScopeQuery, status: statusFilter }),
            Loan.distinct('customerId', { ...loanScopeQuery, status: { $in: ['ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD', 'BAD_DEBT'] } })
          ]);
          const liveSet = new Set(liveCustIds.map((id: any) => String(id)));
          let matched = statusCustIds.filter((id: any) => !liveSet.has(String(id)));
          if (query._id?.$in) {
            const existingSet = new Set(query._id.$in.map((id: any) => String(id)));
            matched = matched.filter((id: any) => existingSet.has(String(id)));
          }
          query._id = { $in: matched };
        } else {
          let matched = await Loan.distinct('customerId', { ...loanScopeQuery, status: statusFilter });
          if (query._id?.$in) {
            const existingSet = new Set(query._id.$in.map((id: any) => String(id)));
            matched = matched.filter((id: any) => existingSet.has(String(id)));
          }
          query._id = { $in: matched };
        }
      }

      const needStatusBuckets = useDefaultActiveFirst || useExplicitStatusSort;
      const [
        total,
        activeCount,
        closedCount,
        activeLoansCount,
        closedLoansCount,
        liveOdCustIds,
        closedOdCustIds,
        badDebtCustIds,
        activeOnlyCustIds,
        allClosedLoanCustIds
      ] = await Promise.all([
        Customer.countDocuments(query),
        Customer.countDocuments({ ...query, status: 'ACTIVE' }),
        Customer.countDocuments({ ...query, status: { $in: ['CLOSED', 'SETTLED', 'INACTIVE'] } }),
        Loan.countDocuments({ ...loanScopeQuery, status: { $in: ['ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD', 'BAD_DEBT'] } }),
        Loan.countDocuments({ ...loanScopeQuery, status: { $in: ['CLOSED', 'SETTLED'] } }),
        Loan.distinct('customerId', { ...loanScopeQuery, status: { $in: ['LIVE_OD', 'OVERDUE'] } }),
        Loan.distinct('customerId', { ...loanScopeQuery, status: 'CLOSED_OD' }),
        Loan.distinct('customerId', { ...loanScopeQuery, status: 'BAD_DEBT' }),
        Loan.distinct('customerId', { ...loanScopeQuery, status: 'ACTIVE' }),
        Loan.distinct('customerId', { ...loanScopeQuery, status: { $in: ['CLOSED', 'SETTLED'] } })
      ]);

      const branchSkip = isConsolidated ? 0 : skip;
      const branchLimit = isConsolidated ? skip + l : l;

      let customers: any[];
      const liveOdSet = new Set(liveOdCustIds.map((id: any) => String(id)));
      const closedOdSet = new Set(closedOdCustIds.map((id: any) => String(id)));
      const badDebtSet = new Set(badDebtCustIds.map((id: any) => String(id)));
      const activeOnlySet = new Set(activeOnlyCustIds.map((id: any) => String(id)));
      const allLiveCustIds = Array.from(new Set([...liveOdSet, ...closedOdSet, ...badDebtSet, ...activeOnlySet])).map(
        (id) => new mongoose.Types.ObjectId(id)
      );
      const closedOnlyCustIds = allClosedLoanCustIds.filter(
        (id: any) => !liveOdSet.has(String(id)) && !closedOdSet.has(String(id)) && !badDebtSet.has(String(id)) && !activeOnlySet.has(String(id))
      );
      let closedIdSet = new Set<string>(closedOnlyCustIds.map((id: any) => String(id)));

      const combineBucketQuery = (bucketIdFilter: any) => {
        if (!query._id) {
          return { ...query, _id: bucketIdFilter };
        }
        const { _id: existingIdFilter, ...rest } = query;
        return {
          ...rest,
          $and: [...(rest.$and || []), { _id: existingIdFilter }, { _id: bucketIdFilter }]
        };
      };

      const [activeBorrowersCount, closedBorrowersCount] = await Promise.all([
        Customer.countDocuments(combineBucketQuery({ $in: allLiveCustIds })),
        Customer.countDocuments(combineBucketQuery({ $in: closedOnlyCustIds }))
      ]);

      if (needStatusBuckets) {
        if (sortStr === 'status_desc') {
          customers = await fetchBucketedCustomers(
            [
              combineBucketQuery({ $in: closedOnlyCustIds }),
              combineBucketQuery({ $in: allLiveCustIds }),
              combineBucketQuery({ $nin: [...allLiveCustIds, ...closedOnlyCustIds] })
            ],
            { customerId: 1 },
            branchSkip,
            branchLimit
          );
        } else {
          // Priority: LIVE_OD -> CLOSED_OD -> BAD_DEBT -> ACTIVE -> CLOSED/No Loan
          const b1 = liveOdCustIds;
          const b2 = closedOdCustIds.filter((id: any) => !liveOdSet.has(String(id)));
          const b3 = badDebtCustIds.filter((id: any) => !liveOdSet.has(String(id)) && !closedOdSet.has(String(id)));
          const b4 = activeOnlyCustIds.filter(
            (id: any) => !liveOdSet.has(String(id)) && !closedOdSet.has(String(id)) && !badDebtSet.has(String(id))
          );
          customers = await fetchBucketedCustomers(
            [
              combineBucketQuery({ $in: b1 }),
              combineBucketQuery({ $in: b2 }),
              combineBucketQuery({ $in: b3 }),
              combineBucketQuery({ $in: b4 }),
              combineBucketQuery({ $nin: allLiveCustIds })
            ],
            { customerId: 1 },
            branchSkip,
            branchLimit
          );
        }
      } else {
        customers = await Customer.find(query)
          .populate('branchId', 'name code')
          .populate('activeGroupId', 'name collectionDay groupCode staffId staffName')
          .sort(sortObj)
          .skip(branchSkip)
          .limit(branchLimit)
          .lean();
      }

      const customerIds = customers.map(c => c._id);
      const loans = customerIds.length > 0
        ? await Loan.find({ customerId: { $in: customerIds } })
            .select('customerId loanNumber loanAccountNumber status principal totalPayable totalReceivable amountPaid totalPaid outstandingTotal productType productTier groupId assignedStaffId assignedStaffName disbursedDate createdAt')
            .populate('assignedStaffId', 'name')
            .populate('groupId', 'name collectionDay groupCode staffId staffName')
            .lean()
        : [];

      const loanMap = new Map<string, any>();
      for (const loan of loans) {
        const key = String(loan.customerId);
        const existing = loanMap.get(key);
        const newScore = getLoanPriorityScore(loan, statusFilter);
        const curScore = existing ? getLoanPriorityScore(existing, statusFilter) : -1;
        if (
          !existing ||
          newScore > curScore ||
          (newScore === curScore &&
            new Date(loan.disbursedDate || loan.createdAt || 0).getTime() >
              new Date(existing.disbursedDate || existing.createdAt || 0).getTime())
        ) {
          loanMap.set(key, loan);
        }
      }

      const enhanced = customers.map(c => {
        const doc: any = attachBranchRef(c, branch);
        const latestLoan = loanMap.get(String(c._id)) || null;
        doc.loan = latestLoan;
        if (!doc.activeGroupId && latestLoan?.groupId) {
          doc.activeGroupId = latestLoan.groupId;
        }
        doc.staffName =
          latestLoan?.assignedStaffId?.name ||
          latestLoan?.assignedStaffName ||
          (doc.activeGroupId as any)?.staffName ||
          '';
        const cid = String(c._id);
        if (sortStr === 'status_desc') {
          doc._bucketRank = closedIdSet.has(cid) ? 0 : (liveOdSet.has(cid) || closedOdSet.has(cid) || badDebtSet.has(cid) || activeOnlySet.has(cid) ? 1 : 2);
        } else if (useDefaultActiveFirst || sortStr === 'status_asc') {
          doc._bucketRank = liveOdSet.has(cid)
            ? 0
            : closedOdSet.has(cid)
            ? 1
            : badDebtSet.has(cid)
            ? 2
            : activeOnlySet.has(cid)
            ? 3
            : 4;
        }
        return doc;
      });

      return {
        total,
        activeCount,
        closedCount,
        activeBorrowersCount,
        closedBorrowersCount,
        activeLoansCount,
        closedLoansCount,
        customers: enhanced
      };
    });

    const total = perBranchResults.reduce((s, r) => s + r.total, 0);
    const activeCount = perBranchResults.reduce((s, r) => s + r.activeCount, 0);
    const closedCount = perBranchResults.reduce((s, r) => s + r.closedCount, 0);
    const activeBorrowersCount = perBranchResults.reduce((s, r) => s + r.activeBorrowersCount, 0);
    const closedBorrowersCount = perBranchResults.reduce((s, r) => s + r.closedBorrowersCount, 0);
    const activeLoansCount = perBranchResults.reduce((s, r) => s + r.activeLoansCount, 0);
    const closedLoansCount = perBranchResults.reduce((s, r) => s + r.closedLoansCount, 0);

    let mergedCustomers = perBranchResults.flatMap(r => r.customers);
    if (perBranchResults.length > 1) {
      mergedCustomers.sort((a: any, b: any) => {
        if (useDefaultActiveFirst || useExplicitStatusSort) {
          const rankDiff = (a._bucketRank ?? 9) - (b._bucketRank ?? 9);
          if (rankDiff !== 0) return rankDiff;
          return String(a.customerId || '').localeCompare(String(b.customerId || ''));
        }
        if (sortStr === 'id_desc') return String(b.customerId || '').localeCompare(String(a.customerId || ''));
        if (sortStr === 'name_asc') return String(a.name || '').localeCompare(String(b.name || ''));
        if (sortStr === 'name_desc') return String(b.name || '').localeCompare(String(a.name || ''));
        if (sortStr === 'newest') return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
        if (sortStr === 'oldest') return new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime();
        return String(a.customerId || '').localeCompare(String(b.customerId || ''));
      });
      mergedCustomers = mergedCustomers.slice(skip, skip + l);
    }

    const enhancedCustomers = mergedCustomers.map(({ _bucketRank, ...rest }) => rest);

    res.json({
      success: true,
      customers: enhancedCustomers,
      counts: {
        total,
        active: activeCount,
        closed: closedCount,
        activeBorrowersCount,
        closedBorrowersCount,
        activeLoansCount,
        closedLoansCount
      },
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

// GET /api/customers/check-duplicate - Real-time duplicate entry detector for KYC and contact numbers
router.get('/check-duplicate', async (req: Request, res: Response) => {
  try {
    const {
      aadharNumber,
      voterIdNumber,
      smartCardNumber,
      panNumber,
      phone,
      excludeId
    } = req.query;

    const conditions: any[] = [];
    const fieldMap: Record<string, string> = {};

    if (aadharNumber && String(aadharNumber).trim().length >= 4) {
      const cleanAadhar = String(aadharNumber).trim();
      conditions.push({ aadharNumber: cleanAadhar });
      fieldMap['aadharNumber'] = cleanAadhar;
    }

    if (voterIdNumber && String(voterIdNumber).trim().length >= 3) {
      const cleanVoter = String(voterIdNumber).trim().toUpperCase();
      conditions.push({ voterIdNumber: cleanVoter });
      fieldMap['voterIdNumber'] = cleanVoter;
    }

    if (smartCardNumber && String(smartCardNumber).trim().length >= 3) {
      const cleanSmart = String(smartCardNumber).trim().toUpperCase();
      conditions.push({ smartCardNumber: cleanSmart });
      fieldMap['smartCardNumber'] = cleanSmart;
    }

    if (panNumber && String(panNumber).trim().length >= 5) {
      const cleanPan = String(panNumber).trim().toUpperCase();
      conditions.push({ panNumber: cleanPan });
      fieldMap['panNumber'] = cleanPan;
    }

    if (phone && String(phone).trim().length >= 8) {
      const cleanPhone = String(phone).trim();
      conditions.push({ phone: cleanPhone });
      fieldMap['phone'] = cleanPhone;
    }

    if (conditions.length === 0) {
      res.json({ success: true, exists: false });
      return;
    }

    const query: any = { $or: conditions };
    if (excludeId && mongoose.Types.ObjectId.isValid(String(excludeId))) {
      query._id = { $ne: excludeId };
    }

    const dupLocated = await findTenantForId(() => Customer.findOne(query).lean());
    const existingCustomer: any = dupLocated?.doc || null;

    if (!existingCustomer) {
      res.json({ success: true, exists: false });
      return;
    }

    const dupBranch = existingCustomer.branchId
      ? await withTenant('PP', () => Branch.findById(existingCustomer.branchId).select('name code').lean()).catch(() => null)
      : null;

    // Determine which field matched
    let matchedField = 'KYC Number';
    let matchedValue = '';

    if (fieldMap['aadharNumber'] && existingCustomer.aadharNumber === fieldMap['aadharNumber']) {
      matchedField = 'Aadhaar Card';
      matchedValue = existingCustomer.aadharNumber;
    } else if (fieldMap['voterIdNumber'] && existingCustomer.voterIdNumber?.toUpperCase() === fieldMap['voterIdNumber']) {
      matchedField = 'Voter ID';
      matchedValue = existingCustomer.voterIdNumber;
    } else if (fieldMap['smartCardNumber'] && existingCustomer.smartCardNumber?.toUpperCase() === fieldMap['smartCardNumber']) {
      matchedField = 'Smart Card (Ration Card)';
      matchedValue = existingCustomer.smartCardNumber;
    } else if (fieldMap['panNumber'] && existingCustomer.panNumber?.toUpperCase() === fieldMap['panNumber']) {
      matchedField = 'PAN Card';
      matchedValue = existingCustomer.panNumber;
    } else if (fieldMap['phone'] && existingCustomer.phone === fieldMap['phone']) {
      matchedField = 'Phone Number';
      matchedValue = existingCustomer.phone;
    }

    res.json({
      success: true,
      exists: true,
      matchedField,
      matchedValue,
      customer: {
        _id: existingCustomer._id,
        customerId: existingCustomer.customerId,
        name: existingCustomer.name,
        phone: existingCustomer.phone,
        area: existingCustomer.area,
        branchName: dupBranch?.name || existingCustomer.area || '',
        aadharNumber: existingCustomer.aadharNumber,
        voterIdNumber: existingCustomer.voterIdNumber,
        smartCardNumber: existingCustomer.smartCardNumber,
        panNumber: existingCustomer.panNumber,
        spouseName: existingCustomer.spouseName,
        nomineeName: existingCustomer.nomineeName,
        nomineePhone: existingCustomer.nomineePhone,
        nomineeRelationship: existingCustomer.nomineeRelationship
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/:id', requirePagePermission('customers', 'VIEW'), async (req: Request, res: Response) => {
  try {
    const located = await findTenantForId<any>(() =>
      Customer.findById(req.params.id).populate('activeGroupId')
    );

    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Customer not found' });
      return;
    }

    const customer: any = located.doc;
    const rawBranchId = (customer.branchId as any)?._id || customer.branchId;

    // Branch authorization check
    if (!assertBranchActionPermission(req, res, 'customers', 'VIEW', rawBranchId)) return;

    const custBranchCode = located.tenant;
    const branchObj = rawBranchId
      ? await withTenant('PP', () => Branch.findById(rawBranchId).select('_id name code').lean()).catch(() => null)
      : null;

    // Fetch related loan history in customer's branch
    const { loans, activeLoan, installments, payments, followUps } = await withTenant(custBranchCode, async () => {
      const lList = await Loan.find({ customerId: customer!._id })
        .populate('groupId', 'name collectionDay monthlyScheduleType monthlyDayOfMonth monthlyWeekOrdinal monthlyWeekday')
        .sort({ createdAt: -1 });

      const aLoan = lList.find(l => isLoanActiveStatus(l.status)) || lList[0];
      let insts: any[] = [];
      let pymts: any[] = [];

      if (aLoan) {
        insts = await Installment.find({ loanId: aLoan._id }).sort({ installmentNumber: 1 });
        const rawPymts = await Payment.find({ loanId: aLoan._id, isReversed: false })
          .populate('collectorId', 'name')
          .sort({ paymentDate: -1 });
        pymts = mergeLedgerReceipts(aLoan, insts, rawPymts);
      }

      const fUps = await FollowUp.find({ customerId: customer!._id }).sort({ createdAt: -1 });
      return { loans: lList, activeLoan: aLoan, installments: insts, payments: pymts, followUps: fUps };
    });

    const customerResponse: any = customer.toObject ? customer.toObject() : { ...customer };
    if (branchObj) customerResponse.branchId = branchObj;

    res.json({
      success: true,
      customer: customerResponse,
      loans,
      activeLoan,
      installments,
      payments,
      followUps
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.post('/', requirePagePermission('customers', 'DELETE'), async (req: Request, res: Response) => {
  try {
    const {
      name,
      phone,
      nomineePhone,
      address,
      area,
      activeGroupId,
      notes,
      smartCardNumber,
      aadharNumber,
      voterIdNumber,
      panNumber,
      spouseName,
      nomineeName,
      nomineeRelationship
    } = req.body;

    if (!name) {
      res.status(400).json({ success: false, message: 'Customer name is required' });
      return;
    }

    // Duplicate check on KYC & Phone
    const dupChecks: any[] = [];
    if (aadharNumber && String(aadharNumber).trim().length >= 4) {
      dupChecks.push({ aadharNumber: String(aadharNumber).trim() });
    }
    if (voterIdNumber && String(voterIdNumber).trim().length >= 3) {
      dupChecks.push({ voterIdNumber: String(voterIdNumber).trim().toUpperCase() });
    }
    if (smartCardNumber && String(smartCardNumber).trim().length >= 3) {
      dupChecks.push({ smartCardNumber: String(smartCardNumber).trim().toUpperCase() });
    }
    if (panNumber && String(panNumber).trim().length >= 5) {
      dupChecks.push({ panNumber: String(panNumber).trim().toUpperCase() });
    }
    if (phone && String(phone).trim().length >= 8) {
      dupChecks.push({ phone: String(phone).trim() });
    }

    if (dupChecks.length > 0) {
      const existing = await Customer.findOne({ $or: dupChecks }).populate('branchId', 'name').lean();
      if (existing) {
        let fieldName = 'KYC details';
        if (aadharNumber && existing.aadharNumber === String(aadharNumber).trim()) fieldName = 'Aadhaar Number';
        else if (voterIdNumber && existing.voterIdNumber?.toUpperCase() === String(voterIdNumber).trim().toUpperCase()) fieldName = 'Voter ID';
        else if (smartCardNumber && existing.smartCardNumber?.toUpperCase() === String(smartCardNumber).trim().toUpperCase()) fieldName = 'Smart Card';
        else if (panNumber && existing.panNumber?.toUpperCase() === String(panNumber).trim().toUpperCase()) fieldName = 'PAN Number';
        else if (phone && existing.phone === String(phone).trim()) fieldName = 'Phone Number';

        res.status(400).json({
          success: false,
          message: `Customer already exists with this ${fieldName}: ${existing.name} (${existing.customerId}) in ${(existing.branchId as any)?.name || existing.area || 'system'}`
        });
        return;
      }
    }

    const reqTarget = getRequestTargetBranchId(req);
    const branchId = (reqTarget && reqTarget !== 'ALL' ? reqTarget : '') || req.user?.branchId;
    if (!branchId) {
      res.status(400).json({ success: false, message: 'Branch ID is required' });
      return;
    }
    if (!assertBranchActionPermission(req, res, 'customers', 'DELETE', branchId)) return;

    const branch = await withTenant('PP', () => Branch.findById(branchId));
    const customerId = await getNextCustomerId(branch?.code || 'PP');

    const customer = await Customer.create({
      customerId,
      name: name.trim(),
      phone: phone ? String(phone).trim() : '',
      nomineePhone: nomineePhone ? String(nomineePhone).trim() : '',
      address: address ? String(address).trim() : '',
      area: area ? String(area).trim() : '',
      branchId,
      activeGroupId: activeGroupId || null,
      notes: notes || '',
      smartCardNumber: smartCardNumber ? String(smartCardNumber).trim().toUpperCase() : '',
      aadharNumber: aadharNumber ? String(aadharNumber).trim() : '',
      voterIdNumber: voterIdNumber ? String(voterIdNumber).trim().toUpperCase() : '',
      panNumber: panNumber ? String(panNumber).trim().toUpperCase() : '',
      spouseName: spouseName ? String(spouseName).trim() : '',
      nomineeName: nomineeName ? String(nomineeName).trim() : '',
      nomineeRelationship: nomineeRelationship ? String(nomineeRelationship).trim() : '',
      status: 'ACTIVE'
    });

    invalidateDashboardCache(customer.branchId);
    res.status(201).json({ success: true, customer });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.put('/:id', requirePagePermission('customers', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const located = await findTenantForId<any>(() => Customer.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Customer not found' });
      return;
    }
    const customer: any = located.doc;

    if (!assertBranchActionPermission(req, res, 'customers', 'EDIT', customer.branchId)) return;

    const updated = await withTenant(located.tenant, async () => {
      const {
        name,
        phone,
        spouseName,
        nomineeName,
        nomineeRelationship,
        nomineePhone,
        address,
        area,
        smartCardNumber,
        aadharNumber,
        voterIdNumber,
        panNumber,
        activeGroupId,
        status,
        notes
      } = req.body;

      // Duplicate check on KYC & Phone excluding current customer
      const dupChecks: any[] = [];
      if (aadharNumber && String(aadharNumber).trim().length >= 4) {
        dupChecks.push({ aadharNumber: String(aadharNumber).trim() });
      }
      if (voterIdNumber && String(voterIdNumber).trim().length >= 3) {
        dupChecks.push({ voterIdNumber: String(voterIdNumber).trim().toUpperCase() });
      }
      if (smartCardNumber && String(smartCardNumber).trim().length >= 3) {
        dupChecks.push({ smartCardNumber: String(smartCardNumber).trim().toUpperCase() });
      }
      if (panNumber && String(panNumber).trim().length >= 5) {
        dupChecks.push({ panNumber: String(panNumber).trim().toUpperCase() });
      }
      if (phone && String(phone).trim().length >= 8) {
        dupChecks.push({ phone: String(phone).trim() });
      }

      if (dupChecks.length > 0) {
        const existing = await Customer.findOne({ _id: { $ne: req.params.id }, $or: dupChecks }).lean();
        if (existing) {
          let fieldName = 'KYC details';
          if (aadharNumber && existing.aadharNumber === String(aadharNumber).trim()) fieldName = 'Aadhaar Number';
          else if (voterIdNumber && existing.voterIdNumber?.toUpperCase() === String(voterIdNumber).trim().toUpperCase()) fieldName = 'Voter ID';
          else if (smartCardNumber && existing.smartCardNumber?.toUpperCase() === String(smartCardNumber).trim().toUpperCase()) fieldName = 'Smart Card';
          else if (panNumber && existing.panNumber?.toUpperCase() === String(panNumber).trim().toUpperCase()) fieldName = 'PAN Number';
          else if (phone && existing.phone === String(phone).trim()) fieldName = 'Phone Number';

          return {
            errorStatus: 400,
            errorMessage: `Cannot update: ${fieldName} already belongs to another customer: ${existing.name} (${existing.customerId})`
          };
        }
      }

      const oldGroupId = customer.activeGroupId ? String(customer.activeGroupId) : null;
      if (name) customer.name = String(name).trim();
      if (phone !== undefined) customer.phone = String(phone).trim();
      if (spouseName !== undefined) customer.spouseName = String(spouseName).trim();
      if (nomineeName !== undefined) customer.nomineeName = String(nomineeName).trim();
      if (nomineeRelationship !== undefined) customer.nomineeRelationship = String(nomineeRelationship).trim();
      if (nomineePhone !== undefined) customer.nomineePhone = String(nomineePhone).trim();
      if (address !== undefined) customer.address = String(address).trim();
      if (area !== undefined) customer.area = String(area).trim();
      if (smartCardNumber !== undefined) customer.smartCardNumber = String(smartCardNumber).trim().toUpperCase();
      if (aadharNumber !== undefined) customer.aadharNumber = String(aadharNumber).trim();
      if (voterIdNumber !== undefined) customer.voterIdNumber = String(voterIdNumber).trim().toUpperCase();
      if (panNumber !== undefined) customer.panNumber = String(panNumber).trim().toUpperCase();
      if (activeGroupId !== undefined) customer.activeGroupId = activeGroupId || null;
      if (status) customer.status = status;
      if (notes !== undefined) customer.notes = notes;

      await customer.save();

      // Sync denormalized borrower fields onto existing Loan documents
      const loanSync: any = {};
      if (name) loanSync.customerName = customer.name;
      if (phone !== undefined) loanSync.customerPhone = customer.phone;
      if (spouseName !== undefined) loanSync.spouseName = customer.spouseName;
      if (nomineeName !== undefined) loanSync.nomineeName = customer.nomineeName;
      if (nomineePhone !== undefined) loanSync.nomineePhone = customer.nomineePhone;
      if (area !== undefined) loanSync.area = customer.area;
      if (Object.keys(loanSync).length > 0) {
        await Loan.updateMany({ customerId: customer._id }, { $set: loanSync });
      }

      // Sync Group head fields if this customer is a group head
      const headSync: any = {};
      if (name) headSync.headName = customer.name;
      if (phone !== undefined) headSync.headPhone = customer.phone;
      if (Object.keys(headSync).length > 0) {
        await Group.updateMany({ headCustomerId: customer._id }, { $set: headSync });
      }

      // Refresh Group.totalMembers if activeGroupId changed
      const newGroupId = customer.activeGroupId ? String(customer.activeGroupId) : null;
      if (activeGroupId !== undefined && newGroupId !== oldGroupId) {
        for (const gid of [oldGroupId, newGroupId].filter(Boolean) as string[]) {
          const cnt = await Customer.countDocuments({ activeGroupId: gid });
          await Group.findByIdAndUpdate(gid, { totalMembers: cnt });
        }
      }

      invalidateDashboardCache(customer.branchId);
      return { customer };
    });

    if ((updated as any).errorStatus) {
      res.status((updated as any).errorStatus).json({ success: false, message: (updated as any).errorMessage });
      return;
    }

    res.json({ success: true, customer: (updated as any).customer, message: 'Customer profile updated successfully' });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Delete customer (Requires DELETE permission on 'customers')
router.delete('/:id', requirePagePermission('customers', 'DELETE'), async (req: Request, res: Response) => {
  try {
    const located = await findTenantForId<any>(() => Customer.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Customer not found' });
      return;
    }
    const customer: any = located.doc;
    if (!assertBranchActionPermission(req, res, 'customers', 'DELETE', customer.branchId)) return;

    const delRes = await withTenant(located.tenant, async () => {
      const hasLoans = await Loan.exists({ customerId: customer._id });
      if (hasLoans) {
        return { blocked: true };
      }

      await FollowUp.deleteMany({ customerId: customer._id });
      await Group.updateMany(
        { headCustomerId: customer._id },
        { $set: { headCustomerId: null, headName: '', headPhone: '' } }
      );
      const prevGroupId = customer.activeGroupId;
      await Customer.findByIdAndDelete(customer._id);
      if (prevGroupId) {
        const cnt = await Customer.countDocuments({ activeGroupId: prevGroupId });
        await Group.findByIdAndUpdate(prevGroupId, { totalMembers: cnt });
      }
      invalidateDashboardCache(customer.branchId);
      return { blocked: false };
    });

    if (delRes.blocked) {
      res.status(400).json({
        success: false,
        message: `Cannot delete ${customer.name} (${customer.customerId}) because they have existing loan records.`
      });
      return;
    }

    res.json({ success: true, message: `Customer ${customer.name} deleted successfully` });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
