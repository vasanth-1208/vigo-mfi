import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useSearchParams, useParams, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { 
  Download, 
  Calendar, 
  AlertTriangle, 
  BookOpen, 
  TrendingUp, 
  Building2, 
  CalendarDays, 
  Coins, 
  FolderTree, 
  Phone, 
  Check,
  Wallet,
  Receipt,
  Search,
  ArrowUpDown,
  ArrowUp,
  ArrowDown
} from 'lucide-react';
import { api, API_BASE } from '../services/api';
import { authStorage } from '../utils/authStorage';
import { useBranch } from '../context/appContexts';
import { useScopedState } from '../hooks/useScopedState';
import { GlassStatCardSkeleton } from '../components/GlassStatCardSkeleton';
import { GlassTableSkeleton } from '../components/GlassTableSkeleton';
import { getFirstOfMonthLocalDateString, getLocalDateString } from '../utils/dateUtils';
import { formatLoanStatusLabel } from '../utils/loanStatusLabel';
import {
  ReportOperationalStrip,
  CollectionsDetailTable,
  PendingCollectionsDetailTable,
  DisbursementsDetailTable,
  ExpensesDetailTable,
  WeeklyGroupsRegisterTable
} from '../components/ReportDetailTables';
import { SortableTh } from '../components/SortableTh';
import { sortRowsByKey, SortDirection, SortState } from '../utils/tableSort';
import { isMonthlyLoan } from '../utils/scheduleLabel';
import { ShowFilterBar } from '../components/ShowFilterBar';
import { DateInputWithArrows } from '../components/DateInputWithArrows';
import { formatShortGroupCode, matchesGroupCodeSearch, matchesLoanNumberSearch } from '../utils/loanNumber';
import { uiAlert } from '../utils/uiConfirm';

type ReportTab = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'PENDING_EMI' | 'PROFIT_LOSS';

const pathToTab: Record<string, ReportTab> = {
  'daily': 'DAILY',
  'weekly': 'WEEKLY',
  'monthly': 'MONTHLY',
  'pending-emi': 'PENDING_EMI',
  'pending': 'PENDING_EMI',
  'profit-loss': 'PROFIT_LOSS',
  'pl': 'PROFIT_LOSS'
};

const tabToPath: Record<ReportTab, string> = {
  'DAILY': '/reports/daily',
  'WEEKLY': '/reports/weekly',
  'MONTHLY': '/reports/monthly',
  'PENDING_EMI': '/reports/pending-emi',
  'PROFIT_LOSS': '/reports/profit-loss'
};

interface DateRangeConfirmBarProps {
  startDate: string;
  endDate: string;
  fromLabel?: string;
  toLabel?: string;
  onApply: (from: string, to: string) => void;
}

const isIsoDateValid = (val: string) => /^\d{4}-\d{2}-\d{2}$/.test(val);

const formatSignedInr = (val: number | undefined | null) => {
  const num = Math.round(val || 0);
  return `${num < 0 ? '-' : ''}₹${Math.abs(num).toLocaleString('en-IN')}`;
};

const DateRangeConfirmBar: React.FC<DateRangeConfirmBarProps> = ({
  startDate,
  endDate,
  fromLabel = 'From Date:',
  toLabel = 'To Date:',
  onApply
}) => {
  const dateRangeScope = `${startDate}|${endDate}`;
  const [draftStart, setDraftStart] = useScopedState(startDate, dateRangeScope);
  const [draftEnd, setDraftEnd] = useScopedState(endDate, dateRangeScope);

  const isDirty = draftStart !== startDate || draftEnd !== endDate;
  const isValid = isIsoDateValid(draftStart) && isIsoDateValid(draftEnd) && draftStart <= draftEnd;

  const commitIfValid = () => {
    if (isDirty && isValid) {
      onApply(draftStart, draftEnd);
    }
  };

  return (
    <div
      className="flex items-center gap-2 flex-wrap"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) {
          commitIfValid();
        }
      }}
    >
      <span className="text-xs font-bold text-stone-700">{fromLabel}</span>
      <DateInputWithArrows
        value={draftStart}
        onChange={setDraftStart}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commitIfValid(); } }}
      />
      <span className="text-xs font-bold text-stone-700">{toLabel}</span>
      <DateInputWithArrows
        value={draftEnd}
        onChange={setDraftEnd}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commitIfValid(); } }}
      />
      {isDirty && (
        <button
          type="button"
          onClick={commitIfValid}
          disabled={!isValid}
          title={isValid ? 'Apply date range' : 'Select valid From & To dates (From ≤ To)'}
          aria-label="Apply date range"
          className={`inline-flex items-center justify-center w-8 h-8 rounded-xl border transition shadow-xs ${
            isValid
              ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-700 cursor-pointer'
              : 'bg-stone-200 text-stone-400 border-stone-300 cursor-not-allowed'
          }`}
        >
          <Check className="w-4 h-4 stroke-[2.5]" />
        </button>
      )}
    </div>
  );
};

const ReportModeToggle: React.FC<{
  mode: 'LIVE' | 'OVERDUE' | 'ALL';
  onChange: (mode: 'LIVE' | 'OVERDUE' | 'ALL') => void;
}> = ({ mode, onChange }) => (
  <div
    className="flex items-center bg-[#dcebe0] p-1 rounded-xl border border-[#cde0d3]"
    title="Filter expected due & shortfall by collection scope"
  >
    {(['LIVE', 'OVERDUE', 'ALL'] as const).map((m) => (
      <button
        key={m}
        type="button"
        onClick={() => onChange(m)}
        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
          mode === m
            ? 'bg-[#1f6337] text-white shadow-xs'
            : 'text-stone-700 hover:text-stone-900'
        }`}
      >
        {m === 'LIVE' ? 'Live' : m === 'OVERDUE' ? 'Overdue' : 'All'}
      </button>
    ))}
  </div>
);

export const Reports: React.FC = () => {
  const { selectedBranchId, selectedBranch } = useBranch();
  const { subtab } = useParams<{ subtab?: string }>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const urlDate = searchParams.get('date');
  const urlTab = searchParams.get('tab');
  const urlFocus = searchParams.get('focus');
  const urlStaffId = searchParams.get('staffId');
  const urlMode = searchParams.get('mode');
  const collectionsTableRef = useRef<HTMLDivElement | null>(null);
  const pendingTableRef = useRef<HTMLDivElement | null>(null);
  const initialDailyMode: 'LIVE' | 'OVERDUE' | 'ALL' =
    urlMode === 'OVERDUE' || urlMode === 'ALL' ? urlMode : 'LIVE';
  const validTabs: ReportTab[] = useMemo(() => ['DAILY', 'WEEKLY', 'MONTHLY', 'PENDING_EMI', 'PROFIT_LOSS'], []);

  const activeTab: ReportTab =
    subtab && pathToTab[subtab.toLowerCase()]
      ? pathToTab[subtab.toLowerCase()]
      : urlTab && validTabs.includes(urlTab as ReportTab)
        ? (urlTab as ReportTab)
        : 'DAILY';

  // Filters synced lazily when URL params change while keeping local interactive edits intact
  const [dailyModeState, setDailyModeState] = useState<{ syncedUrl: string | null; value: 'LIVE' | 'OVERDUE' | 'ALL' }>({
    syncedUrl: urlMode,
    value: initialDailyMode
  });
  const dailyPendingMode: 'LIVE' | 'OVERDUE' | 'ALL' =
    (urlMode === 'LIVE' || urlMode === 'OVERDUE' || urlMode === 'ALL') && dailyModeState.syncedUrl !== urlMode
      ? urlMode
      : dailyModeState.value;
  const setDailyPendingMode = (nextMode: 'LIVE' | 'OVERDUE' | 'ALL') =>
    setDailyModeState({ syncedUrl: urlMode, value: nextMode });

  const [selectedDateState, setSelectedDateState] = useState<{ syncedUrl: string | null; value: string }>(() => ({
    syncedUrl: urlDate,
    value: urlDate || getLocalDateString()
  }));
  const selectedDate =
    urlDate && selectedDateState.syncedUrl !== urlDate ? urlDate : selectedDateState.value;
  const setSelectedDate = (nextDate: string) =>
    setSelectedDateState({ syncedUrl: urlDate, value: nextDate });

  const [staffFilterState, setStaffFilterState] = useState<{ syncedUrl: string | null; value: string }>({
    syncedUrl: urlStaffId,
    value: urlStaffId || 'ALL'
  });
  const reportStaffFilter =
    urlStaffId && staffFilterState.syncedUrl !== urlStaffId ? urlStaffId : staffFilterState.value;
  const setReportStaffFilter = (nextStaff: string) =>
    setStaffFilterState({ syncedUrl: urlStaffId, value: nextStaff });

  const { data: staffUsersData } = useQuery({
    queryKey: ['staffUsersList', selectedBranchId],
    queryFn: () => api.getUsers({ role: 'COLLECTION_STAFF', branchId: selectedBranchId }),
    staleTime: 5 * 60 * 1000
  });

  useEffect(() => {
    if (!subtab) {
      navigate('/reports/daily', { replace: true });
    }
  }, [subtab, navigate]);

  const handleTabChange = (tab: ReportTab) => {
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('tab');
    if (tab !== 'DAILY') {
      nextParams.delete('date');
    }
    const searchStr = nextParams.toString();
    navigate(`${tabToPath[tab]}${searchStr ? `?${searchStr}` : ''}`);
  };
  const [isDateRangeMode, setIsDateRangeMode] = useState<boolean>(false);
  const [startDate, setStartDate] = useState<string>(() => getFirstOfMonthLocalDateString());
  const [endDate, setEndDate] = useState<string>(() => getLocalDateString());
  const [selectedMonth, setSelectedMonth] = useState<number>(() => new Date().getMonth() + 1);
  const [selectedYear, setSelectedYear] = useState<number>(() => new Date().getFullYear());
  const [baseYear] = useState<number>(() => new Date().getFullYear());
  const [weeklyMode, setWeeklyMode] = useState<'LIVE' | 'OVERDUE' | 'ALL'>('LIVE');
  const [monthlyMode, setMonthlyMode] = useState<'LIVE' | 'OVERDUE' | 'ALL'>('LIVE');
  const [pendingDayFilter, setPendingDayFilter] = useState<string>('ALL');
  const [pendingStatusFilter, setPendingStatusFilter] = useState<'ALL' | 'LIVE_OD' | 'CLOSED_OD' | 'BAD_DEBT'>('ALL');
  const [pendingIsRangeMode, setPendingIsRangeMode] = useState<boolean>(false);
  const [pendingStartDate, setPendingStartDate] = useState<string>(() => getFirstOfMonthLocalDateString());
  const [pendingEndDate, setPendingEndDate] = useState<string>(() => getLocalDateString());

  // Profit & Loss Date Range State (nothing selected or fetched until user explicitly chooses)
  const [plScopeMode, setPlScopeMode] = useState<'NONE' | 'ALL_TIME' | 'RANGE'>('NONE');
  const [plStartDate, setPlStartDate] = useState<string>('');
  const [plEndDate, setPlEndDate] = useState<string>('');
  const plIsRangeMode = plScopeMode === 'RANGE';
  const plQueryReady =
    activeTab === 'PROFIT_LOSS' &&
    (plScopeMode === 'ALL_TIME' || (plScopeMode === 'RANGE' && Boolean(plStartDate && plEndDate)));

  // Profit & Loss Interactive Views & Filters
  const [plViewMode, setPlViewMode] = useState<'REGISTER' | 'EXPENSES' | 'STATEMENT'>('REGISTER');
  const [plSearch, setPlSearch] = useState<string>('');
  const [plDayFilter, setPlDayFilter] = useState<string>('ALL');
  const [plExpenseSearch, setPlExpenseSearch] = useState<string>('');
  const [plExpenseCategory, setPlExpenseCategory] = useState<string>('ALL');
  const [plWeekRange, setPlWeekRange] = useState<string>('1-15');

  // Shared Report Table Sorting State (Weekly, Monthly, Pending EMI, P&L Expenses)
  const [reportSorts, setReportSorts] = useState<Record<string, SortState | null>>({});
  const toggleReportSort = (tableKey: string, colKey: string, defaultDir: SortDirection = 'asc') => {
    setReportSorts((prev) => {
      const cur = prev[tableKey];
      return {
        ...prev,
        [tableKey]: cur && cur.key === colKey
          ? { key: colKey, dir: cur.dir === 'asc' ? 'desc' : 'asc' }
          : { key: colKey, dir: defaultDir }
      };
    });
  };

  // Profit & Loss Sorting & Pagination State
  const [pnlSortCol, setPnlSortCol] = useState<string>('sNo');
  const [pnlSortDir, setPnlSortDir] = useState<'asc' | 'desc'>('asc');
  const [pnlPage, setPnlPage] = useState<number>(1);
  const [pnlPageSize, setPnlPageSize] = useState<number | 'ALL'>(100);

  const handlePnlSort = (col: string, defaultDir: 'asc' | 'desc' = 'asc') => {
    if (pnlSortCol === col) {
      setPnlSortDir(prev => prev === 'asc' ? 'desc' : 'asc');
    } else {
      setPnlSortCol(col);
      setPnlSortDir(defaultDir);
    }
    setPnlPage(1);
  };

  const [exportLoading, setExportLoading] = useState<string | null>(null);

  // Authenticated Excel Download Helper (Fixes 401 token required error and supports Date Range)
  const handleExport = async (endpoint: string, params: Record<string, any> = {}, defaultName = 'report') => {
    try {
      setExportLoading(endpoint);
      const token = authStorage.getToken();
      const searchParams = new URLSearchParams();
      if (token) searchParams.append('token', token);
      if (selectedBranchId) searchParams.append('branchId', selectedBranchId);

      const staffParam = reportStaffFilter !== 'ALL' ? reportStaffFilter : undefined;
      const mergedParams: Record<string, any> = {
        ...(staffParam ? { staffId: staffParam } : {}),
        ...params
      };
      for (const [k, v] of Object.entries(mergedParams)) {
        if (v !== undefined && v !== null && v !== '') {
          searchParams.append(k, String(v));
        }
      }

      const headers: Record<string, string> = {
        'X-Branch-Id': selectedBranchId || 'ALL'
      };
      if (token) headers.Authorization = `Bearer ${token}`;

      const res = await fetch(`${API_BASE}/reports/${endpoint}?${searchParams.toString()}`, {
        headers
      });

      if (!res.ok) {
        const errorJson = await res.json().catch(() => ({}));
        throw new Error(errorJson.message || `Download failed with status ${res.status}`);
      }

      const blob = await res.blob();
      const disposition = res.headers.get('content-disposition');
      let filename = `${defaultName}_${getLocalDateString()}.xlsx`;
      if (disposition && disposition.includes('filename=')) {
        const match = disposition.match(/filename="?([^";]+)"?/);
        if (match && match[1]) filename = match[1];
      }

      const blobUrl = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(blobUrl);
    } catch (err: any) {
      uiAlert(`Excel Export Failed: ${err.message || 'Please check your connection and try again.'}`);
    } finally {
      setExportLoading(null);
    }
  };

  const staffParam = reportStaffFilter !== 'ALL' ? reportStaffFilter : undefined;

  // Queries for each report type
  const { data: dailyData, isLoading: isDailyLoading } = useQuery({
    queryKey: ['reportDaily', selectedBranchId, isDateRangeMode ? `${startDate}_${endDate}` : selectedDate, reportStaffFilter, dailyPendingMode],
    queryFn: () => isDateRangeMode
      ? api.getDailyReport({ branchId: selectedBranchId, startDate, endDate, staffId: staffParam, mode: dailyPendingMode })
      : api.getDailyReport({ branchId: selectedBranchId, date: selectedDate, staffId: staffParam, mode: dailyPendingMode }),
    enabled: activeTab === 'DAILY',
    staleTime: 5 * 60 * 1000
  });

  useEffect(() => {
    if (activeTab !== 'DAILY' || isDailyLoading || !urlFocus) return;
    const targetRef = urlFocus === 'pending' ? pendingTableRef.current : urlFocus === 'collections' ? collectionsTableRef.current : null;
    if (targetRef) {
      const timer = window.setTimeout(() => {
        targetRef.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 120);
      return () => window.clearTimeout(timer);
    }
  }, [activeTab, isDailyLoading, urlFocus, dailyData]);

  const { data: weeklyData, isLoading: isWeeklyLoading } = useQuery({
    queryKey: ['reportWeekly', selectedBranchId, reportStaffFilter, weeklyMode],
    queryFn: () => api.getWeeklyReport({ branchId: selectedBranchId, staffId: staffParam, mode: weeklyMode }),
    enabled: activeTab === 'WEEKLY',
    staleTime: 5 * 60 * 1000
  });

  const { data: monthlyData, isLoading: isMonthlyLoading } = useQuery({
    queryKey: ['reportMonthly', selectedBranchId, selectedYear, selectedMonth, reportStaffFilter, monthlyMode],
    queryFn: () => api.getMonthlyReport({ branchId: selectedBranchId, year: selectedYear, month: selectedMonth, staffId: staffParam, mode: monthlyMode }),
    enabled: activeTab === 'MONTHLY',
    staleTime: 5 * 60 * 1000
  });

  const { data: pendingData, isLoading: isPendingLoading } = useQuery({
    queryKey: ['reportPendingEmi', selectedBranchId, pendingDayFilter, pendingStatusFilter, pendingIsRangeMode ? `${pendingStartDate}_${pendingEndDate}` : 'all', reportStaffFilter],
    queryFn: () => api.getPendingEmiReport({
      branchId: selectedBranchId,
      collectionDay: pendingDayFilter !== 'ALL' ? pendingDayFilter : undefined,
      status: pendingStatusFilter !== 'ALL' ? pendingStatusFilter : undefined,
      startDate: pendingIsRangeMode ? pendingStartDate : undefined,
      endDate: pendingIsRangeMode ? pendingEndDate : undefined,
      staffId: staffParam
    }),
    enabled: activeTab === 'PENDING_EMI',
    staleTime: 5 * 60 * 1000
  });

  const { data: plData, isLoading: isPlLoading } = useQuery({
    queryKey: ['reportProfitLoss', selectedBranchId, plScopeMode, plIsRangeMode ? `${plStartDate}_${plEndDate}` : 'all_time', reportStaffFilter],
    queryFn: () => api.getProfitLossReport({
      branchId: selectedBranchId,
      startDate: plIsRangeMode ? plStartDate : undefined,
      endDate: plIsRangeMode ? plEndDate : undefined,
      staffId: staffParam
    }),
    enabled: plQueryReady,
    staleTime: 5 * 60 * 1000
  });

  const months = [
    { value: 1, label: 'January' },
    { value: 2, label: 'February' },
    { value: 3, label: 'March' },
    { value: 4, label: 'April' },
    { value: 5, label: 'May' },
    { value: 6, label: 'June' },
    { value: 7, label: 'July' },
    { value: 8, label: 'August' },
    { value: 9, label: 'September' },
    { value: 10, label: 'October' },
    { value: 11, label: 'November' },
    { value: 12, label: 'December' }
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-black text-stone-900 tracking-tight">Financial & Operational Reports</h2>
          <p className="text-xs text-stone-500 font-medium mt-0.5">
            Audit-ready statements, daily route sheets, weekly performance, monthly ledgers, pending EMI follow-ups, profit & loss, and branch statistics
          </p>
        </div>

        {/* Global Branch Scope Badge */}
        <div className="flex items-center gap-2 bg-[#edf5ef] border border-[#cde0d3] rounded-2xl px-4 py-2 text-xs font-semibold">
          <Building2 className="w-4 h-4 text-amber-700" />
          <span className="text-stone-500 font-bold uppercase text-[10px]">Report Scope:</span>
          <strong className="text-stone-900 font-black">{selectedBranch?.name || 'All Branches (Consolidated)'}</strong>
        </div>
      </div>

      {/* Primary Report Navigation Tabs */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1 border-b border-[#cde0d3]">
        <button
          onClick={() => handleTabChange('DAILY')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition whitespace-nowrap cursor-pointer ${
            activeTab === 'DAILY'
              ? 'bg-[#1f6337] text-white border border-emerald-800/60 shadow-xs'
              : 'bg-white border border-[#cde0d3] text-stone-600 hover:bg-[#edf5ef]'
          }`}
        >
          <Calendar className="w-4 h-4 text-amber-500" />
          <span>Daily & Date Range Reports</span>
        </button>

        <button
          onClick={() => handleTabChange('WEEKLY')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition whitespace-nowrap cursor-pointer ${
            activeTab === 'WEEKLY'
              ? 'bg-[#1f6337] text-white border border-emerald-800/60 shadow-xs'
              : 'bg-white border border-[#cde0d3] text-stone-600 hover:bg-[#edf5ef]'
          }`}
        >
          <FolderTree className="w-4 h-4 text-amber-500" />
          <span>Weekly Reports</span>
        </button>

        <button
          onClick={() => handleTabChange('MONTHLY')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition whitespace-nowrap cursor-pointer ${
            activeTab === 'MONTHLY'
              ? 'bg-[#1f6337] text-white border border-emerald-800/60 shadow-xs'
              : 'bg-white border border-[#cde0d3] text-stone-600 hover:bg-[#edf5ef]'
          }`}
        >
          <CalendarDays className="w-4 h-4 text-amber-500" />
          <span>Monthly Reports</span>
        </button>

        <button
          onClick={() => handleTabChange('PENDING_EMI')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition whitespace-nowrap cursor-pointer ${
            activeTab === 'PENDING_EMI'
              ? 'bg-[#1f6337] text-white border border-emerald-800/60 shadow-xs'
              : 'bg-white border border-[#cde0d3] text-stone-600 hover:bg-[#edf5ef]'
          }`}
        >
          <AlertTriangle className="w-4 h-4 text-amber-500" />
          <span>Pending EMI Reports</span>
        </button>

        <button
          onClick={() => handleTabChange('PROFIT_LOSS')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition whitespace-nowrap cursor-pointer ${
            activeTab === 'PROFIT_LOSS'
              ? 'bg-[#1f6337] text-white border border-emerald-800/60 shadow-xs'
              : 'bg-white border border-[#cde0d3] text-stone-600 hover:bg-[#edf5ef]'
          }`}
        >
          <TrendingUp className="w-4 h-4 text-amber-500" />
          <span>Profit & Loss</span>
        </button>
      </div>

      {/* ======================================================== */}
      {/* 1. DAILY & DATE RANGE REPORTS TAB */}
      {/* ======================================================== */}
      {activeTab === 'DAILY' && (
        <div className="space-y-6">
          {/* Controls Bar: Show Filters + Single Date vs Date Range + Export */}
          <div className="flex flex-wrap items-center justify-between gap-3 glass-card p-3.5 rounded-2xl">
            <div className="flex flex-wrap items-center gap-3">
              <ShowFilterBar
                staffList={staffUsersData?.users || []}
                staffValue={reportStaffFilter}
                onStaffChange={(val) => { setReportStaffFilter(val); setPnlPage(1); }}
              />

              {/* Range Toggle */}
              <div className="flex items-center bg-[#dcebe0] p-1 rounded-xl border border-[#cde0d3]">
                <button
                  type="button"
                  onClick={() => setIsDateRangeMode(false)}
                  className={`px-3 py-1 rounded-lg text-xs font-bold transition cursor-pointer ${
                    !isDateRangeMode
                      ? 'bg-[#1f6337] text-white shadow-xs'
                      : 'text-stone-700 hover:text-stone-900'
                  }`}
                >
                  Single Date
                </button>
                <button
                  type="button"
                  onClick={() => setIsDateRangeMode(true)}
                  className={`px-3 py-1 rounded-lg text-xs font-bold transition cursor-pointer ${
                    isDateRangeMode
                      ? 'bg-[#1f6337] text-white shadow-xs'
                      : 'text-stone-700 hover:text-stone-900'
                  }`}
                >
                  Date-to-Date Range
                </button>
              </div>

              {!isDateRangeMode ? (
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-stone-700">Select Date:</span>
                  <DateInputWithArrows
                    value={selectedDate}
                    onChange={setSelectedDate}
                  />
                </div>
              ) : (
                <DateRangeConfirmBar
                  startDate={startDate}
                  endDate={endDate}
                  onApply={(from, to) => {
                    setStartDate(from);
                    setEndDate(to);
                  }}
                />
              )}

              <ReportModeToggle mode={dailyPendingMode} onChange={setDailyPendingMode} />
            </div>

            <button
              onClick={() => isDateRangeMode
                ? handleExport('daily/export', { startDate, endDate, mode: dailyPendingMode }, `report_${startDate}_to_${endDate}`)
                : handleExport('daily/export', { date: selectedDate, mode: dailyPendingMode }, `daily_report_${selectedDate}`)
              }
              disabled={!!exportLoading}
              className="inline-flex items-center gap-2 px-3.5 py-2 bg-gradient-to-r from-emerald-800 to-stone-900 text-emerald-200 hover:text-white border border-emerald-700/60 rounded-xl text-xs font-bold shadow-md shadow-stone-900/20 hover:from-emerald-700 hover:to-stone-800 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Download className="w-3.5 h-3.5 text-emerald-400" />
              <span>
                {exportLoading === 'daily/export'
                  ? 'Exporting...'
                  : isDateRangeMode
                    ? 'Export Date Range Report'
                    : 'Export Daily Report'}
              </span>
            </button>
          </div>

          {/* 10 Canonical Summary KPI Cards */}
          <div className="space-y-3">
            {isDailyLoading ? (
              <>
                <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                  <GlassStatCardSkeleton count={5} variant="compact" />
                </div>
                <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                  <GlassStatCardSkeleton count={5} variant="compact" />
                </div>
              </>
            ) : (
              <>
                {/* Row 1: Route Dues, Collections & Total Cash Inflows */}
                <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                  <div className="glass-card p-3.5 rounded-2xl">
                    <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Expected Due</p>
                    <p className="text-xl font-black text-[#164b29] mt-1">
                      ₹{(dailyData?.summary?.expectedDue || 0).toLocaleString('en-IN')}
                    </p>
                    <span className="text-[10px] text-stone-500 font-medium block mt-0.5">
                      Route scheduled target
                    </span>
                  </div>

                  <div className="glass-card p-3.5 rounded-2xl">
                    <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Collected Amount</p>
                    <p className="text-xl font-black text-emerald-700 mt-1">
                      ₹{(dailyData?.summary?.collectedAmount ?? 0).toLocaleString('en-IN')}
                    </p>
                    <span className="text-[10px] text-emerald-800 font-semibold block mt-0.5">
                      {(dailyData?.summary?.offRouteCollected || 0) > 0
                        ? `₹${(dailyData?.summary?.routeCollected || 0).toLocaleString('en-IN')} route + ₹${(dailyData?.summary?.offRouteCollected || 0).toLocaleString('en-IN')} recovery • ${dailyData?.payments?.length || 0} Receipts`
                        : `Repayments on route • ${dailyData?.payments?.length || 0} Receipts`}
                    </span>
                  </div>

                  <div className="glass-card p-3.5 rounded-2xl">
                    <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Shortfall</p>
                    <p className="text-xl font-black text-rose-600 mt-1">
                      ₹{(dailyData?.summary?.shortfall ?? 0).toLocaleString('en-IN')}
                    </p>
                    <span className="text-[10px] text-stone-500 font-medium block mt-0.5">
                      {isDateRangeMode ? 'Unpaid due balance in range' : 'Route uncollected target'}
                    </span>
                  </div>

                  <div className="glass-card p-3.5 rounded-2xl">
                    <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Document Charges</p>
                    <p className="text-xl font-black text-amber-900 mt-1">
                      ₹{(dailyData?.summary?.docCharges || 0).toLocaleString('en-IN')}
                    </p>
                    <span className="text-[10px] text-amber-800 font-medium block mt-0.5">
                      Collected upfront on loans given
                    </span>
                  </div>

                  <div className="glass-card p-3.5 rounded-2xl border-emerald-400/50 dark:border-emerald-700/50">
                    <p className="text-[10px] font-bold text-emerald-900 uppercase tracking-wider">Total Collected</p>
                    <p className="text-xl font-black text-emerald-800 mt-1">
                      ₹{(dailyData?.summary?.totalCollected || 0).toLocaleString('en-IN')}
                    </p>
                    <span className="text-[10px] text-emerald-700 font-bold block mt-0.5">
                      Repayments + Upfront Doc Charges
                    </span>
                  </div>
                </div>

                {/* Row 2: Loans Disbursed, Interest Given & Collections Component Breakdown */}
                <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                  <div className="glass-card p-3.5 rounded-2xl">
                    <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Total Loan Given</p>
                    <p className="text-xl font-black text-stone-900 mt-1">
                      ₹{(dailyData?.summary?.totalLoanGiven ?? dailyData?.summary?.totalDisbursed ?? 0).toLocaleString('en-IN')}
                    </p>
                    <span className="text-[10px] font-black text-amber-800 bg-amber-100/70 px-1.5 py-0.5 rounded border border-amber-300/60 inline-block mt-0.5">
                      {dailyData?.summary?.disbursementCount || 0} Loans Given
                    </span>
                  </div>

                  <div className="glass-card p-3.5 rounded-2xl">
                    <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Contractual Interest</p>
                    <p className="text-xl font-black text-amber-900 mt-1">
                      ₹{(dailyData?.summary?.interestGiven || 0).toLocaleString('en-IN')}
                    </p>
                    <span className="text-[10px] text-stone-500 font-medium block mt-0.5">
                      Contractual interest to collect on loans given
                    </span>
                  </div>

                  <div className="glass-card p-3.5 rounded-2xl">
                    <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Collected Principal</p>
                    <p className="text-xl font-black text-stone-900 mt-1">
                      ₹{(dailyData?.summary?.collectedPrincipal || 0).toLocaleString('en-IN')}
                    </p>
                    <span className="text-[10px] text-stone-500 font-medium block mt-0.5">
                      Principal portion realized
                    </span>
                  </div>

                  <div className="glass-card p-3.5 rounded-2xl">
                    <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Collected Interest</p>
                    <p className="text-xl font-black text-amber-800 mt-1">
                      ₹{(dailyData?.summary?.collectedInterest || 0).toLocaleString('en-IN')}
                    </p>
                    <span className="text-[10px] text-stone-500 font-medium block mt-0.5">
                      Interest portion realized
                    </span>
                  </div>

                  <div className="glass-card p-3.5 rounded-2xl">
                    <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Collected Savings</p>
                    <p className="text-xl font-black text-emerald-700 mt-1">
                      ₹{(dailyData?.summary?.collectedSavings || 0).toLocaleString('en-IN')}
                    </p>
                    <span className="text-[10px] text-stone-500 font-medium block mt-0.5">
                      Savings portion realized
                    </span>
                  </div>
                </div>
              </>
            )}
          </div>

          {isDailyLoading ? (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <GlassStatCardSkeleton count={4} variant="strip" />
            </div>
          ) : (
            <ReportOperationalStrip
              totalCash={dailyData?.summary?.totalCash}
              totalDigital={dailyData?.summary?.totalDigital}
              totalExpenses={dailyData?.summary?.totalExpenses}
              expenseCount={dailyData?.expenses?.length || 0}
              netCashflow={dailyData?.summary?.netCashflow}
              routeCollected={dailyData?.summary?.routeCollected}
              offRouteCollected={dailyData?.summary?.offRouteCollected}
            />
          )}

          {/* Collections Received Table */}
          <div ref={collectionsTableRef}>
            <CollectionsDetailTable
              payments={dailyData?.payments || []}
              isLoading={isDailyLoading}
              showDate={isDateRangeMode}
              showBranch={!selectedBranchId}
            />
          </div>

          {/* Pending Collections Table (Scheduled route dues still unpaid on selected date) */}
          {!isDateRangeMode && (
            <div ref={pendingTableRef}>
              <PendingCollectionsDetailTable
                pendingCollections={dailyData?.pendingCollections || []}
                isLoading={isDailyLoading}
                showBranch={!selectedBranchId}
                title={`Pending Collections (${selectedDate.split('-').reverse().join('/')})`}
                modeFilter={dailyPendingMode}
                onModeChange={setDailyPendingMode}
              />
            </div>
          )}

          {/* Loans Disbursed Table */}
          <DisbursementsDetailTable
            disbursements={dailyData?.disbursements || []}
            isLoading={isDailyLoading}
            showDate={isDateRangeMode}
            showBranch={!selectedBranchId}
          />

          {/* Approved Operational Expenses Table */}
          <ExpensesDetailTable
            expenses={dailyData?.expenses || []}
            isLoading={isDailyLoading}
            showBranch={!selectedBranchId}
          />
        </div>
      )}

      {/* ======================================================== */}
      {/* 2. WEEKLY REPORTS TAB */}
      {/* ======================================================== */}
      {activeTab === 'WEEKLY' && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3 glass-card p-3.5 rounded-2xl">
            <div className="flex flex-wrap items-center gap-3">
              <div>
                <h3 className="text-sm font-black text-stone-900">Weekly Route Performance &amp; Collections</h3>
                <p className="text-xs text-stone-500">
                  Field Route collection register analysis (Monday to Sunday
                  {weeklyData?.weekStartDate && weeklyData?.weekEndDate
                    ? ` • ${new Date(`${weeklyData.weekStartDate}T12:00:00Z`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: 'UTC' })} – ${new Date(`${weeklyData.weekEndDate}T12:00:00Z`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })}`
                    : ''})
                </p>
              </div>
              <ShowFilterBar
                staffList={staffUsersData?.users || []}
                staffValue={reportStaffFilter}
                onStaffChange={(val) => { setReportStaffFilter(val); setPnlPage(1); }}
              />
              <ReportModeToggle mode={weeklyMode} onChange={setWeeklyMode} />
            </div>

            <button
              onClick={() => handleExport('weekly/export', { mode: weeklyMode }, 'weekly_report')}
              disabled={exportLoading === 'weekly/export'}
              className="inline-flex items-center gap-2 px-3.5 py-2 bg-gradient-to-r from-emerald-800 to-stone-900 text-emerald-200 hover:text-white border border-emerald-700/60 rounded-xl text-xs font-bold shadow-md shadow-stone-900/20 hover:from-emerald-700 hover:to-stone-800 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Download className="w-3.5 h-3.5 text-emerald-400" />
              <span>{exportLoading === 'weekly/export' ? 'Exporting...' : 'Export Weekly Report'}</span>
            </button>
          </div>

          {/* Weekly 10 Canonical Summary KPI Cards */}
          <div className="space-y-3">
            {isWeeklyLoading ? (
              <>
                <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                  <GlassStatCardSkeleton count={5} variant="compact" />
                </div>
                <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                  <GlassStatCardSkeleton count={5} variant="compact" />
                </div>
              </>
            ) : (
              <>
            {/* Row 1: Weekly Route Targets & Total Inflows */}
            <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
              <div className="glass-card p-3.5 rounded-2xl">
                <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Expected Due</p>
                <p className="text-xl font-black text-[#164b29] mt-1">
                  ₹{(weeklyData?.summary?.expectedDue ?? weeklyData?.summary?.weeklyExpected ?? 0).toLocaleString('en-IN')}
                </p>
                <span className="text-[10px] text-stone-500 font-medium block mt-0.5">
                  {weeklyData?.summary?.totalScheduledGroups || 0} Groups • {weeklyData?.summary?.totalActiveBorrowers || 0} Customers
                </span>
              </div>

              <div className="glass-card p-3.5 rounded-2xl">
                <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Collected Amount</p>
                <p className="text-xl font-black text-emerald-700 mt-1">
                  ₹{(weeklyData?.summary?.collectedAmount ?? weeklyData?.summary?.weeklyCollected ?? 0).toLocaleString('en-IN')}
                </p>
                <span className="text-[10px] text-emerald-800 font-semibold block mt-0.5">
                  {weeklyData?.summary?.routeEfficiency ?? weeklyData?.summary?.overallEfficiency ?? 0}% Route • {weeklyData?.payments?.length || 0} Receipts
                </span>
              </div>

              <div className="glass-card p-3.5 rounded-2xl">
                <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Shortfall</p>
                <p className="text-xl font-black text-rose-600 mt-1">
                  ₹{(weeklyData?.summary?.shortfall ?? weeklyData?.summary?.weeklyShortfall ?? 0).toLocaleString('en-IN')}
                </p>
                <span className="text-[10px] text-stone-500 font-medium block mt-0.5">
                  Weekly scheduled route deficit
                </span>
              </div>

              <div className="glass-card p-3.5 rounded-2xl">
                <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Document Charges</p>
                <p className="text-xl font-black text-amber-900 mt-1">
                  ₹{(weeklyData?.summary?.docCharges || 0).toLocaleString('en-IN')}
                </p>
                <span className="text-[10px] text-amber-800 font-medium block mt-0.5">
                  Collected upfront this week
                </span>
              </div>

              <div className="glass-card p-3.5 rounded-2xl border-emerald-400/50 dark:border-emerald-700/50">
                <p className="text-[10px] font-bold text-emerald-900 uppercase tracking-wider">Total Collected</p>
                <p className="text-xl font-black text-emerald-800 mt-1">
                  ₹{(weeklyData?.summary?.totalCollected ?? (((weeklyData?.summary?.collectedAmount ?? weeklyData?.summary?.weeklyCollected ?? 0)) + (weeklyData?.summary?.docCharges || 0))).toLocaleString('en-IN')}
                </p>
                <span className="text-[10px] text-emerald-700 font-bold block mt-0.5">
                  Repayments + Upfront Doc Charges
                </span>
              </div>
            </div>

            {/* Row 2: Weekly Disbursed Principal, Interest Given & Collections Component Breakdown */}
            <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
              <div className="glass-card p-3.5 rounded-2xl">
                <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Total Loan Given</p>
                <p className="text-xl font-black text-stone-900 mt-1">
                  ₹{(weeklyData?.summary?.totalLoanGiven ?? weeklyData?.summary?.weeklyDisbursedAmount ?? 0).toLocaleString('en-IN')}
                </p>
                <span className="text-[10px] font-black text-amber-800 bg-amber-100/70 px-1.5 py-0.5 rounded border border-amber-300/60 inline-block mt-0.5">
                  {weeklyData?.summary?.disbursementCount ?? weeklyData?.summary?.weeklyDisbursedCount ?? 0} Loans Given
                </span>
              </div>

              <div className="glass-card p-3.5 rounded-2xl">
                <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Contractual Interest</p>
                <p className="text-xl font-black text-amber-900 mt-1">
                  ₹{(weeklyData?.summary?.interestGiven || 0).toLocaleString('en-IN')}
                </p>
                <span className="text-[10px] text-stone-500 font-medium block mt-0.5">
                  Contractual interest to collect on loans given
                </span>
              </div>

              <div className="glass-card p-3.5 rounded-2xl">
                <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Collected Principal</p>
                <p className="text-xl font-black text-stone-900 mt-1">
                  ₹{(weeklyData?.summary?.collectedPrincipal || 0).toLocaleString('en-IN')}
                </p>
                <span className="text-[10px] text-stone-500 font-medium block mt-0.5">
                  Principal portion realized
                </span>
              </div>

              <div className="glass-card p-3.5 rounded-2xl">
                <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Collected Interest</p>
                <p className="text-xl font-black text-amber-800 mt-1">
                  ₹{(weeklyData?.summary?.collectedInterest || 0).toLocaleString('en-IN')}
                </p>
                <span className="text-[10px] text-stone-500 font-medium block mt-0.5">
                  Interest portion realized
                </span>
              </div>

              <div className="glass-card p-3.5 rounded-2xl">
                <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Collected Savings</p>
                <p className="text-xl font-black text-emerald-700 mt-1">
                  ₹{(weeklyData?.summary?.collectedSavings || 0).toLocaleString('en-IN')}
                </p>
                <span className="text-[10px] text-stone-500 font-medium block mt-0.5">
                  Savings portion realized
                </span>
              </div>
            </div>
          </>
        )}
      </div>

          {isWeeklyLoading ? (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <GlassStatCardSkeleton count={4} variant="strip" />
            </div>
          ) : (
            <ReportOperationalStrip
              totalCash={weeklyData?.summary?.totalCash}
              totalDigital={weeklyData?.summary?.totalDigital}
              totalExpenses={weeklyData?.summary?.totalExpenses}
              expenseCount={weeklyData?.expenses?.length || 0}
              netCashflow={weeklyData?.summary?.netCashflow}
              routeCollected={weeklyData?.summary?.routeCollected}
              offRouteCollected={weeklyData?.summary?.offRouteCollected}
            />
          )}

          {/* Day-by-Day Breakdown Table (Route Target, On-Route, Late Recoveries, Disbursed & Expenses) */}
          <div className="glass-card rounded-2xl overflow-hidden">
            <div className="p-4 bg-[#edf5ef] border-b border-[#cde0d3] flex items-center justify-between">
              <h3 className="text-sm font-black text-stone-900">Route Day Breakdown (Mon–Sun)</h3>
              <span className="text-[11px] font-bold text-stone-600">
                On-Route + Off-Route Recoveries = Total Collected
              </span>
            </div>
            <div className="overflow-x-auto max-h-[460px] overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#f2f8f4] text-[#164b29] font-bold uppercase tracking-wider border-b border-[#cde0d3] sticky top-0 z-10">
                  <tr>
                    <SortableTh label="Route Day" sortKey="day" sortState={reportSorts.weeklyDays || null} onSort={(k, d) => toggleReportSort('weeklyDays', k, d)} />
                    <SortableTh label="Groups" sortKey="groupsCount" sortState={reportSorts.weeklyDays || null} onSort={(k, d) => toggleReportSort('weeklyDays', k, d)} align="right" defaultDir="desc" />
                    <SortableTh label="Customers" sortKey="borrowersCount" sortState={reportSorts.weeklyDays || null} onSort={(k, d) => toggleReportSort('weeklyDays', k, d)} align="right" defaultDir="desc" />
                    <SortableTh label="Expected Target (₹)" sortKey="expected" sortState={reportSorts.weeklyDays || null} onSort={(k, d) => toggleReportSort('weeklyDays', k, d)} align="right" defaultDir="desc" />
                    <SortableTh label="On-Route (₹)" sortKey="routeCollected" sortState={reportSorts.weeklyDays || null} onSort={(k, d) => toggleReportSort('weeklyDays', k, d)} align="right" defaultDir="desc" />
                    <SortableTh label="Recovery (₹)" sortKey="offRouteCollected" sortState={reportSorts.weeklyDays || null} onSort={(k, d) => toggleReportSort('weeklyDays', k, d)} align="right" defaultDir="desc" />
                    <SortableTh label="Total Collected (₹)" sortKey="collected" sortState={reportSorts.weeklyDays || null} onSort={(k, d) => toggleReportSort('weeklyDays', k, d)} align="right" defaultDir="desc" />
                    <SortableTh label="Shortfall (₹)" sortKey="shortfall" sortState={reportSorts.weeklyDays || null} onSort={(k, d) => toggleReportSort('weeklyDays', k, d)} align="right" defaultDir="desc" />
                    <SortableTh label="Disbursed (₹)" sortKey="disbursedAmount" sortState={reportSorts.weeklyDays || null} onSort={(k, d) => toggleReportSort('weeklyDays', k, d)} align="right" defaultDir="desc" />
                    <SortableTh label="Expenses (₹)" sortKey="expensesAmount" sortState={reportSorts.weeklyDays || null} onSort={(k, d) => toggleReportSort('weeklyDays', k, d)} align="right" defaultDir="desc" />
                    <SortableTh label="Route %" sortKey="routeEfficiency" sortState={reportSorts.weeklyDays || null} onSort={(k, d) => toggleReportSort('weeklyDays', k, d)} align="right" defaultDir="desc" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#dcebe0]">
                  {isWeeklyLoading ? (
                    <GlassTableSkeleton rows={6} columns={11} hasActionColumn={false} />
                  ) : sortRowsByKey(weeklyData?.days || [], reportSorts.weeklyDays || null, {
                    day: (d: any) => d.dateKey || d.day || '',
                    groupsCount: (d: any) => Number(d.groupsCount || 0),
                    borrowersCount: (d: any) => Number(d.borrowersCount || 0),
                    expected: (d: any) => Number(d.expected || 0),
                    routeCollected: (d: any) => Number(d.routeCollected ?? d.collected ?? 0),
                    offRouteCollected: (d: any) => Number(d.offRouteCollected || 0),
                    collected: (d: any) => Number(d.collected || 0),
                    shortfall: (d: any) => Number(d.shortfall || 0),
                    disbursedAmount: (d: any) => Number(d.disbursedAmount || 0),
                    expensesAmount: (d: any) => Number(d.expensesAmount || 0),
                    routeEfficiency: (d: any) => Number(d.routeEfficiency ?? d.efficiency ?? 0)
                  }).map((d: any) => (
                    <tr key={d.day} className="hover:bg-[#edf5ef] transition font-medium">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2 font-bold text-stone-900">
                          <span className="w-2 h-2 rounded-full bg-amber-600 shrink-0" />
                          <span>{d.day}</span>
                        </div>
                        {d.dateKey && (
                          <span className="font-mono text-[10px] text-stone-500 pl-4 block">
                            {new Date(`${d.dateKey}T12:00:00Z`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: 'UTC' })}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">{d.groupsCount}</td>
                      <td className="px-4 py-3 text-right">{d.borrowersCount}</td>
                      <td className="px-4 py-3 text-right font-bold text-stone-900">₹{(d.expected || 0).toLocaleString('en-IN')}</td>
                      <td className="px-4 py-3 text-right font-bold text-emerald-700">₹{(d.routeCollected ?? d.collected ?? 0).toLocaleString('en-IN')}</td>
                      <td className="px-4 py-3 text-right font-semibold text-amber-800">₹{(d.offRouteCollected || 0).toLocaleString('en-IN')}</td>
                      <td className="px-4 py-3 text-right font-black text-emerald-800">₹{(d.collected || 0).toLocaleString('en-IN')}</td>
                      <td className="px-4 py-3 text-right font-bold text-rose-700">₹{(d.shortfall || 0).toLocaleString('en-IN')}</td>
                      <td className="px-4 py-3 text-right font-bold text-[#164b29] whitespace-nowrap">
                        {d.disbursedAmount > 0 ? `₹${d.disbursedAmount.toLocaleString('en-IN')} (${d.disbursedCount})` : '₹0'}
                      </td>
                      <td className="px-4 py-3 text-right font-bold text-rose-700 whitespace-nowrap">
                        ₹{(d.expensesAmount || 0).toLocaleString('en-IN')}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-100 text-emerald-800 border border-emerald-300">
                          {d.routeEfficiency ?? d.efficiency ?? 0}%
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
                {!isWeeklyLoading && weeklyData?.days?.length > 0 && (
                  <tfoot className="sticky bottom-0 z-10 bg-[#edf5ef] border-t-2 border-[#cde0d3] font-black text-stone-900 shadow-[0_-1px_4px_rgba(0,0,0,0.08)]">
                    <tr>
                      <td className="px-4 py-2.5 text-xs uppercase tracking-wider">Weekly Total</td>
                      <td className="px-4 py-2.5 text-right">{weeklyData?.summary?.totalScheduledGroups || 0}</td>
                      <td className="px-4 py-2.5 text-right">{weeklyData?.summary?.totalActiveBorrowers || 0}</td>
                      <td className="px-4 py-2.5 text-right">₹{(weeklyData?.summary?.expectedDue || 0).toLocaleString('en-IN')}</td>
                      <td className="px-4 py-2.5 text-right text-emerald-700">₹{(weeklyData?.summary?.routeCollected || 0).toLocaleString('en-IN')}</td>
                      <td className="px-4 py-2.5 text-right text-amber-800">₹{(weeklyData?.summary?.offRouteCollected || 0).toLocaleString('en-IN')}</td>
                      <td className="px-4 py-2.5 text-right text-emerald-800">₹{(weeklyData?.summary?.collectedAmount || 0).toLocaleString('en-IN')}</td>
                      <td className="px-4 py-2.5 text-right text-rose-700">₹{(weeklyData?.summary?.shortfall || 0).toLocaleString('en-IN')}</td>
                      <td className="px-4 py-2.5 text-right">₹{(weeklyData?.summary?.totalLoanGiven || 0).toLocaleString('en-IN')}</td>
                      <td className="px-4 py-2.5 text-right text-rose-700">₹{(weeklyData?.summary?.totalExpenses || 0).toLocaleString('en-IN')}</td>
                      <td className="px-4 py-2.5 text-right">{weeklyData?.summary?.routeEfficiency ?? weeklyData?.summary?.overallEfficiency ?? 0}%</td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </div>

          {/* Group-Wise Weekly Route Register */}
          <WeeklyGroupsRegisterTable
            days={weeklyData?.days || []}
            isLoading={isWeeklyLoading}
            showBranch={!selectedBranchId}
          />

          {/* Weekly Detailed Tables (Matching Daily Reports) */}
          <CollectionsDetailTable
            payments={weeklyData?.payments || []}
            isLoading={isWeeklyLoading}
            showDate
            showBranch={!selectedBranchId}
            title="Weekly Collections Received"
            emptyText="No collections recorded this week."
          />

          <DisbursementsDetailTable
            disbursements={weeklyData?.disbursements || []}
            isLoading={isWeeklyLoading}
            showDate
            showBranch={!selectedBranchId}
            title="Loans Disbursed This Week"
            emptyText="No loans disbursed this week."
          />

          <ExpensesDetailTable
            expenses={weeklyData?.expenses || []}
            isLoading={isWeeklyLoading}
            showBranch={!selectedBranchId}
            title="Weekly Approved Operational Expenses"
            emptyText="No approved expenses recorded this week."
          />
        </div>
      )}

      {/* ======================================================== */}
      {/* 3. MONTHLY REPORTS TAB */}
      {/* ======================================================== */}
      {activeTab === 'MONTHLY' && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3 glass-card p-3.5 rounded-2xl">
            <div className="flex flex-wrap items-center gap-3">
              <ShowFilterBar
                staffList={staffUsersData?.users || []}
                staffValue={reportStaffFilter}
                onStaffChange={(val) => { setReportStaffFilter(val); setPnlPage(1); }}
              />
              <span className="text-xs font-bold text-stone-700">Select Month &amp; Year:</span>
              <select
                value={selectedMonth}
                onChange={(e) => setSelectedMonth(Number(e.target.value))}
                className="px-3 py-1.5 bg-white border border-[#cde0d3] rounded-xl text-xs font-bold text-stone-900 focus:outline-none focus:border-emerald-600 cursor-pointer shadow-2xs"
              >
                {months.map((m) => (
                  <option key={m.value} value={m.value}>{m.label}</option>
                ))}
              </select>
              <select
                value={selectedYear}
                onChange={(e) => setSelectedYear(Number(e.target.value))}
                className="px-3 py-1.5 bg-white border border-[#cde0d3] rounded-xl text-xs font-bold text-stone-900 focus:outline-none focus:border-emerald-600 cursor-pointer shadow-2xs"
              >
                {Array.from(new Set([
                  baseYear - 2,
                  baseYear - 1,
                  baseYear,
                  baseYear + 1,
                  selectedYear
                ])).sort((a, b) => a - b).map((y) => (
                  <option key={y} value={y}>{y}</option>
                ))}
              </select>
              <ReportModeToggle mode={monthlyMode} onChange={setMonthlyMode} />
            </div>

            <button
              onClick={() => handleExport('monthly/export', { year: selectedYear, month: selectedMonth, mode: monthlyMode }, `monthly_report_${selectedYear}_${selectedMonth}`)}
              disabled={exportLoading === 'monthly/export'}
              className="inline-flex items-center gap-2 px-3.5 py-2 bg-gradient-to-r from-emerald-800 to-stone-900 text-emerald-200 hover:text-white border border-emerald-700/60 rounded-xl text-xs font-bold shadow-md shadow-stone-900/20 hover:from-emerald-700 hover:to-stone-800 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Download className="w-3.5 h-3.5 text-emerald-400" />
              <span>{exportLoading === 'monthly/export' ? 'Exporting...' : 'Export Monthly Report'}</span>
            </button>
          </div>

          {/* Monthly 10 Canonical Summary KPI Cards */}
          <div className="space-y-3">
            {isMonthlyLoading ? (
              <>
                <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                  <GlassStatCardSkeleton count={5} variant="compact" />
                </div>
                <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                  <GlassStatCardSkeleton count={5} variant="compact" />
                </div>
              </>
            ) : (
              <>
            {/* Row 1: Monthly Route Targets & Total Inflows */}
            <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
              <div className="glass-card p-3.5 rounded-2xl">
                <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Expected Due</p>
                <p className="text-xl font-black text-[#164b29] mt-1">
                  ₹{(monthlyData?.summary?.expectedDue ?? monthlyData?.summary?.targetToCollect ?? 0).toLocaleString('en-IN')}
                </p>
                <span className="text-[10px] text-stone-500 font-medium block mt-0.5">
                  Scheduled due for {monthlyData?.monthName || 'month'}
                </span>
              </div>

              <div className="glass-card p-3.5 rounded-2xl">
                <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Collected Amount</p>
                <p className="text-xl font-black text-emerald-700 mt-1">
                  ₹{(monthlyData?.summary?.collectedAmount ?? 0).toLocaleString('en-IN')}
                </p>
                <span className="text-[10px] text-emerald-800 font-semibold block mt-0.5">
                  {monthlyData?.summary?.recoveryPercentage || 0}% Recovery • {monthlyData?.payments?.length || 0} Receipts
                </span>
              </div>

              <div className="glass-card p-3.5 rounded-2xl">
                <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Shortfall</p>
                <p className="text-xl font-black text-rose-600 mt-1">
                  ₹{(monthlyData?.summary?.shortfall ?? 0).toLocaleString('en-IN')}
                </p>
                <span className="text-[10px] text-stone-500 font-medium block mt-0.5">
                  Unpaid installments due in {monthlyData?.monthName || 'month'}
                </span>
              </div>

              <div className="glass-card p-3.5 rounded-2xl">
                <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Document Charges</p>
                <p className="text-xl font-black text-amber-900 mt-1">
                  ₹{(monthlyData?.summary?.docCharges ?? monthlyData?.summary?.totalDocCharges ?? 0).toLocaleString('en-IN')}
                </p>
                <span className="text-[10px] text-amber-800 font-medium block mt-0.5">
                  Collected upfront this month
                </span>
              </div>

              <div className="glass-card p-3.5 rounded-2xl border-emerald-400/50 dark:border-emerald-700/50">
                <p className="text-[10px] font-bold text-emerald-900 uppercase tracking-wider">Total Collected</p>
                <p className="text-xl font-black text-emerald-800 mt-1">
                  ₹{(monthlyData?.summary?.totalCollected ?? (((monthlyData?.summary?.collectedAmount ?? 0)) + (monthlyData?.summary?.docCharges || 0))).toLocaleString('en-IN')}
                </p>
                <span className="text-[10px] text-emerald-700 font-bold block mt-0.5">
                  Repayments + Upfront Doc Charges
                </span>
              </div>
            </div>

            {/* Row 2: Monthly Disbursed Principal, Interest Given & Collections Component Breakdown */}
            <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
              <div className="glass-card p-3.5 rounded-2xl">
                <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Total Loan Given</p>
                <p className="text-xl font-black text-stone-900 mt-1">
                  ₹{(monthlyData?.summary?.totalLoanGiven ?? monthlyData?.summary?.totalPrincipalDisbursed ?? 0).toLocaleString('en-IN')}
                </p>
                <span className="text-[10px] font-black text-amber-800 bg-amber-100/70 px-1.5 py-0.5 rounded border border-amber-300/60 inline-block mt-0.5">
                  {monthlyData?.summary?.disbursementCount || 0} Loans Given
                </span>
              </div>

              <div className="glass-card p-3.5 rounded-2xl">
                <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Contractual Interest</p>
                <p className="text-xl font-black text-amber-900 mt-1">
                  ₹{(monthlyData?.summary?.interestGiven || 0).toLocaleString('en-IN')}
                </p>
                <span className="text-[10px] text-stone-500 font-medium block mt-0.5">
                  Contractual interest to collect on loans given
                </span>
              </div>

              <div className="glass-card p-3.5 rounded-2xl">
                <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Collected Principal</p>
                <p className="text-xl font-black text-stone-900 mt-1">
                  ₹{(monthlyData?.summary?.collectedPrincipal || 0).toLocaleString('en-IN')}
                </p>
                <span className="text-[10px] text-stone-500 font-medium block mt-0.5">
                  Principal portion realized
                </span>
              </div>

              <div className="glass-card p-3.5 rounded-2xl">
                <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Collected Interest</p>
                <p className="text-xl font-black text-amber-800 mt-1">
                  ₹{(monthlyData?.summary?.collectedInterest || 0).toLocaleString('en-IN')}
                </p>
                <span className="text-[10px] text-stone-500 font-medium block mt-0.5">
                  Interest portion realized
                </span>
              </div>

              <div className="glass-card p-3.5 rounded-2xl">
                <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Collected Savings</p>
                <p className="text-xl font-black text-emerald-700 mt-1">
                  ₹{(monthlyData?.summary?.collectedSavings || 0).toLocaleString('en-IN')}
                </p>
                <span className="text-[10px] text-stone-500 font-medium block mt-0.5">
                  Savings portion realized
                </span>
              </div>
            </div>
          </>
        )}
      </div>

          {isMonthlyLoading ? (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <GlassStatCardSkeleton count={4} variant="strip" />
            </div>
          ) : (
            <ReportOperationalStrip
              totalCash={monthlyData?.summary?.totalCash}
              totalDigital={monthlyData?.summary?.totalDigital}
              totalExpenses={monthlyData?.summary?.totalExpenses}
              expenseCount={monthlyData?.expenses?.length || 0}
              netCashflow={monthlyData?.summary?.netCashflow ?? monthlyData?.summary?.netOperationalSurplus}
              closedLoansCount={monthlyData?.summary?.closedLoansCount || 0}
            />
          )}

          {/* Day-by-Day Activity Explanation Table for Selected Month */}
          <div className="glass-card rounded-2xl overflow-hidden">
            <div className="p-4 bg-[#edf5ef] border-b border-[#cde0d3] flex items-center justify-between">
              <h3 className="text-sm font-black text-stone-900">
                Day-by-Day Ledger Summary — {monthlyData?.monthName} {monthlyData?.year}
              </h3>
              <span className="text-[11px] font-bold text-stone-600">
                {monthlyData?.dailyBreakdown?.length || 0} Active Days
              </span>
            </div>
            <div className="overflow-x-auto max-h-[440px] overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#f2f8f4] text-[#164b29] font-bold uppercase tracking-wider border-b border-[#cde0d3] sticky top-0 z-10">
                  <tr>
                    <SortableTh label="Date & Day" sortKey="dateKey" sortState={reportSorts.monthlyDays || null} onSort={(k, d) => toggleReportSort('monthlyDays', k, d)} />
                    <SortableTh label="Receipts" sortKey="collectionCount" sortState={reportSorts.monthlyDays || null} onSort={(k, d) => toggleReportSort('monthlyDays', k, d)} align="right" defaultDir="desc" />
                    <SortableTh label="Collections (₹)" sortKey="collectedAmount" sortState={reportSorts.monthlyDays || null} onSort={(k, d) => toggleReportSort('monthlyDays', k, d)} align="right" defaultDir="desc" />
                    <SortableTh label="Cash / Digital" sortKey="cashAmount" sortState={reportSorts.monthlyDays || null} onSort={(k, d) => toggleReportSort('monthlyDays', k, d)} align="right" defaultDir="desc" />
                    <SortableTh label="Disbursed (₹)" sortKey="disbursedAmount" sortState={reportSorts.monthlyDays || null} onSort={(k, d) => toggleReportSort('monthlyDays', k, d)} align="right" defaultDir="desc" />
                    <SortableTh label="Doc Charges (₹)" sortKey="docCharges" sortState={reportSorts.monthlyDays || null} onSort={(k, d) => toggleReportSort('monthlyDays', k, d)} align="right" defaultDir="desc" />
                    <SortableTh label="Expenses (₹)" sortKey="expensesAmount" sortState={reportSorts.monthlyDays || null} onSort={(k, d) => toggleReportSort('monthlyDays', k, d)} align="right" defaultDir="desc" />
                    <SortableTh label="Scheduled Due (₹)" sortKey="expectedDue" sortState={reportSorts.monthlyDays || null} onSort={(k, d) => toggleReportSort('monthlyDays', k, d)} align="right" defaultDir="desc" />
                    <SortableTh label="Shortfall (₹)" sortKey="shortfall" sortState={reportSorts.monthlyDays || null} onSort={(k, d) => toggleReportSort('monthlyDays', k, d)} align="right" defaultDir="desc" />
                    <SortableTh label="Net Day Cashflow (₹)" sortKey="netCashflow" sortState={reportSorts.monthlyDays || null} onSort={(k, d) => toggleReportSort('monthlyDays', k, d)} align="right" defaultDir="desc" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#dcebe0]">
                  {isMonthlyLoading ? (
                    <GlassTableSkeleton rows={6} columns={10} hasActionColumn={false} />
                  ) : monthlyData?.dailyBreakdown?.length > 0 ? (
                    sortRowsByKey(monthlyData.dailyBreakdown, reportSorts.monthlyDays || null, {
                      dateKey: (d: any) => d.dateKey || '',
                      collectionCount: (d: any) => Number(d.collectionCount || 0),
                      collectedAmount: (d: any) => Number(d.collectedAmount || 0),
                      cashAmount: (d: any) => Number(d.cashAmount || 0),
                      disbursedAmount: (d: any) => Number(d.disbursedAmount || 0),
                      docCharges: (d: any) => Number(d.docCharges || 0),
                      expensesAmount: (d: any) => Number(d.expensesAmount || 0),
                      expectedDue: (d: any) => Number(d.expectedDue || 0),
                      shortfall: (d: any) => Number(d.shortfall || 0),
                      netCashflow: (d: any) => Number(d.netCashflow || 0)
                    }).map((d: any) => (
                      <tr key={d.dateKey} className="hover:bg-[#edf5ef] transition font-medium">
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span className="font-bold text-stone-900 block">
                            {new Date(`${d.dateKey}T12:00:00Z`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })}
                          </span>
                          <span className="text-[10px] font-bold uppercase text-amber-800">{d.weekday}</span>
                        </td>
                        <td className="px-4 py-3 text-right">{d.collectionCount}</td>
                        <td className="px-4 py-3 text-right font-bold text-emerald-700">₹{(d.collectedAmount || 0).toLocaleString('en-IN')}</td>
                        <td className="px-4 py-3 text-right font-mono text-[11px] text-stone-600 whitespace-nowrap">
                          ₹{(d.cashAmount || 0).toLocaleString('en-IN')} / ₹{(d.digitalAmount || 0).toLocaleString('en-IN')}
                        </td>
                        <td className="px-4 py-3 text-right font-bold text-stone-900 whitespace-nowrap">
                          {d.disbursedAmount > 0 ? `₹${d.disbursedAmount.toLocaleString('en-IN')} (${d.disbursementCount})` : '₹0'}
                        </td>
                        <td className="px-4 py-3 text-right font-semibold text-amber-800">₹{(d.docCharges || 0).toLocaleString('en-IN')}</td>
                        <td className="px-4 py-3 text-right font-bold text-rose-700">₹{(d.expensesAmount || 0).toLocaleString('en-IN')}</td>
                        <td className="px-4 py-3 text-right font-semibold text-stone-700">₹{(d.expectedDue || 0).toLocaleString('en-IN')}</td>
                        <td className="px-4 py-3 text-right font-bold text-rose-700">₹{(d.shortfall || 0).toLocaleString('en-IN')}</td>
                        <td className={`px-4 py-3 text-right font-black whitespace-nowrap ${(d.netCashflow || 0) >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                          {(d.netCashflow || 0) < 0 ? '-' : ''}₹{Math.abs(d.netCashflow || 0).toLocaleString('en-IN')}
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr><td colSpan={10} className="text-center py-8 text-stone-400">No financial activity recorded during this month.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Monthly Detailed Tables (Matching Daily Reports) */}
          <CollectionsDetailTable
            payments={monthlyData?.payments || []}
            isLoading={isMonthlyLoading}
            showDate
            showBranch={!selectedBranchId}
            title={`Collections Received in ${monthlyData?.monthName || ''} ${monthlyData?.year || ''}`}
            emptyText="No collections recorded during this month."
          />

          <DisbursementsDetailTable
            disbursements={monthlyData?.loansDisbursed || []}
            isLoading={isMonthlyLoading}
            showDate
            showBranch={!selectedBranchId}
            title={`Loans Disbursed in ${monthlyData?.monthName || ''} ${monthlyData?.year || ''}`}
            emptyText="No loans disbursed during this month."
          />

          <ExpensesDetailTable
            expenses={monthlyData?.expenses || []}
            isLoading={isMonthlyLoading}
            showBranch={!selectedBranchId}
            title={`Approved Expenses in ${monthlyData?.monthName || ''} ${monthlyData?.year || ''}`}
            emptyText="No approved expenses recorded during this month."
          />
        </div>
      )}

      {/* ======================================================== */}
      {/* 4. PENDING EMI REPORTS TAB */}
      {/* ======================================================== */}
      {activeTab === 'PENDING_EMI' && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3 glass-card p-3.5 rounded-2xl">
            <div className="flex flex-wrap items-center gap-3">
              <ShowFilterBar
                staffList={staffUsersData?.users || []}
                staffValue={reportStaffFilter}
                onStaffChange={(val) => { setReportStaffFilter(val); setPnlPage(1); }}
              />
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-xs font-bold text-stone-700">Route Day:</span>
                {['ALL', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'MONTHLY'].map((d) => (
                  <button
                    key={d}
                    onClick={() => setPendingDayFilter(d)}
                    className={`px-2.5 py-1 rounded-xl text-xs font-bold transition cursor-pointer ${
                      pendingDayFilter === d
                        ? 'bg-[#1f6337] text-white border border-emerald-800/60 shadow-xs'
                        : 'bg-white border border-[#cde0d3] text-stone-600 hover:bg-[#edf5ef]'
                    }`}
                  >
                    {d === 'ALL' ? 'All Days' : d}
                  </button>
                ))}
              </div>

              {/* Range Toggle */}
              <div className="flex items-center bg-[#dcebe0] p-1 rounded-xl border border-[#cde0d3]">
                <button
                  type="button"
                  onClick={() => setPendingIsRangeMode(false)}
                  className={`px-3 py-1 rounded-lg text-xs font-bold transition cursor-pointer ${
                    !pendingIsRangeMode
                      ? 'bg-[#1f6337] text-white shadow-xs'
                      : 'text-stone-700 hover:text-stone-900'
                  }`}
                >
                  All Overdue
                </button>
                <button
                  type="button"
                  onClick={() => setPendingIsRangeMode(true)}
                  className={`px-3 py-1 rounded-lg text-xs font-bold transition cursor-pointer ${
                    pendingIsRangeMode
                      ? 'bg-[#1f6337] text-white shadow-xs'
                      : 'text-stone-700 hover:text-stone-900'
                  }`}
                >
                  Date-to-Date
                </button>
              </div>

              {pendingIsRangeMode && (
                <DateRangeConfirmBar
                  startDate={pendingStartDate}
                  endDate={pendingEndDate}
                  fromLabel="From:"
                  toLabel="To:"
                  onApply={(from, to) => {
                    setPendingStartDate(from);
                    setPendingEndDate(to);
                  }}
                />
              )}

              <div className="flex items-center gap-1.5">
                <span className="text-xs font-bold text-stone-700">Status:</span>
                <select
                  value={pendingStatusFilter}
                  onChange={(e) => setPendingStatusFilter(e.target.value as 'ALL' | 'LIVE_OD' | 'CLOSED_OD' | 'BAD_DEBT')}
                  className="px-3 py-1.5 bg-white border border-[#cde0d3] rounded-xl text-xs font-bold text-stone-900 focus:outline-none focus:border-emerald-600 cursor-pointer shadow-2xs"
                >
                  <option value="ALL">All Statuses</option>
                  <option value="LIVE_OD">PENDING (Not Crossed)</option>
                  <option value="CLOSED_OD">OVERDUE (Crossed)</option>
                  <option value="BAD_DEBT">BAD DEBTS</option>
                </select>
              </div>
            </div>

            <button
              onClick={() => handleExport('pending-emi/export', {
                collectionDay: pendingDayFilter !== 'ALL' ? pendingDayFilter : undefined,
                status: pendingStatusFilter !== 'ALL' ? pendingStatusFilter : undefined,
                startDate: pendingIsRangeMode ? pendingStartDate : undefined,
                endDate: pendingIsRangeMode ? pendingEndDate : undefined
              }, 'pending_emi_report')}
              disabled={exportLoading === 'pending-emi/export'}
              className="inline-flex items-center gap-2 px-3.5 py-2 bg-gradient-to-r from-emerald-800 to-stone-900 text-emerald-200 hover:text-white border border-emerald-700/60 rounded-xl text-xs font-bold shadow-md shadow-stone-900/20 hover:from-emerald-700 hover:to-stone-800 transition cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Download className="w-3.5 h-3.5 text-emerald-400" />
              <span>{exportLoading === 'pending-emi/export' ? 'Exporting...' : 'Export Pending EMI Report'}</span>
            </button>
          </div>

          {/* Pending KPI Cards */}
          <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
            {isPendingLoading ? (
              <GlassStatCardSkeleton count={3} variant="metric" />
            ) : (
              <>
                <div className="glass-card p-4 rounded-2xl">
                  <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Delinquent Customers</p>
                  <p className="text-xl font-black text-rose-700 mt-0.5">
                    {pendingData?.summary?.totalBorrowers || 0} Accounts
                  </p>
                  <span className="text-[10px] text-stone-500 font-medium">
                    {(pendingData?.summary?.totalLiveOdCount || pendingData?.summary?.totalClosedOdCount || pendingData?.summary?.totalBadDebtsCount)
                      ? `Pending: ${pendingData?.summary?.totalLiveOdCount || 0} • Overdue: ${pendingData?.summary?.totalClosedOdCount || 0} • Bad Debts: ${pendingData?.summary?.totalBadDebtsCount || 0}`
                      : 'Pending field follow-up'}
                  </span>
                </div>

                <div className="glass-card p-4 rounded-2xl">
                  <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Total Pending EMI Amount</p>
                  <p className="text-xl font-black text-rose-800 mt-0.5">
                    ₹{(pendingData?.summary?.totalOverdueAmount || 0).toLocaleString('en-IN')}
                  </p>
                  <span className="text-[10px] text-rose-700 font-bold">
                    After Savings Balance: ₹{(pendingData?.summary?.totalBalancePending || 0).toLocaleString('en-IN')}
                  </span>
                </div>

                <div className="glass-card p-4 rounded-2xl">
                  <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">High Risk Delinquency (&ge;3 Weeks)</p>
                  <p className="text-xl font-black text-[#164b29] mt-0.5">
                    {pendingData?.summary?.highRiskCount || 0} Customers
                  </p>
                  <span className="text-[10px] text-amber-900 font-semibold">
                    {(pendingData?.summary?.totalBadDebtsAmount || 0) > 0
                      ? `Bad Debts Exposure: ₹${(pendingData.summary.totalBadDebtsAmount || 0).toLocaleString('en-IN')}`
                      : 'Immediate escalation required'}
                  </span>
                </div>
              </>
            )}
          </div>

          {/* Pending Table */}
          <div className="glass-card rounded-2xl overflow-hidden">
            <div className="p-4 bg-[#edf5ef] border-b border-[#cde0d3]">
              <h3 className="text-sm font-black text-stone-900">
                Overdue & Delinquent Customer Register ({pendingData?.pendingList?.length || 0})
              </h3>
            </div>
            <div className="overflow-x-auto max-h-[460px] overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#f2f8f4] text-[#164b29] font-bold uppercase tracking-wider border-b border-[#cde0d3] sticky top-0 z-10">
                  <tr>
                    <SortableTh label="Customer & Phone" sortKey="customerName" sortState={reportSorts.pendingEmi || null} onSort={(k, d) => toggleReportSort('pendingEmi', k, d)} />
                    <SortableTh label="Nominee Phone" sortKey="nomineePhone" sortState={reportSorts.pendingEmi || null} onSort={(k, d) => toggleReportSort('pendingEmi', k, d)} />
                    <SortableTh label="Group & Day" sortKey="groupName" sortState={reportSorts.pendingEmi || null} onSort={(k, d) => toggleReportSort('pendingEmi', k, d)} />
                    <SortableTh label="Status" sortKey="status" sortState={reportSorts.pendingEmi || null} onSort={(k, d) => toggleReportSort('pendingEmi', k, d)} />
                    <SortableTh label="Overdue Period" sortKey="overdueWeeks" sortState={reportSorts.pendingEmi || null} onSort={(k, d) => toggleReportSort('pendingEmi', k, d)} defaultDir="desc" />
                    <SortableTh label="Pending Amount (₹)" sortKey="actualPending" sortState={reportSorts.pendingEmi || null} onSort={(k, d) => toggleReportSort('pendingEmi', k, d)} defaultDir="desc" />
                    <SortableTh label="Assigned Staff" sortKey="collector" sortState={reportSorts.pendingEmi || null} onSort={(k, d) => toggleReportSort('pendingEmi', k, d)} />
                    <SortableTh label="Staff Remarks" sortKey="remarks" sortState={reportSorts.pendingEmi || null} onSort={(k, d) => toggleReportSort('pendingEmi', k, d)} />
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#dcebe0]">
                  {isPendingLoading ? (
                    <GlassTableSkeleton rows={6} columns={8} hasActionColumn={false} />
                  ) : pendingData?.pendingList?.length > 0 ? (
                    sortRowsByKey(pendingData.pendingList, reportSorts.pendingEmi || null, {
                      customerName: (p: any) => p.customerName || '',
                      nomineePhone: (p: any) => p.nomineePhone || '',
                      groupName: (p: any) => p.groupName || '',
                      status: (p: any) => formatLoanStatusLabel(p.status || 'OVERDUE'),
                      overdueWeeks: (p: any) => Number(p.overdueWeeks || 0),
                      actualPending: (p: any) => Number(p.actualPending || 0),
                      collector: (p: any) => p.collector || 'Staff',
                      remarks: (p: any) => p.remarks || ''
                    }).map((p: any) => {
                      const badgeCls =
                        p.status === 'BAD_DEBT'
                          ? 'bg-stone-900 text-rose-300 border-stone-700'
                          : p.status === 'CLOSED_OD'
                            ? 'bg-rose-100 text-rose-900 border-rose-300'
                            : 'bg-amber-100 text-amber-900 border-amber-300';
                      return (
                      <tr key={p.id} className="hover:bg-[#edf5ef] transition font-medium">
                        <td className="px-4 py-3">
                          <span className="font-bold text-stone-900 block">{p.customerName}</span>
                          {p.phone && p.phone !== '-' && (
                            <a
                              href={`tel:${p.phone.replace(/[^0-9+]/g, '')}`}
                              className="inline-flex items-center gap-1 font-mono text-[11px] text-emerald-800 hover:text-emerald-950 font-bold hover:underline"
                            >
                              <Phone className="w-2.5 h-2.5 text-emerald-600" />
                              <span>{p.phone}</span>
                            </a>
                          )}
                        </td>
                        <td className="px-4 py-3 font-mono text-stone-600">
                          {p.nomineePhone && p.nomineePhone !== '-' ? (
                            <a
                              href={`tel:${p.nomineePhone.replace(/[^0-9+]/g, '')}`}
                              className="hover:underline text-stone-700"
                            >
                              {p.nomineePhone}
                            </a>
                          ) : '-'}
                        </td>
                        <td className="px-4 py-3">
                          <span className="font-semibold text-stone-900 block">{p.groupName}</span>
                          <span className="text-[10px] font-bold uppercase text-amber-800">{p.collectionDay}</span>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span className={`px-2 py-0.5 rounded text-[10px] font-black border ${badgeCls}`}>
                            {formatLoanStatusLabel(p.status || 'OVERDUE')}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <span className="px-2 py-0.5 rounded text-[10px] font-black bg-rose-100 text-rose-900 border border-rose-300">
                            {p.overdueWeeks} {isMonthlyLoan(p) ? 'M' : 'W'}
                          </span>
                        </td>
                        <td className="px-4 py-3 font-black text-rose-800 text-sm">
                          ₹{p.actualPending?.toLocaleString('en-IN')}
                        </td>
                        <td className="px-4 py-3 text-stone-700 font-bold">{p.collector || 'Staff'}</td>
                        <td className="px-4 py-3 text-stone-600 text-[11px] italic min-w-[180px] whitespace-normal break-words">
                          {p.remarks || 'Follow-up pending'}
                        </td>
                      </tr>
                    );
                    })
                  ) : (
                    <tr><td colSpan={8} className="text-center py-8 text-stone-400">No overdue EMI customers found matching filter.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* 5. PROFIT AND LOSS (P&L) TAB */}
      {/* ======================================================== */}
      {activeTab === 'PROFIT_LOSS' && (() => {
        // Calculate filtered PnL rows
        const filteredPnlRows = (plData?.pnlRows || []).filter((row: any) => {
          if (plDayFilter !== 'ALL') {
            if (plDayFilter === 'MONTHLY') {
              if (row.collectionDay !== 'MONTHLY' && !isMonthlyLoan(row)) return false;
            } else if (row.collectionDay !== plDayFilter) {
              return false;
            }
          }
          if (plSearch.trim()) {
            const q = plSearch.toLowerCase();
            return (
              row.customerName?.toLowerCase().includes(q) ||
              row.groupName?.toLowerCase().includes(q) ||
              matchesLoanNumberSearch(row.loanNo, q) ||
              matchesGroupCodeSearch(row.groupCode, q) ||
              row.loanDate?.toLowerCase().includes(q) ||
              row.collectionDay?.toLowerCase().includes(q) ||
              String(row.principalAmt || '').includes(q)
            );
          }
          return true;
        });

        // Sort filtered PnL rows (handles S.No, Group#, Text, Dates, Weekly p/i/s/tot columns, and Summary Totals)
        const sortedPnlRows = [...filteredPnlRows].sort((a: any, b: any) => {
          if (pnlSortCol.startsWith('w:')) {
            const [, wkStr, field] = pnlSortCol.split(':');
            const wkNum = Number(wkStr);
            const numA = Number(a.weeks?.[wkNum]?.[field] || 0);
            const numB = Number(b.weeks?.[wkNum]?.[field] || 0);
            return pnlSortDir === 'asc' ? numA - numB : numB - numA;
          }

          if (
            pnlSortCol === 'principalAmt' ||
            pnlSortCol === 'totalCollAmt' ||
            pnlSortCol === 'totalPrincipal' ||
            pnlSortCol === 'totalInterest' ||
            pnlSortCol === 'totalSavings' ||
            pnlSortCol === 'totalCollected' ||
            pnlSortCol === 'docCharge'
          ) {
            const numA = Number(a[pnlSortCol] || 0);
            const numB = Number(b[pnlSortCol] || 0);
            return pnlSortDir === 'asc' ? numA - numB : numB - numA;
          }

          const valA = a[pnlSortCol];
          const valB = b[pnlSortCol];

          if (pnlSortCol === 'sNo' || pnlSortCol === 'groupCode') {
            const numA = Number(String(valA || '').replace(/\D/g, '')) || 0;
            const numB = Number(String(valB || '').replace(/\D/g, '')) || 0;
            return pnlSortDir === 'asc' ? numA - numB : numB - numA;
          }

          if (pnlSortCol === 'loanDate') {
            const parseDate = (dStr: string) => {
              if (!dStr || dStr === '-') return 0;
              const parts = dStr.split('/');
              if (parts.length === 3) {
                return new Date(parseInt(parts[2], 10), parseInt(parts[1], 10) - 1, parseInt(parts[0], 10)).getTime();
              }
              return 0;
            };
            const tsA = parseDate(valA);
            const tsB = parseDate(valB);
            return pnlSortDir === 'asc' ? tsA - tsB : tsB - tsA;
          }

          const strA = String(valA || '').toLowerCase();
          const strB = String(valB || '').toLowerCase();
          const comp = strA.localeCompare(strB, undefined, { numeric: true });
          return pnlSortDir === 'asc' ? comp : -comp;
        });

        // Calculate filtered Expenses rows (attach stable 1-based _sNo before sorting)
        const baseExpenseRows = (plData?.expenseRows || [])
          .filter((e: any) => {
            if (plExpenseCategory !== 'ALL' && e.particulars !== plExpenseCategory) return false;
            if (plExpenseSearch.trim()) {
              const q = plExpenseSearch.toLowerCase();
              return (
                e.particulars?.toLowerCase().includes(q) ||
                e.remarks?.toLowerCase().includes(q) ||
                e.date?.toLowerCase().includes(q) ||
                e.staffName?.toLowerCase().includes(q) ||
                String(e.amount || '').includes(q)
              );
            }
            return true;
          })
          .map((e: any, idx: number) => ({ ...e, _sNo: idx + 1 }));

        const parseExpDate = (dStr: string) => {
          if (!dStr || dStr === '-') return 0;
          const p = String(dStr).split('/');
          if (p.length === 3) return new Date(parseInt(p[2], 10), parseInt(p[1], 10) - 1, parseInt(p[0], 10)).getTime();
          return Date.parse(dStr) || 0;
        };

        const filteredExpenseRows = sortRowsByKey(baseExpenseRows, reportSorts.pnlExpenses || null, {
          sNo: (e: any) => e._sNo,
          date: (e: any) => parseExpDate(e.date),
          particulars: (e: any) => e.particulars || '',
          amount: (e: any) => Number(e.amount || 0),
          remarks: (e: any) => e.remarks || '',
          staffName: (e: any) => e.staffName || e.paymentMethod || 'CASH'
        });

        const distinctCategories = Array.from(
          new Set<string>((plData?.expenseRows || []).map((e: any) => e.particulars).filter(Boolean))
        ).sort();

        // Calculate dynamic 15-week chunks up to maxAvailableWeeks (handles 5-week months cleanly AND 64+ week ranges!)
        const maxAvailableWeeks = plData?.maxWeeks || 50;
        const weekChunkOptions: { value: string; label: string; start: number; end: number }[] = [];
        for (let sW = 1; sW <= maxAvailableWeeks; sW += 15) {
          const eW = Math.min(sW + 14, maxAvailableWeeks);
          weekChunkOptions.push({
            value: `${sW}-${eW}`,
            label: `Weeks ${sW} – ${eW}`,
            start: sW,
            end: eW
          });
        }

        const effectiveWeekRange =
          plWeekRange === 'ALL'
            ? 'ALL'
            : weekChunkOptions.some((c) => c.value === plWeekRange)
              ? plWeekRange
              : (weekChunkOptions[0]?.value || 'ALL');

        let startW = 1;
        let endW = maxAvailableWeeks;
        if (effectiveWeekRange !== 'ALL') {
          const matchedChunk = weekChunkOptions.find((c) => c.value === effectiveWeekRange);
          if (matchedChunk) {
            startW = matchedChunk.start;
            endW = matchedChunk.end;
          }
        }

        const displayedWeeks: number[] = [];
        for (let w = startW; w <= endW; w++) {
          displayedWeeks.push(w);
        }

        // Dynamic sums of filtered PnL rows
        const pnlFilteredTotals = filteredPnlRows.reduce((acc: any, r: any) => {
          acc.principalAmt += (r.principalAmt || 0);
          acc.totalCollAmt += (r.totalCollAmt || 0);
          acc.totalPrincipal += (r.totalPrincipal || 0);
          acc.totalInterest += (r.totalInterest || 0);
          acc.totalSavings += (r.totalSavings || 0);
          acc.totalCollected += (r.totalCollected || 0);
          acc.docCharge += (r.docCharge || 0);
          return acc;
        }, {
          principalAmt: 0,
          totalCollAmt: 0,
          totalPrincipal: 0,
          totalInterest: 0,
          totalSavings: 0,
          totalCollected: 0,
          docCharge: 0
        });

        // Dynamic week sums for displayed weeks
        const displayedWeekSums: Record<number, { p: number; i: number; s: number; tot: number }> = {};
        displayedWeeks.forEach(w => {
          displayedWeekSums[w] = { p: 0, i: 0, s: 0, tot: 0 };
        });
        filteredPnlRows.forEach((r: any) => {
          displayedWeeks.forEach(w => {
            const wk = r.weeks?.[w];
            if (wk) {
              displayedWeekSums[w].p += (wk.p || 0);
              displayedWeekSums[w].i += (wk.i || 0);
              displayedWeekSums[w].s += (wk.s || 0);
              displayedWeekSums[w].tot += (wk.tot || 0);
            }
          });
        });

        const totalFilteredExpenses = filteredExpenseRows.reduce((sum: number, e: any) => sum + (e.amount || 0), 0);
        const totalPnlPages = pnlPageSize === 'ALL' ? 1 : Math.max(1, Math.ceil(sortedPnlRows.length / pnlPageSize));
        const safePnlPage = Math.min(pnlPage, totalPnlPages);
        const visiblePnlRows = pnlPageSize === 'ALL'
          ? sortedPnlRows
          : sortedPnlRows.slice((safePnlPage - 1) * pnlPageSize, safePnlPage * pnlPageSize);
        const hasPnlRegisterFilter = plDayFilter !== 'ALL' || plSearch.trim() !== '';

        return (
          <div className="space-y-6">
            {/* Controls Bar: All-Time vs Range & Export Actions */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 glass-card p-3.5 rounded-2xl">
              <div className="flex flex-wrap items-center gap-3">
                <div>
                  <h3 className="text-sm font-black text-stone-900">Profit &amp; Loss Financial Statement &amp; Ledgers</h3>
                  <p className="text-xs text-stone-500">
                    Operating revenues, weekly collections register, documentation fees, and operational expenditure
                    {plIsRangeMode && plData?.totals
                      ? ` • ${plData.totals.disbursedInPeriodCount || 0} Loans Disbursed (₹${(plData.totals.totalPrinDisbursed || 0).toLocaleString('en-IN')}) in Range`
                      : ''}
                  </p>
                </div>

                {/* Show Filters */}
                <ShowFilterBar
                  staffList={staffUsersData?.users || []}
                  staffValue={reportStaffFilter}
                  onStaffChange={(val) => { setReportStaffFilter(val); setPnlPage(1); }}
                />

                {/* Range Toggle */}
                <div className="flex items-center bg-[#dcebe0] dark:bg-[#0d1d14] p-1 rounded-xl border border-[#cde0d3] dark:border-[#244733]">
                  <button
                    type="button"
                    onClick={() => { setPlScopeMode('ALL_TIME'); setPnlPage(1); }}
                    className={`px-3 py-1 rounded-lg text-xs font-bold transition cursor-pointer ${
                      plScopeMode === 'ALL_TIME'
                        ? 'bg-[#1f6337] dark:bg-emerald-600/35 text-white dark:!text-[#ecc26a] border border-transparent dark:border-[#ecc26a]/40 shadow-xs'
                        : 'text-stone-700 dark:!text-stone-300 hover:text-stone-900 dark:hover:!text-white'
                    }`}
                  >
                    All-Time
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPlScopeMode('RANGE');
                      setPlStartDate('');
                      setPlEndDate('');
                      setPnlPage(1);
                    }}
                    className={`px-3 py-1 rounded-lg text-xs font-bold transition cursor-pointer ${
                      plScopeMode === 'RANGE'
                        ? 'bg-[#1f6337] dark:bg-emerald-600/35 text-white dark:!text-[#ecc26a] border border-transparent dark:border-[#ecc26a]/40 shadow-xs'
                        : 'text-stone-700 dark:!text-stone-300 hover:text-stone-900 dark:hover:!text-white'
                    }`}
                  >
                    Date-to-Date Range
                  </button>
                </div>

                {plIsRangeMode && (
                  <DateRangeConfirmBar
                    startDate={plStartDate}
                    endDate={plEndDate}
                    onApply={(from, to) => {
                      setPlStartDate(from);
                      setPlEndDate(to);
                      setPnlPage(1);
                    }}
                  />
                )}
              </div>

              {/* Action Buttons: Export P&L Full Workbook + Export Expenses */}
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  onClick={() => handleExport('profit-loss/export', {
                    ...(plIsRangeMode ? { startDate: plStartDate, endDate: plEndDate } : {}),
                    dayFilter: plDayFilter !== 'ALL' ? plDayFilter : undefined,
                    search: plSearch.trim() || undefined,
                    expenseCategory: plExpenseCategory !== 'ALL' ? plExpenseCategory : undefined,
                    expenseSearch: plExpenseSearch.trim() || undefined,
                    sortBy: pnlSortCol,
                    sortDir: pnlSortDir
                  }, 'profit_loss_workbook')}
                  disabled={!plQueryReady || exportLoading === 'profit-loss/export'}
                  className="inline-flex items-center gap-2 px-3.5 py-2 bg-gradient-to-r from-emerald-800 to-stone-900 text-emerald-200 hover:text-white border border-emerald-700/60 rounded-xl text-xs font-bold shadow-md shadow-stone-900/20 hover:from-emerald-700 hover:to-stone-800 transition cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Download className="w-3.5 h-3.5 text-emerald-400" />
                  <span>{exportLoading === 'profit-loss/export' ? 'Exporting...' : 'Export P&L Workbook'}</span>
                </button>

                <button
                  onClick={() => handleExport('expenses/export', {
                    ...(plIsRangeMode ? { startDate: plStartDate, endDate: plEndDate } : {}),
                    expenseCategory: plExpenseCategory !== 'ALL' ? plExpenseCategory : undefined,
                    expenseSearch: plExpenseSearch.trim() || undefined
                  }, 'expenses_register')}
                  disabled={!plQueryReady || exportLoading === 'expenses/export'}
                  className="inline-flex items-center gap-2 px-3.5 py-2 bg-gradient-to-r from-emerald-800 to-stone-900 text-emerald-200 hover:text-white border border-emerald-700/60 rounded-xl text-xs font-bold shadow-md shadow-stone-900/20 hover:from-emerald-700 hover:to-stone-800 transition cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Download className="w-3.5 h-3.5 text-emerald-400" />
                  <span>{exportLoading === 'expenses/export' ? 'Exporting...' : 'Export Expenses'}</span>
                </button>
              </div>
            </div>

            {!plQueryReady ? (
              <div className="glass-card p-10 rounded-2xl text-center space-y-2">
                <Calendar className="w-8 h-8 text-amber-600 dark:text-amber-400 mx-auto opacity-80" />
                <p className="text-sm font-black text-stone-900 dark:text-stone-100">
                  {plScopeMode === 'NONE'
                    ? 'Select All-Time or Date-to-Date Range above'
                    : 'Enter From Date and To Date, then click ✓'}
                </p>
                <p className="text-xs text-stone-500 dark:text-stone-400">
                  {plScopeMode === 'NONE'
                    ? 'Profit & Loss data will load only after you choose an option.'
                    : 'Both dates start empty (dd-mm-yyyy). Choose your dates and click the green tick to load.'}
                </p>
              </div>
            ) : (
            <>

            {/* P&L Top Cards */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              {isPlLoading ? (
                <GlassStatCardSkeleton count={4} variant="metric" />
              ) : (
                <>
                  <div className="glass-card p-4 rounded-2xl">
                    <p className="text-[10px] font-bold text-stone-500 dark:text-stone-300 uppercase tracking-wider">Total Operating Revenue</p>
                    <p className="text-xl font-black text-emerald-700 dark:text-emerald-400 mt-0.5">
                      ₹{(plData?.revenue?.totalRevenue || 0).toLocaleString('en-IN')}
                    </p>
                    <span className="text-[10px] text-stone-500 dark:text-stone-300 font-medium">
                      Interest ₹{(plData?.revenue?.interestEarned || 0).toLocaleString('en-IN')} + Doc ₹{(plData?.revenue?.docCharges || 0).toLocaleString('en-IN')}
                    </span>
                  </div>

                  <div className="glass-card p-4 rounded-2xl">
                    <p className="text-[10px] font-bold text-stone-500 dark:text-stone-300 uppercase tracking-wider">Total Operating Expenses</p>
                    <p className="text-xl font-black text-rose-700 dark:text-rose-400 mt-0.5">
                      ₹{(plData?.expenses?.totalExpenses || 0).toLocaleString('en-IN')}
                    </p>
                    <span className="text-[10px] text-stone-500 dark:text-stone-300 font-medium">Travel, fuel, rent, salaries &amp; allowances</span>
                  </div>

                  <div className="glass-card p-4 rounded-2xl">
                    <p className="text-[10px] font-bold text-stone-500 dark:text-stone-300 uppercase tracking-wider">Net Operating Profit</p>
                    <p className={`text-xl font-black mt-0.5 ${(plData?.netProfit || 0) >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'}`}>
                      {formatSignedInr(plData?.netProfit)}
                    </p>
                    <span className="text-[10px] text-emerald-800 dark:text-emerald-300 font-bold">
                      {(plData?.summary?.badDebtCount || 0) > 0
                        ? `After Bad Debts (${plData.summary.badDebtCount}): ${formatSignedInr(plData.summary.netProfitAfterBadDebt)}`
                        : 'Surplus after all overheads'}
                    </span>
                  </div>

                  <div className="glass-card p-4 rounded-2xl">
                    <p className="text-[10px] font-bold text-stone-500 dark:text-stone-300 uppercase tracking-wider">
                      {plIsRangeMode ? 'Period Disbursements / Margin' : 'Operating Margin'}
                    </p>
                    <p className="text-xl font-black text-[#164b29] dark:text-amber-400 mt-0.5">
                      {plData?.profitMargin || 0}%
                    </p>
                    <span className="text-[10px] text-stone-500 dark:text-stone-300 font-medium">
                      {plData?.totals?.disbursedInPeriodCount || 0} New Loans • ₹{(plData?.totals?.totalPrinDisbursed || 0).toLocaleString('en-IN')} Given
                    </span>
                  </div>
                </>
              )}
            </div>

            {/* View Mode Switcher */}
            <div className="flex items-center gap-2 p-1.5 bg-[#edf5ef] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-2xl w-fit flex-wrap">
              <button
                type="button"
                onClick={() => setPlViewMode('REGISTER')}
                className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
                  plViewMode === 'REGISTER'
                    ? 'bg-[#1f6337] dark:bg-emerald-600/35 text-white dark:!text-[#ecc26a] border border-transparent dark:border-[#ecc26a]/40 shadow-xs'
                    : 'text-stone-700 dark:!text-stone-300 hover:text-stone-900 dark:hover:!text-white'
                }`}
              >
                <BookOpen className="w-4 h-4 text-amber-400" />
                <span>Loan P&amp;L Register ({filteredPnlRows.length})</span>
              </button>

              <button
                type="button"
                onClick={() => setPlViewMode('EXPENSES')}
                className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
                  plViewMode === 'EXPENSES'
                    ? 'bg-[#1f6337] dark:bg-emerald-600/35 text-white dark:!text-[#ecc26a] border border-transparent dark:border-[#ecc26a]/40 shadow-xs'
                    : 'text-stone-700 dark:!text-stone-300 hover:text-stone-900 dark:hover:!text-white'
                }`}
              >
                <Receipt className="w-4 h-4 text-amber-400" />
                <span>Operational Expenses ({filteredExpenseRows.length})</span>
              </button>

              <button
                type="button"
                onClick={() => setPlViewMode('STATEMENT')}
                className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
                  plViewMode === 'STATEMENT'
                    ? 'bg-[#1f6337] dark:bg-emerald-600/35 text-white dark:!text-[#ecc26a] border border-transparent dark:border-[#ecc26a]/40 shadow-xs'
                    : 'text-stone-700 dark:!text-stone-300 hover:text-stone-900 dark:hover:!text-white'
                }`}
              >
                <TrendingUp className="w-4 h-4 text-amber-400" />
                <span>Executive P&amp;L Statement</span>
              </button>
            </div>

            {/* VIEW 1: LOAN P&L REGISTER (Template Matching) */}
            {plViewMode === 'REGISTER' && (
              <div className="space-y-4">
                <div className="glass-card rounded-2xl overflow-hidden">
                  {/* Search & Week Filter Header */}
                  <div className="p-3 bg-[#edf5ef] border-b border-[#cde0d3] flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2 flex-1 min-w-[260px]">
                      <Search className="w-4 h-4 text-stone-500" />
                      <input
                        type="text"
                        placeholder="Search by customer name, group, date..."
                        value={plSearch}
                        onChange={(e) => { setPlSearch(e.target.value); setPnlPage(1); }}
                        className="w-full px-3 py-1.5 bg-white border border-[#cde0d3] rounded-xl text-xs font-medium text-stone-900 focus:outline-none focus:border-emerald-600 shadow-2xs"
                      />
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      {/* Day Filter */}
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] font-bold text-stone-600">Day:</span>
                        <select
                          value={plDayFilter}
                          onChange={(e) => { setPlDayFilter(e.target.value); setPnlPage(1); }}
                          className="px-3 py-1.5 bg-white border border-[#cde0d3] rounded-xl text-xs font-bold text-stone-800 focus:outline-none focus:border-emerald-600 cursor-pointer shadow-2xs"
                        >
                          <option value="ALL">All Days</option>
                          <option value="MONDAY">MONDAY</option>
                          <option value="TUESDAY">TUESDAY</option>
                          <option value="WEDNESDAY">WEDNESDAY</option>
                          <option value="THURSDAY">THURSDAY</option>
                          <option value="FRIDAY">FRIDAY</option>
                          <option value="SATURDAY">SATURDAY</option>
                          <option value="MONTHLY">MONTHLY</option>
                        </select>
                      </div>

                      {/* Week Range Filter */}
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] font-bold text-stone-600">
                          {plData?.weekMode === 'CALENDAR_RANGE' ? 'Range Weeks:' : 'Weeks:'}
                        </span>
                        <select
                          value={effectiveWeekRange}
                          onChange={(e) => setPlWeekRange(e.target.value)}
                          className="px-3 py-1.5 bg-white border border-[#cde0d3] rounded-xl text-xs font-bold text-stone-800 focus:outline-none focus:border-emerald-600 cursor-pointer shadow-2xs"
                        >
                          {weekChunkOptions.map((chunk) => (
                            <option key={chunk.value} value={chunk.value}>
                              {chunk.label}
                            </option>
                          ))}
                          {maxAvailableWeeks > 15 && (
                            <option value="ALL">All Weeks (1 – {maxAvailableWeeks})</option>
                          )}
                        </select>
                      </div>

                      {/* Rows Per Page */}
                      <div className="flex items-center gap-1">
                        {([50, 100, 'ALL'] as (number | 'ALL')[]).map((sz) => (
                          <button
                            key={sz}
                            type="button"
                            onClick={() => { setPnlPageSize(sz); setPnlPage(1); }}
                            className={`px-2 py-1 rounded-lg text-[10px] font-bold transition cursor-pointer ${
                              pnlPageSize === sz
                                ? 'bg-[#1f6337] dark:bg-emerald-600/35 text-white dark:!text-[#ecc26a] border border-transparent dark:border-[#ecc26a]/40'
                                : 'bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] text-stone-600 dark:!text-stone-300'
                            }`}
                          >
                            {sz === 'ALL' ? `All (${filteredPnlRows.length})` : sz}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                  {hasPnlRegisterFilter && (
                    <div className="px-3.5 py-2 bg-emerald-50/90 dark:bg-emerald-950/30 border-b border-[#cde0d3] text-[11px] font-semibold text-emerald-950 dark:text-emerald-300 flex items-center justify-between flex-wrap gap-2">
                      <span>
                        Showing filtered subtotal for <strong>{filteredPnlRows.length}</strong> of <strong>{plData?.pnlRows?.length || 0}</strong> listed loans • Top KPI cards reflect full period P&amp;L.
                      </span>
                      <button
                        type="button"
                        onClick={() => { setPlDayFilter('ALL'); setPlSearch(''); setPnlPage(1); }}
                        className="text-[10px] font-bold underline hover:opacity-80 cursor-pointer"
                      >
                        Clear Table Filters
                      </button>
                    </div>
                  )}

                  {/* Full Ledger Table with 2-Row Header */}
                  <div className="overflow-x-auto max-h-[640px] overflow-y-auto">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead className="bg-[#f2f8f4] dark:bg-[#173122] text-[#164b29] dark:text-stone-100 font-bold uppercase tracking-wider sticky top-0 z-20 shadow-xs">
                        {/* Row 1 Headers */}
                        <tr className="border-b border-[#dcebe0]">
                          <th className="px-3 py-2 border-r border-[#dcebe0] sticky left-0 bg-[#f2f8f4] dark:bg-[#173122] z-30" rowSpan={2}>
                            <button
                              type="button"
                              onClick={() => handlePnlSort('sNo')}
                              className="flex items-center gap-1 hover:text-[#1f6337] cursor-pointer w-full text-left font-bold"
                              title="Sort by Serial Number (Front/Reverse)"
                            >
                              <span>S.No</span>
                              {pnlSortCol === 'sNo' ? (
                                pnlSortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                              ) : (
                                <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                              )}
                            </button>
                          </th>
                          <th className="px-2 py-2 border-r border-[#dcebe0] min-w-[75px] text-center" rowSpan={2}>
                            <button
                              type="button"
                              onClick={() => handlePnlSort('groupCode')}
                              className="flex items-center justify-center gap-1 hover:text-[#1f6337] cursor-pointer w-full text-center font-bold"
                              title="Sort by Group Number (Front/Reverse)"
                            >
                              <span>Group No</span>
                              {pnlSortCol === 'groupCode' ? (
                                pnlSortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                              ) : (
                                <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                              )}
                            </button>
                          </th>
                          <th className="px-3 py-2 border-r border-[#dcebe0] min-w-[150px]" rowSpan={2}>
                            <button
                              type="button"
                              onClick={() => handlePnlSort('customerName')}
                              className="flex items-center gap-1 hover:text-[#1f6337] cursor-pointer w-full text-left font-bold"
                              title="Sort by Customer Name (Front/Reverse)"
                            >
                              <span>Name</span>
                              {pnlSortCol === 'customerName' ? (
                                pnlSortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                              ) : (
                                <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                              )}
                            </button>
                          </th>
                          <th className="px-3 py-2 border-r border-[#dcebe0] min-w-[140px]" rowSpan={2}>
                            <button
                              type="button"
                              onClick={() => handlePnlSort('groupName')}
                              className="flex items-center gap-1 hover:text-[#1f6337] cursor-pointer w-full text-left font-bold"
                              title="Sort by Group Name (Front/Reverse)"
                            >
                              <span>Group Name</span>
                              {pnlSortCol === 'groupName' ? (
                                pnlSortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                              ) : (
                                <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                              )}
                            </button>
                          </th>
                          <th className="px-3 py-2 border-r border-[#dcebe0] min-w-[90px]" rowSpan={2}>
                            <button
                              type="button"
                              onClick={() => handlePnlSort('loanDate')}
                              className="flex items-center gap-1 hover:text-[#1f6337] cursor-pointer w-full text-left font-bold"
                              title="Sort by Loan Date (Front/Reverse)"
                            >
                              <span>Loan Date</span>
                              {pnlSortCol === 'loanDate' ? (
                                pnlSortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                              ) : (
                                <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                              )}
                            </button>
                          </th>
                          <th className="px-3 py-2 border-r border-[#dcebe0]" rowSpan={2}>
                            <button
                              type="button"
                              onClick={() => handlePnlSort('collectionDay')}
                              className="flex items-center gap-1 hover:text-[#1f6337] cursor-pointer w-full text-left font-bold"
                              title="Sort by Collection Day (Front/Reverse)"
                            >
                              <span>Coll Day</span>
                              {pnlSortCol === 'collectionDay' ? (
                                pnlSortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                              ) : (
                                <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                              )}
                            </button>
                          </th>
                          {displayedWeeks.map(w => (
                            <th key={`h1-w-${w}`} colSpan={4} className="px-2 py-1 text-center border-r border-[#dcebe0] bg-amber-100/60 dark:bg-amber-950/50 font-black text-amber-950 dark:text-amber-200">
                              <span>{w} WEEK</span>
                              {plData?.weekMode === 'CALENDAR_RANGE' && plData?.weekRanges?.[w] && (
                                <span className="block text-[9px] font-semibold text-amber-800 dark:text-amber-300/80 whitespace-nowrap">
                                  {plData.weekRanges[w]}
                                </span>
                              )}
                            </th>
                          ))}
                          <th className="px-3 py-2 text-right border-r border-[#dcebe0] min-w-[110px]" rowSpan={2}>
                            <button
                              type="button"
                              onClick={() => handlePnlSort('principalAmt', 'desc')}
                              className="inline-flex items-center justify-end gap-1 hover:text-[#1f6337] cursor-pointer w-full font-bold"
                            >
                              <span>Listed Loans Prin.</span>
                              {pnlSortCol === 'principalAmt' ? (
                                pnlSortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                              ) : (
                                <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                              )}
                            </button>
                          </th>
                          <th className="px-3 py-2 text-right border-r border-[#dcebe0] min-w-[110px]" rowSpan={2}>
                            <button
                              type="button"
                              onClick={() => handlePnlSort('totalCollAmt', 'desc')}
                              className="inline-flex items-center justify-end gap-1 hover:text-[#1f6337] cursor-pointer w-full font-bold"
                            >
                              <span>Total Coll Amt</span>
                              {pnlSortCol === 'totalCollAmt' ? (
                                pnlSortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                              ) : (
                                <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                              )}
                            </button>
                          </th>
                          <th colSpan={4} className="px-2 py-1 text-center border-r border-[#dcebe0] bg-emerald-100 dark:bg-emerald-950/60 font-black text-emerald-950 dark:text-emerald-200">
                            <span>TOTAL</span>
                            <span className="block text-[9px] font-semibold opacity-80">(All {maxAvailableWeeks} Wks)</span>
                          </th>
                          <th className="px-3 py-2 text-right bg-amber-50 dark:bg-amber-950/50 text-amber-900 dark:text-amber-200 min-w-[120px]" rowSpan={2}>
                            <button
                              type="button"
                              onClick={() => handlePnlSort('docCharge', 'desc')}
                              className="inline-flex items-center justify-end gap-1 hover:text-[#1f6337] cursor-pointer w-full font-bold"
                            >
                              <span>Document Charge</span>
                              {pnlSortCol === 'docCharge' ? (
                                pnlSortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                              ) : (
                                <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                              )}
                            </button>
                          </th>
                        </tr>

                        {/* Row 2 Subheaders */}
                        <tr className="text-[10px] text-stone-600 dark:text-stone-300 bg-[#edf5ef] dark:bg-[#163322] border-b border-[#cde0d3]">
                          {displayedWeeks.map(w => (
                            <React.Fragment key={`h2-w-${w}`}>
                              {([
                                { f: 'p', lbl: 'Prin', cls: '' },
                                { f: 'i', lbl: 'Int', cls: '' },
                                { f: 's', lbl: 'Sav', cls: '' },
                                { f: 'tot', lbl: 'Tot', cls: 'font-bold text-amber-950 dark:text-amber-200 bg-amber-50/60 dark:bg-amber-950/40 border-[#cde0d3]' }
                              ] as const).map(({ f, lbl, cls }) => {
                                const wKey = `w:${w}:${f}`;
                                return (
                                  <th
                                    key={wKey}
                                    onClick={() => handlePnlSort(wKey, 'desc')}
                                    className={`px-1.5 py-1 text-right border-r border-[#dcebe0] cursor-pointer select-none hover:bg-black/5 dark:hover:bg-white/10 ${cls}`}
                                    title={`Sort by Week ${w} ${lbl}`}
                                  >
                                    <span className="inline-flex items-center justify-end gap-0.5">
                                      <span>{lbl}</span>
                                      {pnlSortCol === wKey && (pnlSortDir === 'asc' ? <ArrowUp className="w-2.5 h-2.5 text-amber-700" /> : <ArrowDown className="w-2.5 h-2.5 text-amber-700" />)}
                                    </span>
                                  </th>
                                );
                              })}
                            </React.Fragment>
                          ))}
                          {([
                            { col: 'totalPrincipal', lbl: 'Principal', cls: 'bg-emerald-50 dark:bg-emerald-950/40' },
                            { col: 'totalInterest', lbl: 'Interest', cls: 'bg-emerald-50 dark:bg-emerald-950/40' },
                            { col: 'totalSavings', lbl: 'Savings', cls: 'bg-emerald-50 dark:bg-emerald-950/40' },
                            { col: 'totalCollected', lbl: 'Total', cls: 'bg-emerald-100 dark:bg-emerald-950/60 font-black text-emerald-950 dark:text-emerald-200 border-[#cde0d3]' }
                          ] as const).map(({ col, lbl, cls }) => (
                            <th
                              key={col}
                              onClick={() => handlePnlSort(col, 'desc')}
                              className={`px-2 py-1 text-right border-r border-[#dcebe0] cursor-pointer select-none hover:bg-emerald-200/50 dark:hover:bg-emerald-900/50 ${cls}`}
                              title={`Sort by TOTAL ${lbl}`}
                            >
                              <span className="inline-flex items-center justify-end gap-1">
                                <span>{lbl}</span>
                                {pnlSortCol === col ? (
                                  pnlSortDir === 'asc' ? <ArrowUp className="w-2.5 h-2.5 text-emerald-700" /> : <ArrowDown className="w-2.5 h-2.5 text-emerald-700" />
                                ) : (
                                  <ArrowUpDown className="w-2.5 h-2.5 opacity-30 hover:opacity-100" />
                                )}
                              </span>
                            </th>
                          ))}
                        </tr>
                      </thead>

                      <tbody className="divide-y divide-[#dcebe0] bg-white dark:bg-[#112419] font-mono text-[11px]">
                        {isPlLoading ? (
                          <GlassTableSkeleton
                            rows={6}
                            columns={11 + displayedWeeks.length * 4}
                            density="compact"
                            hasActionColumn={false}
                          />
                        ) : visiblePnlRows.length === 0 ? (
                          <tr>
                            <td colSpan={11 + displayedWeeks.length * 4} className="p-8 text-center text-stone-500 font-sans">
                              No loan records found matching the selected filter.
                            </td>
                          </tr>
                        ) : (
                          visiblePnlRows.map((row: any, idx: number) => (
                            <tr key={row.loanId || idx} className="group hover:bg-amber-50/40 dark:hover:bg-[#173122] transition">
                              <td className="px-3 py-2 text-stone-500 border-r border-[#dcebe0] sticky left-0 z-10 bg-white dark:bg-[#112419] group-hover:bg-amber-50 dark:group-hover:bg-[#173122]">
                                <span className="text-stone-500 dark:!text-stone-400">
                                  {pnlSortCol === 'sNo' && pnlSortDir === 'desc' ? row.sNo : (safePnlPage - 1) * (pnlPageSize === 'ALL' ? sortedPnlRows.length : pnlPageSize) + idx + 1}
                                </span>
                              </td>
                              <td className="px-2 py-2 text-center border-r border-[#dcebe0] font-bold font-sans">
                                <span className="text-amber-900 dark:!text-amber-300">{formatShortGroupCode(row.groupCode) || '-'}</span>
                              </td>
                              <td className="px-3 py-2 font-bold font-sans text-stone-900 border-r border-[#dcebe0] whitespace-nowrap">
                                {row.customerName}
                              </td>
                              <td className="px-3 py-2 font-sans text-stone-700 border-r border-[#dcebe0] whitespace-nowrap">
                                {row.groupName}
                              </td>
                              <td className="px-3 py-2 text-stone-600 border-r border-[#dcebe0] whitespace-nowrap">
                                {row.loanDate}
                              </td>
                              <td className="px-3 py-2 font-bold text-stone-800 border-r border-[#dcebe0]">
                                {row.collectionDay}
                              </td>

                              {/* Weeks Columns */}
                              {displayedWeeks.map(w => {
                                const wk = row.weeks?.[w];
                                return (
                                  <React.Fragment key={`cell-${row.loanId}-w${w}`}>
                                    <td className="px-1.5 py-2 text-right border-r border-[#dcebe0]">
                                      <span className="text-stone-600 dark:!text-stone-300">{wk?.p ? wk.p.toLocaleString('en-IN') : '-'}</span>
                                    </td>
                                    <td className="px-1.5 py-2 text-right border-r border-[#dcebe0]">
                                      <span className="text-amber-800 dark:!text-amber-300">{wk?.i ? wk.i.toLocaleString('en-IN') : '-'}</span>
                                    </td>
                                    <td className="px-1.5 py-2 text-right border-r border-[#dcebe0]">
                                      <span className="text-emerald-700 dark:!text-emerald-400">{wk?.s ? wk.s.toLocaleString('en-IN') : '-'}</span>
                                    </td>
                                    <td className="px-1.5 py-2 text-right border-r border-[#cde0d3] font-bold bg-amber-50/30 dark:bg-amber-950/25">
                                      <span className="text-amber-950 dark:!text-amber-200">{wk?.tot ? wk.tot.toLocaleString('en-IN') : '-'}</span>
                                    </td>
                                  </React.Fragment>
                                );
                              })}

                              {/* Summary Columns */}
                              <td className="px-3 py-2 text-right border-r border-[#dcebe0] font-bold text-stone-900">
                                ₹{(row.principalAmt || 0).toLocaleString('en-IN')}
                              </td>
                              <td className="px-3 py-2 text-right border-r border-[#dcebe0] font-bold text-stone-900">
                                ₹{(row.totalCollAmt || 0).toLocaleString('en-IN')}
                              </td>
                              <td className="px-2 py-2 text-right border-r border-[#dcebe0] text-stone-800 bg-emerald-50/20 dark:bg-emerald-950/20">
                                ₹{(row.totalPrincipal || 0).toLocaleString('en-IN')}
                              </td>
                              <td className="px-2 py-2 text-right border-r border-[#dcebe0] font-bold bg-emerald-50/20 dark:bg-emerald-950/20">
                                <span className="text-amber-900 dark:!text-amber-300">₹{(row.totalInterest || 0).toLocaleString('en-IN')}</span>
                              </td>
                              <td className="px-2 py-2 text-right border-r border-[#dcebe0] bg-emerald-50/20 dark:bg-emerald-950/20">
                                <span className="text-emerald-800 dark:!text-emerald-300">₹{(row.totalSavings || 0).toLocaleString('en-IN')}</span>
                              </td>
                              <td className="px-2 py-2 text-right border-r border-[#cde0d3] font-black bg-emerald-100/60 dark:bg-emerald-950/45">
                                <span className="text-emerald-950 dark:!text-emerald-200">₹{(row.totalCollected || 0).toLocaleString('en-IN')}</span>
                              </td>
                              <td className="px-3 py-2 text-right font-black bg-amber-50/60 dark:bg-amber-950/35">
                                <span className="text-amber-900 dark:!text-amber-300">₹{(row.docCharge || 0).toLocaleString('en-IN')}</span>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>

                      {/* Grand Totals Footer */}
                      <tfoot className="sticky bottom-0 bg-[#edf5ef] dark:bg-[#173122] border-t-2 border-[#cde0d3] font-black text-[#164b29] dark:text-stone-100 text-xs shadow-md">
                        <tr>
                          <td colSpan={6} className="px-4 py-3 border-r border-[#cde0d3] uppercase tracking-wider text-right bg-[#edf5ef] dark:bg-[#173122]">
                            GRAND TOTAL ({filteredPnlRows.length} Listed Loans):
                          </td>

                          {/* Weeks Sums */}
                          {displayedWeeks.map(w => {
                            const s = displayedWeekSums[w] || { p: 0, i: 0, s: 0, tot: 0 };
                            return (
                              <React.Fragment key={`tot-w${w}`}>
                                <td className="px-1.5 py-3 text-right border-r border-[#dcebe0] text-[10px]">
                                  {s.p ? s.p.toLocaleString('en-IN') : '-'}
                                </td>
                                <td className="px-1.5 py-3 text-right border-r border-[#dcebe0] text-[10px]">
                                  <span className="text-amber-800 dark:!text-amber-300">{s.i ? s.i.toLocaleString('en-IN') : '-'}</span>
                                </td>
                                <td className="px-1.5 py-3 text-right border-r border-[#dcebe0] text-[10px]">
                                  <span className="text-emerald-700 dark:!text-emerald-400">{s.s ? s.s.toLocaleString('en-IN') : '-'}</span>
                                </td>
                                <td className="px-1.5 py-3 text-right border-r border-[#cde0d3] text-[10px] font-black bg-amber-100/60 dark:bg-amber-950/45">
                                  {s.tot ? s.tot.toLocaleString('en-IN') : '-'}
                                </td>
                              </React.Fragment>
                            );
                          })}

                          {/* Grand Summary Columns */}
                          <td className="px-3 py-3 text-right border-r border-[#cde0d3] whitespace-nowrap">
                            ₹{pnlFilteredTotals.principalAmt.toLocaleString('en-IN')}
                          </td>
                          <td className="px-3 py-3 text-right border-r border-[#cde0d3] whitespace-nowrap">
                            ₹{pnlFilteredTotals.totalCollAmt.toLocaleString('en-IN')}
                          </td>
                          <td className="px-2 py-3 text-right border-r border-[#dcebe0] bg-emerald-100/40 dark:bg-emerald-950/35 whitespace-nowrap">
                            ₹{pnlFilteredTotals.totalPrincipal.toLocaleString('en-IN')}
                          </td>
                          <td className="px-2 py-3 text-right border-r border-[#dcebe0] bg-emerald-100/40 dark:bg-emerald-950/35 whitespace-nowrap">
                            <span className="text-amber-900 dark:!text-amber-300">₹{pnlFilteredTotals.totalInterest.toLocaleString('en-IN')}</span>
                          </td>
                          <td className="px-2 py-3 text-right border-r border-[#dcebe0] bg-emerald-100/40 dark:bg-emerald-950/35 whitespace-nowrap">
                            <span className="text-emerald-800 dark:!text-emerald-300">₹{pnlFilteredTotals.totalSavings.toLocaleString('en-IN')}</span>
                          </td>
                          <td className="px-2 py-3 text-right border-r border-[#cde0d3] bg-emerald-200/80 dark:bg-emerald-950/60 font-black whitespace-nowrap">
                            <span className="text-emerald-950 dark:!text-emerald-200">₹{pnlFilteredTotals.totalCollected.toLocaleString('en-IN')}</span>
                          </td>
                          <td className="px-3 py-3 text-right bg-amber-100/80 dark:bg-amber-950/55 font-black whitespace-nowrap">
                            <span className="text-amber-900 dark:!text-amber-200">₹{pnlFilteredTotals.docCharge.toLocaleString('en-IN')}</span>
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>

                  {/* Pagination Footer */}
                  {totalPnlPages > 1 && (
                    <div className="p-3 bg-[#f2f8f4] dark:bg-[#0d1d14] border-t border-[#cde0d3] flex items-center justify-between text-xs text-stone-600 dark:text-stone-300">
                      <span>
                        Showing {((safePnlPage - 1) * (pnlPageSize === 'ALL' ? sortedPnlRows.length : pnlPageSize)) + 1}–{Math.min(sortedPnlRows.length, safePnlPage * (pnlPageSize === 'ALL' ? sortedPnlRows.length : pnlPageSize))} of {sortedPnlRows.length} loans
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setPnlPage(p => Math.max(1, p - 1))}
                          disabled={safePnlPage <= 1}
                          className="px-3 py-1 rounded-lg bg-white dark:bg-[#173122] border border-[#cde0d3] font-bold disabled:opacity-40 cursor-pointer"
                        >
                          Prev
                        </button>
                        <span className="font-bold">Page {safePnlPage} / {totalPnlPages}</span>
                        <button
                          type="button"
                          onClick={() => setPnlPage(p => Math.min(totalPnlPages, p + 1))}
                          disabled={safePnlPage >= totalPnlPages}
                          className="px-3 py-1 rounded-lg bg-white dark:bg-[#173122] border border-[#cde0d3] font-bold disabled:opacity-40 cursor-pointer"
                        >
                          Next
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Bottom Realized Revenue Statement Card */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="glass-card p-4 rounded-2xl flex items-center justify-between">
                    <div>
                      <p className="text-[10px] font-bold text-stone-500 dark:text-stone-300 uppercase tracking-wider">
                        {hasPnlRegisterFilter ? 'FILTERED DOCUMENT CHARGE' : 'DOCUMENT CHARGE'}
                      </p>
                      <p className="text-lg font-black text-amber-900 dark:text-amber-400 mt-0.5">
                        ₹{pnlFilteredTotals.docCharge.toLocaleString('en-IN')}
                      </p>
                      <span className="text-[10px] text-stone-500 dark:text-stone-300">
                        {hasPnlRegisterFilter ? `Across ${filteredPnlRows.length} filtered loans` : 'Collected upfront at disbursement'}
                      </span>
                    </div>
                    <Coins className="w-8 h-8 text-amber-600/30 dark:text-amber-400/30" />
                  </div>

                  <div className="glass-card p-4 rounded-2xl flex items-center justify-between">
                    <div>
                      <p className="text-[10px] font-bold text-stone-500 dark:text-stone-300 uppercase tracking-wider">
                        {hasPnlRegisterFilter ? 'FILTERED INTEREST REALIZED' : 'INTEREST REALIZED'}
                      </p>
                      <p className="text-lg font-black text-emerald-700 dark:text-emerald-400 mt-0.5">
                        ₹{pnlFilteredTotals.totalInterest.toLocaleString('en-IN')}
                      </p>
                      <span className="text-[10px] text-stone-500 dark:text-stone-300">Repayment interest earned</span>
                    </div>
                    <TrendingUp className="w-8 h-8 text-emerald-600/30 dark:text-emerald-400/30" />
                  </div>

                  <div className="glass-card p-4 rounded-2xl border-emerald-400/50 dark:border-emerald-700/50 flex items-center justify-between">
                    <div>
                      <p className="text-[10px] font-black text-emerald-900 dark:text-emerald-300 uppercase tracking-wider">
                        {hasPnlRegisterFilter ? 'FILTERED INT & DOC CHARGE' : 'INT & DOCUMENT CHARGE'}
                      </p>
                      <p className="text-xl font-black text-emerald-800 dark:text-emerald-400 mt-0.5">
                        ₹{(pnlFilteredTotals.docCharge + pnlFilteredTotals.totalInterest).toLocaleString('en-IN')}
                      </p>
                      <span className="text-[10px] text-emerald-700 dark:text-emerald-300 font-bold">
                        {hasPnlRegisterFilter ? `Filtered Subtotal (${filteredPnlRows.length} Loans)` : 'Total Operating Revenue'}
                      </span>
                    </div>
                    <Wallet className="w-8 h-8 text-emerald-600/40 dark:text-emerald-400/40" />
                  </div>
                </div>
              </div>
            )}

            {/* VIEW 2: OPERATIONAL EXPENSES REGISTER */}
            {plViewMode === 'EXPENSES' && (
              <div className="space-y-4">
                <div className="glass-card rounded-2xl overflow-hidden">
                  {/* Search & Category Header */}
                  <div className="p-3 bg-[#edf5ef] border-b border-[#cde0d3] flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2 flex-1 min-w-[260px]">
                      <Search className="w-4 h-4 text-stone-500" />
                      <input
                        type="text"
                        placeholder="Search particulars, remarks, staff..."
                        value={plExpenseSearch}
                        onChange={(e) => setPlExpenseSearch(e.target.value)}
                        className="w-full px-3 py-1.5 bg-white border border-[#cde0d3] rounded-xl text-xs font-medium text-stone-900 focus:outline-none focus:border-emerald-600 shadow-2xs"
                      />
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[11px] font-bold text-stone-600">Category:</span>
                      <select
                        value={plExpenseCategory}
                        onChange={(e) => setPlExpenseCategory(e.target.value)}
                        className="px-3 py-1.5 bg-white border border-[#cde0d3] rounded-xl text-xs font-bold text-stone-800 focus:outline-none focus:border-emerald-600 cursor-pointer shadow-2xs"
                      >
                        <option value="ALL">All Particulars ({plData?.expenseRows?.length || 0})</option>
                        {distinctCategories.map((cat: string) => (
                          <option key={cat} value={cat}>{cat}</option>
                        ))}
                      </select>

                      <span className="text-xs font-bold text-stone-500 bg-[#dcebe0] dark:bg-[#0d1d14] px-2.5 py-1.5 rounded-xl border border-[#cde0d3]">
                        {filteredExpenseRows.length} Expenses
                      </span>
                    </div>
                  </div>

                  {/* Expenses Table */}
                  <div className="overflow-x-auto max-h-[640px] overflow-y-auto">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead className="bg-[#f2f8f4] dark:bg-[#173122] text-[#164b29] font-bold uppercase tracking-wider sticky top-0 z-10 border-b border-[#cde0d3] shadow-xs">
                        <tr>
                          <SortableTh label="S.No" sortKey="sNo" sortState={reportSorts.pnlExpenses || null} onSort={(k, d) => toggleReportSort('pnlExpenses', k, d)} className="px-3 py-2.5 border-r border-[#dcebe0] w-14" />
                          <SortableTh label="Date" sortKey="date" sortState={reportSorts.pnlExpenses || null} onSort={(k, d) => toggleReportSort('pnlExpenses', k, d)} className="py-2.5 border-r border-[#dcebe0] w-28" defaultDir="desc" />
                          <SortableTh label="Particulars" sortKey="particulars" sortState={reportSorts.pnlExpenses || null} onSort={(k, d) => toggleReportSort('pnlExpenses', k, d)} className="py-2.5 border-r border-[#dcebe0] min-w-[200px]" />
                          <SortableTh label="Amt (₹)" sortKey="amount" sortState={reportSorts.pnlExpenses || null} onSort={(k, d) => toggleReportSort('pnlExpenses', k, d)} align="right" className="py-2.5 border-r border-[#dcebe0] w-36" defaultDir="desc" />
                          <SortableTh label="Remarks / Narration" sortKey="remarks" sortState={reportSorts.pnlExpenses || null} onSort={(k, d) => toggleReportSort('pnlExpenses', k, d)} className="py-2.5 min-w-[250px]" />
                          <SortableTh label="Staff / Method" sortKey="staffName" sortState={reportSorts.pnlExpenses || null} onSort={(k, d) => toggleReportSort('pnlExpenses', k, d)} className="px-3 py-2.5 text-stone-600 w-28" />
                        </tr>
                      </thead>

                      <tbody className="divide-y divide-[#dcebe0] bg-white dark:bg-[#112419] text-xs">
                        {filteredExpenseRows.length === 0 ? (
                          <tr>
                            <td colSpan={6} className="p-8 text-center text-stone-500">
                              No operational expense records found matching the filter.
                            </td>
                          </tr>
                        ) : (
                          filteredExpenseRows.map((e: any, idx: number) => (
                            <tr key={e.id || idx} className="hover:bg-rose-50/30 dark:hover:bg-rose-950/20 transition">
                              <td className="px-3 py-2 text-stone-500 border-r border-[#dcebe0] font-mono">
                                {e._sNo ?? idx + 1}
                              </td>
                              <td className="px-4 py-2 font-mono text-stone-800 border-r border-[#dcebe0] whitespace-nowrap">
                                {e.date}
                              </td>
                              <td className="px-4 py-2 font-black text-stone-900 border-r border-[#dcebe0]">
                                {e.particulars}
                              </td>
                              <td className="px-4 py-2 font-mono font-black text-right border-r border-[#dcebe0]">
                                <span className="text-rose-700 dark:!text-rose-400">₹{(e.amount || 0).toLocaleString('en-IN')}</span>
                              </td>
                              <td className="px-4 py-2 text-stone-600">
                                {e.remarks || '-'}
                              </td>
                              <td className="px-3 py-2 text-[10px] text-stone-500 font-medium">
                                {e.staffName || e.paymentMethod || 'CASH'}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>

                      {/* Grand Total Row */}
                      <tfoot className="sticky bottom-0 bg-[#edf5ef] dark:bg-[#173122] border-t-2 border-[#cde0d3] font-black text-rose-950 dark:text-rose-300 text-xs shadow-md">
                        <tr>
                          <td colSpan={3} className="px-4 py-3 uppercase tracking-wider text-right border-r border-[#cde0d3]">
                            TOTAL OPERATIONAL EXPENSES:
                          </td>
                          <td className="px-4 py-3 font-mono font-black text-right text-rose-800 dark:text-rose-400 border-r border-[#cde0d3] text-sm">
                            ₹{totalFilteredExpenses.toLocaleString('en-IN')}
                          </td>
                          <td colSpan={2} className="px-4 py-3 text-stone-600 text-[11px] font-medium">
                            Across {filteredExpenseRows.length} vouchers / entries
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {/* VIEW 3: EXECUTIVE FINANCIAL STATEMENT */}
            {plViewMode === 'STATEMENT' && (
              <div className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {/* Revenue Column */}
                <div className="glass-card rounded-2xl overflow-hidden">
                  <div className="p-4 bg-emerald-50 dark:bg-emerald-950/40 border-b border-emerald-200 dark:border-emerald-800/40 flex items-center justify-between">
                    <h4 className="text-sm font-black text-emerald-950 dark:text-emerald-300 uppercase tracking-wide">
                      Operating Inflows &amp; Revenue
                    </h4>
                    <span className="font-mono font-black text-emerald-800 dark:text-emerald-300 text-sm">
                      ₹{(plData?.revenue?.totalRevenue || 0).toLocaleString('en-IN')}
                    </span>
                  </div>
                  <div className="p-4 space-y-3 text-xs">
                    <div className="flex justify-between items-center py-2 border-b border-[#dcebe0]">
                      <div>
                        <span className="font-bold text-stone-900 block">Documentation &amp; Processing Fees</span>
                        <span className="text-[10px] text-stone-500">Collected upfront at loan disbursement</span>
                      </div>
                      <span className="font-mono font-black text-stone-900 text-sm">
                        ₹{(plData?.revenue?.docCharges || 0).toLocaleString('en-IN')}
                      </span>
                    </div>

                    <div className="flex justify-between items-center py-2 border-b border-[#dcebe0]">
                      <div>
                        <span className="font-bold text-stone-900 block">Repayment Interest Realized</span>
                        <span className="text-[10px] text-stone-500">Interest collected from weekly repayments</span>
                      </div>
                      <span className="font-mono font-black text-emerald-700 dark:text-emerald-400 text-sm">
                        ₹{(plData?.revenue?.interestEarned || 0).toLocaleString('en-IN')}
                      </span>
                    </div>

                    <div className="flex justify-between items-center pt-2 font-black text-emerald-950 dark:text-emerald-300 text-sm">
                      <span>TOTAL OPERATING REVENUE</span>
                      <span>₹{(plData?.revenue?.totalRevenue || 0).toLocaleString('en-IN')}</span>
                    </div>
                  </div>
                </div>

                {/* Expenses Column */}
                <div className="glass-card rounded-2xl overflow-hidden">
                  <div className="p-4 bg-rose-50 dark:bg-rose-950/40 border-b border-rose-200 dark:border-rose-800/40 flex items-center justify-between">
                    <h4 className="text-sm font-black text-rose-950 dark:text-rose-300 uppercase tracking-wide">
                      Operating Outflows &amp; Expenditure
                    </h4>
                    <span className="font-mono font-black text-rose-800 dark:text-rose-300 text-sm">
                      ₹{(plData?.expenses?.totalExpenses || 0).toLocaleString('en-IN')}
                    </span>
                  </div>
                  <div className="p-4 space-y-3 text-xs">
                    <div className="flex justify-between items-center py-2 border-b border-[#dcebe0]">
                      <div>
                        <span className="font-bold text-stone-900 block">Route Travel &amp; Fuel Claims</span>
                        <span className="text-[10px] text-stone-500">Staff travel reimbursements</span>
                      </div>
                      <span className="font-mono font-black text-rose-700 dark:text-rose-400 text-sm">
                        ₹{(plData?.expenses?.fuel || 0).toLocaleString('en-IN')}
                      </span>
                    </div>

                    <div className="flex justify-between items-center py-2 border-b border-[#dcebe0]">
                      <div>
                        <span className="font-bold text-stone-900 block">Branch Rent &amp; Facilities</span>
                        <span className="text-[10px] text-stone-500">Rent, electricity &amp; premises overheads</span>
                      </div>
                      <span className="font-mono font-black text-stone-900 text-sm">
                        ₹{(plData?.expenses?.rent || 0).toLocaleString('en-IN')}
                      </span>
                    </div>

                    <div className="flex justify-between items-center py-2 border-b border-[#dcebe0]">
                      <div>
                        <span className="font-bold text-stone-900 block">Staff Salaries, Allowances &amp; Incentives</span>
                        <span className="text-[10px] text-stone-500">Officer compensation, allowances and wages</span>
                      </div>
                      <span className="font-mono font-black text-stone-900 text-sm">
                        ₹{(plData?.expenses?.salaries || 0).toLocaleString('en-IN')}
                      </span>
                    </div>

                    <div className="flex justify-between items-center py-2 border-b border-[#dcebe0]">
                      <div>
                        <span className="font-bold text-stone-900 block">Printing, Stationery &amp; General Admin</span>
                        <span className="text-[10px] text-stone-500">Passbooks, paper, materials &amp; running costs</span>
                      </div>
                      <span className="font-mono font-black text-stone-900 text-sm">
                        ₹{(plData?.expenses?.general || 0).toLocaleString('en-IN')}
                      </span>
                    </div>

                    <div className="flex justify-between items-center pt-2 font-black text-rose-950 dark:text-rose-300 text-sm">
                      <span>TOTAL OPERATING EXPENSES</span>
                      <span>₹{(plData?.expenses?.totalExpenses || 0).toLocaleString('en-IN')}</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Net Financial Performance Summary (Matches Executive P&L Statement Export) */}
              <div className="glass-card rounded-2xl overflow-hidden">
                <div className="p-4 bg-[#f2f8f4] dark:bg-[#173122] border-b border-[#cde0d3] flex items-center justify-between flex-wrap gap-2">
                  <h4 className="text-sm font-black text-stone-900 uppercase tracking-wide">
                    Net Financial Performance &amp; Portfolio Risk Impact
                  </h4>
                  <span className="text-xs font-black text-[#1f6337] dark:text-emerald-300">
                    Operating Margin: {plData?.profitMargin || 0}%
                  </span>
                </div>
                <div className="p-4 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4 text-xs">
                  <div className="p-3 rounded-xl bg-[#f9fcfa] dark:bg-[#0d1d14] border border-[#dcebe0]">
                    <span className="text-[10px] font-bold text-stone-500 uppercase block">Net Operating Profit</span>
                    <span className={`font-mono font-black text-base mt-1 block ${(plData?.netProfit || 0) >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'}`}>
                      {formatSignedInr(plData?.netProfit)}
                    </span>
                    <span className="text-[10px] text-stone-500">Revenue minus expenses</span>
                  </div>
                  <div className="p-3 rounded-xl bg-[#f9fcfa] dark:bg-[#0d1d14] border border-[#dcebe0]">
                    <span className="text-[10px] font-bold text-stone-500 uppercase block">
                      Bad Debts Loss ({plData?.summary?.badDebtCount || 0} Loans)
                    </span>
                    <span className="font-mono font-black text-base mt-1 block text-rose-700 dark:text-rose-400">
                      ₹{(plData?.summary?.badDebtLoss || 0).toLocaleString('en-IN')}
                    </span>
                    <span className="text-[10px] text-stone-500">Unrecovered bad debts principal</span>
                  </div>
                  <div className="p-3 rounded-xl bg-[#f9fcfa] dark:bg-[#0d1d14] border border-[#dcebe0]">
                    <span className="text-[10px] font-bold text-stone-500 uppercase block">Net Profit After Bad Debts</span>
                    <span className={`font-mono font-black text-base mt-1 block ${(plData?.summary?.netProfitAfterBadDebt ?? plData?.netProfit ?? 0) >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'}`}>
                      {formatSignedInr(plData?.summary?.netProfitAfterBadDebt ?? plData?.netProfit)}
                    </span>
                    <span className="text-[10px] text-stone-500">After portfolio write-offs</span>
                  </div>
                  <div className="p-3 rounded-xl bg-[#f9fcfa] dark:bg-[#0d1d14] border border-[#dcebe0]">
                    <span className="text-[10px] font-bold text-stone-500 uppercase block">New Loans Disbursed</span>
                    <span className="font-mono font-black text-base mt-1 block text-emerald-950 dark:text-emerald-300">
                      ₹{(plData?.totals?.totalPrinDisbursed || 0).toLocaleString('en-IN')}
                    </span>
                    <span className="text-[10px] text-stone-500">{plData?.totals?.disbursedInPeriodCount || 0} loan(s) issued in period</span>
                  </div>
                </div>
              </div>
              </div>
            )}
            </>
            )}
          </div>
        );
      })()}
    </div>
  );
};

export default Reports;
