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
import { withTenant } from '../config/tenantContext';
import { attachBranchRef, findTenantForId, getCachedActiveBranches, mapAcrossUserBranches, resolveScopedBranchId } from '../utils/branchScope';
import { authenticate } from '../middleware/auth';
import { assertBranchActionPermission, enforceBranchScope, requirePagePermission } from '../middleware/roles';
import { getUserPagePermission, hasMinPermission } from '../utils/permissions';
import { parseExcelDate } from '../utils/dateUtils';
import { calculateInstallmentDueDate } from '../services/loanCalculator';
import { getNextReceiptNumber } from '../services/receiptService';
import { invalidateLedgerCache } from './cashbookRoutes';
import { invalidateDashboardCache } from './dashboardRoutes';
import { hardDeleteAndRevertPayment } from './collectionRoutes';
import { adjustBranchCurrentAccountBalance, recordSavingsReturnRefundOnClosure } from '../services/cashbookService';
import { ACTIVE_PORTFOLIO_STATUSES, resolveOverdueLoanStatus } from '../utils/loanStatus';
import { buildLoanNumberSearchRegex } from '../utils/loanNumberSearch';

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
        totalCashTransactions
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
        CashTransaction.countDocuments(bQuery.branchId ? { branchId: bQuery.branchId } : {})
      ]);

      const disbursedStatuses = ['DISBURSED', 'ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD', 'CLOSED', 'SETTLED', 'BAD_DEBT'];
      const matchStage = [{
        $match: {
          status: { $in: disbursedStatuses },
          ...(bQuery.branchId ? { branchId: new mongoose.Types.ObjectId(String(bQuery.branchId)) } : {})
        }
      }];
      const loanAgg = await Loan.aggregate([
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
    res.status(500).json({ success: false, message: error.message });
  }
});

// ================= CUSTOMERS MASTER =================

router.get('/customers', async (req: Request, res: Response) => {
  try {
    const { search, area, status, branchId, page = 1, limit = 50, sortBy = 'id_asc' } = req.query;
    const targetBranchId = resolveScopedBranchId(req, branchId, 'master-data');
    const baseQuery: any = {};

    if (area && area !== 'ALL') baseQuery.area = area;
    if (status) baseQuery.status = status;

    if (search) {
      const searchRegex = new RegExp(String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      baseQuery.$or = [
        { name: searchRegex },
        { phone: searchRegex },
        { customerId: searchRegex },
        { area: searchRegex }
      ];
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
      const total = await Customer.countDocuments(query);
      const customers = await Customer.find(query)
        .populate('branchId', 'name code')
        .populate('activeGroupId', 'name collectionDay groupCode')
        .sort(sortObj)
        .skip(isConsolidated ? 0 : skip)
        .limit(isConsolidated ? skip + l : l)
        .lean();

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
        if (sortBy === 'id_desc') return String(b.customerId || '').localeCompare(String(a.customerId || ''));
        if (sortBy === 'name_asc') return String(a.name || '').localeCompare(String(b.name || ''));
        if (sortBy === 'name_desc') return String(b.name || '').localeCompare(String(a.name || ''));
        if (sortBy === 'newest') return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
        return String(a.customerId || '').localeCompare(String(b.customerId || ''));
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
    res.status(500).json({ success: false, message: error.message });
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
      'name', 'phone', 'spouseName', 'nomineeName', 'nomineeRelationship',
      'nomineePhone', 'address', 'area', 'smartCardNumber', 'aadharNumber',
      'voterIdNumber', 'panNumber', 'status', 'activeGroupId', 'notes'
    ];

    const updatedCustomer = await withTenant(located.tenant, async () => {
      for (const f of updatableFields) {
        if (req.body[f] !== undefined) {
          customer[f] = req.body[f];
        }
      }
      await customer.save();

      if (req.body.name !== undefined || req.body.phone !== undefined) {
        const loanUpdates: any = {};
        if (req.body.name !== undefined) loanUpdates.customerName = customer.name;
        if (req.body.phone !== undefined) loanUpdates.customerPhone = customer.phone;
        if (Object.keys(loanUpdates).length > 0) {
          await Loan.updateMany({ customerId: customer._id }, { $set: loanUpdates });
        }
        await Group.updateMany(
          { headCustomerId: customer._id },
          { $set: { headName: customer.name, headPhone: customer.phone || '' } }
        );
      }
      return customer;
    });

    await invalidateDashboardCache(customer.branchId);
    res.json({ success: true, customer: updatedCustomer, message: 'Customer profile updated successfully' });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

const CUSTOMER_MERGE_FIELDS = [
  'phone',
  'spouseName',
  'nomineeName',
  'nomineeRelationship',
  'nomineePhone',
  'address',
  'area',
  'aadharNumber',
  'smartCardNumber',
  'voterIdNumber',
  'panNumber'
] as const;

const ACTIVE_MERGE_GROUP_STATUSES = new Set(['ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD', 'BAD_DEBT']);

async function resequenceMergedCustomerLoans(customerId: any, fallbackGroupId: any) {
  const allLoans = await Loan.find({ customerId });
  allLoans.sort((a: any, b: any) => {
    const tA = new Date(a.disbursedDate || a.loanDate || a.createdAt || 0).getTime();
    const tB = new Date(b.disbursedDate || b.loanDate || b.createdAt || 0).getTime();
    if (tA !== tB) return tA - tB;
    const cA = new Date(a.createdAt || 0).getTime();
    const cB = new Date(b.createdAt || 0).getTime();
    if (cA !== cB) return cA - cB;
    return String(a.loanNumber || '').localeCompare(String(b.loanNumber || ''), undefined, { numeric: true });
  });

  let activeGrp = fallbackGroupId;
  for (let i = 0; i < allLoans.length; i++) {
    const ln: any = allLoans[i];
    const nextCycle = i + 1;
    if (ln.cycle !== nextCycle || ln.cycleNumber !== nextCycle) {
      ln.cycle = nextCycle;
      ln.cycleNumber = nextCycle;
      await ln.save();
    }
    if (ACTIVE_MERGE_GROUP_STATUSES.has(ln.status)) {
      activeGrp = ln.groupId;
    }
  }
  return activeGrp;
}

// Merge 2 specific customer profiles (Requires DELETE permission - deletes source customer)
router.post('/customers/merge', requirePagePermission('master-data', 'DELETE'), async (req: Request, res: Response) => {
  try {
    const { sourceCustomerId, targetCustomerId } = req.body;
    if (!sourceCustomerId || !targetCustomerId) {
      res.status(400).json({ success: false, message: 'Source and Target Customer IDs are required' });
      return;
    }

    if (String(sourceCustomerId) === String(targetCustomerId)) {
      res.status(400).json({ success: false, message: 'Source and target customers cannot be the same' });
      return;
    }

    const locatedSource = await findTenantForId<any>(() => Customer.findById(sourceCustomerId));
    const locatedTarget = await findTenantForId<any>(() => Customer.findById(targetCustomerId));

    if (!locatedSource?.doc || !locatedTarget?.doc) {
      res.status(404).json({ success: false, message: 'Source or Target customer not found' });
      return;
    }
    if (locatedSource.tenant !== locatedTarget.tenant || String(locatedSource.doc.branchId) !== String(locatedTarget.doc.branchId)) {
      res.status(400).json({ success: false, message: 'Cannot merge customers across different branches' });
      return;
    }

    const source: any = locatedSource.doc;
    const target: any = locatedTarget.doc;
    if (!assertBranchActionPermission(req, res, 'master-data', 'DELETE', source.branchId) || !assertBranchActionPermission(req, res, 'master-data', 'DELETE', target.branchId)) return;

    await withTenant(locatedTarget.tenant, async () => {
      for (const f of CUSTOMER_MERGE_FIELDS) {
        if (!target[f] && source[f]) {
          target[f] = source[f];
        }
      }
      if (source.notes) {
        if (!target.notes) {
          target.notes = source.notes;
        } else if (!String(target.notes).includes(String(source.notes))) {
          target.notes = `${target.notes}\n[Merged ${source.customerId}]: ${source.notes}`;
        }
      }
      if (source.noReloan && !target.noReloan) {
        target.noReloan = true;
        target.noReloanReason = source.noReloanReason || target.noReloanReason || '';
        target.noReloanBy = source.noReloanBy || target.noReloanBy || null;
        target.noReloanByName = source.noReloanByName || target.noReloanByName || '';
        target.noReloanAt = source.noReloanAt || target.noReloanAt || null;
      }

      const loanSnapshotUpdate: any = { customerId: target._id, customerName: target.name };
      if (target.phone) loanSnapshotUpdate.customerPhone = target.phone;
      if (target.area) loanSnapshotUpdate.area = target.area;
      if (target.nomineeName) loanSnapshotUpdate.nomineeName = target.nomineeName;
      if (target.nomineePhone) loanSnapshotUpdate.nomineePhone = target.nomineePhone;
      if (target.nomineeRelationship) loanSnapshotUpdate.nomineeRelationship = target.nomineeRelationship;
      if (target.spouseName) loanSnapshotUpdate.spouseName = target.spouseName;

      // Cascade re-pointing across Loans, Installments, Payments, FollowUps, Deletion Requests, and Group heads
      await Promise.all([
        Loan.updateMany({ customerId: source._id }, { $set: loanSnapshotUpdate }),
        Installment.updateMany({ customerId: source._id }, { $set: { customerId: target._id } }),
        Payment.updateMany({ customerId: source._id }, { $set: { customerId: target._id } }),
        FollowUp.updateMany({ customerId: source._id }, { $set: loanSnapshotUpdate }),
        CollectionDeletionRequest.updateMany(
          { customerId: source._id },
          { $set: { customerId: target._id, customerName: target.name, customerPhone: target.phone || '' } }
        ),
        Group.updateMany({ headCustomerId: source._id }, { $set: { headCustomerId: target._id, headName: target.name, headPhone: target.phone || '' } })
      ]);

      // Re-sequence cycle numbers chronologically on target
      const activeGrp = await resequenceMergedCustomerLoans(target._id, target.activeGroupId);

      if (activeGrp) target.activeGroupId = activeGrp;
      await target.save();

      await Customer.findByIdAndDelete(source._id);

      const affectedGroupIds = Array.from(
        new Set(
          [source.activeGroupId, target.activeGroupId, activeGrp]
            .filter(Boolean)
            .map((gid: any) => String(gid))
        )
      );
      for (const gid of affectedGroupIds) {
        const activeCount = await Loan.countDocuments({
          groupId: gid,
          status: { $in: Array.from(ACTIVE_MERGE_GROUP_STATUSES) }
        });
        await Group.findByIdAndUpdate(gid, { totalMembers: activeCount });
      }
    });

    await invalidateDashboardCache(target.branchId);

    res.json({
      success: true,
      message: `Successfully merged customer ${source.name} (${source.customerId}) into ${target.name} (${target.customerId}). All loans consolidated.`,
      targetCustomer: target
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Auto-deduplicate all customers (Requires DELETE permission - deletes duplicate customer profiles)
router.post('/customers/auto-deduplicate', requirePagePermission('master-data', 'DELETE'), async (req: Request, res: Response) => {
  try {
    const targetDedupBranch = resolveScopedBranchId(req, req.body?.branchId, 'master-data');
    if (targetDedupBranch && !assertBranchActionPermission(req, res, 'master-data', 'DELETE', targetDedupBranch)) return;

    const allBranches = await getCachedActiveBranches();
    const branchesToRun = targetDedupBranch
      ? allBranches.filter((b: any) => String(b._id) === String(targetDedupBranch))
      : allBranches.filter((b: any) => hasMinPermission(getUserPagePermission(req.user, 'master-data', String(b._id)), 'DELETE'));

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
      await invalidateDashboardCache(bId);
    }

    res.json({
      success: true,
      message: `Deduplication complete. Consolidated ${mergedCount} duplicate profiles. Remapped ${remappedLoans} loans. Total unique customers: ${remainingTotal}.`,
      mergedCount,
      remappedLoans,
      remainingTotal
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ================= LOANS MASTER =================

router.get('/loans', async (req: Request, res: Response) => {
  try {
    const { search, groupId, routeDay, status, branchId, page = 1, limit = 50 } = req.query;
    const targetBranchId = resolveScopedBranchId(req, branchId, 'master-data');
    const baseQuery: any = {};

    if (groupId) baseQuery.groupId = groupId;
    if (status && status !== 'ALL') baseQuery.status = status;
    if (routeDay && routeDay !== 'ALL') baseQuery.collectionDay = routeDay;

    if (search) {
      const searchRegex = new RegExp(String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      const loanSearchRegex = buildLoanNumberSearchRegex(String(search));
      baseQuery.$or = [
        { loanNumber: loanSearchRegex },
        { customerName: searchRegex },
        { customerPhone: searchRegex },
        { area: searchRegex }
      ];
    }

    const p = Math.max(1, parseInt(String(page)) || 1);
    const l = limit === 'all' || limit === 'ALL' || limit === '0' ? 5000 : (parseInt(String(limit)) || 50);
    const skip = (p - 1) * l;
    const isConsolidated = !targetBranchId;

    const perBranch = await mapAcrossUserBranches(req, targetBranchId, 'master-data', async (branch) => {
      const query: any = { ...baseQuery };
      if (branch._id) query.branchId = branch._id;
      const total = await Loan.countDocuments(query);
      const loans = await Loan.find(query)
        .populate('customerId', 'customerId name phone area')
        .populate('groupId', 'name groupCode collectionDay area')
        .populate('branchId', 'name code')
        .sort({ createdAt: -1 })
        .skip(isConsolidated ? 0 : skip)
        .limit(isConsolidated ? skip + l : l)
        .lean();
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
    res.status(500).json({ success: false, message: error.message });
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
    const updatedLoan = await withTenant(located.tenant, async () => {
      const fields = [
        'loanNumber', 'principal', 'interestAmount', 'docCharges', 'savingsAmount',
        'totalPayable', 'outstandingTotal', 'totalPaid', 'tenureWeeks', 'status',
        'cycle', 'collectionDay', 'assignedStaffName', 'notes'
      ];

      for (const f of fields) {
        if (req.body[f] !== undefined) {
          loan[f] = req.body[f];
        }
      }
      if (req.body.disbursedDate) {
        loan.disbursedDate = parseExcelDate(req.body.disbursedDate);
      }

      // Sync assignedStaffId / assignedStaffName in either direction
      if (req.body.assignedStaffId !== undefined) {
        const { User } = await import('../models/User');
        const incomingStaffId = String(req.body.assignedStaffId || '').trim();
        if (incomingStaffId) {
          const st = await withTenant('PP', () => User.findById(incomingStaffId).select('_id name').lean());
          if (!st) {
            const err: any = new Error('Assigned collection staff member not found');
            err.statusCode = 404;
            throw err;
          }
          loan.assignedStaffId = st._id;
          if (req.body.assignedStaffName === undefined) {
            loan.assignedStaffName = st.name;
          }
        } else {
          loan.assignedStaffId = null;
          if (req.body.assignedStaffName === undefined) loan.assignedStaffName = '';
        }
      } else if (req.body.assignedStaffName !== undefined) {
        const trimmed = String(req.body.assignedStaffName || '').trim();
        if (trimmed) {
          const { User } = await import('../models/User');
          const st = await withTenant('PP', () => User.findOne({ name: trimmed }).select('_id').lean());
          if (st) loan.assignedStaffId = st._id;
        } else {
          loan.assignedStaffId = null;
        }
      }

      // Auto-recompute totalPayable / outstandingTotal if principal/interest/savings changed without explicit totalPayable
      if (
        req.body.totalPayable === undefined &&
        (req.body.principal !== undefined || req.body.interestAmount !== undefined || req.body.savingsAmount !== undefined)
      ) {
        loan.totalPayable = Number(loan.principal || 0) + Number(loan.interestAmount || 0) + Number(loan.savingsAmount || 0);
      }
      if (
        req.body.outstandingTotal === undefined &&
        (req.body.principal !== undefined || req.body.interestAmount !== undefined || req.body.savingsAmount !== undefined || req.body.totalPayable !== undefined || req.body.totalPaid !== undefined)
      ) {
        loan.outstandingTotal = Math.max(0, Number(loan.totalPayable || 0) - Number(loan.totalPaid || 0) - Number(loan.earlySettlementDiscount || 0));
      }

      if (req.body.status === 'CLOSED' || req.body.status === 'SETTLED') {
        loan.closedDate = loan.closedDate || new Date();
        if (req.body.outstandingTotal === undefined) {
          loan.outstandingPrincipal = 0;
          loan.outstandingInterest = 0;
          loan.outstandingTotal = 0;
        }
      } else if (req.body.status === 'ACTIVE' && loan.outstandingTotal > 0) {
        loan.closedDate = null;
      }

      await loan.save();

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
    await invalidateLedgerCache(updatedLoan.branchId, earlierLoanDate);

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

    let resolvedTenant: 'PP' | 'SECONDARY' | null = null;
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
          amount: alloc?.amount || p.amount,
          principalPortion: alloc?.principalPortion || 0,
          interestPortion: alloc?.interestPortion || 0,
          savingsPortion: alloc?.savingsPortion || 0,
          paymentMethod: p.paymentMethod || 'CASH',
          remarks: p.remarks || ''
        };
      });

      return {
        ...ins,
        paidDate: ins.paidDate || (matchedPayments.length > 0 ? matchedPayments[matchedPayments.length - 1].paymentDate : (ins.paidAmount > 0 ? ins.dueDate : null)),
        payments: matchedPayments
      };
    });

    res.json({
      success: true,
      loan,
      installments
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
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
      if (startDate) baseQuery.paymentDate.$gte = new Date(`${String(startDate)}T00:00:00.000Z`);
      if (endDate) baseQuery.paymentDate.$lte = new Date(`${String(endDate)}T23:59:59.999Z`);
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

      if (search) {
        const searchRegex = new RegExp(String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        const loanSearchRegex = buildLoanNumberSearchRegex(String(search));
        const branchFilter = branch._id ? { branchId: branch._id } : {};
        const [matchedCusts, matchedLoans, matchedGroups] = await Promise.all([
          Customer.find({ ...branchFilter, $or: [{ name: searchRegex }, { phone: searchRegex }] }).select('_id').lean(),
          Loan.find({ ...branchFilter, loanNumber: loanSearchRegex }).select('_id').lean(),
          Group.find({ ...branchFilter, name: searchRegex }).select('_id').lean()
        ]);

        query.$or = [
          { receiptNumber: searchRegex },
          { referenceNo: searchRegex },
          { remarks: searchRegex },
          { customerId: { $in: matchedCusts.map(c => c._id) } },
          { loanId: { $in: matchedLoans.map(ln => ln._id) } },
          { groupId: { $in: matchedGroups.map(g => g._id) } }
        ];
      }

      const total = await Payment.countDocuments(query);
      const payments = await Payment.find(query)
        .populate('branchId', 'name code')
        .populate('customerId', 'name phone customerId')
        .populate('groupId', 'name groupCode collectionDay dayOfWeek')
        .populate('loanId', 'loanNumber principal totalPayable')
        .populate('collectorId', 'name')
        .sort(sortObj)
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
        if (sortBy === 'receipt_asc') return String(a.receiptNumber || '').localeCompare(String(b.receiptNumber || ''));
        if (sortBy === 'receipt_desc') return String(b.receiptNumber || '').localeCompare(String(a.receiptNumber || ''));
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
    res.status(500).json({ success: false, message: error.message });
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
    const { receiptNumber, paymentDate, amount, paymentMethod, currentAccountId, remarks, referenceNo } = req.body;
    const targetMethod = paymentMethod || oldMethod;
    const nextCaId = currentAccountId !== undefined ? (currentAccountId ? String(currentAccountId) : '') : oldCaId;
    const nextRef = referenceNo !== undefined ? String(referenceNo) : String(payment.referenceNo || '');

    if (targetMethod === 'BANK_TRANSFER') {
      const brDoc: any = await withTenant('PP', () =>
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

      if (receiptNumber) {
        payment.receiptNumber = String(receiptNumber).trim().toUpperCase();
      }
      if (paymentDate) {
        payment.paymentDate = parseExcelDate(paymentDate);
      }
      if (amount !== undefined) {
        const newAmt = Number(amount);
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
            }
            await loan.save();

            if (!wasClosed && loan.status === 'CLOSED' && (Number(loan.savingsAmount) || 0) > 0) {
              loan.savingsReturned = true;
              loan.savingsReturnedDate = payment.paymentDate || new Date();
              loan.savingsReturnMethod = payment.paymentMethod || 'CASH';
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
                accountType: payment.paymentMethod === 'CASH' ? 'CASH' : 'BANK',
                paymentMethod: payment.paymentMethod || 'CASH',
                createdById: req.user?.id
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
                await withTenant('PP', () => Branch.findByIdAndUpdate(payment.branchId, { $inc: { cashBalance: rCash, bankBalance: rBank } }));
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
          await withTenant('PP', () =>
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
    await invalidateLedgerCache(updatedPayment.branchId, earlierPayDate);

    res.json({
      success: true,
      message: `Payment receipt ${updatedPayment.receiptNumber} successfully updated`,
      payment: updatedPayment
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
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

    await withTenant(located.tenant, async () => {
      await hardDeleteAndRevertPayment(payment);
      if (payment.groupId) {
        const groupLoans = await Loan.find({ groupId: payment.groupId }).select('status').lean();
        const hasLive = groupLoans.some((l: any) => [...ACTIVE_PORTFOLIO_STATUSES, 'BAD_DEBT'].includes(l.status));
        await Group.findByIdAndUpdate(payment.groupId, { status: hasLive ? 'LIVE' : 'CLOSED' });
      }
    });

    res.json({ success: true, message: 'Payment receipt deleted successfully' });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ================= CASHBOOK JOURNAL TRANSACTIONS MASTER =================

// Get paginated cashbook journal entries
router.get('/cash-transactions', async (req: Request, res: Response) => {
  try {
    const { search, type, accountType, relatedEntityType, branchId, startDate, endDate, page = 1, limit = 50, sortBy = 'date_desc' } = req.query;
    const targetBranchId = resolveScopedBranchId(req, branchId, 'master-data');
    const baseQuery: any = {};

    if (type && type !== 'ALL') baseQuery.type = type;
    if (accountType && accountType !== 'ALL') baseQuery.accountType = accountType;
    if (relatedEntityType && relatedEntityType !== 'ALL') baseQuery.relatedEntityType = relatedEntityType;

    if (startDate || endDate) {
      baseQuery.transactionDate = {};
      if (startDate) baseQuery.transactionDate.$gte = new Date(`${String(startDate)}T00:00:00.000Z`);
      if (endDate) baseQuery.transactionDate.$lte = new Date(`${String(endDate)}T23:59:59.999Z`);
    }

    if (search) {
      const searchRegex = new RegExp(String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      const loanSearchRegex = buildLoanNumberSearchRegex(String(search));
      baseQuery.$or = [
        { vNo: loanSearchRegex },
        { category: searchRegex },
        { description: loanSearchRegex },
        { relatedEntityType: searchRegex }
      ];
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
      const rawTransactions = await CashTransaction.find(query)
        .populate('branchId', 'name code')
        .populate('createdById', 'name username')
        .sort(sortObj)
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
        if (sortBy === 'vno_asc') return String(a.vNo || '').localeCompare(String(b.vNo || ''));
        if (sortBy === 'vno_desc') return String(b.vNo || '').localeCompare(String(a.vNo || ''));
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
    res.status(500).json({ success: false, message: error.message });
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
    const oldAmount = Number(tx.amount || 0);
    const oldType = String(tx.type || 'CREDIT').toUpperCase();
    const oldAccountType = String(tx.accountType || 'CASH').toUpperCase();
    const { vNo, transactionDate, type, accountType, category, description, amount } = req.body;
    const updatedTx = await withTenant(located.tenant, async () => {
      if (vNo !== undefined) tx.vNo = String(vNo).trim();
      if (transactionDate) tx.transactionDate = parseExcelDate(transactionDate);
      if (type) tx.type = type;
      if (accountType) tx.accountType = accountType;
      if (category) tx.category = String(category).trim().toUpperCase();
      if (description !== undefined) tx.description = description;
      if (amount !== undefined) {
        const numAmt = Number(amount);
        if (!Number.isFinite(numAmt) || numAmt < 0) {
          const err: any = new Error('Transaction amount must be a valid non-negative number');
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
        await withTenant('PP', () =>
          Branch.findByIdAndUpdate(tx.branchId, { $inc: { cashBalance: cashDelta, bankBalance: bankDelta } })
        );
      }

      return tx;
    });

    const earlierTxDate = oldTxDate && updatedTx.transactionDate
      ? (new Date(oldTxDate) < new Date(updatedTx.transactionDate) ? oldTxDate : updatedTx.transactionDate)
      : (updatedTx.transactionDate || oldTxDate);
    await invalidateLedgerCache(updatedTx.branchId, earlierTxDate);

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
      await withTenant('PP', () =>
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

    await invalidateLedgerCache(branchId, txDate);

    res.json({ success: true, message: 'Cashbook transaction deleted successfully' });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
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
          }
        }
        await loan.save();

        if (!wasClosed && loan.status === 'CLOSED' && (Number(loan.savingsAmount) || 0) > 0) {
          loan.savingsReturned = true;
          loan.savingsReturnedDate = inst.paidDate || inst.dueDate || new Date();
          loan.savingsReturnMethod = 'CASH';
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
            createdById: req.user?.id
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
            await withTenant('PP', () => Branch.findByIdAndUpdate(loan.branchId, { $inc: { cashBalance: rCash, bankBalance: rBank } }));
            await CashTransaction.deleteMany(refFilter);
          }
        }

        const groupLoans = await Loan.find({ groupId: loan.groupId }).select('status').lean();
        const hasLiveLoans = groupLoans.some((l: any) => ['ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD', 'BAD_DEBT'].includes(l.status));
        await Group.findByIdAndUpdate(loan.groupId, { status: hasLiveLoans ? 'LIVE' : 'CLOSED' });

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
            const txRes = await CashTransaction.updateMany(
              { relatedEntityId: p._id },
              { $set: { amount: p.amount, transactionDate: syncedDate } }
            );
            if (txRes.matchedCount === 0 && p.receiptNumber) {
              await CashTransaction.updateMany(
                { branchId: loan.branchId, vNo: p.receiptNumber, relatedEntityType: 'COLLECTION' },
                { $set: { amount: p.amount, transactionDate: syncedDate } }
              );
            }
          } else if (existingPayments.length > 1) {
            const latestP = existingPayments[0];
            latestP.paymentDate = inst.paidDate || inst.dueDate;
            await latestP.save();
          } else {
            const loanBranch = await withTenant('PP', () => Branch.findById(loan.branchId).lean());
            const bCode = loanBranch?.code || 'PP';
            let candidateRcpt = rcpt;
            if (await Payment.exists({ receiptNumber: candidateRcpt })) {
              candidateRcpt = await getNextReceiptNumber(bCode);
            }
            let attempts = 0;
            while (attempts < 5) {
              try {
                await Payment.create({
                  receiptNumber: candidateRcpt,
                  loanId: loan._id,
                  customerId: loan.customerId,
                  groupId: loan.groupId,
                  branchId: loan.branchId,
                  paymentDate: inst.paidDate || inst.dueDate,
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
              p.allocations = p.allocations.filter((a: any) =>
                String(a.installmentId) !== String(inst._id) && a.installmentNumber !== inst.installmentNumber
              );
              p.amount = p.allocations.reduce((s: number, a: any) => s + Number(a.amount || 0), 0);
              await p.save();
              await CashTransaction.updateMany({ relatedEntityId: p._id }, { $set: { amount: p.amount } });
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
              await withTenant('PP', () =>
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
    await invalidateLedgerCache(targetBranchId, earlierInstDate);

    res.json({ success: true, installment: updatedInst, message: 'Installment updated successfully' });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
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

    const { count, firstDate, isMonthly } = await withTenant(located.tenant, async () => {
      const installments = await Installment.find({ loanId: loan._id }).sort({ installmentNumber: 1 });
      if (installments.length === 0) {
        return { count: 0, firstDate: new Date(), isMonthly: false };
      }

      const anchorDate = new Date(installments[0].dueDate);
      const monthly = loan.repaymentFrequency === 'MONTHLY' || loan.collectionDay === 'MONTHLY';
      const effDay = loan.collectionDay || loan.groupId?.collectionDay || 'MONDAY';

      for (let i = 0; i < installments.length; i++) {
        let newDate: Date;
        if (monthly) {
          if (i === 0) {
            newDate = new Date(anchorDate);
          } else {
            // Re-anchor monthly sequence cleanly starting from anchorDate
            const baseStart = new Date(Date.UTC(anchorDate.getUTCFullYear(), anchorDate.getUTCMonth() - 1, 1, 12, 0, 0));
            newDate = calculateInstallmentDueDate(
              baseStart,
              i,
              'MONTHLY',
              effDay,
              loan.monthlyScheduleType || loan.groupId?.monthlyScheduleType || 'DATE_OF_MONTH',
              loan.monthlyDayOfMonth || loan.groupId?.monthlyDayOfMonth || anchorDate.getUTCDate(),
              loan.monthlyWeekOrdinal || loan.groupId?.monthlyWeekOrdinal,
              loan.monthlyWeekday || loan.groupId?.monthlyWeekday
            );
          }
        } else {
          newDate = new Date(anchorDate.getTime() + i * 7 * 86400 * 1000);
        }
        installments[i].dueDate = newDate;
        await installments[i].save();
      }
      return { count: installments.length, firstDate: anchorDate, isMonthly: monthly };
    });

    if (count === 0) {
      res.status(400).json({ success: false, message: 'No installments found for this loan' });
      return;
    }

    await invalidateLedgerCache(loan.branchId, firstDate);

    res.json({
      success: true,
      message: `Re-aligned all ${count} installment dates on a ${isMonthly ? 'monthly' : 'strict 7-day weekly'} schedule starting from ${firstDate.toLocaleDateString('en-GB')}`
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ================= GROUPS MASTER =================

router.get('/groups', async (req: Request, res: Response) => {
  try {
    const { search, collectionDay, branchId } = req.query;
    const targetBranchId = resolveScopedBranchId(req, branchId, 'master-data');
    const baseQuery: any = {};

    if (collectionDay && collectionDay !== 'ALL') baseQuery.collectionDay = collectionDay;

    if (search) {
      const searchRegex = new RegExp(String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      baseQuery.$or = [
        { name: searchRegex },
        { area: searchRegex }
      ];
      if (!isNaN(parseInt(String(search)))) {
        baseQuery.$or.push({ groupCode: parseInt(String(search)) });
      }
    }

    const perBranch = await mapAcrossUserBranches(req, targetBranchId, 'master-data', async (branch) => {
      const query: any = { ...baseQuery };
      if (branch._id) query.branchId = branch._id;
      const groups = await Group.find(query).populate('staffId', 'name username').populate('branchId', 'name code').sort({ groupCode: 1 }).lean();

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

    const enhanced = perBranch
      .flat()
      .sort((a: any, b: any) => (Number(a.groupCode || 0) - Number(b.groupCode || 0)) || String(a.name || '').localeCompare(String(b.name || '')));

    res.json({ success: true, groups: enhanced });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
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

    const updatedGroup = await withTenant(located.tenant, async () => {
      const { name, groupCode, collectionDay, area, staffName, collectorName, assignedStaffName, headName, headPhone, status, notes } = req.body;
      if (name) group.name = name;
      if (groupCode !== undefined) group.groupCode = Number(groupCode);
      if (collectionDay) group.collectionDay = collectionDay;
      if (area !== undefined) group.area = area;
      if (staffName !== undefined) group.staffName = staffName;
      if (collectorName !== undefined) {
        group.staffName = collectorName;
        group.collectorName = collectorName;
      }
      if (assignedStaffName !== undefined) {
        group.staffName = assignedStaffName;
        group.assignedStaffName = assignedStaffName;
      }
      if (headName !== undefined) group.headName = headName;
      if (headPhone !== undefined) group.headPhone = headPhone;
      if (status) group.status = status;
      if (notes !== undefined) group.notes = notes;

      await group.save();

      if (collectionDay) {
        await Loan.updateMany({ groupId: group._id }, { $set: { collectionDay } });
      }
      return group;
    });
    await invalidateDashboardCache(group.branchId);

    res.json({ success: true, group: updatedGroup, message: 'Group updated successfully' });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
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
    await withTenant('PP', () =>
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

    await invalidateLedgerCache(loan.branchId, minAffectedDate);
    invalidateDashboardCache(loan.branchId);

    res.json({
      success: true,
      message: `Loan ${loan.loanNumber} and all associated installments/receipts deleted successfully`
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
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
      await invalidateLedgerCache(group.branchId, result.minAffectedDate);
    }
    invalidateDashboardCache(group.branchId);

    res.json({
      success: true,
      message: result.deletedLoans > 0
        ? `Group "${group.name}" (#${group.groupCode}) and ${result.deletedLoans} linked loan(s) deleted successfully`
        : `Group "${group.name}" (#${group.groupCode}) deleted successfully`
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
