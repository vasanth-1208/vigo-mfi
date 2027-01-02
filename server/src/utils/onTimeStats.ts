export interface OnTimePaymentStats {
  onTimeCount: number;
  totalCount: number;
  percentage: number | null;
}

const toIstDayKey = (val: any): string => {
  if (!val) return '';
  const dt = new Date(val);
  if (isNaN(dt.getTime())) return '';
  return new Date(dt.getTime() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
};

export function computeLoanOnTimeStats(
  installments: any[],
  todayIstKey?: string
): OnTimePaymentStats {
  const refToday =
    todayIstKey || new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
  let onTimeCount = 0;
  let totalCount = 0;

  for (const inst of installments || []) {
    if (!inst) continue;
    const status = String(inst.status || '').toUpperCase();
    if (status === 'WAIVED') continue;

    const dueKey = toIstDayKey(inst.dueDate);
    const paidKey = toIstDayKey(inst.paidDate);
    const isPaidInFull = status === 'PAID' || Number(inst.balanceAmount || 0) <= 0;
    const hasActivityOrDue =
      (dueKey && dueKey <= refToday) || isPaidInFull || Number(inst.paidAmount || 0) > 0;
    if (!hasActivityOrDue) continue;

    totalCount++;
    if (isPaidInFull && paidKey && dueKey && paidKey <= dueKey) {
      onTimeCount++;
    }
  }

  return {
    onTimeCount,
    totalCount,
    percentage: totalCount > 0 ? Number(((onTimeCount / totalCount) * 100).toFixed(2)) : null
  };
}

export function consolidateOnTimeStats(statsList: OnTimePaymentStats[]): OnTimePaymentStats {
  let onTimeCount = 0;
  let totalCount = 0;
  for (const s of statsList || []) {
    if (!s) continue;
    onTimeCount += Number(s.onTimeCount || 0);
    totalCount += Number(s.totalCount || 0);
  }
  return {
    onTimeCount,
    totalCount,
    percentage: totalCount > 0 ? Number(((onTimeCount / totalCount) * 100).toFixed(2)) : null
  };
}
