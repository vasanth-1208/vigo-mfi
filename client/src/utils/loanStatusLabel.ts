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
 * Displays today/future uncollected `PENDING` installments (`dueKey >= todayKey` IST)
 * as `UPCOMING` while preserving underlying `PENDING` backend status.
 */
export function formatInstallmentStatusLabel(status?: string | null, dueDate?: string | Date | null): string {
  const s = String(status || '').trim();
  if (s === 'PENDING') {
    if (!dueDate) return 'UPCOMING';
    const dueKey = getIstDateString(dueDate);
    const todayKey = getIstDateString();
    if (dueKey >= todayKey) return 'UPCOMING';
  }
  return s;
}
