import { Router, Request, Response } from 'express';
import { Partner, PartnerStatus } from '../models/Partner';
import {
  PartnerPaymentChannel,
  PartnerTransaction,
  PartnerTransactionDirection,
  PartnerTransactionPurpose
} from '../models/PartnerTransaction';
import { Branch } from '../models/Branch';
import { Loan } from '../models/Loan';
import { CashTransaction } from '../models/CashTransaction';
import { authenticate } from '../middleware/auth';
import { enforceBranchScope, requirePagePermission } from '../middleware/roles';
import { withPrimary, withTenant } from '../config/tenantContext';
import { adjustBranchCurrentAccountBalance, recordCashbookEntry } from '../services/cashbookService';
import { invalidateLedgerCache } from './cashbookRoutes';
import { archiveDeletedRecord } from '../utils/auditLogger';
import { getIstTodayDateKey } from '../utils/loanStatus';
import { mapAcrossBranches } from '../utils/branchScope';

const router = Router();

router.use(authenticate);
router.use(enforceBranchScope);

const CAPITAL_PURPOSES = new Set<PartnerTransactionPurpose>([
  'OPENING_BALANCE',
  'CAPITAL_CONTRIBUTION',
  'CAPITAL_WITHDRAWAL',
  'PARTNER_RELIEVING_SETTLEMENT',
  'INTERNAL_SHARE_TRANSFER'
]);

export function resolvePurposeDirection(purpose: PartnerTransactionPurpose): PartnerTransactionDirection {
  if (purpose === 'OPENING_BALANCE' || purpose === 'CAPITAL_CONTRIBUTION') return 'INFLOW';
  if (purpose === 'INTERNAL_SHARE_TRANSFER') return 'TRANSFER';
  return 'OUTFLOW';
}

function getNextPartnerCode(existingCodes: string[]): string {
  let maxNum = 0;
  for (const c of existingCodes) {
    const m = /^PRT-(\d+)$/i.exec(String(c || '').trim());
    if (m) maxNum = Math.max(maxNum, Number(m[1]) || 0);
  }
  return `PRT-${String(maxNum + 1).padStart(2, '0')}`;
}

export async function generateNextPartnerVoucher(): Promise<string> {
  const count = await withPrimary(() => PartnerTransaction.countDocuments({}));
  let seq = count + 1;
  while (true) {
    const candidate = `INV-${String(seq).padStart(4, '0')}`;
    const exists = await withPrimary(() => PartnerTransaction.exists({ voucherNumber: candidate }));
    if (!exists) return candidate;
    seq += 1;
  }
}

export function extractPartnerNameFromCashbook(tx: any): string {
  const desc = String(tx?.description || '');
  const m = /\[Partner:\s*([^\]]+)\]/i.exec(desc);
  if (m && m[1]?.trim()) return m[1].trim();
  const cat = String(tx?.category || '');
  const m2 = /Partner\s*[-:]\s*([^-|(]+)/i.exec(cat);
  if (m2 && m2[1]?.trim()) return m2[1].trim();
  return 'General Partner';
}

export function stripPartnerTag(desc: string): string {
  return String(desc || '').replace(/^\[Partner:\s*[^\]]+\]\s*/i, '').trim();
}

export async function syncCashbookEntryToPartnerLedger(opts: {
  tx: any;
  branch: any;
  tenantKey: string;
  partnerId?: string;
  partnerName?: string;
  purpose?: PartnerTransactionPurpose;
  currentAccountId?: string;
  user?: any;
}) {
  const { tx, branch, tenantKey, partnerId, partnerName, purpose, currentAccountId, user } = opts;
  if (!tx) return null;

  const existing = await withPrimary(() =>
    PartnerTransaction.findOne({ linkedCashTxId: String(tx._id), linkedCashTenant: String(tenantKey) }).lean()
  );
  if (existing) return existing;

  const rawName = String(partnerName || extractPartnerNameFromCashbook(tx)).trim();
  if (!rawName) return null;

  let partnerDoc = partnerId
    ? await withPrimary(() => Partner.findById(partnerId))
    : null;
  if (!partnerDoc) {
    const esc = rawName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    partnerDoc = await withPrimary(() => Partner.findOne({ name: { $regex: new RegExp(`^${esc}$`, 'i') } }));
  }
  if (!partnerDoc) {
    const existingCodes = await withPrimary(() => Partner.find({}).select('code').lean());
    const code = getNextPartnerCode(existingCodes.map((p: any) => p.code));
    partnerDoc = await withPrimary(() =>
      Partner.create({
        code,
        name: rawName,
        roleTitle: 'Partner',
        sharePercent: 0,
        status: 'ACTIVE',
        joinedDate: tx.transactionDate || new Date(),
        notes: 'Auto-created from Cashbook Partner entry',
        createdBy: user?.id || user?._id || null
      })
    );
  }

  let resolvedPurpose: PartnerTransactionPurpose = purpose || (tx.type === 'CREDIT' ? 'CAPITAL_CONTRIBUTION' : 'CAPITAL_WITHDRAWAL');
  if (!purpose && tx.type === 'DEBIT') {
    const blob = `${tx.category || ''} ${tx.description || ''}`;
    if (/profit|dividend/i.test(blob)) resolvedPurpose = 'PROFIT_PAYOUT';
    else if (/reliev|exit|settlement/i.test(blob)) resolvedPurpose = 'PARTNER_RELIEVING_SETTLEMENT';
  }

  const direction = resolvePurposeDirection(resolvedPurpose);
  const voucherNumber = String(tx.vNo || '').trim() || (await generateNextPartnerVoucher());
  const paymentChannel: PartnerPaymentChannel = tx.accountType === 'BANK' ? 'BANK' : 'CASH';

  const created = await withPrimary(() =>
    PartnerTransaction.create({
      partnerId: partnerDoc!._id,
      partnerName: partnerDoc!.name,
      voucherNumber,
      transactionDate: tx.transactionDate || new Date(),
      purpose: resolvedPurpose,
      direction,
      amount: Number(tx.amount || 0),
      paymentChannel,
      branchId: branch?._id || tx.branchId || null,
      branchName: branch?.name || '',
      currentAccountId: currentAccountId ? String(currentAccountId) : '',
      linkedCashTxId: String(tx._id),
      linkedCashTenant: String(tenantKey),
      description: stripPartnerTag(tx.description || tx.category || ''),
      remarks: `Synced from Cashbook (${tx.vNo || paymentChannel})`,
      source: 'CASHBOOK_SYNC',
      createdBy: user?.id || user?._id || null,
      createdByName: user?.name || ''
    })
  );

  return created;
}

function isPartnerCashbookRow(tx: any): boolean {
  if (!tx) return false;
  const vNo = String(tx.vNo || '').trim().toUpperCase();
  const cat = String(tx.category || '').trim().toUpperCase();
  const desc = String(tx.description || '').trim();
  return (
    vNo.startsWith('PTS-') ||
    vNo.startsWith('PTR-') ||
    cat.includes('PARTNER') ||
    /\[Partner:\s*[^\]]+\]/i.test(desc)
  );
}

// GET /api/partners/options - Lightweight partner dropdown options for Cashbook Partner Cash modal
router.get('/options', async (req: Request, res: Response) => {
  try {
    const partners = await withPrimary(() =>
      Partner.find({ active: { $ne: false } }).select('_id code name status').sort({ name: 1 }).lean()
    );
    res.json({ success: true, partners });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// GET /api/partners - Master list, per-partner ledger summary, transactions & portfolio reconciliation
router.get('/', requirePagePermission('partners', 'VIEW'), async (req: Request, res: Response) => {
  try {
    const { partnerId, purpose, paymentChannel, branchId, startDate, endDate } = req.query;

    const [partners, allTransactions, branches] = await withPrimary(() =>
      Promise.all([
        Partner.find({ active: { $ne: false } }).sort({ sharePercent: -1, name: 1 }).lean(),
        PartnerTransaction.find({}).sort({ transactionDate: -1, createdAt: -1 }).lean(),
        Branch.find({ active: true }).select('_id code name cashBalance bankBalance currentAccounts').lean()
      ])
    );

    const linkedSet = new Set(
      allTransactions
        .filter((t: any) => t.linkedCashTxId)
        .map((t: any) => `${String(t.linkedCashTenant || '')}:${String(t.linkedCashTxId)}`)
    );

    // Build per-partner lifetime aggregates
    const statsMap = new Map<string, {
      openingCapital: number;
      capitalContributions: number;
      capitalWithdrawals: number;
      relievingSettlements: number;
      transfersIn: number;
      transfersOut: number;
      profitDrawn: number;
      netCapitalInvested: number;
      txCount: number;
      lastTxDate: Date | null;
    }>();

    const ensureStat = (id: string) => {
      if (!statsMap.has(id)) {
        statsMap.set(id, {
          openingCapital: 0,
          capitalContributions: 0,
          capitalWithdrawals: 0,
          relievingSettlements: 0,
          transfersIn: 0,
          transfersOut: 0,
          profitDrawn: 0,
          netCapitalInvested: 0,
          txCount: 0,
          lastTxDate: null
        });
      }
      return statsMap.get(id)!;
    };

    for (const p of partners) ensureStat(String(p._id));

    for (const tx of allTransactions) {
      const pid = String(tx.partnerId);
      const st = ensureStat(pid);
      const amt = Number(tx.amount || 0);
      st.txCount += 1;
      if (!st.lastTxDate || new Date(tx.transactionDate) > new Date(st.lastTxDate)) {
        st.lastTxDate = tx.transactionDate;
      }

      switch (tx.purpose as PartnerTransactionPurpose) {
        case 'OPENING_BALANCE':
          st.openingCapital += amt;
          break;
        case 'CAPITAL_CONTRIBUTION':
          st.capitalContributions += amt;
          break;
        case 'CAPITAL_WITHDRAWAL':
          st.capitalWithdrawals += amt;
          break;
        case 'PARTNER_RELIEVING_SETTLEMENT':
          st.relievingSettlements += amt;
          break;
        case 'PROFIT_PAYOUT':
          st.profitDrawn += amt;
          break;
        case 'INTERNAL_SHARE_TRANSFER':
          st.transfersOut += amt;
          if (tx.counterpartyPartnerId) {
            const cpid = String(tx.counterpartyPartnerId);
            const cst = ensureStat(cpid);
            cst.transfersIn += amt;
            cst.txCount += 1;
            if (!cst.lastTxDate || new Date(tx.transactionDate) > new Date(cst.lastTxDate)) {
              cst.lastTxDate = tx.transactionDate;
            }
          }
          break;
      }
    }

    for (const [, st] of statsMap.entries()) {
      st.netCapitalInvested =
        st.openingCapital +
        st.capitalContributions +
        st.transfersIn -
        st.capitalWithdrawals -
        st.relievingSettlements -
        st.transfersOut;
    }

    const enrichedPartners = partners.map((p: any) => {
      const st = ensureStat(String(p._id));
      return {
        ...p,
        ...st
      };
    });

    // Apply requested filters to displayed transactions
    const startBound = startDate ? new Date(`${String(startDate)}T00:00:00.000+05:30`) : null;
    const endBound = endDate ? new Date(`${String(endDate)}T23:59:59.999+05:30`) : null;

    const filteredTransactions = allTransactions.filter((tx: any) => {
      if (partnerId && partnerId !== 'ALL') {
        const pid = String(partnerId);
        if (String(tx.partnerId) !== pid && String(tx.counterpartyPartnerId || '') !== pid) return false;
      }
      if (purpose && purpose !== 'ALL' && tx.purpose !== String(purpose)) return false;
      if (paymentChannel && paymentChannel !== 'ALL' && tx.paymentChannel !== String(paymentChannel)) return false;
      if (branchId && branchId !== 'ALL' && String(tx.branchId || '') !== String(branchId)) return false;
      if (startBound && new Date(tx.transactionDate) < startBound) return false;
      if (endBound && new Date(tx.transactionDate) > endBound) return false;
      return true;
    });

    // Portfolio vs Capital Position (across all branches) & unlinked cashbook partner entry check
    let unlinkedCashbookCount = 0;
    const branchDocById = new Map<string, any>(branches.map((b: any) => [String(b._id), b]));
    const branchReconciliation = await mapAcrossBranches(undefined, async (b) => {
      const tenantKey = String(b._id);
      const fullBranch = branchDocById.get(tenantKey) || b;
      const [loanAgg, candidateCashTxs] = await Promise.all([
        Loan.aggregate([
          { $match: { branchId: b._id, status: { $in: ['ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD', 'BAD_DEBT'] } } },
          {
            $group: {
              _id: null,
              liveAndOverdueBalance: {
                $sum: {
                  $cond: [{ $ne: ['$status', 'BAD_DEBT'] }, { $ifNull: ['$outstandingTotal', 0] }, 0]
                }
              },
              badDebtBalance: {
                $sum: {
                  $cond: [{ $eq: ['$status', 'BAD_DEBT'] }, { $ifNull: ['$outstandingTotal', 0] }, 0]
                }
              }
            }
          }
        ]),
        CashTransaction.find({
          branchId: b._id,
          relatedEntityType: 'ADJUSTMENT',
          $or: [
            { vNo: { $regex: /^(PTS|PTR)-/i } },
            { category: { $regex: /PARTNER/i } },
            { description: { $regex: /\[Partner:/i } }
          ]
        })
          .select('_id vNo category description')
          .lean()
      ]);

      for (const tx of candidateCashTxs) {
        if (isPartnerCashbookRow(tx) && !linkedSet.has(`${tenantKey}:${String(tx._id)}`)) {
          unlinkedCashbookCount += 1;
        }
      }

      const caBalanceTotal = Array.isArray(fullBranch.currentAccounts) && fullBranch.currentAccounts.length > 0
        ? fullBranch.currentAccounts.reduce((s: number, ca: any) => s + Number(ca.balance || 0), 0)
        : Number(fullBranch.bankBalance || 0);

      return {
        branchId: b._id,
        branchName: b.name,
        branchCode: b.code,
        cashBalance: Number(fullBranch.cashBalance || b.cashBalance || 0),
        bankBalance: caBalanceTotal,
        liveAndOverdueBalance: Number(loanAgg[0]?.liveAndOverdueBalance || 0),
        badDebtBalance: Number(loanAgg[0]?.badDebtBalance || 0)
      };
    }).catch(() => [] as any[]);

    const summary = {
      partnerCount: enrichedPartners.length,
      activePartnerCount: enrichedPartners.filter((p: any) => p.status === 'ACTIVE').length,
      totalOpeningCapital: enrichedPartners.reduce((s: number, p: any) => s + p.openingCapital, 0),
      totalCapitalContributions: enrichedPartners.reduce((s: number, p: any) => s + p.capitalContributions, 0),
      totalCapitalWithdrawals: enrichedPartners.reduce((s: number, p: any) => s + p.capitalWithdrawals, 0),
      totalRelievingSettlements: enrichedPartners.reduce((s: number, p: any) => s + p.relievingSettlements, 0),
      totalProfitDrawn: enrichedPartners.reduce((s: number, p: any) => s + p.profitDrawn, 0),
      netCapitalInvested: enrichedPartners.reduce((s: number, p: any) => s + p.netCapitalInvested, 0),
      totalCashVault: branchReconciliation.reduce((s: number, b: any) => s + b.cashBalance, 0),
      totalBankCa: branchReconciliation.reduce((s: number, b: any) => s + b.bankBalance, 0),
      totalBalanceCollection: branchReconciliation.reduce((s: number, b: any) => s + b.liveAndOverdueBalance, 0),
      totalBadDebts: branchReconciliation.reduce((s: number, b: any) => s + b.badDebtBalance, 0),
      totalCompanyAssets: 0,
      capitalSurplusVariance: 0,
      unlinkedCashbookCount
    };
    summary.totalCompanyAssets =
      summary.totalCashVault + summary.totalBankCa + summary.totalBalanceCollection + summary.totalBadDebts;
    summary.capitalSurplusVariance = summary.totalCompanyAssets - summary.netCapitalInvested;

    res.json({
      success: true,
      partners: enrichedPartners,
      transactions: filteredTransactions,
      branches,
      branchReconciliation,
      summary
    });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message || 'Failed to load partner investments' });
  }
});

// POST /api/partners - Create a new partner (optionally with initial Opening Balance ledger entry)
router.post('/', requirePagePermission('partners', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const {
      name,
      phone = '',
      email = '',
      roleTitle = 'Managing Partner',
      sharePercent = 0,
      status = 'ACTIVE',
      joinedDate,
      notes = '',
      openingCapital = 0,
      openingDate
    } = req.body;

    const cleanName = String(name || '').trim();
    if (!cleanName) {
      res.status(400).json({ success: false, message: 'Partner name is required' });
      return;
    }

    const esc = cleanName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const dup = await withPrimary(() => Partner.findOne({ name: { $regex: new RegExp(`^${esc}$`, 'i') } }).lean());
    if (dup) {
      res.status(400).json({ success: false, message: `Partner "${dup.name}" already exists` });
      return;
    }

    const existingCodes = await withPrimary(() => Partner.find({}).select('code').lean());
    const code = getNextPartnerCode(existingCodes.map((p: any) => p.code));
    const parsedShare = Math.min(100, Math.max(0, Number(sharePercent) || 0));
    const parsedStatus: PartnerStatus = status === 'RELIEVED' ? 'RELIEVED' : 'ACTIVE';

    const partner = await withPrimary(() =>
      Partner.create({
        code,
        name: cleanName,
        phone: String(phone || '').trim(),
        email: String(email || '').trim(),
        roleTitle: String(roleTitle || 'Managing Partner').trim(),
        sharePercent: parsedShare,
        status: parsedStatus,
        joinedDate: joinedDate ? new Date(`${String(joinedDate).slice(0, 10)}T12:00:00.000Z`) : new Date(),
        relievedDate: parsedStatus === 'RELIEVED' ? new Date() : null,
        notes: String(notes || '').trim(),
        createdBy: req.user?.id || req.user?._id || null
      })
    );

    const openAmt = Number(openingCapital) || 0;
    let openingTransaction: any = null;
    if (openAmt > 0) {
      const voucherNumber = await generateNextPartnerVoucher();
      const txDateStr = openingDate
        ? String(openingDate).slice(0, 10)
        : joinedDate
          ? String(joinedDate).slice(0, 10)
          : getIstTodayDateKey();
      openingTransaction = await withPrimary(() =>
        PartnerTransaction.create({
          partnerId: partner._id,
          partnerName: partner.name,
          voucherNumber,
          transactionDate: new Date(`${txDateStr}T12:00:00.000Z`),
          purpose: 'OPENING_BALANCE',
          direction: 'INFLOW',
          amount: openAmt,
          paymentChannel: 'LEDGER_ONLY',
          description: `Opening Balance Capital for ${partner.name}`,
          remarks: 'Initial Z Ledger / Historical Opening Capital',
          source: 'PARTNER_MODULE',
          createdBy: req.user?.id || req.user?._id || null,
          createdByName: req.user?.name || ''
        })
      );
    }

    res.status(201).json({
      success: true,
      partner,
      openingTransaction
    });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message || 'Failed to create partner' });
  }
});

// PUT /api/partners/:id - Update partner metadata / relieving status
router.put('/:id', requirePagePermission('partners', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const partner = await withPrimary(() => Partner.findById(req.params.id));
    if (!partner) {
      res.status(404).json({ success: false, message: 'Partner not found' });
      return;
    }

    const { name, phone, email, roleTitle, sharePercent, status, joinedDate, relievedDate, notes } = req.body;
    const oldName = partner.name;

    if (name !== undefined && String(name).trim()) {
      const cleanName = String(name).trim();
      if (cleanName.toLowerCase() !== partner.name.toLowerCase()) {
        const esc = cleanName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const dup = await withPrimary(() =>
          Partner.findOne({ _id: { $ne: partner._id }, name: { $regex: new RegExp(`^${esc}$`, 'i') } }).lean()
        );
        if (dup) {
          res.status(400).json({ success: false, message: `Another partner named "${dup.name}" already exists` });
          return;
        }
      }
      partner.name = cleanName;
    }
    if (phone !== undefined) partner.phone = String(phone || '').trim();
    if (email !== undefined) partner.email = String(email || '').trim();
    if (roleTitle !== undefined) partner.roleTitle = String(roleTitle || '').trim();
    if (sharePercent !== undefined) partner.sharePercent = Math.min(100, Math.max(0, Number(sharePercent) || 0));
    if (status !== undefined) {
      partner.status = status === 'RELIEVED' ? 'RELIEVED' : 'ACTIVE';
      if (partner.status === 'RELIEVED' && !partner.relievedDate) {
        partner.relievedDate = relievedDate ? new Date(`${String(relievedDate).slice(0, 10)}T12:00:00.000Z`) : new Date();
      } else if (partner.status === 'ACTIVE') {
        partner.relievedDate = null;
      }
    }
    if (joinedDate !== undefined) {
      partner.joinedDate = joinedDate ? new Date(`${String(joinedDate).slice(0, 10)}T12:00:00.000Z`) : null;
    }
    if (relievedDate !== undefined && partner.status === 'RELIEVED') {
      partner.relievedDate = relievedDate ? new Date(`${String(relievedDate).slice(0, 10)}T12:00:00.000Z`) : partner.relievedDate;
    }
    if (notes !== undefined) partner.notes = String(notes || '').trim();

    await withPrimary(() => partner.save());

    if (partner.name !== oldName) {
      await withPrimary(() =>
        Promise.all([
          PartnerTransaction.updateMany({ partnerId: partner._id }, { $set: { partnerName: partner.name } }),
          PartnerTransaction.updateMany({ counterpartyPartnerId: partner._id }, { $set: { counterpartyPartnerName: partner.name } })
        ])
      );
    }

    res.json({ success: true, partner });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message || 'Failed to update partner' });
  }
});

// DELETE /api/partners/:id - Delete a partner only if they have no ledger transactions
router.delete('/:id', requirePagePermission('partners', 'DELETE'), async (req: Request, res: Response) => {
  try {
    const partner = await withPrimary(() => Partner.findById(req.params.id));
    if (!partner) {
      res.status(404).json({ success: false, message: 'Partner not found' });
      return;
    }

    const txExists = await withPrimary(() =>
      PartnerTransaction.exists({
        $or: [{ partnerId: partner._id }, { counterpartyPartnerId: partner._id }]
      })
    );
    if (txExists) {
      res.status(400).json({
        success: false,
        message: 'Cannot delete partner with recorded investment/payout transactions. Mark them as RELIEVED instead.'
      });
      return;
    }

    await withPrimary(() => Partner.findByIdAndDelete(partner._id));
    res.json({ success: true, message: 'Partner removed' });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message || 'Failed to delete partner' });
  }
});

// POST /api/partners/transactions - Record capital inflow, withdrawal, profit payout, relieving, opening balance, or share transfer
router.post('/transactions', requirePagePermission('partners', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const {
      partnerId,
      counterpartyPartnerId,
      purpose = 'CAPITAL_CONTRIBUTION',
      amount,
      paymentChannel = 'CASH',
      branchId,
      currentAccountId = '',
      transactionDate,
      description = '',
      remarks = ''
    } = req.body;

    const parsedPurpose = String(purpose || '').trim() as PartnerTransactionPurpose;
    if (!CAPITAL_PURPOSES.has(parsedPurpose) && parsedPurpose !== 'PROFIT_PAYOUT') {
      res.status(400).json({ success: false, message: 'Invalid transaction purpose' });
      return;
    }

    const numAmount = Number(amount);
    if (!Number.isFinite(numAmount) || numAmount <= 0) {
      res.status(400).json({ success: false, message: 'Amount must be a positive number' });
      return;
    }

    const partner = await withPrimary(() => Partner.findById(partnerId));
    if (!partner) {
      res.status(404).json({ success: false, message: 'Partner not found' });
      return;
    }

    let counterpartyPartner: any = null;
    if (parsedPurpose === 'INTERNAL_SHARE_TRANSFER') {
      if (!counterpartyPartnerId || String(counterpartyPartnerId) === String(partner._id)) {
        res.status(400).json({ success: false, message: 'Select a different receiving partner for an internal share transfer' });
        return;
      }
      counterpartyPartner = await withPrimary(() => Partner.findById(counterpartyPartnerId));
      if (!counterpartyPartner) {
        res.status(404).json({ success: false, message: 'Receiving partner not found' });
        return;
      }
    }

    const resolvedChannel: PartnerPaymentChannel =
      parsedPurpose === 'INTERNAL_SHARE_TRANSFER' || parsedPurpose === 'OPENING_BALANCE'
        ? (paymentChannel === 'CASH' || paymentChannel === 'BANK' ? (parsedPurpose === 'INTERNAL_SHARE_TRANSFER' ? 'LEDGER_ONLY' : paymentChannel) : 'LEDGER_ONLY')
        : (['CASH', 'BANK', 'LEDGER_ONLY'].includes(String(paymentChannel)) ? (paymentChannel as PartnerPaymentChannel) : 'CASH');

    const direction = resolvePurposeDirection(parsedPurpose);
    const txDateKey = transactionDate ? String(transactionDate).slice(0, 10) : getIstTodayDateKey();
    const txDate = new Date(`${txDateKey}T12:00:00.000Z`);

    let targetBranch: any = null;
    let linkedCashTxId = '';
    let linkedCashTenant = '';
    let cashbookVoucher = '';

    if (resolvedChannel === 'CASH' || resolvedChannel === 'BANK') {
      if (!branchId || String(branchId) === 'ALL') {
        res.status(400).json({ success: false, message: 'Select a specific Branch when channel is Cash or Bank/CA' });
        return;
      }
      targetBranch = await withPrimary(() => Branch.findById(branchId));
      if (!targetBranch) {
        res.status(404).json({ success: false, message: 'Selected branch not found' });
        return;
      }

      if (direction === 'OUTFLOW') {
        if (resolvedChannel === 'CASH' && Number(targetBranch.cashBalance || 0) < numAmount) {
          res.status(400).json({
            success: false,
            message: `Insufficient cash balance in ${targetBranch.name}. Available Cash: ₹${Number(targetBranch.cashBalance || 0).toLocaleString('en-IN')}`
          });
          return;
        }
        if (resolvedChannel === 'BANK' && currentAccountId && Array.isArray(targetBranch.currentAccounts)) {
          const ca = targetBranch.currentAccounts.find((c: any) => String(c._id) === String(currentAccountId));
          if (ca && Number(ca.balance || 0) < numAmount) {
            res.status(400).json({
              success: false,
              message: `Insufficient ${ca.label || 'CA'} balance in ${targetBranch.name}. Available: ₹${Number(ca.balance || 0).toLocaleString('en-IN')}`
            });
            return;
          }
        }
      }

      const purposeLabelMap: Record<PartnerTransactionPurpose, string> = {
        OPENING_BALANCE: 'PARTNER OPENING CAPITAL',
        CAPITAL_CONTRIBUTION: 'PARTNER CAPITAL ADDED',
        CAPITAL_WITHDRAWAL: 'PARTNER CAPITAL WITHDRAWAL',
        PROFIT_PAYOUT: 'PARTNER PROFIT PAYOUT',
        PARTNER_RELIEVING_SETTLEMENT: 'PARTNER RELIEVING SETTLEMENT',
        INTERNAL_SHARE_TRANSFER: 'PARTNER SHARE TRANSFER'
      };
      const isCredit = direction === 'INFLOW';
      cashbookVoucher = `${isCredit ? 'PTS' : 'PTR'}-${Date.now().toString().slice(-6)}`;
      const cashbookDesc = `[Partner: ${partner.name}] ${description ? String(description).trim() : purposeLabelMap[parsedPurpose]}`;

      const savedCashTx = await recordCashbookEntry({
        branchId: targetBranch._id,
        transactionDate: txDate,
        type: isCredit ? 'CREDIT' : 'DEBIT',
        accountType: resolvedChannel === 'BANK' ? 'BANK' : 'CASH',
        category: purposeLabelMap[parsedPurpose],
        amount: numAmount,
        vNo: cashbookVoucher,
        relatedEntityType: 'ADJUSTMENT',
        description: cashbookDesc,
        createdById: req.user?.id || req.user?._id || null
      });

      if (resolvedChannel === 'BANK') {
        await adjustBranchCurrentAccountBalance(targetBranch._id, {
          currentAccountId: currentAccountId || undefined,
          delta: isCredit ? numAmount : -numAmount,
          fallbackSingleCa: true
        });
      }

      linkedCashTxId = String(savedCashTx._id);
      linkedCashTenant = String(targetBranch._id);
      invalidateLedgerCache(targetBranch._id);
    }

    const voucherNumber = cashbookVoucher || (await generateNextPartnerVoucher());
    const txDoc = await withPrimary(() =>
      PartnerTransaction.create({
        partnerId: partner._id,
        partnerName: partner.name,
        counterpartyPartnerId: counterpartyPartner?._id || null,
        counterpartyPartnerName: counterpartyPartner?.name || '',
        voucherNumber,
        transactionDate: txDate,
        purpose: parsedPurpose,
        direction,
        amount: numAmount,
        paymentChannel: resolvedChannel,
        branchId: targetBranch?._id || null,
        branchName: targetBranch?.name || '',
        currentAccountId: currentAccountId ? String(currentAccountId) : '',
        linkedCashTxId,
        linkedCashTenant,
        description: String(description || '').trim(),
        remarks: String(remarks || '').trim(),
        source: 'PARTNER_MODULE',
        createdBy: req.user?.id || req.user?._id || null,
        createdByName: req.user?.name || ''
      })
    );

    if (parsedPurpose === 'PARTNER_RELIEVING_SETTLEMENT' && partner.status !== 'RELIEVED') {
      partner.status = 'RELIEVED';
      partner.relievedDate = txDate;
      await withPrimary(() => partner.save());
    }

    res.status(201).json({ success: true, transaction: txDoc });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message || 'Failed to record partner transaction' });
  }
});

// DELETE /api/partners/transactions/:id - Delete entry and atomically reverse linked Cashbook / Branch balance
router.delete('/transactions/:id', requirePagePermission('partners', 'DELETE'), async (req: Request, res: Response) => {
  try {
    const tx = await withPrimary(() => PartnerTransaction.findById(req.params.id).lean());
    if (!tx) {
      res.status(404).json({ success: false, message: 'Partner transaction not found' });
      return;
    }

    let reversedCashbook = false;
    if (tx.linkedCashTxId && tx.linkedCashTenant) {
      const cashTx = await withTenant(String(tx.linkedCashTenant), () =>
        CashTransaction.findById(tx.linkedCashTxId)
      );
      if (cashTx) {
        const revDelta = cashTx.type === 'CREDIT' ? -Number(cashTx.amount || 0) : Number(cashTx.amount || 0);
        const incField = cashTx.accountType === 'BANK' ? 'bankBalance' : 'cashBalance';
        await withPrimary(() =>
          Branch.findByIdAndUpdate(tx.linkedCashTenant, { $inc: { [incField]: revDelta } })
        );
        if (cashTx.accountType === 'BANK') {
          await adjustBranchCurrentAccountBalance(tx.linkedCashTenant, {
            currentAccountId: tx.currentAccountId || undefined,
            delta: revDelta,
            fallbackSingleCa: true
          });
        }
        await withTenant(String(tx.linkedCashTenant), () =>
          CashTransaction.findByIdAndDelete(cashTx._id)
        );
        invalidateLedgerCache(tx.linkedCashTenant);
        reversedCashbook = true;
      }
    }

    await withPrimary(() => PartnerTransaction.findByIdAndDelete(tx._id));

    await archiveDeletedRecord({
      req,
      sourcePage: 'partners',
      entityType: 'PARTNER_TRANSACTION',
      originalId: tx._id,
      recordLabel: `${tx.voucherNumber} (${tx.partnerName} ₹${Number(tx.amount || 0).toLocaleString('en-IN')})`,
      branchId: tx.branchId || undefined,
      amount: tx.amount,
      reason: reversedCashbook ? 'Deleted Partner Transaction + Reversed Cashbook Entry' : 'Deleted Partner Ledger Entry',
      snapshot: tx
    }).catch(() => {});

    res.json({
      success: true,
      reversedCashbook,
      message: reversedCashbook
        ? 'Partner entry deleted and linked Cashbook balance reversed'
        : 'Partner ledger entry deleted'
    });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message || 'Failed to delete partner transaction' });
  }
});

// POST /api/partners/sync-cashbook - Backfill existing Cashbook Partner entries into Partner Investments ledger
router.post('/sync-cashbook', requirePagePermission('partners', 'EDIT'), async (req: Request, res: Response) => {
  try {
    let importedCount = 0;

    await mapAcrossBranches(undefined, async (b) => {
      const tenantKey = String(b._id || 'PRIMARY');
      const txs = await CashTransaction.find({
        ...(b._id ? { branchId: b._id } : {}),
        relatedEntityType: 'ADJUSTMENT',
        $or: [
          { vNo: { $regex: /^(PTS|PTR)-/i } },
          { category: { $regex: /PARTNER/i } },
          { description: { $regex: /\[Partner:/i } }
        ]
      })
        .sort({ transactionDate: 1, createdAt: 1 })
        .lean();

      for (const tx of txs) {
        if (!isPartnerCashbookRow(tx)) continue;
        const already = await withPrimary(() =>
          PartnerTransaction.exists({ linkedCashTxId: String(tx._id), linkedCashTenant: tenantKey })
        );
        if (already) continue;
        await syncCashbookEntryToPartnerLedger({
          tx,
          branch: b,
          tenantKey,
          user: req.user
        });
        importedCount += 1;
      }
    });

    res.json({
      success: true,
      importedCount,
      message: importedCount > 0
        ? `Synced ${importedCount} historical Cashbook Partner entries into Partner Investments`
        : 'All Cashbook Partner entries are already synced'
    });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message || 'Sync failed' });
  }
});

export default router;
