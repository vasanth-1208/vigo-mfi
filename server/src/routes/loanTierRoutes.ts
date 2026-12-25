import { Router, Request, Response } from 'express';
import { LoanTier, expandSlabsToSchedule, IAmortizationSlab } from '../models/LoanTier';
import { authenticate } from '../middleware/auth';
import { getRequestTargetBranchId, requirePagePermission } from '../middleware/roles';
import { getUserPagePermission, hasMinPermission } from '../utils/permissions';
import { archiveDeletedRecord, formatAuditFieldValue } from '../utils/auditLogger';

const router = Router();
router.use(authenticate);

function validateAmortizationSlabs(slabs: IAmortizationSlab[], expectedPrincipal: number): string | null {
  if (!Array.isArray(slabs) || slabs.length === 0) {
    return 'Amortization slabs are required.';
  }
  for (const s of slabs) {
    const fw = Number(s.fromWeek);
    const tw = Number(s.toWeek);
    const p = Number(s.principal);
    const intr = Number(s.interest);
    const sav = Number(s.savings || 0);
    if (!Number.isFinite(fw) || !Number.isFinite(tw) || fw < 1 || fw > tw || p < 0 || intr < 0 || sav < 0) {
      return 'Invalid amortization slab range or negative values.';
    }
    if (s.total !== undefined && Math.abs(Number(s.total) - (p + intr + sav)) > 0.01) {
      return `Slab ${fw}-${tw} total (₹${s.total}) does not match Principal + Interest + Savings (₹${p + intr + sav}).`;
    }
  }

  const sorted = [...slabs].sort((a, b) => Number(a.fromWeek) - Number(b.fromWeek));
  if (Number(sorted[0].fromWeek) !== 1) {
    return `Amortization schedule must start at installment 1 (found start at ${sorted[0].fromWeek}).`;
  }
  for (let i = 1; i < sorted.length; i++) {
    const prevTo = Number(sorted[i - 1].toWeek);
    const curFrom = Number(sorted[i].fromWeek);
    if (curFrom <= prevTo) {
      return `Overlapping slab ranges detected (${sorted[i - 1].fromWeek}-${prevTo} and ${curFrom}-${sorted[i].toWeek}).`;
    }
    if (curFrom !== prevTo + 1) {
      return `Gap in slab ranges detected between ${prevTo} and ${curFrom}.`;
    }
  }

  const schedule = expandSlabsToSchedule(sorted);
  const totalPrincipal = schedule.reduce((sum, item) => sum + (Number(item.principal) || 0), 0);
  if (totalPrincipal !== Number(expectedPrincipal)) {
    return `Slab principal sum (₹${totalPrincipal}) must match Loan Principal (₹${Number(expectedPrincipal)}).`;
  }
  return null;
}

// GET /api/loan-tiers - Fetch all configured loan product tiers (requires loan-tiers VIEW or loans VIEW)
router.get('/', async (req: Request, res: Response) => {
  try {
    const targetBranch = getRequestTargetBranchId(req) || 'ALL';
    const canViewTiers =
      req.user?.role === 'MAIN_ADMIN' ||
      hasMinPermission(getUserPagePermission(req.user, 'loan-tiers', targetBranch), 'VIEW') ||
      hasMinPermission(getUserPagePermission(req.user, 'loans', targetBranch), 'VIEW');
    if (!canViewTiers) {
      res.status(403).json({ success: false, message: 'Permission denied: loan-tiers or loans VIEW access required.' });
      return;
    }
    const tiers = await LoanTier.find().sort({ isActive: -1, sortOrder: 1, principal: 1 }).lean();
    res.json({
      success: true,
      tiers,
      presets: tiers // compatible alias for existing components
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// POST /api/loan-tiers - Create a new loan product tier (Requires EDIT permission)
router.post('/', requirePagePermission('loan-tiers', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const {
      code,
      name,
      category = 'REGULAR',
      frequency = 'WEEKLY',
      principal,
      docCharges = 0,
      slabs = [],
      isActive = true,
      sortOrder = 99
    } = req.body;

    if (!code || !name || !slabs || slabs.length === 0) {
      res.status(400).json({
        success: false,
        message: 'Code, Name, Principal amount, and Amortization Slabs are required.'
      });
      return;
    }

    const parsedPrincipal = Number(principal);
    const parsedDocCharges = Number(docCharges ?? 0);
    const parsedSortOrder = Number(sortOrder ?? 99);
    if (!Number.isFinite(parsedPrincipal) || parsedPrincipal <= 0 || !Number.isFinite(parsedDocCharges) || parsedDocCharges < 0 || !Number.isFinite(parsedSortOrder)) {
      res.status(400).json({
        success: false,
        message: 'Principal must be greater than 0, and Doc Charges / Sort Order cannot be negative.'
      });
      return;
    }

    const validationErr = validateAmortizationSlabs(slabs, Number(principal));
    if (validationErr) {
      res.status(400).json({ success: false, message: validationErr });
      return;
    }

    const sortedSlabs = [...slabs]
      .sort((a: any, b: any) => Number(a.fromWeek) - Number(b.fromWeek))
      .map((s: any) => {
        const p = Number(s.principal || 0);
        const intr = Number(s.interest || 0);
        const sav = Number(s.savings || 0);
        return {
          ...s,
          fromWeek: Number(s.fromWeek),
          toWeek: Number(s.toWeek),
          principal: p,
          interest: intr,
          savings: sav,
          total: s.total !== undefined ? Number(s.total) : p + intr + sav
        };
      });
    const cleanCode = String(code).trim().toUpperCase();
    const existing = await LoanTier.findOne({ code: cleanCode });
    if (existing) {
      res.status(400).json({ success: false, message: `Tier with code '${cleanCode}' already exists.` });
      return;
    }

    // Expand slabs to weekly schedule and calculate financial totals
    const schedule = expandSlabsToSchedule(sortedSlabs);
    const tenureWeeks = schedule.length;
    const totalInterest = schedule.reduce((sum, item) => sum + (Number(item.interest) || 0), 0);
    const totalSavings = schedule.reduce((sum, item) => sum + (Number(item.savings) || 0), 0);
    const totalPayable = schedule.reduce((sum, item) => sum + (Number(item.total) || 0), 0);

    const newTier = await LoanTier.create({
      code: cleanCode,
      name: name.trim(),
      category,
      frequency,
      principal: Number(principal),
      interestAmount: totalInterest,
      docCharges: Number(docCharges),
      savingsAmount: totalSavings,
      totalPayable,
      tenureWeeks,
      slabs: sortedSlabs,
      schedule,
      isActive: Boolean(isActive),
      sortOrder: Number(sortOrder) || 99
    });

    res.status(201).json({
      success: true,
      message: 'Loan tier created successfully',
      tier: newTier
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// PUT /api/loan-tiers/:id - Modify an existing loan product tier (Requires EDIT permission)
router.put('/:id', requirePagePermission('loan-tiers', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const {
      code,
      name,
      category,
      frequency,
      principal,
      docCharges,
      slabs,
      isActive,
      sortOrder
    } = req.body;

    const tier = await LoanTier.findById(id);
    if (!tier) {
      res.status(404).json({ success: false, message: 'Loan tier not found' });
      return;
    }

    if (code && code.trim()) {
      const cleanCode = code.trim().toUpperCase();
      if (cleanCode !== tier.code) {
        const existingWithCode = await LoanTier.findOne({ code: cleanCode, _id: { $ne: id } });
        if (existingWithCode) {
          res.status(400).json({ success: false, message: `A loan tier with code '${cleanCode}' already exists.` });
          return;
        }
        tier.code = cleanCode;
      }
    }

    if (name) tier.name = name.trim();
    if (category) tier.category = category;
    if (frequency) tier.frequency = frequency;
    if (principal !== undefined) {
      const pNum = Number(principal);
      if (!Number.isFinite(pNum) || pNum <= 0) {
        res.status(400).json({ success: false, message: 'Principal amount must be greater than 0.' });
        return;
      }
      tier.principal = pNum;
    }
    if (docCharges !== undefined) {
      const dNum = Number(docCharges);
      if (!Number.isFinite(dNum) || dNum < 0) {
        res.status(400).json({ success: false, message: 'Doc Charges cannot be negative.' });
        return;
      }
      tier.docCharges = dNum;
    }
    if (isActive !== undefined) tier.isActive = Boolean(isActive);
    if (sortOrder !== undefined) {
      const sNum = Number(sortOrder);
      if (!Number.isFinite(sNum)) {
        res.status(400).json({ success: false, message: 'Invalid sort order.' });
        return;
      }
      tier.sortOrder = sNum;
    }

    if (slabs && Array.isArray(slabs) && slabs.length > 0) {
      const targetPrincipal = principal !== undefined ? Number(principal) : tier.principal;
      const validationErr = validateAmortizationSlabs(slabs, targetPrincipal);
      if (validationErr) {
        res.status(400).json({ success: false, message: validationErr });
        return;
      }
      const sortedSlabs = [...slabs]
        .sort((a: any, b: any) => Number(a.fromWeek) - Number(b.fromWeek))
        .map((s: any) => {
          const p = Number(s.principal || 0);
          const intr = Number(s.interest || 0);
          const sav = Number(s.savings || 0);
          return {
            ...s,
            fromWeek: Number(s.fromWeek),
            toWeek: Number(s.toWeek),
            principal: p,
            interest: intr,
            savings: sav,
            total: s.total !== undefined ? Number(s.total) : p + intr + sav
          };
        });
      const schedule = expandSlabsToSchedule(sortedSlabs);
      tier.slabs = sortedSlabs;
      tier.schedule = schedule;
      tier.tenureWeeks = schedule.length;
      tier.interestAmount = schedule.reduce((sum, item) => sum + (Number(item.interest) || 0), 0);
      tier.savingsAmount = schedule.reduce((sum, item) => sum + (Number(item.savings) || 0), 0);
      tier.totalPayable = schedule.reduce((sum, item) => sum + (Number(item.total) || 0), 0);
    } else if (principal !== undefined && Array.isArray(tier.slabs) && tier.slabs.length > 0) {
      const validationErr = validateAmortizationSlabs(tier.slabs, tier.principal);
      if (validationErr) {
        res.status(400).json({ success: false, message: validationErr });
        return;
      }
    }

    await tier.save();

    res.json({
      success: true,
      message: 'Loan tier updated successfully. New loans created under this tier will reflect these values.',
      tier
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// DELETE /api/loan-tiers/:id - Delete an inactive loan tier (Requires DELETE permission)
router.delete('/:id', requirePagePermission('loan-tiers', 'DELETE'), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const tier = await LoanTier.findById(id);
    if (!tier) {
      res.status(404).json({ success: false, message: 'Loan tier not found' });
      return;
    }
    if (tier.isActive !== false) {
      res.status(400).json({ success: false, message: 'Deactivate the loan tier before deleting it.' });
      return;
    }
    await LoanTier.findByIdAndDelete(id);

    await archiveDeletedRecord({
      tenant: '',
      branchId: null,
      sourcePage: 'Loan Tiers',
      entityType: 'LOAN_TIER',
      originalId: tier._id,
      recordLabel: tier.name || `${tier.tenureWeeks || ''}-Week Tier`,
      req,
      amount: Number(tier.principal || 0),
      summaryLines: [
        `Principal: ${formatAuditFieldValue(tier.principal, 'currency')}`,
        `Frequency: ${tier.frequency || 'WEEKLY'} • Tenure: ${tier.tenureWeeks || ''}`
      ],
      snapshot: tier
    });

    res.json({ success: true, message: 'Loan tier deleted successfully' });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// POST /api/loan-tiers/reset-canonical - Disabled; loan tiers are managed strictly in MongoDB
router.post('/reset-canonical', requirePagePermission('loan-tiers', 'DELETE'), async (_req: Request, res: Response) => {
  res.status(400).json({
    success: false,
    message: 'Hardcoded loan tier presets are disabled. Manage loan tiers directly in MongoDB via Loan Tiers UI.'
  });
});

export default router;
