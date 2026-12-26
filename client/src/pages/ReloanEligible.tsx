import React, { useState, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Repeat,
  Phone,
  Search,
  CheckCircle2,
  Clock,
  Ban,
  EyeOff,
  RotateCcw,
  HandCoins,
  AlertTriangle,
  ShieldCheck,
  X,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  ArrowLeft,
  ArrowRight,
  FolderTree,
  Users
} from 'lucide-react';
import { api } from '../services/api';
import { useBranch, useAuth } from '../context/appContexts';
import { useScopedState } from '../hooks/useScopedState';
import { usePagePermission } from '../hooks/usePagePermission';
import { getPageCapabilities } from '../utils/permissions';
import { getInstallmentUnits } from '../utils/scheduleLabel';
import { useDebounce } from '../hooks/useDebounce';
import { GlassStatCardSkeleton } from '../components/GlassStatCardSkeleton';
import { GlassTableSkeleton } from '../components/GlassTableSkeleton';
import { useProgressiveRender } from '../utils/useProgressiveRender';
import { ShowFilterBar } from '../components/ShowFilterBar';
import { formatShortCustomerId, formatShortLoanNumber } from '../utils/loanNumber';
import { formatLoanStatusLabel } from '../utils/loanStatusLabel';
import { SortableTh } from '../components/SortableTh';
import { useTableSort } from '../utils/tableSort';

const DAYS = ['ALL', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'MONTHLY'];
const WEEK_WINDOWS = [2, 4, 6, 10, 12];
const MANAGER_ROLES = new Set(['MAIN_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER']);

const TRACK_META: Record<string, { label: string; badgeClass: string }> = {
  CLEAN: {
    label: 'Clean Track',
    badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-900/40 dark:text-emerald-300 dark:border-emerald-700/60'
  },
  EARLY_SETTLED: {
    label: 'Early Settled',
    badgeClass: 'bg-sky-100 text-sky-800 border-sky-200 dark:bg-sky-900/40 dark:text-sky-300 dark:border-sky-700/60'
  },
  DELAYED: {
    label: 'Had Delays',
    badgeClass: 'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-900/40 dark:text-amber-300 dark:border-amber-700/60'
  },
  BAD_HISTORY: {
    label: 'Bad History',
    badgeClass: 'bg-rose-100 text-rose-800 border-rose-200 dark:bg-rose-900/40 dark:text-rose-300 dark:border-rose-700/60'
  }
};

const getRecordGroupKey = (row: any): string => (row?.group?._id ? String(row.group._id) : '__UNASSIGNED__');

interface GroupReloanSummary {
  groupKey: string;
  groupName: string;
  groupCode: number | null;
  area: string;
  leaderName: string;
  collectionDay: string;
  staffName: string;
  cycle: number;
  memberCount: number;
  readyClosedCount: number;
  finishingCount: number;
  minBalanceWeeks: number;
  maxBalanceWeeks: number;
  cleanCount: number;
  earlySettledCount: number;
  delayedCount: number;
  badHistoryCount: number;
  lastCollectedDate: string | null;
  records: any[];
}

export const ReloanEligible: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { selectedBranchId, isReadOnlyBranch } = useBranch();

  const { canEdit: canEditReloans } = usePagePermission('reloans');
  const isConsolidated = !selectedBranchId || selectedBranchId === 'ALL' || isReadOnlyBranch;
  const canManageNoReloan = MANAGER_ROLES.has(user?.role || '') && !isReadOnlyBranch && canEditReloans;
  const loanCaps = getPageCapabilities(user, 'loans', selectedBranchId);
  const canCreateLoan = loanCaps.canCreate && !isConsolidated;

  const selectedGroupKey = searchParams.get('groupId') || '';

  const [viewMode, setViewMode] = useState<'ELIGIBLE' | 'HIDDEN'>('ELIGIBLE');
  const [stageFilter, setStageFilter] = useState<'ALL' | 'CLOSED' | 'FINISHING'>('ALL');
  const [maxWeeks, setMaxWeeks] = useState<number>(10);
  const [selectedDay, setSelectedDay] = useState<string>('ALL');
  const [staffFilter, setStaffFilter] = useState<string>('ALL');
  const [search, setSearch] = useState<string>('');
  const debouncedSearch = useDebounce(search, 300);

  const [pageSize, setPageSize] = useState<number | 'ALL'>(50);
  const reloanPageScope = `${selectedGroupKey}|${viewMode}|${stageFilter}|${maxWeeks}|${selectedDay}|${staffFilter}|${debouncedSearch}|${String(pageSize)}|${selectedBranchId}`;
  const [currentPage, setCurrentPage] = useScopedState<number>(1, reloanPageScope);

  // Mark No Reloan / Unhide modal state
  const [targetRow, setTargetRow] = useState<any | null>(null);
  const [modalAction, setModalAction] = useState<'HIDE' | 'UNHIDE'>('HIDE');
  const [reasonInput, setReasonInput] = useState<string>('');
  const [actionError, setActionError] = useState<string | null>(null);

  const { data: staffUsersData } = useQuery({
    queryKey: ['staffUsersList', selectedBranchId],
    queryFn: () => api.getUsers({ role: 'COLLECTION_STAFF', branchId: selectedBranchId }),
    staleTime: 5 * 60 * 1000
  });

  const { data, isLoading } = useQuery({
    queryKey: ['reloans', selectedBranchId, viewMode, stageFilter, maxWeeks, selectedDay, staffFilter, debouncedSearch],
    queryFn: () =>
      api.getReloans({
        branchId: selectedBranchId,
        view: viewMode,
        stage: stageFilter,
        maxWeeks,
        collectionDay: selectedDay !== 'ALL' ? selectedDay : undefined,
        staffId: staffFilter !== 'ALL' ? staffFilter : undefined,
        search: debouncedSearch.trim() || undefined
      }),
    placeholderData: (previousData) => previousData,
    staleTime: 5 * 60 * 1000
  });

  const toggleNoReloanMutation = useMutation({
    mutationFn: ({ customerId, noReloan, reason }: { customerId: string; noReloan: boolean; reason?: string }) =>
      api.setCustomerNoReloan(customerId, { noReloan, reason }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['reloans'] });
      queryClient.invalidateQueries({ queryKey: ['customers'] });
      setTargetRow(null);
      setReasonInput('');
      setActionError(null);
    },
    onError: (err: any) => {
      setActionError(err?.message || 'Failed to update No-Reloan status');
    }
  });

  const records: any[] = useMemo(() => data?.records || [], [data?.records]);
  const summary = data?.summary || {
    readyClosedCount: 0,
    finishingSoonCount: 0,
    totalEligibleCount: 0,
    hiddenCount: 0
  };

  // Level 1: Group-wise aggregation across all matching reloan records
  const groupSummaries = useMemo<GroupReloanSummary[]>(() => {
    const map = new Map<string, GroupReloanSummary>();
    for (const row of records) {
      const key = getRecordGroupKey(row);
      const grp = row.group || {};
      const loan = row.loan || {};
      const cust = row.customer || {};
      const bal = Number(row.balanceWeeks ?? 0);
      const paidIso = row.lastCollectedDate || null;
      const paidTs = paidIso ? new Date(paidIso).getTime() : 0;

      let existing = map.get(key);
      if (!existing) {
        existing = {
          groupKey: key,
          groupName: grp?.name || 'Individual / Unassigned',
          groupCode: grp?.groupCode ?? null,
          area: grp?.area || cust?.area || '',
          leaderName: grp?.headName || grp?.leaderName || '',
          collectionDay: String(grp?.collectionDay || loan?.collectionDay || '-'),
          staffName: String(grp?.staffName || row.assignedStaffName || '-'),
          cycle: Number(grp?.cycle || loan?.cycle || 1),
          memberCount: 0,
          readyClosedCount: 0,
          finishingCount: 0,
          minBalanceWeeks: bal,
          maxBalanceWeeks: bal,
          cleanCount: 0,
          earlySettledCount: 0,
          delayedCount: 0,
          badHistoryCount: 0,
          lastCollectedDate: paidIso,
          records: []
        };
        map.set(key, existing);
      }

      existing.records.push(row);
      existing.memberCount += 1;
      if (row.stage === 'CLOSED') existing.readyClosedCount += 1;
      else existing.finishingCount += 1;

      if (bal < existing.minBalanceWeeks) existing.minBalanceWeeks = bal;
      if (bal > existing.maxBalanceWeeks) existing.maxBalanceWeeks = bal;

      if (row.trackStatus === 'EARLY_SETTLED') existing.earlySettledCount += 1;
      else if (row.trackStatus === 'DELAYED') existing.delayedCount += 1;
      else if (row.trackStatus === 'BAD_HISTORY') existing.badHistoryCount += 1;
      else existing.cleanCount += 1;

      const existingTs = existing.lastCollectedDate ? new Date(existing.lastCollectedDate).getTime() : 0;
      if (paidTs > existingTs) {
        existing.lastCollectedDate = paidIso;
      }
      if (!existing.area && cust?.area) {
        existing.area = cust.area;
      }
      if (existing.staffName === '-' && row.assignedStaffName) {
        existing.staffName = row.assignedStaffName;
      }
    }

    return Array.from(map.values()).sort((a, b) => {
      if (a.minBalanceWeeks !== b.minBalanceWeeks) return a.minBalanceWeeks - b.minBalanceWeeks;
      if (b.readyClosedCount !== a.readyClosedCount) return b.readyClosedCount - a.readyClosedCount;
      return a.groupName.localeCompare(b.groupName, undefined, { numeric: true });
    });
  }, [records]);

  const selectedGroupSummary = useMemo(
    () => (selectedGroupKey ? groupSummaries.find((g) => g.groupKey === selectedGroupKey) || null : null),
    [groupSummaries, selectedGroupKey]
  );

  // Level 2: Records scoped to clicked group
  const groupMemberRecords = useMemo(
    () => (selectedGroupKey ? records.filter((r) => getRecordGroupKey(r) === selectedGroupKey) : []),
    [records, selectedGroupKey]
  );

  const { sortState: groupSortState, toggleSort: toggleGroupSort, sortedRows: sortedGroups } = useTableSort(
    groupSummaries,
    {
      groupName: (g: GroupReloanSummary) => g.groupName,
      collectionDay: (g: GroupReloanSummary) => g.collectionDay,
      staffName: (g: GroupReloanSummary) => g.staffName,
      memberCount: (g: GroupReloanSummary) => g.memberCount,
      readyClosedCount: (g: GroupReloanSummary) => g.readyClosedCount,
      minBalanceWeeks: (g: GroupReloanSummary) => g.minBalanceWeeks,
      lastCollectedDate: (g: GroupReloanSummary) => g.lastCollectedDate || ''
    },
    null
  );

  const { sortState: reloanSortState, toggleSort: toggleReloanSort, sortedRows: sortedGroupMembers } = useTableSort(
    groupMemberRecords,
    {
      customerName: (r: any) => r.customer?.name || '',
      phone: (r: any) => r.customer?.phone || '',
      groupName: (r: any) => r.group?.name || '',
      loanNumber: (r: any) => formatShortLoanNumber(r.loan?.loanNumber || ''),
      balanceWeeks: (r: any) => Number(r.balanceWeeks ?? 0),
      trackStatus: (r: any) => r.trackStatus || '',
      staffName: (r: any) => r.assignedStaffName || '',
      lastCollectedDate: (r: any) => r.lastCollectedDate || ''
    },
    null
  );

  const isDetailView = Boolean(selectedGroupKey);
  const activeRows = isDetailView ? sortedGroupMembers : sortedGroups;
  const totalCount = activeRows.length;
  const totalPages = pageSize === 'ALL' ? 1 : Math.max(1, Math.ceil(totalCount / pageSize));
  const safePage = Math.min(currentPage, totalPages);

  const paginatedRows = useMemo(() => {
    if (pageSize === 'ALL') return activeRows;
    const startIdx = (safePage - 1) * pageSize;
    return activeRows.slice(startIdx, startIdx + pageSize);
  }, [activeRows, pageSize, safePage]);

  const visibleCount = useProgressiveRender(paginatedRows.length, 40, 20, Boolean(debouncedSearch.trim()));
  const renderedRows = useMemo(
    () => paginatedRows.slice(0, visibleCount),
    [paginatedRows, visibleCount]
  );
  const isProgressiveRendering = visibleCount < paginatedRows.length;

  const handleOpenGroup = (groupKey: string) => {
    const next = new URLSearchParams(searchParams);
    next.set('groupId', groupKey);
    setSearchParams(next);
  };

  const handleBackToGroups = () => {
    const next = new URLSearchParams(searchParams);
    next.delete('groupId');
    setSearchParams(next);
  };

  const handleOpenHideModal = (row: any) => {
    setTargetRow(row);
    setModalAction('HIDE');
    setReasonInput(row?.customer?.noReloanReason || '');
    setActionError(null);
  };

  const handleOpenUnhideModal = (row: any) => {
    setTargetRow(row);
    setModalAction('UNHIDE');
    setReasonInput('');
    setActionError(null);
  };

  const handleConfirmToggle = (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetRow?.customer?._id) return;
    toggleNoReloanMutation.mutate({
      customerId: targetRow.customer._id,
      noReloan: modalAction === 'HIDE',
      reason: modalAction === 'HIDE' ? reasonInput.trim() : ''
    });
  };

  const formatDate = (val?: string | null) => {
    if (!val) return '-';
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) return '-';
    return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' });
  };

  return (
    <div className="space-y-4">
      {/* Header Row */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-extrabold text-[#164b29] dark:text-[#ecc26a] flex items-center gap-2">
            <Repeat className="w-5 h-5 text-emerald-700 dark:text-[#ecc26a]" />
            <span>
              {isDetailView
                ? `${selectedGroupSummary?.groupName || 'Group'} — Reloan Eligible`
                : 'Reloan Eligible Pipeline'}
            </span>
          </h2>
          <p className="text-xs text-slate-600 dark:text-stone-400 mt-0.5">
            {isDetailView
              ? `Closed or nearing-closure customers (≤ ${maxWeeks} balance weeks) in this group`
              : `Group-wise view of closed or active loans nearing closure (≤ ${maxWeeks} balance weeks left). Click a group to open its reloan list.`}
          </p>
        </div>

        {/* View Tabs: Eligible vs Hidden (No Reloan) + Page Size */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl bg-white dark:bg-[#112419] border border-[#cde0d3] dark:border-[#244733] p-0.5 shadow-xs">
            <button
              type="button"
              onClick={() => setViewMode('ELIGIBLE')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer flex items-center gap-1.5 ${
                viewMode === 'ELIGIBLE'
                  ? 'bg-[#1f6337] dark:bg-emerald-600/40 text-white dark:!text-[#ecc26a] shadow-xs'
                  : 'text-slate-600 dark:text-stone-300 hover:bg-slate-100 dark:hover:bg-[#173122]'
              }`}
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Eligible ({summary.totalEligibleCount})</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('HIDDEN')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer flex items-center gap-1.5 ${
                viewMode === 'HIDDEN'
                  ? 'bg-rose-700 text-white shadow-xs'
                  : 'text-slate-600 dark:text-stone-300 hover:bg-slate-100 dark:hover:bg-[#173122]'
              }`}
            >
              <EyeOff className="w-3.5 h-3.5" />
              <span>No Reloan ({summary.hiddenCount})</span>
            </button>
          </div>

          <div className="flex items-center gap-1 bg-white dark:bg-[#112419] border border-[#cde0d3] dark:border-[#244733] rounded-xl px-2 py-1 text-xs">
            <span className="text-[10px] font-bold text-slate-500 uppercase mr-1">Rows:</span>
            {([25, 50, 100, 'ALL'] as const).map((size) => (
              <button
                key={String(size)}
                type="button"
                onClick={() => setPageSize(size)}
                className={`px-2 py-0.5 rounded-md font-bold text-[11px] transition cursor-pointer ${
                  pageSize === size
                    ? 'bg-emerald-700 text-white shadow-xs'
                    : 'text-slate-600 dark:text-stone-300 hover:bg-slate-100 dark:hover:bg-[#173122]'
                }`}
              >
                {size === 'ALL' ? `All (${totalCount})` : size}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Selected Group Banner (Level 2 Drilldown Header) */}
      {isDetailView && (
        <div className="glass-card p-3.5 rounded-2xl border border-[#cde0d3] dark:border-[#244733] flex flex-wrap items-center justify-between gap-3 bg-gradient-to-r from-[#f1f8f3] to-white dark:from-[#112419] dark:to-[#0c1a12]">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={handleBackToGroups}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#1f6337] hover:bg-emerald-800 dark:bg-emerald-700 dark:hover:bg-emerald-600 text-white text-xs font-bold transition cursor-pointer shadow-xs"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to Groups</span>
            </button>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm font-black text-[#164b29] dark:text-[#ecc26a]">
                  {selectedGroupSummary?.groupName || 'Selected Group'}
                </span>
                {selectedGroupSummary?.collectionDay && (
                  <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#173122] text-slate-700 dark:text-stone-300 text-[10px] font-bold uppercase">
                    {selectedGroupSummary.collectionDay}
                  </span>
                )}
              </div>
              <div className="text-[11px] text-slate-600 dark:text-stone-400 flex items-center gap-2 flex-wrap mt-0.5">
                {selectedGroupSummary?.staffName && selectedGroupSummary.staffName !== '-' && (
                  <span>Staff: <strong>{selectedGroupSummary.staffName}</strong></span>
                )}
                {selectedGroupSummary?.area && (
                  <span>&bull; Area: {selectedGroupSummary.area}</span>
                )}
                {selectedGroupSummary?.leaderName && (
                  <span>&bull; Head: {selectedGroupSummary.leaderName}</span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <span className="px-2.5 py-1 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-bold">
              Closed: {selectedGroupSummary?.readyClosedCount || 0}
            </span>
            <span className="px-2.5 py-1 rounded-xl bg-sky-50 border border-sky-200 text-sky-800 text-[11px] font-bold">
              Finishing: {selectedGroupSummary?.finishingCount || 0}
            </span>
            {selectedGroupKey !== '__UNASSIGNED__' && (
              <button
                type="button"
                onClick={() => navigate(`/groups/${selectedGroupKey}`)}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-white dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733] hover:bg-emerald-50 text-xs font-bold text-[#164b29] dark:text-[#ecc26a] transition cursor-pointer"
              >
                <FolderTree className="w-3.5 h-3.5" />
                <span>Open Group Details</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* KPI Summary Cards + Filters */}
      <div className="flex flex-col xl:flex-row xl:items-stretch justify-between gap-3">
        <div className="flex-1">
          {isLoading ? (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 h-full">
              <GlassStatCardSkeleton count={4} variant="metric" className="h-full" />
            </div>
          ) : (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 h-full">
              <div className="glass-card p-4 rounded-2xl flex flex-col justify-center">
                <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">
                  {isDetailView ? 'Group Customers' : 'Total Eligible'}
                </p>
                <p className="text-xl font-black text-emerald-800 dark:text-[#ecc26a] mt-1">
                  {isDetailView ? groupMemberRecords.length : summary.totalEligibleCount}
                </p>
                <p className="text-[10px] text-slate-400 mt-0.5">
                  {isDetailView
                    ? `Closed + ≤ ${maxWeeks} weeks left`
                    : `${groupSummaries.length} group(s) matched`}
                </p>
              </div>
              <div className="glass-card p-4 rounded-2xl flex flex-col justify-center">
                <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Ready (Closed)</p>
                <p className="text-xl font-black text-emerald-600 mt-1">
                  {isDetailView ? (selectedGroupSummary?.readyClosedCount || 0) : summary.readyClosedCount}
                </p>
                <p className="text-[10px] text-slate-400 mt-0.5">0 balance weeks remaining</p>
              </div>
              <div className="glass-card p-4 rounded-2xl flex flex-col justify-center">
                <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Finishing (&le; {maxWeeks}W)</p>
                <p className="text-xl font-black text-sky-600 mt-1">
                  {isDetailView ? (selectedGroupSummary?.finishingCount || 0) : summary.finishingSoonCount}
                </p>
                <p className="text-[10px] text-slate-400 mt-0.5">Active loans near maturity</p>
              </div>
              <div className="glass-card p-4 rounded-2xl flex flex-col justify-center">
                <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">No Reloan (Hidden)</p>
                <p className="text-xl font-black text-rose-600 mt-1">{summary.hiddenCount}</p>
                <p className="text-[10px] text-slate-400 mt-0.5">Excluded by Manager+</p>
              </div>
            </div>
          )}
        </div>

        {/* Right Filter Panel */}
        <div className="glass-card p-3 rounded-2xl flex flex-col justify-center gap-2 shrink-0 xl:w-[356px]">
          <div className="flex flex-nowrap items-center justify-between gap-1.5">
            {/* Stage Filter */}
            <div className="inline-flex shrink-0 rounded-lg bg-[#edf5ef] dark:bg-[#112419] p-0.5 border border-[#cde0d3] dark:border-[#244733]">
              {[
                { key: 'ALL', label: 'All' },
                { key: 'CLOSED', label: 'Closed' },
                { key: 'FINISHING', label: `≤${maxWeeks}W` }
              ].map((st) => (
                <button
                  key={st.key}
                  type="button"
                  onClick={() => setStageFilter(st.key as any)}
                  className={`px-2 py-1 rounded-md text-[11px] font-bold whitespace-nowrap transition cursor-pointer ${
                    stageFilter === st.key
                      ? 'bg-[#1f6337] text-white shadow-xs'
                      : 'text-slate-600 dark:text-stone-300 hover:bg-white/60 dark:hover:bg-black/20'
                  }`}
                >
                  {st.label}
                </button>
              ))}
            </div>

            {/* Weeks Threshold */}
            <div className="flex items-center gap-1 shrink-0 whitespace-nowrap">
              <span className="text-[10px] font-bold text-slate-500 uppercase whitespace-nowrap">Max Wks:</span>
              <select
                value={maxWeeks}
                onChange={(e) => setMaxWeeks(Number(e.target.value))}
                className="bg-white dark:bg-[#112419] border border-slate-300 dark:border-[#244733] rounded-lg px-1.5 py-1 text-[11px] font-bold text-slate-800 dark:text-amber-100 focus:outline-none focus:border-emerald-600"
              >
                {WEEK_WINDOWS.map((w) => (
                  <option key={w} value={w}>
                    &le; {w} Wks
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="relative w-full">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={isDetailView ? 'Search customer, ID, phone, loan #...' : 'Search group, customer, ID, phone...'}
              className="w-full pl-9 pr-3 py-1.5 bg-white dark:bg-[#112419] border border-slate-300 dark:border-[#244733] rounded-xl text-xs font-medium text-slate-800 dark:text-amber-100 focus:outline-none focus:border-emerald-600 shadow-xs"
            />
          </div>
        </div>
      </div>

      {/* Weekday Tabs & Staff Show Filter */}
      {!isDetailView && (
        <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
          <div className="flex items-center gap-1.5 overflow-x-auto">
            {DAYS.map((day) => (
              <button
                key={day}
                type="button"
                onClick={() => setSelectedDay(day)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition whitespace-nowrap cursor-pointer ${
                  selectedDay === day
                    ? 'bg-[#1f6337] dark:bg-emerald-600/35 text-white dark:!text-[#ecc26a] shadow-xs border border-emerald-800/60 dark:border-amber-500'
                    : 'bg-white dark:bg-[#112419] border border-slate-200 dark:border-[#244733] text-slate-600 dark:text-stone-300 hover:bg-slate-50 dark:hover:bg-[#173122]'
                }`}
              >
                {day === 'ALL' ? 'All Weekdays' : day}
              </button>
            ))}
          </div>

          <ShowFilterBar
            staffList={(staffUsersData?.users || []).filter((u: any) => u.active !== false && u.status !== 'INACTIVE')}
            staffValue={staffFilter}
            onStaffChange={setStaffFilter}
            className="shrink-0"
          />
        </div>
      )}

      {/* Main Content Table */}
      <div className="glass-card rounded-2xl overflow-hidden">
        {!isDetailView ? (
          /* LEVEL 1: GROUP-WISE RELOAN TABLE */
          <div className="overflow-x-auto">
            <table className="w-full min-w-[920px] text-left text-[11px]">
              <thead className="bg-[#edf5ef] dark:bg-[#173122] text-[#164b29] dark:text-[#ecc26a] font-bold uppercase tracking-wide border-b border-[#cde0d3] dark:border-[#244733]">
                <tr>
                  <SortableTh label="Group / Area" sortKey="groupName" sortState={groupSortState} onSort={toggleGroupSort} className="pl-3 pr-2 py-2.5" />
                  <SortableTh label="Route / Cycle" sortKey="collectionDay" sortState={groupSortState} onSort={toggleGroupSort} className="px-2 py-2.5" />
                  <SortableTh label="Staff" sortKey="staffName" sortState={groupSortState} onSort={toggleGroupSort} className="px-2 py-2.5" />
                  <SortableTh label="Eligible Members" sortKey="memberCount" sortState={groupSortState} onSort={toggleGroupSort} defaultDir="desc" className="px-2 py-2.5" />
                  <SortableTh label="Closed / Finishing" sortKey="readyClosedCount" sortState={groupSortState} onSort={toggleGroupSort} defaultDir="desc" className="px-2 py-2.5" />
                  <SortableTh label="Min Balance Weeks" sortKey="minBalanceWeeks" sortState={groupSortState} onSort={toggleGroupSort} className="px-2 py-2.5" />
                  <th className="px-2 py-2.5">Track Summary</th>
                  <SortableTh label="Last Paid" sortKey="lastCollectedDate" sortState={groupSortState} onSort={toggleGroupSort} defaultDir="desc" className="px-2 py-2.5" />
                  <th className="pl-2 pr-3 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#dcebe0] dark:divide-[#244733]">
                {isLoading ? (
                  <GlassTableSkeleton rows={6} columns={9} density="compact" hasActionColumn={true} />
                ) : renderedRows.length > 0 ? (
                  renderedRows.map((grpRow: GroupReloanSummary) => {
                    const searchMatchHint =
                      debouncedSearch.trim()
                        ? grpRow.records
                            .slice(0, 2)
                            .map((r: any) => r.customer?.name)
                            .filter(Boolean)
                            .join(', ')
                        : '';
                    return (
                      <tr
                        key={grpRow.groupKey}
                        onClick={() => handleOpenGroup(grpRow.groupKey)}
                        className="hover:bg-emerald-50/50 dark:hover:bg-[#173122]/80 transition cursor-pointer"
                      >
                        <td className="pl-3 pr-2 py-3">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-black text-slate-900 dark:text-amber-100 text-xs">
                              {grpRow.groupName}
                            </span>
                          </div>
                          {(grpRow.area || grpRow.leaderName) && (
                            <div className="text-[10px] text-slate-500 mt-0.5 flex items-center gap-1.5 flex-wrap">
                              {grpRow.area && <span>{grpRow.area}</span>}
                              {grpRow.area && grpRow.leaderName && <span>&bull;</span>}
                              {grpRow.leaderName && <span>Head: {grpRow.leaderName}</span>}
                            </div>
                          )}
                          {searchMatchHint && (
                            <div className="text-[10px] text-emerald-800 dark:text-[#ecc26a] font-semibold mt-0.5">
                              Match: {searchMatchHint}{grpRow.records.length > 2 ? ` +${grpRow.records.length - 2} more` : ''}
                            </div>
                          )}
                        </td>

                        <td className="px-2 py-3 whitespace-nowrap">
                          <div className="font-bold uppercase text-slate-700 dark:text-stone-200">{grpRow.collectionDay}</div>
                          <div className="text-[10px] text-slate-500">Cycle {grpRow.cycle}</div>
                        </td>

                        <td className="px-2 py-3 text-slate-700 dark:text-stone-300 font-medium">
                          {grpRow.staffName}
                        </td>

                        <td className="px-2 py-3 whitespace-nowrap">
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-100/90 text-emerald-950 border border-emerald-300 font-black text-[11px]">
                            <Users className="w-3 h-3 text-emerald-700" />
                            <span>{grpRow.memberCount} {grpRow.memberCount === 1 ? 'Customer' : 'Customers'}</span>
                          </span>
                        </td>

                        <td className="px-2 py-3 whitespace-nowrap">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {grpRow.readyClosedCount > 0 && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-100 text-emerald-800 border border-emerald-200">
                                {grpRow.readyClosedCount} Closed
                              </span>
                            )}
                            {grpRow.finishingCount > 0 && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-sky-100 text-sky-800 border border-sky-200">
                                {grpRow.finishingCount} &le; {maxWeeks}{String(grpRow.collectionDay || '').toUpperCase() === 'MONTHLY' ? 'M' : 'W'}
                              </span>
                            )}
                          </div>
                        </td>

                        <td className="px-2 py-3 whitespace-nowrap">
                          {(() => {
                            const grpUnitPlural = String(grpRow.collectionDay || '').toUpperCase() === 'MONTHLY' ? 'Mos' : 'Wks';
                            return grpRow.minBalanceWeeks === 0 ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-100 text-emerald-900 border border-emerald-300">
                                <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                                <span>
                                  {grpRow.maxBalanceWeeks > 0 ? `0 – ${grpRow.maxBalanceWeeks} ${grpUnitPlural} Left` : `Ready (0 ${grpUnitPlural})`}
                                </span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-100 text-amber-900 border border-amber-300">
                                <Clock className="w-3 h-3 text-amber-600" />
                                <span>
                                  {grpRow.minBalanceWeeks === grpRow.maxBalanceWeeks
                                    ? `${grpRow.minBalanceWeeks} ${grpUnitPlural} Left`
                                    : `${grpRow.minBalanceWeeks} – ${grpRow.maxBalanceWeeks} ${grpUnitPlural} Left`}
                                </span>
                              </span>
                            );
                          })()}
                        </td>

                        <td className="px-2 py-3">
                          <div className="flex items-center gap-1 flex-wrap">
                            {grpRow.cleanCount > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 text-[10px] font-bold">
                                {grpRow.cleanCount} Clean
                              </span>
                            )}
                            {grpRow.earlySettledCount > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-sky-50 text-sky-800 border border-sky-200 text-[10px] font-bold">
                                {grpRow.earlySettledCount} Early
                              </span>
                            )}
                            {grpRow.delayedCount > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-bold">
                                {grpRow.delayedCount} Delay
                              </span>
                            )}
                            {grpRow.badHistoryCount > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-rose-50 text-rose-800 border border-rose-200 text-[10px] font-bold">
                                {grpRow.badHistoryCount} Bad
                              </span>
                            )}
                          </div>
                        </td>

                        <td className="px-2 py-3 text-slate-600 dark:text-stone-400 whitespace-nowrap font-mono">
                          {formatDate(grpRow.lastCollectedDate)}
                        </td>

                        <td className="pl-2 pr-3 py-3 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenGroup(grpRow.groupKey);
                            }}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#1f6337] hover:bg-emerald-800 text-white text-[11px] font-bold transition cursor-pointer shadow-xs"
                          >
                            <span>Open Group</span>
                            <ArrowRight className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })
                ) : (
                  <tr>
                    <td colSpan={9} className="py-10 text-center text-slate-500 font-medium">
                      {viewMode === 'ELIGIBLE'
                        ? `No groups found with closed loans or ≤ ${maxWeeks} balance weeks left.`
                        : 'No groups currently have customers marked as No Reloan.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        ) : (
          /* LEVEL 2: FULL GROUP RELOAN CUSTOMER TABLE */
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1040px] text-left text-[11px]">
              <thead className="bg-[#edf5ef] dark:bg-[#173122] text-[#164b29] dark:text-[#ecc26a] font-bold uppercase tracking-wide border-b border-[#cde0d3] dark:border-[#244733]">
                <tr>
                  <SortableTh label="Customer" sortKey="customerName" sortState={reloanSortState} onSort={toggleReloanSort} className="pl-3 pr-2 py-2.5" />
                  <SortableTh label="Phone" sortKey="phone" sortState={reloanSortState} onSort={toggleReloanSort} className="px-2 py-2.5" />
                  <SortableTh label="Group / Next Cycle" sortKey="groupName" sortState={reloanSortState} onSort={toggleReloanSort} className="px-2 py-2.5" />
                  <SortableTh label="Ref Loan & Principal" sortKey="loanNumber" sortState={reloanSortState} onSort={toggleReloanSort} className="px-2 py-2.5" />
                  <SortableTh label="Balance Weeks" sortKey="balanceWeeks" sortState={reloanSortState} onSort={toggleReloanSort} className="px-2 py-2.5" />
                  <SortableTh label="Track / Remarks" sortKey="trackStatus" sortState={reloanSortState} onSort={toggleReloanSort} className="px-2 py-2.5" />
                  <SortableTh label="Staff" sortKey="staffName" sortState={reloanSortState} onSort={toggleReloanSort} className="px-2 py-2.5" />
                  <SortableTh label="Last Paid" sortKey="lastCollectedDate" sortState={reloanSortState} onSort={toggleReloanSort} defaultDir="desc" className="px-2 py-2.5" />
                  <th className="pl-2 pr-3 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#dcebe0] dark:divide-[#244733]">
                {isLoading ? (
                  <GlassTableSkeleton rows={6} columns={9} density="compact" hasActionColumn={true} />
                ) : renderedRows.length > 0 ? (
                  renderedRows.map((row: any) => {
                    const cust = row.customer || {};
                    const loan = row.loan || {};
                    const grp = row.group || {};
                    const trackInfo = TRACK_META[row.trackStatus] || TRACK_META.CLEAN;
                    return (
                      <tr
                        key={`${cust._id}-${loan?._id || 'none'}`}
                        className="hover:bg-emerald-50/40 dark:hover:bg-[#173122]/70 transition"
                      >
                        <td className="pl-3 pr-2 py-2.5">
                          <button
                            type="button"
                            onClick={() => cust._id && navigate(`/customers/${cust._id}`)}
                            className="font-bold text-slate-900 dark:text-amber-100 hover:text-emerald-700 dark:hover:text-[#ecc26a] text-left cursor-pointer"
                          >
                            {cust.name || '-'}
                          </button>
                          <div className="text-[10px] text-slate-500 font-mono flex items-center gap-1.5 mt-0.5">
                            <span title={cust.customerId}>{formatShortCustomerId(cust.customerId) || '-'}</span>
                            {cust.area && <span className="text-slate-400">&bull; {cust.area}</span>}
                          </div>
                        </td>

                        <td className="px-2 py-2.5 font-mono">
                          {cust.phone ? (
                            <a
                              href={`tel:${String(cust.phone).replace(/[^0-9+]/g, '')}`}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 font-bold rounded-md border border-emerald-200 text-[11px] transition w-fit whitespace-nowrap"
                            >
                              <Phone className="w-2.5 h-2.5 text-emerald-600 shrink-0" />
                              <span>{cust.phone}</span>
                            </a>
                          ) : (
                            <span className="text-slate-400 italic text-[10px]">No phone</span>
                          )}
                        </td>

                        <td className="px-2 py-2.5">
                          <div className="font-semibold text-slate-800 dark:text-stone-200">{grp?.name || 'Individual'}</div>
                          <div className="flex items-center gap-1.5 mt-0.5">
                            <span className="text-[10px] font-bold uppercase text-slate-500">
                              {loan?.collectionDay || grp?.collectionDay || '-'}
                            </span>
                            <span className="inline-flex items-center px-1.5 py-0.2 rounded bg-emerald-100 text-emerald-900 border border-emerald-200 text-[9px] font-black">
                              Next: C{row.nextSuggestedCycle}
                            </span>
                          </div>
                        </td>

                        <td className="px-2 py-2.5">
                          <div className="font-mono font-bold text-slate-800 dark:text-amber-100">
                            {loan?.loanNumber ? formatShortLoanNumber(loan.loanNumber) : '-'}
                          </div>
                          {loan && (
                            <div className="text-[10px] text-slate-600 dark:text-stone-400 flex items-center gap-1.5 mt-0.5">
                              <span>Prin: ₹{Number(loan.principal || 0).toLocaleString('en-IN')}</span>
                              <span
                                className={`px-1 py-0 rounded text-[9px] font-bold ${
                                  loan.status === 'CLOSED' || loan.status === 'SETTLED'
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : loan.status === 'CLOSED_OD' || loan.status === 'OVERDUE'
                                    ? 'bg-rose-100 text-rose-800'
                                    : loan.status === 'LIVE_OD'
                                    ? 'bg-amber-100 text-amber-900'
                                    : loan.status === 'BAD_DEBT'
                                    ? 'bg-purple-100 text-purple-900'
                                    : 'bg-sky-100 text-sky-800'
                                }`}
                              >
                                {formatLoanStatusLabel(loan.status)} (C{loan.cycle})
                              </span>
                            </div>
                          )}
                        </td>

                        {(() => {
                          const rowUnits = getInstallmentUnits({
                            collectionDay: row.group?.collectionDay || row.loan?.collectionDay,
                            repaymentFrequency: row.loan?.repaymentFrequency
                          });
                          const unitShortPlural = rowUnits.isMonthly ? 'Mos' : 'Wks';
                          return (
                            <>
                              <td className="px-2 py-2.5 whitespace-nowrap">
                                {row.stage === 'CLOSED' ? (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-100 text-emerald-900 border border-emerald-300">
                                    <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                                    Closed (0 {unitShortPlural})
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-100 text-amber-900 border border-amber-300">
                                    <Clock className="w-3 h-3 text-amber-600" />
                                    {row.balanceWeeks} / {row.totalWeeks} {unitShortPlural} Left
                                  </span>
                                )}
                                <div className="text-[10px] text-slate-500 mt-0.5">
                                  Paid: {row.paidWeeks} {unitShortPlural}
                                </div>
                              </td>

                              <td className="px-2 py-2.5">
                                <span className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] font-bold ${trackInfo.badgeClass}`}>
                                  {trackInfo.label}
                                  {row.trackStatus === 'DELAYED' && row.overdueWeeksCount > 0 ? ` (${row.overdueWeeksCount}${rowUnits.shortCode})` : ''}
                                </span>
                                {row.isHidden && (
                                  <div className="mt-1 text-[10px] text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/60 rounded px-1.5 py-0.5 max-w-[200px]">
                                    <span className="font-bold block truncate" title={cust.noReloanReason || 'No reason given'}>
                                      No Reloan: {cust.noReloanReason || 'Marked excluded'}
                                    </span>
                                    {cust.noReloanByName && (
                                      <span className="text-[9px] text-rose-500 block">By {cust.noReloanByName}</span>
                                    )}
                                  </div>
                                )}
                              </td>
                            </>
                          );
                        })()}

                        <td className="px-2 py-2.5 text-slate-700 dark:text-stone-300 font-medium">
                          {row.assignedStaffName || '-'}
                        </td>

                        <td className="px-2 py-2.5 text-slate-600 dark:text-stone-400 whitespace-nowrap font-mono">
                          {formatDate(row.lastCollectedDate)}
                        </td>

                        <td className="pl-2 pr-3 py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            {!row.isHidden ? (
                              <>
                                {canCreateLoan && (
                                  <button
                                    type="button"
                                    onClick={() => navigate(`/loans?customerId=${cust._id}`)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white text-[11px] font-bold transition cursor-pointer shadow-sm shadow-emerald-950/20"
                                    title="Open New Loan application for this customer"
                                  >
                                    <HandCoins className="w-3 h-3" />
                                    <span>Create Loan</span>
                                  </button>
                                )}
                                {canManageNoReloan && (
                                  <button
                                    type="button"
                                    onClick={() => handleOpenHideModal(row)}
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-[11px] font-bold transition cursor-pointer"
                                    title="Mark Do Not Give Reloan (Hide from Eligible)"
                                  >
                                    <Ban className="w-3 h-3" />
                                    <span>No Reloan</span>
                                  </button>
                                )}
                              </>
                            ) : (
                              canManageNoReloan ? (
                                <button
                                  type="button"
                                  onClick={() => handleOpenUnhideModal(row)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold transition cursor-pointer shadow-xs"
                                  title="Restore customer to Reloan Eligible list"
                                >
                                  <RotateCcw className="w-3 h-3" />
                                  <span>Unhide</span>
                                </button>
                              ) : (
                                <span className="text-[10px] font-semibold text-slate-400 italic">Manager+ Only</span>
                              )
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                ) : (
                  <tr>
                    <td colSpan={9} className="py-10 text-center text-slate-500 font-medium space-y-2">
                      <div>
                        {viewMode === 'ELIGIBLE'
                          ? `No eligible customers remaining in this group (≤ ${maxWeeks} balance weeks left).`
                          : 'No customers in this group are currently marked as No Reloan.'}
                      </div>
                      <button
                        type="button"
                        onClick={handleBackToGroups}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-100 hover:bg-emerald-200 text-emerald-900 text-xs font-bold cursor-pointer"
                      >
                        <ArrowLeft className="w-3.5 h-3.5" />
                        <span>Back to All Groups</span>
                      </button>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Footer Pagination */}
        <div className="px-4 py-2.5 bg-[#edf5ef]/70 dark:bg-[#112419] border-t border-[#cde0d3] dark:border-[#244733] flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="text-slate-600 dark:text-stone-400 font-medium">
            Showing <strong className="text-[#164b29] dark:text-[#ecc26a]">{paginatedRows.length}</strong> of{' '}
            <strong className="text-[#164b29] dark:text-[#ecc26a]">{totalCount}</strong>{' '}
            {isDetailView ? 'customer(s)' : 'group(s)'}
            {isProgressiveRendering ? ' (rendering...)' : ''}
          </div>
          {totalPages > 1 && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setCurrentPage(1)}
                className="p-1.5 rounded-lg border border-[#cde0d3] dark:border-[#244733] disabled:opacity-40 hover:bg-white dark:hover:bg-[#173122] cursor-pointer"
              >
                <ChevronsLeft className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setCurrentPage((p) => Math.max(1, Math.min(totalPages, p) - 1))}
                className="p-1.5 rounded-lg border border-[#cde0d3] dark:border-[#244733] disabled:opacity-40 hover:bg-white dark:hover:bg-[#173122] cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span className="px-2.5 font-bold text-[#164b29] dark:text-[#ecc26a]">
                Page {safePage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setCurrentPage((p) => Math.min(totalPages, Math.min(totalPages, p) + 1))}
                className="p-1.5 rounded-lg border border-[#cde0d3] dark:border-[#244733] disabled:opacity-40 hover:bg-white dark:hover:bg-[#173122] cursor-pointer"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setCurrentPage(totalPages)}
                className="p-1.5 rounded-lg border border-[#cde0d3] dark:border-[#244733] disabled:opacity-40 hover:bg-white dark:hover:bg-[#173122] cursor-pointer"
              >
                <ChevronsRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Mark No Reloan / Unhide Modal */}
      {targetRow && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#112419] border border-[#cde0d3] dark:border-[#244733] shadow-2xl overflow-hidden">
            <div className={`px-5 py-3.5 flex items-center justify-between border-b ${
              modalAction === 'HIDE'
                ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800/50'
                : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/50'
            }`}>
              <div className="flex items-center gap-2">
                {modalAction === 'HIDE' ? (
                  <AlertTriangle className="w-5 h-5 text-rose-600" />
                ) : (
                  <ShieldCheck className="w-5 h-5 text-emerald-600" />
                )}
                <h3 className="text-sm font-black text-slate-900 dark:text-amber-100">
                  {modalAction === 'HIDE' ? 'Mark Do Not Give Reloan' : 'Restore Customer to Eligible List'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setTargetRow(null)}
                className="p-1 rounded-lg hover:bg-black/10 text-slate-500 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleConfirmToggle} className="p-5 space-y-4">
              <div className="p-3 rounded-xl bg-[#edf5ef] dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733] text-xs">
                <div className="font-bold text-slate-900 dark:text-amber-100">{targetRow.customer?.name}</div>
                <div className="text-slate-600 dark:text-stone-400 font-mono text-[11px] mt-0.5" title={targetRow.customer?.customerId}>
                  {formatShortCustomerId(targetRow.customer?.customerId)} &bull; {targetRow.group?.name || 'No Group'}
                </div>
              </div>

              {modalAction === 'HIDE' ? (
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-stone-300 mb-1.5">
                    Reason for Excluding from Reloan (Optional)
                  </label>
                  <textarea
                    rows={3}
                    value={reasonInput}
                    onChange={(e) => setReasonInput(e.target.value)}
                    placeholder="e.g. Irregular collections, dispute on last cycle, shifted out of route..."
                    className="w-full rounded-xl border border-slate-300 dark:border-[#244733] bg-white dark:bg-[#0c1a12] px-3 py-2 text-xs text-slate-900 dark:text-amber-100 focus:outline-none focus:border-rose-500"
                  />
                  <p className="text-[11px] text-slate-500 mt-1.5">
                    Customer will move to the <strong>No Reloan</strong> tab and show a warning if selected in New Loan.
                  </p>
                </div>
              ) : (
                <div className="text-xs text-slate-700 dark:text-stone-300 space-y-1">
                  <p>
                    Are you sure you want to unhide <strong>{targetRow.customer?.name}</strong> and mark them eligible for next loans again?
                  </p>
                  {targetRow.customer?.noReloanReason && (
                    <p className="text-[11px] text-rose-600 dark:text-rose-400">
                      Previous reason: {targetRow.customer.noReloanReason}
                    </p>
                  )}
                </div>
              )}

              {actionError && (
                <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold">
                  {actionError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setTargetRow(null)}
                  className="px-4 py-2 rounded-xl border border-slate-300 dark:border-[#244733] text-xs font-bold text-slate-600 dark:text-stone-300 hover:bg-slate-100 dark:hover:bg-[#173122] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={toggleNoReloanMutation.isPending}
                  className={`px-4 py-2 rounded-xl text-xs font-bold text-white shadow-xs transition cursor-pointer disabled:opacity-60 ${
                    modalAction === 'HIDE'
                      ? 'bg-rose-600 hover:bg-rose-700'
                      : 'bg-emerald-600 hover:bg-emerald-700'
                  }`}
                >
                  {toggleNoReloanMutation.isPending
                    ? 'Saving...'
                    : modalAction === 'HIDE'
                    ? 'Confirm No Reloan'
                    : 'Unhide & Restore'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
