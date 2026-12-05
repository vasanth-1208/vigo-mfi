import { ILoan } from '../models/Loan';

export interface EarlySettlementQuote {
  loanId: string;
  loanNumber: string;
  repaymentFrequency?: string;
  collectionDay?: string;
  elapsedWeeks: number;
  tenureWeeks: number;
  outstandingTotal: number;
  outstandingPrincipal: number;
  outstandingInterest: number;
  savingsAmount: number;
  totalPaid: number;
  totalPayable: number;
  discountTier: string;
  discountPercent: number;
  discountAmount: number;
  netInterestToPay: number;
  totalSettlementAmount: number;
}

export function calculateEarlySettlement(
  loan: any,
  settlementDate: Date = new Date()
): EarlySettlementQuote {
  const start = new Date(loan.disbursedDate || loan.loanDate || loan.createdAt || new Date());
  const isMonthly =
    String(loan.repaymentFrequency || '').toUpperCase() === 'MONTHLY' ||
    String(loan.collectionDay || '').toUpperCase() === 'MONTHLY';
  const diffTime = Math.max(0, settlementDate.getTime() - start.getTime());
  const elapsedWeeks = isMonthly
    ? Math.max(
        0,
        (settlementDate.getUTCFullYear() - start.getUTCFullYear()) * 12 +
          (settlementDate.getUTCMonth() - start.getUTCMonth()) -
          (settlementDate.getUTCDate() < start.getUTCDate() ? 1 : 0)
      )
    : Math.floor(diffTime / (1000 * 60 * 60 * 24 * 7));

  const tenureWeeks = Number(loan.tenureWeeks) || 0;
  const discountPercent = 0;
  const discountTier = 'Manual / Negotiated Discount';

  const totalPayable = Number(loan.totalPayable) || (Number(loan.principal) + Number(loan.interestAmount || 0) + Number(loan.savingsAmount || 0));
  const totalPaid = Number(loan.totalPaid) || 0;
  
  // Total contractual remaining balance
  const outstandingTotal = loan.outstandingTotal !== undefined && loan.outstandingTotal >= 0
    ? Number(loan.outstandingTotal)
    : Math.max(0, totalPayable - totalPaid);

  const outPrincipal = loan.outstandingPrincipal !== undefined && loan.outstandingPrincipal >= 0
    ? Number(loan.outstandingPrincipal)
    : Math.max(0, (Number(loan.principal) || 0) - totalPaid);

  const outInterest = loan.outstandingInterest !== undefined && loan.outstandingInterest >= 0
    ? Number(loan.outstandingInterest)
    : Math.max(0, (Number(loan.interestAmount) || 0));

  const savingsAmount = Number(loan.savingsAmount) || 0;

  const discountAmount = Math.round((outInterest * discountPercent) / 100);
  const netInterestToPay = outInterest - discountAmount;
  
  // Total settlement amount aligns with outstandingTotal less any discount
  const totalSettlementAmount = Math.max(0, outstandingTotal - discountAmount);

  return {
    loanId: loan._id?.toString() || '',
    loanNumber: loan.loanNumber || '',
    repaymentFrequency: loan.repaymentFrequency || (isMonthly ? 'MONTHLY' : 'WEEKLY'),
    collectionDay: loan.collectionDay,
    elapsedWeeks,
    tenureWeeks,
    outstandingTotal,
    outstandingPrincipal: outPrincipal,
    outstandingInterest: outInterest,
    savingsAmount,
    totalPaid,
    totalPayable,
    discountTier,
    discountPercent,
    discountAmount,
    netInterestToPay,
    totalSettlementAmount
  };
}

function distributeInteger(totalToDistribute: number, weights: number[]): number[] {
  const result = weights.map(() => 0);
  const totalWeight = weights.reduce((s, w) => s + w, 0);
  const target = Math.min(Math.max(0, Math.round(totalToDistribute)), totalWeight);
  if (target <= 0 || totalWeight <= 0) return result;

  const exacts = weights.map((w) => (target * w) / totalWeight);
  let sumFloor = 0;
  for (let i = 0; i < weights.length; i++) {
    result[i] = Math.min(weights[i], Math.floor(exacts[i]));
    sumFloor += result[i];
  }

  let rem = target - sumFloor;
  if (rem > 0) {
    const order = weights
      .map((_, idx) => ({ idx, frac: exacts[idx] - result[idx] }))
      .sort((a, b) => b.frac - a.frac || a.idx - b.idx);
    for (const item of order) {
      if (rem <= 0) break;
      if (result[item.idx] < weights[item.idx]) {
        result[item.idx] += 1;
        rem -= 1;
      }
    }
  }
  return result;
}

export interface EarlySettlementAllocationPlan {
  installmentId: any;
  installmentNumber: number;
  prevPaid: number;
  cashForInst: number;
  principalPortion: number;
  interestPortion: number;
  savingsPortion: number;
  interestWaived: number;
  newPaidAmount: number;
  status: 'PAID' | 'WAIVED';
}

/**
 * Allocates early settlement payoff across unpaid installments by deducting
 * waivers/discounts from remaining INTEREST first, then SAVINGS (if offset),
 * and only from PRINCIPAL if total waiver exceeds interest + savings.
 */
export function allocateEarlySettlementAcrossInstallments(
  unpaidInstallments: Array<{
    _id: any;
    installmentNumber: number;
    expectedAmount?: number;
    paidAmount?: number;
    balanceAmount?: number;
    allocatedPrincipal?: number;
    allocatedInterest?: number;
    allocatedSavings?: number;
  }>,
  settleAmt: number,
  options: { prioritizeSavingsWaiver?: boolean } = {}
): EarlySettlementAllocationPlan[] {
  const rows = unpaidInstallments.map((inst) => {
    const prevPaid = Math.max(0, Number(inst.paidAmount) || 0);
    const allocP = Math.max(0, Number(inst.allocatedPrincipal) || 0);
    const allocI = Math.max(0, Number(inst.allocatedInterest) || 0);
    const allocS = Math.max(0, Number(inst.allocatedSavings) || 0);

    const paidP = Math.min(prevPaid, allocP);
    const paidI = Math.min(Math.max(0, prevPaid - paidP), allocI);
    const paidS = Math.min(Math.max(0, prevPaid - paidP - paidI), allocS);

    const remP = Math.max(0, allocP - paidP);
    const remI = Math.max(0, allocI - paidI);
    const remS = Math.max(0, allocS - paidS);
    const compDue = remP + remI + remS;
    const rawDue =
      Number(inst.balanceAmount) > 0
        ? Number(inst.balanceAmount)
        : Math.max(0, (Number(inst.expectedAmount) || 0) - prevPaid);
    const extraP = compDue < rawDue ? rawDue - compDue : 0;

    return {
      inst,
      prevPaid,
      remP: remP + extraP,
      remI,
      remS
    };
  });

  const remPs = rows.map((r) => r.remP);
  const remIs = rows.map((r) => r.remI);
  const remSs = rows.map((r) => r.remS);

  const totalRemP = remPs.reduce((s, v) => s + v, 0);
  const totalRemI = remIs.reduce((s, v) => s + v, 0);
  const totalRemS = remSs.reduce((s, v) => s + v, 0);
  const totalDue = totalRemP + totalRemI + totalRemS;

  const targetCash = Math.min(totalDue, Math.max(0, Math.round(settleAmt)));
  const totalWaived = Math.max(0, totalDue - targetCash);

  let remWaive = totalWaived;
  let iWaivers = rows.map(() => 0);
  let sWaivers = rows.map(() => 0);

  if (options.prioritizeSavingsWaiver) {
    const sWaiveTotal = Math.min(remWaive, totalRemS);
    sWaivers = distributeInteger(sWaiveTotal, remSs);
    remWaive -= sWaiveTotal;

    const iWaiveTotal = Math.min(remWaive, totalRemI);
    iWaivers = distributeInteger(iWaiveTotal, remIs);
    remWaive -= iWaiveTotal;
  } else {
    // 1. Deduct discount/waiver from Interest first
    const iWaiveTotal = Math.min(remWaive, totalRemI);
    iWaivers = distributeInteger(iWaiveTotal, remIs);
    remWaive -= iWaiveTotal;

    // 2. Deduct any remaining waiver/offset from Savings next
    const sWaiveTotal = Math.min(remWaive, totalRemS);
    sWaivers = distributeInteger(sWaiveTotal, remSs);
    remWaive -= sWaiveTotal;
  }

  // 3. Only if waiver exceeds remaining Interest + Savings, deduct from Principal
  const pWaiveTotal = Math.min(remWaive, totalRemP);
  const pWaivers = distributeInteger(pWaiveTotal, remPs);

  return rows.map((r, idx) => {
    const principalPortion = Math.max(0, r.remP - pWaivers[idx]);
    const interestPortion = Math.max(0, r.remI - iWaivers[idx]);
    const savingsPortion = Math.max(0, r.remS - sWaivers[idx]);
    const cashForInst = principalPortion + interestPortion + savingsPortion;
    return {
      installmentId: r.inst._id,
      installmentNumber: r.inst.installmentNumber,
      prevPaid: r.prevPaid,
      cashForInst,
      principalPortion,
      interestPortion,
      savingsPortion,
      interestWaived: iWaivers[idx],
      newPaidAmount: r.prevPaid + cashForInst,
      status: cashForInst > 0 || r.prevPaid > 0 ? 'PAID' : 'WAIVED'
    };
  });
}
