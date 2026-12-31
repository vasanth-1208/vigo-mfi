import mongoose from 'mongoose';
import { Branch } from '../models/Branch';
import { CashTransaction, TransactionType, AccountType } from '../models/CashTransaction';
import { withTenant, withPrimary } from '../config/tenantContext';
import { formatShortLoanNumber } from '../utils/loanNumberSearch';

export interface RecordCashbookEntryInput {
  branchId: string | mongoose.Types.ObjectId;
  transactionDate?: Date;
  type: TransactionType;
  accountType?: AccountType;
  category: string;
  amount: number;
  vNo?: string;
  relatedEntityType?: 'LOAN_DISBURSEMENT' | 'COLLECTION' | 'EXPENSE' | 'BRANCH_TRANSFER' | 'ADJUSTMENT' | 'SETTLEMENT';
  relatedEntityId?: string | mongoose.Types.ObjectId | null;
  description?: string;
  createdById?: string | mongoose.Types.ObjectId | null;
  savingsReturnSource?: 'BRANCH_VAULT' | 'STAFF_HANDOVER' | null;
}

export async function recordCashbookEntry(input: RecordCashbookEntryInput): Promise<any> {
  const {
    branchId,
    transactionDate = new Date(),
    type,
    accountType = 'CASH',
    category,
    amount,
    vNo = '',
    relatedEntityType = 'ADJUSTMENT',
    relatedEntityId = null,
    description = '',
    createdById = null,
    savingsReturnSource = null
  } = input;

  const numAmount = Number(amount);
  if (!Number.isFinite(numAmount) || numAmount <= 0) {
    throw new Error('Transaction amount must be a positive number');
  }
  if (type !== 'CREDIT' && type !== 'DEBIT') {
    throw new Error(`Invalid cashbook entry type: ${type}`);
  }

  // Atomically update branch balance first so we get the accurate runningBalance
  const delta = type === 'CREDIT' ? numAmount : -numAmount;
  const incField = accountType === 'CASH' ? 'cashBalance' : 'bankBalance';
  const branch = await withPrimary(() =>
    Branch.findByIdAndUpdate(
      branchId,
      { $inc: { [incField]: delta } },
      { new: true }
    )
  );
  if (!branch) {
    throw new Error(`Branch with ID ${branchId} not found`);
  }

  const runningBalance = accountType === 'CASH' ? (branch.cashBalance ?? 0) : (branch.bankBalance ?? 0);

  // Create transaction entry scoped to the target branch cluster
  try {
    const savedTx = await withTenant(String(branchId), async () => {
      const transaction = new CashTransaction({
        branchId,
        transactionDate,
        type,
        accountType,
        category,
        amount: numAmount,
        vNo,
        relatedEntityType,
        relatedEntityId,
        description,
        runningBalance,
        createdById,
        ...(savingsReturnSource ? { savingsReturnSource } : {})
      });
      return await transaction.save();
    });
    return savedTx;
  } catch (err) {
    await withPrimary(() =>
      Branch.findByIdAndUpdate(branchId, { $inc: { [incField]: -delta } })
    ).catch(() => null);
    throw err;
  }
}

export async function recordBranchTransferSideEntry(opts: {
  side: 'DEBIT' | 'CREDIT';
  sourceBranchId: string | mongoose.Types.ObjectId;
  destinationBranchId: string | mongoose.Types.ObjectId;
  amount: number;
  accountType: AccountType;
  transferId: string | mongoose.Types.ObjectId;
  createdById: string | mongoose.Types.ObjectId | null;
  purpose: string;
  transactionDate?: Date;
  transferNumber?: string;
}): Promise<any> {
  const {
    side,
    sourceBranchId,
    destinationBranchId,
    amount,
    accountType,
    transferId,
    createdById,
    purpose,
    transactionDate,
    transferNumber
  } = opts;
  const sourceBranch = await withPrimary(() => Branch.findById(sourceBranchId));
  const destBranch = await withPrimary(() => Branch.findById(destinationBranchId));

  if (!sourceBranch || !destBranch) {
    throw new Error('Invalid source or destination branch');
  }

  const txDate = transactionDate || new Date();

  if (side === 'DEBIT') {
    return recordCashbookEntry({
      branchId: sourceBranchId,
      transactionDate: txDate,
      type: 'DEBIT',
      accountType,
      category: `BRANCH TRANSFER TO ${destBranch.name.toUpperCase()}`,
      amount,
      vNo: transferNumber || '',
      relatedEntityType: 'BRANCH_TRANSFER',
      relatedEntityId: transferId,
      description: `Transfer to ${destBranch.name}. Purpose: ${purpose || 'Inter-branch funding'}`,
      createdById
    });
  }

  return recordCashbookEntry({
    branchId: destinationBranchId,
    transactionDate: txDate,
    type: 'CREDIT',
    accountType,
    category: `BRANCH TRANSFER FROM ${sourceBranch.name.toUpperCase()}`,
    amount,
    vNo: transferNumber || '',
    relatedEntityType: 'BRANCH_TRANSFER',
    relatedEntityId: transferId,
    description: `Transfer from ${sourceBranch.name}. Purpose: ${purpose || 'Inter-branch funding'}`,
    createdById
  });
}

export async function recordBranchTransferTransactions(
  sourceBranchId: string | mongoose.Types.ObjectId,
  destinationBranchId: string | mongoose.Types.ObjectId,
  amount: number,
  accountType: AccountType,
  transferId: string | mongoose.Types.ObjectId,
  createdById: string | mongoose.Types.ObjectId | null,
  purpose: string,
  transactionDate?: Date,
  transferNumber?: string
): Promise<void> {
  await recordBranchTransferSideEntry({
    side: 'DEBIT',
    sourceBranchId,
    destinationBranchId,
    amount,
    accountType,
    transferId,
    createdById,
    purpose,
    transactionDate,
    transferNumber
  });

  await recordBranchTransferSideEntry({
    side: 'CREDIT',
    sourceBranchId,
    destinationBranchId,
    amount,
    accountType,
    transferId,
    createdById,
    purpose,
    transactionDate,
    transferNumber
  });
}

export async function adjustBranchCurrentAccountBalance(
  branchId: string | mongoose.Types.ObjectId,
  opts: { currentAccountId?: any; referenceNo?: string; delta: number; fallbackSingleCa?: boolean }
): Promise<boolean> {
  const { currentAccountId, referenceNo = '', delta, fallbackSingleCa = false } = opts;
  if (!branchId || !Number.isFinite(delta) || delta === 0) return false;
  const branchDoc = await withPrimary(() => Branch.findById(branchId)).catch(() => null);
  if (!branchDoc || !Array.isArray(branchDoc.currentAccounts) || branchDoc.currentAccounts.length === 0) {
    return false;
  }
  let targetIdx = -1;
  if (currentAccountId) {
    targetIdx = branchDoc.currentAccounts.findIndex((ca: any) => String(ca._id) === String(currentAccountId));
  }
  if (targetIdx < 0 && referenceNo) {
    targetIdx = branchDoc.currentAccounts.findIndex(
      (ca: any) => ca.accountNumber && String(referenceNo).includes(String(ca.accountNumber).slice(-4))
    );
  }
  if (targetIdx < 0 && fallbackSingleCa && branchDoc.currentAccounts.length === 1) {
    targetIdx = 0;
  }
  if (targetIdx < 0) return false;
  branchDoc.currentAccounts[targetIdx].balance = Number(branchDoc.currentAccounts[targetIdx].balance || 0) + delta;
  branchDoc.caUpdatedAt = new Date();
  branchDoc.markModified('currentAccounts');
  await withPrimary(() => branchDoc.save()).catch(() => {});
  return true;
}

export interface RecordSavingsReturnRefundInput {
  branchId: string | mongoose.Types.ObjectId;
  loanId: string | mongoose.Types.ObjectId;
  loanNumber: string;
  groupName?: string;
  savingsAmount: number;
  transactionDate: Date;
  accountType: AccountType;
  paymentMethod?: string;
  currentAccountId?: string | mongoose.Types.ObjectId | null;
  referenceNo?: string;
  remarks?: string;
  createdById?: string | mongoose.Types.ObjectId | null;
  savingsReturnSource?: 'BRANCH_VAULT' | 'STAFF_HANDOVER' | null;
}

/**
 * Records a Cashbook DEBIT entry for customer savings returned upon loan closure
 * (shared by early settlement and normal weekly/monthly full-cycle completion).
 * Idempotent per loan so a repeated closure transition cannot double-refund.
 */
export async function recordSavingsReturnRefundOnClosure(
  input: RecordSavingsReturnRefundInput
): Promise<boolean> {
  const amt = Number(input.savingsAmount) || 0;
  if (amt <= 0) return false;

  const alreadyRecorded = await withTenant(String(input.branchId), async () =>
    CashTransaction.exists({
      branchId: input.branchId,
      relatedEntityType: 'SETTLEMENT',
      relatedEntityId: input.loanId,
      type: 'DEBIT',
      category: /^SAVINGS RETURN REFUND/i
    })
  );
  if (alreadyRecorded) return false;

  const grpLabel = (input.groupName || 'GROUP').trim().toUpperCase();
  const extraDesc = input.remarks ? ` Note: ${input.remarks}` : '';
  await recordCashbookEntry({
    branchId: input.branchId,
    transactionDate: input.transactionDate,
    type: 'DEBIT',
    accountType: input.accountType,
    category: `SAVINGS RETURN REFUND - ${grpLabel}`,
    amount: amt,
    vNo: input.loanNumber,
    relatedEntityType: 'SETTLEMENT',
    relatedEntityId: input.loanId,
    description: `Savings return refunded to customer upon account closure for loan ${formatShortLoanNumber(input.loanNumber)}.${extraDesc}`,
    createdById: input.createdById ?? null,
    savingsReturnSource: input.savingsReturnSource ?? null
  });

  if (
    input.accountType === 'BANK' &&
    (String(input.paymentMethod || '').toUpperCase() === 'BANK_TRANSFER' || input.currentAccountId)
  ) {
    await adjustBranchCurrentAccountBalance(input.branchId, {
      currentAccountId: input.currentAccountId,
      referenceNo: input.referenceNo,
      delta: -amt,
      fallbackSingleCa: true
    });
  }
  return true;
}
