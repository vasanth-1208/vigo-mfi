import { getIstDateString } from './dateUtils';

/**
 * Formats internal loan delinquency statuses for UI display while keeping
 * backend status values (`LIVE_OD`, `CLOSED_OD`) unchanged.
 */
export function formatLoanStatusLabel(status?: string | null): string {
  const s = String(status || '').trim().toUpperCase();
  if (s === 'LIVE_OD') return 'PENDING';
  if (s === 'CLOSED_OD') return 'OVERDUE';
  if (s === 'BAD_DEBT') return 'BAD DEBTS';
  if (s === 'PENDING_VERIFICATION') return 'PENDING VERIFICATION';
  return s;
}

/**
 * Displays installment statuses consistently across the UI:
 * - Future uncollected (`dueKey >= todayKey` IST) => `UPCOMING`
 * - Past/due uncollected when last installment date is NOT crossed => `PENDING`
 * - Past/due uncollected when last installment date IS crossed => `OVERDUE`
 */
export function formatInstallmentStatusLabel(
  status?: string | null,
  dueDate?: string | Date | null,
  isLastInstallmentCrossed?: boolean | null
): string {
  const s = String(status || '').trim().toUpperCase();
  if (s === 'BAD_DEBT') return 'BAD DEBTS';
  if (s === 'PENDING' || s === 'OVERDUE') {
    const dueKey = dueDate ? getIstDateString(dueDate) : '';
    const todayKey = getIstDateString();
    if (!dueDate || (dueKey && dueKey >= todayKey)) {
      return 'UPCOMING';
    }
    return isLastInstallmentCrossed ? 'OVERDUE' : 'PENDING';
  }
  return s;
}
