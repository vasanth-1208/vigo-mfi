import { Router, Request, Response } from 'express';
import { authenticate } from '../middleware/auth';
import {
  assertBranchActionPermission,
  enforceBranchScope,
  requirePagePermission
} from '../middleware/roles';
import { AuditLog } from '../models/AuditLog';
import { AuthSecurityLog } from '../models/AuthSecurityLog';
import { DeletedRecord } from '../models/DeletedRecord';
import { CollectionDeletionRequest } from '../models/CollectionDeletionRequest';
import { hasDedicatedConnection, withPrimary, withTenant } from '../config/tenantContext';
import { findTenantForId, mapAcrossUserBranches, resolveScopedBranchId } from '../utils/branchScope';
import { buildCustomerIdSearchRegex, buildLoanNumberSearchRegex } from '../utils/loanNumberSearch';
import { archiveDeletedRecord } from '../utils/auditLogger';

const router = Router();

router.use(authenticate);
router.use(enforceBranchScope);

// View 7-day Auth & Security Audit Trail (Strictly MAIN_ADMIN only)
router.get('/security', async (req: Request, res: Response) => {
  try {
    if (req.user?.role !== 'MAIN_ADMIN') {
      res.status(403).json({ success: false, message: 'Forbidden: Only Main Admin can view security audit logs' });
      return;
    }
    const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
    const limit = Math.min(200, Math.max(10, parseInt(String(req.query.limit || '50'), 10) || 50));
    const skip = (page - 1) * limit;
    const eventType = String(req.query.eventType || '').trim().toUpperCase();
    const userId = String(req.query.userId || '').trim();
    const search = String(req.query.search || '').trim();

    const query: any = {};
    if (eventType && eventType !== 'ALL') {
      query.eventType = eventType;
    }
    if (userId) {
      query.targetUserId = userId;
    }
    if (search) {
      const regex = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      query.$or = [
        { targetUsername: regex },
        { targetName: regex },
        { actorUsername: regex },
        { actorName: regex },
        { ipAddress: regex },
        { deviceModel: regex },
        { details: regex },
        { eventType: regex }
      ];
    }

    const [total, logs] = await withPrimary(() =>
      Promise.all([
        AuthSecurityLog.countDocuments(query),
        AuthSecurityLog.find(query)
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(limit)
          .lean()
      ])
    );

    res.json({
      success: true,
      logs,
      pagination: {
        page,
        limit,
        total,
        pages: Math.max(1, Math.ceil(total / limit))
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// View Audit Logs (Manager, Branch Admin, Main Admin — never editable by anyone)
router.get('/', requirePagePermission('logs', 'VIEW'), async (req: Request, res: Response) => {
  try {
    const targetBranchId = resolveScopedBranchId(req, req.query.branchId, 'logs');
    const search = String(req.query.search || '').trim();
    const category = String(req.query.category || 'REVERSAL').trim().toUpperCase();
    const subType = String(req.query.subType || 'ALL').trim().toUpperCase();
    const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
    const limit = Math.min(300, Math.max(10, parseInt(String(req.query.limit || '50'), 10) || 50));
    const skip = (page - 1) * limit;
    const isConsolidated = !targetBranchId;

    const branchLists = await mapAcrossUserBranches(req, targetBranchId, 'logs', async (branch) => {
      const andConditions: any[] = [];
      if (branch._id) andConditions.push({ branchId: branch._id });

      if (category === 'DB_LOGS') {
        andConditions.push({ logCategory: 'MASTER_DB' });
        if (subType === 'EDITS') {
          andConditions.push({ actionType: { $regex: /_(EDITED|MERGED|DEDUPLICATED|REALIGNED)$/i } });
        } else if (subType === 'DELETES') {
          andConditions.push({ actionType: { $regex: /_DELETED$/i } });
        }
      } else if (category === 'MASTER_DB') {
        andConditions.push({ logCategory: 'MASTER_DB' });
      } else {
        // Default REVERSAL view: strictly exclude MASTER_DB / LEDGER DB logs
        andConditions.push({ $or: [{ logCategory: 'REVERSAL' }, { logCategory: { $exists: false } }] });
      }

      if (search) {
        const regex = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        const loanSearchRegex = buildLoanNumberSearchRegex(search);
        const custIdSearchRegex = buildCustomerIdSearchRegex(search);
        andConditions.push({
          $or: [
            { receiptNumber: regex },
            { loanNumber: loanSearchRegex },
            { entityLabel: regex },
            { entityLabel: custIdSearchRegex },
            { entityType: regex },
            { actionType: regex },
            { changesSummary: regex },
            { customerName: regex },
            { customerCode: custIdSearchRegex },
            { customerPhone: regex },
            { collectorName: regex },
            { requestedByName: regex },
            { approvedByName: regex },
            { groupName: regex },
            { reason: regex }
          ]
        });
      }

      const query: any = andConditions.length > 1 ? { $and: andConditions } : (andConditions[0] || {});
      const [total, logs] = await Promise.all([
        AuditLog.countDocuments(query),
        AuditLog.find(query)
          .sort({ createdAt: -1 })
          .skip(isConsolidated ? 0 : skip)
          .limit(isConsolidated ? skip + limit : limit)
          .lean()
      ]);
      return { total, logs };
    });

    const total = branchLists.reduce((sum, b) => sum + b.total, 0);
    let logs = branchLists
      .flatMap((b) => b.logs)
      .sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    if (branchLists.length > 1) {
      logs = logs.slice(skip, skip + limit);
    } else {
      logs = logs.slice(0, limit);
    }

    res.json({
      success: true,
      logs,
      pagination: {
        page,
        limit,
        total,
        pages: Math.max(1, Math.ceil(total / limit))
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Permanent Deleted Records Archive (all pages)
router.get('/deleted-records', requirePagePermission('logs', 'VIEW'), async (req: Request, res: Response) => {
  try {
    const targetBranchId = resolveScopedBranchId(req, req.query.branchId, 'logs');
    const search = String(req.query.search || '').trim();
    const sourcePage = String(req.query.sourcePage || 'ALL').trim();
    const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
    const limit = Math.min(200, Math.max(10, parseInt(String(req.query.limit || '50'), 10) || 50));
    const skip = (page - 1) * limit;
    const isMainAdmin = req.user?.role === 'MAIN_ADMIN';
    let includeGlobalNullForMainAdmin = isMainAdmin;

    const branchLists = await mapAcrossUserBranches(req, targetBranchId, 'logs', async (branch) => {
      const canClaimPrimaryGlobal =
        includeGlobalNullForMainAdmin && (!branch._id || !hasDedicatedConnection(String(branch._id)));
      if (canClaimPrimaryGlobal) {
        includeGlobalNullForMainAdmin = false;
      }
      const andConditions: any[] = [];
      if (branch._id) {
        if (canClaimPrimaryGlobal) {
          andConditions.push({ $or: [{ branchId: branch._id }, { branchId: null }] });
        } else {
          andConditions.push({ branchId: branch._id });
        }
      }
      if (sourcePage && sourcePage !== 'ALL') {
        andConditions.push({ sourcePage });
      }
      if (search) {
        const regex = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        const loanSearchRegex = buildLoanNumberSearchRegex(search);
        andConditions.push({
          $or: [
            { recordLabel: regex },
            { recordLabel: loanSearchRegex },
            { sourcePage: regex },
            { entityType: regex },
            { deletedByName: regex },
            { reason: regex },
            { summaryLines: regex }
          ]
        });
      }
      const query = andConditions.length > 1 ? { $and: andConditions } : andConditions[0];
      const [totalCount, rows] = await Promise.all([
        DeletedRecord.countDocuments(query),
        DeletedRecord.find(query).sort({ deletedAt: -1 }).limit(skip + limit).lean()
      ]);
      return { totalCount, rows };
    });

    const dedupMap = new Map<string, any>();
    for (const row of branchLists.flatMap((b) => b.rows)) {
      const key = String(row._id);
      if (!dedupMap.has(key)) dedupMap.set(key, row);
    }
    const merged = Array.from(dedupMap.values()).sort(
      (a: any, b: any) => new Date(b.deletedAt).getTime() - new Date(a.deletedAt).getTime()
    );
    const total = branchLists.reduce((sum, b) => sum + b.totalCount, 0);
    const records = merged.slice(skip, skip + limit);

    res.json({
      success: true,
      records,
      pagination: {
        page,
        limit,
        total,
        pages: Math.max(1, Math.ceil(total / limit))
      }
    });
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

    await archiveDeletedRecord({
      tenant: located.tenant,
      branchId: logDoc.branchId,
      sourcePage: 'Logs',
      entityType: 'AUDIT_LOG',
      originalId: logDoc._id,
      recordLabel: logDoc.entityLabel || logDoc.receiptNumber || logDoc.actionType || 'Audit Log',
      req,
      amount: Number(logDoc.amount || 0),
      reason: logDoc.reason || logDoc.changesSummary || '',
      summaryLines: [
        `Action: ${logDoc.actionType}`,
        logDoc.customerName ? `Customer: ${logDoc.customerName}` : '',
        logDoc.changesSummary || ''
      ],
      snapshot: logDoc
    });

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
