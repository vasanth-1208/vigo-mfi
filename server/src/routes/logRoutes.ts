import { Router, Request, Response } from 'express';
import { authenticate } from '../middleware/auth';
import {
  assertBranchActionPermission,
  enforceBranchScope,
  requirePagePermission
} from '../middleware/roles';
import { AuditLog } from '../models/AuditLog';
import { CollectionDeletionRequest } from '../models/CollectionDeletionRequest';
import { withTenant } from '../config/tenantContext';
import { findTenantForId, mapAcrossUserBranches, resolveScopedBranchId } from '../utils/branchScope';
import { buildLoanNumberSearchRegex } from '../utils/loanNumberSearch';

const router = Router();

router.use(authenticate);
router.use(enforceBranchScope);

// View Audit Logs (Manager, Branch Admin, Main Admin — never editable by anyone)
router.get('/', requirePagePermission('logs', 'VIEW'), async (req: Request, res: Response) => {
  try {
    const targetBranchId = resolveScopedBranchId(req, req.query.branchId, 'logs');
    const search = String(req.query.search || '').trim();
    const limit = Math.min(300, Math.max(20, parseInt(String(req.query.limit || '150'), 10) || 150));

    const branchLists = await mapAcrossUserBranches(req, targetBranchId, 'logs', async (branch) => {
      const query: any = {};
      if (branch._id) query.branchId = branch._id;
      if (search) {
        const regex = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        const loanSearchRegex = buildLoanNumberSearchRegex(search);
        query.$or = [
          { receiptNumber: regex },
          { loanNumber: loanSearchRegex },
          { customerName: regex },
          { customerCode: regex },
          { customerPhone: regex },
          { collectorName: regex },
          { requestedByName: regex },
          { approvedByName: regex },
          { groupName: regex },
          { reason: regex }
        ];
      }
      return AuditLog.find(query).sort({ createdAt: -1 }).limit(limit).lean();
    });

    const logs = branchLists
      .flat()
      .sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, limit);

    res.json({ success: true, logs });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Delete Audit Log entry — STRICTLY MAIN ADMIN ONLY (also deletes linked CollectionDeletionRequest)
router.delete('/:id', requirePagePermission('logs', 'DELETE'), async (req: Request, res: Response) => {
  try {
    const userRole = req.user?.role;
    if (userRole !== 'MAIN_ADMIN') {
      res.status(403).json({
        success: false,
        message: 'Only Main Admin can delete audit log entries and collection deletion queue history.'
      });
      return;
    }

    const located = await findTenantForId<any>(async () => AuditLog.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Audit log entry not found' });
      return;
    }

    const logDoc: any = located.doc;
    if (!assertBranchActionPermission(req, res, 'logs', 'DELETE', logDoc.branchId)) return;

    await withTenant(located.tenant, async () => {
      await AuditLog.deleteOne({ _id: logDoc._id });

      if (logDoc.deletionRequestId) {
        await CollectionDeletionRequest.deleteOne({ _id: logDoc.deletionRequestId });
      }
      if (logDoc.receiptNumber) {
        const fallbackQuery: any = {
          receiptNumber: logDoc.receiptNumber,
          status: { $in: ['APPROVED', 'REJECTED'] }
        };
        if (logDoc.loanId) {
          fallbackQuery.loanId = logDoc.loanId;
        }
        await CollectionDeletionRequest.deleteMany(fallbackQuery);
      }
    });

    res.json({ success: true, message: 'Audit log entry and linked deletion request removed permanently' });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
