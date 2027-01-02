export interface OnTimePaymentStats {
  onTimeCount: number;
  totalCount: number;
  percentage: number | null;
}

export function formatOnTimeDisplay(stats?: OnTimePaymentStats | null): string {
  if (!stats || !stats.totalCount) return '— (0/0)';
  const pct =
    stats.percentage !== null && stats.percentage !== undefined
      ? Number(stats.percentage).toFixed(2)
      : ((stats.onTimeCount / stats.totalCount) * 100).toFixed(2);
  return `${pct}% (${stats.onTimeCount}/${stats.totalCount})`;
}
