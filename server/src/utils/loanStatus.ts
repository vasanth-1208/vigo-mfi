import { Installment } from '../models/Installment';
import { Loan } from '../models/Loan';

export const OVERDUE_STATUSES = ['OVERDUE', 'LIVE_OD', 'CLOSED_OD'] as const;
export const ACTIVE_PORTFOLIO_STATUSES = ['ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD'] as const;
export const DISBURSED_LOAN_STATUSES = ['ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD', 'CLOSED', 'SETTLED', 'BAD_DEBT'] as const;

export function isOverdueLoanStatus(status?: string): boolean {
  return status === 'OVERDUE' || status === 'LIVE_OD' || status === 'CLOSED_OD';
}

export function isActivePortfolioStatus(status?: string): boolean {
  return status === 'ACTIVE' || isOverdueLoanStatus(status);
}

export function getIstTodayDateKey(ref: Date = new Date()): string {
  return new Date(ref.getTime() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
}

export function toIstDateKey(d?: Date | string | null): string {
  if (!d) return '';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return '';
  return new Date(dt.getTime() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
}

export function isLastInstallmentCrossed(lastDueDate?: Date | string | null, todayKey: string = getIstTodayDateKey()): boolean {
  const lastKey = toIstDateKey(lastDueDate);
  if (!lastKey) return false;
  return todayKey > lastKey;
}

export async function resolveOverdueLoanStatus(
  loanId: any,
  todayKey: string = getIstTodayDateKey()
): Promise<'LIVE_OD' | 'CLOSED_OD'> {
  const lastInst = await Installment.findOne({ loanId })
    .sort({ dueDate: -1, installmentNumber: -1 })
    .select('dueDate')
    .lean();
  return isLastInstallmentCrossed(lastInst?.dueDate, todayKey) ? 'CLOSED_OD' : 'LIVE_OD';
}

/**
 * Syncs unpaid past-due installments as OVERDUE and classifies overdue loans into
 * LIVE_OD (last installment date not crossed) vs CLOSED_OD (last installment date crossed).
 */
export async function syncTenantOverdueLoanStatuses(branchId?: any): Promise<void> {
  const todayKey = getIstTodayDateKey();
  const todayIstMidnight = new Date(`${todayKey}T00:00:00+05:30`);
  const loanFilter: any = branchId ? { branchId } : {};

  // Only consider active/overdue portfolio loans — never mark installments of CLOSED, SETTLED, BAD_DEBT, etc.
  const portfolioLoans = await Loan.find({
    ...loanFilter,
    status: { $in: ['ACTIVE', ...OVERDUE_STATUSES] },
    outstandingTotal: { $gt: 0 }
  })
    .select('_id status')
    .lean();

  if (portfolioLoans.length === 0) return;
  const portfolioLoanIds = portfolioLoans.map((l: any) => l._id);

  await Installment.updateMany(
    {
      loanId: { $in: portfolioLoanIds },
      dueDate: { $lt: todayIstMidnight },
      balanceAmount: { $gt: 0 },
      status: { $nin: ['OVERDUE', 'BAD_DEBT', 'PAID', 'WAIVED', 'DISCOUNT'] }
    },
    { $set: { status: 'OVERDUE' } }
  );

  const overdueLoanIdsRaw = await Installment.distinct('loanId', {
    loanId: { $in: portfolioLoanIds },
    dueDate: { $lt: todayIstMidnight },
    balanceAmount: { $gt: 0 },
    status: 'OVERDUE'
  });
  const overdueLoanIdSet = new Set(overdueLoanIdsRaw.map((id: any) => String(id)));

  const candidateOdLoans = portfolioLoans.filter((l: any) => overdueLoanIdSet.has(String(l._id)));
  const recoveredIds = portfolioLoans
    .filter((l: any) => OVERDUE_STATUSES.includes(l.status) && !overdueLoanIdSet.has(String(l._id)))
    .map((l: any) => l._id);

  const candidateIds = candidateOdLoans.map((l: any) => l._id);
  const lastDueAgg = candidateIds.length > 0
    ? await Installment.aggregate([
        { $match: { loanId: { $in: candidateIds } } },
        { $group: { _id: '$loanId', lastDueDate: { $max: '$dueDate' } } }
      ])
    : [];
  const lastDueByLoan = new Map<string, Date | null>(
    lastDueAgg.map((r: any) => [String(r._id), r.lastDueDate || null])
  );

  const liveOdIds: any[] = [];
  const closedOdIds: any[] = [];

  for (const ln of candidateOdLoans) {
    const lastDue = lastDueByLoan.get(String(ln._id));
    const targetStatus: 'LIVE_OD' | 'CLOSED_OD' = isLastInstallmentCrossed(lastDue, todayKey)
      ? 'CLOSED_OD'
      : 'LIVE_OD';
    if (ln.status !== targetStatus) {
      if (targetStatus === 'CLOSED_OD') closedOdIds.push(ln._id);
      else liveOdIds.push(ln._id);
    }
  }

  await Promise.all([
    liveOdIds.length > 0
      ? Loan.updateMany({ _id: { $in: liveOdIds } }, { $set: { status: 'LIVE_OD' } })
      : Promise.resolve(),
    closedOdIds.length > 0
      ? Loan.updateMany({ _id: { $in: closedOdIds } }, { $set: { status: 'CLOSED_OD' } })
      : Promise.resolve(),
    recoveredIds.length > 0
      ? Loan.updateMany({ _id: { $in: recoveredIds } }, { $set: { status: 'ACTIVE' } })
      : Promise.resolve()
  ]);
}
