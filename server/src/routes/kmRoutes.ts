import { Router, Request, Response } from 'express';
import mongoose from 'mongoose';
import { KmLog } from '../models/KmLog';
import { Expense } from '../models/Expense';
import { Branch } from '../models/Branch';
import { User } from '../models/User';
import { recordCashbookEntry } from '../services/cashbookService';
import { getNextVoucherNumber } from '../services/expenseService';
import { invalidateLedgerCache } from './cashbookRoutes';
import { authenticate } from '../middleware/auth';
import {
  assertBranchActionPermission,
  enforceBranchScope,
  getRequestTargetBranchId
} from '../middleware/roles';
import { attachBranchRef, findTenantForId, mapAcrossUserBranches } from '../utils/branchScope';
import { withTenant, withPrimary } from '../config/tenantContext';
import { getUserPagePermission, hasMinPermission } from '../utils/permissions';
import { archiveDeletedRecord } from '../utils/auditLogger';

const router = Router();
router.use(authenticate);
router.use(enforceBranchScope);

router.param('id', (_req: Request, res: Response, next, idVal) => {
  if (!mongoose.Types.ObjectId.isValid(String(idVal))) {
    res.status(400).json({ success: false, message: 'Invalid KM log ID format' });
    return;
  }
  next();
});

const kmPayLocks = new Map<string, Promise<any>>();
async function withKmPayLock<T>(branchId: string, fn: () => Promise<T>): Promise<T> {
  const key = String(branchId || '');
  const prev = kmPayLocks.get(key) || Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((res) => { release = res; });
  const next = prev.then(() => gate, () => gate);
  kmPayLocks.set(key, next);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (kmPayLocks.get(key) === next) kmPayLocks.delete(key);
  }
}

const getIstTodayDateKey = () =>
  new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0];

const isManagerOrAdminRole = (role?: string) =>
  ['MAIN_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER'].includes(role || '');

const canViewKmLogs = (req: Request, branchId?: any) => {
  if (req.user?.role === 'MAIN_ADMIN') return true;
  const scope = branchId || getRequestTargetBranchId(req) || req.user?.branchId || 'ALL';
  return hasMinPermission(getUserPagePermission(req.user, 'km-tracker', scope), 'VIEW');
};

// List KM trip logs (Collection Staff sees own trips; Manager/Admin sees all branch staff trips)
router.get('/', async (req: Request, res: Response) => {
  try {
    const { branchId, staffId, status, date, startDate, endDate } = req.query as Record<string, string>;
    if (!canViewKmLogs(req, branchId)) {
      res.status(403).json({ success: false, message: 'Forbidden: insufficient permissions for KM Tracker' });
      return;
    }

    const baseQuery: any = {};
    if (req.user?.role === 'COLLECTION_STAFF') {
      baseQuery.staffId = req.user.id || req.user._id;
    } else if (staffId && staffId !== 'ALL') {
      baseQuery.staffId = staffId;
    }

    if (status && status !== 'ALL') {
      baseQuery.status = status;
    }

    const isValidDateKey = (v?: string) => !v || (/^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(new Date(`${v}T00:00:00.000Z`).getTime()));
    if (!isValidDateKey(date) || !isValidDateKey(startDate) || !isValidDateKey(endDate)) {
      res.status(400).json({ success: false, message: 'Invalid date filter format. Expected YYYY-MM-DD.' });
      return;
    }

    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
      baseQuery.dateKey = date;
    } else if (startDate || endDate) {
      baseQuery.dateKey = {};
      if (startDate) baseQuery.dateKey.$gte = startDate;
      if (endDate) baseQuery.dateKey.$lte = endDate;
    }

    const permKey = 'km-tracker';
    const perBranch = await mapAcrossUserBranches(req, branchId, permKey, async (branch) => {
      const q: any = { ...baseQuery };
      if (branch._id) q.branchId = branch._id;
      const docs = await KmLog.find(q).sort({ dateKey: -1, tripNumber: -1, createdAt: -1 }).lean();
      return docs.map((d: any) => ({ ...d, branchId: attachBranchRef(d, branch) }));
    });

    const logs = perBranch.flat().sort((a: any, b: any) => {
      const dateCmp = String(b.dateKey || '').localeCompare(String(a.dateKey || ''));
      if (dateCmp !== 0) return dateCmp;
      if ((b.tripNumber || 0) !== (a.tripNumber || 0)) return (b.tripNumber || 0) - (a.tripNumber || 0);
      return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
    });

    // Suggest last closing KM for convenient next trip entry
    const selfStaffId = req.user?.role === 'COLLECTION_STAFF' ? (req.user.id || req.user._id) : (staffId && staffId !== 'ALL' ? staffId : req.user?.id);
    let lastClosingKm: number | null = null;
    const reqBranch = (branchId && branchId !== 'ALL' ? branchId : '') || getRequestTargetBranchId(req) || req.user?.branchId;
    if (reqBranch && selfStaffId) {
      const latest = await withTenant(String(reqBranch), () =>
        KmLog.findOne({ branchId: reqBranch, staffId: selfStaffId }).sort({ dateKey: -1, tripNumber: -1, createdAt: -1 }).select('endKm').lean()
      ).catch(() => null);
      if (latest && Number.isFinite(Number((latest as any).endKm))) {
        lastClosingKm = Number((latest as any).endKm);
      }
    }

    const summary = logs.reduce(
      (acc: any, l: any) => {
        const km = Number(l.totalKm || 0);
        acc.totalKm += km;
        if (l.status === 'PENDING') {
          acc.pendingKm += km;
          acc.pendingCount += 1;
        } else if (l.status === 'APPROVED') {
          acc.approvedUnpaidKm += km;
          acc.approvedUnpaidCount += 1;
        } else if (l.status === 'PAID') {
          acc.paidKm += km;
          acc.paidCount += 1;
          acc.totalPaidAmount += Number(l.payoutAmount || 0);
        }
        return acc;
      },
      { totalKm: 0, pendingKm: 0, pendingCount: 0, approvedUnpaidKm: 0, approvedUnpaidCount: 0, paidKm: 0, paidCount: 0, totalPaidAmount: 0 }
    );

    res.json({ success: true, logs, lastClosingKm, summary });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Create a KM trip entry (supports multiple trips per day for the same staff)
router.post('/', async (req: Request, res: Response) => {
  try {
    const reqBranch = req.body.branchId || getRequestTargetBranchId(req) || req.user?.branchId;
    const branchId = reqBranch && reqBranch !== 'ALL' ? String(reqBranch) : '';
    if (!branchId) {
      res.status(400).json({ success: false, message: 'Please select a specific branch before adding a KM trip' });
      return;
    }

    if (!assertBranchActionPermission(req, res, 'km-tracker', 'EDIT', branchId)) return;

    let startKm = 0;
    let endKm = 0;
    let totalKm = 0;
    if (req.body.totalKm !== undefined && req.body.totalKm !== null && req.body.totalKm !== '') {
      const directKm = Number(req.body.totalKm);
      if (!Number.isFinite(directKm) || directKm <= 0) {
        res.status(400).json({ success: false, message: 'Travelled KM must be greater than 0' });
        return;
      }
      totalKm = Math.round(directKm * 100) / 100;
      endKm = totalKm;
    } else {
      startKm = Number(req.body.startKm);
      endKm = Number(req.body.endKm);
      if (!Number.isFinite(startKm) || !Number.isFinite(endKm) || startKm < 0 || endKm <= startKm) {
        res.status(400).json({ success: false, message: 'Enter valid travelled KM greater than 0' });
        return;
      }
      totalKm = Math.round((endKm - startKm) * 100) / 100;
    }

    const rawDate = String(req.body.date || getIstTodayDateKey()).split('T')[0];
    const dateKey = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : getIstTodayDateKey();
    const tripDate = new Date(`${dateKey}T12:00:00.000Z`);

    let targetStaffId = req.user?.id || req.user?._id;
    let targetStaffName = req.user?.name || req.user?.username || 'Staff';
    if (isManagerOrAdminRole(req.user?.role) && req.body.staffId) {
      const staffUser = await withPrimary(() =>
        User.findById(req.body.staffId).select('_id name username branchId').lean()
      ).catch(() => null);
      if (!staffUser) {
        res.status(404).json({ success: false, message: 'Selected staff user not found' });
        return;
      }
      if ((staffUser as any).branchId && String((staffUser as any).branchId) !== String(branchId)) {
        res.status(400).json({ success: false, message: 'Selected staff user belongs to a different branch' });
        return;
      }
      targetStaffId = (staffUser as any)._id;
      targetStaffName = (staffUser as any).name || (staffUser as any).username || targetStaffName;
    }

    const created = await withTenant(branchId, async () => {
      const lastTripToday = await KmLog.findOne({ branchId, staffId: targetStaffId, dateKey })
        .sort({ tripNumber: -1 })
        .select('tripNumber')
        .lean();
      const nextTripNumber = ((lastTripToday as any)?.tripNumber || 0) + 1;

      return KmLog.create({
        branchId,
        staffId: targetStaffId,
        staffName: targetStaffName,
        date: tripDate,
        dateKey,
        tripNumber: nextTripNumber,
        routeNote: String(req.body.routeNote || '').trim(),
        startKm,
        endKm,
        totalKm,
        status: 'PENDING'
      });
    });

    res.status(201).json({ success: true, log: created, message: `Trip #${created.tripNumber} (${totalKm} km) submitted for approval` });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Manager / Admin Approve ALL pending KM trips for a given staff member (skips pending deletion requests)
router.post('/approve-staff', async (req: Request, res: Response) => {
  try {
    if (!isManagerOrAdminRole(req.user?.role)) {
      res.status(403).json({ success: false, message: 'Only Branch Manager or Admin can approve KM trips' });
      return;
    }
    const { branchId: reqBranchId, staffId, date } = req.body;
    const branchId = (reqBranchId && reqBranchId !== 'ALL' ? String(reqBranchId) : '') || getRequestTargetBranchId(req) || '';
    if (!branchId) {
      res.status(400).json({ success: false, message: 'Select a specific branch before bulk-approving staff KM trips' });
      return;
    }
    if (!staffId || !mongoose.Types.ObjectId.isValid(String(staffId))) {
      res.status(400).json({ success: false, message: 'Valid staffId is required' });
      return;
    }
    if (!assertBranchActionPermission(req, res, 'km-tracker', 'EDIT', branchId)) return;

    const filter: any = { branchId, staffId, status: 'PENDING', deletionRequested: { $ne: true } };
    if (date && /^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
      filter.dateKey = String(date);
    }

    const { approvedCount, skippedDeletionCount, totalKmApproved } = await withTenant(branchId, async () => {
      const pendingDocs = await KmLog.find(filter);
      const delFilter: any = { branchId, staffId, status: 'PENDING', deletionRequested: true };
      if (filter.dateKey) delFilter.dateKey = filter.dateKey;
      const skipped = await KmLog.countDocuments(delFilter);

      let sumKm = 0;
      const now = new Date();
      for (const doc of pendingDocs) {
        doc.status = 'APPROVED';
        doc.approvedById = req.user?.id && mongoose.Types.ObjectId.isValid(req.user.id)
          ? new mongoose.Types.ObjectId(req.user.id)
          : undefined;
        doc.approvedByName = req.user?.name || 'Manager';
        doc.approvedAt = now;
        doc.rejectionReason = '';
        await doc.save();
        sumKm += Number(doc.totalKm || 0);
      }
      return {
        approvedCount: pendingDocs.length,
        skippedDeletionCount: skipped,
        totalKmApproved: Math.round(sumKm * 100) / 100
      };
    });

    if (approvedCount === 0) {
      res.status(400).json({
        success: false,
        message: skippedDeletionCount > 0
          ? `${skippedDeletionCount} pending trip(s) have active deletion requests and were skipped.`
          : 'No pending KM trips found for this staff member.'
      });
      return;
    }

    res.json({
      success: true,
      approvedCount,
      skippedDeletionCount,
      totalKmApproved,
      message: `Approved ${approvedCount} trip(s) (${totalKmApproved} km)${skippedDeletionCount > 0 ? ` • Skipped ${skippedDeletionCount} delete-requested` : ''}`
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Manager / Admin Approve or Reject a single KM trip
router.post('/:id/review', async (req: Request, res: Response) => {
  try {
    if (!isManagerOrAdminRole(req.user?.role)) {
      res.status(403).json({ success: false, message: 'Only Branch Manager or Admin can approve or reject KM trips' });
      return;
    }
    const { action, rejectionReason = '' } = req.body;
    if (action !== 'APPROVE' && action !== 'REJECT') {
      res.status(400).json({ success: false, message: 'action must be APPROVE or REJECT' });
      return;
    }

    const located = await findTenantForId<any>(() => KmLog.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'KM trip entry not found' });
      return;
    }
    const doc = located.doc;
    if (!assertBranchActionPermission(req, res, 'km-tracker', 'EDIT', doc.branchId)) return;
    if (doc.status === 'PAID') {
      res.status(400).json({ success: false, message: 'Paid KM trips cannot be modified' });
      return;
    }
    if (doc.deletionRequested) {
      res.status(400).json({
        success: false,
        message: 'A staff deletion request is pending for this KM trip. Review the deletion request before approving or rejecting.'
      });
      return;
    }

    await withTenant(located.tenant, async () => {
      doc.status = action === 'APPROVE' ? 'APPROVED' : 'REJECTED';
      doc.approvedById = req.user?.id;
      doc.approvedByName = req.user?.name || 'Manager';
      doc.approvedAt = new Date();
      doc.rejectionReason = action === 'REJECT' ? String(rejectionReason || '').trim() : '';
      doc.deletionRequested = false;
      doc.deletionReason = '';
      await doc.save();
    });

    res.json({ success: true, log: doc, message: `KM trip ${action === 'APPROVE' ? 'approved' : 'rejected'}` });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Manager / Admin pay one or multiple APPROVED KM trips at an explicitly provided per-KM rate and auto-book Expense + Cashbook DEBIT
router.post('/pay', async (req: Request, res: Response) => {
  try {
    if (!isManagerOrAdminRole(req.user?.role)) {
      res.status(403).json({ success: false, message: 'Only Branch Manager or Admin can disburse fuel allowances' });
      return;
    }

    const { logIds, ratePerKm: rawRate, paymentMethod = 'CASH', paymentDate } = req.body;
    const ids: string[] = Array.isArray(logIds) ? logIds.map(String).filter(Boolean) : [];
    const ratePerKm = Number(rawRate);
    if (ids.length === 0) {
      res.status(400).json({ success: false, message: 'Select at least one approved KM trip to pay' });
      return;
    }
    if (!Number.isFinite(ratePerKm) || ratePerKm <= 0) {
      res.status(400).json({ success: false, message: 'Enter a valid per-KM rate greater than ₹0' });
      return;
    }
    const payMode: 'CASH' | 'BANK' = String(paymentMethod).toUpperCase() === 'BANK' ? 'BANK' : 'CASH';

    const firstLoc = await findTenantForId<any>(() => KmLog.findById(ids[0]));
    if (!firstLoc || !firstLoc.doc) {
      res.status(404).json({ success: false, message: 'Selected KM log not found' });
      return;
    }
    const branchId = firstLoc.doc.branchId;
    if (!assertBranchActionPermission(req, res, 'km-tracker', 'EDIT', branchId)) return;

    const result = await withKmPayLock(String(branchId), () => withTenant(firstLoc.tenant, async () => {
      const docs = await KmLog.find({ _id: { $in: ids }, branchId });
      if (docs.length === 0) {
        const err: any = new Error('No matching KM logs found in this branch');
        err.statusCode = 404;
        throw err;
      }
      if (docs.length !== ids.length) {
        const err: any = new Error('All selected KM trips must exist in the same branch');
        err.statusCode = 400;
        throw err;
      }

      const invalid = docs.filter((d) => d.status !== 'APPROVED');
      if (invalid.length > 0) {
        const err: any = new Error('Only APPROVED KM trips can be paid. Approve pending trips first.');
        err.statusCode = 400;
        throw err;
      }

      const branchDoc = await withPrimary(() => Branch.findById(branchId).lean());
      const bCode = ((branchDoc as any)?.code || 'PP').trim().toUpperCase();
      const expDateKey = paymentDate && /^\d{4}-\d{2}-\d{2}$/.test(String(paymentDate)) ? String(paymentDate) : getIstTodayDateKey();
      const expenseDate = new Date(`${expDateKey}T12:00:00.000Z`);

      // Group payouts per staffId so each officer gets a clean fuel voucher in Expenses & Cashbook
      const byStaff = new Map<string, any[]>();
      for (const d of docs) {
        const sk = String(d.staffId);
        if (!byStaff.has(sk)) byStaff.set(sk, []);
        byStaff.get(sk)!.push(d);
      }

      const createdExpenses: any[] = [];
      let totalPaidOut = 0;

      // Verify sufficient vault cash / bank balance BEFORE mutating any KM logs or expenses
      let plannedTotalPayout = 0;
      for (const [, staffDocs] of byStaff.entries()) {
        const staffKm = Math.round(staffDocs.reduce((s, d) => s + Number(d.totalKm || 0), 0) * 100) / 100;
        const staffAmount = Math.round(staffKm * ratePerKm);
        if (staffAmount > 0) plannedTotalPayout += staffAmount;
      }
      if (plannedTotalPayout <= 0) {
        const err: any = new Error('Calculated KM fuel payout must be greater than ₹0.');
        err.statusCode = 400;
        throw err;
      }
      const availableBal = payMode === 'CASH'
        ? Number((branchDoc as any)?.cashBalance || 0)
        : Number((branchDoc as any)?.bankBalance || 0);
      if (plannedTotalPayout > availableBal) {
        const err: any = new Error(
          `Insufficient branch ${payMode === 'CASH' ? 'vault cash' : 'bank'} balance for KM fuel payout. Available: ₹${availableBal.toLocaleString('en-IN')}, Required: ₹${plannedTotalPayout.toLocaleString('en-IN')}.`
        );
        err.statusCode = 400;
        throw err;
      }

      for (const [staffKey, staffDocs] of byStaff.entries()) {
        const staffName = staffDocs[0].staffName || 'Staff';
        const staffKm = Math.round(staffDocs.reduce((s, d) => s + Number(d.totalKm || 0), 0) * 100) / 100;
        const staffAmount = Math.round(staffKm * ratePerKm);
        if (staffAmount <= 0) continue;

        const voucherNumber = await getNextVoucherNumber(bCode, 'DR', expenseDate);
        const dateSummary = Array.from(new Set(staffDocs.map((d) => d.dateKey))).sort().join(', ');
        const desc = `Fuel allowance for ${staffName}: ${staffKm} km @ ₹${ratePerKm}/km (${staffDocs.length} trip${staffDocs.length > 1 ? 's' : ''} on ${dateSummary})`;

        const exp = await Expense.create({
          voucherNumber,
          voucherType: 'DR',
          branchId,
          expenseDate,
          category: 'FUEL & TRAVEL',
          amount: staffAmount,
          billRef: `${staffKm}KM@${ratePerKm}`,
          description: desc,
          travelKM: staffKm,
          fuelRate: ratePerKm,
          staffId: staffKey,
          staffName,
          paymentMethod: payMode,
          status: 'APPROVED',
          approvedById: req.user?.id || null
        });

        await recordCashbookEntry({
          branchId,
          transactionDate: expenseDate,
          type: 'DEBIT',
          accountType: payMode,
          category: 'FUEL & TRAVEL',
          amount: staffAmount,
          vNo: voucherNumber,
          relatedEntityType: 'EXPENSE',
          relatedEntityId: exp._id,
          description: desc,
          createdById: req.user?.id
        });

        const rawPayouts = staffDocs.map((d) => Number(d.totalKm || 0) * ratePerKm);
        const floorPayouts = rawPayouts.map((v) => Math.floor(v));
        let remRupees = staffAmount - floorPayouts.reduce((s, v) => s + v, 0);
        const byRemainder = rawPayouts
          .map((v, idx) => ({ idx, frac: v - floorPayouts[idx] }))
          .sort((a, b) => b.frac - a.frac);
        if (remRupees > 0) {
          for (let r = 0; r < remRupees; r++) {
            floorPayouts[byRemainder[r % byRemainder.length].idx] += 1;
          }
        } else if (remRupees < 0) {
          const ascRem = [...byRemainder].reverse();
          for (let r = 0; r < Math.abs(remRupees); r++) {
            const targetIdx = ascRem[r % ascRem.length].idx;
            if (floorPayouts[targetIdx] > 0) floorPayouts[targetIdx] -= 1;
          }
        }

        for (let idx = 0; idx < staffDocs.length; idx++) {
          const d = staffDocs[idx];
          d.status = 'PAID';
          d.ratePerKm = ratePerKm;
          d.payoutAmount = floorPayouts[idx];
          d.expenseId = exp._id;
          d.voucherNumber = voucherNumber;
          d.paymentMethod = payMode;
          d.paidById = req.user?.id;
          d.paidByName = req.user?.name || 'Manager';
          d.paidAt = new Date();
          await d.save();
        }

        createdExpenses.push(exp);
        totalPaidOut += staffAmount;
      }

      await invalidateLedgerCache(branchId, expenseDate, ['cashbook']);
      return { createdExpenses, totalPaidOut, count: docs.length };
    }));

    res.json({
      success: true,
      ...result,
      message: `Paid ₹${result.totalPaidOut.toLocaleString('en-IN')} across ${result.count} KM trip(s) and booked Expense voucher.`
    });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// Staff request deletion of their own PENDING KM trip (before approval only)
router.post('/:id/request-delete', async (req: Request, res: Response) => {
  try {
    const located = await findTenantForId<any>(() => KmLog.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'KM trip entry not found' });
      return;
    }
    const doc = located.doc;
    if (!assertBranchActionPermission(req, res, 'km-tracker', 'EDIT', doc.branchId)) return;

    const isSelf = String(doc.staffId) === String(req.user?.id || req.user?._id);
    if (!isManagerOrAdminRole(req.user?.role) && !isSelf) {
      res.status(403).json({ success: false, message: 'You can only request deletion for your own KM trips' });
      return;
    }
    if (doc.status !== 'PENDING') {
      res.status(400).json({ success: false, message: 'Deletion can only be requested before approval (PENDING trips only)' });
      return;
    }
    if (doc.deletionRequested) {
      res.status(400).json({ success: false, message: 'A deletion request is already pending for this KM trip' });
      return;
    }

    const reason = String(req.body?.reason || '').trim();
    await withTenant(located.tenant, async () => {
      doc.deletionRequested = true;
      doc.deletionReason = reason || 'Staff requested deletion before approval';
      doc.deletionRequestedById = req.user?.id || null;
      doc.deletionRequestedByName = req.user?.name || req.user?.username || 'Staff';
      doc.deletionRequestedAt = new Date();
      await doc.save();
    });

    res.json({ success: true, log: doc, message: 'Deletion request submitted for manager approval' });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Manager / Admin approve or reject a staff KM deletion request (before approval)
router.post('/:id/review-delete', async (req: Request, res: Response) => {
  try {
    if (!isManagerOrAdminRole(req.user?.role)) {
      res.status(403).json({ success: false, message: 'Only Branch Manager or Admin can review KM deletion requests' });
      return;
    }
    const action = String(req.body?.action || '').toUpperCase();
    if (action !== 'APPROVE' && action !== 'REJECT') {
      res.status(400).json({ success: false, message: 'action must be APPROVE or REJECT' });
      return;
    }

    const located = await findTenantForId<any>(() => KmLog.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'KM trip entry not found' });
      return;
    }
    const doc = located.doc;
    if (!assertBranchActionPermission(req, res, 'km-tracker', 'EDIT', doc.branchId)) return;
    if (doc.status !== 'PENDING') {
      res.status(400).json({ success: false, message: 'Only PENDING trips can be reviewed for deletion' });
      return;
    }

    if (action === 'APPROVE') {
      await withTenant(located.tenant, () => KmLog.findByIdAndDelete(doc._id));
      await archiveDeletedRecord({
        tenant: located.tenant,
        branchId: doc.branchId,
        sourcePage: 'KM Tracker',
        entityType: 'KM_LOG',
        originalId: doc._id,
        recordLabel: `${doc.staffName || 'Staff'} Trip #${doc.tripNumber || 1} (${doc.totalKm || 0} km)`,
        req,
        reason: doc.deletionReason || '',
        summaryLines: [
          `Date: ${doc.dateKey || ''}`,
          `KM: ${doc.totalKm || 0} km`,
          doc.deletionReason ? `Reason: ${doc.deletionReason}` : ''
        ],
        snapshot: doc
      });
      res.json({ success: true, deleted: true, message: 'KM deletion request approved and trip removed' });
      return;
    }

    await withTenant(located.tenant, async () => {
      doc.deletionRequested = false;
      doc.deletionReason = '';
      doc.deletionRequestedById = null;
      doc.deletionRequestedByName = '';
      doc.deletionRequestedAt = null;
      await doc.save();
    });
    res.json({ success: true, deleted: false, log: doc, message: 'KM deletion request rejected' });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Direct hard delete of unpaid KM trip (Admin / Full Access only; Collection Staff must use request-delete before approval)
router.delete('/:id', async (req: Request, res: Response) => {
  try {
    if (!isManagerOrAdminRole(req.user?.role)) {
      res.status(403).json({
        success: false,
        message: 'Staff cannot delete KM trips directly. Please submit a deletion request before approval.'
      });
      return;
    }
    const located = await findTenantForId<any>(() => KmLog.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'KM trip not found' });
      return;
    }
    const doc = located.doc;
    if (!assertBranchActionPermission(req, res, 'km-tracker', 'DELETE', doc.branchId)) return;
    if (doc.status === 'PAID') {
      res.status(400).json({ success: false, message: 'Paid KM trips cannot be deleted' });
      return;
    }

    await withTenant(located.tenant, () => KmLog.findByIdAndDelete(doc._id));
    await archiveDeletedRecord({
      tenant: located.tenant,
      branchId: doc.branchId,
      sourcePage: 'KM Tracker',
      entityType: 'KM_LOG',
      originalId: doc._id,
      recordLabel: `${doc.staffName || 'Staff'} Trip #${doc.tripNumber || 1} (${doc.totalKm || 0} km)`,
      req,
      summaryLines: [
        `Date: ${doc.dateKey || ''}`,
        `KM: ${doc.totalKm || 0} km`
      ],
      snapshot: doc
    });
    res.json({ success: true, message: 'KM trip entry deleted' });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
