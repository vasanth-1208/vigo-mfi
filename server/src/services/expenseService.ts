import { Counter } from '../models/Counter';
import { Expense } from '../models/Expense';

export type VoucherEntryType = 'DR' | 'CR';

const initializedCounters = new Set<string>();

/**
 * Resolves Indian Financial Year (Apr 1 - Mar 31 in IST) key & UTC bounds for a given date.
 */
export function getFinancialYearBounds(dateInput?: Date | string): {
  fyKey: string;
  fyStart: Date;
  fyEnd: Date;
} {
  const raw = dateInput ? new Date(dateInput) : new Date();
  const safeDate = isNaN(raw.getTime()) ? new Date() : raw;
  const ist = new Date(safeDate.getTime() + 5.5 * 3600 * 1000);
  const year = ist.getUTCFullYear();
  const month = ist.getUTCMonth() + 1; // 1..12

  const fyStartYear = month >= 4 ? year : year - 1;
  const fyKey = `${fyStartYear}-${String(fyStartYear + 1).slice(-2)}`;
  const fyStart = new Date(Date.UTC(fyStartYear, 3, 1, 0, 0, 0, 0) - 5.5 * 3600 * 1000);
  const fyEnd = new Date(Date.UTC(fyStartYear + 1, 2, 31, 23, 59, 59, 999) - 5.5 * 3600 * 1000);

  return { fyKey, fyStart, fyEnd };
}

async function ensureVoucherCounterInitialized(
  bCode: string,
  vType: VoucherEntryType,
  fyKey: string,
  fyStart: Date,
  fyEnd: Date
) {
  const cacheKey = `${bCode}:${vType}:${fyKey}`;
  if (initializedCounters.has(cacheKey)) return;

  const counterId = `voucher_${bCode}_${vType}_FY_${fyKey}`;
  const existing = await Counter.findById(counterId);

  if (!existing) {
    let maxSeq = 0;

    // Inspect existing vouchers within the exact Financial Year & DR/CR type
    const regexPattern = `^(?:VIGO|ATH)-${bCode}-VCH-${vType}-\\d+$`;
    const expenses = await Expense.find({
      voucherNumber: { $regex: regexPattern },
      expenseDate: { $gte: fyStart, $lte: fyEnd }
    })
      .select('voucherNumber')
      .lean();

    for (const exp of expenses) {
      if (exp.voucherNumber) {
        const match = exp.voucherNumber.match(/\d+$/);
        if (match) {
          const num = parseInt(match[0], 10);
          if (num > maxSeq) maxSeq = num;
        }
      }
    }

    await Counter.updateOne(
      { _id: counterId },
      { $setOnInsert: { seq: maxSeq } },
      { upsert: true }
    );
  }

  initializedCounters.add(cacheKey);
}

/**
 * Resetting Financial Year (April 1st) & Type-Independent Sequential Voucher Number Generator.
 * Format: VIGO-<branchCode>-VCH-<DR|CR>-<0001> (e.g. VIGO-PP-VCH-DR-0001, VIGO-PP-VCH-CR-0001)
 */
export async function getNextVoucherNumber(
  branchCode: string = 'PP',
  voucherType: VoucherEntryType = 'DR',
  expenseDate?: Date | string
): Promise<string> {
  const bCode = (branchCode || 'PP').trim().toUpperCase();
  const vType: VoucherEntryType = voucherType === 'CR' ? 'CR' : 'DR';
  const { fyKey, fyStart, fyEnd } = getFinancialYearBounds(expenseDate);

  await ensureVoucherCounterInitialized(bCode, vType, fyKey, fyStart, fyEnd);

  const counterId = `voucher_${bCode}_${vType}_FY_${fyKey}`;

  const counter = await Counter.findByIdAndUpdate(
    counterId,
    { $inc: { seq: 1 } },
    { upsert: true, new: true }
  );

  let seq = counter.seq;
  let candidate = `VIGO-${bCode}-VCH-${vType}-${String(seq).padStart(4, '0')}`;

  // Guard uniqueness within this same Financial Year
  while (
    await Expense.exists({
      voucherNumber: candidate,
      expenseDate: { $gte: fyStart, $lte: fyEnd }
    })
  ) {
    const next = await Counter.findByIdAndUpdate(
      counterId,
      { $inc: { seq: 1 } },
      { new: true }
    );
    seq = next.seq;
    candidate = `VIGO-${bCode}-VCH-${vType}-${String(seq).padStart(4, '0')}`;
  }

  return candidate;
}
