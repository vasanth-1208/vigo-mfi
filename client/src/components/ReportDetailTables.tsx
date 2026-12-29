import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Coins,
  HandCoins,
  Receipt,
  FolderTree,
  Search,
  X,
  Wallet,
  Banknote,
  TrendingUp,
  ChevronRight,
  ChevronDown,
  Users
} from 'lucide-react';
import { SortableTh } from './SortableTh';
import { GlassTableSkeleton } from './GlassTableSkeleton';
import { sortRowsByKey, SortDirection, SortState, useTableSort } from '../utils/tableSort';
import { formatShortLoanNumber, matchesGroupCodeSearch, matchesLoanNumberSearch } from '../utils/loanNumber';
import { formatLoanStatusLabel } from '../utils/loanStatusLabel';
import { getInstallmentUnits } from '../utils/scheduleLabel';
import { formatCollectedDateTime } from '../utils/dateUtils';

const formatInr = (val: number | undefined | null) => {
  const num = Math.round(val || 0);
  return `${num < 0 ? '-' : ''}₹${Math.abs(num).toLocaleString('en-IN')}`;
};

const formatDisplayDate = (d: string | Date | undefined | null) => {
  if (!d) return '-';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return '-';
  return dt.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC'
  });
};

interface OperationalStripProps {
  totalCash?: number;
  totalDigital?: number;
  totalExpenses?: number;
  expenseCount?: number;
  netCashflow?: number;
  routeCollected?: number;
  offRouteCollected?: number;
  closedLoansCount?: number;
  extraLabel?: string;
  extraValue?: string;
}

export const ReportOperationalStrip: React.FC<OperationalStripProps> = ({
  totalCash = 0,
  totalDigital = 0,
  totalExpenses = 0,
  expenseCount = 0,
  netCashflow = 0,
  routeCollected,
  offRouteCollected,
  closedLoansCount,
  extraLabel,
  extraValue
}) => (
  <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
    <div className="glass-card p-3.5 rounded-2xl flex items-center gap-3">
      <div className="w-9 h-9 rounded-xl bg-emerald-500/15 flex items-center justify-center text-emerald-700 shrink-0">
        <Banknote className="w-4 h-4" />
      </div>
      <div className="min-w-0">
        <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Cash / Digital Split</p>
        <p className="text-sm font-black text-stone-900 mt-0.5 truncate">
          {formatInr(totalCash)} <span className="text-stone-400 font-semibold">/</span>{' '}
          <span className="text-sky-700">{formatInr(totalDigital)}</span>
        </p>
        <span className="text-[10px] text-stone-500 font-medium block">Cash vs Bank Transfer (CA)</span>
      </div>
    </div>

    <div className="glass-card p-3.5 rounded-2xl flex items-center gap-3">
      <div className="w-9 h-9 rounded-xl bg-rose-500/15 flex items-center justify-center text-rose-700 shrink-0">
        <Receipt className="w-4 h-4" />
      </div>
      <div className="min-w-0">
        <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Approved Expenses</p>
        <p className="text-sm font-black text-rose-700 mt-0.5">{formatInr(totalExpenses)}</p>
        <span className="text-[10px] text-stone-500 font-medium block">{expenseCount} Approved Vouchers</span>
      </div>
    </div>

    <div className="glass-card p-3.5 rounded-2xl flex items-center gap-3">
      <div className="w-9 h-9 rounded-xl bg-emerald-500/15 flex items-center justify-center text-[#1f6337] dark:text-[#ecc26a] shrink-0">
        <Wallet className="w-4 h-4" />
      </div>
      <div className="min-w-0">
        <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Net Cashflow</p>
        <p className={`text-sm font-black mt-0.5 ${netCashflow >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
          {netCashflow < 0 ? '-' : ''}
          {formatInr(Math.abs(netCashflow))}
        </p>
        <span className="text-[10px] text-stone-500 font-medium block">Inflows − Given − Expenses</span>
      </div>
    </div>

    <div className="glass-card p-3.5 rounded-2xl flex items-center gap-3">
      <div className="w-9 h-9 rounded-xl bg-[#ecc26a]/20 flex items-center justify-center text-[#8c6118] dark:text-[#ecc26a] shrink-0">
        <TrendingUp className="w-4 h-4" />
      </div>
      <div className="min-w-0">
        {routeCollected !== undefined ? (
          <>
            <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Route vs Late Recovery</p>
            <p className="text-sm font-black text-stone-900 mt-0.5 truncate">
              {formatInr(routeCollected)} <span className="text-stone-400 font-semibold">+</span>{' '}
              <span className="text-[#8c6118] dark:text-[#ecc26a]">{formatInr(offRouteCollected || 0)}</span>
            </p>
            <span className="text-[10px] text-stone-500 font-medium block">On-Route + Off-Route Paid</span>
          </>
        ) : closedLoansCount !== undefined ? (
          <>
            <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Closed / Settled Loans</p>
            <p className="text-sm font-black text-[#164b29] dark:text-[#ecc26a] mt-0.5">{closedLoansCount} Loans Closed</p>
            <span className="text-[10px] text-stone-500 font-medium block">Completed during period</span>
          </>
        ) : (
          <>
            <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">{extraLabel || 'Audit Status'}</p>
            <p className="text-sm font-black text-stone-900 mt-0.5">{extraValue || 'Verified'}</p>
          </>
        )}
      </div>
    </div>
  </div>
);

interface CollectionsDetailTableProps {
  payments: any[];
  isLoading: boolean;
  showDate?: boolean;
  showBranch?: boolean;
  emptyText?: string;
  title?: string;
}

export const CollectionsDetailTable: React.FC<CollectionsDetailTableProps> = ({
  payments = [],
  isLoading,
  showDate = true,
  showBranch = false,
  emptyText = 'No collections recorded in this period.',
  title = 'Collections Received'
}) => {
  const [search, setSearch] = useState('');
  const [modeFilter, setModeFilter] = useState<'ALL' | 'CASH' | 'DIGITAL'>('ALL');
  const [showAllRows, setShowAllRows] = useState(false);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return payments.filter((p: any) => {
      if (modeFilter === 'CASH' && p.paymentMethod !== 'CASH') return false;
      if (modeFilter === 'DIGITAL' && p.paymentMethod === 'CASH') return false;
      if (!term) return true;
      return (
        (p.receiptNumber || '').toLowerCase().includes(term) ||
        (p.customerId?.name || '').toLowerCase().includes(term) ||
        (p.customerId?.phone || '').includes(term) ||
        (p.groupId?.name || '').toLowerCase().includes(term) ||
        (p.groupId?.collectionDay || '').toLowerCase().includes(term) ||
        (p.collectorId?.name || '').toLowerCase().includes(term)
      );
    });
  }, [payments, search, modeFilter]);

  const { sortState, toggleSort, sortedRows: sortedPayments } = useTableSort(filtered, {
    receiptNumber: (p: any) => p.receiptNumber || '',
    paymentDate: (p: any) => p.paymentDate || '',
    branchName: (p: any) => p.branchId?.name || '',
    customerName: (p: any) => p.customerId?.name || '',
    groupName: (p: any) => p.groupId?.name || '',
    collectorName: (p: any) => p.collectorName || p.collectorId?.name || p.loanId?.assignedStaffName || p.groupId?.staffName || 'Staff',
    paymentMethod: (p: any) => p.paymentMethod || 'CASH',
    amount: (p: any) => Number(p.amount || 0)
  });

  const visibleRows = showAllRows ? sortedPayments : sortedPayments.slice(0, 100);
  const filteredTotal = filtered.reduce((s, p) => s + (p.amount || 0), 0);
  const filteredCash = filtered.filter(p => p.paymentMethod === 'CASH').reduce((s, p) => s + (p.amount || 0), 0);
  const colSpan = 6 + (showDate ? 1 : 0) + (showBranch ? 1 : 0);

  return (
    <div className="glass-card rounded-2xl overflow-hidden">
      <div className="p-4 bg-[#edf5ef] border-b border-[#cde0d3] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Coins className="w-4 h-4 text-emerald-700" />
          <h3 className="text-sm font-black text-stone-900">
            {title} ({filtered.length}{filtered.length !== payments.length ? ` of ${payments.length}` : ''})
          </h3>
          <span className="px-2 py-0.5 rounded-full text-[11px] font-black bg-emerald-100 text-emerald-800 border border-emerald-300">
            {formatInr(filteredTotal)}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center bg-[#dcebe0] dark:bg-[#0d1d14] p-1 rounded-xl border border-[#cde0d3] dark:border-[#244733] text-[11px] font-bold">
            {(['ALL', 'CASH', 'DIGITAL'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setModeFilter(m)}
                className={`px-2.5 py-1 rounded-lg transition cursor-pointer ${
                  modeFilter === m
                    ? 'bg-[#1f6337] dark:bg-emerald-600/35 text-white dark:!text-[#ecc26a] border border-transparent dark:border-[#ecc26a]/40 shadow-xs'
                    : 'text-stone-600 dark:!text-stone-300 hover:text-stone-900 dark:hover:!text-white hover:bg-white/60 dark:hover:bg-[#173122]'
                }`}
              >
                {m === 'ALL' ? 'All Modes' : m}
              </button>
            ))}
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-stone-400 absolute left-2.5 top-2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search receipt, customer, group..."
              className="pl-8 pr-7 py-1.5 bg-white border border-[#cde0d3] rounded-xl text-xs font-medium text-stone-800 focus:outline-none focus:border-emerald-600 w-full sm:w-52"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-2 top-2 text-stone-400 hover:text-stone-700 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="overflow-x-auto max-h-[520px] overflow-y-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-[#f2f8f4] text-[#164b29] font-bold uppercase tracking-wider border-b border-[#cde0d3] sticky top-0 z-10">
            <tr>
              <SortableTh label="Receipt #" sortKey="receiptNumber" sortState={sortState} onSort={toggleSort} />
              {showDate && <SortableTh label="Date" sortKey="paymentDate" sortState={sortState} onSort={toggleSort} />}
              {showBranch && <SortableTh label="Branch" sortKey="branchName" sortState={sortState} onSort={toggleSort} />}
              <SortableTh label="Customer / Phone" sortKey="customerName" sortState={sortState} onSort={toggleSort} />
              <SortableTh label="Group & Day" sortKey="groupName" sortState={sortState} onSort={toggleSort} />
              <SortableTh label="Collector" sortKey="collectorName" sortState={sortState} onSort={toggleSort} />
              <SortableTh label="Mode" sortKey="paymentMethod" sortState={sortState} onSort={toggleSort} />
              <SortableTh label="Amount (₹)" sortKey="amount" sortState={sortState} onSort={toggleSort} align="right" defaultDir="desc" />
            </tr>
          </thead>
          <tbody className="divide-y divide-[#d9e8de]">
            {isLoading ? (
              <GlassTableSkeleton rows={5} columns={colSpan} hasActionColumn={false} />
            ) : visibleRows.length > 0 ? (
              visibleRows.map((p: any) => (
                <tr key={p._id} className="hover:bg-[#edf5ef] transition">
                  <td className="px-4 py-3 font-mono font-bold text-stone-800 whitespace-nowrap">{p.receiptNumber}</td>
                  {showDate && (
                    <td className="px-4 py-3 font-mono text-[11px] text-stone-600 whitespace-nowrap">
                      {formatCollectedDateTime(p.paymentDate, p.createdAt, { isSynthetic: Boolean(p.isSyntheticLedger) })}
                    </td>
                  )}
                  {showBranch && (
                    <td className="px-4 py-3 text-xs font-semibold text-stone-700">{p.branchId?.name || '-'}</td>
                  )}
                  <td className="px-4 py-3">
                    <span className="font-bold text-stone-900 block">{p.customerId?.name || '-'}</span>
                    <span className="font-mono text-[11px] text-stone-500">{p.customerId?.phone || '-'}</span>
                  </td>
                  <td className="px-4 py-3">
                    <span className="font-semibold text-stone-800 block">
                      {p.groupId ? p.groupId.name : '-'}
                    </span>
                    <span className="text-[10px] font-bold uppercase text-[#1f6337] dark:text-[#ecc26a]">{p.groupId?.collectionDay || '-'}</span>
                  </td>
                  <td className="px-4 py-3 font-medium text-stone-700">
                    {p.collectorName || p.collectorId?.name || p.loanId?.assignedStaffName || p.groupId?.staffName || 'Staff'}
                  </td>
                  <td className="px-4 py-3">
                    <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-[#edf5ef] text-stone-800 border border-[#cde0d3]">
                      {p.paymentMethod || 'CASH'}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right font-black text-emerald-700 text-sm whitespace-nowrap">
                    {formatInr(p.amount)}
                  </td>
                </tr>
              ))
            ) : (
              <tr><td colSpan={colSpan} className="text-center py-8 text-stone-400">{emptyText}</td></tr>
            )}
          </tbody>
          {filtered.length > 0 && (
            <tfoot className="sticky bottom-0 z-10 bg-[#edf5ef] border-t-2 border-[#cde0d3] font-black text-stone-900 shadow-[0_-1px_4px_rgba(0,0,0,0.08)]">
              <tr>
                <td colSpan={colSpan - 1} className="px-4 py-2.5 text-right text-xs uppercase tracking-wider">
                  Total ({filtered.length} Receipts • Cash {formatInr(filteredCash)} / Digital {formatInr(filteredTotal - filteredCash)}):
                </td>
                <td className="px-4 py-2.5 text-right text-sm text-emerald-800 whitespace-nowrap">
                  {formatInr(filteredTotal)}
                </td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {filtered.length > 100 && (
        <div className="p-2.5 bg-[#f2f8f4] border-t border-[#cde0d3] flex items-center justify-between text-xs text-stone-600">
          <span>
            Showing {visibleRows.length} of {filtered.length} receipts
          </span>
          <button
            type="button"
            onClick={() => setShowAllRows(prev => !prev)}
            className="px-3 py-1 rounded-lg bg-[#1f6337] dark:bg-emerald-600/35 text-white dark:!text-[#ecc26a] border border-transparent dark:border-[#ecc26a]/40 font-bold hover:bg-[#164b29] dark:hover:bg-emerald-600/50 transition cursor-pointer"
          >
            {showAllRows ? 'Show First 100 Rows' : `Show All ${filtered.length} Receipts`}
          </button>
        </div>
      )}
    </div>
  );
};

interface PendingCollectionsDetailTableProps {
  pendingCollections: any[];
  isLoading: boolean;
  showBranch?: boolean;
  title?: string;
  emptyText?: string;
  modeFilter?: 'LIVE' | 'OVERDUE' | 'ALL';
  onModeChange?: (mode: 'LIVE' | 'OVERDUE' | 'ALL') => void;
}

export const PendingCollectionsDetailTable: React.FC<PendingCollectionsDetailTableProps> = ({
  pendingCollections = [],
  isLoading,
  showBranch = false,
  title = 'Pending Collections',
  emptyText = 'No pending route dues for this date.',
  modeFilter,
  onModeChange
}) => {
  const [search, setSearch] = useState('');
  const [showAllRows, setShowAllRows] = useState(false);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return pendingCollections;
    return pendingCollections.filter((item: any) =>
      matchesLoanNumberSearch(item.loanNumber, term) ||
      (item.customerId?.name || '').toLowerCase().includes(term) ||
      (item.customerId?.phone || '').includes(term) ||
      (item.groupId?.name || '').toLowerCase().includes(term) ||
      (item.groupId?.collectionDay || '').toLowerCase().includes(term) ||
      (item.collectorName || '').toLowerCase().includes(term)
    );
  }, [pendingCollections, search]);

  const { sortState, toggleSort, sortedRows } = useTableSort(filtered, {
    loanNumber: (r: any) => r.loanNumber || '',
    branchName: (r: any) => r.branchId?.name || '',
    customerName: (r: any) => r.customerId?.name || '',
    groupName: (r: any) => r.groupId?.name || '',
    collectorName: (r: any) => r.collectorName || 'Staff',
    installmentNumber: (r: any) => Number(r.installmentNumber || 0),
    expectedAmount: (r: any) => Number(r.expectedAmount || 0),
    pendingAmount: (r: any) => Number(r.pendingAmount || 0)
  });

  const visibleRows = showAllRows ? sortedRows : sortedRows.slice(0, 100);
  const totalExpected = filtered.reduce((s, r) => s + Number(r.expectedAmount || 0), 0);
  const totalPending = filtered.reduce((s, r) => s + Number(r.pendingAmount || 0), 0);
  const colSpan = 7 + (showBranch ? 1 : 0);

  return (
    <div className="glass-card rounded-2xl overflow-hidden">
      <div className="p-4 bg-[#edf5ef] border-b border-[#cde0d3] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <Coins className="w-4 h-4 text-rose-700" />
          <h3 className="text-sm font-black text-stone-900">
            {title} ({filtered.length}{filtered.length !== pendingCollections.length ? ` of ${pendingCollections.length}` : ''})
          </h3>
          <span className="px-2 py-0.5 rounded-full text-[11px] font-black bg-rose-100 text-rose-800 border border-rose-300">
            {formatInr(totalPending)} Pending
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onModeChange && modeFilter && (
            <div className="flex items-center bg-[#dcebe0] dark:bg-[#0d1d14] p-1 rounded-xl border border-[#cde0d3] dark:border-[#244733] text-[11px] font-bold">
              {(['LIVE', 'OVERDUE', 'ALL'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => onModeChange(m)}
                  className={`px-2.5 py-1 rounded-lg transition cursor-pointer ${
                    modeFilter === m
                      ? 'bg-[#1f6337] dark:bg-emerald-600/35 text-white dark:!text-[#ecc26a] border border-transparent dark:border-[#ecc26a]/40 shadow-xs'
                      : 'text-stone-600 dark:!text-stone-300 hover:text-stone-900 dark:hover:!text-white hover:bg-white/60 dark:hover:bg-[#173122]'
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
          )}

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-stone-400 absolute left-2.5 top-2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search customer, group, collector..."
              className="pl-8 pr-7 py-1.5 bg-white border border-[#cde0d3] rounded-xl text-xs font-medium text-stone-800 focus:outline-none focus:border-emerald-600 w-56"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-2 top-2 text-stone-400 hover:text-stone-700 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="overflow-x-auto max-h-[520px] overflow-y-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-[#f2f8f4] text-[#164b29] font-bold uppercase tracking-wider border-b border-[#cde0d3] sticky top-0 z-10">
            <tr>
              <SortableTh label="Loan Account" sortKey="loanNumber" sortState={sortState} onSort={toggleSort} />
              {showBranch && <SortableTh label="Branch" sortKey="branchName" sortState={sortState} onSort={toggleSort} />}
              <SortableTh label="Customer / Phone" sortKey="customerName" sortState={sortState} onSort={toggleSort} />
              <SortableTh label="Group & Day" sortKey="groupName" sortState={sortState} onSort={toggleSort} />
              <SortableTh label="Week / Due" sortKey="installmentNumber" sortState={sortState} onSort={toggleSort} />
              <SortableTh label="Assigned Staff" sortKey="collectorName" sortState={sortState} onSort={toggleSort} />
              <SortableTh label="Expected (₹)" sortKey="expectedAmount" sortState={sortState} onSort={toggleSort} align="right" defaultDir="desc" />
              <SortableTh label="Pending Due (₹)" sortKey="pendingAmount" sortState={sortState} onSort={toggleSort} align="right" defaultDir="desc" />
            </tr>
          </thead>
          <tbody className="divide-y divide-[#d9e8de]">
            {isLoading ? (
              <GlassTableSkeleton rows={5} columns={colSpan} hasActionColumn={false} />
            ) : visibleRows.length > 0 ? (
              visibleRows.map((item: any) => (
                <tr key={item._id} className="hover:bg-[#edf5ef] transition">
                  <td className="px-4 py-3 font-mono font-bold text-stone-800 whitespace-nowrap" title={item.loanNumber}>
                    {formatShortLoanNumber(item.loanNumber)}
                  </td>
                  {showBranch && (
                    <td className="px-4 py-3 text-xs font-semibold text-stone-700">{item.branchId?.name || '-'}</td>
                  )}
                  <td className="px-4 py-3">
                    <span className="font-bold text-stone-900 block">{item.customerId?.name || '-'}</span>
                    <span className="font-mono text-[11px] text-stone-500">{item.customerId?.phone || '-'}</span>
                  </td>
                  <td className="px-4 py-3">
                    <span className="font-semibold text-stone-800 block">
                      {item.groupId ? item.groupId.name : '-'}
                    </span>
                    <span className="text-[10px] font-bold uppercase text-[#1f6337] dark:text-[#ecc26a]">{item.groupId?.collectionDay || '-'}</span>
                  </td>
                  <td className="px-4 py-3 font-mono text-[11px] text-stone-700 whitespace-nowrap">
                    {(() => {
                      const u = getInstallmentUnits(item);
                      return (
                        <>
                          {item.installmentNumber ? `${u.shortCode}${item.installmentNumber}` : '-'}
                          {item.overdueWeeks > 1 && (
                            <span className="block text-[10px] font-bold text-rose-700">
                              {item.overdueWeeks} {u.isMonthly ? 'mos' : 'wks'} due
                            </span>
                          )}
                        </>
                      );
                    })()}
                  </td>
                  <td className="px-4 py-3 font-medium text-stone-700">{item.collectorName || 'Staff'}</td>
                  <td className="px-4 py-3 text-right font-bold text-stone-800 whitespace-nowrap">
                    {formatInr(item.expectedAmount)}
                  </td>
                  <td className="px-4 py-3 text-right font-black text-rose-700 text-sm whitespace-nowrap">
                    {formatInr(item.pendingAmount)}
                  </td>
                </tr>
              ))
            ) : (
              <tr><td colSpan={colSpan} className="text-center py-8 text-stone-400">{emptyText}</td></tr>
            )}
          </tbody>
          {filtered.length > 0 && (
            <tfoot className="sticky bottom-0 z-10 bg-[#edf5ef] border-t-2 border-[#cde0d3] font-black text-stone-900 shadow-[0_-1px_4px_rgba(0,0,0,0.08)]">
              <tr>
                <td colSpan={colSpan - 2} className="px-4 py-2.5 text-right text-xs uppercase tracking-wider">
                  Total ({filtered.length} Pending):
                </td>
                <td className="px-4 py-2.5 text-right text-xs text-stone-800 whitespace-nowrap">
                  {formatInr(totalExpected)}
                </td>
                <td className="px-4 py-2.5 text-right text-sm text-rose-800 whitespace-nowrap">
                  {formatInr(totalPending)}
                </td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {filtered.length > 100 && (
        <div className="p-2.5 bg-[#f2f8f4] border-t border-[#cde0d3] flex items-center justify-between text-xs text-stone-600">
          <span>
            Showing {visibleRows.length} of {filtered.length} pending dues
          </span>
          <button
            type="button"
            onClick={() => setShowAllRows(prev => !prev)}
            className="px-3 py-1 rounded-lg bg-[#1f6337] dark:bg-emerald-600/35 text-white dark:!text-[#ecc26a] border border-transparent dark:border-[#ecc26a]/40 font-bold hover:bg-[#164b29] dark:hover:bg-emerald-600/50 transition cursor-pointer"
          >
            {showAllRows ? 'Show First 100 Rows' : `Show All ${filtered.length} Pending`}
          </button>
        </div>
      )}
    </div>
  );
};

interface DisbursementsDetailTableProps {
  disbursements: any[];
  isLoading: boolean;
  showDate?: boolean;
  showBranch?: boolean;
  title?: string;
  emptyText?: string;
}

export const DisbursementsDetailTable: React.FC<DisbursementsDetailTableProps> = ({
  disbursements = [],
  isLoading,
  showDate = true,
  showBranch = false,
  title = 'Loans Disbursed',
  emptyText = 'No loans disbursed in this period.'
}) => {
  const [search, setSearch] = useState('');
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return disbursements;
    return disbursements.filter((d: any) =>
      matchesLoanNumberSearch(d.loanNumber, term) ||
      (d.customerId?.name || '').toLowerCase().includes(term) ||
      (d.customerId?.phone || '').includes(term) ||
      (d.groupId?.name || '').toLowerCase().includes(term) ||
      matchesGroupCodeSearch(d.groupId?.groupCode, term)
    );
  }, [disbursements, search]);

  const groupedDisb = useMemo(() => {
    const term = search.trim().toLowerCase();
    const map = new Map<
      string,
      {
        key: string;
        groupId: string | null;
        groupName: string;
        groupCode: string | number;
        collectionDay: string;
        staffName: string;
        branchName: string;
        disbursedDate: string;
        dateEnd: string;
        memberCount: number;
        principal: number;
        interestAmount: number;
        docCharges: number;
        savingsAmount: number;
        totalPayable: number;
        hasDirectMemberMatch: boolean;
        members: any[];
      }
    >();

    for (const d of filtered) {
      const bId = String(d.branchId?._id || d.branchId || 'BR');
      const gId = d.groupId?._id ? String(d.groupId._id) : null;
      const gName = d.groupId?.name || 'Ungrouped / Individual';
      const key = `${bId}::${gId || gName}`;
      let grp = map.get(key);
      if (!grp) {
        grp = {
          key,
          groupId: gId,
          groupName: gName,
          groupCode: d.groupId?.groupCode ?? '',
          collectionDay: d.groupId?.collectionDay || '',
          staffName: d.groupId?.staffName || d.assignedStaffName || '-',
          branchName: d.branchId?.name || '-',
          disbursedDate: d.disbursedDate || '',
          dateEnd: d.disbursedDate || '',
          memberCount: 0,
          principal: 0,
          interestAmount: 0,
          docCharges: 0,
          savingsAmount: 0,
          totalPayable: 0,
          hasDirectMemberMatch: false,
          members: []
        };
        map.set(key, grp);
      }
      grp.members.push(d);
      grp.memberCount += 1;
      grp.principal += Number(d.principal || 0);
      grp.interestAmount += Number(d.interestAmount || 0);
      grp.docCharges += Number(d.docCharges || 0);
      grp.savingsAmount += Number(d.savingsAmount || 0);
      grp.totalPayable += Number(d.totalPayable || 0);

      if (d.disbursedDate) {
        const curTs = new Date(d.disbursedDate).getTime();
        const minTs = grp.disbursedDate ? new Date(grp.disbursedDate).getTime() : curTs;
        const maxTs = grp.dateEnd ? new Date(grp.dateEnd).getTime() : curTs;
        if (curTs < minTs) grp.disbursedDate = d.disbursedDate;
        if (curTs > maxTs) grp.dateEnd = d.disbursedDate;
      }

      if (
        term &&
        (matchesLoanNumberSearch(d.loanNumber, term) ||
          (d.customerId?.name || '').toLowerCase().includes(term) ||
          (d.customerId?.phone || '').includes(term))
      ) {
        grp.hasDirectMemberMatch = true;
      }
    }

    const list = Array.from(map.values());
    for (const g of list) {
      g.members.sort((a: any, b: any) =>
        String(a.customerId?.name || '').localeCompare(String(b.customerId?.name || ''))
      );
    }
    return list;
  }, [filtered, search]);

  const { sortState, toggleSort, sortedRows: sortedGroups } = useTableSort(groupedDisb, {
    groupName: (g: any) => g.groupName || '',
    disbursedDate: (g: any) => g.disbursedDate || '',
    branchName: (g: any) => g.branchName || '',
    memberCount: (g: any) => Number(g.memberCount || 0),
    principal: (g: any) => Number(g.principal || 0),
    interestAmount: (g: any) => Number(g.interestAmount || 0),
    docCharges: (g: any) => Number(g.docCharges || 0),
    totalPayable: (g: any) => Number(g.totalPayable || 0)
  });

  const [memberSortState, setMemberSortState] = useState<SortState<'loanNumber' | 'disbursedDate' | 'customerName' | 'tenure' | 'principal' | 'interestAmount' | 'docCharges' | 'savingsAmount' | 'totalPayable' | 'status'> | null>(null);
  const toggleMemberSort = (
    key: 'loanNumber' | 'disbursedDate' | 'customerName' | 'tenure' | 'principal' | 'interestAmount' | 'docCharges' | 'savingsAmount' | 'totalPayable' | 'status',
    defaultDir: SortDirection = 'asc'
  ) => {
    setMemberSortState((prev) =>
      prev && prev.key === key
        ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: defaultDir }
    );
  };

  const toggleGroupExpand = (key: string, currentExpanded: boolean) => {
    setExpandedGroups((prev) => ({ ...prev, [key]: !currentExpanded }));
  };

  const allExpanded =
    sortedGroups.length > 0 &&
    sortedGroups.every((g: any) =>
      Object.prototype.hasOwnProperty.call(expandedGroups, g.key)
        ? expandedGroups[g.key]
        : Boolean(search.trim() && g.hasDirectMemberMatch)
    );

  const handleToggleAllGroups = () => {
    const nextVal = !allExpanded;
    const nextMap: Record<string, boolean> = {};
    for (const g of sortedGroups) nextMap[g.key] = nextVal;
    setExpandedGroups(nextMap);
  };

  const totalPrin = filtered.reduce((s, d) => s + (d.principal || 0), 0);
  const totalInt = filtered.reduce((s, d) => s + (d.interestAmount || 0), 0);
  const totalDoc = filtered.reduce((s, d) => s + (d.docCharges || 0), 0);
  const totalPayable = filtered.reduce((s, d) => s + (d.totalPayable || 0), 0);
  const colSpan = 8 + (showDate ? 1 : 0) + (showBranch ? 1 : 0);

  return (
    <div className="glass-card rounded-2xl overflow-hidden">
      <div className="p-4 bg-[#edf5ef] border-b border-[#cde0d3] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <HandCoins className="w-4 h-4 text-[#1f6337] dark:text-[#ecc26a]" />
          <h3 className="text-sm font-black text-stone-900">
            {title} ({groupedDisb.length} {groupedDisb.length === 1 ? 'Group' : 'Groups'} • {filtered.length} {filtered.length === 1 ? 'Loan' : 'Loans'})
          </h3>
          <span className="px-2 py-0.5 rounded-full text-[11px] font-black bg-[#fcf5dc] text-[#8c6118] border border-[#f1d483]">
            {formatInr(totalPrin)}
          </span>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {sortedGroups.length > 0 && (
            <button
              type="button"
              onClick={handleToggleAllGroups}
              className="px-2.5 py-1.5 bg-white hover:bg-[#f2f8f4] border border-[#cde0d3] rounded-xl text-[11px] font-bold text-[#164b29] transition cursor-pointer"
            >
              {allExpanded ? 'Collapse All' : 'Expand All'}
            </button>
          )}
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-stone-400 absolute left-2.5 top-2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search group, customer, loan #..."
              className="pl-8 pr-7 py-1.5 bg-white border border-[#cde0d3] rounded-xl text-xs font-medium text-stone-800 focus:outline-none focus:border-emerald-600 w-full sm:w-56"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-2 top-2 text-stone-400 hover:text-stone-700 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="overflow-x-auto max-h-[540px] overflow-y-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-[#f2f8f4] text-[#164b29] font-bold uppercase tracking-wider border-b border-[#cde0d3] sticky top-0 z-10">
            <tr>
              <th className="px-3 py-2.5 w-10 text-center">#</th>
              {showDate && <SortableTh label="Date" sortKey="disbursedDate" sortState={sortState} onSort={toggleSort} />}
              {showBranch && <SortableTh label="Branch" sortKey="branchName" sortState={sortState} onSort={toggleSort} />}
              <SortableTh label="Group Name & Staff" sortKey="groupName" sortState={sortState} onSort={toggleSort} />
              <SortableTh label="Members" sortKey="memberCount" sortState={sortState} onSort={toggleSort} align="center" defaultDir="desc" />
              <SortableTh label="Principal (₹)" sortKey="principal" sortState={sortState} onSort={toggleSort} align="right" defaultDir="desc" />
              <SortableTh label="Interest (₹)" sortKey="interestAmount" sortState={sortState} onSort={toggleSort} align="right" defaultDir="desc" />
              <SortableTh label="Doc Charge (₹)" sortKey="docCharges" sortState={sortState} onSort={toggleSort} align="right" defaultDir="desc" />
              <SortableTh label="Contract Payable (₹)" sortKey="totalPayable" sortState={sortState} onSort={toggleSort} align="right" defaultDir="desc" />
              <th className="px-4 py-2.5 text-right">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#d9e8de]">
            {isLoading ? (
              <GlassTableSkeleton rows={5} columns={colSpan} hasActionColumn={false} />
            ) : sortedGroups.length > 0 ? (
              sortedGroups.map((g: any, gIdx: number) => {
                const isExpanded = Object.prototype.hasOwnProperty.call(expandedGroups, g.key)
                  ? Boolean(expandedGroups[g.key])
                  : Boolean(search.trim() && g.hasDirectMemberMatch);
                const d1 = formatDisplayDate(g.disbursedDate);
                const d2 = formatDisplayDate(g.dateEnd);
                const dateLabel = d1 === d2 || d2 === '-' ? d1 : `${d1} – ${d2}`;

                return (
                  <React.Fragment key={g.key}>
                    <tr
                      onClick={() => toggleGroupExpand(g.key, isExpanded)}
                      className={`transition font-medium cursor-pointer ${
                        isExpanded ? 'bg-emerald-50/70' : 'hover:bg-[#edf5ef]'
                      }`}
                    >
                      <td className="px-3 py-3 text-center whitespace-nowrap">
                        <span className="inline-flex items-center gap-1 font-mono font-bold text-stone-700">
                          {isExpanded ? (
                            <ChevronDown className="w-4 h-4 text-[#164b29] shrink-0" />
                          ) : (
                            <ChevronRight className="w-4 h-4 text-stone-500 shrink-0" />
                          )}
                          <span>{gIdx + 1}</span>
                        </span>
                      </td>
                      {showDate && (
                        <td className="px-4 py-3 font-mono text-[11px] text-stone-600 whitespace-nowrap">
                          {dateLabel}
                        </td>
                      )}
                      {showBranch && (
                        <td className="px-4 py-3 text-xs font-semibold text-stone-700">{g.branchName}</td>
                      )}
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-black text-[#164b29] dark:!text-emerald-200">{g.groupName}</span>
                        </div>
                        <span className="text-[11px] text-stone-500 font-semibold block mt-0.5">
                          {g.collectionDay ? `${g.collectionDay} • ` : ''}Staff: {g.staffName}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-center whitespace-nowrap">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-black bg-[#edf5ef] text-[#164b29] border border-[#cde0d3]">
                          <Users className="w-3 h-3 text-[#1f6337]" />
                          <span>{g.memberCount}</span>
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-black text-stone-900 whitespace-nowrap">{formatInr(g.principal)}</td>
                      <td className="px-4 py-3 text-right font-semibold text-stone-700 whitespace-nowrap">{formatInr(g.interestAmount)}</td>
                      <td className="px-4 py-3 text-right font-bold whitespace-nowrap"><span className="text-[#8c6118] dark:!text-[#ecc26a]">{formatInr(g.docCharges)}</span></td>
                      <td className="px-4 py-3 text-right font-bold text-stone-800 whitespace-nowrap">{formatInr(g.totalPayable)}</td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#163322] text-amber-300 text-[10px] font-black">
                          {isExpanded ? 'Hide Members' : 'View Members'}
                        </span>
                      </td>
                    </tr>

                    {isExpanded && (
                      <tr className="bg-[#f7fbf8]">
                        <td colSpan={colSpan} className="px-4 py-3 border-t border-[#cde0d3]">
                          <div className="rounded-xl border border-[#cde0d3] bg-white overflow-x-auto shadow-2xs">
                            <table className="w-full text-left text-[11px]">
                              <thead className="bg-[#edf5ef] text-[#164b29] font-bold uppercase tracking-wider border-b border-[#cde0d3]">
                                <tr>
                                  <th className="px-3 py-2">S.No</th>
                                  <SortableTh label="Account #" sortKey="loanNumber" sortState={memberSortState} onSort={toggleMemberSort} className="!px-3 !py-2" />
                                  {showDate && <SortableTh label="Date" sortKey="disbursedDate" sortState={memberSortState} onSort={toggleMemberSort} defaultDir="desc" className="!px-3 !py-2" />}
                                  <SortableTh label={<>Member Name &amp; Phone</>} sortKey="customerName" sortState={memberSortState} onSort={toggleMemberSort} className="!px-3 !py-2" />
                                  <SortableTh label="Tenure" sortKey="tenure" sortState={memberSortState} onSort={toggleMemberSort} className="!px-3 !py-2" />
                                  <SortableTh label="Principal (₹)" sortKey="principal" sortState={memberSortState} onSort={toggleMemberSort} align="right" defaultDir="desc" className="!px-3 !py-2" />
                                  <SortableTh label="Interest (₹)" sortKey="interestAmount" sortState={memberSortState} onSort={toggleMemberSort} align="right" defaultDir="desc" className="!px-3 !py-2" />
                                  <SortableTh label="Doc Charge (₹)" sortKey="docCharges" sortState={memberSortState} onSort={toggleMemberSort} align="right" defaultDir="desc" className="!px-3 !py-2" />
                                  <SortableTh label="Savings (₹)" sortKey="savingsAmount" sortState={memberSortState} onSort={toggleMemberSort} align="right" defaultDir="desc" className="!px-3 !py-2" />
                                  <SortableTh label="Total Payable (₹)" sortKey="totalPayable" sortState={memberSortState} onSort={toggleMemberSort} align="right" defaultDir="desc" className="!px-3 !py-2" />
                                  <SortableTh label="Status" sortKey="status" sortState={memberSortState} onSort={toggleMemberSort} align="right" className="!px-3 !py-2" />
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-[#e4f0e8]">
                                {(memberSortState
                                  ? sortRowsByKey(g.members, memberSortState, {
                                      loanNumber: (m: any) => formatShortLoanNumber(m.loanNumber),
                                      disbursedDate: (m: any) => m.disbursedDate || '',
                                      customerName: (m: any) => m.customerId?.name || '',
                                      tenure: (m: any) => Number(m.tenureWeeks || m.tenure || 0),
                                      principal: (m: any) => Number(m.principal || 0),
                                      interestAmount: (m: any) => Number(m.interestAmount || 0),
                                      docCharges: (m: any) => Number(m.docCharges || 0),
                                      savingsAmount: (m: any) => Number(m.savingsAmount || 0),
                                      totalPayable: (m: any) => Number(m.totalPayable || 0),
                                      status: (m: any) => formatLoanStatusLabel(m.status)
                                    })
                                  : g.members
                                ).map((m: any, mIdx: number) => {
                                  const isMon =
                                    String(m.repaymentFrequency || '').toUpperCase() === 'MONTHLY' ||
                                    String(m.groupId?.collectionDay || '').toUpperCase() === 'MONTHLY';
                                  const tVal = Number(m.tenureWeeks || m.tenure || 0);
                                  const tenureLabel = tVal > 0 ? `${tVal}${isMon ? 'M' : 'W'}` : '-';
                                  return (
                                    <tr key={m._id} className="hover:bg-[#f2f8f4] transition">
                                      <td className="px-3 py-2 font-mono text-stone-500">{mIdx + 1}</td>
                                      <td className="px-3 py-2 font-mono font-bold whitespace-nowrap" title={m.loanNumber}>
                                        <Link to={`/loans/${m._id}`} className="text-[#164b29] hover:underline">
                                          {formatShortLoanNumber(m.loanNumber)}
                                        </Link>
                                      </td>
                                      {showDate && (
                                        <td className="px-3 py-2 font-mono text-stone-600 whitespace-nowrap">
                                          {formatDisplayDate(m.disbursedDate)}
                                        </td>
                                      )}
                                      <td className="px-3 py-2">
                                        <span className="font-bold text-stone-900 block">{m.customerId?.name || '-'}</span>
                                        <span className="font-mono text-[10px] text-stone-500">{m.customerId?.phone || '-'}</span>
                                      </td>
                                      <td className="px-3 py-2 font-mono font-semibold text-stone-700 whitespace-nowrap">{tenureLabel}</td>
                                      <td className="px-3 py-2 text-right font-black text-stone-900 whitespace-nowrap">{formatInr(m.principal)}</td>
                                      <td className="px-3 py-2 text-right font-semibold text-stone-700 whitespace-nowrap">{formatInr(m.interestAmount)}</td>
                                      <td className="px-3 py-2 text-right font-bold text-[#8c6118] whitespace-nowrap">{formatInr(m.docCharges)}</td>
                                      <td className="px-3 py-2 text-right font-semibold text-emerald-700 whitespace-nowrap">{formatInr(m.savingsAmount)}</td>
                                      <td className="px-3 py-2 text-right font-bold text-stone-800 whitespace-nowrap">{formatInr(m.totalPayable)}</td>
                                      <td className="px-3 py-2 text-right whitespace-nowrap">
                                        <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                                          m.status === 'CLOSED_OD' || m.status === 'OVERDUE'
                                            ? 'bg-rose-100 text-rose-800 border-rose-300'
                                            : m.status === 'LIVE_OD'
                                            ? 'bg-amber-100 text-amber-900 border-amber-300'
                                            : m.status === 'BAD_DEBT'
                                            ? 'bg-purple-100 text-purple-900 border-purple-300'
                                            : 'bg-emerald-100 text-emerald-800 border-emerald-300'
                                        }`}>
                                          {formatLoanStatusLabel(m.status)}
                                        </span>
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })
            ) : (
              <tr><td colSpan={colSpan} className="text-center py-8 text-stone-400 font-medium">{emptyText}</td></tr>
            )}
          </tbody>
          {filtered.length > 0 && (
            <tfoot className="sticky bottom-0 z-10 bg-[#edf5ef] border-t-2 border-[#cde0d3] font-black text-stone-900 shadow-[0_-1px_4px_rgba(0,0,0,0.08)]">
              <tr>
                <td colSpan={3 + (showDate ? 1 : 0) + (showBranch ? 1 : 0)} className="px-4 py-2.5 text-right text-xs uppercase tracking-wider">
                  Total ({groupedDisb.length} {groupedDisb.length === 1 ? 'Group' : 'Groups'} • {filtered.length} {filtered.length === 1 ? 'Loan' : 'Loans'}):
                </td>
                <td className="px-4 py-2.5 text-right whitespace-nowrap">{formatInr(totalPrin)}</td>
                <td className="px-4 py-2.5 text-right whitespace-nowrap">{formatInr(totalInt)}</td>
                <td className="px-4 py-2.5 text-right text-[#8c6118] dark:text-[#ecc26a] whitespace-nowrap">{formatInr(totalDoc)}</td>
                <td className="px-4 py-2.5 text-right whitespace-nowrap">{formatInr(totalPayable)}</td>
                <td />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
};

interface ExpensesDetailTableProps {
  expenses: any[];
  isLoading: boolean;
  showBranch?: boolean;
  title?: string;
  emptyText?: string;
}

export const ExpensesDetailTable: React.FC<ExpensesDetailTableProps> = ({
  expenses = [],
  isLoading,
  showBranch = false,
  title = 'Approved Operational Expenses',
  emptyText = 'No approved expenses recorded in this period.'
}) => {
  const { sortState, toggleSort, sortedRows: sortedExpenses } = useTableSort(expenses, {
    expenseDate: (e: any) => e.expenseDate || '',
    branchName: (e: any) => e.branchId?.name || '',
    category: (e: any) => e.category || '',
    staffName: (e: any) => e.staffName || '',
    paymentMethod: (e: any) => e.paymentMethod || 'CASH',
    description: (e: any) => e.description || '',
    amount: (e: any) => Number(e.amount || 0)
  });

  const totalExpenses = expenses.reduce((s, e) => s + (e.amount || 0), 0);
  const colSpan = 6 + (showBranch ? 1 : 0);

  return (
    <div className="glass-card rounded-2xl overflow-hidden">
      <div className="p-4 bg-[#edf5ef] border-b border-[#cde0d3] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Receipt className="w-4 h-4 text-rose-700" />
          <h3 className="text-sm font-black text-stone-900">
            {title} ({expenses.length})
          </h3>
        </div>
        <span className="px-2.5 py-0.5 rounded-full text-[11px] font-black bg-rose-100 text-rose-800 border border-rose-300">
          {formatInr(totalExpenses)}
        </span>
      </div>

      <div className="overflow-x-auto max-h-[400px] overflow-y-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-[#f2f8f4] text-[#164b29] font-bold uppercase tracking-wider border-b border-[#cde0d3] sticky top-0 z-10">
            <tr>
              <SortableTh label="Date" sortKey="expenseDate" sortState={sortState} onSort={toggleSort} />
              {showBranch && <SortableTh label="Branch" sortKey="branchName" sortState={sortState} onSort={toggleSort} />}
              <SortableTh label="Category / Particulars" sortKey="category" sortState={sortState} onSort={toggleSort} />
              <SortableTh label="Staff" sortKey="staffName" sortState={sortState} onSort={toggleSort} />
              <SortableTh label="Mode" sortKey="paymentMethod" sortState={sortState} onSort={toggleSort} />
              <SortableTh label="Description & Bill Ref" sortKey="description" sortState={sortState} onSort={toggleSort} />
              <SortableTh label="Amount (₹)" sortKey="amount" sortState={sortState} onSort={toggleSort} align="right" defaultDir="desc" />
            </tr>
          </thead>
          <tbody className="divide-y divide-[#d9e8de]">
            {isLoading ? (
              <GlassTableSkeleton rows={5} columns={colSpan} hasActionColumn={false} />
            ) : sortedExpenses.length > 0 ? (
              sortedExpenses.map((e: any) => (
                <tr key={e._id} className="hover:bg-[#edf5ef] transition font-medium">
                  <td className="px-4 py-3 font-mono text-[11px] text-stone-600 whitespace-nowrap">
                    {formatDisplayDate(e.expenseDate)}
                  </td>
                  {showBranch && (
                    <td className="px-4 py-3 text-xs font-semibold text-stone-700">{e.branchId?.name || '-'}</td>
                  )}
                  <td className="px-4 py-3 font-bold text-stone-900">{e.category}</td>
                  <td className="px-4 py-3 text-stone-700">{e.staffName || '-'}</td>
                  <td className="px-4 py-3">
                    <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-[#edf5ef] text-stone-800 border border-[#cde0d3]">
                      {e.paymentMethod || 'CASH'}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-stone-600">
                    <span>{e.description || '-'}</span>
                    {e.billRef ? <span className="ml-2 text-[10px] font-mono text-stone-400">({e.billRef})</span> : null}
                  </td>
                  <td className="px-4 py-3 text-right font-black text-sm whitespace-nowrap">
                    <span className="text-rose-700 dark:!text-rose-400">{formatInr(e.amount)}</span>
                  </td>
                </tr>
              ))
            ) : (
              <tr><td colSpan={colSpan} className="text-center py-8 text-stone-400">{emptyText}</td></tr>
            )}
          </tbody>
          {expenses.length > 0 && (
            <tfoot className="sticky bottom-0 z-10 bg-[#edf5ef] border-t-2 border-[#cde0d3] font-black text-stone-900 shadow-[0_-1px_4px_rgba(0,0,0,0.08)]">
              <tr>
                <td colSpan={colSpan - 1} className="px-4 py-2.5 text-right text-xs uppercase tracking-wider">
                  Total Approved Expenses ({expenses.length}):
                </td>
                <td className="px-4 py-2.5 text-right text-sm text-rose-700 whitespace-nowrap">
                  {formatInr(totalExpenses)}
                </td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
};

interface WeeklyGroupsRegisterTableProps {
  days: any[];
  isLoading: boolean;
  showBranch?: boolean;
}

export const WeeklyGroupsRegisterTable: React.FC<WeeklyGroupsRegisterTableProps> = ({
  days = [],
  isLoading,
  showBranch = false
}) => {
  const [dayFilter, setDayFilter] = useState<string>('ALL');
  const [search, setSearch] = useState('');

  const allGroups = useMemo(() => {
    const flat: any[] = [];
    for (const d of days) {
      for (const g of d.groups || []) {
        flat.push({ ...g, day: g.day || d.day, dateKey: g.dateKey || d.dateKey });
      }
    }
    return flat;
  }, [days]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return allGroups.filter((g) => {
      if (dayFilter !== 'ALL' && g.day !== dayFilter) return false;
      if (!term) return true;
      return (
        matchesGroupCodeSearch(g.groupCode, term) ||
        (g.groupName || '').toLowerCase().includes(term) ||
        (g.area || '').toLowerCase().includes(term) ||
        (g.collector || '').toLowerCase().includes(term)
      );
    });
  }, [allGroups, dayFilter, search]);

  const { sortState, toggleSort, sortedRows: sortedGroups } = useTableSort(filtered, {
    day: (g: any) => g.dateKey || g.day || '',
    branchName: (g: any) => g.branchName || '',
    groupName: (g: any) => `${String(g.groupCode || 0).padStart(4, '0')} ${g.groupName || ''}`,
    area: (g: any) => g.area || '',
    collector: (g: any) => g.collector || '',
    borrowersCount: (g: any) => Number(g.borrowersCount || 0),
    expected: (g: any) => Number(g.expected || 0),
    collected: (g: any) => Number(g.collected || 0),
    shortfall: (g: any) => Number(g.shortfall || 0),
    status: (g: any) => g.status || ''
  });

  const totBorrowers = filtered.reduce((s, g) => s + (g.borrowersCount || 0), 0);
  const totExpected = filtered.reduce((s, g) => s + (g.expected || 0), 0);
  const totCollected = filtered.reduce((s, g) => s + (g.collected || 0), 0);
  const totShortfall = filtered.reduce((s, g) => s + (g.shortfall || 0), 0);
  const colSpan = 9 + (showBranch ? 1 : 0);

  return (
    <div className="glass-card rounded-2xl overflow-hidden">
      <div className="p-4 bg-[#edf5ef] border-b border-[#cde0d3] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <FolderTree className="w-4 h-4 text-[#1f6337] dark:text-[#ecc26a]" />
          <h3 className="text-sm font-black text-stone-900">
            Group-Wise Route Register ({filtered.length} Groups)
          </h3>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 flex-wrap">
            {['ALL', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'MONTHLY'].map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setDayFilter(d)}
                className={`px-2 py-1 rounded-lg text-[10px] font-bold transition cursor-pointer ${
                  dayFilter === d
                    ? 'bg-[#1f6337] dark:bg-emerald-600/35 text-white dark:!text-[#ecc26a] border border-transparent dark:border-[#ecc26a]/40'
                    : 'bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] text-stone-600 dark:!text-stone-300 hover:bg-[#edf5ef] dark:hover:bg-[#173122]'
                }`}
              >
                {d === 'ALL' ? 'All Days' : d.slice(0, 3)}
              </button>
            ))}
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-stone-400 absolute left-2.5 top-2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search group, area, staff..."
              className="pl-8 pr-7 py-1.5 bg-white border border-[#cde0d3] rounded-xl text-xs font-medium text-stone-800 focus:outline-none focus:border-emerald-600 w-full sm:w-48"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-2 top-2 text-stone-400 hover:text-stone-700 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="overflow-x-auto max-h-[460px] overflow-y-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-[#f2f8f4] text-[#164b29] font-bold uppercase tracking-wider border-b border-[#cde0d3] sticky top-0 z-10">
            <tr>
              <SortableTh label="Route Day" sortKey="day" sortState={sortState} onSort={toggleSort} />
              {showBranch && <SortableTh label="Branch" sortKey="branchName" sortState={sortState} onSort={toggleSort} />}
              <SortableTh label="Group Name" sortKey="groupName" sortState={sortState} onSort={toggleSort} />
              <SortableTh label="Area" sortKey="area" sortState={sortState} onSort={toggleSort} />
              <SortableTh label="Collector" sortKey="collector" sortState={sortState} onSort={toggleSort} />
              <SortableTh label="Customers" sortKey="borrowersCount" sortState={sortState} onSort={toggleSort} align="right" defaultDir="desc" />
              <SortableTh label="Expected (₹)" sortKey="expected" sortState={sortState} onSort={toggleSort} align="right" defaultDir="desc" />
              <SortableTh label="On-Route Collected (₹)" sortKey="collected" sortState={sortState} onSort={toggleSort} align="right" defaultDir="desc" />
              <SortableTh label="Shortfall (₹)" sortKey="shortfall" sortState={sortState} onSort={toggleSort} align="right" defaultDir="desc" />
              <SortableTh label="Status" sortKey="status" sortState={sortState} onSort={toggleSort} align="right" />
            </tr>
          </thead>
          <tbody className="divide-y divide-[#d9e8de]">
            {isLoading ? (
              <GlassTableSkeleton rows={5} columns={colSpan} hasActionColumn={false} />
            ) : sortedGroups.length > 0 ? (
              sortedGroups.map((g: any) => (
                <tr key={`${g.day}_${g.groupId}`} className="hover:bg-[#edf5ef] transition font-medium">
                  <td className="px-4 py-3">
                    <span className="font-bold text-stone-900 block">{g.day}</span>
                    <span className="font-mono text-[10px] text-stone-500">{formatDisplayDate(g.dateKey)}</span>
                  </td>
                  {showBranch && (
                    <td className="px-4 py-3 text-xs font-semibold text-stone-700">{g.branchName || '-'}</td>
                  )}
                  <td className="px-4 py-3">
                    <span className="font-bold text-stone-900">{g.groupName}</span>
                  </td>
                  <td className="px-4 py-3 text-stone-700">{g.area || '-'}</td>
                  <td className="px-4 py-3 text-stone-700">{g.collector || '-'}</td>
                  <td className="px-4 py-3 text-right font-bold">{g.borrowersCount}</td>
                  <td className="px-4 py-3 text-right font-bold text-stone-900">{formatInr(g.expected)}</td>
                  <td className="px-4 py-3 text-right font-bold text-emerald-700">{formatInr(g.collected)}</td>
                  <td className="px-4 py-3 text-right font-bold text-rose-700">{formatInr(g.shortfall)}</td>
                  <td className="px-4 py-3 text-right">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-black border ${
                        g.status === 'TARGET ACHIEVED'
                          ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                          : g.status === 'PARTIAL'
                            ? 'bg-amber-100 text-amber-900 border-amber-300'
                            : g.status === 'NO DUES'
                              ? 'bg-stone-100 text-stone-600 border-stone-300'
                              : 'bg-rose-100 text-rose-800 border-rose-300'
                      }`}
                    >
                      {g.status}
                    </span>
                  </td>
                </tr>
              ))
            ) : (
              <tr><td colSpan={colSpan} className="text-center py-8 text-stone-400">No route groups found matching filter.</td></tr>
            )}
          </tbody>
          {filtered.length > 0 && (
            <tfoot className="sticky bottom-0 z-10 bg-[#edf5ef] border-t-2 border-[#cde0d3] font-black text-stone-900 shadow-[0_-1px_4px_rgba(0,0,0,0.08)]">
              <tr>
                <td colSpan={4 + (showBranch ? 1 : 0)} className="px-4 py-2.5 text-right text-xs uppercase tracking-wider">
                  Totals ({filtered.length} Groups):
                </td>
                <td className="px-4 py-2.5 text-right">{totBorrowers}</td>
                <td className="px-4 py-2.5 text-right">{formatInr(totExpected)}</td>
                <td className="px-4 py-2.5 text-right text-emerald-800">{formatInr(totCollected)}</td>
                <td className="px-4 py-2.5 text-right text-rose-700">{formatInr(totShortfall)}</td>
                <td />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
};
