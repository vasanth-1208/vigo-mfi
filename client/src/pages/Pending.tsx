import React, { useState, useMemo } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Phone,
  MessageSquare,
  Search,
  ArrowUp,
  ArrowDown,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  FileSpreadsheet
} from 'lucide-react';
import { api, API_BASE } from '../services/api';
import { authStorage } from '../utils/authStorage';
import { useBranch, useAuth } from '../context/appContexts';
import { usePagePermission } from '../hooks/usePagePermission';
import { extractBranchId, getPageCapabilities } from '../utils/permissions';
import { useDebounce } from '../hooks/useDebounce';
import { useScopedState } from '../hooks/useScopedState';
import { GlassStatCardSkeleton } from '../components/GlassStatCardSkeleton';
import { GlassTableSkeleton } from '../components/GlassTableSkeleton';
import { useProgressiveRender } from '../utils/useProgressiveRender';
import { ShowFilterBar } from '../components/ShowFilterBar';
import { DateInputWithArrows } from '../components/DateInputWithArrows';
import { isMonthlyLoan } from '../utils/scheduleLabel';
import { getIstDateString } from '../utils/dateUtils';
import { formatLoanStatusLabel } from '../utils/loanStatusLabel';
import { formatShortLoanNumber } from '../utils/loanNumber';
import { uiAlert } from '../utils/uiConfirm';
import { CustomerContactActions } from '../components/CustomerContactActions';

const DAYS = ['ALL', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'MONTHLY'];

export type PendingPageMode = 'LIVE_OD' | 'CLOSED_OD' | 'BAD_DEBT';

const GlassPendingTableSkeleton: React.FC<{ colSpan: number }> = ({ colSpan }) => (
  <GlassTableSkeleton rows={6} columns={colSpan} density="compact" hasActionColumn={true} />
);

const MODE_META: Record<PendingPageMode, {
  pageKey: 'pending' | 'overdue' | 'bad-debts';
  title: string;
  subtitle: string;
  countTitle: string;
  countSubtitle: string;
  emptyLabel: string;
  footerLabel: string;
}> = {
  LIVE_OD: {
    pageKey: 'pending',
    title: 'Pending',
    subtitle: 'Live overdue customer follow-ups and pending active loan dues across weekday routes',
    countTitle: 'Pending Accounts',
    countSubtitle: 'Last installment date not crossed',
    emptyLabel: 'pending',
    footerLabel: 'Pending Accounts'
  },
  CLOSED_OD: {
    pageKey: 'overdue',
    title: 'Overdue',
    subtitle: 'Post-maturity closed overdue tracking, savings reconciliation, and staff recovery logs',
    countTitle: 'Overdue Accounts',
    countSubtitle: 'Last installment date crossed',
    emptyLabel: 'overdue',
    footerLabel: 'Overdue Accounts'
  },
  BAD_DEBT: {
    pageKey: 'bad-debts',
    title: 'Bad Debts',
    subtitle: 'Chronic and written-off delinquency recovery accounts across weekday routes',
    countTitle: 'Bad Debts Accounts',
    countSubtitle: 'Unrecoverable / non-accruing',
    emptyLabel: 'bad debts',
    footerLabel: 'Bad Debts Accounts'
  }
};

export const PendingView: React.FC<{ mode?: PendingPageMode }> = ({ mode = 'LIVE_OD' }) => {
  const { selectedBranchId } = useBranch();
  const { user } = useAuth();
  const meta = MODE_META[mode];
  const isLiveOdPage = mode === 'LIVE_OD';
  const { canEdit: pageCanEdit } = usePagePermission(meta.pageKey);
  const queryClient = useQueryClient();
  const [selectedDay, setSelectedDay] = useState('ALL');
  const [staffFilter, setStaffFilter] = useState('ALL');
  const statusFilter = mode;
  const [selectedYear, setSelectedYear] = useState<string>('ALL');
  const [disbursedStartDate, setDisbursedStartDate] = useState<string>('');
  const [disbursedEndDate, setDisbursedEndDate] = useState<string>('');
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounce(search, 300);
  const [selectedFollowUp, setSelectedFollowUp] = useScopedState<any | null>(null, mode);
  const [remarks, setRemarks] = useState('');
  const [nextDate, setNextDate] = useState('');
  const [nextTime, setNextTime] = useState('');
  const [actionStatus, setActionStatus] = useScopedState<'LIVE_OD' | 'CLOSED_OD' | 'BAD_DEBT' | 'OVERDUE'>(mode, mode);
  const [followUpError, setFollowUpError] = useScopedState<string | null>(null, mode);
  const [sortCol, setSortCol] = useState<string>('customerName');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [pageSize, setPageSize] = useState<number | 'ALL'>(50);
  const [isExporting, setIsExporting] = useState(false);
  const [currentPage, setCurrentPage] = useScopedState<number>(
    1,
    `${selectedDay}|${mode}|${staffFilter}|${selectedYear}|${disbursedStartDate}|${disbursedEndDate}|${debouncedSearch}|${String(pageSize)}|${selectedBranchId}`
  );

  const handleSort = (col: string) => {
    if (sortCol === col) {
      setSortDir(prev => prev === 'asc' ? 'desc' : 'asc');
    } else {
      setSortCol(col);
      setSortDir('asc');
    }
  };

  const { data: staffUsersData } = useQuery({
    queryKey: ['staffUsersList', selectedBranchId],
    queryFn: () => api.getUsers({ role: 'COLLECTION_STAFF', branchId: selectedBranchId }),
    staleTime: 5 * 60 * 1000
  });

  const { data, isLoading } = useQuery({
    queryKey: ['pendingFollowUps', mode, selectedBranchId, selectedDay, staffFilter, debouncedSearch, selectedYear, disbursedStartDate, disbursedEndDate],
    queryFn: () => api.getPending({
      branchId: selectedBranchId,
      weekday: selectedDay !== 'ALL' ? selectedDay : undefined,
      status: statusFilter,
      pageKey: meta.pageKey,
      staffId: staffFilter !== 'ALL' ? staffFilter : undefined,
      search: debouncedSearch.trim() || undefined,
      year: mode === 'BAD_DEBT' && selectedYear !== 'ALL' ? selectedYear : undefined,
      disbursedStartDate: mode === 'BAD_DEBT' && disbursedStartDate ? disbursedStartDate : undefined,
      disbursedEndDate: mode === 'BAD_DEBT' && disbursedEndDate ? disbursedEndDate : undefined
    }),
    staleTime: 5 * 60 * 1000
  });

  const followUpMutation = useMutation({
    mutationFn: (body: any) => api.recordFollowUp(body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['pendingFollowUps'] });
      queryClient.invalidateQueries({ queryKey: ['dailySheet'] });
      queryClient.invalidateQueries({ queryKey: ['weeklySheet'] });
      queryClient.invalidateQueries({ queryKey: ['loans'] });
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
      queryClient.invalidateQueries({ queryKey: ['reportPendingEmi'] });
      setFollowUpError(null);
      setSelectedFollowUp(null);
      setRemarks('');
      setNextDate('');
      setNextTime('');
    },
    onError: (err: any) => {
      setFollowUpError(err?.message || 'Failed to save follow-up remarks. Please try again.');
    }
  });

  const format24To12Ist = (hhmm: string) => {
    const m = hhmm.match(/^(\d{2}):(\d{2})$/);
    if (!m) return '';
    const h = parseInt(m[1], 10);
    const ampm = h >= 12 ? 'PM' : 'AM';
    const h12 = h % 12 || 12;
    return `${String(h12).padStart(2, '0')}:${m[2]} ${ampm}`;
  };

  const formatLastPaidInfo = (dtVal: any) => {
    if (!dtVal) return null;
    const d = new Date(dtVal);
    if (isNaN(d.getTime())) return null;
    const istMs = d.getTime() + 5.5 * 3600 * 1000;
    const todayIstMs = Date.now() + 5.5 * 3600 * 1000;
    const istKey = new Date(istMs).toISOString().split('T')[0];
    const todayKey = new Date(todayIstMs).toISOString().split('T')[0];
    const diffDays = Math.max(0, Math.round((new Date(`${todayKey}T00:00:00Z`).getTime() - new Date(`${istKey}T00:00:00Z`).getTime()) / 86400000));
    const formatted = d.toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Kolkata' });
    return { formatted, diffDays };
  };

  const syncRemarkActionStamp = (newIsoDate: string, newTime24: string) => {
    const match = newIsoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const dateDisplay = match ? `${match[3]}-${match[2]}-${match[1]}` : '';
    const timeLabel = newIsoDate && newTime24 ? ` ${format24To12Ist(newTime24)}` : '';
    setRemarks((prev) => {
      const stripped = prev
        .replace(/^No notes$/i, '')
        .replace(/^Next Action Date:\s*\d{2}-\d{2}-\d{4}(?:[\s,]+\d{1,2}:\d{2}\s*(?:AM|PM)?)?\s*(?:[-–—:]\s*)?/i, '')
        .trimStart();
      if (!dateDisplay) return stripped;
      const prefix = `Next Action Date: ${dateDisplay}${timeLabel}`;
      return stripped ? `${prefix} - ${stripped}` : prefix;
    });
  };

  const handleOpenFollowUp = (item: any) => {
    setFollowUpError(null);
    setSelectedFollowUp(item);
    const initialRemark = item.remarks && item.remarks !== 'No notes' ? item.remarks : '';
    setRemarks(initialRemark);
    setNextDate(item.nextFollowUpDate ? getIstDateString(item.nextFollowUpDate) : '');
    if (item.nextFollowUpDate && item.nextFollowUpHasTime) {
      const istDt = new Date(new Date(item.nextFollowUpDate).getTime() + 5.5 * 3600 * 1000);
      setNextTime(istDt.toISOString().slice(11, 16));
    } else {
      setNextTime('');
    }
    setActionStatus(
      item.status === 'BAD_DEBT' ? 'BAD_DEBT' :
      mode === 'CLOSED_OD' || item.status === 'CLOSED_OD' ? 'CLOSED_OD' : 'LIVE_OD'
    );
  };

  const handleNextDateChange = (newIsoDate: string) => {
    setNextDate(newIsoDate);
    syncRemarkActionStamp(newIsoDate, nextTime);
  };

  const handleNextTimeChange = (newTime24: string) => {
    setNextTime(newTime24);
    syncRemarkActionStamp(nextDate, newTime24);
  };

  const handleFollowUpSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanRemarks = remarks.trim();
    if (!selectedFollowUp || !cleanRemarks) {
      setFollowUpError('Please enter follow-up remarks before saving.');
      return;
    }
    setFollowUpError(null);
    const resolvedRowBranch =
      extractBranchId(selectedFollowUp.branchId) ||
      (selectedBranchId && selectedBranchId !== 'ALL' ? selectedBranchId : undefined);
    const hasTime = Boolean(nextDate && /^\d{2}:\d{2}$/.test(nextTime));
    const combinedNextFollowUp = nextDate
      ? (hasTime ? `${nextDate}T${nextTime}:00+05:30` : nextDate)
      : null;
    followUpMutation.mutate({
      id: selectedFollowUp._id,
      loanId: selectedFollowUp.loanId || undefined,
      branchId: resolvedRowBranch,
      pageKey: meta.pageKey,
      customerKnown: selectedFollowUp.customerKnown ?? selectedFollowUp.actualPending ?? 0,
      remarks: cleanRemarks,
      nextFollowUpDate: combinedNextFollowUp,
      nextFollowUpTime: hasTime ? nextTime : '',
      nextFollowUpHasTime: hasTime,
      status: actionStatus
    });
  };

  const followUps = useMemo(() => data?.followUps || [], [data?.followUps]);
  const summary = data?.summary || {};

  const sortedFollowUps = useMemo(() => {
    return [...followUps].sort((a: any, b: any) => {
      if (sortCol === 'customerName') {
        const cmp = (a.customerName || '').localeCompare(b.customerName || '');
        return sortDir === 'asc' ? cmp : -cmp;
      }
      if (sortCol === 'groupName') {
        const cmp = (a.groupName || '').localeCompare(b.groupName || '');
        return sortDir === 'asc' ? cmp : -cmp;
      }
      if (sortCol === 'status') {
        const cmp = formatLoanStatusLabel(a.status).localeCompare(formatLoanStatusLabel(b.status));
        return sortDir === 'asc' ? cmp : -cmp;
      }
      if (sortCol === 'overdueWeeks') {
        const numA = Number(a.overdueWeeks) || 0;
        const numB = Number(b.overdueWeeks) || 0;
        return sortDir === 'asc' ? numA - numB : numB - numA;
      }
      if (sortCol === 'principal') {
        const numA = Number(a.principal) || 0;
        const numB = Number(b.principal) || 0;
        return sortDir === 'asc' ? numA - numB : numB - numA;
      }
      if (sortCol === 'actualPending') {
        const numA = Number(a.actualPending) || 0;
        const numB = Number(b.actualPending) || 0;
        return sortDir === 'asc' ? numA - numB : numB - numA;
      }
      if (sortCol === 'totalSavings') {
        const numA = Number(a.totalSavings) || 0;
        const numB = Number(b.totalSavings) || 0;
        return sortDir === 'asc' ? numA - numB : numB - numA;
      }
      if (sortCol === 'balancePending') {
        const numA = Number(a.balancePending) || 0;
        const numB = Number(b.balancePending) || 0;
        return sortDir === 'asc' ? numA - numB : numB - numA;
      }
      if (sortCol === 'staffName') {
        const cmp = (a.staffName || '').localeCompare(b.staffName || '');
        return sortDir === 'asc' ? cmp : -cmp;
      }
      if (sortCol === 'customerPhone') {
        const cmp = (a.customerPhone || '').localeCompare(b.customerPhone || '', undefined, { numeric: true });
        return sortDir === 'asc' ? cmp : -cmp;
      }
      if (sortCol === 'nomineePhone') {
        const cmp = (a.nomineePhone || '').localeCompare(b.nomineePhone || '', undefined, { numeric: true });
        return sortDir === 'asc' ? cmp : -cmp;
      }
      if (sortCol === 'remarks') {
        const cmp = (a.remarks || '').localeCompare(b.remarks || '');
        return sortDir === 'asc' ? cmp : -cmp;
      }
      return 0;
    });
  }, [followUps, sortCol, sortDir]);

  const totalCount = sortedFollowUps.length;
  const totalPages = pageSize === 'ALL' ? 1 : Math.max(1, Math.ceil(totalCount / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const startIndex = pageSize === 'ALL' ? 0 : (safePage - 1) * pageSize;
  const endIndex = pageSize === 'ALL' ? totalCount : Math.min(startIndex + pageSize, totalCount);

  const pagedFollowUps = useMemo(() => {
    if (pageSize === 'ALL') return sortedFollowUps;
    return sortedFollowUps.slice(startIndex, endIndex);
  }, [sortedFollowUps, startIndex, endIndex, pageSize]);

  const visiblePendingCount = useProgressiveRender(pagedFollowUps.length, 15, 25, Boolean(debouncedSearch.trim()));
  const renderedFollowUps = useMemo(
    () => pagedFollowUps.slice(0, visiblePendingCount),
    [pagedFollowUps, visiblePendingCount]
  );

  const handleExportPending = async () => {
    try {
      setIsExporting(true);
      const token = authStorage.getToken();
      const params = new URLSearchParams();
      if (selectedBranchId) params.append('branchId', selectedBranchId);
      if (selectedDay && selectedDay !== 'ALL') params.append('weekday', selectedDay);
      params.append('status', statusFilter);
      params.append('pageKey', meta.pageKey);
      if (staffFilter && staffFilter !== 'ALL') params.append('staffId', staffFilter);
      if (debouncedSearch.trim()) params.append('search', debouncedSearch.trim());
      if (mode === 'BAD_DEBT' && selectedYear && selectedYear !== 'ALL') params.append('year', selectedYear);
      if (mode === 'BAD_DEBT' && disbursedStartDate) params.append('disbursedStartDate', disbursedStartDate);
      if (mode === 'BAD_DEBT' && disbursedEndDate) params.append('disbursedEndDate', disbursedEndDate);
      params.append('sortCol', sortCol);
      params.append('sortDir', sortDir);

      const res = await fetch(`${API_BASE}/pending/export?${params.toString()}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {}
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.message || `Export failed (${res.status})`);
      }
      const blob = await res.blob();
      const disposition = res.headers.get('content-disposition');
      let filename = `${meta.pageKey}_export_${getIstDateString()}.xlsx`;
      if (disposition && disposition.includes('filename=')) {
        const m = disposition.match(/filename="?([^";]+)"?/);
        if (m && m[1]) filename = m[1];
      }
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);
    } catch (err: any) {
      uiAlert(err?.message || 'Failed to export Excel file.');
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-black text-slate-900 tracking-tight">{meta.title}</h2>
          <p className="text-xs text-slate-500">
            {meta.subtitle}
          </p>
        </div>

        {/* Export Excel + Page Size Selector at Top Right */}
        <div className="flex items-center gap-2 flex-wrap shrink-0 self-start sm:self-center">
          {pageCanEdit && (
            <button
              type="button"
              disabled={isExporting || isLoading}
              onClick={handleExportPending}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-gradient-to-r from-emerald-800 to-stone-900 text-emerald-200 hover:text-white border border-emerald-700/60 rounded-xl text-xs font-bold shadow-md shadow-stone-900/20 hover:from-emerald-700 hover:to-stone-800 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              title={`Export filtered & sorted ${meta.title} rows to Excel`}
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400" />
              <span>{isExporting ? 'Exporting...' : `Export ${meta.title}`}</span>
            </button>
          )}
          <span className="text-[11px] text-stone-500 font-bold uppercase tracking-wider">Per Page:</span>
          {([50, 100, 200, 'ALL'] as (number | 'ALL')[]).map((size) => (
            <button
              key={size}
              type="button"
              onClick={() => { setPageSize(size); setCurrentPage(1); }}
              className={`px-2.5 py-1 text-xs font-bold rounded-lg transition cursor-pointer ${
                pageSize === size
                  ? 'bg-[#1f6337] text-white shadow-xs'
                  : 'bg-white text-stone-700 border border-[#cde0d3] hover:bg-stone-100'
              }`}
            >
              {size === 'ALL' ? `All (${totalCount})` : size}
            </button>
          ))}
        </div>
      </div>

      {/* Weekday Route Tabs & Search */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        {DAYS.map((day) => (
          <button
            key={day}
            onClick={() => setSelectedDay(day)}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition whitespace-nowrap cursor-pointer ${selectedDay === day
                ? 'bg-[#1f6337] dark:bg-emerald-600/35 text-white dark:!text-[#ecc26a] shadow-xs border border-emerald-800/60 dark:border-amber-500'
                : 'bg-white dark:bg-[#112419] border border-slate-200 dark:border-[#244733] text-slate-600 dark:text-stone-300 hover:bg-slate-50 dark:hover:bg-[#173122]'
              }`}
          >
            {day === 'ALL' ? 'All Weekdays' : `${day} Route`}
          </button>
        ))}
      </div>

      {/* Bad Debts Loan Given Year-wise & Date-to-Date Filter (Defaults to ALL initially) */}
      {mode === 'BAD_DEBT' && (
        <div className="glass-card p-3 rounded-2xl flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[11px] font-black text-purple-950 uppercase tracking-wider">Loan Given Year:</span>
            <button
              type="button"
              onClick={() => setSelectedYear('ALL')}
              className={`px-3 py-1 rounded-xl text-xs font-bold transition cursor-pointer ${
                selectedYear === 'ALL'
                  ? 'bg-purple-700 text-white shadow-xs'
                  : 'bg-white border border-purple-200 text-purple-900 hover:bg-purple-50'
              }`}
            >
              All Years
            </button>
            {((summary.availableYears as string[]) || []).map((yr: string) => (
              <button
                key={yr}
                type="button"
                onClick={() => setSelectedYear(yr)}
                className={`px-3 py-1 rounded-xl text-xs font-bold transition cursor-pointer ${
                  selectedYear === yr
                    ? 'bg-purple-700 text-white shadow-xs'
                    : 'bg-white border border-purple-200 text-purple-900 hover:bg-purple-50'
                }`}
              >
                {yr}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-[11px] font-bold text-stone-600 uppercase">Loan Given Range:</span>
            <input
              type="date"
              value={disbursedStartDate}
              onChange={(e) => setDisbursedStartDate(e.target.value)}
              className="px-2.5 py-1 bg-white border border-[#cde0d3] rounded-xl text-xs font-semibold text-stone-800"
              title="Loan Given From Date"
            />
            <span className="text-stone-400 font-bold">to</span>
            <input
              type="date"
              value={disbursedEndDate}
              onChange={(e) => setDisbursedEndDate(e.target.value)}
              className="px-2.5 py-1 bg-white border border-[#cde0d3] rounded-xl text-xs font-semibold text-stone-800"
              title="Loan Given To Date"
            />
            {(selectedYear !== 'ALL' || disbursedStartDate || disbursedEndDate) && (
              <button
                type="button"
                onClick={() => {
                  setSelectedYear('ALL');
                  setDisbursedStartDate('');
                  setDisbursedEndDate('');
                }}
                className="px-2.5 py-1 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 font-bold text-[11px] border border-rose-200 cursor-pointer"
              >
                Clear Filter
              </button>
            )}
          </div>
        </div>
      )}

      {/* KPI Summary Cards + Right Filter Controls Container */}
      <div className="flex flex-col xl:flex-row xl:items-stretch justify-between gap-3">
        {/* KPI Summary Cards with Frosted Glass Effect */}
        <div className="flex-1">
          {isLoading ? (
            <div className={`grid gap-3 h-full ${isLiveOdPage ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-2 lg:grid-cols-4'}`}>
              <GlassStatCardSkeleton count={isLiveOdPage ? 2 : 4} variant="metric" className="h-full" />
            </div>
          ) : (
            <div className={`grid gap-3 h-full ${isLiveOdPage ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-2 lg:grid-cols-4'}`}>
              <div className="glass-card p-4 rounded-2xl flex flex-col justify-center">
                <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Total Actual Pending</p>
                <p className="text-xl font-black text-rose-600 mt-1">₹{Number(summary.totalActualPending || 0).toLocaleString('en-IN')}</p>
                <p className="text-[10px] text-slate-400 mt-0.5">Calculated system outstanding</p>
              </div>
              {!isLiveOdPage && (
                <>
                  <div className="glass-card p-4 rounded-2xl flex flex-col justify-center">
                    <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Total Savings</p>
                    <p className="text-xl font-black text-emerald-600 mt-1">₹{Number(summary.totalSavings || 0).toLocaleString('en-IN')}</p>
                    <p className="text-[10px] text-slate-400 mt-0.5">Total customer loan savings</p>
                  </div>
                  <div className="glass-card p-4 rounded-2xl flex flex-col justify-center">
                    <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Net Balance Pending</p>
                    <p className="text-xl font-black text-amber-800 mt-1">₹{Number(summary.totalBalancePending || 0).toLocaleString('en-IN')}</p>
                    <p className="text-[10px] text-slate-400 mt-0.5">Actual minus savings</p>
                  </div>
                </>
              )}
              <div className="glass-card p-4 rounded-2xl flex flex-col justify-center">
                <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">
                  {meta.countTitle}
                </p>
                <p className={`text-xl font-black mt-1 ${statusFilter === 'BAD_DEBT' ? 'text-purple-700' : 'text-amber-600'}`}>
                  {statusFilter === 'BAD_DEBT'
                    ? (summary.totalBadDebtsCount || 0)
                    : statusFilter === 'LIVE_OD'
                    ? (summary.totalLiveOdCount ?? 0)
                    : (summary.totalClosedOdCount ?? 0)}
                </p>
                <p className="text-[10px] text-slate-400 mt-0.5">
                  {meta.countSubtitle}
                </p>
              </div>
            </div>
          )}
        </div>

        {isLoading ? (
          <div className="glass-skeleton p-3 rounded-2xl flex flex-col sm:flex-row xl:flex-col justify-center gap-2.5 shrink-0 xl:w-72">
            <div className="h-7 bg-stone-200/80 dark:bg-stone-800 rounded-xl" />
            <div className="h-7 bg-stone-200/80 dark:bg-stone-800 rounded-xl" />
          </div>
        ) : (
        <div className="glass-card p-3 rounded-2xl flex flex-col sm:flex-row xl:flex-col justify-center gap-2.5 shrink-0 xl:w-72">
          <ShowFilterBar
            staffList={(staffUsersData?.users || []).filter((u: any) => u.active !== false && u.status !== 'INACTIVE')}
            staffValue={staffFilter}
            onStaffChange={setStaffFilter}
            className="shrink-0"
          />

          {/* Search Bar */}
          <div className="relative w-full">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search customer, phone, group..."
              className="w-full pl-9 pr-3 py-1.5 bg-white border border-slate-300 rounded-xl text-xs font-medium focus:outline-none focus:border-emerald-600 shadow-xs"
            />
          </div>
        </div>
        )}
      </div>

      {/* Overdue Table */}
      <div className="glass-card rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[960px] text-left text-[11px]">
            <thead className="bg-[#edf5ef] text-[#164b29] font-bold uppercase tracking-wide border-b border-[#cde0d3]">
              <tr>
                <th className="pl-3 pr-2 py-2.5 cursor-pointer select-none" onClick={() => handleSort('customerName')}>
                  <div className="flex items-center gap-1">
                    <span>Customer</span>
                    {sortCol === 'customerName' ? (
                      sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="px-2 py-2.5 cursor-pointer select-none" onClick={() => handleSort('groupName')}>
                  <div className="flex items-center gap-1">
                    <span>Group / Route</span>
                    {sortCol === 'groupName' ? (
                      sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="px-2 py-2.5 cursor-pointer select-none" onClick={() => handleSort('customerPhone')}>
                  <div className="flex items-center gap-1">
                    <span>Phone Numbers</span>
                    {sortCol === 'customerPhone' ? (
                      sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="px-2 py-2.5 cursor-pointer select-none" onClick={() => handleSort('status')}>
                  <div className="flex items-center gap-1">
                    <span>Status</span>
                    {sortCol === 'status' ? (
                      sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="px-2 py-2.5 cursor-pointer select-none whitespace-nowrap" onClick={() => handleSort('overdueWeeks')}>
                  <div className="flex items-center gap-1">
                    <span>Period</span>
                    {sortCol === 'overdueWeeks' ? (
                      sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="px-2 py-2.5 cursor-pointer select-none whitespace-nowrap" onClick={() => handleSort('principal')}>
                  <div className="flex items-center gap-1">
                    <span>Principal &amp; Balance</span>
                    {sortCol === 'principal' ? (
                      sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="px-2 py-2.5 cursor-pointer select-none" onClick={() => handleSort('actualPending')}>
                  <div className="flex items-center gap-1">
                    <span>Actual Pending</span>
                    {sortCol === 'actualPending' ? (
                      sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                {!isLiveOdPage && (
                  <>
                    <th className="px-2 py-2.5 cursor-pointer select-none whitespace-nowrap" onClick={() => handleSort('totalSavings')}>
                      <div className="flex items-center gap-1">
                        <span>Total Savings</span>
                        {sortCol === 'totalSavings' ? (
                          sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                        ) : (
                          <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                        )}
                      </div>
                    </th>
                    <th className="px-2 py-2.5 cursor-pointer select-none" onClick={() => handleSort('balancePending')}>
                      <div className="flex items-center gap-1">
                        <span>Balance Pending</span>
                        {sortCol === 'balancePending' ? (
                          sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                        ) : (
                          <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                        )}
                      </div>
                    </th>
                  </>
                )}
                <th className="px-2 py-2.5 cursor-pointer select-none" onClick={() => handleSort('staffName')}>
                  <div className="flex items-center gap-1">
                    <span>Staff</span>
                    {sortCol === 'staffName' ? (
                      sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="px-2 py-2.5 cursor-pointer select-none" onClick={() => handleSort('remarks')}>
                  <div className="flex items-center gap-1">
                    <span>Remarks / Action</span>
                    {sortCol === 'remarks' ? (
                      sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="pl-2 pr-3 py-2.5 text-right">Update</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#dcebe0]">
              {isLoading ? (
                <GlassPendingTableSkeleton colSpan={isLiveOdPage ? 10 : 12} />
              ) : renderedFollowUps.length > 0 ? (
                renderedFollowUps.map((f: any) => (
                  <tr key={f._id} className="hover:bg-slate-50/80 transition">
                    <td className="pl-3 pr-2 py-2.5 font-semibold text-slate-900">
                      <div>{f.customerName}</div>
                      {f.loanNumber && (
                        <div className="text-[10px] font-mono font-bold text-slate-500 mt-0.5" title={f.loanNumber}>
                          {formatShortLoanNumber(f.loanNumber)}
                        </div>
                      )}
                      {f.disbursedDate && mode === 'BAD_DEBT' && (
                        <div className="text-[10px] font-semibold text-purple-800 mt-0.5">
                          Given: {new Date(f.disbursedDate).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })}
                        </div>
                      )}
                    </td>
                    <td className="px-2 py-2.5 text-slate-700 font-medium">
                      <span className="block leading-tight">{f.groupName}</span>
                      <span className="block text-[10px] text-slate-400 uppercase font-bold">{f.collectionDay}</span>
                    </td>
                    <td className="px-2 py-2.5 font-mono">
                      <div className="flex flex-col gap-1">
                        {f.customerPhone && f.customerPhone !== '-' && f.customerPhone !== 'No phone' ? (
                          <a
                            href={`tel:${f.customerPhone.replace(/[^0-9+]/g, '')}`}
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 font-bold rounded-md border border-emerald-200 text-[11px] transition cursor-pointer w-fit whitespace-nowrap"
                            title={`Click to call ${f.customerName} (${f.customerPhone})`}
                          >
                            <Phone className="w-2.5 h-2.5 text-emerald-600 shrink-0" />
                            <span>{f.customerPhone}</span>
                          </a>
                        ) : (
                          <span className="text-slate-400 italic text-[10px]">No phone</span>
                        )}
                        {(() => {
                          const rn = String(f.nomineeName || f.customerId?.nomineeName || '').trim();
                          const nomLabel = rn && rn !== '-' ? rn : 'N';
                          return f.nomineePhone && f.nomineePhone !== '-' ? (
                            <a
                              href={`tel:${f.nomineePhone.replace(/[^0-9+]/g, '')}`}
                              className="inline-flex items-center gap-1 px-1 py-0.5 hover:bg-emerald-50 text-slate-600 hover:text-emerald-700 rounded transition cursor-pointer text-[10px] w-fit whitespace-nowrap"
                              title={`Click to call ${nomLabel === 'N' ? 'nominee' : nomLabel} (${f.nomineePhone})`}
                            >
                              <span className="font-bold text-slate-500">{nomLabel}:</span>
                              <span>{f.nomineePhone}</span>
                            </a>
                          ) : (
                            <span className="text-[10px] text-slate-400">{nomLabel}: -</span>
                          );
                        })()}
                      </div>
                    </td>
                    <td className="px-2 py-2.5 whitespace-nowrap">
                      {f.status === 'BAD_DEBT' ? (
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-black bg-purple-100 text-purple-900 border border-purple-300">
                          BAD DEBTS
                        </span>
                      ) : f.status === 'CLOSED_OD' ? (
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-black bg-rose-100 text-rose-800 border border-rose-300" title="Last installment date crossed">
                          OVERDUE
                        </span>
                      ) : f.status === 'LIVE_OD' ? (
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-black bg-amber-100 text-amber-900 border border-amber-300" title="Last installment date not crossed">
                          PENDING
                        </span>
                      ) : f.status === 'PARTIAL' ? (
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300">
                          PARTIAL
                        </span>
                      ) : (
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-black bg-amber-100 text-amber-900 border border-amber-300" title="Last installment date not crossed">
                          PENDING
                        </span>
                      )}
                    </td>
                    <td className="px-2 py-2.5 font-mono font-bold whitespace-nowrap">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[11px] ${f.status === 'BAD_DEBT' ? 'bg-purple-50 text-purple-900' : 'bg-rose-100 text-rose-800'}`}
                        title={`${f.overdueWeeks || 0} ${isMonthlyLoan(f) ? 'Months' : 'Weeks'} Overdue`}
                      >
                        {f.overdueWeeks || 0} {isMonthlyLoan(f) ? 'M' : 'W'}
                      </span>
                    </td>
                    <td className="px-2 py-2.5 whitespace-nowrap">
                      <span className="font-mono font-bold text-slate-800 block text-xs">
                        Prin: ₹{Number(f.principal || 0).toLocaleString('en-IN')}
                      </span>
                      <span className="text-[11px] font-mono text-slate-600 block">
                        Bal: ₹{Number(f.outstandingTotal || 0).toLocaleString('en-IN')}
                      </span>
                    </td>
                    <td className="px-2 py-2.5 font-bold text-rose-600 text-xs whitespace-nowrap">₹{f.actualPending?.toLocaleString('en-IN')}</td>
                    {!isLiveOdPage && (
                      <>
                        <td className="px-2 py-2.5 font-semibold text-emerald-700 text-xs whitespace-nowrap">₹{(f.totalSavings || 0).toLocaleString('en-IN')}</td>
                        <td className="px-2 py-2.5 font-bold text-xs whitespace-nowrap">
                          {f.balancePending > 0 ? (
                            <span className="text-amber-900">₹{f.balancePending.toLocaleString('en-IN')}</span>
                          ) : (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                              ₹0 (Covered)
                            </span>
                          )}
                        </td>
                      </>
                    )}
                    <td className="px-2 py-2.5 text-slate-700 font-medium">{f.staffName || 'Staff'}</td>
                    <td className="px-2 py-2.5 text-slate-600 italic max-w-[160px] whitespace-normal break-words">{f.remarks || 'No notes'}</td>
                    <td className="pl-2 pr-3 py-2.5 text-right whitespace-nowrap">
                      {!(pageCanEdit && getPageCapabilities(user, meta.pageKey, extractBranchId(f.branchId) || selectedBranchId).canEdit) ? (
                        <span className="text-stone-400 font-mono text-[10px]">Read-Only</span>
                      ) : (
                        <button
                          onClick={() => handleOpenFollowUp(f)}
                          className="inline-flex items-center gap-1 px-2 py-1 bg-slate-100 hover:bg-slate-200 dark:bg-[#173122] dark:hover:bg-[#1f422e] text-slate-700 dark:text-stone-200 rounded-lg text-[11px] font-semibold transition cursor-pointer"
                        >
                          <MessageSquare className="w-3 h-3" />
                          <span>Action</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={isLiveOdPage ? 10 : 12} className="text-center py-10 text-slate-400">
                    No {meta.emptyLabel} collection accounts found
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer (matching Customers.tsx) */}
        <div className="px-4 py-3 bg-[#f2f8f4] border-t border-[#cde0d3] flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
          <div className="text-stone-600 font-medium">
            Showing{' '}
            <span className="font-bold text-stone-900">
              {totalCount === 0 ? 0 : startIndex + 1}
            </span>
            {' '}–{' '}
            <span className="font-bold text-stone-900">
              {endIndex}
            </span>
            {' '}of{' '}
            <span className="font-bold text-amber-900">{totalCount}</span> {meta.footerLabel}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setCurrentPage(1)}
              disabled={safePage <= 1}
              className="p-1.5 rounded-lg border border-[#cde0d3] bg-white text-stone-700 hover:bg-stone-50 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
              title="First Page"
            >
              <ChevronsLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setCurrentPage(p => Math.max(1, Math.min(totalPages, p) - 1))}
              disabled={safePage <= 1}
              className="p-1.5 rounded-lg border border-[#cde0d3] bg-white text-stone-700 hover:bg-stone-50 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
              title="Previous Page"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>

            <div className="px-3 py-1 bg-white border border-[#cde0d3] rounded-lg font-bold text-stone-900 text-xs">
              Page {safePage} of {Math.max(1, totalPages)}
            </div>

            <button
              type="button"
              onClick={() => setCurrentPage(p => Math.min(totalPages, Math.min(totalPages, p) + 1))}
              disabled={safePage >= totalPages}
              className="p-1.5 rounded-lg border border-[#cde0d3] bg-white text-stone-700 hover:bg-stone-50 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
              title="Next Page"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setCurrentPage(totalPages)}
              disabled={safePage >= totalPages}
              className="p-1.5 rounded-lg border border-[#cde0d3] bg-white text-stone-700 hover:bg-stone-50 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
              title="Last Page"
            >
              <ChevronsRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Log Action Modal */}
      {selectedFollowUp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 shadow-xl border border-slate-200">
            <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
              <MessageSquare className="w-5 h-5 text-amber-600" />
              <span>Record Follow-Up & Action</span>
            </h3>

            <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 text-xs space-y-1.5">
              <div className="flex justify-between items-center">
                <span>Customer: <strong className="text-slate-900">{selectedFollowUp.customerName}</strong></span>
                <span title={selectedFollowUp.loanNumber} className="font-mono text-[11px] text-slate-500">{formatShortLoanNumber(selectedFollowUp.loanNumber)}</span>
              </div>
              <div className="flex justify-between items-center">
                <span>Group: <strong className="text-slate-800">{selectedFollowUp.groupName}</strong> ({selectedFollowUp.collectionDay})</span>
                <span>Staff: <strong className="text-slate-700">{selectedFollowUp.staffName}</strong></span>
              </div>
              <div className={`grid gap-2 pt-1.5 border-t border-slate-200 font-bold ${isLiveOdPage ? 'grid-cols-1' : 'grid-cols-3'}`}>
                <div>
                  <span className="block text-[10px] text-slate-500 uppercase">Actual Pending</span>
                  <span className="text-rose-600 text-sm font-black">₹{(selectedFollowUp.actualPending || 0).toLocaleString('en-IN')}</span>
                </div>
                {!isLiveOdPage && (
                  <>
                    <div>
                      <span className="block text-[10px] text-slate-500 uppercase">Total Savings</span>
                      <span className="text-emerald-700 text-sm font-black">₹{(selectedFollowUp.totalSavings || 0).toLocaleString('en-IN')}</span>
                    </div>
                    <div>
                      <span className="block text-[10px] text-slate-500 uppercase">Balance Pending</span>
                      {selectedFollowUp.balancePending > 0 ? (
                        <span className="text-amber-900 text-sm font-black">₹{selectedFollowUp.balancePending.toLocaleString('en-IN')}</span>
                      ) : (
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                          ₹0 (Covered)
                        </span>
                      )}
                    </div>
                  </>
                )}
              </div>
              {(() => {
                const lp = formatLastPaidInfo(selectedFollowUp.lastPaidDate);
                const nextActDisplay = nextDate
                  ? `${nextDate.split('-').reverse().join('-')}${nextTime ? ` ${format24To12Ist(nextTime)}` : ''}`
                  : '';
                return (
                  <div className="pt-1.5 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
                    <div className="text-[11px]">
                      <span className="text-slate-500 font-semibold">Last Paid Date: </span>
                      {lp ? (
                        <strong className="text-emerald-800">
                          {lp.formatted} ({lp.diffDays === 0 ? 'Today' : `${lp.diffDays}d ago`})
                          {selectedFollowUp.lastPaidAmount ? ` • ₹${Number(selectedFollowUp.lastPaidAmount).toLocaleString('en-IN')}` : ''}
                        </strong>
                      ) : (
                        <strong className="text-slate-500">No payment recorded</strong>
                      )}
                    </div>
                    <CustomerContactActions
                      phone={selectedFollowUp.customerPhone}
                      branchId={selectedFollowUp.branchId}
                      kind={mode === 'BAD_DEBT' ? 'BAD_DEBT' : mode === 'CLOSED_OD' ? 'OVERDUE' : 'PENDING'}
                      compact
                      payload={{
                        customerName: selectedFollowUp.customerName,
                        loanNumber: selectedFollowUp.loanNumber,
                        groupName: selectedFollowUp.groupName,
                        amount: selectedFollowUp.actualPending || 0,
                        balanceRemaining: selectedFollowUp.loanBalance ?? selectedFollowUp.balancePending ?? selectedFollowUp.actualPending ?? 0,
                        savingsAmount: selectedFollowUp.totalSavings || 0,
                        lastPaidDate: lp ? lp.formatted : undefined,
                        statusLabel: meta.title,
                        nextActionText: nextActDisplay || undefined,
                        overdueWeeks: selectedFollowUp.overdueWeeks
                      }}
                    />
                  </div>
                );
              })()}
            </div>

            {followUpError && (
              <div className="p-2.5 bg-rose-50 border border-rose-200 rounded-lg text-rose-800 text-xs font-semibold">
                {followUpError}
              </div>
            )}

            <form onSubmit={handleFollowUpSubmit} className="space-y-3.5 text-xs">
              {/* Next Action Date & Time (Optional) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Next Action Date</label>
                  <DateInputWithArrows
                    value={nextDate}
                    onChange={handleNextDateChange}
                    className="w-full"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Time (Optional)</label>
                  <input
                    type="time"
                    value={nextTime}
                    onChange={(e) => handleNextTimeChange(e.target.value)}
                    disabled={!nextDate}
                    className="w-full px-2.5 py-2 bg-white border border-slate-300 rounded-lg font-bold text-slate-800 focus:outline-none focus:border-emerald-600 disabled:bg-slate-100 disabled:text-slate-400"
                    title={nextDate ? 'Optional time in IST for reminder' : 'Select Next Action Date first'}
                  />
                </div>
              </div>

              {/* Status on Next Line */}
              <div>
                <label className="block font-bold text-slate-700 mb-1">Status</label>
                <select
                  value={actionStatus}
                  onChange={(e) => setActionStatus(e.target.value as any)}
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg font-bold focus:outline-none focus:border-emerald-600"
                >
                    {mode === 'LIVE_OD' && (
                      <>
                        <option value="LIVE_OD">PENDING</option>
                        <option value="BAD_DEBT">BAD DEBTS</option>
                      </>
                    )}
                    {mode === 'CLOSED_OD' && (
                      <>
                        <option value="CLOSED_OD">OVERDUE</option>
                        <option value="BAD_DEBT">BAD DEBTS</option>
                      </>
                    )}
                    {mode === 'BAD_DEBT' && (
                      <>
                        <option value="BAD_DEBT">BAD DEBTS</option>
                        <option value="OVERDUE">Restore to Overdue / Pending</option>
                      </>
                    )}
                  </select>
              </div>

              {actionStatus === 'BAD_DEBT' && (
                <div className="p-2.5 bg-purple-50 border border-purple-200 rounded-lg text-purple-900 text-[11px] font-medium leading-relaxed">
                  ⚠️ <strong>Move to Bad Debts</strong>: This customer's loan and all remaining installments will be classified as Bad Debts. They will remain visible at the end of the daily collection route for recovery.
                </div>
              )}

              {/* Follow-Up Remarks */}
              <div>
                <label className="block font-bold text-slate-700 mb-1">Follow-Up Remarks *</label>
                <textarea
                  rows={3}
                  required
                  value={remarks}
                  onChange={(e) => setRemarks(e.target.value)}
                  placeholder="e.g. Visited customer, promised payment on next route..."
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg font-medium focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setSelectedFollowUp(null)}
                  className="px-4 py-2 border border-slate-200 rounded-lg font-semibold text-slate-600 hover:bg-slate-50 transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={followUpMutation.isPending}
                  className="px-4 py-2 bg-gradient-to-r from-[#1f6337] to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white rounded-lg font-bold shadow-xs transition cursor-pointer disabled:opacity-50"
                >
                  {followUpMutation.isPending ? 'Saving...' : 'Save Follow-Up'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export const Pending: React.FC = () => <PendingView mode="LIVE_OD" />;
export const OverduePage: React.FC = () => <PendingView mode="CLOSED_OD" />;
export const BadDebtsPage: React.FC = () => <PendingView mode="BAD_DEBT" />;

