import { Router, Request, Response } from 'express';
import mongoose from 'mongoose';
import { Customer } from '../models/Customer';
import { Loan } from '../models/Loan';
import { Installment } from '../models/Installment';
import { Group } from '../models/Group';
import { Payment } from '../models/Payment';
import { Branch } from '../models/Branch';
import { FollowUp } from '../models/FollowUp';
import { CollectionDeletionRequest } from '../models/CollectionDeletionRequest';
import { CashTransaction } from '../models/CashTransaction';
import { DailyLedgerSnapshot } from '../models/DailyLedgerSnapshot';
import { User } from '../models/User';
import { resolveGroupHeadFields, resolveStaffAssignment } from '../utils/entitySyncHelpers';
import { withTenant, withPrimary } from '../config/tenantContext';
import { attachBranchRef, findTenantForId, getCachedActiveBranches, mapAcrossUserBranches, resolveScopedBranchId } from '../utils/branchScope';
import { authenticate } from '../middleware/auth';
import { assertBranchActionPermission, enforceBranchScope, requirePagePermission } from '../middleware/roles';
import { getUserPagePermission, hasMinPermission } from '../utils/permissions';
import {
  validatePhone10,
  normalizeGuardianRelation,
  validateAadhaar12,
  validateSmartCard12,
  validatePan10,
  validateVoterId
} from '../utils/phoneValidation';
import { parseExcelDate } from '../utils/dateUtils';
import { calculateInstallmentDueDate, applyLoanTierAndBalanceGuard } from '../services/loanCalculator';
import { getNextReceiptNumber } from '../services/receiptService';
import { updateCustomerIdAndSyncLoans } from '../services/customerService';
import { invalidateLedgerCache } from './cashbookRoutes';
import { invalidateDashboardCache } from './dashboardRoutes';
import { hardDeleteAndRevertPayment } from './collectionRoutes';
import { adjustBranchCurrentAccountBalance, recordCashbookEntry, recordSavingsReturnRefundOnClosure } from '../services/cashbookService';
import { ACTIVE_PORTFOLIO_STATUSES, resolveOverdueLoanStatus } from '../utils/loanStatus';
import {
  buildCustomerIdSearchRegex,
  buildLoanNumberSearchRegex,
  formatShortCustomerId,
  formatShortLoanNumber,
  parseGroupCodeSearchNumber,
  resolveAndValidateGroupCodeInput,
  resolveAndValidateLoanNumberInput
} from '../utils/loanNumberSearch';
import { diffAuditFields, formatAuditFieldValue, recordDbAuditLog, archiveDeletedRecord } from '../utils/auditLogger';
import {
  CUSTOMER_MERGE_FIELDS,
  ACTIVE_MERGE_GROUP_STATUSES,
  resequenceMergedCustomerLoans,
  executeCustomerMerge
} from '../services/customerMergeService';

const router = Router();

router.use(authenticate);
router.use(enforceBranchScope);
router.use(requirePagePermission('master-data', 'VIEW'));

// Overall Database Stats
router.get('/stats', async (req: Request, res: Response) => {
  try {
    const { branchId } = req.query;
    const targetBranch = resolveScopedBranchId(req, branchId, 'master-data');
    const query: any = {};
    if (targetBranch) {
      query.branchId = targetBranch;
    }

    const fetchBranchStats = async (bQuery: any) => {
      const disbursedStatuses = ['DISBURSED', 'ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD', 'CLOSED', 'SETTLED', 'BAD_DEBT'];
      const matchStage = [{
        $match: {
          status: { $in: disbursedStatuses },
          ...(bQuery.branchId ? { branchId: new mongoose.Types.ObjectId(String(bQuery.branchId)) } : {})
        }
      }];
      const [
        totalCustomers,
        activeCustomers,
        totalLoans,
        activeLoans,
        closedLoans,
        settledLoans,
        totalGroups,
        totalInstallments,
        totalPayments,
        totalCashTransactions,
        loanAgg
      ] = await Promise.all([
        Customer.countDocuments(bQuery),
        Customer.countDocuments({ ...bQuery, status: 'ACTIVE' }),
        Loan.countDocuments(bQuery),
        Loan.countDocuments({ ...bQuery, status: { $in: ['ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD'] } }),
        Loan.countDocuments({ ...bQuery, status: 'CLOSED' }),
        Loan.countDocuments({ ...bQuery, status: 'SETTLED' }),
        Group.countDocuments(bQuery),
        Installment.countDocuments(bQuery.branchId ? { branchId: bQuery.branchId } : {}),
        Payment.countDocuments(bQuery.branchId ? { branchId: bQuery.branchId } : {}),
        CashTransaction.countDocuments(bQuery.branchId ? { branchId: bQuery.branchId } : {}),
        Loan.aggregate([
          ...matchStage,
          {
            $group: {
              _id: null,
              totalPrincipal: { $sum: '$principal' },
              totalContractual: { $sum: '$totalPayable' },
              totalPaid: { $sum: '$totalPaid' },
              totalOutstanding: { $sum: '$outstandingTotal' }
            }
          }
        ])
      ]);

      const fin = loanAgg[0] || {
        totalPrincipal: 0,
        totalContractual: 0,
        totalPaid: 0,
        totalOutstanding: 0
      };

      return {
        totalCustomers,
        activeCustomers,
        totalLoans,
        activeLoans,
        closedLoans,
        settledLoans,
        totalGroups,
        totalInstallments,
        totalPayments,
        totalCashTransactions,
        financials: fin
      };
    };

    let statsData: any;
    if (query.branchId) {
      statsData = await withTenant(String(query.branchId), () => fetchBranchStats(query));
    } else {
      const perBranchStats = await mapAcrossUserBranches(req, branchId, 'master-data', async (branch) =>
        fetchBranchStats(branch._id ? { branchId: branch._id } : {})
      );
      statsData = perBranchStats.reduce(
        (acc, st) => ({
          totalCustomers: acc.totalCustomers + st.totalCustomers,
          activeCustomers: acc.activeCustomers + st.activeCustomers,
          totalLoans: acc.totalLoans + st.totalLoans,
          activeLoans: acc.activeLoans + st.activeLoans,
          closedLoans: acc.closedLoans + st.closedLoans,
          settledLoans: acc.settledLoans + st.settledLoans,
          totalGroups: acc.totalGroups + st.totalGroups,
          totalInstallments: acc.totalInstallments + st.totalInstallments,
          totalPayments: acc.totalPayments + st.totalPayments,
          totalCashTransactions: acc.totalCashTransactions + st.totalCashTransactions,
          financials: {
            totalPrincipal: acc.financials.totalPrincipal + st.financials.totalPrincipal,
            totalContractual: acc.financials.totalContractual + st.financials.totalContractual,
            totalPaid: acc.financials.totalPaid + st.financials.totalPaid,
            totalOutstanding: acc.financials.totalOutstanding + st.financials.totalOutstanding
          }
        }),
        {
          totalCustomers: 0,
          activeCustomers: 0,
          totalLoans: 0,
          activeLoans: 0,
          closedLoans: 0,
          settledLoans: 0,
          totalGroups: 0,
          totalInstallments: 0,
          totalPayments: 0,
          totalCashTransactions: 0,
          financials: { totalPrincipal: 0, totalContractual: 0, totalPaid: 0, totalOutstanding: 0 }
        }
      );
    }

    res.json({
      success: true,
      stats: {
        customers: { total: statsData.totalCustomers, active: statsData.activeCustomers },
        loans: {
          total: statsData.totalLoans,
          active: statsData.activeLoans,
          closed: statsData.closedLoans,
          settled: statsData.settledLoans,
          ...statsData.financials
        },
        groups: statsData.totalGroups,
        installments: statsData.totalInstallments,
        payments: statsData.totalPayments,
        cashTransactions: statsData.totalCashTransactions
      }
    });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// ================= CUSTOMERS MASTER =================

router.get('/customers', async (req: Request, res: Response) => {
  try {
    const { search, area, status, branchId, page = 1, limit = 50, sortBy = 'id_asc' } = req.query;
    const targetBranchId = resolveScopedBranchId(req, branchId, 'master-data');
    const baseQuery: any = {};

    if (area && area !== 'ALL' && String(area).trim()) {
      const escapedArea = String(area).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      baseQuery.area = new RegExp(escapedArea, 'i');
    }
    if (status) baseQuery.status = status;

    if (search && String(search).trim()) {
      const trimmed = String(search).trim();
      const searchRegex = new RegExp(trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      const custIdSearchRegex = buildCustomerIdSearchRegex(trimmed);
      const digitsOnly = trimmed.replace(/\D/g, '');
      const orClauses: any[] = [
        { name: searchRegex },
        { phone: searchRegex },
        { customerId: custIdSearchRegex },
        { area: searchRegex },
        { address: searchRegex },
        { spouseName: searchRegex },
        { nomineeName: searchRegex },
        { nomineePhone: searchRegex },
        { smartCardNumber: searchRegex },
        { aadharNumber: searchRegex },
        { voterIdNumber: searchRegex },
        { panNumber: searchRegex }
      ];
      if (digitsOnly.length >= 4) {
        orClauses.push({ aadharNumber: new RegExp(digitsOnly.split('').join('[-\\s]*'), 'i') });
      }
      baseQuery.$or = orClauses;
    }

    const p = Math.max(1, parseInt(String(page)) || 1);
    const l = limit === 'all' || limit === 'ALL' || limit === '0' ? 5000 : (parseInt(String(limit)) || 50);
    const skip = (p - 1) * l;
    const isConsolidated = !targetBranchId;

    let sortObj: any = { customerId: 1 };
    if (sortBy === 'id_desc') sortObj = { customerId: -1 };
    else if (sortBy === 'name_asc') sortObj = { name: 1 };
    else if (sortBy === 'name_desc') sortObj = { name: -1 };
    else if (sortBy === 'newest') sortObj = { createdAt: -1 };

    const perBranch = await mapAcrossUserBranches(req, targetBranchId, 'master-data', async (branch) => {
      const query: any = { ...baseQuery };
      if (branch._id) query.branchId = branch._id;
      const custCursor = Customer.find(query)
        .populate('activeGroupId', 'name collectionDay groupCode')
        .sort(sortObj);
      if (sortObj.customerId !== undefined) custCursor.collation({ locale: 'en_US', numericOrdering: true });
      const [total, customers] = await Promise.all([
        Customer.countDocuments(query),
        custCursor
          .skip(isConsolidated ? 0 : skip)
          .limit(isConsolidated ? skip + l : l)
          .lean()
      ]);

      const custIds = customers.map(c => c._id);
      const allLoans = custIds.length > 0
        ? await Loan.find({ customerId: { $in: custIds } })
            .select('customerId loanNumber principal totalPayable totalPaid outstandingTotal status cycle')
            .lean()
        : [];

      const loanMap = new Map();
      for (const ln of allLoans) {
        const cId = String(ln.customerId);
        if (!loanMap.has(cId)) loanMap.set(cId, []);
        loanMap.get(cId).push(ln);
      }

      return {
        total,
        customers: customers.map(c => ({
          ...attachBranchRef(c, branch),
          loans: loanMap.get(String(c._id)) || []
        }))
      };
    });

    const total = perBranch.reduce((s, r) => s + r.total, 0);
    let enhanced = perBranch.flatMap(r => r.customers);
    if (perBranch.length > 1) {
      enhanced.sort((a: any, b: any) => {
        if (sortBy === 'id_desc') return String(b.customerId || '').localeCompare(String(a.customerId || ''), undefined, { numeric: true });
        if (sortBy === 'name_asc') return String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true });
        if (sortBy === 'name_desc') return String(b.name || '').localeCompare(String(a.name || ''), undefined, { numeric: true });
        if (sortBy === 'newest') return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
        return String(a.customerId || '').localeCompare(String(b.customerId || ''), undefined, { numeric: true });
      });
      enhanced = enhanced.slice(skip, skip + l);
    }

    res.json({
      success: true,
      customers: enhanced,
      pagination: {
        page: p,
        limit: l,
        total,
        pages: Math.ceil(total / l)
      }
    });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

router.put('/customers/:id', requirePagePermission('master-data', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const located = await findTenantForId<any>(() => Customer.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Customer not found' });
      return;
    }
    const customer: any = located.doc;
    if (!assertBranchActionPermission(req, res, 'master-data', 'EDIT', customer.branchId)) return;

    const updatableFields = [
      'name', 'phone', 'guardianRelation', 'spouseName', 'nomineeName', 'nomineeRelationship',
      'nomineePhone', 'address', 'area', 'smartCardNumber', 'aadharNumber',
      'voterIdNumber', 'panNumber', 'status', 'activeGroupId', 'notes'
    ];

    if (req.body.name !== undefined && !String(req.body.name || '').trim()) {
      res.status(400).json({ success: false, message: 'Customer name cannot be empty' });
      return;
    }
    if (req.body.phone !== undefined) {
      const phoneCheck = validatePhone10(req.body.phone, {
        fieldLabel: 'Customer Phone',
        existingValue: customer.phone
      });
      if (!phoneCheck.ok) {
        res.status(400).json({ success: false, message: phoneCheck.message });
        return;
      }
      req.body.phone = phoneCheck.value;
    }
    if (req.body.nomineePhone !== undefined) {
      const nomCheck = validatePhone10(req.body.nomineePhone, {
        fieldLabel: 'Nominee Phone',
        existingValue: customer.nomineePhone
      });
      if (!nomCheck.ok) {
        res.status(400).json({ success: false, message: nomCheck.message });
        return;
      }
      req.body.nomineePhone = nomCheck.value;
    }
    if (req.body.aadharNumber !== undefined) {
      const aadharCheck = validateAadhaar12(req.body.aadharNumber, { existingValue: customer.aadharNumber });
      if (!aadharCheck.ok) {
        res.status(400).json({ success: false, message: aadharCheck.message });
        return;
      }
      req.body.aadharNumber = aadharCheck.value;
    }
    if (req.body.smartCardNumber !== undefined) {
      const scCheck = validateSmartCard12(req.body.smartCardNumber, { existingValue: customer.smartCardNumber });
      if (!scCheck.ok) {
        res.status(400).json({ success: false, message: scCheck.message });
        return;
      }
      req.body.smartCardNumber = scCheck.value;
    }
    if (req.body.panNumber !== undefined) {
      const panCheck = validatePan10(req.body.panNumber, { existingValue: customer.panNumber });
      if (!panCheck.ok) {
        res.status(400).json({ success: false, message: panCheck.message });
        return;
      }
      req.body.panNumber = panCheck.value;
    }
    if (req.body.voterIdNumber !== undefined) {
      const voterCheck = validateVoterId(req.body.voterIdNumber, { existingValue: customer.voterIdNumber });
      if (!voterCheck.ok) {
        res.status(400).json({ success: false, message: voterCheck.message });
        return;
      }
    }
    if (req.body.guardianRelation !== undefined) {
      req.body.guardianRelation = normalizeGuardianRelation(req.body.guardianRelation);
    }

    const beforeCust = customer.toObject ? customer.toObject() : { ...customer };
    let customerIdChanged = false;
    const updatedCustomer = await withTenant(located.tenant, async () => {
      if (req.body?.customerId !== undefined) {
        const cidRes = await updateCustomerIdAndSyncLoans(customer, req.body.customerId);
        if (cidRes.errorStatus) {
          const err: any = new Error(cidRes.errorMessage || 'Invalid Customer ID');
          err.statusCode = cidRes.errorStatus;
          throw err;
        }
        customerIdChanged = cidRes.changed;
      }
      for (const f of updatableFields) {
        if (req.body[f] !== undefined) {
          customer[f] = f === 'activeGroupId' ? (req.body[f] || null) : req.body[f];
        }
      }
      const oldGroupId = beforeCust.activeGroupId ? String(beforeCust.activeGroupId) : null;
      await customer.save();

      if (
        req.body.name !== undefined ||
        req.body.phone !== undefined ||
        req.body.spouseName !== undefined ||
        req.body.guardianRelation !== undefined ||
        req.body.nomineeName !== undefined ||
        req.body.nomineePhone !== undefined ||
        req.body.area !== undefined ||
        req.body.smartCardNumber !== undefined ||
        req.body.aadharNumber !== undefined ||
        req.body.voterIdNumber !== undefined ||
        req.body.panNumber !== undefined
      ) {
        const loanUpdates: any = {};
        if (req.body.name !== undefined) loanUpdates.customerName = customer.name;
        if (req.body.phone !== undefined) loanUpdates.customerPhone = customer.phone;
        if (req.body.spouseName !== undefined) loanUpdates.spouseName = customer.spouseName;
        if (req.body.guardianRelation !== undefined) loanUpdates.guardianRelation = customer.guardianRelation || '';
        if (req.body.nomineeName !== undefined) loanUpdates.nomineeName = customer.nomineeName || '';
        if (req.body.nomineePhone !== undefined) loanUpdates.nomineePhone = customer.nomineePhone || '';
        if (req.body.area !== undefined) loanUpdates.area = customer.area || '';
        if (req.body.smartCardNumber !== undefined) loanUpdates['verification.smartCardNumber'] = customer.smartCardNumber || '';
        if (req.body.aadharNumber !== undefined) loanUpdates['verification.aadharNumber'] = customer.aadharNumber || '';
        if (req.body.voterIdNumber !== undefined) loanUpdates['verification.voterIdNumber'] = customer.voterIdNumber || '';
        if (req.body.panNumber !== undefined) loanUpdates['verification.panNumber'] = customer.panNumber || '';
        if (Object.keys(loanUpdates).length > 0) {
          await Loan.updateMany({ customerId: customer._id }, { $set: loanUpdates });
        }
        await Group.updateMany(
          { headCustomerId: customer._id },
          { $set: { headName: customer.name, headPhone: customer.phone || '' } }
        );
      }

      const newGroupId = customer.activeGroupId ? String(customer.activeGroupId) : null;
      if (req.body.activeGroupId !== undefined && newGroupId !== oldGroupId) {
        for (const gid of [oldGroupId, newGroupId].filter(Boolean) as string[]) {
          const activeIds = await Loan.find({
            groupId: gid,
            status: { $in: [...ACTIVE_PORTFOLIO_STATUSES] }
          }).distinct('customerId');
          await Group.findByIdAndUpdate(gid, { totalMembers: activeIds.length });
        }
      }
      return customer;
    });

    await invalidateDashboardCache(customer.branchId, undefined, {
      slices: customerIdChanged ? ['portfolio', 'todayRoute'] : ['portfolio']
    });
    const afterCust = updatedCustomer.toObject ? updatedCustomer.toObject() : { ...updatedCustomer };
    const custChanges = diffAuditFields(beforeCust, afterCust, [
      { field: 'customerId', label: 'Customer ID' },
      { field: 'name', label: 'Name' },
      { field: 'phone', label: 'Phone' },
      { field: 'guardianRelation', label: 'Relation' },
      { field: 'spouseName', label: 'Spouse / Father' },
      { field: 'nomineeName', label: 'Nominee Name' },
      { field: 'nomineeRelationship', label: 'Nominee Relation' },
      { field: 'nomineePhone', label: 'Nominee Phone' },
      { field: 'area', label: 'Area' },
      { field: 'address', label: 'Address' },
      { field: 'smartCardNumber', label: 'Smart Card' },
      { field: 'aadharNumber', label: 'Aadhaar' },
      { field: 'voterIdNumber', label: 'Voter ID' },
      { field: 'panNumber', label: 'PAN' },
      { field: 'status', label: 'Status' },
      { field: 'activeGroupId', label: 'Active Group ID' },
      { field: 'notes', label: 'Notes' }
    ]);
    if (custChanges.length > 0) {
      await recordDbAuditLog({
        branchId: customer.branchId,
        logCategory: 'MASTER_DB',
        actionType: 'MASTER_CUSTOMER_EDITED',
        entityType: 'CUSTOMER',
        recordId: customer._id,
        entityLabel: formatShortCustomerId(updatedCustomer.customerId) || updatedCustomer.name,
        req,
        fieldChanges: custChanges,
        customerId: updatedCustomer._id,
        customerName: updatedCustomer.name,
        customerCode: updatedCustomer.customerId || '',
        customerPhone: updatedCustomer.phone || ''
      });
    }
    res.json({ success: true, customer: updatedCustomer, message: 'Customer profile updated successfully' });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// Merge 2 specific customer profiles (Requires EDIT permission - delegates to shared service)
router.post('/customers/merge', requirePagePermission('master-data', 'EDIT'), async (req: Request, res: Response) => {
  await executeCustomerMerge(req, res, 'master-data');
});

// Auto-deduplicate all customers (Requires EDIT permission - consolidates duplicate customer profiles)
router.post('/customers/auto-deduplicate', requirePagePermission('master-data', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const targetDedupBranch = resolveScopedBranchId(req, req.body?.branchId, 'master-data');
    if (targetDedupBranch && !assertBranchActionPermission(req, res, 'master-data', 'EDIT', targetDedupBranch)) return;

    const allBranches = await getCachedActiveBranches();
    const branchesToRun = targetDedupBranch
      ? allBranches.filter((b: any) => String(b._id) === String(targetDedupBranch))
      : allBranches.filter((b: any) => hasMinPermission(getUserPagePermission(req.user, 'master-data', String(b._id)), 'EDIT'));

    let mergedCount = 0;
    let remappedLoans = 0;
    let remainingTotal = 0;

    for (const branch of branchesToRun) {
      const bId = String(branch._id);
      await withTenant(bId, async () => {
        const allCusts = await Customer.find({ branchId: branch._id }).sort({ customerId: 1 }).lean();
        const groupsMap = new Map<string, any[]>();

        for (const c of allCusts) {
          const rawPhone = (c.phone || '').trim().replace(/[^0-9]/g, '');
          let key = '';
          if (rawPhone.length >= 10) {
            key = 'PHONE:' + rawPhone.slice(-10);
          } else {
            const cleanName = (c.name || '').trim().toUpperCase().replace(/\s*-\s*HEAD/, '').replace(/[^A-Z]/g, '');
            const cleanArea = (c.area || '').trim().toUpperCase().replace(/[^A-Z]/g, '');
            if (cleanName && cleanArea) {
              key = `NAME_AREA:${cleanName}_${cleanArea}`;
            } else {
              key = `ID:${c._id}`;
            }
          }

          if (!groupsMap.has(key)) groupsMap.set(key, []);
          groupsMap.get(key)!.push(c);
        }

        for (const [, list] of groupsMap.entries()) {
          if (list.length > 1) {
            const primary = list[0];
            const secondaries = list.slice(1);
            const secIds = secondaries.map(s => s._id);

            const updateFields: any = {};
            const mergedSnapshot: any = { ...primary };
            for (const sec of secondaries) {
              for (const f of CUSTOMER_MERGE_FIELDS) {
                if (!mergedSnapshot[f] && sec[f]) {
                  mergedSnapshot[f] = sec[f];
                  updateFields[f] = sec[f];
                }
              }
              if (sec.noReloan && !mergedSnapshot.noReloan) {
                mergedSnapshot.noReloan = true;
                updateFields.noReloan = true;
                updateFields.noReloanReason = sec.noReloanReason || mergedSnapshot.noReloanReason || '';
                updateFields.noReloanBy = sec.noReloanBy || mergedSnapshot.noReloanBy || null;
                updateFields.noReloanByName = sec.noReloanByName || mergedSnapshot.noReloanByName || '';
                updateFields.noReloanAt = sec.noReloanAt || mergedSnapshot.noReloanAt || null;
              }
            }

            const targetPhone = updateFields.phone || primary.phone || '';
            const loanSnapshotUpdate: any = { customerId: primary._id, customerName: primary.name };
            if (targetPhone) loanSnapshotUpdate.customerPhone = targetPhone;

            const [loanRes] = await Promise.all([
              Loan.updateMany({ customerId: { $in: secIds } }, { $set: loanSnapshotUpdate }),
              Installment.updateMany({ customerId: { $in: secIds } }, { $set: { customerId: primary._id } }),
              Payment.updateMany({ customerId: { $in: secIds } }, { $set: { customerId: primary._id } }),
              FollowUp.updateMany({ customerId: { $in: secIds } }, { $set: loanSnapshotUpdate }),
              CollectionDeletionRequest.updateMany(
                { customerId: { $in: secIds } },
                { $set: { customerId: primary._id, customerName: primary.name, customerPhone: targetPhone } }
              ),
              Group.updateMany(
                { headCustomerId: { $in: secIds } },
                { $set: { headCustomerId: primary._id, headName: primary.name, headPhone: targetPhone } }
              )
            ]);
            remappedLoans += loanRes.modifiedCount || 0;

            const activeGrp = await resequenceMergedCustomerLoans(primary._id, primary.activeGroupId);

            if (activeGrp) updateFields.activeGroupId = activeGrp;
            if (Object.keys(updateFields).length > 0) {
              await Customer.findByIdAndUpdate(primary._id, updateFields);
            }

            await Customer.deleteMany({ _id: { $in: secIds } });
            mergedCount += secondaries.length;
          }
        }

        remainingTotal += await Customer.countDocuments({ branchId: branch._id });
      });
      await invalidateDashboardCache(bId, undefined, { slices: ['portfolio'] });
    }

    if (mergedCount > 0 && branchesToRun[0]?._id) {
      await recordDbAuditLog({
        branchId: branchesToRun[0]._id,
        logCategory: 'MASTER_DB',
        actionType: 'MASTER_CUSTOMERS_DEDUPLICATED',
        entityType: 'CUSTOMER',
        entityLabel: `${mergedCount} Duplicate Profiles`,
        req,
        fieldChanges: [
          {
            field: 'mergedCount',
            label: 'Duplicate Profiles Consolidated',
            from: `${mergedCount} duplicates (${remappedLoans} loans)`,
            to: `${remainingTotal} unique customers`
          }
        ],
        changesSummary: `Auto-deduplicated ${mergedCount} duplicate customer profile(s) and remapped ${remappedLoans} loan(s)`
      });
    }

    res.json({
      success: true,
      message: `Deduplication complete. Consolidated ${mergedCount} duplicate profiles. Remapped ${remappedLoans} loans. Total unique customers: ${remainingTotal}.`,
      mergedCount,
      remappedLoans,
      remainingTotal
    });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// ================= LOANS MASTER =================

router.get('/loans', async (req: Request, res: Response) => {
  try {
    const { search, groupId, routeDay, status, branchId, page = 1, limit = 50, compact } = req.query;
    const isCompact = compact === 'true' || compact === '1';
    const targetBranchId = resolveScopedBranchId(req, branchId, 'master-data');
    const baseQuery: any = {};

    if (groupId) baseQuery.groupId = groupId;
    if (status && status !== 'ALL') baseQuery.status = status;
    if (routeDay && routeDay !== 'ALL') baseQuery.collectionDay = routeDay;

    if (search && String(search).trim()) {
      const sTrim = String(search).trim();
      const searchRegex = new RegExp(sTrim.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      const loanSearchRegex = buildLoanNumberSearchRegex(sTrim);
      const numericPart = /^\d+$/.test(sTrim) ? Number(sTrim) : null;
      baseQuery.$or = [
        { loanNumber: loanSearchRegex },
        { customerName: searchRegex },
        { customerPhone: searchRegex },
        { groupName: searchRegex },
        { groupNo: searchRegex },
        { assignedStaffName: searchRegex },
        { nomineeName: searchRegex },
        { nomineePhone: searchRegex },
        { spouseName: searchRegex },
        { area: searchRegex },
        ...(numericPart !== null ? [{ principal: numericPart }] : [])
      ];
    }

    const p = Math.max(1, parseInt(String(page)) || 1);
    const l = limit === 'all' || limit === 'ALL' || limit === '0' ? 5000 : (parseInt(String(limit)) || 50);
    const skip = (p - 1) * l;
    const isConsolidated = !targetBranchId;

    const perBranch = await mapAcrossUserBranches(req, targetBranchId, 'master-data', async (branch) => {
      const query: any = { ...baseQuery };
      if (branch._id) query.branchId = branch._id;
      const loanCursor = Loan.find(query);
      if (isCompact) {
        loanCursor.select('loanNumber customerName groupName groupNo collectionDay status customerId groupId branchId assignedStaffId assignedStaffName disbursedDate principal totalPayable totalPaid outstandingTotal cycle');
      } else {
        loanCursor.select('-weekSplit');
      }
      const [total, loans] = await Promise.all([
        Loan.countDocuments(query),
        loanCursor
          .populate('customerId', 'customerId name phone area')
          .populate('groupId', 'name groupCode collectionDay area')
          .sort({ createdAt: -1 })
          .skip(isConsolidated ? 0 : skip)
          .limit(isConsolidated ? skip + l : l)
          .lean()
      ]);
      return { total, loans: loans.map((ln: any) => attachBranchRef(ln, branch)) };
    });

    const total = perBranch.reduce((s, r) => s + r.total, 0);
    let loans = perBranch.flatMap(r => r.loans);
    if (perBranch.length > 1) {
      loans.sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
      loans = loans.slice(skip, skip + l);
    }

    res.json({
      success: true,
      loans,
      pagination: {
        page: p,
        limit: l,
        total,
        pages: Math.ceil(total / l)
      }
    });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

router.put('/loans/:id', requirePagePermission('master-data', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const located = await findTenantForId<any>(() => Loan.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Loan not found' });
      return;
    }
    const loan: any = located.doc;
    if (!assertBranchActionPermission(req, res, 'master-data', 'EDIT', loan.branchId)) return;

    const oldDisbursedDate = loan.disbursedDate;
    const beforeLoan = loan.toObject ? loan.toObject() : { ...loan };
    const updatedLoan = await withTenant(located.tenant, async () => {
      const oldLoanNumber = loan.loanNumber;
      const fields = [
        'status', 'cycle', 'collectionDay',
        'repaymentFrequency', 'loanCategory', 'assignedStaffName', 'notes'
      ];

      if (req.body.cycle !== undefined && (!Number.isFinite(Number(req.body.cycle)) || Number(req.body.cycle) < 1)) {
        const err: any = new Error('Loan cycle must be at least 1');
        err.statusCode = 400;
        throw err;
      }
      for (const f of fields) {
        if (req.body[f] !== undefined) {
          loan[f] = req.body[f];
        }
      }
      if (req.body.loanNumber !== undefined) {
        const lnRes = resolveAndValidateLoanNumberInput(req.body.loanNumber, loan.loanNumber, 'VIGO-PP-');
        if (!lnRes.ok) {
          const err: any = new Error(lnRes.errorMessage);
          err.statusCode = lnRes.errorStatus;
          throw err;
        }
        if (lnRes.canonicalLoanNumber !== loan.loanNumber) {
          const dupLoan = await Loan.exists({ loanNumber: lnRes.canonicalLoanNumber, _id: { $ne: loan._id } });
          if (dupLoan) {
            const err: any = new Error(
              `Loan Account ${formatShortLoanNumber(lnRes.canonicalLoanNumber)} already exists in this branch.`
            );
            err.statusCode = 400;
            throw err;
          }
        }
        loan.loanNumber = lnRes.canonicalLoanNumber;
      }
      if (req.body.disbursedDate) {
        loan.disbursedDate = parseExcelDate(req.body.disbursedDate);
      }

      // Sync assignedStaffId / assignedStaffName strictly within this loan's branch
      const staffResolved = await resolveStaffAssignment({
        branchId: loan.branchId,
        staffId: req.body.assignedStaffId,
        staffName: req.body.assignedStaffName
      });
      if (!staffResolved.ok) {
        const err: any = new Error(staffResolved.errorMessage);
        err.statusCode = staffResolved.errorStatus;
        throw err;
      }
      if (staffResolved.hasChange) {
        loan.assignedStaffId = staffResolved.staffId;
        loan.assignedStaffName = staffResolved.staffName;
      }

      await applyLoanTierAndBalanceGuard(loan, { productType: req.body.productType }, Installment);

      if (req.body.status === 'CLOSED' || req.body.status === 'SETTLED') {
        loan.closedDate = loan.closedDate || new Date();
        loan.outstandingPrincipal = 0;
        loan.outstandingInterest = 0;
        loan.outstandingTotal = 0;
      } else if (req.body.status === 'ACTIVE' && loan.outstandingTotal > 0) {
        loan.closedDate = null;
      }

      await loan.save();

      if (loan.loanNumber !== oldLoanNumber) {
        await CollectionDeletionRequest.updateMany(
          { loanId: loan._id },
          { $set: { loanNumber: loan.loanNumber } }
        ).catch(() => {});
      }

      if (loan.groupId) {
        const groupLoans = await Loan.find({ groupId: loan.groupId }).select('status customerId').lean();
        const hasLiveLoans = groupLoans.some((l: any) => ['ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD', 'BAD_DEBT'].includes(l.status));
        const activeMembers = new Set(groupLoans.filter((l: any) => ['ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD'].includes(l.status)).map((l: any) => String(l.customerId)));
        await Group.findByIdAndUpdate(loan.groupId, {
          status: hasLiveLoans ? 'LIVE' : 'CLOSED',
          totalMembers: activeMembers.size
        });
      }
      return loan;
    });

    const earlierLoanDate = oldDisbursedDate && updatedLoan.disbursedDate
      ? (new Date(oldDisbursedDate) < new Date(updatedLoan.disbursedDate) ? oldDisbursedDate : updatedLoan.disbursedDate)
      : (updatedLoan.disbursedDate || oldDisbursedDate || updatedLoan.createdAt);
    await invalidateLedgerCache(updatedLoan.branchId, earlierLoanDate, ['portfolio', 'todayRoute', 'cashbook', 'overdue', 'interest']);

    const afterLoan = updatedLoan.toObject ? updatedLoan.toObject() : { ...updatedLoan };
    const loanChanges = diffAuditFields(beforeLoan, afterLoan, [
      { field: 'loanNumber', label: 'Loan #' },
      { field: 'principal', label: 'Principal', type: 'currency' },
      { field: 'interestAmount', label: 'Interest', type: 'currency' },
      { field: 'docCharges', label: 'Doc Charges', type: 'currency' },
      { field: 'savingsAmount', label: 'Savings', type: 'currency' },
      { field: 'totalPayable', label: 'Total Payable', type: 'currency' },
      { field: 'totalPaid', label: 'Total Paid', type: 'currency' },
      { field: 'outstandingTotal', label: 'Outstanding', type: 'currency' },
      { field: 'tenureWeeks', label: 'Tenure' },
      { field: 'status', label: 'Status' },
      { field: 'cycle', label: 'Cycle' },
      { field: 'collectionDay', label: 'Route Day' },
      { field: 'assignedStaffName', label: 'Assigned Staff' },
      { field: 'disbursedDate', label: 'Disbursed Date', type: 'date' },
      { field: 'notes', label: 'Notes' }
    ]);
    if (loanChanges.length > 0) {
      await recordDbAuditLog({
        branchId: updatedLoan.branchId,
        logCategory: 'MASTER_DB',
        actionType: 'MASTER_LOAN_EDITED',
        entityType: 'LOAN',
        recordId: updatedLoan._id,
        entityLabel: formatShortLoanNumber(updatedLoan.loanNumber),
        req,
        fieldChanges: loanChanges,
        amount: Number(updatedLoan.principal || 0),
        loanId: updatedLoan._id,
        loanNumber: updatedLoan.loanNumber || '',
        customerId: updatedLoan.customerId,
        customerName: updatedLoan.customerName || '',
        customerPhone: updatedLoan.customerPhone || '',
        groupId: updatedLoan.groupId,
        groupName: updatedLoan.groupName || ''
      });
    }

    res.json({ success: true, loan: updatedLoan, message: 'Loan account updated successfully' });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// ================= INSTALLMENTS & SCHEDULE EDITOR =================

router.get('/loans/:id/installments', async (req: Request, res: Response) => {
  try {
    let loan = await Loan.findById(req.params.id)
      .populate('customerId', 'customerId name phone')
      .populate('groupId', 'name groupCode collectionDay');

    let resolvedTenant: string | null = null;
    if (!loan) {
      const found = await findTenantForId(() =>
        Loan.findById(req.params.id)
          .populate('customerId', 'customerId name phone')
          .populate('groupId', 'name groupCode collectionDay')
      );
      if (found) {
        loan = found.doc;
        resolvedTenant = found.tenant;
      }
    }

    if (!loan) {
      res.status(404).json({ success: false, message: 'Loan not found' });
      return;
    }
    if (!assertBranchActionPermission(req, res, 'master-data', 'VIEW', loan.branchId)) return;

    const tenantKey = resolvedTenant || String((loan.branchId as any)?._id || loan.branchId || 'PP');
    const { rawInstallments, payments } = await withTenant(tenantKey, async () => {
      const insts = await Installment.find({ loanId: loan!._id })
        .sort({ installmentNumber: 1 })
        .lean();
      const pymts = await Payment.find({
        loanId: loan!._id,
        isReversed: { $ne: true }
      }).sort({ paymentDate: 1, createdAt: 1 }).lean();
      return { rawInstallments: insts, payments: pymts };
    });

    const installments = rawInstallments.map((ins: any) => {
      const matchedPayments = payments.filter((p: any) =>
        p.allocations?.some((a: any) =>
          (a.installmentId && String(a.installmentId) === String(ins._id)) ||
          a.installmentNumber === ins.installmentNumber
        )
      ).map((p: any) => {
        const alloc = p.allocations?.find((a: any) =>
          (a.installmentId && String(a.installmentId) === String(ins._id)) ||
          a.installmentNumber === ins.installmentNumber
        );
        return {
          _id: p._id,
          receiptNumber: p.receiptNumber,
          paymentDate: p.paymentDate,
          createdAt: p.createdAt || null,
          amount: alloc?.amount || p.amount,
          principalPortion: alloc?.principalPortion || 0,
          interestPortion: alloc?.interestPortion || 0,
          savingsPortion: alloc?.savingsPortion || 0,
          paymentMethod: p.paymentMethod || 'CASH',
          remarks: p.remarks || ''
        };
      });

      const latestMatchedPayment = matchedPayments.length > 0 ? matchedPayments[matchedPayments.length - 1] : null;
      const hasVisiblePaid =
        (ins.paidAmount || 0) > 0 ||
        ['WAIVED', 'DISCOUNT'].includes(ins.status) ||
        (ins.status === 'PAID' && (ins.expectedAmount || 0) <= 0);
      return {
        ...ins,
        paidDate: hasVisiblePaid
          ? (ins.paidDate || (latestMatchedPayment ? latestMatchedPayment.paymentDate : (ins.paidAmount > 0 ? ins.dueDate : null)))
          : null,
        paidCreatedAt: hasVisiblePaid ? (latestMatchedPayment?.createdAt || null) : null,
        payments: matchedPayments
      };
    });

    res.json({
      success: true,
      loan,
      installments
    });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// ================= PAYMENTS & RECEIPTS MASTER =================

// Get paginated collection payments
router.get('/payments', async (req: Request, res: Response) => {
  try {
    const { search, paymentMethod, isReversed, branchId, startDate, endDate, page = 1, limit = 50, sortBy = 'date_desc' } = req.query;
    const targetBranchId = resolveScopedBranchId(req, branchId, 'master-data');
    const baseQuery: any = {};

    if (paymentMethod && paymentMethod !== 'ALL') baseQuery.paymentMethod = paymentMethod;
    if (isReversed !== undefined && isReversed !== 'ALL') baseQuery.isReversed = isReversed === 'true';

    if (startDate || endDate) {
      baseQuery.paymentDate = {};
      if (startDate) baseQuery.paymentDate.$gte = new Date(`${String(startDate)}T00:00:00.000+05:30`);
      if (endDate) baseQuery.paymentDate.$lte = new Date(`${String(endDate)}T23:59:59.999+05:30`);
    }

    const p = Math.max(1, parseInt(String(page)) || 1);
    const l = limit === 'all' || limit === 'ALL' || limit === '0' ? 5000 : (parseInt(String(limit)) || 50);
    const skip = (p - 1) * l;
    const isConsolidated = !targetBranchId;

    let sortObj: any = { paymentDate: -1, createdAt: -1 };
    if (sortBy === 'date_asc') sortObj = { paymentDate: 1, createdAt: 1 };
    else if (sortBy === 'amount_desc') sortObj = { amount: -1 };
    else if (sortBy === 'amount_asc') sortObj = { amount: 1 };
    else if (sortBy === 'receipt_asc') sortObj = { receiptNumber: 1 };
    else if (sortBy === 'receipt_desc') sortObj = { receiptNumber: -1 };

    const perBranch = await mapAcrossUserBranches(req, targetBranchId, 'master-data', async (branch) => {
      const query: any = { ...baseQuery };
      if (branch._id) query.branchId = branch._id;

      if (search && String(search).trim()) {
        const sTrim = String(search).trim();
        const searchRegex = new RegExp(sTrim.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        const loanSearchRegex = buildLoanNumberSearchRegex(sTrim);
        const custIdSearchRegex = buildCustomerIdSearchRegex(sTrim);
        const branchFilter = branch._id ? { branchId: branch._id } : {};
        const numericGroupCode = parseGroupCodeSearchNumber(sTrim);
        const [matchedCusts, matchedLoans, matchedGroups, matchedCollectors] = await Promise.all([
          Customer.find({ ...branchFilter, $or: [{ name: searchRegex }, { phone: searchRegex }, { customerId: custIdSearchRegex }] }).select('_id').lean(),
          Loan.find({ ...branchFilter, loanNumber: loanSearchRegex }).select('_id').lean(),
          Group.find({
            ...branchFilter,
            $or: [
              { name: searchRegex },
              ...(numericGroupCode !== null ? [{ groupCode: numericGroupCode }] : [])
            ]
          }).select('_id').lean(),
          withPrimary(() => User.find({ name: searchRegex }).select('_id').lean())
        ]);

        const amtNum = /^\d+(\.\d+)?$/.test(sTrim) ? Number(sTrim) : null;
        query.$or = [
          { receiptNumber: searchRegex },
          { referenceNo: searchRegex },
          { remarks: searchRegex },
          { collectorName: searchRegex },
          { customerId: { $in: matchedCusts.map(c => c._id) } },
          { loanId: { $in: matchedLoans.map(ln => ln._id) } },
          { groupId: { $in: matchedGroups.map(g => g._id) } },
          ...(matchedCollectors.length > 0 ? [{ collectorId: { $in: matchedCollectors.map(u => u._id) } }] : []),
          ...(amtNum !== null ? [{ amount: amtNum }] : [])
        ];
      }

      const total = await Payment.countDocuments(query);
      const payCursor = Payment.find(query)
        .populate('customerId', 'name phone customerId')
        .populate('groupId', 'name groupCode collectionDay dayOfWeek')
        .populate('loanId', 'loanNumber principal totalPayable')
        .populate('collectorId', 'name')
        .sort(sortObj);
      if (sortObj.receiptNumber !== undefined) payCursor.collation({ locale: 'en_US', numericOrdering: true });
      const payments = await payCursor
        .skip(isConsolidated ? 0 : skip)
        .limit(isConsolidated ? skip + l : l)
        .lean();

      return { total, payments: payments.map((pm: any) => attachBranchRef(pm, branch)) };
    });

    const total = perBranch.reduce((s, r) => s + r.total, 0);
    let payments = perBranch.flatMap(r => r.payments);
    if (perBranch.length > 1) {
      payments.sort((a: any, b: any) => {
        if (sortBy === 'date_asc') return new Date(a.paymentDate || 0).getTime() - new Date(b.paymentDate || 0).getTime();
        if (sortBy === 'amount_desc') return (b.amount || 0) - (a.amount || 0);
        if (sortBy === 'amount_asc') return (a.amount || 0) - (b.amount || 0);
        if (sortBy === 'receipt_asc') return String(a.receiptNumber || '').localeCompare(String(b.receiptNumber || ''), undefined, { numeric: true });
        if (sortBy === 'receipt_desc') return String(b.receiptNumber || '').localeCompare(String(a.receiptNumber || ''), undefined, { numeric: true });
        return new Date(b.paymentDate || 0).getTime() - new Date(a.paymentDate || 0).getTime();
      });
      payments = payments.slice(skip, skip + l);
    }

    res.json({
      success: true,
      payments,
      pagination: {
        page: p,
        limit: l,
        total,
        pages: Math.ceil(total / l)
      }
    });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// Update specific payment receipt inline (Requires EDIT permission)
router.put('/payments/:id', requirePagePermission('master-data', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const located = await findTenantForId<any>(() => Payment.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Payment receipt not found' });
      return;
    }
    const payment: any = located.doc;
    if (!assertBranchActionPermission(req, res, 'master-data', 'EDIT', payment.branchId)) return;

    const oldAmount = payment.amount || 0;
    const oldMethod = payment.paymentMethod || 'CASH';
    const oldCaId = (payment as any).currentAccountId ? String((payment as any).currentAccountId) : '';
    const oldReceiptNumber = payment.receiptNumber;
    const oldPaymentDate = payment.paymentDate;
    const beforePay = payment.toObject ? payment.toObject() : { ...payment };
    const { receiptNumber, paymentDate, amount, paymentMethod, currentAccountId, directToOfficeCa, remarks, referenceNo } = req.body;
    const targetMethod = paymentMethod || oldMethod;
    const nextCaId = currentAccountId !== undefined ? (currentAccountId ? String(currentAccountId) : '') : oldCaId;
    const nextRef = referenceNo !== undefined ? String(referenceNo) : String(payment.referenceNo || '');

    if (targetMethod === 'BANK_TRANSFER') {
      const brDoc: any = await withPrimary(() =>
        Branch.findById(payment.branchId).select('currentAccounts').lean()
      );
      const cas: any[] = Array.isArray(brDoc?.currentAccounts) ? brDoc.currentAccounts : [];
      if (cas.length >= 2) {
        const hasValidCa =
          (nextCaId && cas.some((ca: any) => String(ca._id) === nextCaId)) ||
          (nextRef && cas.some((ca: any) => ca.accountNumber && nextRef.includes(String(ca.accountNumber).slice(-4))));
        if (!hasValidCa) {
          res.status(400).json({
            success: false,
            message: 'Please select which Current Account (CA) should be linked to this Bank Transfer payment.'
          });
          return;
        }
      }
    }

    const updatedPayment = await withTenant(located.tenant, async () => {
      const oldAllocAmounts = (payment.allocations || []).map((a: any) => Number(a.amount || 0));

      if (receiptNumber !== undefined) {
        const cleanRec = String(receiptNumber || '').trim().toUpperCase();
        if (!cleanRec) {
          const err: any = new Error('Receipt number cannot be blank');
          err.statusCode = 400;
          throw err;
        }
        payment.receiptNumber = cleanRec;
      }
      if (paymentDate) {
        payment.paymentDate = parseExcelDate(paymentDate);
      }
      if (amount !== undefined) {
        const newAmt = Number(amount);
        if (!Number.isFinite(newAmt) || newAmt <= 0) {
          const err: any = new Error('Payment amount must be greater than zero');
          err.statusCode = 400;
          throw err;
        }
        payment.amount = newAmt;
        if (payment.allocations && payment.allocations.length === 1) {
          payment.allocations[0].amount = newAmt;
        } else if (payment.allocations && payment.allocations.length > 1) {
          const prevSum = oldAllocAmounts.reduce((s: number, x: number) => s + x, 0);
          let assigned = 0;
          for (let idx = 0; idx < payment.allocations.length; idx++) {
            const isLast = idx === payment.allocations.length - 1;
            const part = isLast
              ? Math.max(0, newAmt - assigned)
              : (prevSum > 0 ? Math.round((oldAllocAmounts[idx] / prevSum) * newAmt) : Math.round(newAmt / payment.allocations.length));
            payment.allocations[idx].amount = part;
            assigned += part;
          }
        }
      }
      if (paymentMethod) {
        payment.paymentMethod = paymentMethod;
      }
      if (currentAccountId !== undefined) {
        (payment as any).currentAccountId = currentAccountId || null;
      } else if (paymentMethod && paymentMethod !== 'BANK_TRANSFER') {
        (payment as any).currentAccountId = null;
      }
      if ((payment.paymentMethod || targetMethod) !== 'BANK_TRANSFER') {
        (payment as any).directToOfficeCa = false;
      } else if (directToOfficeCa !== undefined) {
        (payment as any).directToOfficeCa = Boolean(directToOfficeCa);
      }
      if (remarks !== undefined) {
        payment.remarks = remarks;
      }
      if (referenceNo !== undefined) {
        payment.referenceNo = referenceNo;
      }

      await payment.save();

      // Update each allocated installment using delta so multi-part payments on the same week stay intact
      if (payment.allocations && payment.allocations.length > 0) {
        for (let idx = 0; idx < payment.allocations.length; idx++) {
          const a = payment.allocations[idx];
          if (a.installmentId) {
            const inst = await Installment.findById(a.installmentId);
            if (inst) {
              if (paymentDate) inst.paidDate = payment.paymentDate;
              if (amount !== undefined) {
                const allocDelta = Number(a.amount || 0) - (oldAllocAmounts[idx] || 0);
                inst.paidAmount = Math.max(0, (inst.paidAmount || 0) + allocDelta);
                inst.balanceAmount = Math.max(0, (inst.expectedAmount || 0) - inst.paidAmount);
                inst.status = inst.paidAmount >= inst.expectedAmount && inst.expectedAmount > 0
                  ? 'PAID'
                  : (inst.paidAmount > 0 ? 'PARTIAL' : 'PENDING');
                if (inst.paidAmount === 0) inst.paidDate = null;
              }
              await inst.save();
            }
          }
        }
      }

      // Recompute parent loan, group & follow-up if amount changed
      const amountDelta = (payment.amount || 0) - oldAmount;
      if (payment.loanId) {
        const loan = await Loan.findById(payment.loanId);
        if (loan) {
          const wasClosed = loan.status === 'CLOSED' || loan.status === 'SETTLED';
          if (amountDelta !== 0) {
            loan.totalPaid = Math.max(0, (loan.totalPaid || 0) + amountDelta);
            loan.outstandingTotal = Math.max(0, Math.min(loan.totalPayable || Infinity, (loan.outstandingTotal || 0) - amountDelta));
            const prinRatio = (loan.principal || 0) / Math.max(1, (loan.principal || 0) + (loan.interestAmount || 0));
            const deltaP = Math.round(amountDelta * prinRatio);
            const deltaI = amountDelta - deltaP;
            loan.outstandingPrincipal = Math.max(0, Math.min(loan.principal || Infinity, (loan.outstandingPrincipal || 0) - deltaP));
            loan.outstandingInterest = Math.max(0, Math.min(loan.interestAmount || Infinity, (loan.outstandingInterest || 0) - deltaI));
            if (loan.outstandingTotal <= 0 && ['ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD'].includes(loan.status)) {
              loan.status = 'CLOSED';
              loan.closedDate = payment.paymentDate || new Date();
            } else if (loan.outstandingTotal > 0 && wasClosed) {
              const todayMid = new Date(`${new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0]}T00:00:00.000Z`);
              const hasOverdueInst = await Installment.exists({
                loanId: loan._id,
                balanceAmount: { $gt: 0 },
                $or: [{ status: 'OVERDUE' }, { dueDate: { $lt: todayMid } }]
              });
              loan.status = hasOverdueInst ? await resolveOverdueLoanStatus(loan._id) : 'ACTIVE';
              loan.closedDate = null as any;
              loan.savingsReturned = undefined;
              loan.savingsReturnedDate = null;
              loan.savingsReturnMethod = '';
              (loan as any).savingsReturnCurrentAccountId = null;
              (loan as any).savingsReturnedBy = null;
              (loan as any).savingsReturnSource = null;
            }
            await loan.save();

            if (!wasClosed && loan.status === 'CLOSED' && (Number(loan.savingsAmount) || 0) > 0) {
              const mdPayMethod = payment.paymentMethod || 'CASH';
              const mdSavSource: 'BRANCH_VAULT' | 'STAFF_HANDOVER' | null = mdPayMethod === 'CASH' ? 'BRANCH_VAULT' : null;
              loan.savingsReturned = true;
              loan.savingsReturnedDate = payment.paymentDate || new Date();
              loan.savingsReturnMethod = mdPayMethod;
              (loan as any).savingsReturnedBy = req.user?.id || null;
              (loan as any).savingsReturnSource = mdSavSource;
              await loan.save();
              const savAmt = Number(loan.savingsAmount) || 0;
              const grpDoc: any = loan.groupId ? await Group.findById(loan.groupId).select('name').lean() : null;
              await recordSavingsReturnRefundOnClosure({
                branchId: loan.branchId,
                loanId: loan._id,
                loanNumber: loan.loanNumber,
                groupName: grpDoc?.name || loan.groupName || 'GROUP',
                savingsAmount: savAmt,
                transactionDate: payment.paymentDate || new Date(),
                accountType: mdPayMethod === 'CASH' ? 'CASH' : 'BANK',
                paymentMethod: mdPayMethod,
                createdById: req.user?.id,
                savingsReturnSource: mdSavSource
              });
            } else if (wasClosed && loan.status !== 'CLOSED' && loan.status !== 'SETTLED') {
              const refFilt = { branchId: payment.branchId, relatedEntityType: 'SETTLEMENT' as const, relatedEntityId: loan._id, type: 'DEBIT' as const, category: /^SAVINGS RETURN REFUND/i };
              const rTxs = await CashTransaction.find(refFilt).lean();
              let rCash = 0; let rBank = 0;
              for (const rt of rTxs) {
                if (rt.accountType === 'BANK') rBank += Number(rt.amount || 0);
                else rCash += Number(rt.amount || 0);
              }
              if (rCash > 0 || rBank > 0) {
                await withPrimary(() => Branch.findByIdAndUpdate(payment.branchId, { $inc: { cashBalance: rCash, bankBalance: rBank } }));
                await CashTransaction.deleteMany(refFilt);
              }
            }
          }

          if (loan.groupId) {
            const groupLoans = await Loan.find({ groupId: loan.groupId }).select('status').lean();
            const hasLive = groupLoans.some((l: any) => [...ACTIVE_PORTFOLIO_STATUSES, 'BAD_DEBT'].includes(l.status));
            await Group.findByIdAndUpdate(loan.groupId, { status: hasLive ? 'LIVE' : 'CLOSED' });
          }

          if (amountDelta !== 0) {
            const activeFUs = await FollowUp.find({ loanId: loan._id, status: { $ne: 'BAD_DEBT' } });
            for (const fu of activeFUs) {
              fu.actualPending = Math.max(0, (fu.actualPending || 0) - amountDelta);
              if (fu.actualPending <= 0) fu.status = 'RESOLVED';
              else if (fu.status === 'RESOLVED') fu.status = 'PENDING';
              await fu.save();
            }
          }
        }
      }

      const oldAccCash = oldMethod === 'CASH';
      const newAccCash = (payment.paymentMethod || 'CASH') === 'CASH';
      if (amountDelta !== 0 || oldAccCash !== newAccCash) {
        const cashDelta = (newAccCash ? (payment.amount || 0) : 0) - (oldAccCash ? oldAmount : 0);
        const bankDelta = (!newAccCash ? (payment.amount || 0) : 0) - (!oldAccCash ? oldAmount : 0);
        if (cashDelta !== 0 || bankDelta !== 0) {
          await withPrimary(() =>
            Branch.findByIdAndUpdate(payment.branchId, { $inc: { cashBalance: cashDelta, bankBalance: bankDelta } })
          );
        }
      }
      const activeNewCaId = (payment as any).currentAccountId ? String((payment as any).currentAccountId) : nextCaId;
      if (oldMethod === 'BANK_TRANSFER' && payment.paymentMethod === 'BANK_TRANSFER' && oldCaId && activeNewCaId && oldCaId !== activeNewCaId) {
        if (oldAmount > 0) {
          await adjustBranchCurrentAccountBalance(payment.branchId, {
            currentAccountId: oldCaId,
            delta: -oldAmount,
            fallbackSingleCa: true
          });
        }
        if ((payment.amount || 0) > 0) {
          await adjustBranchCurrentAccountBalance(payment.branchId, {
            currentAccountId: activeNewCaId,
            referenceNo: payment.referenceNo,
            delta: payment.amount || 0,
            fallbackSingleCa: true
          });
        }
      } else if (amountDelta !== 0 || oldMethod !== payment.paymentMethod) {
        const caDelta = (payment.paymentMethod === 'BANK_TRANSFER' ? (payment.amount || 0) : 0) - (oldMethod === 'BANK_TRANSFER' ? oldAmount : 0);
        if (caDelta !== 0) {
          await adjustBranchCurrentAccountBalance(payment.branchId, {
            currentAccountId: payment.paymentMethod === 'BANK_TRANSFER' ? activeNewCaId : oldCaId,
            referenceNo: payment.referenceNo,
            delta: caDelta,
            fallbackSingleCa: true
          });
        }
      }

      // Safely sync CashTransaction matching this payment
      const cashTxUpdates: any = {
        vNo: payment.receiptNumber,
        transactionDate: payment.paymentDate,
        accountType: payment.paymentMethod === 'CASH' ? 'CASH' : 'BANK'
      };
      const exactRes = await CashTransaction.updateMany(
        { relatedEntityId: payment._id },
        { $set: { ...cashTxUpdates, ...(amount !== undefined ? { amount: payment.amount } : {}) } }
      );
      if (exactRes.matchedCount === 0 && oldReceiptNumber) {
        await CashTransaction.updateMany(
          { branchId: payment.branchId, vNo: oldReceiptNumber, relatedEntityType: 'COLLECTION' },
          { $set: { ...cashTxUpdates, ...(amount !== undefined ? { amount: payment.amount } : {}) } }
        );
      }

      return payment;
    });

    const earlierPayDate = oldPaymentDate && updatedPayment.paymentDate
      ? (new Date(oldPaymentDate) < new Date(updatedPayment.paymentDate) ? oldPaymentDate : updatedPayment.paymentDate)
      : (updatedPayment.paymentDate || oldPaymentDate);
    await invalidateLedgerCache(updatedPayment.branchId, earlierPayDate, ['portfolio', 'todayRoute', 'cashbook', 'overdue', 'interest']);

    const afterPay = updatedPayment.toObject ? updatedPayment.toObject() : { ...updatedPayment };
    const payChanges = diffAuditFields(beforePay, afterPay, [
      { field: 'receiptNumber', label: 'Receipt #' },
      { field: 'paymentDate', label: 'Payment Date', type: 'date' },
      { field: 'amount', label: 'Amount', type: 'currency' },
      { field: 'paymentMethod', label: 'Mode' },
      { field: 'referenceNo', label: 'Reference' },
      { field: 'directToOfficeCa', label: 'Direct Office CA', type: 'boolean' },
      { field: 'remarks', label: 'Remarks' }
    ]);
    if (payChanges.length > 0) {
      await recordDbAuditLog({
        branchId: updatedPayment.branchId,
        logCategory: 'MASTER_DB',
        actionType: 'MASTER_PAYMENT_EDITED',
        entityType: 'PAYMENT',
        recordId: updatedPayment._id,
        entityLabel: updatedPayment.receiptNumber || '',
        req,
        fieldChanges: payChanges,
        receiptNumber: updatedPayment.receiptNumber || '',
        amount: Number(updatedPayment.amount || 0),
        paymentDate: updatedPayment.paymentDate,
        paymentMethod: updatedPayment.paymentMethod || '',
        loanId: updatedPayment.loanId,
        collectorId: updatedPayment.collectedBy,
        collectorName: updatedPayment.collectorName || '',
        customerId: updatedPayment.customerId,
        groupId: updatedPayment.groupId
      });
    }

    res.json({
      success: true,
      message: `Payment receipt ${updatedPayment.receiptNumber} successfully updated`,
      payment: updatedPayment
    });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// Delete specific payment receipt and clean up ledger & installment (Requires DELETE permission)
router.delete('/payments/:id', requirePagePermission('master-data', 'DELETE'), async (req: Request, res: Response) => {
  try {
    const located = await findTenantForId<any>(() => Payment.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Payment receipt not found' });
      return;
    }
    const payment: any = located.doc;
    if (!assertBranchActionPermission(req, res, 'master-data', 'DELETE', payment.branchId)) return;

    const paySnap = payment.toObject ? payment.toObject() : { ...payment };
    await withTenant(located.tenant, async () => {
      await hardDeleteAndRevertPayment(payment);
      if (payment.groupId) {
        const groupLoans = await Loan.find({ groupId: payment.groupId }).select('status').lean();
        const hasLive = groupLoans.some((l: any) => [...ACTIVE_PORTFOLIO_STATUSES, 'BAD_DEBT'].includes(l.status));
        await Group.findByIdAndUpdate(payment.groupId, { status: hasLive ? 'LIVE' : 'CLOSED' });
      }
    });

    await recordDbAuditLog({
      branchId: paySnap.branchId,
      logCategory: 'MASTER_DB',
      actionType: 'MASTER_PAYMENT_DELETED',
      entityType: 'PAYMENT',
      recordId: paySnap._id,
      entityLabel: paySnap.receiptNumber || '',
      req,
      fieldChanges: [
        { field: 'receiptNumber', label: 'Deleted Receipt #', from: paySnap.receiptNumber || '—', to: 'DELETED' },
        { field: 'amount', label: 'Amount', from: formatAuditFieldValue(paySnap.amount, 'currency'), to: 'Reverted' },
        { field: 'paymentMethod', label: 'Mode', from: String(paySnap.paymentMethod || 'CASH'), to: 'Removed' },
        { field: 'paymentDate', label: 'Payment Date', from: formatAuditFieldValue(paySnap.paymentDate, 'date'), to: 'Removed' }
      ],
      receiptNumber: paySnap.receiptNumber || '',
      amount: Number(paySnap.amount || 0),
      paymentDate: paySnap.paymentDate,
      paymentMethod: paySnap.paymentMethod || '',
      loanId: paySnap.loanId,
      collectorId: paySnap.collectedBy,
      collectorName: paySnap.collectorName || '',
      customerId: paySnap.customerId,
      groupId: paySnap.groupId
    });

    await archiveDeletedRecord({
      tenant: located.tenant,
      branchId: paySnap.branchId,
      sourcePage: 'Master Data',
      entityType: 'PAYMENT',
      originalId: paySnap._id,
      recordLabel: paySnap.receiptNumber || 'Payment Receipt',
      req,
      amount: Number(paySnap.amount || 0),
      summaryLines: [
        `Mode: ${paySnap.paymentMethod || 'CASH'} • Paid On: ${formatAuditFieldValue(paySnap.paymentDate, 'date')}`,
        paySnap.collectorName ? `Collector: ${paySnap.collectorName}` : ''
      ],
      snapshot: paySnap
    });

    res.json({ success: true, message: 'Payment receipt deleted successfully' });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// ================= CASHBOOK JOURNAL TRANSACTIONS MASTER =================

// Get paginated cashbook journal entries
router.get('/cash-transactions', async (req: Request, res: Response) => {
  try {
    const { search, type, accountType, relatedEntityType, branchId, startDate, endDate, page = 1, limit = 50, sortBy = 'date_desc' } = req.query;
    const targetBranchId = resolveScopedBranchId(req, branchId, 'master-data');
    const baseQuery: any = {};
    const andClauses: any[] = [];

    if (type && type !== 'ALL') {
      baseQuery.type = type;
    }
    if (accountType && accountType !== 'ALL') {
      baseQuery.accountType = accountType;
    }
    if (relatedEntityType && relatedEntityType !== 'ALL') {
      const catFilter = String(relatedEntityType).trim().toUpperCase();
      if (catFilter === 'DISBURSEMENT' || catFilter === 'LOAN_DISBURSEMENT') {
        baseQuery.relatedEntityType = 'LOAN_DISBURSEMENT';
      } else if (catFilter === 'TRANSFER' || catFilter === 'BRANCH_TRANSFER') {
        baseQuery.relatedEntityType = 'BRANCH_TRANSFER';
      } else if (catFilter === 'PARTNER_CONTRIBUTION') {
        andClauses.push({ relatedEntityType: 'ADJUSTMENT', type: 'CREDIT' });
      } else if (catFilter === 'PARTNER_DRAWING') {
        andClauses.push({ relatedEntityType: 'ADJUSTMENT', type: 'DEBIT' });
      } else if (catFilter === 'OTHER' || catFilter === 'ADJUSTMENT') {
        baseQuery.relatedEntityType = 'ADJUSTMENT';
      } else {
        baseQuery.relatedEntityType = catFilter;
      }
    }

    if (startDate || endDate) {
      baseQuery.transactionDate = {};
      if (startDate) baseQuery.transactionDate.$gte = new Date(`${String(startDate)}T00:00:00.000+05:30`);
      if (endDate) baseQuery.transactionDate.$lte = new Date(`${String(endDate)}T23:59:59.999+05:30`);
    }

    if (search && String(search).trim()) {
      const sTrim = String(search).trim();
      const searchRegex = new RegExp(sTrim.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      const loanSearchRegex = buildLoanNumberSearchRegex(sTrim);
      const amtNum = /^\d+(\.\d+)?$/.test(sTrim) ? Number(sTrim) : null;
      andClauses.push({
        $or: [
          { vNo: loanSearchRegex },
          { category: searchRegex },
          { description: loanSearchRegex },
          { relatedEntityType: searchRegex },
          ...(amtNum !== null ? [{ amount: amtNum }] : [])
        ]
      });
    }
    if (andClauses.length > 0) {
      baseQuery.$and = andClauses;
    }

    const p = Math.max(1, parseInt(String(page)) || 1);
    const l = limit === 'all' || limit === 'ALL' || limit === '0' ? 5000 : (parseInt(String(limit)) || 50);
    const skip = (p - 1) * l;
    const isConsolidated = !targetBranchId;

    let sortObj: any = { transactionDate: -1, createdAt: -1 };
    if (sortBy === 'date_asc') sortObj = { transactionDate: 1, createdAt: 1 };
    else if (sortBy === 'amount_desc') sortObj = { amount: -1 };
    else if (sortBy === 'amount_asc') sortObj = { amount: 1 };
    else if (sortBy === 'vno_asc') sortObj = { vNo: 1 };
    else if (sortBy === 'vno_desc') sortObj = { vNo: -1 };

    const perBranch = await mapAcrossUserBranches(req, targetBranchId, 'master-data', async (branch) => {
      const query: any = { ...baseQuery };
      if (branch._id) query.branchId = branch._id;
      const total = await CashTransaction.countDocuments(query);
      const txCursor = CashTransaction.find(query)
        .populate('branchId', 'name code')
        .populate('createdById', 'name username')
        .sort(sortObj);
      if (sortObj.vNo !== undefined) txCursor.collation({ locale: 'en_US', numericOrdering: true });
      const rawTransactions = await txCursor
        .skip(isConsolidated ? 0 : skip)
        .limit(isConsolidated ? skip + l : l)
        .lean();

      const txs = rawTransactions.map((t: any) => {
        let vNo = t.vNo ? String(t.vNo).trim() : '';
        if (!vNo && t.description) {
          const match = t.description.match(/((?:VIGO|ATH)-[A-Z0-9-]+|RCP-[A-Z0-9-]+|PTS-[0-9]+|PTR-[0-9]+|VCH-[A-Z0-9-]+)/i);
          if (match && match[1]) {
            vNo = match[1].trim();
          }
        }
        return {
          ...attachBranchRef(t, branch),
          vNo: vNo || '-'
        };
      });
      return { total, transactions: txs };
    });

    const total = perBranch.reduce((s, r) => s + r.total, 0);
    let transactions = perBranch.flatMap(r => r.transactions);
    if (perBranch.length > 1) {
      transactions.sort((a: any, b: any) => {
        if (sortBy === 'date_asc') return new Date(a.transactionDate || 0).getTime() - new Date(b.transactionDate || 0).getTime();
        if (sortBy === 'amount_desc') return (b.amount || 0) - (a.amount || 0);
        if (sortBy === 'amount_asc') return (a.amount || 0) - (b.amount || 0);
        if (sortBy === 'vno_asc') return String(a.vNo || '').localeCompare(String(b.vNo || ''), undefined, { numeric: true });
        if (sortBy === 'vno_desc') return String(b.vNo || '').localeCompare(String(a.vNo || ''), undefined, { numeric: true });
        return new Date(b.transactionDate || 0).getTime() - new Date(a.transactionDate || 0).getTime();
      });
      transactions = transactions.slice(skip, skip + l);
    }

    res.json({
      success: true,
      transactions,
      pagination: {
        page: p,
        limit: l,
        total,
        pages: Math.ceil(total / l)
      }
    });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// Update specific cashbook transaction inline (Requires EDIT permission)
router.put('/cash-transactions/:id', requirePagePermission('master-data', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const located = await findTenantForId<any>(() => CashTransaction.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Cashbook transaction not found' });
      return;
    }
    const tx: any = located.doc;
    if (!assertBranchActionPermission(req, res, 'master-data', 'EDIT', tx.branchId)) return;

    const oldTxDate = tx.transactionDate;
    const beforeTx = tx.toObject ? tx.toObject() : { ...tx };
    const oldAmount = Number(tx.amount || 0);
    const oldType = String(tx.type || 'CREDIT').toUpperCase();
    const oldAccountType = String(tx.accountType || 'CASH').toUpperCase();
    const { vNo, transactionDate, type, accountType, category, description, amount } = req.body;
    const updatedTx = await withTenant(located.tenant, async () => {
      if (vNo !== undefined) {
        const cleanVNo = String(vNo || '').trim();
        if (!cleanVNo) {
          const err: any = new Error('Voucher number cannot be blank');
          err.statusCode = 400;
          throw err;
        }
        tx.vNo = cleanVNo;
      }
      if (transactionDate) tx.transactionDate = parseExcelDate(transactionDate);
      if (type) tx.type = type;
      if (accountType) tx.accountType = accountType;
      if (category !== undefined) {
        const cleanCat = String(category || '').trim().toUpperCase();
        if (!cleanCat) {
          const err: any = new Error('Category cannot be blank');
          err.statusCode = 400;
          throw err;
        }
        tx.category = cleanCat;
      }
      if (description !== undefined) tx.description = description;
      if (amount !== undefined) {
        const numAmt = Number(amount);
        if (!Number.isFinite(numAmt) || numAmt <= 0) {
          const err: any = new Error('Transaction amount must be greater than zero');
          err.statusCode = 400;
          throw err;
        }
        tx.amount = numAmt;
      }
      await tx.save();

      const newAmount = Number(tx.amount || 0);
      const newType = String(tx.type || 'CREDIT').toUpperCase();
      const newAccountType = String(tx.accountType || 'CASH').toUpperCase();
      const oldSigned = (oldType === 'CREDIT' ? 1 : -1) * oldAmount;
      const newSigned = (newType === 'CREDIT' ? 1 : -1) * newAmount;
      let cashDelta = 0;
      let bankDelta = 0;
      if (oldAccountType === 'CASH') cashDelta -= oldSigned;
      else bankDelta -= oldSigned;
      if (newAccountType === 'CASH') cashDelta += newSigned;
      else bankDelta += newSigned;
      if (cashDelta !== 0 || bankDelta !== 0) {
        await withPrimary(() =>
          Branch.findByIdAndUpdate(tx.branchId, { $inc: { cashBalance: cashDelta, bankBalance: bankDelta } })
        );
      }

      return tx;
    });

    const earlierTxDate = oldTxDate && updatedTx.transactionDate
      ? (new Date(oldTxDate) < new Date(updatedTx.transactionDate) ? oldTxDate : updatedTx.transactionDate)
      : (updatedTx.transactionDate || oldTxDate);
    await invalidateLedgerCache(updatedTx.branchId, earlierTxDate, ['cashbook', 'interest']);

    const afterTx = updatedTx.toObject ? updatedTx.toObject() : { ...updatedTx };
    const txChanges = diffAuditFields(beforeTx, afterTx, [
      { field: 'vNo', label: 'Voucher #' },
      { field: 'transactionDate', label: 'Date', type: 'date' },
      { field: 'type', label: 'Type' },
      { field: 'accountType', label: 'Account' },
      { field: 'category', label: 'Category' },
      { field: 'amount', label: 'Amount', type: 'currency' },
      { field: 'description', label: 'Description' }
    ]);
    if (txChanges.length > 0) {
      await recordDbAuditLog({
        branchId: updatedTx.branchId,
        logCategory: 'MASTER_DB',
        actionType: 'MASTER_CASH_TX_EDITED',
        entityType: 'CASH_TRANSACTION',
        recordId: updatedTx._id,
        entityLabel: updatedTx.vNo || updatedTx.category || 'Cash Voucher',
        req,
        fieldChanges: txChanges,
        receiptNumber: updatedTx.vNo || '',
        amount: Number(updatedTx.amount || 0),
        paymentDate: updatedTx.transactionDate,
        paymentMethod: updatedTx.accountType || ''
      });
    }

    res.json({
      success: true,
      message: 'Cashbook transaction updated successfully',
      transaction: updatedTx
    });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// Delete specific cashbook transaction (Requires DELETE permission)
router.delete('/cash-transactions/:id', requirePagePermission('master-data', 'DELETE'), async (req: Request, res: Response) => {
  try {
    const located = await findTenantForId<any>(() => CashTransaction.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Cashbook transaction not found' });
      return;
    }
    const tx: any = located.doc;
    if (!assertBranchActionPermission(req, res, 'master-data', 'DELETE', tx.branchId)) return;

    const branchId = tx.branchId;
    const txDate = tx.transactionDate;
    const amt = Number(tx.amount || 0);
    const revDelta = tx.type === 'CREDIT' ? -amt : amt;
    if (amt > 0 && branchId) {
      await withPrimary(() =>
        Branch.findByIdAndUpdate(branchId, {
          $inc: tx.accountType === 'BANK' ? { bankBalance: revDelta } : { cashBalance: revDelta }
        })
      );
      if (tx.accountType === 'BANK' && tx.relatedEntityId && (tx.relatedEntityType === 'COLLECTION' || tx.relatedEntityType === 'SETTLEMENT')) {
        const linkedPay = await withTenant(located.tenant, () =>
          Payment.findById(tx.relatedEntityId).select('paymentMethod currentAccountId referenceNo').lean()
        ).catch(() => null);
        if (linkedPay && (linkedPay as any).paymentMethod === 'BANK_TRANSFER') {
          await adjustBranchCurrentAccountBalance(branchId, {
            currentAccountId: (linkedPay as any).currentAccountId,
            referenceNo: (linkedPay as any).referenceNo,
            delta: revDelta,
            fallbackSingleCa: true
          });
        }
      }
    }
    await withTenant(located.tenant, () => CashTransaction.findByIdAndDelete(tx._id));

    await invalidateLedgerCache(branchId, txDate, ['cashbook', 'interest']);

    await recordDbAuditLog({
      branchId,
      logCategory: 'MASTER_DB',
      actionType: 'MASTER_CASH_TX_DELETED',
      entityType: 'CASH_TRANSACTION',
      recordId: tx._id,
      entityLabel: tx.vNo || tx.category || 'Cash Voucher',
      req,
      fieldChanges: [
        { field: 'vNo', label: 'Deleted Voucher #', from: tx.vNo || '—', to: 'DELETED' },
        { field: 'type', label: 'Type / Account', from: `${tx.type || 'DEBIT'} (${tx.accountType || 'CASH'})`, to: 'Removed' },
        { field: 'amount', label: 'Amount', from: formatAuditFieldValue(tx.amount, 'currency'), to: 'Reverted' },
        { field: 'transactionDate', label: 'Transaction Date', from: formatAuditFieldValue(tx.transactionDate, 'date'), to: 'Removed' }
      ],
      receiptNumber: tx.vNo || '',
      amount: Number(tx.amount || 0),
      paymentDate: tx.transactionDate,
      paymentMethod: tx.accountType || '',
      changesSummary: `Deleted cashbook voucher ${tx.vNo || ''} (${tx.type}/${tx.accountType}) of ${formatAuditFieldValue(tx.amount, 'currency')}${tx.description ? ` — ${tx.description}` : ''}`
    });

    await archiveDeletedRecord({
      tenant: located.tenant,
      branchId,
      sourcePage: 'Master Data',
      entityType: 'CASH_TRANSACTION',
      originalId: tx._id,
      recordLabel: tx.vNo || tx.category || 'Cash Voucher',
      req,
      amount: Number(tx.amount || 0),
      reason: tx.description || '',
      summaryLines: [
        `Type: ${tx.type || 'DEBIT'} (${tx.accountType || 'CASH'}) • Date: ${formatAuditFieldValue(tx.transactionDate, 'date')}`,
        tx.description ? `Description: ${tx.description}` : ''
      ],
      snapshot: tx
    });

    res.json({ success: true, message: 'Cashbook transaction deleted successfully' });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

router.put('/installments/:id', requirePagePermission('master-data', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const located = await findTenantForId<any>(() => Installment.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Installment not found' });
      return;
    }
    const inst: any = located.doc;
    if (!assertBranchActionPermission(req, res, 'master-data', 'EDIT', inst.branchId)) return;

    const oldPaidDate = inst.paidDate;
    const beforeInst = inst.toObject ? inst.toObject() : { ...inst };
    const {
      dueDate,
      paidDate,
      expectedAmount,
      allocatedPrincipal,
      allocatedInterest,
      allocatedSavings,
      paidAmount,
      balanceAmount,
      status,
      remarks
    } = req.body;

    const numericInstChecks: Array<[string, any]> = [
      ['Expected Amount', expectedAmount],
      ['Allocated Principal', allocatedPrincipal],
      ['Allocated Interest', allocatedInterest],
      ['Allocated Savings', allocatedSavings],
      ['Paid Amount', paidAmount],
      ['Balance Amount', balanceAmount]
    ];
    for (const [label, val] of numericInstChecks) {
      if (val !== undefined) {
        const numVal = Number(val);
        if (!Number.isFinite(numVal) || numVal < 0) {
          res.status(400).json({ success: false, message: `${label} cannot be negative or invalid.` });
          return;
        }
      }
    }

    const { updatedInst, targetBranchId } = await withTenant(located.tenant, async () => {
      if (dueDate) inst.dueDate = parseExcelDate(dueDate);

      if (paidDate !== undefined) {
        if (paidDate) {
          inst.paidDate = parseExcelDate(paidDate);
          if (paidAmount === undefined && (inst.paidAmount === 0 || inst.paidAmount === undefined)) {
            inst.paidAmount = inst.expectedAmount;
            inst.balanceAmount = 0;
            inst.status = 'PAID';
          }
        } else {
          inst.paidDate = null;
          if (paidAmount === undefined) {
            inst.paidAmount = 0;
            inst.balanceAmount = inst.expectedAmount;
            inst.status = 'PENDING';
          }
        }
      }

      if (expectedAmount !== undefined) {
        inst.expectedAmount = Number(expectedAmount);
        if (paidAmount === undefined && balanceAmount === undefined && !['WAIVED', 'DISCOUNT'].includes(status || inst.status)) {
          inst.balanceAmount = Math.max(0, inst.expectedAmount - (inst.paidAmount || 0));
          if (!status) {
            inst.status = (inst.paidAmount || 0) >= inst.expectedAmount && inst.expectedAmount > 0
              ? 'PAID'
              : ((inst.paidAmount || 0) > 0 ? 'PARTIAL' : 'PENDING');
          }
        }
      }
      if (allocatedPrincipal !== undefined) inst.allocatedPrincipal = Number(allocatedPrincipal);
      if (allocatedInterest !== undefined) inst.allocatedInterest = Number(allocatedInterest);
      if (allocatedSavings !== undefined) inst.allocatedSavings = Number(allocatedSavings);
      if (paidAmount !== undefined) {
        inst.paidAmount = Number(paidAmount);
        if (balanceAmount === undefined) {
          inst.balanceAmount = Math.max(0, (inst.expectedAmount || 0) - inst.paidAmount);
        }
        if (inst.paidAmount > 0 && !inst.paidDate) {
          inst.paidDate = inst.dueDate;
        } else if (inst.paidAmount === 0 && paidDate === undefined) {
          inst.paidDate = null;
        }
      }
      if (balanceAmount !== undefined) inst.balanceAmount = Number(balanceAmount);

      if (status) {
        inst.status = status;
        if (status === 'PAID' && !inst.paidDate) {
          inst.paidDate = inst.dueDate;
        } else if (status === 'PENDING') {
          inst.paidDate = null;
          if (paidAmount === undefined) {
            inst.paidAmount = 0;
            inst.balanceAmount = inst.expectedAmount || 0;
          }
        } else if (status === 'WAIVED' || status === 'DISCOUNT') {
          if (balanceAmount === undefined) inst.balanceAmount = 0;
        }
      } else if (paidAmount !== undefined) {
        if (inst.paidAmount >= inst.expectedAmount && inst.expectedAmount > 0) {
          inst.status = 'PAID';
        } else if (inst.paidAmount > 0) {
          inst.status = 'PARTIAL';
        } else {
          inst.status = 'PENDING';
        }
      }

      if ((inst.paidAmount || 0) <= 0 && !['WAIVED', 'DISCOUNT'].includes(inst.status) && !(inst.status === 'PAID' && (inst.expectedAmount || 0) <= 0)) {
        inst.paidDate = null;
      }

      if (remarks !== undefined) inst.remarks = remarks;
      await inst.save();

      // Recalculate loan totalPaid and outstandingTotal (preserving earlySettlementDiscount)
      const allInsts = await Installment.find({ loanId: inst.loanId });
      const totalPaid = allInsts.reduce((sum, item) => sum + (item.paidAmount || 0), 0);
      const loan = await Loan.findById(inst.loanId);
      if (loan) {
        const discountAmt = Number((loan as any).earlySettlementDiscount || 0);
        const wasClosed = loan.status === 'CLOSED' || loan.status === 'SETTLED';
        loan.totalPaid = totalPaid;
        loan.outstandingTotal = Math.max(0, (loan.totalPayable || 0) - totalPaid - discountAmt);
        if (loan.status !== 'BAD_DEBT') {
          if (loan.outstandingTotal === 0 && ['ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD'].includes(loan.status)) {
            loan.status = discountAmt > 0 ? 'SETTLED' : 'CLOSED';
            loan.closedDate = inst.paidDate || inst.dueDate || new Date();
          } else if (loan.outstandingTotal > 0 && wasClosed) {
            const todayMid = new Date(`${new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0]}T00:00:00.000Z`);
            const hasOverdue = await Installment.exists({
              loanId: loan._id,
              balanceAmount: { $gt: 0 },
              $or: [{ status: 'OVERDUE' }, { dueDate: { $lt: todayMid } }]
            });
            loan.status = hasOverdue ? await resolveOverdueLoanStatus(loan._id) : 'ACTIVE';
            loan.closedDate = null as any;
            loan.savingsReturned = undefined;
            loan.savingsReturnedDate = null;
            loan.savingsReturnMethod = '';
            (loan as any).savingsReturnCurrentAccountId = null;
            (loan as any).savingsReturnedBy = null;
            (loan as any).savingsReturnSource = null;
          }
        }
        await loan.save();

        if (!wasClosed && loan.status === 'CLOSED' && (Number(loan.savingsAmount) || 0) > 0) {
          loan.savingsReturned = true;
          loan.savingsReturnedDate = inst.paidDate || inst.dueDate || new Date();
          loan.savingsReturnMethod = 'CASH';
          (loan as any).savingsReturnedBy = req.user?.id || null;
          (loan as any).savingsReturnSource = 'BRANCH_VAULT';
          await loan.save();
          const grpObj: any = loan.groupId ? await Group.findById(loan.groupId).select('name').lean() : null;
          await recordSavingsReturnRefundOnClosure({
            branchId: loan.branchId,
            loanId: loan._id,
            loanNumber: loan.loanNumber,
            groupName: grpObj?.name || loan.groupName || 'GROUP',
            savingsAmount: Number(loan.savingsAmount) || 0,
            transactionDate: inst.paidDate || inst.dueDate || new Date(),
            accountType: 'CASH',
            createdById: req.user?.id,
            savingsReturnSource: 'BRANCH_VAULT'
          });
        } else if (wasClosed && loan.status !== 'CLOSED' && loan.status !== 'SETTLED') {
          const refFilter = { branchId: loan.branchId, relatedEntityType: 'SETTLEMENT' as const, relatedEntityId: loan._id, type: 'DEBIT' as const, category: /^SAVINGS RETURN REFUND/i };
          const rTxs = await CashTransaction.find(refFilter).lean();
          let rCash = 0; let rBank = 0;
          for (const rt of rTxs) {
            if (rt.accountType === 'BANK') rBank += Number(rt.amount || 0);
            else rCash += Number(rt.amount || 0);
          }
          if (rCash > 0 || rBank > 0) {
            await withPrimary(() => Branch.findByIdAndUpdate(loan.branchId, { $inc: { cashBalance: rCash, bankBalance: rBank } }));
            await CashTransaction.deleteMany(refFilter);
          }
        }

        const groupLoans = await Loan.find({ groupId: loan.groupId }).select('status').lean();
        const hasLiveLoans = groupLoans.some((l: any) => ['ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD', 'BAD_DEBT'].includes(l.status));
        await Group.findByIdAndUpdate(loan.groupId, { status: hasLiveLoans ? 'LIVE' : 'CLOSED' });

        const syncLiveCashBalanceForEditedPayment = async (
          paymentDoc: any,
          oldPayAmount: number,
          newPayAmount: number,
          txDate?: Date | null
        ) => {
          const amountDelta = Number(newPayAmount || 0) - Number(oldPayAmount || 0);
          let linkedTxs = await CashTransaction.find({ relatedEntityId: paymentDoc._id }).lean();
          if (linkedTxs.length === 0 && paymentDoc.receiptNumber) {
            linkedTxs = await CashTransaction.find({
              branchId: loan.branchId,
              vNo: paymentDoc.receiptNumber,
              relatedEntityType: 'COLLECTION'
            }).lean();
          }
          if (linkedTxs.length > 0) {
            await CashTransaction.updateMany(
              { _id: { $in: linkedTxs.map((t: any) => t._id) } },
              {
                $set: {
                  amount: newPayAmount,
                  ...(txDate ? { transactionDate: txDate } : {})
                }
              }
            );
            if (amountDelta !== 0) {
              const usesBank = linkedTxs.some((t: any) => t.accountType === 'BANK');
              const cashDelta = usesBank ? 0 : amountDelta;
              const bankDelta = usesBank ? amountDelta : 0;
              await withPrimary(() =>
                Branch.findByIdAndUpdate(loan.branchId, { $inc: { cashBalance: cashDelta, bankBalance: bankDelta } })
              );
              if (usesBank && paymentDoc.paymentMethod === 'BANK_TRANSFER') {
                await adjustBranchCurrentAccountBalance(loan.branchId, {
                  currentAccountId: paymentDoc.currentAccountId,
                  referenceNo: paymentDoc.referenceNo,
                  delta: amountDelta,
                  fallbackSingleCa: true
                });
              }
            }
          } else if (amountDelta !== 0) {
            const effectiveDate = txDate || paymentDoc.paymentDate;
            const dateKey = effectiveDate
              ? new Date(new Date(effectiveDate).getTime() + 5.5 * 3600 * 1000).toISOString().split('T')[0]
              : '';
            const latestHist: any = dateKey
              ? await DailyLedgerSnapshot.findOne({ branchId: loan.branchId, isHistorical: true })
                  .sort({ dateKey: -1 })
                  .select('dateKey')
                  .lean()
              : null;
            const isLiveLedgerDate = Boolean(dateKey && (!latestHist || dateKey > latestHist.dateKey));
            if (isLiveLedgerDate) {
              const isBank = paymentDoc.paymentMethod && paymentDoc.paymentMethod !== 'CASH';
              await withPrimary(() =>
                Branch.findByIdAndUpdate(loan.branchId, {
                  $inc: isBank ? { bankBalance: amountDelta } : { cashBalance: amountDelta }
                })
              );
              if (isBank && paymentDoc.paymentMethod === 'BANK_TRANSFER') {
                await adjustBranchCurrentAccountBalance(loan.branchId, {
                  currentAccountId: paymentDoc.currentAccountId,
                  referenceNo: paymentDoc.referenceNo,
                  delta: amountDelta,
                  fallbackSingleCa: true
                });
              }
            }
          }
        };

        // Sync Payment records supporting multi-week and multi-part receipts cleanly
        const rcpt = `RCP-${loan.loanNumber}-W${inst.installmentNumber}`;
        if (inst.paidAmount > 0) {
          const existingPayments = await Payment.find({
            loanId: loan._id,
            $or: [
              { 'allocations.installmentId': inst._id },
              { 'allocations.installmentNumber': inst.installmentNumber },
              { receiptNumber: rcpt }
            ],
            isReversed: { $ne: true }
          }).sort({ paymentDate: -1, createdAt: -1 });

          if (existingPayments.length === 1) {
            const p = existingPayments[0];
            const oldPayAmount = Number(p.amount || 0);
            const syncedDate = inst.paidDate || inst.dueDate;
            p.paymentDate = syncedDate;
            if (p.allocations && p.allocations.length > 1) {
              // Multi-week receipt: only update this installment's allocation slice
              const targetAlloc = p.allocations.find((a: any) =>
                String(a.installmentId) === String(inst._id) || a.installmentNumber === inst.installmentNumber
              );
              if (targetAlloc) targetAlloc.amount = inst.paidAmount;
              p.amount = p.allocations.reduce((s: number, a: any) => s + Number(a.amount || 0), 0);
            } else {
              p.amount = inst.paidAmount;
              if (p.allocations && p.allocations.length === 1) {
                p.allocations[0].amount = inst.paidAmount;
                p.allocations[0].principalPortion = inst.allocatedPrincipal || 0;
                p.allocations[0].interestPortion = inst.allocatedInterest || 0;
                p.allocations[0].savingsPortion = inst.allocatedSavings || 0;
              }
            }
            await p.save();
            await syncLiveCashBalanceForEditedPayment(p, oldPayAmount, p.amount, syncedDate);
          } else if (existingPayments.length > 1) {
            const latestP = existingPayments[0];
            latestP.paymentDate = inst.paidDate || inst.dueDate;
            await latestP.save();
          } else {
            const loanBranch = await withPrimary(() => Branch.findById(loan.branchId).lean());
            const bCode = loanBranch?.code || 'PP';
            let candidateRcpt = rcpt;
            if (await Payment.exists({ receiptNumber: candidateRcpt })) {
              candidateRcpt = await getNextReceiptNumber(bCode);
            }
            const syncedDate = inst.paidDate || inst.dueDate;
            let attempts = 0;
            while (attempts < 5) {
              try {
                const createdPay = await Payment.create({
                  receiptNumber: candidateRcpt,
                  loanId: loan._id,
                  customerId: loan.customerId,
                  groupId: loan.groupId,
                  branchId: loan.branchId,
                  paymentDate: syncedDate,
                  amount: inst.paidAmount,
                  paymentMethod: 'CASH',
                  allocations: [
                    {
                      installmentId: inst._id,
                      installmentNumber: inst.installmentNumber,
                      amount: inst.paidAmount,
                      principalPortion: inst.allocatedPrincipal || 0,
                      interestPortion: inst.allocatedInterest || 0,
                      savingsPortion: inst.allocatedSavings || 0
                    }
                  ]
                });
                if (syncedDate) {
                  await Payment.collection.updateOne(
                    { _id: createdPay._id },
                    { $set: { createdAt: new Date(syncedDate), updatedAt: new Date(syncedDate) } }
                  );
                }
                const syncedDateKey = syncedDate
                  ? new Date(new Date(syncedDate).getTime() + 5.5 * 3600 * 1000).toISOString().split('T')[0]
                  : '';
                const latestHist: any = syncedDateKey
                  ? await DailyLedgerSnapshot.findOne({ branchId: loan.branchId, isHistorical: true })
                      .sort({ dateKey: -1 })
                      .select('dateKey')
                      .lean()
                  : null;
                if (syncedDateKey && (!latestHist || syncedDateKey > latestHist.dateKey)) {
                  const grpDoc: any = loan.groupId ? await Group.findById(loan.groupId).select('name').lean() : null;
                  await recordCashbookEntry({
                    branchId: loan.branchId,
                    transactionDate: syncedDate,
                    type: 'CREDIT',
                    accountType: 'CASH',
                    category: `${grpDoc?.name || loan.groupName || 'LOAN'} COLLECTION RECEIVED`,
                    amount: inst.paidAmount,
                    vNo: createdPay.receiptNumber,
                    relatedEntityType: 'COLLECTION',
                    relatedEntityId: createdPay._id,
                    description: `Collection receipt ${createdPay.receiptNumber} (CASH). Master Data installment sync`,
                    createdById: req.user?.id
                  });
                }
                break;
              } catch (err: any) {
                if (err.code === 11000) {
                  candidateRcpt = await getNextReceiptNumber(bCode);
                  attempts++;
                  continue;
                }
                throw err;
              }
            }
          }
        } else if (inst.paidAmount === 0) {
          const paymentsToModify = await Payment.find({
            loanId: loan._id,
            isReversed: { $ne: true },
            $or: [
              { 'allocations.installmentId': inst._id },
              { 'allocations.installmentNumber': inst.installmentNumber },
              { receiptNumber: rcpt }
            ]
          });

          const fullDeleteIds: any[] = [];
          const fullDeleteRcpts: string[] = [rcpt];
          for (const p of paymentsToModify) {
            if (p.allocations && p.allocations.length > 1) {
              const oldPayAmount = Number(p.amount || 0);
              p.allocations = p.allocations.filter((a: any) =>
                String(a.installmentId) !== String(inst._id) && a.installmentNumber !== inst.installmentNumber
              );
              p.amount = p.allocations.reduce((s: number, a: any) => s + Number(a.amount || 0), 0);
              await p.save();
              await syncLiveCashBalanceForEditedPayment(p, oldPayAmount, p.amount);
            } else {
              fullDeleteIds.push(p._id);
              if (p.receiptNumber) fullDeleteRcpts.push(p.receiptNumber);
            }
          }

          if (fullDeleteIds.length > 0) {
            const delCashTxs = await CashTransaction.find({ relatedEntityId: { $in: fullDeleteIds } }).lean();
            let cRev = 0; let bRev = 0;
            for (const ct of delCashTxs) {
              const revAmt = ct.type === 'CREDIT' ? -Number(ct.amount || 0) : Number(ct.amount || 0);
              if (ct.accountType === 'BANK') bRev += revAmt;
              else cRev += revAmt;
            }
            await Payment.deleteMany({ _id: { $in: fullDeleteIds } });
            const ctDel = await CashTransaction.deleteMany({ relatedEntityId: { $in: fullDeleteIds } });
            if (ctDel.deletedCount === 0) {
              const fbTxs = await CashTransaction.find({
                branchId: loan.branchId,
                vNo: { $in: Array.from(new Set(fullDeleteRcpts)) },
                relatedEntityType: 'COLLECTION'
              }).lean();
              for (const ct of fbTxs) {
                const revAmt = ct.type === 'CREDIT' ? -Number(ct.amount || 0) : Number(ct.amount || 0);
                if (ct.accountType === 'BANK') bRev += revAmt;
                else cRev += revAmt;
              }
              await CashTransaction.deleteMany({
                branchId: loan.branchId,
                vNo: { $in: Array.from(new Set(fullDeleteRcpts)) },
                relatedEntityType: 'COLLECTION'
              });
            }
            if (cRev !== 0 || bRev !== 0) {
              await withPrimary(() =>
                Branch.findByIdAndUpdate(loan.branchId, { $inc: { cashBalance: cRev, bankBalance: bRev } })
              );
            }
          }
        }

        const overdueInsts = await Installment.find({
          loanId: loan._id,
          $or: [
            { status: 'OVERDUE' },
            { balanceAmount: { $gt: 0 }, dueDate: { $lt: new Date() } }
          ]
        });
        const curOverdue = overdueInsts.reduce((sum, item) => sum + (item.balanceAmount || 0), 0);
        if (curOverdue > 0) {
          await FollowUp.findOneAndUpdate(
            { loanId: loan._id, status: { $ne: 'BAD_DEBT' } },
            { $set: { actualPending: curOverdue, overdueWeeks: overdueInsts.length, status: 'PENDING' } }
          );
        } else {
          await FollowUp.findOneAndUpdate(
            { loanId: loan._id, status: { $ne: 'BAD_DEBT' } },
            { $set: { actualPending: 0, status: 'RESOLVED' } }
          );
        }
      }

      return { updatedInst: inst, targetBranchId: inst.branchId || loan?.branchId };
    });

    const targetInstDate = updatedInst.paidDate || updatedInst.dueDate;
    const earlierInstDate = oldPaidDate && targetInstDate
      ? (new Date(oldPaidDate) < new Date(targetInstDate) ? oldPaidDate : targetInstDate)
      : (targetInstDate || oldPaidDate);
    await invalidateLedgerCache(targetBranchId, earlierInstDate, ['portfolio', 'todayRoute', 'cashbook', 'overdue', 'interest']);

    const afterInst = updatedInst.toObject ? updatedInst.toObject() : { ...updatedInst };
    const instChanges = diffAuditFields(beforeInst, afterInst, [
      { field: 'dueDate', label: 'Due Date', type: 'date' },
      { field: 'paidDate', label: 'Paid Date', type: 'date' },
      { field: 'expectedAmount', label: 'Expected Due', type: 'currency' },
      { field: 'allocatedPrincipal', label: 'Principal', type: 'currency' },
      { field: 'allocatedInterest', label: 'Interest', type: 'currency' },
      { field: 'allocatedSavings', label: 'Savings', type: 'currency' },
      { field: 'paidAmount', label: 'Paid Amount', type: 'currency' },
      { field: 'balanceAmount', label: 'Balance', type: 'currency' },
      { field: 'status', label: 'Status' },
      { field: 'remarks', label: 'Remarks' }
    ]);
    if (instChanges.length > 0) {
      await recordDbAuditLog({
        branchId: targetBranchId,
        logCategory: 'MASTER_DB',
        actionType: 'MASTER_INSTALLMENT_EDITED',
        entityType: 'INSTALLMENT',
        recordId: updatedInst._id,
        entityLabel: `Installment #${updatedInst.installmentNumber || ''}`,
        req,
        fieldChanges: instChanges,
        loanId: updatedInst.loanId,
        amount: Number(updatedInst.paidAmount || updatedInst.expectedAmount || 0)
      });
    }

    res.json({ success: true, installment: updatedInst, message: 'Installment updated successfully' });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// Re-align all schedule dates for a loan based on frequency/route day (Requires EDIT permission)
router.post('/loans/:id/realign-schedule-dates', requirePagePermission('master-data', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const located = await findTenantForId<any>(() => Loan.findById(req.params.id).populate('groupId'));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Loan not found' });
      return;
    }
    const loan: any = located.doc;
    if (!assertBranchActionPermission(req, res, 'master-data', 'EDIT', loan.branchId)) return;

    const { count, firstDate, isMonthly, prevFirstDate, prevLastDate, nextLastDate } = await withTenant(located.tenant, async () => {
      const installments = await Installment.find({ loanId: loan._id }).sort({ installmentNumber: 1 });
      if (installments.length === 0) {
        return { count: 0, firstDate: new Date(), isMonthly: false, prevFirstDate: null, prevLastDate: null, nextLastDate: null };
      }

      const prevFirst = installments[0].dueDate;
      const prevLast = installments[installments.length - 1].dueDate;
      const anchorDate = new Date(installments[0].dueDate);
      const monthly = loan.repaymentFrequency === 'MONTHLY' || loan.collectionDay === 'MONTHLY';
      const effDay = loan.collectionDay || loan.groupId?.collectionDay || 'MONDAY';

      for (let i = 0; i < installments.length; i++) {
        let newDate: Date;
        if (monthly) {
          newDate = calculateInstallmentDueDate(
            anchorDate,
            i,
            'MONTHLY',
            effDay,
            loan.monthlyScheduleType || loan.groupId?.monthlyScheduleType || 'DATE_OF_MONTH',
            loan.monthlyDayOfMonth || loan.groupId?.monthlyDayOfMonth || anchorDate.getUTCDate(),
            loan.monthlyWeekOrdinal || loan.groupId?.monthlyWeekOrdinal,
            loan.monthlyWeekday || loan.groupId?.monthlyWeekday,
            anchorDate
          );
        } else {
          newDate = new Date(anchorDate.getTime() + i * 7 * 86400 * 1000);
        }
        installments[i].dueDate = newDate;
        await installments[i].save();
      }
      return {
        count: installments.length,
        firstDate: anchorDate,
        isMonthly: monthly,
        prevFirstDate: prevFirst,
        prevLastDate: prevLast,
        nextLastDate: installments[installments.length - 1].dueDate
      };
    });

    if (count === 0) {
      res.status(400).json({ success: false, message: 'No installments found for this loan' });
      return;
    }

    await invalidateLedgerCache(loan.branchId, firstDate, ['portfolio', 'todayRoute', 'overdue']);

    await recordDbAuditLog({
      branchId: loan.branchId,
      logCategory: 'MASTER_DB',
      actionType: 'MASTER_LOAN_SCHEDULE_REALIGNED',
      entityType: 'LOAN',
      recordId: loan._id,
      entityLabel: formatShortLoanNumber(loan.loanNumber),
      req,
      loanId: loan._id,
      loanNumber: loan.loanNumber || '',
      customerId: loan.customerId,
      customerName: loan.customerName || '',
      groupId: loan.groupId,
      groupName: loan.groupName || '',
      fieldChanges: [
        {
          field: 'scheduleDates',
          label: `Schedule (${count} ${isMonthly ? 'Months' : 'Weeks'})`,
          from: `${formatAuditFieldValue(prevFirstDate, 'date')} → ${formatAuditFieldValue(prevLastDate, 'date')}`,
          to: `${formatAuditFieldValue(firstDate, 'date')} → ${formatAuditFieldValue(nextLastDate, 'date')}`
        }
      ],
      changesSummary: `Re-aligned ${count} ${isMonthly ? 'monthly' : 'weekly'} installment dates for ${formatShortLoanNumber(loan.loanNumber)}`
    });

    res.json({
      success: true,
      message: `Re-aligned all ${count} installment dates on a ${isMonthly ? 'monthly' : 'strict 7-day weekly'} schedule starting from ${firstDate.toLocaleDateString('en-GB')}`
    });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// ================= GROUPS MASTER =================

router.get('/groups', async (req: Request, res: Response) => {
  try {
    const { search, collectionDay, branchId, status, staffId, page, limit } = req.query;
    const targetBranchId = resolveScopedBranchId(req, branchId, 'master-data');
    const baseQuery: any = {};

    if (collectionDay && collectionDay !== 'ALL') baseQuery.collectionDay = collectionDay;
    if (status && status !== 'ALL') baseQuery.status = status;
    if (staffId && staffId !== 'ALL') baseQuery.staffId = staffId;

    if (search && String(search).trim()) {
      const sTrim = String(search).trim();
      const searchRegex = new RegExp(sTrim.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      const numericCode = parseGroupCodeSearchNumber(sTrim);
      baseQuery.$or = [
        { name: searchRegex },
        { area: searchRegex },
        { headName: searchRegex },
        { headPhone: searchRegex },
        { staffName: searchRegex },
        { collectionDay: searchRegex }
      ];
      if (numericCode !== null) {
        baseQuery.$or.push({ groupCode: numericCode });
      }
    }

    const perBranch = await mapAcrossUserBranches(req, targetBranchId, 'master-data', async (branch) => {
      const query: any = { ...baseQuery };
      if (branch._id) query.branchId = branch._id;
      const groups = await Group.find(query)
        .populate('staffId', 'name username')
        .populate('headCustomerId', 'name phone customerId')
        .sort({ groupCode: 1 })
        .lean();

      const groupIds = groups.map(g => g._id);
      const loanCounts = groupIds.length > 0
        ? await Loan.aggregate([
            { $match: { groupId: { $in: groupIds } } },
            {
              $group: {
                _id: '$groupId',
                totalLoans: { $sum: 1 },
                activeLoans: {
                  $sum: { $cond: [{ $in: ['$status', ['ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD']] }, 1, 0] }
                },
                totalOutstanding: {
                  $sum: { $cond: [{ $in: ['$status', ['ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD']] }, '$outstandingTotal', 0] }
                }
              }
            }
          ])
        : [];

      const countMap = new Map();
      for (const c of loanCounts) {
        countMap.set(String(c._id), c);
      }

      return groups.map((g: any) => {
        const c = countMap.get(String(g._id)) || { totalLoans: 0, activeLoans: 0, totalOutstanding: 0 };
        const staffName = (g.staffId as any)?.name || g.staffName || g.assignedStaffName || '';
        return {
          ...attachBranchRef(g, branch),
          staffName,
          assignedStaffName: staffName,
          totalLoans: c.totalLoans,
          activeLoans: c.activeLoans,
          totalOutstanding: c.totalOutstanding
        };
      });
    });

    const enhancedAll = perBranch
      .flat()
      .sort((a: any, b: any) => (Number(a.groupCode || 0) - Number(b.groupCode || 0)) || String(a.name || '').localeCompare(String(b.name || '')));

    const usePagination = page !== undefined || limit !== undefined;
    if (usePagination) {
      const p = Math.max(1, parseInt(String(page || '1'), 10) || 1);
      const l = limit === 'all' || limit === 'ALL' || limit === '0' ? 5000 : (parseInt(String(limit || '50'), 10) || 50);
      const skip = (p - 1) * l;
      const total = enhancedAll.length;
      return res.json({
        success: true,
        groups: enhancedAll.slice(skip, skip + l),
        pagination: {
          page: p,
          limit: l,
          total,
          pages: Math.max(1, Math.ceil(total / l))
        }
      });
    }

    res.json({ success: true, groups: enhancedAll });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

router.put('/groups/:id', requirePagePermission('master-data', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const located = await findTenantForId<any>(() => Group.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Group not found' });
      return;
    }
    const group: any = located.doc;
    if (!assertBranchActionPermission(req, res, 'master-data', 'EDIT', group.branchId)) return;

    if (req.body.headPhone !== undefined) {
      const headPhCheck = validatePhone10(req.body.headPhone, {
        fieldLabel: 'Group Head Phone',
        existingValue: group.headPhone
      });
      if (!headPhCheck.ok) {
        res.status(400).json({ success: false, message: headPhCheck.message });
        return;
      }
    }

    const beforeGrp = group.toObject ? group.toObject() : { ...group };
    const updatedGroup = await withTenant(located.tenant, async () => {
      const {
        name,
        groupCode,
        collectionDay,
        area,
        staffId,
        staffName,
        collectorName,
        assignedStaffName,
        headCustomerId,
        headName,
        headPhone,
        status,
        notes,
        cycle
      } = req.body;
      if (name !== undefined && !String(name || '').trim()) {
        const err: any = new Error('Group name cannot be empty');
        err.statusCode = 400;
        throw err;
      }
      let resolvedGroupCode: number | undefined;
      if (groupCode !== undefined) {
        const codeCheck = resolveAndValidateGroupCodeInput(groupCode);
        if (!codeCheck.ok) {
          const err: any = new Error(codeCheck.errorMessage);
          err.statusCode = codeCheck.errorStatus;
          throw err;
        }
        resolvedGroupCode = codeCheck.groupCode;
        if (resolvedGroupCode !== group.groupCode) {
          const dupCode = await Group.findOne({ branchId: group.branchId, groupCode: resolvedGroupCode, _id: { $ne: group._id } }).lean();
          if (dupCode) {
            const err: any = new Error(`Group GRP-${resolvedGroupCode} already exists in this branch (${dupCode.name})`);
            err.statusCode = 400;
            throw err;
          }
          group.groupCode = resolvedGroupCode;
        }
      }
      if (cycle !== undefined && (!Number.isFinite(Number(cycle)) || Number(cycle) < 1)) {
        const err: any = new Error('Lending cycle must be at least 1');
        err.statusCode = 400;
        throw err;
      }

      const incomingStaffName =
        staffName !== undefined ? staffName : assignedStaffName !== undefined ? assignedStaffName : collectorName;
      const staffResolved = await resolveStaffAssignment({
        branchId: group.branchId,
        staffId,
        staffName: incomingStaffName
      });
      if (!staffResolved.ok) {
        const err: any = new Error(staffResolved.errorMessage);
        err.statusCode = staffResolved.errorStatus;
        throw err;
      }

      const headResolved = await resolveGroupHeadFields({
        branchId: group.branchId,
        headCustomerId,
        headName,
        headPhone,
        currentGroup: group
      });
      if (!headResolved.ok) {
        const err: any = new Error(headResolved.errorMessage);
        err.statusCode = headResolved.errorStatus;
        throw err;
      }

      if (name !== undefined) group.name = String(name).trim();
      if (cycle !== undefined) group.cycle = Number(cycle);
      if (collectionDay) group.collectionDay = collectionDay;
      if (area !== undefined) group.area = area;
      if (staffResolved.hasChange) {
        group.staffId = staffResolved.staffId;
        group.staffName = staffResolved.staffName;
        group.assignedStaffName = staffResolved.staffName;
      }
      if ('headCustomerId' in headResolved.applyFields) group.headCustomerId = headResolved.applyFields.headCustomerId;
      if ('headName' in headResolved.applyFields) group.headName = headResolved.applyFields.headName;
      if ('headPhone' in headResolved.applyFields) group.headPhone = headResolved.applyFields.headPhone;
      if (status) group.status = status;
      if (notes !== undefined) group.notes = notes;

      await group.save();

      // Propagate updated group fields onto open/active Loans and FollowUps
      const activeLoanScope = { groupId: group._id, status: { $nin: ['CLOSED', 'SETTLED', 'REJECTED'] } };
      const nonStaffLoanUpdate: any = {};
      if (name !== undefined) nonStaffLoanUpdate.groupName = group.name;
      if (resolvedGroupCode !== undefined) nonStaffLoanUpdate.groupNo = String(group.groupCode);
      if (collectionDay) nonStaffLoanUpdate.collectionDay = group.collectionDay;
      if (area !== undefined) nonStaffLoanUpdate.area = group.area;
      if (Object.keys(nonStaffLoanUpdate).length > 0) {
        await Loan.updateMany(activeLoanScope, { $set: nonStaffLoanUpdate });
      }
      if (staffResolved.hasChange) {
        await Loan.updateMany(
          { ...activeLoanScope, isTemporaryTransfer: { $ne: true } },
          { $set: { assignedStaffId: group.staffId, assignedStaffName: group.staffName } }
        );
        await FollowUp.updateMany(
          { groupId: group._id, status: { $ne: 'RESOLVED' } },
          {
            $set: {
              ...(group.name ? { groupName: group.name } : {}),
              staffId: group.staffId,
              staffName: group.staffName
            }
          }
        );
      }
      return group;
    });
    await invalidateDashboardCache(group.branchId, undefined, { slices: ['portfolio', 'todayRoute'] });

    const afterGrp = updatedGroup.toObject ? updatedGroup.toObject() : { ...updatedGroup };
    const grpChanges = diffAuditFields(beforeGrp, afterGrp, [
      { field: 'name', label: 'Group Name' },
      { field: 'groupCode', label: 'Group Code', type: 'number' },
      { field: 'collectionDay', label: 'Route Day' },
      { field: 'area', label: 'Area' },
      { field: 'staffName', label: 'Assigned Staff' },
      { field: 'headName', label: 'Group Head' },
      { field: 'headPhone', label: 'Head Phone' },
      { field: 'status', label: 'Status' },
      { field: 'notes', label: 'Notes' }
    ]);
    if (grpChanges.length > 0) {
      await recordDbAuditLog({
        branchId: group.branchId,
        logCategory: 'MASTER_DB',
        actionType: 'MASTER_GROUP_EDITED',
        entityType: 'GROUP',
        recordId: group._id,
        entityLabel: `#${updatedGroup.groupCode || ''} ${updatedGroup.name || ''}`.trim(),
        req,
        fieldChanges: grpChanges,
        groupId: updatedGroup._id,
        groupName: updatedGroup.name || '',
        groupCode: updatedGroup.groupCode ?? null
      });
    }

    res.json({ success: true, group: updatedGroup, message: 'Group updated successfully' });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

/** Permanently deletes one loan and cascades to its installments, payments, follow-ups, cashbook entries, and branch balance. */
async function deleteLoanCascadeInTenant(loan: any): Promise<{ minAffectedDate: Date | null }> {
  const linkedPayments = await Payment.find({ loanId: loan._id }).select('_id paymentDate amount paymentMethod currentAccountId referenceNo').lean();
  const paymentIds = linkedPayments.map((p: any) => p._id);
  const relatedEntityIds = [loan._id, ...paymentIds];

  const linkedCashTxs = await CashTransaction.find({ relatedEntityId: { $in: relatedEntityIds } }).lean();
  let cashDelta = 0;
  let bankDelta = 0;
  let minAffectedDate: Date | null = loan.disbursedDate || loan.createdAt || null;

  for (const tx of linkedCashTxs) {
    const amt = Number(tx.amount || 0);
    const rev = tx.type === 'CREDIT' ? -amt : amt;
    if (tx.accountType === 'BANK') bankDelta += rev;
    else cashDelta += rev;
    if (tx.transactionDate && (!minAffectedDate || new Date(tx.transactionDate) < new Date(minAffectedDate))) {
      minAffectedDate = tx.transactionDate;
    }
  }

  for (const pay of linkedPayments) {
    if (pay.paymentDate && (!minAffectedDate || new Date(pay.paymentDate) < new Date(minAffectedDate))) {
      minAffectedDate = pay.paymentDate;
    }
  }

  if (cashDelta !== 0 || bankDelta !== 0) {
    await withPrimary(() =>
      Branch.findByIdAndUpdate(loan.branchId, { $inc: { cashBalance: cashDelta, bankBalance: bankDelta } })
    );
  }
  for (const pay of linkedPayments as any[]) {
    if (pay.paymentMethod === 'BANK_TRANSFER' && Number(pay.amount) > 0) {
      await adjustBranchCurrentAccountBalance(loan.branchId, {
        currentAccountId: pay.currentAccountId,
        referenceNo: pay.referenceNo,
        delta: -Number(pay.amount),
        fallbackSingleCa: true
      });
    }
  }

  await Promise.all([
    Installment.deleteMany({ loanId: loan._id }),
    Payment.deleteMany({ loanId: loan._id }),
    FollowUp.deleteMany({ loanId: loan._id }),
    CashTransaction.deleteMany({ relatedEntityId: { $in: relatedEntityIds } })
  ]);

  await Loan.findByIdAndDelete(loan._id);
  return { minAffectedDate };
}

/** Refreshes a customer's active group and status based on remaining portfolio loans. */
async function syncCustomerActiveStatusInTenant(customerId: any): Promise<void> {
  if (!customerId) return;
  const otherActive = await Loan.findOne({
    customerId,
    status: { $in: [...ACTIVE_PORTFOLIO_STATUSES] }
  }).select('groupId').lean();
  await Customer.findByIdAndUpdate(customerId, {
    activeGroupId: otherActive ? otherActive.groupId : null,
    status: otherActive ? 'ACTIVE' : 'INACTIVE'
  });
}

// Delete loan and all its linked installments/payments/cashbook entries from Master Data (Requires DELETE permission)
router.delete('/loans/:id', requirePagePermission('master-data', 'DELETE'), async (req: Request, res: Response) => {
  try {
    const located = await findTenantForId<any>(() => Loan.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Loan not found' });
      return;
    }
    const loan: any = located.doc;
    if (!assertBranchActionPermission(req, res, 'master-data', 'DELETE', loan.branchId)) return;

    const loanSnap = loan.toObject ? loan.toObject() : { ...loan };
    const minAffectedDate = await withTenant(located.tenant, async () => {
      const { minAffectedDate: minDate } = await deleteLoanCascadeInTenant(loan);

      if (loan.groupId) {
        const activeGroupCount = await Loan.countDocuments({
          groupId: loan.groupId,
          status: { $in: [...ACTIVE_PORTFOLIO_STATUSES] }
        });
        const totalGroupLoans = await Loan.countDocuments({ groupId: loan.groupId });
        if (totalGroupLoans > 0) {
          const hasLive = await Loan.exists({
            groupId: loan.groupId,
            status: { $in: [...ACTIVE_PORTFOLIO_STATUSES, 'BAD_DEBT'] }
          });
          await Group.findByIdAndUpdate(loan.groupId, {
            totalMembers: activeGroupCount,
            status: hasLive ? 'LIVE' : 'CLOSED'
          });
        } else {
          await Group.findByIdAndUpdate(loan.groupId, { totalMembers: 0 });
        }
      }

      await syncCustomerActiveStatusInTenant(loan.customerId);
      return minDate;
    });

    await invalidateLedgerCache(loan.branchId, minAffectedDate, ['portfolio', 'todayRoute', 'cashbook', 'overdue', 'interest']);

    await recordDbAuditLog({
      branchId: loanSnap.branchId,
      logCategory: 'MASTER_DB',
      actionType: 'MASTER_LOAN_DELETED',
      entityType: 'LOAN',
      recordId: loanSnap._id,
      entityLabel: formatShortLoanNumber(loanSnap.loanNumber),
      req,
      fieldChanges: [
        { field: 'loanNumber', label: 'Deleted Loan #', from: formatShortLoanNumber(loanSnap.loanNumber), to: 'DELETED' },
        { field: 'principal', label: 'Principal', from: formatAuditFieldValue(loanSnap.principal, 'currency'), to: 'Removed' },
        { field: 'totalPaid', label: 'Total Paid', from: formatAuditFieldValue(loanSnap.totalPaid, 'currency'), to: 'Reverted' },
        { field: 'status', label: 'Status', from: String(loanSnap.status || 'ACTIVE'), to: 'DELETED' }
      ],
      amount: Number(loanSnap.principal || 0),
      loanId: loanSnap._id,
      loanNumber: loanSnap.loanNumber || '',
      customerId: loanSnap.customerId,
      customerName: loanSnap.customerName || '',
      customerPhone: loanSnap.customerPhone || '',
      groupId: loanSnap.groupId,
      groupName: loanSnap.groupName || ''
    });

    await archiveDeletedRecord({
      tenant: located.tenant,
      branchId: loanSnap.branchId,
      sourcePage: 'Master Data',
      entityType: 'LOAN',
      originalId: loanSnap._id,
      recordLabel: `${formatShortLoanNumber(loanSnap.loanNumber)} — ${loanSnap.customerName || ''}`.trim(),
      req,
      amount: Number(loanSnap.principal || 0),
      summaryLines: [
        `Principal: ${formatAuditFieldValue(loanSnap.principal, 'currency')} • Paid: ${formatAuditFieldValue(loanSnap.totalPaid, 'currency')}`,
        `Customer: ${loanSnap.customerName || ''}${loanSnap.customerPhone ? ` (${loanSnap.customerPhone})` : ''}`
      ],
      snapshot: loanSnap
    });

    res.json({
      success: true,
      message: `Loan ${formatShortLoanNumber(loan.loanNumber)} and all associated installments/receipts deleted successfully`
    });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// Delete group from Master Data (supports ?cascade=true when group has linked loans; Requires DELETE permission)
router.delete('/groups/:id', requirePagePermission('master-data', 'DELETE'), async (req: Request, res: Response) => {
  try {
    const located = await findTenantForId<any>(() => Group.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Group not found' });
      return;
    }
    const group: any = located.doc;
    if (!assertBranchActionPermission(req, res, 'master-data', 'DELETE', group.branchId)) return;

    const grpSnap = group.toObject ? group.toObject() : { ...group };
    const cascade = req.query.cascade === 'true';

    const result = await withTenant(located.tenant, async () => {
      const linkedLoans = await Loan.find({ groupId: group._id }).lean();
      if (linkedLoans.length > 0 && !cascade) {
        return { blocked: true as const, loanCount: linkedLoans.length };
      }

      let minAffectedDate: Date | null = null;
      const affectedCustomerIds = new Set<string>();

      for (const loan of linkedLoans) {
        if (loan.customerId) affectedCustomerIds.add(String(loan.customerId));
        const { minAffectedDate: loanMinDate } = await deleteLoanCascadeInTenant(loan);
        if (loanMinDate && (!minAffectedDate || new Date(loanMinDate) < new Date(minAffectedDate))) {
          minAffectedDate = loanMinDate;
        }
      }

      await Customer.updateMany({ activeGroupId: group._id }, { $set: { activeGroupId: null } });
      for (const custId of affectedCustomerIds) {
        await syncCustomerActiveStatusInTenant(custId);
      }

      await Group.findByIdAndDelete(group._id);
      return { blocked: false as const, deletedLoans: linkedLoans.length, minAffectedDate };
    });

    if (result.blocked) {
      res.status(400).json({
        success: false,
        requiresCascade: true,
        loanCount: result.loanCount,
        message: `Group "${group.name}" (#${group.groupCode}) has ${result.loanCount} linked loan(s). Confirm cascade deletion to delete the group and all its loans.`
      });
      return;
    }

    if (result.minAffectedDate) {
      await invalidateLedgerCache(group.branchId, result.minAffectedDate, ['portfolio', 'todayRoute', 'cashbook', 'overdue', 'interest']);
    } else {
      invalidateDashboardCache(group.branchId, undefined, { slices: ['portfolio', 'todayRoute'] });
    }

    await recordDbAuditLog({
      branchId: grpSnap.branchId,
      logCategory: 'MASTER_DB',
      actionType: 'MASTER_GROUP_DELETED',
      entityType: 'GROUP',
      recordId: grpSnap._id,
      entityLabel: `#${grpSnap.groupCode || ''} ${grpSnap.name || ''}`.trim(),
      req,
      groupId: grpSnap._id,
      groupName: grpSnap.name || '',
      groupCode: grpSnap.groupCode ?? null,
      fieldChanges: [
        { field: 'name', label: 'Deleted Group', from: `#${grpSnap.groupCode || ''} ${grpSnap.name || ''}`.trim(), to: 'DELETED' },
        { field: 'collectionDay', label: 'Route Day', from: String(grpSnap.collectionDay || '—'), to: 'Removed' },
        ...(result.deletedLoans > 0
          ? [{ field: 'cascade', label: 'Cascade Loans Deleted', from: `${result.deletedLoans} loan(s)`, to: 'All Deleted' }]
          : [])
      ]
    });

    await archiveDeletedRecord({
      tenant: located.tenant,
      branchId: grpSnap.branchId,
      sourcePage: 'Master Data',
      entityType: 'GROUP',
      originalId: grpSnap._id,
      recordLabel: `#${grpSnap.groupCode || ''} ${grpSnap.name || ''}`.trim(),
      req,
      summaryLines: [
        `Route Day: ${grpSnap.collectionDay || '—'}${grpSnap.area ? ` • Area: ${grpSnap.area}` : ''}`,
        result.deletedLoans > 0 ? `Cascade Deleted Loans: ${result.deletedLoans}` : ''
      ],
      snapshot: { ...grpSnap, deletedLoansCount: result.deletedLoans }
    });

    res.json({
      success: true,
      message: result.deletedLoans > 0
        ? `Group "${group.name}" (#${group.groupCode}) and ${result.deletedLoans} linked loan(s) deleted successfully`
        : `Group "${group.name}" (#${group.groupCode}) deleted successfully`
    });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// Delete customer from Master Data (supports ?cascade=true when customer has linked loans; Requires DELETE permission)
router.delete('/customers/:id', requirePagePermission('master-data', 'DELETE'), async (req: Request, res: Response) => {
  try {
    const located = await findTenantForId<any>(() => Customer.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Customer not found' });
      return;
    }
    const customer: any = located.doc;
    if (!assertBranchActionPermission(req, res, 'master-data', 'DELETE', customer.branchId)) return;

    const custSnap = customer.toObject ? customer.toObject() : { ...customer };
    const cascade = req.query.cascade === 'true';

    const result = await withTenant(located.tenant, async () => {
      const linkedLoans = await Loan.find({ customerId: customer._id }).lean();
      if (linkedLoans.length > 0 && !cascade) {
        return { blocked: true as const, loanCount: linkedLoans.length };
      }

      let minAffectedDate: Date | null = null;
      const affectedGroupIds = new Set<string>();
      if (customer.activeGroupId) affectedGroupIds.add(String(customer.activeGroupId));

      for (const loan of linkedLoans) {
        if (loan.groupId) affectedGroupIds.add(String(loan.groupId));
        const { minAffectedDate: loanMinDate } = await deleteLoanCascadeInTenant(loan);
        if (loanMinDate && (!minAffectedDate || new Date(loanMinDate) < new Date(minAffectedDate))) {
          minAffectedDate = loanMinDate;
        }
      }

      await FollowUp.deleteMany({ customerId: customer._id });
      await Group.updateMany(
        { headCustomerId: customer._id },
        { $set: { headCustomerId: null, headName: '', headPhone: '' } }
      );
      await Customer.findByIdAndDelete(customer._id);

      for (const grpId of affectedGroupIds) {
        const activeGroupLoans = await Loan.countDocuments({
          groupId: grpId,
          status: { $in: [...ACTIVE_PORTFOLIO_STATUSES] }
        });
        const totalGroupLoans = await Loan.countDocuments({ groupId: grpId });
        if (totalGroupLoans > 0) {
          const hasLive = await Loan.exists({
            groupId: grpId,
            status: { $in: [...ACTIVE_PORTFOLIO_STATUSES, 'BAD_DEBT'] }
          });
          await Group.findByIdAndUpdate(grpId, {
            totalMembers: activeGroupLoans,
            status: hasLive ? 'LIVE' : 'CLOSED'
          });
        } else {
          const memberCount = await Customer.countDocuments({ activeGroupId: grpId });
          await Group.findByIdAndUpdate(grpId, { totalMembers: memberCount });
        }
      }

      return { blocked: false as const, deletedLoans: linkedLoans.length, minAffectedDate };
    });

    if (result.blocked) {
      res.status(400).json({
        success: false,
        requiresCascade: true,
        loanCount: result.loanCount,
        message: `Customer "${customer.name}" (${customer.customerId || ''}) has ${result.loanCount} linked loan(s). Confirm cascade deletion to delete the customer and all their loans.`
      });
      return;
    }

    if (result.minAffectedDate) {
      await invalidateLedgerCache(customer.branchId, result.minAffectedDate, ['portfolio', 'todayRoute', 'cashbook', 'overdue', 'interest']);
    } else {
      invalidateDashboardCache(customer.branchId, undefined, { slices: ['portfolio'] });
    }

    await recordDbAuditLog({
      branchId: custSnap.branchId,
      logCategory: 'MASTER_DB',
      actionType: 'MASTER_CUSTOMER_DELETED',
      entityType: 'CUSTOMER',
      recordId: custSnap._id,
      entityLabel: `${custSnap.customerId ? `${custSnap.customerId} • ` : ''}${custSnap.name || ''}`.trim(),
      req,
      customerId: custSnap._id,
      customerName: custSnap.name || '',
      customerCode: custSnap.customerId || '',
      customerPhone: custSnap.phone || '',
      fieldChanges: [
        {
          field: 'name',
          label: 'Deleted Customer',
          from: `${custSnap.name || '—'}${custSnap.customerId ? ` (${custSnap.customerId})` : ''}`,
          to: 'DELETED'
        },
        ...(custSnap.phone ? [{ field: 'phone', label: 'Phone', from: String(custSnap.phone), to: 'Removed' }] : []),
        ...(result.deletedLoans > 0
          ? [{ field: 'cascade', label: 'Cascade Loans Deleted', from: `${result.deletedLoans} loan(s)`, to: 'All Deleted' }]
          : [])
      ]
    });

    await archiveDeletedRecord({
      tenant: located.tenant,
      branchId: custSnap.branchId,
      sourcePage: 'Master Data',
      entityType: 'CUSTOMER',
      originalId: custSnap._id,
      recordLabel: `${custSnap.name || ''}${custSnap.customerId ? ` (${custSnap.customerId})` : ''}`.trim(),
      req,
      summaryLines: [
        custSnap.phone ? `Phone: ${custSnap.phone}` : '',
        custSnap.area ? `Area: ${custSnap.area}` : '',
        custSnap.aadharNumber ? `Aadhaar: ${custSnap.aadharNumber}` : '',
        result.deletedLoans > 0 ? `Cascade Deleted Loans: ${result.deletedLoans}` : ''
      ],
      snapshot: { ...custSnap, deletedLoansCount: result.deletedLoans }
    });

    res.json({
      success: true,
      message: result.deletedLoans > 0
        ? `Customer "${customer.name}" (${customer.customerId || ''}) and ${result.deletedLoans} linked loan(s) deleted successfully`
        : `Customer "${customer.name}" (${customer.customerId || ''}) deleted successfully`
    });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

export default router;
