import { Router, Request, Response } from 'express';
import mongoose from 'mongoose';
import { Branch } from '../models/Branch';
import { User } from '../models/User';
import { Loan } from '../models/Loan';
import { Customer } from '../models/Customer';
import { authenticate } from '../middleware/auth';
import { assertBranchActionPermission, requirePagePermission } from '../middleware/roles';
import { invalidateDashboardCache } from './dashboardRoutes';
import { invalidateBranchScopeCache } from '../utils/branchScope';
import { registerSecondaryBranchId, withTenant } from '../config/tenantContext';
import { ENV } from '../config/env';

const router = Router();

router.use(authenticate);

router.param('id', (_req: Request, res: Response, next, idVal) => {
  if (!mongoose.Types.ObjectId.isValid(String(idVal))) {
    res.status(400).json({ success: false, message: 'Invalid branch ID format' });
    return;
  }
  next();
});

router.get('/', async (req: Request, res: Response) => {
  try {
    const branches = await Branch.find().sort({ createdAt: 1 });
    res.json({ success: true, branches });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/:id', async (req: Request, res: Response) => {
  try {
    const branch = await Branch.findById(req.params.id);
    if (!branch) {
      res.status(404).json({ success: false, message: 'Branch not found' });
      return;
    }
    res.json({ success: true, branch });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

const normalizeCurrentAccountsInput = (rawList: any, fallbackNumber?: string) => {
  const list = Array.isArray(rawList)
    ? rawList
        .map((item: any) => ({
          ...(item?._id ? { _id: item._id } : {}),
          label: String(item?.label || '').trim(),
          accountNumber: String(item?.accountNumber || '').trim(),
          balance: Number.isFinite(Number(item?.balance)) ? Number(item.balance) : 0
        }))
        .filter((item: any) => item.accountNumber.length > 0)
    : [];
  if (list.length === 0 && fallbackNumber && String(fallbackNumber).trim()) {
    list.push({ label: 'Primary CA', accountNumber: String(fallbackNumber).trim(), balance: 0 });
  }
  return list;
};

router.post('/', requirePagePermission('branches', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const { code, name, address, phone, currentAccountNumber, currentAccounts } = req.body;
    const cleanCode = String(code || '').trim().toUpperCase();
    const cleanName = String(name || '').trim();
    if (!cleanCode || !cleanName) {
      res.status(400).json({ success: false, message: 'Branch code and name are required' });
      return;
    }
    const dupCode = await Branch.exists({ code: cleanCode });
    if (dupCode) {
      res.status(409).json({ success: false, message: `Branch code "${cleanCode}" already exists` });
      return;
    }
    const cleanedCAs = normalizeCurrentAccountsInput(currentAccounts, currentAccountNumber);
    const primaryCa = cleanedCAs[0]?.accountNumber || String(currentAccountNumber || '').trim();
    const initialBankBal = cleanedCAs.reduce((sum: number, c: any) => sum + (Number(c.balance) || 0), 0);
    const branch = await Branch.create({
      code: cleanCode,
      name: cleanName,
      address,
      phone,
      currentAccountNumber: primaryCa,
      currentAccounts: cleanedCAs,
      bankBalance: initialBankBal
    });
    if (String(branch.code || '').trim().toUpperCase() === ENV.SECONDARY_BRANCH_CODE) {
      registerSecondaryBranchId(String(branch._id));
    }
    invalidateDashboardCache();
    invalidateBranchScopeCache();
    res.status(201).json({ success: true, branch });
  } catch (error: any) {
    if (error?.code === 11000) {
      res.status(409).json({ success: false, message: 'Branch code already exists' });
      return;
    }
    res.status(500).json({ success: false, message: error.message });
  }
});

// Update branch (Requires EDIT permission on 'branches')
router.put('/:id', requirePagePermission('branches', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const { code, name, address, phone, currentAccountNumber, currentAccounts, cashBalance, bankBalance, active } = req.body;
    const branch = await Branch.findById(req.params.id);
    if (!branch) {
      res.status(404).json({ success: false, message: 'Branch not found' });
      return;
    }
    if (!assertBranchActionPermission(req, res, 'branches', 'EDIT', branch._id)) return;

    if (code) branch.code = code;
    if (name) branch.name = name;
    if (address !== undefined) branch.address = address;
    if (phone !== undefined) branch.phone = phone;
    if (currentAccounts !== undefined) {
      const cleanedCAs = normalizeCurrentAccountsInput(currentAccounts, currentAccountNumber);
      branch.currentAccounts = cleanedCAs as any;
      branch.currentAccountNumber = cleanedCAs[0]?.accountNumber || '';
      const now = new Date();
      branch.caUpdatedAt = now;
      branch.manualCaUpdatedAt = now;
      const caSum = cleanedCAs.reduce((s: number, c: any) => s + (Number(c.balance) || 0), 0);
      if (cleanedCAs.length > 0 && (caSum > 0 || bankBalance === undefined)) {
        branch.bankBalance = caSum;
      } else if (bankBalance !== undefined && Number.isFinite(Number(bankBalance))) {
        branch.bankBalance = Number(bankBalance);
      }
    } else {
      if (currentAccountNumber !== undefined) branch.currentAccountNumber = String(currentAccountNumber || '').trim();
      if (bankBalance !== undefined && Number.isFinite(Number(bankBalance))) {
        branch.bankBalance = Number(bankBalance);
        const now = new Date();
        branch.caUpdatedAt = now;
        branch.manualCaUpdatedAt = now;
      }
    }
    if (cashBalance !== undefined && Number.isFinite(Number(cashBalance))) {
      branch.cashBalance = Number(cashBalance);
    }
    if (active !== undefined) {
      branch.active = Boolean(active);
    }

    await branch.save();
    if (String(branch.code || '').trim().toUpperCase() === ENV.SECONDARY_BRANCH_CODE) {
      registerSecondaryBranchId(String(branch._id));
    }
    invalidateDashboardCache(branch._id);
    invalidateBranchScopeCache(branch._id);
    res.json({ success: true, branch, message: 'Branch updated successfully' });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Delete branch (Requires DELETE permission on 'branches')
router.delete('/:id', requirePagePermission('branches', 'DELETE'), async (req: Request, res: Response) => {
  try {
    const branch = await Branch.findById(req.params.id);
    if (!branch) {
      res.status(404).json({ success: false, message: 'Branch not found' });
      return;
    }
    if (!assertBranchActionPermission(req, res, 'branches', 'DELETE', branch._id)) return;

    const userCount = await User.countDocuments({ branchId: branch._id });
    const [loanCount, custCount] = await withTenant(String(branch._id), () => Promise.all([
      Loan.countDocuments({ branchId: branch._id }),
      Customer.countDocuments({ branchId: branch._id })
    ]));
    if (userCount > 0 || loanCount > 0 || custCount > 0) {
      res.status(400).json({
        success: false,
        message: `Cannot delete branch ${branch.name}: ${userCount} staff, ${loanCount} loans, and ${custCount} customers are still linked to it. Set it to INACTIVE instead.`
      });
      return;
    }

    await Branch.findByIdAndDelete(req.params.id);
    invalidateDashboardCache();
    invalidateBranchScopeCache();
    res.json({ success: true, message: `Branch ${branch.name} (${branch.code}) deleted successfully` });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
