import { Router, Request, Response } from 'express';
import mongoose from 'mongoose';
import { Expense } from '../models/Expense';
import { KmLog } from '../models/KmLog';
import { Branch } from '../models/Branch';
import { Settings } from '../models/Settings';
import { User } from '../models/User';
import { recordCashbookEntry } from '../services/cashbookService';
import { getFinancialYearBounds, getNextVoucherNumber } from '../services/expenseService';
import { invalidateLedgerCache } from './cashbookRoutes';
import { authenticate } from '../middleware/auth';
import {
  assertBranchActionPermission,
  enforceBranchScope,
  getRequestTargetBranchId,
  requirePagePermission
} from '../middleware/roles';
import { getAllTenantTargets, withTenant, withPrimary } from '../config/tenantContext';
import { attachBranchRef, findTenantForId, mapAcrossUserBranches, resolveScopedBranchId } from '../utils/branchScope';
import { getIstTodayNoonUtc } from '../utils/dateUtils';
import { archiveDeletedRecord, formatAuditFieldValue } from '../utils/auditLogger';
import { resolveStaffAssignment } from '../utils/entitySyncHelpers';
import { createNotification } from '../services/notificationService';

const router = Router();

const getExpenseIstDayKey = (dt: any): string => {
  if (!dt) return '';
  const d = new Date(dt);
  if (isNaN(d.getTime())) return '';
  return new Date(d.getTime() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
};

const parseExpenseDateInput = (raw: any): Date => {
  if (!raw) return getIstTodayNoonUtc();
  const s = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return new Date(`${s}T12:00:00.000Z`);
  }
  const d = new Date(s);
  return isNaN(d.getTime()) ? getIstTodayNoonUtc() : d;
};

const sortCategories = (cats: any[]): string[] =>
  Array.from(
    new Set(
      (cats || [])
        .map((c: any) => String(c || '').trim().toUpperCase())
        .filter(Boolean)
    )
  ).sort((a, b) => a.localeCompare(b));

async function getOrInitExpenseCategories(): Promise<string[]> {
  let settings = await Settings.findOne({ branchId: null });
  if (!settings || !settings.expenseCategoriesInitialized) {
    const catLists = await Promise.all(
      getAllTenantTargets().map((t) => withTenant(t.key, () => Expense.distinct('category')).catch(() => []))
    );
    const sorted = sortCategories(catLists.flat());
    settings = await Settings.findOneAndUpdate(
      { branchId: null },
      { $set: { expenseCategories: sorted, expenseCategoriesInitialized: true } },
      { upsert: true, new: true }
    );
  }
  return sortCategories(Array.isArray(settings?.expenseCategories) ? settings!.expenseCategories : []);
}

router.use(authenticate);
router.use(enforceBranchScope);
router.use(requirePagePermission('expenses', 'VIEW'));

router.param('id', (_req: Request, res: Response, next, idVal) => {
  if (!mongoose.Types.ObjectId.isValid(String(idVal))) {
    res.status(400).json({ success: false, message: 'Invalid expense ID format' });
    return;
  }
  next();
});

router.get('/categories', async (_req: Request, res: Response) => {
  try {
    const categories = await getOrInitExpenseCategories();
    res.json({ success: true, categories });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.post('/categories', requirePagePermission('expenses', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const cleanName = String(req.body?.name || '').trim().toUpperCase();
    if (!cleanName) {
      res.status(400).json({ success: false, message: 'Category name is required' });
      return;
    }
    const existing = await getOrInitExpenseCategories();
    if (existing.includes(cleanName)) {
      res.status(409).json({ success: false, message: `Expense category "${cleanName}" already exists` });
      return;
    }
    const categories = sortCategories([...existing, cleanName]);
    await Settings.findOneAndUpdate(
      { branchId: null },
      { $set: { expenseCategories: categories, expenseCategoriesInitialized: true } },
      { upsert: true, new: true }
    );
    res.status(201).json({ success: true, category: cleanName, categories });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.delete('/categories', requirePagePermission('expenses', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const cleanName = String(req.body?.name || req.query?.name || '').trim().toUpperCase();
    if (!cleanName) {
      res.status(400).json({ success: false, message: 'Category name is required' });
      return;
    }
    const existing = await getOrInitExpenseCategories();
    if (!existing.includes(cleanName)) {
      res.status(404).json({ success: false, message: 'Category not found' });
      return;
    }
    if (existing.length <= 1) {
      res.status(400).json({ success: false, message: 'At least one expense category must remain' });
      return;
    }
    const remaining = sortCategories(existing.filter(c => c !== cleanName));
    const updated = await Settings.findOneAndUpdate(
      { branchId: null },
      { $set: { expenseCategories: remaining, expenseCategoriesInitialized: true } },
      { new: true }
    );
    await archiveDeletedRecord({
      tenant: '',
      branchId: null,
      sourcePage: 'Expenses',
      entityType: 'EXPENSE_CATEGORY',
      originalId: cleanName,
      recordLabel: cleanName,
      req,
      summaryLines: [`Removed expense category "${cleanName}"`],
      snapshot: { name: cleanName, remainingCategories: remaining }
    });
    res.json({
      success: true,
      removed: cleanName,
      categories: sortCategories(updated?.expenseCategories || remaining),
      message: `Category "${cleanName}" removed`
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/', async (req: Request, res: Response) => {
  try {
    const {
      branchId,
      category,
      startDate,
      endDate,
      status,
      date,
      search,
      sortCol = 'date',
      sortDir = 'desc',
      page,
      limit
    } = req.query;
    const baseQuery: any = {};

    if (category && String(category).trim().toUpperCase() !== 'ALL') {
      const catEsc = String(category).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      baseQuery.category = new RegExp(`^${catEsc}$`, 'i');
    }
    if (status && String(status).trim().toUpperCase() !== 'ALL') baseQuery.status = status;

    if (date && /^\d{4}-\d{2}-\d{2}$/.test(String(date).trim())) {
      const dKey = String(date).trim();
      baseQuery.expenseDate = {
        $gte: new Date(`${dKey}T00:00:00+05:30`),
        $lte: new Date(`${dKey}T23:59:59.999+05:30`)
      };
    } else if (startDate || endDate) {
      baseQuery.expenseDate = {};
      if (startDate) {
        const parsedStart = new Date(String(startDate).includes('T') ? String(startDate) : `${String(startDate).trim()}T00:00:00.000Z`);
        if (isNaN(parsedStart.getTime())) {
          res.status(400).json({ success: false, message: 'Invalid startDate query parameter' });
          return;
        }
        baseQuery.expenseDate.$gte = parsedStart;
      }
      if (endDate) {
        const parsedEnd = new Date(String(endDate).includes('T') ? String(endDate) : `${String(endDate).trim()}T23:59:59.999Z`);
        if (isNaN(parsedEnd.getTime())) {
          res.status(400).json({ success: false, message: 'Invalid endDate query parameter' });
          return;
        }
        baseQuery.expenseDate.$lte = parsedEnd;
      }
    }

    if (search && String(search).trim()) {
      const sTrim = String(search).trim();
      const rx = new RegExp(sTrim.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      const amtNum = /^-?\d+(\.\d+)?$/.test(sTrim) ? Number(sTrim) : null;
      baseQuery.$or = [
        { voucherNumber: rx },
        { billRef: rx },
        { description: rx },
        { staffName: rx },
        { category: rx },
        { paymentMethod: rx },
        ...(amtNum !== null ? [{ amount: amtNum }, { amount: -Math.abs(amtNum) }] : [])
      ];
    }

    const dir: 1 | -1 = String(sortDir).toLowerCase() === 'asc' ? 1 : -1;
    const sCol = String(sortCol || 'date');
    const sortObj: Record<string, 1 | -1> =
      sCol === 'voucherNumber' ? { voucherNumber: dir }
      : sCol === 'billRef' ? { billRef: dir }
      : sCol === 'category' ? { category: dir, expenseDate: -1 }
      : sCol === 'staff' ? { staffName: dir, expenseDate: -1 }
      : sCol === 'amount' ? { amount: dir, expenseDate: -1 }
      : sCol === 'status' ? { status: dir, expenseDate: -1 }
      : sCol === 'description' ? { description: dir, expenseDate: -1 }
      : { expenseDate: dir, createdAt: dir };
    const useNumericCollation = sCol === 'voucherNumber' || sCol === 'billRef';

    const wantsPagination = page !== undefined || limit !== undefined;
    const p = Math.max(1, parseInt(String(page || '1'), 10) || 1);
    const l = !limit || String(limit).toUpperCase() === 'ALL'
      ? 10000
      : Math.max(1, parseInt(String(limit), 10) || 50);
    const skip = (p - 1) * l;
    const targetBranchId = resolveScopedBranchId(req, branchId, 'expenses');
    const isConsolidated = !targetBranchId;

    if (!wantsPagination) {
      const perBranch = await mapAcrossUserBranches(req, branchId, 'expenses', async (branch) => {
        const query: any = { ...baseQuery };
        if (branch._id) query.branchId = branch._id;
        const list = await Expense.find(query)
          .populate('branchId', 'name code')
          .populate('staffId', 'name username')
          .populate('approvedById', 'name')
          .sort({ expenseDate: -1 })
          .lean();
        return list.map((e: any) => attachBranchRef(e, branch));
      });

      const expenses = perBranch
        .flat()
        .sort((a: any, b: any) => new Date(b.expenseDate || 0).getTime() - new Date(a.expenseDate || 0).getTime());

      const totalAmount = expenses.reduce((sum: number, e: any) => sum + (e.status === 'REJECTED' ? 0 : (e.amount || 0)), 0);
      res.json({ success: true, expenses, totalAmount });
      return;
    }

    const perBranchPaged = await mapAcrossUserBranches(req, branchId, 'expenses', async (branch) => {
      const query: any = { ...baseQuery };
      if (branch._id) query.branchId = branch._id;
      const matchQuery: any = { ...query };
      if (branch._id && mongoose.Types.ObjectId.isValid(String(branch._id))) {
        matchQuery.branchId = new mongoose.Types.ObjectId(String(branch._id));
      }

      const cursor = Expense.find(query)
        .populate('branchId', 'name code')
        .populate('staffId', 'name username')
        .populate('approvedById', 'name')
        .sort(sortObj);
      if (useNumericCollation) cursor.collation({ locale: 'en_US', numericOrdering: true });

      const [aggRes, list] = await Promise.all([
        Expense.aggregate([
          { $match: matchQuery },
          {
            $group: {
              _id: null,
              totalCount: { $sum: 1 },
              totalAmount: {
                $sum: {
                  $cond: [{ $eq: ['$status', 'REJECTED'] }, 0, { $ifNull: ['$amount', 0] }]
                }
              },
              drTotal: {
                $sum: {
                  $cond: [
                    { $or: [{ $eq: ['$status', 'REJECTED'] }, { $lt: [{ $ifNull: ['$amount', 0] }, 0] }] },
                    0,
                    { $ifNull: ['$amount', 0] }
                  ]
                }
              },
              drCount: {
                $sum: {
                  $cond: [
                    { $or: [{ $eq: ['$status', 'REJECTED'] }, { $lt: [{ $ifNull: ['$amount', 0] }, 0] }] },
                    0,
                    1
                  ]
                }
              },
              crTotal: {
                $sum: {
                  $cond: [
                    { $and: [{ $ne: ['$status', 'REJECTED'] }, { $lt: [{ $ifNull: ['$amount', 0] }, 0] }] },
                    { $abs: '$amount' },
                    0
                  ]
                }
              },
              crCount: {
                $sum: {
                  $cond: [
                    { $and: [{ $ne: ['$status', 'REJECTED'] }, { $lt: [{ $ifNull: ['$amount', 0] }, 0] }] },
                    1,
                    0
                  ]
                }
              }
            }
          }
        ]),
        cursor
          .skip(isConsolidated ? 0 : skip)
          .limit(isConsolidated ? skip + l : l)
          .lean()
      ]);

      const agg = aggRes[0] || {
        totalCount: 0,
        totalAmount: 0,
        drTotal: 0,
        drCount: 0,
        crTotal: 0,
        crCount: 0
      };
      return {
        agg,
        expenses: list.map((e: any) => attachBranchRef(e, branch))
      };
    });

    const summary = perBranchPaged.reduce(
      (acc, item) => {
        acc.totalCount += Number(item.agg.totalCount || 0);
        acc.netTotal += Number(item.agg.totalAmount || 0);
        acc.drTotal += Number(item.agg.drTotal || 0);
        acc.drCount += Number(item.agg.drCount || 0);
        acc.crTotal += Number(item.agg.crTotal || 0);
        acc.crCount += Number(item.agg.crCount || 0);
        return acc;
      },
      { totalCount: 0, netTotal: 0, drTotal: 0, drCount: 0, crTotal: 0, crCount: 0 }
    );

    let expenses = perBranchPaged.flatMap(item => item.expenses);
    if (perBranchPaged.length > 1) {
      expenses.sort((a: any, b: any) => {
        let cmp = 0;
        if (sCol === 'voucherNumber') cmp = String(a.voucherNumber || '').localeCompare(String(b.voucherNumber || ''), undefined, { numeric: true });
        else if (sCol === 'billRef') cmp = String(a.billRef || '').localeCompare(String(b.billRef || ''), undefined, { numeric: true });
        else if (sCol === 'category') cmp = String(a.category || '').localeCompare(String(b.category || ''));
        else if (sCol === 'staff') cmp = String(a.staffName || '').localeCompare(String(b.staffName || ''));
        else if (sCol === 'amount') cmp = (Number(a.amount) || 0) - (Number(b.amount) || 0);
        else if (sCol === 'status') cmp = String(a.status || '').localeCompare(String(b.status || ''));
        else if (sCol === 'description') cmp = String(a.description || '').localeCompare(String(b.description || ''));
        else cmp = new Date(a.expenseDate || 0).getTime() - new Date(b.expenseDate || 0).getTime();
        return dir === 1 ? cmp : -cmp;
      });
      expenses = expenses.slice(skip, skip + l);
    }

    res.json({
      success: true,
      expenses,
      totalAmount: summary.netTotal,
      summary,
      pagination: {
        page: p,
        limit: l,
        total: summary.totalCount,
        pages: Math.max(1, Math.ceil(summary.totalCount / l))
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Create operating expense or travel KM claim (Requires DELETE permission)
router.post('/', requirePagePermission('expenses', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const {
      category,
      amount,
      description,
      billRef,
      isTravelKM,
      travelKM,
      fuelRate: customFuelRate,
      staffId,
      staffName: customStaffName,
      paymentMethod = 'CASH',
      expenseDate,
      voucherType: reqVoucherType
    } = req.body;
    const reqTarget = getRequestTargetBranchId(req);
    const branchId = (reqTarget && reqTarget !== 'ALL' ? reqTarget : '') || req.user?.branchId;

    if (!branchId || !category) {
      res.status(400).json({ success: false, message: 'Branch and category are required' });
      return;
    }
    if (!assertBranchActionPermission(req, res, 'expenses', 'EDIT', branchId)) return;

    let finalAmount = parseFloat(amount);
    let fuelRate = parseFloat(customFuelRate) || 0;
    let travelDistance = parseFloat(travelKM) || 0;

    if (!Number.isFinite(finalAmount) || finalAmount === 0) {
      res.status(400).json({ success: false, message: 'Expense amount cannot be zero' });
      return;
    }

    if (reqVoucherType === 'CR' && finalAmount > 0) {
      finalAmount = -Math.abs(finalAmount);
    } else if (reqVoucherType === 'DR' && finalAmount < 0) {
      finalAmount = Math.abs(finalAmount);
    }

    const vchType: 'DR' | 'CR' = finalAmount < 0 ? 'CR' : 'DR';
    const resolvedExpenseDate = parseExpenseDateInput(expenseDate);
    const expDayKey = getExpenseIstDayKey(resolvedExpenseDate);
    const todayDayKey = getExpenseIstDayKey(getIstTodayNoonUtc());
    const isBackdated = Boolean(expDayKey && todayDayKey && expDayKey < todayDayKey);
    const actorRole = req.user?.role || '';

    if (isBackdated && actorRole !== 'MAIN_ADMIN' && actorRole !== 'BRANCH_ADMIN') {
      res.status(403).json({
        success: false,
        message: `Forbidden: Previous-day expenses (${expDayKey}) can only be raised by Branch Admin (for Main Admin approval) or Main Admin directly.`
      });
      return;
    }

    const initialStatus: 'PENDING' | 'APPROVED' =
      isBackdated && actorRole === 'BRANCH_ADMIN' ? 'PENDING' : 'APPROVED';

    // Determine staff assignment
    let assignedStaffId: any = req.user?.id || null;
    let assignedStaffName = req.user?.name || '';
    const cleanCreateStaffId = (staffId === 'undefined' || staffId === 'null') ? '' : staffId;

    if (cleanCreateStaffId !== undefined && cleanCreateStaffId !== null && String(cleanCreateStaffId).trim() !== '') {
      const staffRes = await resolveStaffAssignment({
        branchId,
        staffId: cleanCreateStaffId,
        staffName: customStaffName
      });
      if (!staffRes.ok) {
        res.status(staffRes.errorStatus).json({ success: false, message: staffRes.errorMessage });
        return;
      }
      assignedStaffId = staffRes.staffId;
      assignedStaffName = staffRes.staffName;
    } else if (customStaffName !== undefined) {
      const trimmedCustomName = String(customStaffName || '').trim();
      if (trimmedCustomName) {
        const staffRes = await resolveStaffAssignment({
          branchId,
          staffId: undefined,
          staffName: trimmedCustomName
        });
        if (!staffRes.ok) {
          res.status(staffRes.errorStatus).json({ success: false, message: staffRes.errorMessage });
          return;
        }
        assignedStaffId = staffRes.staffId;
        assignedStaffName = staffRes.staffName;
      } else {
        assignedStaffId = null;
        assignedStaffName = '';
      }
    } else if (staffId === null || staffId === '') {
      assignedStaffId = null;
      assignedStaffName = '';
    }

    const branch = await withPrimary(() => Branch.findById(branchId).lean());
    if (vchType === 'DR' && initialStatus === 'APPROVED') {
      const availableBal = paymentMethod === 'CASH'
        ? Number((branch as any)?.cashBalance || 0)
        : Number((branch as any)?.bankBalance || 0);
      if (finalAmount > availableBal) {
        res.status(400).json({
          success: false,
          message: `Insufficient branch ${paymentMethod === 'CASH' ? 'vault cash' : 'bank'} balance. Available: ₹${availableBal.toLocaleString('en-IN')}, Requested: ₹${finalAmount.toLocaleString('en-IN')}.`
        });
        return;
      }
    }
    const bCode = (branch?.code || 'PP').trim().toUpperCase();
    const expense = await withTenant(String(branchId), async () => {
      const voucherNumber = await getNextVoucherNumber(bCode, vchType, resolvedExpenseDate);

      const created = await Expense.create({
        voucherNumber,
        voucherType: vchType,
        branchId,
        expenseDate: resolvedExpenseDate,
        category: category.trim(),
        amount: finalAmount,
        billRef: billRef || '',
        description: description || '',
        travelKM: travelDistance,
        fuelRate,
        staffId: assignedStaffId,
        staffName: assignedStaffName,
        paymentMethod,
        status: initialStatus,
        approvedById: initialStatus === 'APPROVED' ? (req.user?.id || null) : null,
        isBackdatedRequest: isBackdated,
        requestedById: req.user?.id || null,
        requestedByName: req.user?.name || req.user?.username || ''
      });

      // If auto-approved, record cashbook entry (Credit for negative/inflow, Debit for positive/outflow)
      if (created.status === 'APPROVED') {
        const isCreditInflow = created.amount < 0;
        const txType = isCreditInflow ? 'CREDIT' : 'DEBIT';
        const txAmount = Math.abs(created.amount);

        await recordCashbookEntry({
          branchId,
          transactionDate: created.expenseDate,
          type: txType,
          accountType: paymentMethod,
          category: created.category,
          amount: txAmount,
          vNo: created.voucherNumber || billRef || '',
          relatedEntityType: 'EXPENSE',
          relatedEntityId: created._id,
          description: created.description || (isCreditInflow ? `Credit recovery for ${created.category}` : `Expense for ${created.category}`),
          createdById: req.user?.id
        });
        await invalidateLedgerCache(
          branchId,
          created.expenseDate,
          /^INTEREST[\s_]*DISCOUNT/i.test(String(created.category || '')) ? ['cashbook', 'interest'] : ['cashbook']
        );
      }

      return created;
    });

    if (isBackdated && expense.status === 'PENDING') {
      await createNotification({
        recipientRoles: ['MAIN_ADMIN'],
        recipientBranchId: branchId,
        type: 'SYSTEM',
        title: `Previous-Day Expense Approval (${expDayKey})`,
        message: `${req.user?.name || 'Branch Admin'} raised a previous-day ${vchType} expense (${expDayKey}) of ₹${Math.abs(finalAmount).toLocaleString('en-IN')} (${expense.category}) for ${branch?.name || bCode}.`,
        link: '/expenses'
      }).catch(() => {});
    }

    res.status(201).json({
      success: true,
      expense,
      pendingApproval: expense.status === 'PENDING',
      message: expense.status === 'PENDING'
        ? `Previous-day expense (${expDayKey}) submitted for Main Admin approval.`
        : undefined
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Approve pending staff expense claim (Requires EDIT permission)
router.put('/:id/approve', requirePagePermission('expenses', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const located = await findTenantForId<any>(() => Expense.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Expense not found' });
      return;
    }
    const expense: any = located.doc;

    if (!assertBranchActionPermission(req, res, 'expenses', 'EDIT', expense.branchId)) return;

    if (expense.status === 'APPROVED') {
      res.status(400).json({ success: false, message: 'Expense already approved' });
      return;
    }

    const expDayKey = getExpenseIstDayKey(expense.expenseDate);
    const todayDayKey = getExpenseIstDayKey(getIstTodayNoonUtc());
    const isBackdatedExpense = Boolean(
      expense.isBackdatedRequest || (expDayKey && todayDayKey && expDayKey < todayDayKey)
    );
    if (isBackdatedExpense && req.user?.role !== 'MAIN_ADMIN') {
      res.status(403).json({
        success: false,
        message: 'Forbidden: Only Main Admin can approve previous-day expense requests.'
      });
      return;
    }

    if (expense.amount > 0) {
      const brDoc = await withPrimary(() => Branch.findById(expense.branchId).lean());
      const availableBal = expense.paymentMethod === 'CASH'
        ? Number((brDoc as any)?.cashBalance || 0)
        : Number((brDoc as any)?.bankBalance || 0);
      if (expense.amount > availableBal) {
        res.status(400).json({
          success: false,
          message: `Insufficient branch ${expense.paymentMethod === 'CASH' ? 'vault cash' : 'bank'} balance to approve expense. Available: ₹${availableBal.toLocaleString('en-IN')}, Required: ₹${expense.amount.toLocaleString('en-IN')}.`
        });
        return;
      }
    }

    await withTenant(located.tenant, async () => {
      expense.status = 'APPROVED';
      expense.approvedById = req.user?.id as any;
      await expense.save();

      const isCreditInflow = expense.amount < 0;
      const txType = isCreditInflow ? 'CREDIT' : 'DEBIT';
      const txAmount = Math.abs(expense.amount);

      await recordCashbookEntry({
        branchId: expense.branchId,
        transactionDate: expense.expenseDate,
        type: txType,
        accountType: expense.paymentMethod,
        category: expense.category,
        amount: txAmount,
        vNo: expense.voucherNumber || expense.billRef || '',
        relatedEntityType: 'EXPENSE',
        relatedEntityId: expense._id,
        description: `Approved ${isCreditInflow ? 'recovery credit' : 'expense'}: ${expense.description}`,
        createdById: req.user?.id
      });
      await invalidateLedgerCache(
        expense.branchId,
        expense.expenseDate,
        /^INTEREST[\s_]*DISCOUNT/i.test(String(expense.category || '')) ? ['cashbook', 'interest'] : ['cashbook']
      );
    });

    if (expense.requestedById) {
      await createNotification({
        recipientUserId: expense.requestedById,
        recipientBranchId: expense.branchId,
        type: 'SYSTEM',
        title: `Previous-Day Expense Approved (${expDayKey})`,
        message: `${req.user?.name || 'Main Admin'} approved your ${expDayKey} expense of ₹${Math.abs(expense.amount).toLocaleString('en-IN')} (${expense.category}).`,
        link: '/expenses'
      }).catch(() => {});
    }

    res.json({ success: true, expense, message: 'Expense approved and cashbook updated' });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Reject pending expense / previous-day expense request
router.put('/:id/reject', requirePagePermission('expenses', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const located = await findTenantForId<any>(() => Expense.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Expense not found' });
      return;
    }
    const expense: any = located.doc;
    if (!assertBranchActionPermission(req, res, 'expenses', 'EDIT', expense.branchId)) return;

    const expDayKey = getExpenseIstDayKey(expense.expenseDate);
    const todayDayKey = getExpenseIstDayKey(getIstTodayNoonUtc());
    const isBackdatedExpense = Boolean(
      expense.isBackdatedRequest || (expDayKey && todayDayKey && expDayKey < todayDayKey)
    );
    if (isBackdatedExpense && req.user?.role !== 'MAIN_ADMIN') {
      res.status(403).json({
        success: false,
        message: 'Forbidden: Only Main Admin can reject previous-day expense requests.'
      });
      return;
    }
    if (expense.status !== 'PENDING') {
      res.status(400).json({ success: false, message: `Expense is already ${expense.status}` });
      return;
    }

    const reason = String(req.body?.reason || '').trim();
    await withTenant(located.tenant, async () => {
      expense.status = 'REJECTED';
      expense.rejectedById = req.user?.id as any;
      expense.rejectedAt = new Date();
      expense.rejectionReason = reason;
      await expense.save();
    });

    if (expense.requestedById) {
      await createNotification({
        recipientUserId: expense.requestedById,
        recipientBranchId: expense.branchId,
        type: 'SYSTEM',
        title: `Previous-Day Expense Rejected (${expDayKey})`,
        message: `${req.user?.name || 'Main Admin'} rejected your ${expDayKey} expense of ₹${Math.abs(expense.amount).toLocaleString('en-IN')} (${expense.category}).${reason ? ` Reason: ${reason}` : ''}`,
        link: '/expenses'
      }).catch(() => {});
    }

    res.json({ success: true, expense, message: 'Expense request rejected' });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Update expense (Requires EDIT permission)
router.put('/:id', requirePagePermission('expenses', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const located = await findTenantForId<any>(() => Expense.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Expense not found' });
      return;
    }
    const expense: any = located.doc;

    if (!assertBranchActionPermission(req, res, 'expenses', 'EDIT', expense.branchId)) return;

    const wasApproved = expense.status === 'APPROVED';
    const oldAmount = expense.amount;
    const oldMethod = expense.paymentMethod;
    const oldBillRef = expense.billRef || '';
    const oldExpenseDate = expense.expenseDate;
    const oldVchType: 'DR' | 'CR' = oldAmount < 0 ? 'CR' : 'DR';
    const oldFyKey = getFinancialYearBounds(expense.expenseDate).fyKey;

    const { category, amount, billRef, description, travelKM, fuelRate, staffId, staffName, paymentMethod, status, expenseDate, voucherType } = req.body;

    const hasLinkedKm = await withTenant(located.tenant, () => KmLog.exists({ expenseId: expense._id }));
    if (hasLinkedKm && (amount !== undefined || paymentMethod !== undefined || status !== undefined || voucherType !== undefined)) {
      res.status(400).json({
        success: false,
        message: 'Cannot edit amount, payment method, or status of a KM-linked fuel payout voucher. Delete this expense instead to revert the KM trips to APPROVED.'
      });
      return;
    }
    if (amount !== undefined) {
      let numAmt = Number(amount);
      if (!Number.isFinite(numAmt) || numAmt === 0) {
        res.status(400).json({ success: false, message: 'Expense amount must be a valid non-zero number' });
        return;
      }
      if (voucherType === 'CR') numAmt = -Math.abs(numAmt);
      else if (voucherType === 'DR') numAmt = Math.abs(numAmt);
      expense.amount = numAmt;
    } else if (voucherType === 'CR' && expense.amount > 0) {
      expense.amount = -Math.abs(expense.amount);
    } else if (voucherType === 'DR' && expense.amount < 0) {
      expense.amount = Math.abs(expense.amount);
    }
    if (expenseDate) {
      const parsedNewDate = parseExpenseDateInput(expenseDate);
      const nextDayKey = getExpenseIstDayKey(parsedNewDate);
      const todayKey = getExpenseIstDayKey(getIstTodayNoonUtc());
      if (nextDayKey && todayKey && nextDayKey < todayKey && req.user?.role !== 'MAIN_ADMIN' && req.user?.role !== 'BRANCH_ADMIN') {
        res.status(403).json({
          success: false,
          message: 'Forbidden: Only Branch Admin (with approval) or Main Admin can set a previous-day expense date.'
        });
        return;
      }
      expense.expenseDate = parsedNewDate;
    }

    const effectiveDayKey = getExpenseIstDayKey(expense.expenseDate);
    const curTodayKey = getExpenseIstDayKey(getIstTodayNoonUtc());
    const effectiveIsBackdated = Boolean(
      expense.isBackdatedRequest || (effectiveDayKey && curTodayKey && effectiveDayKey < curTodayKey)
    );
    const nextMethod = paymentMethod || expense.paymentMethod;
    const nextStatus = status || expense.status;
    if (nextStatus === 'APPROVED' && expense.status !== 'APPROVED' && effectiveIsBackdated && req.user?.role !== 'MAIN_ADMIN') {
      res.status(403).json({
        success: false,
        message: 'Forbidden: Only Main Admin can approve previous-day expenses.'
      });
      return;
    }
    if (nextStatus === 'APPROVED' && expense.amount > 0) {
      const brDoc = await withPrimary(() => Branch.findById(expense.branchId).lean());
      let availableBal = nextMethod === 'CASH'
        ? Number((brDoc as any)?.cashBalance || 0)
        : Number((brDoc as any)?.bankBalance || 0);
      if (wasApproved) {
        const oldWasCash = oldMethod === 'CASH';
        const nextIsCash = nextMethod === 'CASH';
        if (oldWasCash === nextIsCash) {
          availableBal += oldAmount < 0 ? -Math.abs(oldAmount) : Math.abs(oldAmount);
        }
      }
      if (expense.amount > availableBal) {
        res.status(400).json({
          success: false,
          message: `Insufficient branch ${nextMethod === 'CASH' ? 'vault cash' : 'bank'} balance. Available: ₹${availableBal.toLocaleString('en-IN')}, Required: ₹${expense.amount.toLocaleString('en-IN')}.`
        });
        return;
      }
    }

    const newVchType: 'DR' | 'CR' = expense.amount < 0 ? 'CR' : 'DR';
    const newFyKey = getFinancialYearBounds(expense.expenseDate).fyKey;
    expense.voucherType = newVchType;
    await withTenant(located.tenant, async () => {
      if (!expense.voucherNumber || newVchType !== oldVchType || newFyKey !== oldFyKey) {
        const br = await withPrimary(() => Branch.findById(expense.branchId).select('code').lean());
        const bCode = (br?.code || 'PP').trim().toUpperCase();
        expense.voucherNumber = await getNextVoucherNumber(bCode, newVchType, expense.expenseDate);
      }
      if (category) expense.category = category;
      if (billRef !== undefined) expense.billRef = billRef;
      if (description !== undefined) expense.description = description;
      if (travelKM !== undefined) expense.travelKM = Number(travelKM);
      if (fuelRate !== undefined) expense.fuelRate = Number(fuelRate);
      const cleanEditStaffId = (staffId === 'undefined' || staffId === 'null') ? '' : staffId;
      if (cleanEditStaffId !== undefined || staffName !== undefined) {
        const staffRes = await resolveStaffAssignment({
          branchId: expense.branchId,
          staffId: cleanEditStaffId,
          staffName
        });
        if (!staffRes.ok) {
          const err: any = new Error(staffRes.errorMessage);
          err.statusCode = staffRes.errorStatus;
          throw err;
        }
        if (staffRes.hasChange) {
          expense.staffId = staffRes.staffId;
          expense.staffName = staffRes.staffName;
        }
      }
      if (paymentMethod) expense.paymentMethod = paymentMethod;
      if (status) {
        expense.status = status;
        if (status === 'APPROVED' && !expense.approvedById) {
          expense.approvedById = req.user?.id as any;
        }
      }

      if (wasApproved) {
        const { CashTransaction } = await import('../models/CashTransaction');
        await CashTransaction.deleteMany({
          $or: [
            { relatedEntityId: expense._id },
            { relatedEntityType: 'EXPENSE', vNo: oldBillRef || '__NO_REF__', amount: Math.abs(oldAmount), branchId: expense.branchId }
          ]
        });
        const branch = await withPrimary(() => Branch.findById(expense.branchId));
        if (branch) {
          const wasCreditInflow = oldAmount < 0;
          const delta = wasCreditInflow ? -Math.abs(oldAmount) : Math.abs(oldAmount);
          if (oldMethod === 'CASH') branch.cashBalance += delta;
          else branch.bankBalance += delta;
          await branch.save();
        }
      }

      if (expense.status === 'APPROVED') {
        const isCreditInflow = expense.amount < 0;
        await recordCashbookEntry({
          branchId: expense.branchId,
          transactionDate: expense.expenseDate,
          type: isCreditInflow ? 'CREDIT' : 'DEBIT',
          accountType: expense.paymentMethod,
          category: expense.category,
          amount: Math.abs(expense.amount),
          vNo: expense.voucherNumber || expense.billRef || '',
          relatedEntityType: 'EXPENSE',
          relatedEntityId: expense._id,
          description: expense.description || (isCreditInflow ? `Credit recovery for ${expense.category}` : `Expense for ${expense.category}`),
          createdById: req.user?.id
        });
      }

      await expense.save();

      if (wasApproved || expense.status === 'APPROVED') {
        const minDate = oldExpenseDate && new Date(oldExpenseDate) < new Date(expense.expenseDate)
          ? oldExpenseDate
          : expense.expenseDate;
        await invalidateLedgerCache(
          expense.branchId,
          minDate,
          /^INTEREST[\s_]*DISCOUNT/i.test(String(expense.category || '')) ? ['cashbook', 'interest'] : ['cashbook']
        );
      }
    });

    res.json({ success: true, expense, message: 'Expense updated successfully' });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// Delete expense (Requires DELETE permission)
router.delete('/:id', requirePagePermission('expenses', 'DELETE'), async (req: Request, res: Response) => {
  try {
    const located = await findTenantForId<any>(() => Expense.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Expense not found' });
      return;
    }
    const expense: any = located.doc;
    if (!assertBranchActionPermission(req, res, 'expenses', 'DELETE', expense.branchId)) return;

    await withTenant(located.tenant, async () => {
      const { CashTransaction } = await import('../models/CashTransaction');
      await CashTransaction.deleteMany({
        $or: [
          { relatedEntityId: expense._id },
          { relatedEntityType: 'EXPENSE', vNo: expense.billRef || '__NO_REF__', amount: Math.abs(expense.amount), branchId: expense.branchId }
        ]
      });

      if (expense.status === 'APPROVED') {
        const branch = await withPrimary(() => Branch.findById(expense.branchId));
        if (branch) {
          const isCreditInflow = expense.amount < 0;
          const delta = isCreditInflow ? -Math.abs(expense.amount) : Math.abs(expense.amount);
          if (expense.paymentMethod === 'CASH') {
            branch.cashBalance += delta;
          } else {
            branch.bankBalance += delta;
          }
          await branch.save();
        }
      }

      await Expense.findByIdAndDelete(req.params.id);
      await KmLog.updateMany(
        { expenseId: expense._id },
        {
          $set: {
            status: 'APPROVED',
            ratePerKm: 0,
            payoutAmount: 0,
            expenseId: null,
            voucherNumber: '',
            paymentMethod: '',
            paidById: null,
            paidByName: '',
            paidAt: null
          }
        }
      );
      await invalidateLedgerCache(
        expense.branchId,
        expense.expenseDate,
        /^INTEREST[\s_]*DISCOUNT/i.test(String(expense.category || '')) ? ['cashbook', 'interest'] : ['cashbook']
      );
    });
    await archiveDeletedRecord({
      tenant: located.tenant,
      branchId: expense.branchId,
      sourcePage: 'Expenses',
      entityType: 'EXPENSE',
      originalId: expense._id,
      recordLabel: `${expense.category || 'Expense'}${expense.billRef ? ` (${expense.billRef})` : ''}`,
      req,
      amount: Math.abs(Number(expense.amount || 0)),
      reason: expense.description || '',
      summaryLines: [
        `Amount: ${formatAuditFieldValue(expense.amount, 'currency')}`,
        `Mode: ${expense.paymentMethod || 'CASH'} • Date: ${formatAuditFieldValue(expense.expenseDate, 'date')}`,
        expense.description ? `Description: ${expense.description}` : ''
      ],
      snapshot: expense
    });
    res.json({ success: true, message: `Expense of ₹${expense.amount} (${expense.category}) deleted successfully` });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
