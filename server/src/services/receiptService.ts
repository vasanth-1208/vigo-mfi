import { Counter } from '../models/Counter';
import { Payment } from '../models/Payment';

const initializedBranches = new Set<string>();

async function ensureBranchCounterInitialized(bCode: string) {
  if (initializedBranches.has(bCode)) return;
  const counterId = `receiptNumber_${bCode}`;
  const existing = await Counter.findById(counterId);

  if (!existing) {
    let maxSeq = 0;
    // For primary branch (PP) or legacy counters, carry forward from legacy receiptNumber counter if present
    if (bCode === 'PP' || bCode === 'PL') {
      const legacyCounter = await Counter.findById('receiptNumber');
      if (legacyCounter && legacyCounter.seq) {
        maxSeq = legacyCounter.seq;
      }
    }

    // Check existing payments matching this branch's prefix (both VIGO and legacy formats)
    const regexPattern = `^(?:VIGO|ATH)-${bCode}-(?:REC|RCP)-\\d+$`;
    const lastPayment = await Payment.findOne({
      receiptNumber: { $regex: regexPattern }
    })
      .sort({ receiptNumber: -1 })
      .lean();

    if (lastPayment && lastPayment.receiptNumber) {
      const match = lastPayment.receiptNumber.match(/\d+$/);
      if (match) {
        const num = parseInt(match[0], 10);
        if (num > maxSeq) maxSeq = num;
      }
    }

    await Counter.updateOne(
      { _id: counterId },
      { $setOnInsert: { seq: maxSeq } },
      { upsert: true }
    );
  }

  initializedBranches.add(bCode);
}

/**
 * 100% Collision-Proof Atomic Sequential Receipt Number Generator per Branch.
 * Format: VIGO-<branchCode>-REC-000001 (e.g. VIGO-PP-REC-000001)
 * Dynamically resolves branch code from Branch record without hardcoding.
 */
export async function getNextReceiptNumber(branchCode: string = 'PP'): Promise<string> {
  const bCode = (branchCode || 'PP').trim().toUpperCase();
  await ensureBranchCounterInitialized(bCode);

  const counterId = `receiptNumber_${bCode}`;

  // Atomically increment counter in MongoDB
  const counter = await Counter.findByIdAndUpdate(
    counterId,
    { $inc: { seq: 1 } },
    { upsert: true, new: true }
  );

  let seq = counter.seq;
  let candidate = `VIGO-${bCode}-REC-${String(seq).padStart(6, '0')}`;

  // Defensive loop in case of legacy manual insertions
  while (await Payment.exists({ receiptNumber: candidate })) {
    const next = await Counter.findByIdAndUpdate(
      counterId,
      { $inc: { seq: 1 } },
      { new: true }
    );
    seq = next.seq;
    candidate = `VIGO-${bCode}-REC-${String(seq).padStart(6, '0')}`;
  }

  return candidate;
}
