import { Router, Request, Response } from 'express';
import mongoose from 'mongoose';
import { Branch, EMPTY_COLLECTION_CARD_CONFIG, IBranchCardConfig } from '../models/Branch';
import { Settings } from '../models/Settings';
import { User } from '../models/User';
import { Loan } from '../models/Loan';
import { Customer } from '../models/Customer';
import { authenticate } from '../middleware/auth';
import { assertBranchActionPermission, requirePagePermission } from '../middleware/roles';
import { invalidateDashboardCache } from './dashboardRoutes';
import { invalidateBranchScopeCache } from '../utils/branchScope';
import { validatePhone10, validateBranchCode } from '../utils/phoneValidation';
import { hasDedicatedConnection, withTenant } from '../config/tenantContext';
import { closeBranchDedicatedDb, connectBranchDedicatedDb, testMongoUriConnection } from '../config/db';
import { decryptMongoUri, encryptMongoUri, extractMongoTargetKey, maskMongoUri, validateMongoUriFormat } from '../utils/uriCrypto';
import { archiveDeletedRecord } from '../utils/auditLogger';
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

function serializeBranchForClient(rawBranch: any) {
  const obj = typeof rawBranch?.toObject === 'function' ? rawBranch.toObject() : { ...rawBranch };
  delete obj.mongoUriEncrypted;
  const isDedicated = obj.dbMode === 'DEDICATED';
  return {
    ...obj,
    dbMode: isDedicated ? 'DEDICATED' : 'PRIMARY',
    hasDedicatedDb: isDedicated,
    dbConnected: isDedicated ? hasDedicatedConnection(String(obj._id)) : true,
    dbHostMasked: isDedicated ? obj.dbHostMasked || '' : ''
  };
}

async function checkMongoUriCollision(plainUri: string, excludeBranchId?: string): Promise<string | null> {
  const targetKey = extractMongoTargetKey(plainUri);
  if (!targetKey) return null;

  const primaryUri = ENV.MONGODB_URI || (mongoose.connection as any)?.client?.s?.url || '';
  if (primaryUri && extractMongoTargetKey(primaryUri) === targetKey) {
    return 'This URI points to the same database as the Primary cluster. Use Shared Primary DB mode or specify a different cluster/database name.';
  }

  const existingDedicated = await Branch.find({ dbMode: 'DEDICATED' })
    .select('_id name code +mongoUriEncrypted')
    .lean();
  for (const b of existingDedicated as any[]) {
    if (excludeBranchId && String(b._id) === String(excludeBranchId)) continue;
    if (!b.mongoUriEncrypted) continue;
    try {
      const otherUri = decryptMongoUri(b.mongoUriEncrypted);
      if (extractMongoTargetKey(otherUri) === targetKey) {
        return `This URI is already assigned to branch "${b.name} (${b.code})". Each dedicated branch must use its own database.`;
      }
    } catch {
      // Ignore unreadable legacy entry
    }
  }
  return null;
}

router.post('/test-connection', async (req: Request, res: Response) => {
  try {
    if (req.user?.role !== 'MAIN_ADMIN') {
      res.status(403).json({ success: false, message: 'Only Main Admin can test dedicated database connections.' });
      return;
    }
    const { mongoUri, excludeBranchId } = req.body || {};
    const fmt = validateMongoUriFormat(String(mongoUri || ''));
    if (!fmt.valid || !fmt.normalized) {
      res.status(400).json({ success: false, ok: false, message: fmt.error || 'Invalid MongoDB URI.' });
      return;
    }
    const collisionErr = await checkMongoUriCollision(fmt.normalized, excludeBranchId);
    if (collisionErr) {
      res.status(400).json({ success: false, ok: false, message: collisionErr });
      return;
    }
    const result = await testMongoUriConnection(fmt.normalized);
    res.status(result.ok ? 200 : 400).json({
      success: result.ok,
      ok: result.ok,
      maskedHost: result.maskedHost,
      latencyMs: result.latencyMs,
      message: result.message
    });
  } catch (error: any) {
    res.status(500).json({ success: false, ok: false, message: error.message });
  }
});

router.get('/', async (req: Request, res: Response) => {
  try {
    const branches = await Branch.find().sort({ createdAt: 1 }).lean();
    res.json({ success: true, branches: branches.map(serializeBranchForClient) });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/:id', async (req: Request, res: Response) => {
  try {
    const branch = await Branch.findById(req.params.id).lean();
    if (!branch) {
      res.status(404).json({ success: false, message: 'Branch not found' });
      return;
    }
    res.json({ success: true, branch: serializeBranchForClient(branch) });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

const validateCurrentAccountsPayload = (rawList: any): string | null => {
  if (!Array.isArray(rawList)) return null;
  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i] || {};
    const acc = String(item.accountNumber || '').trim();
    const lbl = String(item.label || '').trim();
    const bal = Number(item.balance ?? 0);
    if (!Number.isFinite(bal) || bal < 0) {
      return `Current Account #${i + 1} balance cannot be negative.`;
    }
    const isAutoLabel = !lbl || lbl === 'Primary CA' || lbl === 'CA' || /^CA #\d+$/i.test(lbl);
    if (!acc && (bal > 0 || !isAutoLabel)) {
      return `Please enter an Account Number for "${lbl || `CA #${i + 1}`}" or remove that row.`;
    }
  }
  return null;
};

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

const getDbCollectionCardTemplate = async (): Promise<IBranchCardConfig> => {
  const settingsDoc: any = await Settings.findOne({ branchId: null }).select('collectionCardTemplate').lean();
  const tpl = settingsDoc?.collectionCardTemplate;
  if (!tpl || typeof tpl !== 'object') {
    return {
      ...EMPTY_COLLECTION_CARD_CONFIG,
      pledgeItems: [],
      rulesItems: []
    };
  }
  return {
    orgTitle: String(tpl.orgTitle || ''),
    headOfficeLabel: String(tpl.headOfficeLabel || ''),
    headOfficeValue: String(tpl.headOfficeValue || ''),
    branchLabel: String(tpl.branchLabel || ''),
    branchAddress: String(tpl.branchAddress || ''),
    phoneLabel: String(tpl.phoneLabel || ''),
    phone: String(tpl.phone || ''),
    bookletTitle: String(tpl.bookletTitle || ''),
    aimTitle: String(tpl.aimTitle || ''),
    aimText: String(tpl.aimText || ''),
    pledgeTitle: String(tpl.pledgeTitle || ''),
    pledgeItems: Array.isArray(tpl.pledgeItems)
      ? tpl.pledgeItems.map((s: any) => String(s || '').trim()).filter((s: string) => s.length > 0)
      : [],
    insuranceLabel: String(tpl.insuranceLabel || ''),
    customerSignLabel: String(tpl.customerSignLabel || ''),
    guarantorSignLabel: String(tpl.guarantorSignLabel || ''),
    rulesTitle: String(tpl.rulesTitle || ''),
    rulesItems: Array.isArray(tpl.rulesItems)
      ? tpl.rulesItems.map((s: any) => String(s || '').trim()).filter((s: string) => s.length > 0)
      : []
  };
};

const normalizeCardConfigInput = (
  raw: any,
  existing?: any,
  branchFallback?: { address?: string; phone?: string },
  dbTemplate?: IBranchCardConfig
) => {
  const tpl = dbTemplate || EMPTY_COLLECTION_CARD_CONFIG;
  const defaults: IBranchCardConfig = {
    ...tpl,
    branchAddress: String(branchFallback?.address || '').trim() || tpl.branchAddress,
    phone: String(branchFallback?.phone || '').trim() || tpl.phone,
    pledgeItems: [...(tpl.pledgeItems || [])],
    rulesItems: [...(tpl.rulesItems || [])]
  };
  const base = existing || defaults;
  if (!raw || typeof raw !== 'object') {
    return existing ? existing : defaults;
  }
  const str = (key: keyof IBranchCardConfig, fallback: string) =>
    raw[key] !== undefined ? String(raw[key]).trim() : (String(base[key] || '') || fallback);
  const arr = (key: 'pledgeItems' | 'rulesItems', fallback: string[]) =>
    Array.isArray(raw[key])
      ? raw[key].map((s: any) => String(s || '').trim()).filter((s: string) => s.length > 0)
      : (Array.isArray(base[key]) && base[key].length > 0 ? base[key] : fallback);
  return {
    orgTitle: str('orgTitle', defaults.orgTitle),
    headOfficeLabel: str('headOfficeLabel', defaults.headOfficeLabel),
    headOfficeValue: str('headOfficeValue', defaults.headOfficeValue),
    branchLabel: str('branchLabel', defaults.branchLabel),
    branchAddress: str('branchAddress', defaults.branchAddress),
    phoneLabel: str('phoneLabel', defaults.phoneLabel),
    phone: str('phone', defaults.phone),
    bookletTitle: str('bookletTitle', defaults.bookletTitle),
    aimTitle: str('aimTitle', defaults.aimTitle),
    aimText: str('aimText', defaults.aimText),
    pledgeTitle: str('pledgeTitle', defaults.pledgeTitle),
    pledgeItems: arr('pledgeItems', defaults.pledgeItems),
    insuranceLabel: str('insuranceLabel', defaults.insuranceLabel),
    customerSignLabel: str('customerSignLabel', defaults.customerSignLabel),
    guarantorSignLabel: str('guarantorSignLabel', defaults.guarantorSignLabel),
    rulesTitle: str('rulesTitle', defaults.rulesTitle),
    rulesItems: arr('rulesItems', defaults.rulesItems)
  };
};

router.post('/', requirePagePermission('branches', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const { code, name, address, phone, currentAccountNumber, currentAccounts, cardConfig, dbMode, mongoUri } = req.body;
    const cleanCode = String(code || '').trim().toUpperCase();
    const cleanName = String(name || '').trim();
    if (!cleanCode || !cleanName) {
      res.status(400).json({ success: false, message: 'Branch code and name are required' });
      return;
    }
    const codeCheck = validateBranchCode(cleanCode);
    if (!codeCheck.ok) {
      res.status(400).json({ success: false, message: codeCheck.message });
      return;
    }
    const caErr = validateCurrentAccountsPayload(currentAccounts);
    if (caErr) {
      res.status(400).json({ success: false, message: caErr });
      return;
    }
    const branchPhoneCheck = validatePhone10(phone, { fieldLabel: 'Branch Phone Number' });
    if (!branchPhoneCheck.ok) {
      res.status(400).json({ success: false, message: branchPhoneCheck.message });
      return;
    }

    const rawMongoUri = String(mongoUri || '').trim();
    const requestedDedicated = dbMode === 'DEDICATED' || rawMongoUri.length > 0;
    let encryptedUri = '';
    let maskedHost = '';
    let validatedPlainUri = '';

    if (requestedDedicated) {
      if (req.user?.role !== 'MAIN_ADMIN') {
        res.status(403).json({
          success: false,
          message: 'Only Main Admin can configure a dedicated branch database URI.'
        });
        return;
      }
      const fmt = validateMongoUriFormat(rawMongoUri);
      if (!fmt.valid || !fmt.normalized) {
        res.status(400).json({ success: false, message: fmt.error || 'Valid MongoDB URI is required for Dedicated DB mode.' });
        return;
      }
      const collisionErr = await checkMongoUriCollision(fmt.normalized);
      if (collisionErr) {
        res.status(400).json({ success: false, message: collisionErr });
        return;
      }
      const connTest = await testMongoUriConnection(fmt.normalized);
      if (!connTest.ok) {
        res.status(400).json({
          success: false,
          message: `Could not connect to Dedicated MongoDB URI: ${connTest.message}`
        });
        return;
      }
      validatedPlainUri = fmt.normalized;
      encryptedUri = encryptMongoUri(fmt.normalized);
      maskedHost = maskMongoUri(fmt.normalized);
    }

    const dupCode = await Branch.exists({ code: cleanCode });
    if (dupCode) {
      res.status(409).json({ success: false, message: `Branch code "${cleanCode}" already exists` });
      return;
    }
    const cleanedCAs = normalizeCurrentAccountsInput(currentAccounts, currentAccountNumber);
    const primaryCa = cleanedCAs[0]?.accountNumber || String(currentAccountNumber || '').trim();
    const initialBankBal = cleanedCAs.reduce((sum: number, c: any) => sum + (Number(c.balance) || 0), 0);
    const dbTemplate = await getDbCollectionCardTemplate();
    const branch = await Branch.create({
      code: cleanCode,
      name: cleanName,
      address,
      phone: branchPhoneCheck.value,
      currentAccountNumber: primaryCa,
      currentAccounts: cleanedCAs,
      bankBalance: initialBankBal,
      dbMode: requestedDedicated ? 'DEDICATED' : 'PRIMARY',
      mongoUriEncrypted: encryptedUri,
      dbHostMasked: maskedHost,
      cardConfig: normalizeCardConfigInput(
        cardConfig,
        undefined,
        { address: String(address || '').trim(), phone: branchPhoneCheck.value },
        dbTemplate
      )
    });
    if (requestedDedicated && validatedPlainUri) {
      await connectBranchDedicatedDb({
        _id: branch._id,
        code: branch.code,
        plainMongoUri: validatedPlainUri
      });
    }
    invalidateDashboardCache();
    invalidateBranchScopeCache();
    res.status(201).json({ success: true, branch: serializeBranchForClient(branch) });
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
    const {
      code,
      name,
      address,
      phone,
      currentAccountNumber,
      currentAccounts,
      cashBalance,
      bankBalance,
      active,
      cardConfig,
      dbMode,
      mongoUri
    } = req.body;
    const branch = await Branch.findById(req.params.id).select('+mongoUriEncrypted');
    if (!branch) {
      res.status(404).json({ success: false, message: 'Branch not found' });
      return;
    }
    if (!assertBranchActionPermission(req, res, 'branches', 'EDIT', branch._id)) return;

    const currentDbMode: 'PRIMARY' | 'DEDICATED' = branch.dbMode === 'DEDICATED' ? 'DEDICATED' : 'PRIMARY';
    const requestedDbMode: 'PRIMARY' | 'DEDICATED' | undefined =
      dbMode === 'DEDICATED' ? 'DEDICATED' : dbMode === 'PRIMARY' ? 'PRIMARY' : undefined;
    const rawMongoUri = typeof mongoUri === 'string' ? mongoUri.trim() : '';
    const isModeChanging = requestedDbMode !== undefined && requestedDbMode !== currentDbMode;
    const isUriProvided = rawMongoUri.length > 0;
    let nextPlainUriToConnect = '';
    let shouldCloseDedicatedPool = false;

    if (isModeChanging || isUriProvided) {
      if (req.user?.role !== 'MAIN_ADMIN') {
        res.status(403).json({
          success: false,
          message: 'Only Main Admin can modify branch database configuration.'
        });
        return;
      }

      const nextDbMode = requestedDbMode || currentDbMode;
      const existingPlainUri = branch.mongoUriEncrypted ? decryptMongoUri(branch.mongoUriEncrypted) : '';
      const isClusterTargetChanging =
        isModeChanging ||
        (isUriProvided &&
          existingPlainUri &&
          extractMongoTargetKey(existingPlainUri) !== extractMongoTargetKey(rawMongoUri));

      if (isClusterTargetChanging) {
        const [loanCount, custCount] = await withTenant(String(branch._id), () =>
          Promise.all([
            Loan.countDocuments({ branchId: branch._id }),
            Customer.countDocuments({ branchId: branch._id })
          ])
        );
        if (loanCount > 0 || custCount > 0) {
          res.status(400).json({
            success: false,
            message: `Cannot switch database mode or cluster while ${custCount} customers and ${loanCount} loans exist on branch ${branch.code}.`
          });
          return;
        }
      }

      if (nextDbMode === 'DEDICATED') {
        if (isUriProvided) {
          const fmt = validateMongoUriFormat(rawMongoUri);
          if (!fmt.valid || !fmt.normalized) {
            res.status(400).json({ success: false, message: fmt.error || 'Invalid MongoDB URI.' });
            return;
          }
          const collisionErr = await checkMongoUriCollision(fmt.normalized, String(branch._id));
          if (collisionErr) {
            res.status(400).json({ success: false, message: collisionErr });
            return;
          }
          const connTest = await testMongoUriConnection(fmt.normalized);
          if (!connTest.ok) {
            res.status(400).json({
              success: false,
              message: `Could not connect to Dedicated MongoDB URI: ${connTest.message}`
            });
            return;
          }
          branch.dbMode = 'DEDICATED';
          branch.mongoUriEncrypted = encryptMongoUri(fmt.normalized);
          branch.dbHostMasked = maskMongoUri(fmt.normalized);
          nextPlainUriToConnect = fmt.normalized;
        } else if (!branch.mongoUriEncrypted) {
          res.status(400).json({
            success: false,
            message: 'MongoDB URI is required when switching to Dedicated Database mode.'
          });
          return;
        } else {
          branch.dbMode = 'DEDICATED';
        }
      } else {
        branch.dbMode = 'PRIMARY';
        branch.mongoUriEncrypted = '';
        branch.dbHostMasked = '';
        shouldCloseDedicatedPool = true;
      }
    }

    if (code !== undefined) {
      const codeCheck = validateBranchCode(code);
      if (!codeCheck.ok) {
        res.status(400).json({ success: false, message: codeCheck.message });
        return;
      }
      branch.code = codeCheck.value;
    }
    if (name !== undefined) {
      const cleanName = String(name || '').trim();
      if (!cleanName) {
        res.status(400).json({ success: false, message: 'Branch name cannot be empty' });
        return;
      }
      branch.name = cleanName;
    }
    if (currentAccounts !== undefined) {
      const caErr = validateCurrentAccountsPayload(currentAccounts);
      if (caErr) {
        res.status(400).json({ success: false, message: caErr });
        return;
      }
    }
    if (cashBalance !== undefined && (!Number.isFinite(Number(cashBalance)) || Number(cashBalance) < 0)) {
      res.status(400).json({ success: false, message: 'Cash balance cannot be negative.' });
      return;
    }
    if (bankBalance !== undefined && (!Number.isFinite(Number(bankBalance)) || Number(bankBalance) < 0)) {
      res.status(400).json({ success: false, message: 'Bank balance cannot be negative.' });
      return;
    }
    if (address !== undefined) branch.address = address;
    if (phone !== undefined) {
      const branchPhoneCheck = validatePhone10(phone, {
        fieldLabel: 'Branch Phone Number',
        existingValue: branch.phone
      });
      if (!branchPhoneCheck.ok) {
        res.status(400).json({ success: false, message: branchPhoneCheck.message });
        return;
      }
      branch.phone = branchPhoneCheck.value;
    }
    if (cardConfig?.phone !== undefined) {
      const cardPhoneCheck = validatePhone10(cardConfig.phone, {
        fieldLabel: 'Collection Card Phone Number',
        existingValue: branch.cardConfig?.phone
      });
      if (!cardPhoneCheck.ok) {
        res.status(400).json({ success: false, message: cardPhoneCheck.message });
        return;
      }
    }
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
    if (cardConfig !== undefined) {
      const dbTemplate = await getDbCollectionCardTemplate();
      branch.cardConfig = normalizeCardConfigInput(
        cardConfig,
        branch.cardConfig,
        { address: branch.address, phone: branch.phone },
        dbTemplate
      ) as any;
    }

    await branch.save();
    if (shouldCloseDedicatedPool || branch.active === false) {
      await closeBranchDedicatedDb(String(branch._id));
    } else if (nextPlainUriToConnect) {
      await connectBranchDedicatedDb({
        _id: branch._id,
        code: branch.code,
        plainMongoUri: nextPlainUriToConnect
      });
    } else if (branch.dbMode === 'DEDICATED' && branch.active && branch.mongoUriEncrypted && !hasDedicatedConnection(String(branch._id))) {
      await connectBranchDedicatedDb(branch as any);
    }
    invalidateDashboardCache(branch._id);
    invalidateBranchScopeCache(branch._id);
    res.json({ success: true, branch: serializeBranchForClient(branch), message: 'Branch updated successfully' });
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

    await archiveDeletedRecord({
      tenant: '',
      branchId: branch._id,
      sourcePage: 'Branches',
      entityType: 'BRANCH',
      originalId: branch._id,
      recordLabel: `${branch.name} (${branch.code})`,
      req,
      summaryLines: [
        `Code: ${branch.code}`,
        branch.address ? `Address: ${branch.address}` : '',
        branch.phone ? `Phone: ${branch.phone}` : ''
      ],
      snapshot: branch
    });

    await closeBranchDedicatedDb(String(branch._id));
    await Branch.findByIdAndDelete(req.params.id);
    invalidateDashboardCache();
    invalidateBranchScopeCache();
    res.json({ success: true, message: `Branch ${branch.name} (${branch.code}) deleted successfully` });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
