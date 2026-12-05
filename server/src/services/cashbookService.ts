import mongoose from 'mongoose';
import { Branch } from '../models/Branch';
import { CashTransaction, TransactionType, AccountType } from '../models/CashTransaction';
import { withTenant } from '../config/tenantContext';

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
    createdById = null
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
  const branch = await Branch.findByIdAndUpdate(
    branchId,
    { $inc: { [incField]: delta } },
    { new: true }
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
        createdById
      });
      return await transaction.save();
    });
    return savedTx;
  } catch (err) {
    await Branch.findByIdAndUpdate(branchId, { $inc: { [incField]: -delta } }).catch(() => null);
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
  const sourceBranch = await withTenant('PP', () => Branch.findById(sourceBranchId));
  const destBranch = await withTenant('PP', () => Branch.findById(destinationBranchId));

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
