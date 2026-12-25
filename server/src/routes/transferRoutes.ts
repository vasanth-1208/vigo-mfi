import { Router, Request, Response } from 'express';
import mongoose from 'mongoose';
import { BranchTransfer } from '../models/BranchTransfer';
import { Branch } from '../models/Branch';
import { User } from '../models/User';
import { CashTransaction } from '../models/CashTransaction';
import { Counter } from '../models/Counter';
import { recordBranchTransferSideEntry } from '../services/cashbookService';
import { invalidateLedgerCache } from './cashbookRoutes';
import { invalidateDashboardCache } from './dashboardRoutes';
import { createNotification } from '../services/notificationService';
import { getSecondaryConnection, isSecondaryBranch, withTenant } from '../config/tenantContext';
import { authenticate } from '../middleware/auth';
import { findTenantForId, resolveScopedBranchId } from '../utils/branchScope';
import {
  assertBranchActionPermission,
  enforceBranchScope,
  requirePagePermission
} from '../middleware/roles';
import { getUserPagePermission, hasMinPermission } from '../utils/permissions';
import { getIstTodayNoonUtc } from '../utils/dateUtils';
import { archiveDeletedRecord, formatAuditFieldValue } from '../utils/auditLogger';

const router = Router();

router.use(authenticate);
router.use(enforceBranchScope);
router.use(requirePagePermission('transfers', 'VIEW'));

router.param('id', (_req: Request, res: Response, next, idVal) => {
  if (!mongoose.Types.ObjectId.isValid(String(idVal))) {
    res.status(400).json({ success: false, message: 'Invalid transfer ID format' });
    return;
  }
  next();
});

async function getNextBranchTransferNumber(branchCode: string): Promise<string> {
  const bCode = (branchCode || 'PP').trim().toUpperCase();
  const tenantKey = isSecondaryBranch(bCode) ? 'SECONDARY' : 'PP';
  const counterId = `branchTransfer_${bCode}`;
  return withTenant(tenantKey, async () => {
    const existing = await Counter.findById(counterId);
    if (!existing) {
      const prefixRegex = new RegExp(`^(?:VIGO|ATH)-${bCode}-TRF-\\d+$`);
      const latest = await BranchTransfer.findOne({ transferNumber: prefixRegex })
        .sort({ transferNumber: -1 })
        .select('transferNumber')
        .lean();
      const match = latest?.transferNumber?.match(/\d+$/);
      const branchSpecificCount = await BranchTransfer.countDocuments({ transferNumber: prefixRegex });
      const maxSeq = Math.max(match ? parseInt(match[0], 10) : 0, branchSpecificCount);
      await Counter.updateOne(
        { _id: counterId },
        { $setOnInsert: { seq: maxSeq } },
        { upsert: true }
      );
    }
    const counter = await Counter.findByIdAndUpdate(
      counterId,
      { $inc: { seq: 1 } },
      { upsert: true, new: true }
    );
    return `VIGO-${bCode}-TRF-${String(counter.seq).padStart(5, '0')}`;
  });
}

function applyTransferMaps(rawList: any[], branches: any[], users: any[]): any[] {
  if (!rawList || rawList.length === 0) return [];
  const branchMap = new Map<string, any>(branches.map((b: any) => [String(b._id), b]));
  const userMap = new Map<string, any>(users.map((u: any) => [String(u._id), u]));

  return rawList.map((doc: any) => {
    const plain = typeof doc?.toObject === 'function' ? doc.toObject() : { ...doc };
    const srcId = String((plain.sourceBranchId as any)?._id || plain.sourceBranchId || '');
    const dstId = String((plain.destinationBranchId as any)?._id || plain.destinationBranchId || '');
    const createdId = String((plain.createdById as any)?._id || plain.createdById || '');
    const receivedId = String((plain.receivedById as any)?._id || plain.receivedById || '');
    if (srcId && branchMap.has(srcId)) plain.sourceBranchId = branchMap.get(srcId);
    if (dstId && branchMap.has(dstId)) plain.destinationBranchId = branchMap.get(dstId);
    if (createdId && userMap.has(createdId)) plain.createdById = userMap.get(createdId);
    if (receivedId && userMap.has(receivedId)) plain.receivedById = userMap.get(receivedId);
    return plain;
  });
}

async function decorateTransfers(rawList: any[]): Promise<any[]> {
  if (!rawList || rawList.length === 0) return [];
  const [branches, users] = await Promise.all([
    withTenant('PP', () => Branch.find({}).select('_id name code').lean()),
    withTenant('PP', () => User.find({}).select('_id name username').lean())
  ]);
  return applyTransferMaps(rawList, branches, users);
}

async function resolvePairedTransferPair(id: string): Promise<{
  primary: { tenant: 'PP' | 'SECONDARY'; doc: any };
  counterpart: { tenant: 'PP' | 'SECONDARY'; doc: any } | null;
} | null> {
  const located = await findTenantForId(() => BranchTransfer.findById(id));
  if (!located || !located.doc) return null;

  const locatedDoc: any = located.doc;
  let counterpart: { tenant: 'PP' | 'SECONDARY'; doc: any } | null = null;
  if (locatedDoc.pairedTransferId) {
    const otherTenant: 'PP' | 'SECONDARY' = located.tenant === 'PP' ? 'SECONDARY' : 'PP';
    const otherDoc = await withTenant(otherTenant, () =>
      BranchTransfer.findById(locatedDoc.pairedTransferId)
    ).catch(() => null);
    if (otherDoc) {
      counterpart = { tenant: otherTenant, doc: otherDoc };
    } else {
      const sameTenantDoc = await withTenant(located.tenant, () =>
        BranchTransfer.findById(locatedDoc.pairedTransferId)
      ).catch(() => null);
      if (sameTenantDoc) {
        counterpart = { tenant: located.tenant, doc: sameTenantDoc };
      }
    }
  }
  return { primary: { tenant: located.tenant, doc: locatedDoc }, counterpart };
}

async function reverseTransferLedgerEffects(doc: any): Promise<void> {
  const amt = Number(doc.amount || 0);
  const accType = doc.accountType === 'BANK' ? 'BANK' : 'CASH';
  const balField = accType === 'CASH' ? 'cashBalance' : 'bankBalance';
  const srcId = String((doc.sourceBranchId as any)?._id || doc.sourceBranchId || '');
  const dstId = String((doc.destinationBranchId as any)?._id || doc.destinationBranchId || '');
  const srcDate = doc.sentDate || doc.transferDate;
  const dstDate = doc.receivedDate || doc.transferDate;

  // Sender is deducted immediately on PENDING as well as COMPLETED
  const senderWasDebited = doc.status === 'PENDING' || doc.status === 'COMPLETED';
  // Receiver is credited ONLY once COMPLETED
  const receiverWasCredited = doc.status === 'COMPLETED';

  if (senderWasDebited && srcId) {
    await withTenant('PP', () =>
      Branch.findByIdAndUpdate(srcId, { $inc: { [balField]: amt } })
    );
    const senderEntityIds = [doc._id, doc.pairedTransferId].filter(Boolean);
    await withTenant(srcId, () =>
      CashTransaction.deleteMany({ relatedEntityType: 'BRANCH_TRANSFER', relatedEntityId: { $in: senderEntityIds } })
    );
    await invalidateLedgerCache(srcId, srcDate, ['transfers', 'cashbook']);
  }

  if (receiverWasCredited && dstId) {
    await withTenant('PP', () =>
      Branch.findByIdAndUpdate(dstId, { $inc: { [balField]: -amt } })
    );
    const recvEntityIds = [doc._id, doc.pairedTransferId].filter(Boolean);
    await withTenant(dstId, () =>
      CashTransaction.deleteMany({ relatedEntityType: 'BRANCH_TRANSFER', relatedEntityId: { $in: recvEntityIds } })
    );
    await invalidateLedgerCache(dstId, dstDate, ['transfers', 'cashbook']);
  }
}

router.get('/', async (req: Request, res: Response) => {
  try {
    const targetBranchId = resolveScopedBranchId(req, req.query.branchId, 'transfers');
    const query: any = {};
    if (targetBranchId) {
      query.$or = [
        { sourceBranchId: targetBranchId },
        { destinationBranchId: targetBranchId }
      ];
    }

    const fetchFromTenant = () =>
      BranchTransfer.find(query)
        .sort({ transferDate: -1, createdAt: -1 })
        .lean();

    const [plTransfers, mdTransfers, branches, users] = await Promise.all([
      withTenant('PP', fetchFromTenant),
      getSecondaryConnection() ? withTenant('SECONDARY', fetchFromTenant) : Promise.resolve([]),
      withTenant('PP', () => Branch.find({}).select('_id name code').lean()),
      withTenant('PP', () => User.find({}).select('_id name username').lean())
    ]);

    const rawCombined = applyTransferMaps([...plTransfers, ...mdTransfers], branches, users);

    const seenIds = new Set<string>();
    const pairedIdsSeen = new Set<string>();

    const transfers = rawCombined
      .filter((t: any) => {
        const idStr = String(t._id);
        if (seenIds.has(idStr)) return false;
        seenIds.add(idStr);

        const srcId = String((t.sourceBranchId as any)?._id || t.sourceBranchId || '');
        const dstId = String((t.destinationBranchId as any)?._id || t.destinationBranchId || '');

        if (req.user?.role !== 'MAIN_ADMIN') {
          const canSrc = srcId ? hasMinPermission(getUserPagePermission(req.user, 'transfers', srcId), 'VIEW') : false;
          const canDst = dstId ? hasMinPermission(getUserPagePermission(req.user, 'transfers', dstId), 'VIEW') : false;
          if (!canSrc && !canDst) return false;
        }

        if (targetBranchId) {
          const tBranchStr = String(targetBranchId);
          // For paired dual-tenant docs: source branch views OUTGOING (its own TRF ID), dest branch views INCOMING (its own TRF ID)
          if (t.direction === 'OUTGOING' && srcId !== tBranchStr) return false;
          if (t.direction === 'INCOMING' && dstId !== tBranchStr) return false;
        } else {
          // Consolidated All Branches view: keep OUTGOING (primary) row and skip duplicate INCOMING twin
          if (t.direction === 'INCOMING' && t.pairedTransferId && pairedIdsSeen.has(String(t.pairedTransferId))) {
            return false;
          }
          if (t.pairedTransferId) {
            if (t.direction === 'OUTGOING') {
              pairedIdsSeen.add(idStr);
            } else if (t.direction === 'INCOMING') {
              const hasOutgoingTwin = rawCombined.some(
                (other: any) => String(other._id) === String(t.pairedTransferId)
              );
              if (hasOutgoingTwin) return false;
            }
          }
        }
        return true;
      })
      .sort((a: any, b: any) => new Date(b.sentDate || b.transferDate || 0).getTime() - new Date(a.sentDate || a.transferDate || 0).getTime());

    res.json({ success: true, transfers });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Step 1: Sender branch initiates transfer -> deducts from Sender immediately on sendDate, creates PENDING incoming request on Receiver
router.post('/', requirePagePermission('transfers', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const { sourceBranchId, destinationBranchId, amount, accountType = 'CASH', purpose, transferDate } = req.body;
    const transferAmt = parseFloat(amount);

    if (!sourceBranchId || !destinationBranchId || isNaN(transferAmt) || transferAmt <= 0) {
      res.status(400).json({ success: false, message: 'Valid source, destination, and amount are required' });
      return;
    }

    if (String(sourceBranchId) === String(destinationBranchId)) {
      res.status(400).json({ success: false, message: 'Source and destination branches must be different' });
      return;
    }

    if (!assertBranchActionPermission(req, res, 'transfers', 'EDIT', sourceBranchId)) return;

    const [srcBranch, dstBranch] = await withTenant('PP', () =>
      Promise.all([
        Branch.findById(sourceBranchId).select('_id name code cashBalance bankBalance').lean(),
        Branch.findById(destinationBranchId).select('_id name code').lean()
      ])
    );

    if (!srcBranch || !dstBranch) {
      res.status(404).json({ success: false, message: 'Source or destination branch not found' });
      return;
    }

    const srcAvailBal = accountType === 'BANK'
      ? Number((srcBranch as any).bankBalance || 0)
      : Number((srcBranch as any).cashBalance || 0);
    if (transferAmt > srcAvailBal) {
      res.status(400).json({
        success: false,
        message: `Insufficient source branch ${accountType === 'BANK' ? 'bank' : 'vault cash'} balance. Available: ₹${srcAvailBal.toLocaleString('en-IN')}, Requested: ₹${transferAmt.toLocaleString('en-IN')}.`
      });
      return;
    }

    const srcCode = (srcBranch.code || 'PP').trim().toUpperCase();
    const dstCode = (dstBranch.code || 'PP').trim().toUpperCase();
    const sendDate = transferDate ? new Date(transferDate) : getIstTodayNoonUtc();
    const cleanPurpose = purpose || 'Inter-branch cash settlement';

    const [senderTransferNumber, receiverTransferNumber] = await Promise.all([
      getNextBranchTransferNumber(srcCode),
      getNextBranchTransferNumber(dstCode)
    ]);

    const senderDocId = new mongoose.Types.ObjectId();
    const receiverDocId = new mongoose.Types.ObjectId();
    let createdSender = false;
    let createdReceiver = false;
    let senderTransfer: any;

    try {
      senderTransfer = await withTenant(String(sourceBranchId), () =>
        BranchTransfer.create({
          _id: senderDocId,
          transferNumber: senderTransferNumber,
          counterpartTransferNumber: receiverTransferNumber,
          pairedTransferId: receiverDocId,
          direction: 'OUTGOING',
          sourceBranchId,
          destinationBranchId,
          transferDate: sendDate,
          sentDate: sendDate,
          receivedDate: null,
          amount: transferAmt,
          accountType,
          purpose: cleanPurpose,
          status: 'PENDING',
          createdById: req.user?.id || null
        })
      );
      createdSender = true;

      await withTenant(String(destinationBranchId), () =>
        BranchTransfer.create({
          _id: receiverDocId,
          transferNumber: receiverTransferNumber,
          counterpartTransferNumber: senderTransferNumber,
          pairedTransferId: senderDocId,
          direction: 'INCOMING',
          sourceBranchId,
          destinationBranchId,
          transferDate: sendDate,
          sentDate: sendDate,
          receivedDate: null,
          amount: transferAmt,
          accountType,
          purpose: cleanPurpose,
          status: 'PENDING',
          createdById: req.user?.id || null
        })
      );
      createdReceiver = true;

      // Deduct Sender branch immediately on initiated date; Receiver receives money ONLY when marked received
      await recordBranchTransferSideEntry({
        side: 'DEBIT',
        sourceBranchId,
        destinationBranchId,
        amount: transferAmt,
        accountType,
        transferId: senderDocId,
        createdById: req.user?.id || null,
        purpose: cleanPurpose,
        transactionDate: sendDate,
        transferNumber: senderTransferNumber
      });
    } catch (initErr) {
      if (createdSender) {
        await withTenant(String(sourceBranchId), () => BranchTransfer.findByIdAndDelete(senderDocId)).catch(() => {});
      }
      if (createdReceiver) {
        await withTenant(String(destinationBranchId), () => BranchTransfer.findByIdAndDelete(receiverDocId)).catch(() => {});
      }
      throw initErr;
    }
    await invalidateLedgerCache(sourceBranchId, sendDate, ['transfers', 'cashbook']);
    invalidateDashboardCache(destinationBranchId, sendDate, { slices: ['transfers'] });

    await createNotification({
      recipientRoles: ['MAIN_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER'],
      recipientBranchId: destinationBranchId,
      type: 'TRANSFER_INITIATED',
      title: `Transfer Initiated: ${senderTransferNumber} -> ${receiverTransferNumber}`,
      message: `${srcBranch.name} initiated ₹${transferAmt.toLocaleString('en-IN')} (${accountType}) transfer to ${dstBranch.name}. Open Branch Transfers to verify & mark received.`,
      link: '/transfers',
      relatedEntityId: String(receiverDocId),
      actorId: req.user?.id || req.user?._id,
      actorName: req.user?.name || '',
      actorBranchName: srcBranch.name
    });

    const [decorated] = await decorateTransfers([senderTransfer]);
    res.status(201).json({
      success: true,
      transfer: decorated || senderTransfer,
      message: `Transfer ${senderTransferNumber} initiated. Deducted from ${srcBranch.name}; awaiting receipt confirmation by ${dstBranch.name} (${receiverTransferNumber}).`
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Step 2: Receiver branch marks transfer received -> credits Receiver vault/bank on TODAY / acceptance date ONLY
router.post('/:id/receive', requirePagePermission('transfers', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const pair = await resolvePairedTransferPair(req.params.id);
    if (!pair) {
      res.status(404).json({ success: false, message: 'Branch transfer not found' });
      return;
    }

    const refDoc = pair.primary.doc;
    if (!assertBranchActionPermission(req, res, 'transfers', 'EDIT', refDoc.destinationBranchId)) return;

    if (refDoc.status === 'COMPLETED') {
      res.status(400).json({ success: false, message: 'This transfer has already been marked as received' });
      return;
    }
    if (refDoc.status === 'CANCELLED') {
      res.status(400).json({ success: false, message: 'Cancelled transfer cannot be received' });
      return;
    }

    const acceptDate = req.body?.receivedDate ? new Date(req.body.receivedDate) : getIstTodayNoonUtc();
    const docsInvolved = [pair.primary, ...(pair.counterpart ? [pair.counterpart] : [])];
    const incomingEntry = docsInvolved.find((d) => d.doc.direction === 'INCOMING') || pair.primary;
    const outgoingEntry = docsInvolved.find((d) => d.doc.direction === 'OUTGOING') || pair.primary;

    // Atomically lock PENDING -> PROCESSING_RECEIVE to block concurrent double-receive clicks
    const claimed = await withTenant(incomingEntry.tenant, () =>
      BranchTransfer.findOneAndUpdate(
        { _id: incomingEntry.doc._id, status: 'PENDING' },
        { $set: { status: 'PROCESSING_RECEIVE' } },
        { new: true }
      )
    );
    if (!claimed) {
      res.status(400).json({ success: false, message: 'This transfer has already been processed or marked as received' });
      return;
    }

    try {
      await recordBranchTransferSideEntry({
        side: 'CREDIT',
        sourceBranchId: incomingEntry.doc.sourceBranchId,
        destinationBranchId: incomingEntry.doc.destinationBranchId,
        amount: incomingEntry.doc.amount,
        accountType: incomingEntry.doc.accountType || 'CASH',
        transferId: incomingEntry.doc._id,
        createdById: req.user?.id || null,
        purpose: `${incomingEntry.doc.purpose || 'Inter-branch funding'} (Ref: ${outgoingEntry.doc.transferNumber})`,
        transactionDate: acceptDate,
        transferNumber: incomingEntry.doc.transferNumber
      });
    } catch (recvErr) {
      await withTenant(incomingEntry.tenant, () =>
        BranchTransfer.findByIdAndUpdate(incomingEntry.doc._id, { $set: { status: 'PENDING' } })
      ).catch(() => {});
      throw recvErr;
    }

    for (const item of docsInvolved) {
      await withTenant(item.tenant, async () => {
        const updateSet: any = {
          status: 'COMPLETED',
          receivedDate: acceptDate,
          receivedById: req.user?.id || null
        };
        // On the Receiver's incoming record, transferDate becomes the acceptance date so Receiver registers align with receipt day
        if (item.doc.direction === 'INCOMING') {
          updateSet.transferDate = acceptDate;
        }
        await BranchTransfer.findByIdAndUpdate(item.doc._id, { $set: updateSet });
      });
    }

    await invalidateLedgerCache(incomingEntry.doc.destinationBranchId, acceptDate, ['transfers', 'cashbook']);
    invalidateDashboardCache(incomingEntry.doc.sourceBranchId, acceptDate, { slices: ['transfers'] });

    await createNotification({
      recipientRoles: ['MAIN_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER'],
      recipientBranchId: incomingEntry.doc.sourceBranchId,
      type: 'TRANSFER_RECEIVED',
      title: `Transfer Completed: ${incomingEntry.doc.transferNumber}`,
      message: `Transfer of ₹${Number(incomingEntry.doc.amount || 0).toLocaleString('en-IN')} (${incomingEntry.doc.accountType || 'CASH'}) was marked received on ${acceptDate.toISOString().split('T')[0]}.`,
      link: '/transfers',
      relatedEntityId: String(incomingEntry.doc._id),
      actorId: req.user?.id || req.user?._id,
      actorName: req.user?.name || '',
      actorBranchName: ''
    });

    const updatedDoc = await withTenant(pair.primary.tenant, () =>
      BranchTransfer.findById(pair.primary.doc._id).lean()
    );
    const [decorated] = await decorateTransfers(updatedDoc ? [updatedDoc] : []);

    res.json({
      success: true,
      transfer: decorated || updatedDoc,
      message: `Transfer ${incomingEntry.doc.transferNumber} marked received. Credited ₹${incomingEntry.doc.amount.toLocaleString('en-IN')} on ${acceptDate.toISOString().split('T')[0]}.`
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Update branch transfer (Requires EDIT permission on 'transfers')
router.put('/:id', requirePagePermission('transfers', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const pair = await resolvePairedTransferPair(req.params.id);
    if (!pair) {
      res.status(404).json({ success: false, message: 'Branch transfer not found' });
      return;
    }

    const transfer = pair.primary.doc;
    if (transfer.status === 'PROCESSING_RECEIVE' || pair.counterpart?.doc?.status === 'PROCESSING_RECEIVE') {
      res.status(409).json({ success: false, message: 'Transfer is currently being received by destination branch. Please retry shortly.' });
      return;
    }
    if (!assertBranchActionPermission(req, res, 'transfers', 'EDIT', transfer.sourceBranchId)) return;
    const reqDestId = String(req.body?.destinationBranchId || transfer.destinationBranchId || '');
    if (
      (transfer.status === 'COMPLETED' || reqDestId !== String(transfer.destinationBranchId || '')) &&
      reqDestId &&
      !assertBranchActionPermission(req, res, 'transfers', 'EDIT', reqDestId)
    ) {
      return;
    }

    const {
      sourceBranchId,
      destinationBranchId,
      amount,
      accountType,
      purpose,
      transferDate,
      receivedDate,
      status
    } = req.body;

    const newAmount = amount !== undefined ? parseFloat(amount) : transfer.amount;
    const newSourceId = sourceBranchId || transfer.sourceBranchId;
    const newDestId = destinationBranchId || transfer.destinationBranchId;
    const newAccountType = accountType || transfer.accountType || 'CASH';
    const newStatus = status || transfer.status || 'COMPLETED';

    if (isNaN(newAmount) || newAmount <= 0) {
      res.status(400).json({ success: false, message: 'Transfer amount must be greater than zero' });
      return;
    }

    if (String(newSourceId) !== String(transfer.sourceBranchId) && !assertBranchActionPermission(req, res, 'transfers', 'EDIT', newSourceId)) {
      return;
    }

    if (String(newSourceId) === String(newDestId)) {
      res.status(400).json({ success: false, message: 'Source and destination branches must be different' });
      return;
    }

    // 1. Reverse previous ledger effects on both sides
    await reverseTransferLedgerEffects(transfer);

    const docsInvolved = [pair.primary, ...(pair.counterpart ? [pair.counterpart] : [])];
    const outgoingEntry = docsInvolved.find((d) => d.doc.direction === 'OUTGOING') || pair.primary;
    const incomingEntry = docsInvolved.find((d) => d.doc.direction === 'INCOMING');

    const newSendDate = transferDate ? new Date(transferDate) : (transfer.sentDate || transfer.transferDate);
    const newRecvDate = newStatus === 'COMPLETED'
      ? (receivedDate ? new Date(receivedDate) : (transfer.receivedDate || newSendDate))
      : null;

    const branchesChanged =
      String(newSourceId) !== String(transfer.sourceBranchId) ||
      String(newDestId) !== String(transfer.destinationBranchId);

    if (branchesChanged && outgoingEntry && incomingEntry) {
      // Re-anchor OUTGOING twin to newSourceId's tenant and INCOMING twin to newDestId's tenant
      await Promise.all([
        withTenant(outgoingEntry.tenant, () => BranchTransfer.findByIdAndDelete(outgoingEntry.doc._id)),
        withTenant(incomingEntry.tenant, () => BranchTransfer.findByIdAndDelete(incomingEntry.doc._id))
      ]);
      const outPlain = typeof outgoingEntry.doc.toObject === 'function' ? outgoingEntry.doc.toObject() : { ...outgoingEntry.doc };
      const inPlain = typeof incomingEntry.doc.toObject === 'function' ? incomingEntry.doc.toObject() : { ...incomingEntry.doc };
      await Promise.all([
        withTenant(String(newSourceId), () =>
          BranchTransfer.create({
            ...outPlain,
            sourceBranchId: newSourceId,
            destinationBranchId: newDestId,
            amount: newAmount,
            accountType: newAccountType,
            ...(purpose !== undefined ? { purpose } : {}),
            sentDate: newSendDate,
            receivedDate: newRecvDate,
            transferDate: newSendDate,
            status: newStatus
          })
        ),
        withTenant(String(newDestId), () =>
          BranchTransfer.create({
            ...inPlain,
            sourceBranchId: newSourceId,
            destinationBranchId: newDestId,
            amount: newAmount,
            accountType: newAccountType,
            ...(purpose !== undefined ? { purpose } : {}),
            sentDate: newSendDate,
            receivedDate: newRecvDate,
            transferDate: newRecvDate || newSendDate,
            status: newStatus
          })
        )
      ]);
      pair.primary = { tenant: (isSecondaryBranch(String(newSourceId)) ? 'SECONDARY' : 'PP') as any, doc: outPlain };
    } else {
      for (const item of docsInvolved) {
        await withTenant(item.tenant, () =>
          BranchTransfer.findByIdAndUpdate(item.doc._id, {
            $set: {
              sourceBranchId: newSourceId,
              destinationBranchId: newDestId,
              amount: newAmount,
              accountType: newAccountType,
              ...(purpose !== undefined ? { purpose } : {}),
              sentDate: newSendDate,
              receivedDate: newRecvDate,
              transferDate: item.doc.direction === 'INCOMING' && newRecvDate ? newRecvDate : newSendDate,
              status: newStatus
            }
          })
        );
      }
    }

    const updatedPurpose = purpose !== undefined ? purpose : (transfer.purpose || 'Inter-branch transfer');

    // 2. Re-apply Sender DEBIT if status is PENDING or COMPLETED
    if (newStatus === 'PENDING' || newStatus === 'COMPLETED') {
      await recordBranchTransferSideEntry({
        side: 'DEBIT',
        sourceBranchId: newSourceId,
        destinationBranchId: newDestId,
        amount: newAmount,
        accountType: newAccountType,
        transferId: outgoingEntry.doc._id,
        createdById: req.user?.id || null,
        purpose: updatedPurpose,
        transactionDate: newSendDate,
        transferNumber: outgoingEntry.doc.transferNumber
      });
      await invalidateLedgerCache(newSourceId, newSendDate, ['transfers', 'cashbook']);
    }

    // 3. Re-apply Receiver CREDIT only if status is COMPLETED
    if (newStatus === 'COMPLETED' && newRecvDate) {
      const creditTarget = incomingEntry || outgoingEntry;
      await recordBranchTransferSideEntry({
        side: 'CREDIT',
        sourceBranchId: newSourceId,
        destinationBranchId: newDestId,
        amount: newAmount,
        accountType: newAccountType,
        transferId: creditTarget.doc._id,
        createdById: req.user?.id || null,
        purpose: updatedPurpose,
        transactionDate: newRecvDate,
        transferNumber: creditTarget.doc.transferNumber
      });
      await invalidateLedgerCache(newDestId, newRecvDate, ['transfers', 'cashbook']);
    }

    invalidateDashboardCache(undefined, undefined, { slices: ['transfers', 'cashbook'] });

    const targetRefreshId = branchesChanged && outgoingEntry ? outgoingEntry.doc._id : transfer._id;
    const refreshed = await withTenant(pair.primary.tenant, () =>
      BranchTransfer.findById(targetRefreshId).lean()
    );
    const [decorated] = await decorateTransfers(refreshed ? [refreshed] : []);

    res.json({
      success: true,
      transfer: decorated || refreshed,
      message: 'Branch transfer updated and ledger synchronized successfully'
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Delete branch transfer (Requires DELETE permission on 'transfers')
router.delete('/:id', requirePagePermission('transfers', 'DELETE'), async (req: Request, res: Response) => {
  try {
    const pair = await resolvePairedTransferPair(req.params.id);
    if (!pair) {
      res.status(404).json({ success: false, message: 'Branch transfer not found' });
      return;
    }

    const transfer = pair.primary.doc;
    if (transfer.status === 'PROCESSING_RECEIVE' || pair.counterpart?.doc?.status === 'PROCESSING_RECEIVE') {
      res.status(409).json({ success: false, message: 'Transfer is currently being processed as received. Please retry shortly.' });
      return;
    }
    if (!assertBranchActionPermission(req, res, 'transfers', 'DELETE', transfer.sourceBranchId)) return;

    await reverseTransferLedgerEffects(transfer);

    await withTenant(pair.primary.tenant, () => BranchTransfer.findByIdAndDelete(pair.primary.doc._id));
    if (pair.counterpart) {
      await withTenant(pair.counterpart.tenant, () => BranchTransfer.findByIdAndDelete(pair.counterpart!.doc._id));
    }

    invalidateDashboardCache(transfer.sourceBranchId, transfer.sentDate, { slices: ['transfers', 'cashbook'] });
    if (transfer.destinationBranchId && String(transfer.destinationBranchId) !== String(transfer.sourceBranchId)) {
      invalidateDashboardCache(transfer.destinationBranchId, transfer.sentDate, { slices: ['transfers', 'cashbook'] });
    }

    await archiveDeletedRecord({
      tenant: pair.primary.tenant,
      branchId: transfer.sourceBranchId,
      sourcePage: 'Transfers',
      entityType: 'TRANSFER',
      originalId: transfer._id,
      recordLabel: transfer.transferNumber || 'Branch Transfer',
      req,
      amount: Number(transfer.amount || 0),
      reason: transfer.purpose || transfer.remarks || '',
      summaryLines: [
        `Amount: ${formatAuditFieldValue(transfer.amount, 'currency')} (${transfer.accountType || 'CASH'})`,
        `Date: ${formatAuditFieldValue(transfer.transferDate, 'date')}`,
        transfer.purpose ? `Purpose: ${transfer.purpose}` : ''
      ],
      snapshot: transfer
    });

    res.json({
      success: true,
      message: `Branch transfer ${transfer.transferNumber} of ₹${transfer.amount.toLocaleString('en-IN')} deleted and ledger reversed successfully`
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
