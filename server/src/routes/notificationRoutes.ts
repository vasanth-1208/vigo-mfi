import { Router, Request, Response } from 'express';
import mongoose from 'mongoose';
import { authenticate } from '../middleware/auth';
import { getSecondaryConnection, withTenant } from '../config/tenantContext';
import { Notification } from '../models/Notification';
import { BranchTransfer } from '../models/BranchTransfer';
import { Branch } from '../models/Branch';
import { extractBranchIdString, getUserPagePermission, hasMinPermission } from '../utils/permissions';

const router = Router();

router.use(authenticate);

router.param('id', (_req: Request, res: Response, next, idVal) => {
  const s = String(idVal || '');
  if (!s.startsWith('live-trf-') && !mongoose.Types.ObjectId.isValid(s)) {
    res.status(400).json({ success: false, message: 'Invalid notification ID format' });
    return;
  }
  next();
});

function buildNotificationFilter(user: any) {
  const userId = new mongoose.Types.ObjectId(String(user.id || user._id));
  const userBranchStr = extractBranchIdString(user.branchId);
  const userBranchObjId =
    userBranchStr && mongoose.Types.ObjectId.isValid(userBranchStr)
      ? new mongoose.Types.ObjectId(userBranchStr)
      : null;

  const roleMatch: any = {
    recipientUserId: null,
    recipientRoles: user.role
  };

  if (user.role !== 'MAIN_ADMIN') {
    roleMatch.$or = userBranchObjId
      ? [{ recipientBranchId: null }, { recipientBranchId: userBranchObjId }]
      : [{ recipientBranchId: null }];
  }

  const now = new Date();
  return {
    dismissedBy: { $ne: userId },
    $and: [
      { $or: [{ recipientUserId: userId }, roleMatch] },
      {
        $or: [
          { scheduledFor: null },
          { scheduledFor: { $exists: false } },
          { scheduledFor: { $lte: now } }
        ]
      }
    ]
  };
}

// List notifications for the logged-in user (plus live pending incoming transfer alerts)
router.get('/', async (req: Request, res: Response) => {
  try {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    const user = req.user!;
    const userIdStr = String(user.id || user._id);
    const limit = Math.min(200, Math.max(10, parseInt(String(req.query.limit || '50'), 10) || 50));

    const filter = buildNotificationFilter(user);

    const [storedDocs, totalStoredUnread, branches] = await Promise.all([
      withTenant('PP', () =>
        Notification.aggregate([
          { $match: filter },
          {
            $addFields: {
              effectiveSortAt: {
                $cond: [
                  { $and: [{ $ne: ['$scheduledFor', null] }, { $gt: ['$scheduledFor', '$createdAt'] }] },
                  '$scheduledFor',
                  '$createdAt'
                ]
              }
            }
          },
          { $sort: { effectiveSortAt: -1, _id: -1 } },
          { $limit: limit }
        ])
      ),
      withTenant('PP', () =>
        Notification.countDocuments({ ...filter, readBy: { $ne: new mongoose.Types.ObjectId(userIdStr) } })
      ),
      withTenant('PP', () => Branch.find({}).select('_id name code').lean())
    ]);

    const branchMap = new Map<string, any>(branches.map((b: any) => [String(b._id), b]));

    const formatted = storedDocs
      .map((n: any) => {
        const isRead = Array.isArray(n.readBy)
          ? n.readBy.some((id: any) => String(id) === userIdStr)
          : false;
        const targetBranch = n.recipientBranchId ? branchMap.get(String(n.recipientBranchId)) : null;
        const effectiveCreatedAt =
          n.scheduledFor && new Date(n.scheduledFor).getTime() > new Date(n.createdAt).getTime()
            ? n.scheduledFor
            : n.createdAt;
        return {
          ...n,
          createdAt: effectiveCreatedAt,
          id: String(n._id),
          isRead,
          recipientBranchName: targetBranch?.name || '',
          recipientBranchCode: targetBranch?.code || '',
          isLivePendingTransfer: false
        };
      })
      .sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, limit);

    // Ensure pending incoming branch transfers always surface across all permitted branches
    const allowedTransferBranchIds = branches
      .filter((b: any) => user.role === 'MAIN_ADMIN' || hasMinPermission(getUserPagePermission(user, 'transfers', String(b._id)), 'VIEW'))
      .map((b: any) => b._id);

    let livePendingAddedCount = 0;

    if (allowedTransferBranchIds.length > 0) {
      const pendingFilter: any = {
        status: 'PENDING',
        direction: { $ne: 'OUTGOING' },
        destinationBranchId: { $in: allowedTransferBranchIds }
      };

      const [plPending, mdPending] = await Promise.all([
        withTenant('PP', () => BranchTransfer.find(pendingFilter).sort({ sentDate: -1 }).lean()).catch(() => []),
        getSecondaryConnection()
          ? withTenant('SECONDARY', () => BranchTransfer.find(pendingFilter).sort({ sentDate: -1 }).lean()).catch(() => [])
          : Promise.resolve([])
      ]);

      const storedTransferEntityIds = new Set(
        formatted
          .filter((n: any) => n.type === 'TRANSFER_INITIATED' && n.relatedEntityId)
          .map((n: any) => String(n.relatedEntityId))
      );

      const seenTransferKeys = new Set<string>();
      const liveTransfers: any[] = [];

      for (const trf of [...plPending, ...mdPending]) {
        const idStr = String(trf._id);
        const pairedStr = trf.pairedTransferId ? String(trf.pairedTransferId) : '';
        if (storedTransferEntityIds.has(idStr) || (pairedStr && storedTransferEntityIds.has(pairedStr))) {
          continue;
        }
        const dedupKey = trf.transferNumber || idStr;
        if (seenTransferKeys.has(idStr) || (pairedStr && seenTransferKeys.has(pairedStr)) || seenTransferKeys.has(dedupKey)) {
          continue;
        }
        seenTransferKeys.add(idStr);
        if (pairedStr) seenTransferKeys.add(pairedStr);
        seenTransferKeys.add(dedupKey);

        const srcB = branchMap.get(String(trf.sourceBranchId));
        const dstB = branchMap.get(String(trf.destinationBranchId));
        livePendingAddedCount++;
        liveTransfers.push({
          _id: `live-trf-${idStr}`,
          id: `live-trf-${idStr}`,
          type: 'TRANSFER_INITIATED',
          title: `Incoming Transfer Pending Receipt (${trf.transferNumber})`,
          message: `₹${Number(trf.amount || 0).toLocaleString('en-IN')} (${trf.accountType || 'CASH'}) sent from ${srcB?.name || 'Sender'} to ${dstB?.name || 'Receiver'}. Open Branch Transfers and mark received to credit balance.`,
          link: '/transfers',
          relatedEntityId: idStr,
          actorName: srcB?.name || 'Branch',
          actorBranchName: dstB?.name || '',
          recipientBranchName: dstB?.name || '',
          recipientBranchCode: dstB?.code || '',
          isRead: false,
          isLivePendingTransfer: true,
          createdAt: trf.sentDate || trf.transferDate || trf.createdAt
        } as any);
      }

      formatted.unshift(...liveTransfers);
    }

    const unreadCount = totalStoredUnread + livePendingAddedCount;
    res.json({ success: true, notifications: formatted.slice(0, limit), unreadCount });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Mark single notification read
router.patch('/:id/read', async (req: Request, res: Response) => {
  try {
    const id = req.params.id;
    if (id.startsWith('live-trf-')) {
      res.json({ success: true });
      return;
    }
    const userId = new mongoose.Types.ObjectId(String(req.user!.id || req.user!._id));
    await withTenant('PP', () =>
      Notification.findByIdAndUpdate(id, { $addToSet: { readBy: userId } })
    );
    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Mark all visible notifications read for current user
router.post('/mark-all-read', async (req: Request, res: Response) => {
  try {
    const userId = new mongoose.Types.ObjectId(String(req.user!.id || req.user!._id));
    const filter = buildNotificationFilter(req.user!);
    await withTenant('PP', () =>
      Notification.updateMany(filter, { $addToSet: { readBy: userId } })
    );
    res.json({ success: true, message: 'All notifications marked as read' });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Permanently delete ALL notifications for ALL users — STRICTLY MAIN ADMIN ONLY
router.delete('/all', async (req: Request, res: Response) => {
  try {
    if (req.user?.role !== 'MAIN_ADMIN') {
      res.status(403).json({
        success: false,
        message: 'Only Main Admin can permanently delete notifications for all users.'
      });
      return;
    }

    const result = await withTenant('PP', () => Notification.deleteMany({}));
    res.json({
      success: true,
      deletedCount: result.deletedCount || 0,
      message: 'All stored notifications deleted permanently for all users.'
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Permanently delete a notification (and its paired recipients) for ALL users — STRICTLY MAIN ADMIN ONLY
router.delete('/:id/all', async (req: Request, res: Response) => {
  try {
    if (req.user?.role !== 'MAIN_ADMIN') {
      res.status(403).json({
        success: false,
        message: 'Only Main Admin can delete notifications for all users.'
      });
      return;
    }

    const id = req.params.id;
    if (id.startsWith('live-trf-')) {
      res.status(400).json({
        success: false,
        message: 'Live pending transfer alerts clear automatically once received.'
      });
      return;
    }

    await withTenant('PP', async () => {
      const doc: any = await Notification.findById(id).lean();
      if (!doc) return;
      if (doc.type === 'FOLLOW_UP_ACTION' && doc.relatedEntityId) {
        await Notification.deleteMany({
          type: 'FOLLOW_UP_ACTION',
          relatedEntityId: doc.relatedEntityId,
          title: doc.title,
          scheduledFor: doc.scheduledFor ?? null
        });
      } else {
        await Notification.deleteOne({ _id: doc._id });
      }
    });

    res.json({ success: true, message: 'Notification deleted permanently for all users.' });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Dismiss / clear notification for current user
router.delete('/:id', async (req: Request, res: Response) => {
  try {
    const id = req.params.id;
    if (id.startsWith('live-trf-')) {
      res.json({ success: true });
      return;
    }
    const userId = new mongoose.Types.ObjectId(String(req.user!.id || req.user!._id));
    await withTenant('PP', () =>
      Notification.findByIdAndUpdate(id, { $addToSet: { dismissedBy: userId, readBy: userId } })
    );
    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
