import type { QueryClient } from '@tanstack/react-query';

const LEDGER_AND_DASHBOARD_KEYS: readonly (readonly string[])[] = [
  ['dailyLedger'],
  ['denominations'],
  ['dashboardMetrics'],
  ['branchesList'],
  ['reportDaily'],
  ['reportProfitLoss']
];

/**
 * Invalidates all client-side React Query caches covering Cashbook Ledger,
 * Vault Denominations, Branch balances, Dashboard metrics/charts, and P&L/Daily reports.
 */
export function invalidateLedgerAndDashboardQueries(
  queryClient: QueryClient,
  extraKeys: readonly (readonly unknown[])[] = []
): void {
  for (const key of LEDGER_AND_DASHBOARD_KEYS) {
    void queryClient.invalidateQueries({ queryKey: [...key] });
  }
  for (const key of extraKeys) {
    void queryClient.invalidateQueries({ queryKey: [...key] });
  }
}
