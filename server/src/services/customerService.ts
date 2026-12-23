import { Counter } from '../models/Counter';
import { Customer } from '../models/Customer';
import { Loan } from '../models/Loan';
import { CollectionDeletionRequest } from '../models/CollectionDeletionRequest';

/**
 * 100% Collision-Proof Atomic Sequential Customer ID Generator.
 * Uses atomic MongoDB `$inc` via Counter model to guarantee unique IDs
 * across concurrent customer creation requests.
 */
export async function getNextCustomerId(branchCode: string = 'PP'): Promise<string> {
  const bCode = (branchCode || 'PP').trim().toUpperCase();
  const prefix = `VIGO-${bCode}-CUST-`;
  const counterId = `cust_${bCode}`;

  // Ensure counter is initialized
  const existingCounter = await Counter.findById(counterId);
  if (!existingCounter) {
    const existing = await Customer.find({
      customerId: { $regex: `^(?:VIGO|ATH)-${bCode}-CUST-\\d+$` }
    }).select('customerId').lean();

    let maxSeq = 0;
    for (const c of existing) {
      if (c.customerId) {
        const match = c.customerId.match(/\d+$/);
        if (match) {
          const num = parseInt(match[0], 10);
          if (num > maxSeq) maxSeq = num;
        }
      }
    }
    const count = await Customer.countDocuments();
    maxSeq = Math.max(maxSeq, count);

    await Counter.updateOne(
      { _id: counterId },
      { $setOnInsert: { seq: maxSeq } },
      { upsert: true }
    );
  }

  // Atomically increment counter
  const counter = await Counter.findByIdAndUpdate(
    counterId,
    { $inc: { seq: 1 } },
    { upsert: true, new: true }
  );

  let seq = counter.seq;
  let candidate = `${prefix}${String(seq).padStart(4, '0')}`;

  while (await Customer.exists({ customerId: candidate })) {
    const next = await Counter.findByIdAndUpdate(
      counterId,
      { $inc: { seq: 1 } },
      { new: true }
    );
    seq = next.seq;
    candidate = `${prefix}${String(seq).padStart(4, '0')}`;
  }

  return candidate;
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const VALID_CUSTOMER_ID_INPUT_RE = /^(?:((?:ATH|VIGO)-[A-Z0-9]+-))?CUST-(\d+)$/i;

/**
 * Validates and updates a customer's `customerId` (accepting short "CUST-0045" or canonical
 * "VIGO-PP-CUST-0045"), checks branch uniqueness, and rewrites matching customer-code segments
 * across all linked `Loan.loanNumber` values.
 */
export async function updateCustomerIdAndSyncLoans(
  customer: any,
  rawNextCustomerId: unknown,
  defaultPrefix = 'VIGO-PP-'
): Promise<{ changed: boolean; errorStatus?: number; errorMessage?: string; updatedLoansCount?: number }> {
  const rawClean = String(rawNextCustomerId || '').trim().toUpperCase();
  const match = rawClean.match(VALID_CUSTOMER_ID_INPUT_RE);
  if (!match) {
    return {
      changed: false,
      errorStatus: 400,
      errorMessage: 'Invalid Customer ID format. Use short format CUST-0045 (CUST- followed by numbers).'
    };
  }

  const prevCid = String(customer?.customerId || '').trim().toUpperCase();
  const existingPrefixMatch = prevCid.match(/^((?:ATH|VIGO)-[A-Z0-9]+-)CUST-/i);
  const resolvedPrefix = match[1]
    ? match[1].toUpperCase()
    : (existingPrefixMatch ? existingPrefixMatch[1].toUpperCase() : defaultPrefix);
  const nextCid = `${resolvedPrefix}CUST-${match[2]}`;

  if (nextCid === prevCid) {
    return { changed: false, updatedLoansCount: 0 };
  }

  const existing = await Customer.findOne({ customerId: nextCid, _id: { $ne: customer._id } })
    .select('_id name customerId')
    .lean();
  if (existing) {
    return {
      changed: false,
      errorStatus: 400,
      errorMessage: `Cannot update: Customer ID "${nextCid}" already belongs to ${(existing as any).name}`
    };
  }

  customer.customerId = nextCid;
  const linkedLoans = await Loan.find({ customerId: customer._id });
  let updatedLoansCount = 0;

  for (const ln of linkedLoans) {
    const oldLoanNum = String(ln.loanNumber || '').trim();
    if (!oldLoanNum) continue;

    let nextLoanNum = oldLoanNum;
    if (prevCid && new RegExp(escapeRegex(prevCid), 'i').test(oldLoanNum)) {
      nextLoanNum = oldLoanNum.replace(new RegExp(escapeRegex(prevCid), 'gi'), nextCid);
    } else if (/(?:(?:VIGO|ATH)-[A-Z0-9]+-)?CUST-\d+/i.test(oldLoanNum)) {
      nextLoanNum = oldLoanNum.replace(/(?:(?:VIGO|ATH)-[A-Z0-9]+-)?CUST-\d+/i, nextCid);
    }

    if (nextLoanNum !== oldLoanNum) {
      let candidate = nextLoanNum;
      let suffix = 2;
      while (await Loan.exists({ loanNumber: candidate, _id: { $ne: ln._id } })) {
        candidate = `${nextLoanNum}-${suffix}`;
        suffix += 1;
      }
      ln.loanNumber = candidate;
      await ln.save();
      await CollectionDeletionRequest.updateMany(
        { loanId: ln._id },
        { $set: { loanNumber: candidate } }
      ).catch(() => {});
      updatedLoansCount += 1;
    }
  }

  return { changed: true, updatedLoansCount };
}
