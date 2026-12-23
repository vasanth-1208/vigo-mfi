import { Request, Response } from 'express';
import { Customer } from '../models/Customer';
import { Loan } from '../models/Loan';
import { Installment } from '../models/Installment';
import { Payment } from '../models/Payment';
import { FollowUp } from '../models/FollowUp';
import { CollectionDeletionRequest } from '../models/CollectionDeletionRequest';
import { Group } from '../models/Group';
import { withTenant } from '../config/tenantContext';
import { assertBranchActionPermission } from '../middleware/roles';
import { PageKey } from '../utils/permissions';
import { findTenantForId } from '../utils/branchScope';
import { invalidateDashboardCache } from '../routes/dashboardRoutes';
import { recordDbAuditLog } from '../utils/auditLogger';

export const CUSTOMER_MERGE_FIELDS = [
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

export const ACTIVE_MERGE_GROUP_STATUSES = new Set(['ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD', 'BAD_DEBT']);

export async function resequenceMergedCustomerLoans(customerId: any, fallbackGroupId: any) {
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

/**
 * Consolidates a duplicate (source) customer profile into a primary (target) customer profile,
 * repointing all loans, installments, payments, follow-ups, deletion requests, and group heads.
 */
export async function executeCustomerMerge(
  req: Request,
  res: Response,
  permPageKey: PageKey
): Promise<void> {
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
    if (
      locatedSource.tenant !== locatedTarget.tenant ||
      String(locatedSource.doc.branchId) !== String(locatedTarget.doc.branchId)
    ) {
      res.status(400).json({ success: false, message: 'Cannot merge customers across different branches' });
      return;
    }

    const source: any = locatedSource.doc;
    const target: any = locatedTarget.doc;
    if (
      !assertBranchActionPermission(req, res, permPageKey, 'EDIT', source.branchId) ||
      !assertBranchActionPermission(req, res, permPageKey, 'EDIT', target.branchId)
    ) {
      return;
    }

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

      await Promise.all([
        Loan.updateMany({ customerId: source._id }, { $set: loanSnapshotUpdate }),
        Installment.updateMany({ customerId: source._id }, { $set: { customerId: target._id } }),
        Payment.updateMany({ customerId: source._id }, { $set: { customerId: target._id } }),
        FollowUp.updateMany({ customerId: source._id }, { $set: loanSnapshotUpdate }),
        CollectionDeletionRequest.updateMany(
          { customerId: source._id },
          { $set: { customerId: target._id, customerName: target.name, customerPhone: target.phone || '' } }
        ),
        Group.updateMany(
          { headCustomerId: source._id },
          { $set: { headCustomerId: target._id, headName: target.name, headPhone: target.phone || '' } }
        )
      ]);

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

    await invalidateDashboardCache(target.branchId, undefined, { slices: ['portfolio'] });

    if (permPageKey === 'master-data') {
      await recordDbAuditLog({
        branchId: target.branchId,
        logCategory: 'MASTER_DB',
        actionType: 'MASTER_CUSTOMERS_MERGED',
        entityType: 'CUSTOMER',
        recordId: target._id,
        entityLabel: `${source.customerId || source.name} → ${target.customerId || target.name}`,
        req,
        customerId: target._id,
        customerName: target.name,
        customerCode: target.customerId || '',
        customerPhone: target.phone || '',
        fieldChanges: [
          {
            field: 'sourceCustomer',
            label: 'Merged Customer',
            from: `${source.name} (${source.customerId || 'ID'})`,
            to: `Merged into ${target.name} (${target.customerId || 'ID'})`
          }
        ],
        changesSummary: `Merged duplicate customer ${source.name} (${source.customerId}) into ${target.name} (${target.customerId})`
      });
    }

    res.json({
      success: true,
      message: `Successfully merged customer ${source.name} (${source.customerId}) into ${target.name} (${target.customerId}). All loans consolidated.`,
      targetCustomer: target
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
}
