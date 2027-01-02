import React, { useRef, useState } from 'react';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import { 
  Users, 
  HandCoins, 
  Wallet, 
  TrendingUp, 
  AlertTriangle, 
  Coins,
  FileText,
  Landmark,
  AlertCircle,
  PiggyBank,
  RefreshCw,
  ArrowLeftRight,
  Percent,
  Calendar,
  Printer,
  Lock
} from 'lucide-react';
import { api } from '../services/api';
import { useBranch, useAuth } from '../context/appContexts';
import { usePagePermission } from '../hooks/usePagePermission';
import { StatCard } from '../components/StatCard';
import { GlassStatCardSkeleton } from '../components/GlassStatCardSkeleton';
import { Link } from 'react-router-dom';
import { DateInputWithArrows } from '../components/DateInputWithArrows';
import { getIstDateString } from '../utils/dateUtils';
import { uiAlert } from '../utils/uiConfirm';

export const Dashboard: React.FC = () => {
  const { user } = useAuth();
  const { selectedBranchId, selectedBranch } = useBranch();
  const { canView: canViewTransfers } = usePagePermission('transfers');

  const todayDateStr = getIstDateString();
  const [selectedDate, setSelectedDate] = useState<string>(todayDateStr);
  const [isCapturingScreenshot, setIsCapturingScreenshot] = useState(false);
  const dashboardRef = useRef<HTMLDivElement | null>(null);

  const isHistoricalSelected = Boolean(selectedDate && selectedDate !== todayDateStr);
  const formattedSelectedDate = selectedDate
    ? selectedDate.split('-').reverse().join('/')
    : todayDateStr.split('-').reverse().join('/');

  const { data: metricsData, isLoading: loadingMetrics, isFetching, isPlaceholderData, isError, error } = useQuery({
    queryKey: ['dashboardMetrics', selectedBranchId, selectedDate],
    queryFn: () => api.getDashboardMetrics({
      branchId: selectedBranchId,
      ...(selectedDate ? { date: selectedDate } : {})
    }),
    placeholderData: keepPreviousData,
    staleTime: 5 * 60 * 1000,
    refetchInterval: isHistoricalSelected ? false : 5 * 60 * 1000
  });

  const handlePrintScreenshot = async () => {
    const targetEl = dashboardRef.current;
    if (!targetEl || isCapturingScreenshot) return;
    setIsCapturingScreenshot(true);
    try {
      const { default: html2canvas } = await import('html2canvas-pro');
      const isDark = document.documentElement.classList.contains('dark');
      const computedBg = window.getComputedStyle(document.body).backgroundColor;
      const bgColor = computedBg && computedBg !== 'rgba(0, 0, 0, 0)' && computedBg !== 'transparent'
        ? computedBg
        : (isDark ? '#09140e' : '#f2f8f4');
      const canvas = await html2canvas(targetEl, {
        scale: Math.min(2, window.devicePixelRatio || 2),
        useCORS: true,
        backgroundColor: bgColor,
        logging: false,
        onclone: (_doc, clonedEl) => {
          clonedEl.style.padding = '20px';
          clonedEl.style.borderRadius = '16px';
        }
      });
      const branchLabel = (!selectedBranchId
        ? 'All_Branches'
        : (selectedBranch?.code || selectedBranch?.name || 'Branch'))
        .replace(/[^A-Za-z0-9_-]+/g, '_');
      const link = document.createElement('a');
      link.download = `Dashboard_${branchLabel}_${selectedDate || todayDateStr}.png`;
      link.href = canvas.toDataURL('image/png');
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (err: any) {
      uiAlert(err?.message || 'Unable to capture dashboard screenshot.');
    } finally {
      setIsCapturingScreenshot(false);
    }
  };

  const metrics = metricsData?.metrics;
  const isInitialLoading = (loadingMetrics && !metrics) || (isFetching && isPlaceholderData);

  const totalLoanAmountGiven = metrics?.totalLoanAmountGiven || 0;
  const totalMembersGiven = metrics?.totalMembersGiven || 0;
  const totalDocCharges = metrics?.totalDocCharges || 0;
  const totalInterest = metrics?.totalInterest || 0;
  const totalInterestCollected = metrics?.totalInterestCollected || 0;
  const totalInterestDiscount = metrics?.totalInterestDiscount || 0;
  const interestDiscountCount = metrics?.interestDiscountCount || 0;

  // Dynamic formula: Closed loans minus savings, live loans with savings until closed
  const totalCollectedAmount = metrics?.totalCollectedAmount || 0;
  const totalBalanceCollection = metrics?.totalBalanceCollection || 0;

  const totalCashBalance = metrics?.totalCashBalance || 0;
  const totalOutstanding = metrics?.totalOutstanding ?? (totalCashBalance + totalBalanceCollection);

  const activeLoans = metrics?.activeLoans || 0;
  const todayActual = metrics?.todayActual || 0;
  const todayOnRouteActual = metrics?.todayOnRouteActual || 0;
  const todayOverdueActual = metrics?.todayOverdueActual || 0;
  const todayOffRouteActual = metrics?.todayOffRouteActual || 0;
  const todayPrepaidApplied = metrics?.todayPrepaidApplied || 0;
  const todayExpected = metrics?.todayExpected || 0;
  const todayShortfall = metrics?.todayShortfall || 0;
  const totalOverdue = metrics?.totalOverdue || 0;
  const totalOverdueLive = metrics?.totalOverdueLive || 0;
  const totalOverdueClosed = metrics?.totalOverdueClosed || 0;
  const totalOverdueBadDebt = metrics?.totalOverdueBadDebt || 0;
  const pendingIncomingTransfers: any[] = metrics?.pendingIncomingTransfers || [];

  return (
    <div ref={dashboardRef} className="space-y-4 xl:space-y-5">
      {/* Dashboard Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3.5">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h2 className="text-xl sm:text-2xl font-black text-stone-900 dark:text-white tracking-tight">Executive Financial Dashboard</h2>
            {isFetching && !isInitialLoading && (
              <span data-html2canvas-ignore="true" className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-500/15 backdrop-blur-xs border border-amber-500/30 text-[10px] font-bold text-amber-800 dark:text-amber-300 animate-in fade-in">
                <RefreshCw className="w-2.5 h-2.5 text-[#1f6337] dark:text-[#ecc26a] animate-spin" />
                <span>Syncing live</span>
              </span>
            )}
            {isHistoricalSelected && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-sky-500/15 border border-sky-500/35 text-[10px] font-extrabold text-sky-900 dark:text-sky-300">
                <Calendar className="w-3 h-3" />
                <span>As of {formattedSelectedDate}</span>
              </span>
            )}
            {metrics?.isVaultFrozen && metrics?.vaultClosedAt && (
              <span
                className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-[10px] font-extrabold text-emerald-900 dark:text-[#ecc26a]"
                title="Transactions recorded after Vault Close roll forward to tomorrow"
              >
                <Lock className="w-3 h-3" />
                <span>
                  Frozen at Vault Close (
                  {new Date(metrics.vaultClosedAt).toLocaleTimeString('en-IN', {
                    hour: '2-digit',
                    minute: '2-digit',
                    timeZone: 'Asia/Kolkata'
                  })}
                  )
                </span>
              </span>
            )}
            {!selectedBranchId && !metrics?.isVaultFrozen && Number(metrics?.frozenBranchCount || 0) > 0 && (
              <span
                className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-[10px] font-extrabold text-emerald-900 dark:text-[#ecc26a]"
                title="Vault-closed branches are frozen at their close time; open branches remain live"
              >
                <Lock className="w-3 h-3" />
                <span>{metrics.frozenBranchCount}/{metrics.totalBranchCount} Branches Vault-Closed</span>
              </span>
            )}
          </div>
          <p className="text-xs text-stone-500 dark:text-stone-300 font-medium">
            {isHistoricalSelected
              ? `Historical portfolio snapshot as of ${formattedSelectedDate} for `
              : metrics?.isVaultFrozen && metrics?.vaultClosedAt
                ? `Vault-closed snapshot (${new Date(metrics.vaultClosedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })}) — post-close entries roll to tomorrow for `
                : 'Real-time portfolio metrics, collections, vault balances, and risk monitoring for '}
            <span className="font-bold text-[#164b29] dark:text-[#ecc26a]">
              {!selectedBranchId
                ? 'All Branches (Consolidated)'
                : (selectedBranch?.name || user?.branch?.name || 'Selected Branch')}
            </span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isInitialLoading && (
            <div data-html2canvas-ignore="true" className="hidden sm:inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-emerald-500/10 dark:bg-[#ecc26a]/10 backdrop-blur-xs border border-emerald-500/25 dark:border-[#ecc26a]/30 text-[#164b29] dark:text-[#ecc26a] text-xs font-bold">
              <span className="w-2 h-2 rounded-full bg-emerald-500 dark:bg-[#ecc26a] animate-ping" />
              <span>Loading ledger...</span>
            </div>
          )}
          <DateInputWithArrows
            compact={false}
            value={selectedDate}
            max={todayDateStr}
            onChange={(nextDate) => setSelectedDate(nextDate || todayDateStr)}
            ariaLabel="Select Dashboard Date"
          />
          {isHistoricalSelected && (
            <button
              type="button"
              onClick={() => setSelectedDate(todayDateStr)}
              data-html2canvas-ignore="true"
              className="px-3 py-2 rounded-xl bg-emerald-100 hover:bg-emerald-200 dark:bg-emerald-900/50 dark:hover:bg-emerald-800/70 text-emerald-900 dark:text-emerald-200 border border-emerald-300 dark:border-emerald-700/60 text-xs font-bold transition cursor-pointer"
            >
              Today
            </button>
          )}
          <button
            type="button"
            onClick={handlePrintScreenshot}
            disabled={isCapturingScreenshot}
            data-html2canvas-ignore="true"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-stone-900 hover:bg-stone-800 dark:bg-[#ecc26a] dark:hover:bg-amber-300 text-white dark:text-stone-950 font-bold text-xs shadow-xs transition cursor-pointer disabled:opacity-60"
            title="Download this Dashboard view as a high-resolution PNG screenshot"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>{isCapturingScreenshot ? 'Saving...' : 'Print'}</span>
          </button>
        </div>
      </div>

      {isError && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200 text-xs font-semibold flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{(error as any)?.message || 'Failed to load live dashboard metrics. Showing last available snapshot.'}</span>
        </div>
      )}

      {pendingIncomingTransfers.length > 0 && (
        <div className="p-4 rounded-2xl bg-gradient-to-r from-amber-500/20 via-amber-400/15 to-yellow-500/15 border border-amber-500/40 dark:border-amber-600/50 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-amber-500/25 border border-amber-500/40 flex items-center justify-center shrink-0 mt-0.5">
              <ArrowLeftRight className="w-4 h-4 text-amber-800 dark:text-amber-300" />
            </div>
            <div className="space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full bg-amber-900 text-amber-200">
                  {pendingIncomingTransfers.length} Pending Transfer{pendingIncomingTransfers.length > 1 ? 's' : ''}
                </span>
                <span className="text-xs font-black text-stone-900 dark:!text-amber-100">
                  Branch transfer is initiated — please complete receipt confirmation
                </span>
              </div>
              <div className="space-y-0.5 text-[11px] text-stone-700 dark:!text-amber-200/90 font-medium">
                {pendingIncomingTransfers.slice(0, 3).map((pt: any) => (
                  <p key={pt._id}>
                    <strong className="font-mono text-stone-900 dark:text-white">{pt.transferNumber}</strong>: ₹
                    {Number(pt.amount || 0).toLocaleString('en-IN')} ({pt.accountType}) from{' '}
                    <strong>{pt.sourceBranch?.name || 'Sender'}</strong> to{' '}
                    <strong>{pt.destinationBranch?.name || 'Receiver'}</strong> — sent{' '}
                    {pt.sentDate ? new Date(pt.sentDate).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' }) : 'today'}
                  </p>
                ))}
                {pendingIncomingTransfers.length > 3 && (
                  <p className="text-[10px] italic">+{pendingIncomingTransfers.length - 3} more pending transfer(s)</p>
                )}
              </div>
            </div>
          </div>
          {canViewTransfers && (
            <Link
              to="/transfers"
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#163322] hover:bg-[#1f422e] text-[#ecc26a] font-bold rounded-xl text-xs border border-emerald-800/50 shadow-xs shrink-0 self-start sm:self-center transition"
            >
              <ArrowLeftRight className="w-3.5 h-3.5" />
              <span>Go to Transfers &amp; Accept</span>
            </Link>
          )}
        </div>
      )}

      {/* Row 1: Core Capital & Outstanding Metrics */}
      <div>
        <p className="text-[11px] font-extrabold uppercase tracking-wider text-stone-600 dark:text-stone-300 mb-2 flex items-center gap-1.5">
          <HandCoins className="w-3.5 h-3.5 text-[#1f6337] dark:text-[#ecc26a]" />
          <span>Core Portfolio & Total Outstanding</span>
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3.5">
          {isInitialLoading ? (
            <GlassStatCardSkeleton count={5} />
          ) : (
            <>
              <StatCard
                title="Total Paid Loan Amount"
                value={`₹${totalLoanAmountGiven.toLocaleString('en-IN')}`}
                subtitle={`${totalMembersGiven} Members Disbursed`}
                icon={<HandCoins className="w-5 h-5" />}
                color="brand"
              />
              <StatCard
                title="Document Charges"
                value={`₹${totalDocCharges.toLocaleString('en-IN')}`}
                subtitle="Upfront Processing Fee Collected"
                icon={<FileText className="w-5 h-5" />}
                color="blue"
              />
              <StatCard
                title="Total Interest"
                value={`₹${totalInterest.toLocaleString('en-IN')}`}
                subtitle="Contractual Portfolio Interest"
                icon={<TrendingUp className="w-5 h-5" />}
                color="emerald"
              />
              <StatCard
                title="Total Interest Discount"
                value={`₹${totalInterestDiscount.toLocaleString('en-IN')}`}
                subtitle={`${interestDiscountCount} Discount${interestDiscountCount === 1 ? '' : 's'} Recorded`}
                icon={<Percent className="w-5 h-5" />}
                color="amber"
              />
              <StatCard
                title="Total Collected Amount"
                value={`₹${totalCollectedAmount.toLocaleString('en-IN')}`}
                subtitle={(metrics?.savingsPendingReturnCount || 0) > 0
                  ? (
                    <span
                      className="block whitespace-nowrap truncate"
                      title={`Savings Held (Pending Return): ₹${(metrics?.savingsPendingReturnAmount || 0).toLocaleString('en-IN')} (${metrics?.savingsPendingReturnCount} loan${metrics?.savingsPendingReturnCount === 1 ? '' : 's'})`}
                    >
                      {`Savings Held: ₹${(metrics?.savingsPendingReturnAmount || 0).toLocaleString('en-IN')} • ${metrics?.savingsPendingReturnCount} loan${metrics?.savingsPendingReturnCount === 1 ? '' : 's'}`}
                    </span>
                  )
                  : 'Closed: Minus Savings • Live: With Savings'}
                icon={<Coins className="w-5 h-5" />}
                color="emerald"
              />
            </>
          )}
        </div>
      </div>

      {/* Row 2: Collections, Balance & Branch Vault Cash */}
      <div>
        <p className="text-[11px] font-extrabold uppercase tracking-wider text-stone-600 dark:text-stone-300 mb-2 flex items-center gap-1.5">
          <PiggyBank className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
          <span>Collections, Balance & Branch Vault Cash</span>
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          {isInitialLoading ? (
            <GlassStatCardSkeleton count={4} />
          ) : (() => {
            const pPct = totalOutstanding > 0 ? (totalOverdueLive / totalOutstanding) * 100 : 0;
            const oPct = totalOutstanding > 0 ? (totalOverdueClosed / totalOutstanding) * 100 : 0;
            const bPct = totalOutstanding > 0 ? (totalOverdueBadDebt / totalOutstanding) * 100 : 0;
            const pobTotalPct = totalOutstanding > 0
              ? ((totalOverdueLive + totalOverdueClosed + totalOverdueBadDebt) / totalOutstanding) * 100
              : 0;
            return (
            <>
              <StatCard
                title="Total Outstanding (O/S)"
                value={`₹${totalOutstanding.toLocaleString('en-IN')}`}
                subtitle={`P/O/B : ${pPct.toFixed(2)}% / ${oPct.toFixed(2)}% / ${bPct.toFixed(2)}% • ${pobTotalPct.toFixed(2)}%`}
                icon={<Wallet className="w-5 h-5" />}
                color="brand"
              />
              <StatCard
                title="Total Balance Collection"
                value={`₹${totalBalanceCollection.toLocaleString('en-IN')}`}
                subtitle="Net Contract Balance Remaining"
                icon={<TrendingUp className="w-5 h-5" />}
                color="rose"
              />
              <StatCard
                title="Total Interest Collected"
                value={`₹${totalInterestCollected.toLocaleString('en-IN')}`}
                subtitle="Realized interest earned"
                icon={<TrendingUp className="w-5 h-5" />}
                color="emerald"
              />
              <StatCard
                title="Branch Cash Balance"
                value={`₹${totalCashBalance.toLocaleString('en-IN')}`}
                subtitle="Physical Vault Safe Balance"
                icon={<Landmark className="w-5 h-5" />}
                color="blue"
              />
            </>
            );
          })()}
        </div>
      </div>

      {/* Row 3: Daily Operations & Overdue Monitoring */}
      <div>
        <p className="text-[11px] font-extrabold uppercase tracking-wider text-stone-600 dark:text-stone-300 mb-2 flex items-center gap-1.5">
          <Coins className="w-3.5 h-3.5 text-[#1f6337] dark:text-sky-400" />
          <span>Daily Operations & Overdue Monitoring</span>
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          {isInitialLoading ? (
            <GlassStatCardSkeleton count={4} />
          ) : (
            <>
              <StatCard
                title={isHistoricalSelected ? `Collections (${formattedSelectedDate})` : "Today's Collections"}
                value={`₹${todayActual.toLocaleString('en-IN')}`}
                subtitle={
                  <span className="inline-flex flex-wrap items-center gap-1.5 text-[10px] font-bold">
                    <span>Expected: ₹{todayExpected.toLocaleString('en-IN')}</span>
                    {(todayOverdueActual > 0 || todayOffRouteActual > 0) && (
                      <>
                        <span className="text-stone-400">&bull;</span>
                        <span className="text-emerald-700 dark:text-emerald-400">
                          Route: ₹{todayOnRouteActual.toLocaleString('en-IN')}
                        </span>
                      </>
                    )}
                    {todayOverdueActual > 0 && (
                      <>
                        <span className="text-stone-400">&bull;</span>
                        <span className="text-amber-700 dark:text-amber-400">
                          Overdue: ₹{todayOverdueActual.toLocaleString('en-IN')}
                        </span>
                      </>
                    )}
                    {todayOffRouteActual > 0 && (
                      <>
                        <span className="text-stone-400">&bull;</span>
                        <span className="text-sky-700 dark:text-sky-400">
                          Off-Route: ₹{todayOffRouteActual.toLocaleString('en-IN')}
                        </span>
                      </>
                    )}
                  </span>
                }
                icon={<Coins className="w-5 h-5" />}
                color="emerald"
              />
              <StatCard
                title={isHistoricalSelected ? `Shortfall (${formattedSelectedDate})` : "Today's Shortfall"}
                value={`₹${todayShortfall.toLocaleString('en-IN')}`}
                subtitle={
                  <span className="inline-flex flex-wrap items-center gap-1.5 text-[10px] font-bold">
                    <span>
                      {isHistoricalSelected ? `Uncollected on ${formattedSelectedDate}` : "Uncollected on route"}
                    </span>
                    {todayPrepaidApplied > 0 && (
                      <>
                        <span className="text-stone-400">&bull;</span>
                        <span className="text-emerald-700 dark:text-emerald-400">
                          Prepaid: ₹{todayPrepaidApplied.toLocaleString('en-IN')}
                        </span>
                      </>
                    )}
                  </span>
                }
                icon={<AlertTriangle className="w-5 h-5" />}
                color={todayShortfall > 0 ? 'rose' : 'emerald'}
              />
              <StatCard
                title="Total Overdue"
                value={`₹${totalOverdue.toLocaleString('en-IN')}`}
                subtitle={
                  <span className="inline-flex flex-wrap items-center gap-1.5 text-[10px] font-bold">
                    <span className="text-amber-700 dark:text-amber-400">
                      Pending: ₹{totalOverdueLive.toLocaleString('en-IN')}
                    </span>
                    <span className="text-stone-400">&bull;</span>
                    <span className="text-rose-700 dark:text-rose-400">
                      Overdue: ₹{totalOverdueClosed.toLocaleString('en-IN')}
                    </span>
                    <span className="text-stone-400">&bull;</span>
                    <span className="text-purple-700 dark:text-purple-400">
                      Bad Debts: ₹{totalOverdueBadDebt.toLocaleString('en-IN')}
                    </span>
                  </span>
                }
                icon={<AlertCircle className="w-5 h-5" />}
                color="amber"
              />
              <StatCard
                title="Active Loans"
                value={`${activeLoans} Loans`}
                subtitle={
                  <span className="inline-flex items-center gap-2 font-bold">
                    <span className="text-emerald-700 dark:text-emerald-400">
                      Live: {metrics?.activeNotCrossedLoans ?? 0}
                    </span>
                    <span className="text-stone-400">&bull;</span>
                    <span className="text-rose-700 dark:text-rose-400">
                      Overdue: {metrics?.overdueCrossedLoans ?? 0}
                    </span>
                  </span>
                }
                icon={<Users className="w-5 h-5" />}
                color="gold"
              />
            </>
          )}
        </div>
      </div>
    </div>
  );
};
