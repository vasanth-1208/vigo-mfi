import React, { useState, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeftRight,
  Plus,
  CheckCircle2,
  Search,
  ArrowDownLeft,
  ArrowUpRight,
  X,
  FileSpreadsheet,
  Coins,
  Calendar,
  Edit3,
  Trash2,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight
} from 'lucide-react';
import { api } from '../services/api';
import { useBranch, useAuth } from '../context/appContexts';
import { usePagePermission } from '../hooks/usePagePermission';
import { extractBranchId, getPageCapabilities } from '../utils/permissions';
import { uiConfirm, uiAlert } from '../utils/uiConfirm';
import { GlassStatCardSkeleton } from '../components/GlassStatCardSkeleton';
import { GlassTableSkeleton } from '../components/GlassTableSkeleton';
import { getIstDateString } from '../utils/dateUtils';
import { SortableTh } from '../components/SortableTh';
import { useTableSort } from '../utils/tableSort';

const GlassTransferTableSkeleton: React.FC<{ columnsCount: number; hasActionColumn?: boolean }> = ({
  columnsCount,
  hasActionColumn = true
}) => (
  <GlassTableSkeleton rows={5} columns={columnsCount} density="relaxed" hasActionColumn={hasActionColumn} />
);

export const Transfers: React.FC = () => {
  const { selectedBranchId, selectedBranch, branches } = useBranch();
  const { user } = useAuth();
  const { canCreate, canEdit, canDelete } = usePagePermission('transfers');
  const canAct = canEdit;
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const urlDate = searchParams.get('date');
  const [dateState, setDateState] = useState<{ syncedUrl: string | null; value: string }>({
    syncedUrl: urlDate,
    value: urlDate || ''
  });
  const dateFilter = urlDate && dateState.syncedUrl !== urlDate ? urlDate : dateState.value;
  const setDateFilter = (nextDate: string) => setDateState({ syncedUrl: urlDate, value: nextDate });

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [directionFilter, setDirectionFilter] = useState<'ALL' | 'RECEIVED' | 'PAID' | 'PENDING'>('ALL');
  const [receivingTransfer, setReceivingTransfer] = useState<any | null>(null);
  const [receiveDate, setReceiveDate] = useState<string>(getIstDateString());
  const [receiveError, setReceiveError] = useState('');

  const [formData, setFormData] = useState({
    sourceBranchId: '',
    destinationBranchId: '',
    amount: '',
    accountType: 'CASH' as 'CASH' | 'BANK',
    purpose: '',
    transferDate: getIstDateString()
  });

  // Edit Transfer State (Manager & Admin)
  const [editingTransfer, setEditingTransfer] = useState<any | null>(null);
  const [editTransferForm, setEditTransferForm] = useState({
    sourceBranchId: '',
    destinationBranchId: '',
    amount: '',
    accountType: 'CASH' as 'CASH' | 'BANK',
    purpose: '',
    transferDate: getIstDateString(),
    receivedDate: '',
    status: 'COMPLETED' as 'COMPLETED' | 'PENDING' | 'CANCELLED'
  });
  const [editTransferError, setEditTransferError] = useState('');

  const { data, isLoading } = useQuery({
    queryKey: ['transfers', selectedBranchId],
    queryFn: () => api.getTransfers({ branchId: selectedBranchId })
  });

  const invalidateTransferCaches = () => {
    queryClient.invalidateQueries({ queryKey: ['transfers'] });
    queryClient.invalidateQueries({ queryKey: ['cashbook'] });
    queryClient.invalidateQueries({ queryKey: ['dailyLedger'] });
    queryClient.invalidateQueries({ queryKey: ['denominations'] });
    queryClient.invalidateQueries({ queryKey: ['dashboardMetrics'] });
    queryClient.invalidateQueries({ queryKey: ['branches'] });
  };

  const transferMutation = useMutation({
    mutationFn: (newTrf: any) => api.createTransfer(newTrf),
    onSuccess: () => {
      invalidateTransferCaches();
      setIsModalOpen(false);
      setFormData({
        sourceBranchId: '',
        destinationBranchId: '',
        amount: '',
        accountType: 'CASH',
        purpose: '',
        transferDate: getIstDateString()
      });
    },
    onError: (err: any) => {
      uiAlert(err.message || 'Failed to create branch transfer');
    }
  });

  const updateTransferMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: any }) => api.updateTransfer(id, data),
    onSuccess: () => {
      invalidateTransferCaches();
      setEditingTransfer(null);
      setEditTransferError('');
    },
    onError: (err: any) => {
      setEditTransferError(err.message || 'Failed to update branch transfer');
    }
  });

  const deleteTransferMutation = useMutation({
    mutationFn: (id: string) => api.deleteTransfer(id),
    onSuccess: () => {
      invalidateTransferCaches();
    },
    onError: (err: any) => {
      uiAlert(err.message || 'Failed to delete branch transfer');
    }
  });

  const receiveTransferMutation = useMutation({
    mutationFn: ({ id, receivedDate }: { id: string; receivedDate: string }) =>
      api.receiveTransfer(id, { receivedDate }),
    onSuccess: () => {
      invalidateTransferCaches();
      setReceivingTransfer(null);
      setReceiveError('');
    },
    onError: (err: any) => {
      setReceiveError(err.message || 'Failed to confirm receipt');
    }
  });

  const handleOpenEditTransfer = (t: any) => {
    setEditingTransfer(t);
    setEditTransferForm({
      sourceBranchId: t.sourceBranchId?._id || t.sourceBranchId || '',
      destinationBranchId: t.destinationBranchId?._id || t.destinationBranchId || '',
      amount: String(t.amount || 0),
      accountType: t.accountType || 'CASH',
      purpose: t.purpose || '',
      transferDate: t.sentDate ? getIstDateString(t.sentDate) : (t.transferDate ? getIstDateString(t.transferDate) : getIstDateString()),
      receivedDate: t.receivedDate ? getIstDateString(t.receivedDate) : '',
      status: t.status || 'COMPLETED'
    });
    setEditTransferError('');
  };

  const handleEditTransferSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const amt = parseFloat(editTransferForm.amount);
    if (!amt || amt <= 0) {
      setEditTransferError('Transfer amount must be greater than zero');
      return;
    }
    if (!editTransferForm.sourceBranchId || !editTransferForm.destinationBranchId) {
      setEditTransferError('Both sending and receiving branches are required');
      return;
    }
    if (editTransferForm.sourceBranchId === editTransferForm.destinationBranchId) {
      setEditTransferError('Sending and receiving branches must be different');
      return;
    }
    updateTransferMutation.mutate({
      id: editingTransfer._id,
      data: {
        sourceBranchId: editTransferForm.sourceBranchId,
        destinationBranchId: editTransferForm.destinationBranchId,
        amount: amt,
        accountType: editTransferForm.accountType,
        purpose: editTransferForm.purpose,
        transferDate: editTransferForm.transferDate,
        receivedDate: editTransferForm.receivedDate || undefined,
        status: editTransferForm.status
      }
    });
  };

  const handleDeleteTransfer = async (t: any) => {
    const ok = await uiConfirm({
      title: 'Delete Branch Transfer',
      subtitle: `${t.transferNumber || 'Transfer'} • ₹${Number(t.amount || 0).toLocaleString('en-IN')}`,
      message: `Are you sure you want to permanently delete branch transfer ${t.transferNumber} of ₹${t.amount?.toLocaleString('en-IN')}?`,
      details: 'This will automatically reverse the linked cashbook ledger entries and adjust vault balances.',
      tone: 'danger',
      confirmLabel: 'Yes, Delete Transfer'
    });
    if (ok) {
      deleteTransferMutation.mutate(t._id);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.sourceBranchId || !formData.destinationBranchId || !formData.amount) {
      uiAlert('Please fill all required transfer fields');
      return;
    }
    if (formData.sourceBranchId === formData.destinationBranchId) {
      uiAlert('Source and destination branches must be different.');
      return;
    }
    const amt = parseFloat(formData.amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      uiAlert('Please enter a valid positive transfer amount.');
      return;
    }
    transferMutation.mutate({
      ...formData,
      amount: amt
    });
  };

  const transfers = useMemo(() => data?.transfers || [], [data?.transfers]);

  // Determine active branch perspective dynamically (supports All Branches or any single branch)
  const isConsolidated = !selectedBranchId;
  const activeBranch = selectedBranch;
  const targetId = activeBranch?._id;
  const targetCode = activeBranch?.code;
  const targetName = activeBranch?.name || 'All Branches';

  // Dynamic aggregates (only COMPLETED transfers count toward receiver inflows; sender outflows apply on PENDING + COMPLETED)
  const completedTransfers = transfers.filter((t: any) => t.status === 'COMPLETED' || !t.status);
  const pendingTransfers = transfers.filter((t: any) => t.status === 'PENDING');
  const receivedList = isConsolidated
    ? completedTransfers
    : completedTransfers.filter((t: any) =>
        (t.destinationBranchId?._id && targetId && String(t.destinationBranchId._id) === String(targetId)) ||
        t.destinationBranchId?.code === targetCode
      );
  const totalReceived = receivedList.reduce((s: number, t: any) => s + (t.amount || 0), 0);
  const receivedCount = receivedList.length;

  const paidTransfers = transfers.filter((t: any) => t.status === 'COMPLETED' || t.status === 'PENDING' || !t.status);
  const paidList = isConsolidated
    ? completedTransfers
    : paidTransfers.filter((t: any) =>
        (t.sourceBranchId?._id && targetId && String(t.sourceBranchId._id) === String(targetId)) ||
        t.sourceBranchId?.code === targetCode
      );
  const totalPaid = paidList.reduce((s: number, t: any) => s + (t.amount || 0), 0);
  const paidCount = paidList.length;

  const netBalance = isConsolidated ? totalReceived : (totalReceived - totalPaid);

  const [pageSize, setPageSize] = useState<number | 'ALL'>(50);
  const transferPageScope = `${search}|${directionFilter}|${dateFilter}|${selectedBranchId}|${String(pageSize)}`;
  const [transferPageState, setTransferPageState] = useState<{ scope: string; page: number }>({
    scope: transferPageScope,
    page: 1
  });
  const currentPage = transferPageState.scope === transferPageScope ? transferPageState.page : 1;
  const setCurrentPage = (updater: number | ((prev: number) => number)) => {
    setTransferPageState((prev) => {
      const base = prev.scope === transferPageScope ? prev.page : 1;
      const next = typeof updater === 'function' ? updater(base) : updater;
      return { scope: transferPageScope, page: next };
    });
  };

  const filteredTransfers = useMemo(() => {
    return transfers.filter((t: any) => {
      const isReceived = isConsolidated
        ? (t.status === 'COMPLETED' || !t.status)
        : ((t.destinationBranchId?._id && targetId && String(t.destinationBranchId._id) === String(targetId)) ||
          t.destinationBranchId?.code === targetCode);
      const isCompleted = t.status === 'COMPLETED' || !t.status;
      const isNotCancelled = t.status === 'COMPLETED' || t.status === 'PENDING' || !t.status;
      if (directionFilter === 'RECEIVED') {
        if (isConsolidated ? !isCompleted : !(isReceived && isCompleted)) return false;
      }
      if (directionFilter === 'PAID') {
        if (isConsolidated ? !isNotCancelled : (isReceived || !isNotCancelled)) return false;
      }
      if (directionFilter === 'PENDING' && t.status !== 'PENDING') return false;

      if (dateFilter) {
        const sendD = t.sentDate || t.transferDate || t.createdAt ? getIstDateString(t.sentDate || t.transferDate || t.createdAt) : '';
        const recvD = t.receivedDate ? getIstDateString(t.receivedDate) : '';
        if (sendD !== dateFilter && recvD !== dateFilter) return false;
      }

      if (!search.trim()) return true;
      const s = search.toLowerCase();
      return (
        t.transferNumber?.toLowerCase().includes(s) ||
        t.counterpartTransferNumber?.toLowerCase().includes(s) ||
        t.purpose?.toLowerCase().includes(s) ||
        t.remarks?.toLowerCase().includes(s) ||
        t.accountType?.toLowerCase().includes(s) ||
        t.status?.toLowerCase().includes(s) ||
        String(t.amount).includes(s) ||
        t.sourceBranchId?.name?.toLowerCase().includes(s) ||
        t.sourceBranchId?.code?.toLowerCase().includes(s) ||
        t.destinationBranchId?.name?.toLowerCase().includes(s) ||
        t.destinationBranchId?.code?.toLowerCase().includes(s) ||
        t.sentById?.name?.toLowerCase().includes(s) ||
        t.receivedById?.name?.toLowerCase().includes(s)
      );
    });
  }, [transfers, targetId, targetCode, isConsolidated, directionFilter, dateFilter, search]);

  const { sortState: trfSortState, toggleSort: toggleTrfSort, sortedRows: sortedTransfers } = useTableSort(filteredTransfers, {
    transferNumber: (t: any) => t.transferNumber || '',
    transferDate: (t: any) => t.transferDate || t.createdAt || '',
    direction: (t: any) => {
      const isRecv = (t.destinationBranchId?._id && targetId && String(t.destinationBranchId._id) === String(targetId)) ||
        t.destinationBranchId?.code === targetCode;
      return isRecv ? 'INFLOW' : 'OUTFLOW';
    },
    status: (t: any) => t.status || '',
    sourceBranch: (t: any) => t.sourceBranchId?.name || '',
    destBranch: (t: any) => t.destinationBranchId?.name || '',
    accountType: (t: any) => t.accountType || '',
    amount: (t: any) => Number(t.amount || 0),
    purpose: (t: any) => t.purpose || ''
  });

  const totalCount = sortedTransfers.length;
  const totalPages = pageSize === 'ALL' ? 1 : Math.max(1, Math.ceil(totalCount / (typeof pageSize === 'number' ? pageSize : 50)));
  const safePage = Math.min(currentPage, totalPages);
  const startIndex = pageSize === 'ALL' ? 0 : (safePage - 1) * (typeof pageSize === 'number' ? pageSize : 50);
  const endIndex = pageSize === 'ALL' ? totalCount : Math.min(startIndex + (typeof pageSize === 'number' ? pageSize : 50), totalCount);

  const pagedTransfers = useMemo(() => {
    if (pageSize === 'ALL') return sortedTransfers;
    return sortedTransfers.slice(startIndex, endIndex);
  }, [sortedTransfers, pageSize, startIndex, endIndex]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-black text-stone-900 tracking-tight flex items-center gap-2.5">
            <ArrowLeftRight className="w-6 h-6 text-amber-700" />
            <span>Branch-to-Branch Cash Transfers</span>
          </h2>
          <p className="text-xs text-stone-500 font-medium mt-0.5">
            Inter-branch cash transfer register: verified liquidity movements and settlement records across branch offices.
          </p>
        </div>
        {canCreate && (
          <button
            onClick={() => {
              const otherBranch = branches.find((b: any) => String(b._id) !== String(activeBranch?._id)) || branches[0];
              setIsModalOpen(true);
              setFormData({
                ...formData,
                sourceBranchId: activeBranch?._id || '',
                destinationBranchId: otherBranch?._id || ''
              });
            }}
            className="inline-flex items-center gap-2 px-4 py-2.5 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white rounded-xl text-xs font-bold shadow-md shadow-emerald-950/20 transition cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Record Branch Transfer</span>
          </button>
        )}
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {isLoading ? (
          <GlassStatCardSkeleton count={4} variant="horizontal" />
        ) : (
          <>
            <div className="glass-card p-4 rounded-2xl flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-500/15 flex items-center justify-center text-amber-800 shrink-0">
                <FileSpreadsheet className="w-5 h-5" />
              </div>
              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-stone-500 dark:text-stone-300">Total Transfers</p>
                <p className="text-xl font-black text-stone-900 dark:text-white mt-0.5">{transfers.length}</p>
                <p className="text-[10px] text-stone-500 dark:text-stone-400 font-medium">Audited Ledger Movements</p>
              </div>
            </div>

            <div className="glass-card p-4 rounded-2xl flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-500/15 flex items-center justify-center text-emerald-700 shrink-0">
                <ArrowDownLeft className="w-5 h-5" />
              </div>
              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-800 dark:text-emerald-300">
                  {isConsolidated ? 'Completed Volume' : 'Received by Branch'}
                </p>
                <p className="text-xl font-black text-emerald-800 dark:text-emerald-400 mt-0.5">₹{totalReceived.toLocaleString('en-IN')}</p>
                <p className="text-[10px] text-stone-500 dark:text-stone-400 font-medium">
                  {receivedCount} {isConsolidated ? 'Completed Transfers' : `Inflow Transactions (${targetName})`}
                </p>
              </div>
            </div>

            <div className="glass-card p-4 rounded-2xl flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-500/15 flex items-center justify-center text-rose-700 shrink-0">
                <ArrowUpRight className="w-5 h-5" />
              </div>
              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-rose-800 dark:text-rose-300">
                  {isConsolidated ? 'Pending / Cancelled' : 'Transferred Out'}
                </p>
                <p className="text-xl font-black text-rose-800 dark:text-rose-400 mt-0.5">
                  ₹{(isConsolidated
                    ? transfers.filter((t: any) => t.status && t.status !== 'COMPLETED').reduce((s: number, t: any) => s + (t.amount || 0), 0)
                    : totalPaid
                  ).toLocaleString('en-IN')}
                </p>
                <p className="text-[10px] text-stone-500 dark:text-stone-400 font-medium">
                  {isConsolidated
                    ? `${transfers.filter((t: any) => t.status && t.status !== 'COMPLETED').length} Non-Completed (${targetName})`
                    : `${paidCount} Outflow Transactions (${targetName})`}
                </p>
              </div>
            </div>

            <div className="glass-card p-4 rounded-2xl flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-500/15 flex items-center justify-center text-[#1f6337] dark:text-[#ecc26a] shrink-0">
                <Coins className="w-5 h-5" />
              </div>
              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-amber-900 dark:text-amber-300">Net Balance ({targetName})</p>
                <p className="text-xl font-black text-amber-900 dark:text-amber-400 mt-0.5">
                  ₹{(isConsolidated ? 0 : Math.abs(netBalance)).toLocaleString('en-IN')}
                </p>
                <p className="text-[10px] text-stone-500 dark:text-stone-400 font-medium">
                  {isConsolidated
                    ? 'Inter-Branch Settled Across All Branches'
                    : (netBalance >= 0 ? `Net Funds Received by ${targetName}` : `Net Transferred Out from ${targetName}`)}
                </p>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Filter Bar */}
      <div className="glass-card p-3 rounded-2xl flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 flex-1">
          <div className="relative flex-1 min-w-[200px] max-w-md">
            <Search className="w-4 h-4 text-stone-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search transfer ref, purpose, or amount..."
              className="w-full pl-9 pr-8 py-2 bg-white border border-[#cde0d3] rounded-xl text-xs font-medium text-stone-800 focus:outline-none focus:border-emerald-600 shadow-xs"
            />
            {search && (
              <button
                onClick={() => setSearch('')}
                className="absolute right-2.5 top-2.5 text-stone-400 hover:text-stone-700 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1 bg-[#dcebe0] p-1 rounded-xl border border-[#cde0d3]">
            <button
              onClick={() => setDirectionFilter('ALL')}
              className={`px-3 py-1 rounded-lg text-xs font-bold transition cursor-pointer ${
                directionFilter === 'ALL'
                  ? 'bg-[#1f6337] text-white shadow-xs'
                  : 'text-stone-700 hover:text-stone-900'
              }`}
            >
              All ({transfers.length})
            </button>
            <button
              onClick={() => setDirectionFilter('RECEIVED')}
              className={`px-3 py-1 rounded-lg text-xs font-bold transition cursor-pointer ${
                directionFilter === 'RECEIVED'
                  ? 'bg-emerald-800 text-white shadow-xs'
                  : 'text-stone-700 hover:text-stone-900'
              }`}
            >
              Received ({receivedCount})
            </button>
            <button
              onClick={() => setDirectionFilter('PAID')}
              className={`px-3 py-1 rounded-lg text-xs font-bold transition cursor-pointer ${
                directionFilter === 'PAID'
                  ? 'bg-rose-800 text-white shadow-xs'
                  : 'text-stone-700 hover:text-stone-900'
              }`}
            >
              Paid ({paidCount})
            </button>
            {pendingTransfers.length > 0 && (
              <button
                onClick={() => setDirectionFilter('PENDING')}
                className={`px-3 py-1 rounded-lg text-xs font-bold transition cursor-pointer ${
                  directionFilter === 'PENDING'
                    ? 'bg-[#1f6337] text-white shadow-xs'
                    : 'text-amber-800 hover:text-[#164b29]'
                }`}
              >
                Pending ({pendingTransfers.length})
              </button>
            )}
          </div>
        </div>

        {/* Page Size Selector */}
        <div className="flex items-center gap-1.5 shrink-0 self-end sm:self-center">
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

      {/* Date Filter Indicator */}
      {dateFilter && (
        <div className="flex items-center justify-between p-3 rounded-2xl bg-amber-50/80 dark:bg-[#173122] border border-amber-200 dark:border-emerald-800/60 text-xs">
          <div className="flex items-center gap-2">
            <Calendar className="w-4 h-4 text-amber-600" />
            <span className="font-bold text-[#164b29] dark:text-amber-200">
              Filtering Transfers for Date: {dateFilter}
            </span>
            <span className="text-amber-700 dark:text-stone-300 font-medium">
              ({filteredTransfers.length} transfer{filteredTransfers.length === 1 ? '' : 's'})
            </span>
          </div>
          <button
            onClick={() => {
              setDateFilter('');
              const newParams = new URLSearchParams(searchParams);
              newParams.delete('date');
              setSearchParams(newParams);
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-[#112419] border border-stone-200 dark:border-stone-700 text-stone-700 dark:text-stone-300 hover:text-stone-950 font-semibold cursor-pointer transition text-[11px]"
          >
            <X className="w-3.5 h-3.5" />
            <span>Show All Dates</span>
          </button>
        </div>
      )}

      {/* Transfers Table */}
      <div className="glass-card rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#edf5ef] text-[#164b29] font-bold uppercase tracking-wider border-b border-[#cde0d3]">
              <tr>
                <SortableTh label="Transfer Ref #" sortKey="transferNumber" sortState={trfSortState} onSort={toggleTrfSort} />
                <SortableTh label="Transfer Date" sortKey="transferDate" sortState={trfSortState} onSort={toggleTrfSort} defaultDir="desc" />
                <SortableTh label="Direction" sortKey="direction" sortState={trfSortState} onSort={toggleTrfSort} />
                <SortableTh label="Status" sortKey="status" sortState={trfSortState} onSort={toggleTrfSort} />
                <SortableTh label="Sending Branch" sortKey="sourceBranch" sortState={trfSortState} onSort={toggleTrfSort} />
                <SortableTh label="Receiving Branch" sortKey="destBranch" sortState={trfSortState} onSort={toggleTrfSort} />
                <SortableTh label="Account" sortKey="accountType" sortState={trfSortState} onSort={toggleTrfSort} />
                <SortableTh label="Transfer Amount" sortKey="amount" sortState={trfSortState} onSort={toggleTrfSort} defaultDir="desc" />
                <SortableTh label="Purpose & Ledger Remarks" sortKey="purpose" sortState={trfSortState} onSort={toggleTrfSort} />
                {canAct && (
                  <th className="px-4 py-3 text-right">Actions</th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#dcebe0]">
              {isLoading ? (
                <GlassTransferTableSkeleton columnsCount={canAct ? 10 : 9} hasActionColumn={canAct} />
              ) : pagedTransfers.length > 0 ? (
                pagedTransfers.map((t: any) => {
                  const isReceived = (t.destinationBranchId?._id && targetId && String(t.destinationBranchId._id) === String(targetId)) ||
                    t.destinationBranchId?.code === targetCode;

                  return (
                    <tr key={t._id} className="hover:bg-[#f2f8f4] transition">
                      <td className="px-4 py-3.5 font-mono font-bold text-stone-900">
                        <div>{t.transferNumber}</div>
                        {t.counterpartTransferNumber && (
                          <div className="text-[10px] font-semibold text-stone-500 mt-0.5">
                            Pair: {t.counterpartTransferNumber}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3.5 font-mono font-bold text-stone-800">
                        <div>Sent: {(t.sentDate || t.transferDate) ? new Date(t.sentDate || t.transferDate).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' }) : '-'}</div>
                        <div className={`text-[10px] font-semibold mt-0.5 ${
                          t.status === 'CANCELLED'
                            ? 'text-stone-400'
                            : t.receivedDate || t.status === 'COMPLETED'
                              ? 'text-emerald-700'
                              : 'text-amber-700'
                        }`}>
                          {t.status === 'CANCELLED'
                            ? 'Cancelled'
                            : `Recv: ${(t.receivedDate || (t.status === 'COMPLETED' ? t.transferDate : null))
                              ? new Date(t.receivedDate || t.transferDate).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' })
                              : 'Pending'}`}
                        </div>
                      </td>
                      <td className="px-4 py-3.5">
                        {isConsolidated ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-black bg-amber-100 text-amber-900 border border-amber-300">
                            <ArrowLeftRight className="w-3 h-3 text-amber-700" />
                            <span>INTER-BRANCH</span>
                          </span>
                        ) : isReceived ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-black bg-emerald-100 text-emerald-800 border border-emerald-300">
                            <ArrowDownLeft className="w-3 h-3 text-emerald-700" />
                            <span>INFLOW</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-black bg-rose-100 text-rose-800 border border-rose-300">
                            <ArrowUpRight className="w-3 h-3 text-rose-700" />
                            <span>OUTFLOW</span>
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3.5">
                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                          t.status === 'COMPLETED'
                            ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                            : t.status === 'PENDING'
                            ? 'bg-amber-100 text-amber-800 border-amber-300'
                            : 'bg-rose-100 text-rose-800 border-rose-300'
                        }`}>
                          {t.status === 'COMPLETED' && <CheckCircle2 className="w-2.5 h-2.5 text-emerald-700" />}
                          <span>{t.status}</span>
                        </span>
                      </td>
                      <td className="px-4 py-3.5 font-bold text-stone-800">
                        {t.sourceBranchId?.name}
                      </td>
                      <td className="px-4 py-3.5 font-bold text-stone-800">
                        {t.destinationBranchId?.name}
                      </td>
                      <td className="px-4 py-3.5 font-mono uppercase text-stone-600 font-semibold">{t.accountType}</td>
                      <td className="px-4 py-3.5 font-mono font-black text-sm text-stone-900">
                        ₹{t.amount?.toLocaleString('en-IN')}
                      </td>
                      <td className="px-4 py-3.5 text-stone-700 font-medium">
                        <span className="bg-[#f5faf6] dark:bg-[#173122] px-2 py-1 rounded border border-[#cde0d3] dark:border-[#244733] text-[10px] leading-tight block whitespace-normal break-words">
                          {t.purpose || '-'}
                        </span>
                      </td>
                      {canAct && (() => {
                        const rowSrcCaps = getPageCapabilities(user, 'transfers', extractBranchId(t.sourceBranchId) || selectedBranchId);
                        const rowDstCaps = getPageCapabilities(user, 'transfers', extractBranchId(t.destinationBranchId) || selectedBranchId);
                        const canMarkReceived =
                          t.status === 'PENDING' &&
                          (isReceived || isConsolidated) &&
                          rowDstCaps.canEdit;
                        return (
                          <td className="px-4 py-3.5 text-right">
                            <div className="flex items-center justify-end gap-1.5 flex-wrap">
                              {canMarkReceived && (
                                <button
                                  onClick={() => {
                                    setReceivingTransfer(t);
                                    setReceiveDate(getIstDateString());
                                    setReceiveError('');
                                  }}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-lg text-[11px] shadow-xs transition cursor-pointer"
                                  title="Confirm receipt and add funds to receiving branch on acceptance date"
                                >
                                  <CheckCircle2 className="w-3 h-3" />
                                  <span>Mark Received</span>
                                </button>
                              )}
                              {rowSrcCaps.canEdit && (
                                <button
                                  onClick={() => handleOpenEditTransfer(t)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-amber-50 hover:bg-amber-100 text-amber-900 font-bold rounded-lg text-[11px] border border-amber-300 transition cursor-pointer"
                                  title="Edit Transfer Details"
                                >
                                  <Edit3 className="w-3 h-3 text-amber-700" />
                                  <span>Edit</span>
                                </button>
                              )}

                              {canDelete && rowSrcCaps.canDelete && (
                                <button
                                  type="button"
                                  disabled={deleteTransferMutation.isPending}
                                  onClick={() => handleDeleteTransfer(t)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-rose-50 hover:bg-rose-100 disabled:opacity-50 text-rose-700 font-bold rounded-lg text-[11px] border border-rose-300 transition cursor-pointer"
                                  title="Delete Transfer"
                                >
                                  <Trash2 className="w-3 h-3 text-rose-600" />
                                  <span>{deleteTransferMutation.isPending ? 'Deleting...' : 'Delete'}</span>
                                </button>
                              )}
                            </div>
                          </td>
                        );
                      })()}
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={canAct ? 10 : 9} className="text-center py-12 text-stone-400 font-medium">
                    No branch transfers found matching filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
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
            <span className="font-bold text-amber-900">{totalCount}</span> Branch Transfers
          </div>

          <div className="flex items-center gap-1.5">
            <button
              onClick={() => setCurrentPage(1)}
              disabled={safePage <= 1}
              className="p-1.5 rounded-lg border border-[#cde0d3] bg-white text-stone-700 hover:bg-stone-50 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
              title="First Page"
            >
              <ChevronsLeft className="w-4 h-4" />
            </button>
            <button
              onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
              disabled={safePage <= 1}
              className="p-1.5 rounded-lg border border-[#cde0d3] bg-white text-stone-700 hover:bg-stone-50 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
              title="Previous Page"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>

            <div className="px-3 py-1 bg-white border border-[#cde0d3] rounded-lg font-bold text-stone-900 text-xs">
              Page {safePage} of {totalPages}
            </div>

            <button
              onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
              disabled={safePage >= totalPages}
              className="p-1.5 rounded-lg border border-[#cde0d3] bg-white text-stone-700 hover:bg-stone-50 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
              title="Next Page"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
            <button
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

      {/* Record Transfer Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/70 p-4">
          <div className="bg-[#ffffff] rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-emerald-900/30 text-xs">
            <div className="flex items-center justify-between border-b border-[#cde0d3] pb-3">
              <h3 className="text-base font-black text-stone-900 flex items-center gap-2">
                <ArrowLeftRight className="w-5 h-5 text-amber-700" />
                <span>Record Branch-to-Branch Transfer</span>
              </h3>
              <button onClick={() => setIsModalOpen(false)} className="p-1 text-stone-400 hover:text-stone-700 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-3.5">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Sending Branch *</label>
                  <select
                    value={formData.sourceBranchId}
                    onChange={(e) => setFormData({ ...formData, sourceBranchId: e.target.value })}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                    required
                  >
                    <option value="">-- Sending Branch --</option>
                    {branches.map((b: any) => (
                      <option key={b._id} value={b._id}>{b.name} ({b.code})</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Receiving Branch *</label>
                  <select
                    value={formData.destinationBranchId}
                    onChange={(e) => setFormData({ ...formData, destinationBranchId: e.target.value })}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                    required
                  >
                    <option value="">-- Receiving Branch --</option>
                    {branches.map((b: any) => (
                      <option key={b._id} value={b._id}>{b.name} ({b.code})</option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Transfer Date *</label>
                  <input
                    type="date"
                    required
                    value={formData.transferDate}
                    onChange={(e) => setFormData({ ...formData, transferDate: e.target.value })}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Transfer Amount (₹) *</label>
                  <input
                    type="number"
                    required
                    min={1}
                    value={formData.amount}
                    onChange={(e) => setFormData({ ...formData, amount: e.target.value })}
                    placeholder="e.g. 25000"
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Account Type *</label>
                  <select
                    value={formData.accountType}
                    onChange={(e) => setFormData({ ...formData, accountType: e.target.value as any })}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                  >
                    <option value="CASH">CASH (Vault)</option>
                    <option value="BANK">BANK (Current Account)</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-bold text-stone-800 mb-1">Purpose / Specific Ledger Note *</label>
                <input
                  type="text"
                  required
                  value={formData.purpose}
                  onChange={(e) => setFormData({ ...formData, purpose: e.target.value })}
                  placeholder="e.g. STAFF SALARY, OFFICE RENT, LOAN ISSUE PURPOSE"
                  className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900 focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#cde0d3]">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-4 py-2 border border-[#cde0d3] rounded-xl font-bold text-stone-700 hover:bg-[#edf5ef] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={transferMutation.isPending}
                  className="px-5 py-2.5 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white rounded-xl font-bold shadow-md shadow-emerald-950/20 disabled:opacity-50 cursor-pointer"
                >
                  {transferMutation.isPending ? 'Initiating...' : 'Initiate Transfer (Deduct Sender Now)'}
                </button>
              </div>
              <p className="text-[10px] text-stone-500 font-medium pt-1">
                Funds are deducted from Sending Branch immediately on Transfer Date and remain Pending until Receiving Branch marks it received.
              </p>
            </form>
          </div>
        </div>
      )}

      {/* Edit Transfer Modal (Manager & Admin - All Fields) */}
      {editingTransfer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/70 p-4">
          <div className="bg-[#ffffff] rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-emerald-900/30 text-xs">
            <div className="flex items-center justify-between border-b border-[#cde0d3] pb-3">
              <div>
                <h3 className="text-base font-black text-stone-900 flex items-center gap-2">
                  <Edit3 className="w-5 h-5 text-amber-700" />
                  <span>Edit Branch Transfer</span>
                </h3>
                <div className="flex items-center gap-2 mt-1">
                  <span className="font-mono text-xs px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-bold border border-amber-300">
                    Ref: {editingTransfer.transferNumber}
                  </span>
                  <p className="text-xs text-stone-500 font-medium">
                    Modify branch transfer details & ledger entries.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setEditingTransfer(null)}
                className="p-1 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-100 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {editTransferError && (
              <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 p-2.5 rounded-xl font-medium">
                {editTransferError}
              </p>
            )}

            <form onSubmit={handleEditTransferSubmit} className="space-y-3.5">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Sending Branch *</label>
                  <select
                    value={editTransferForm.sourceBranchId}
                    onChange={(e) => setEditTransferForm({ ...editTransferForm, sourceBranchId: e.target.value })}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                    required
                  >
                    <option value="">-- Sending Branch --</option>
                    {branches.map((b: any) => (
                      <option key={b._id} value={b._id}>{b.name} ({b.code})</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Receiving Branch *</label>
                  <select
                    value={editTransferForm.destinationBranchId}
                    onChange={(e) => setEditTransferForm({ ...editTransferForm, destinationBranchId: e.target.value })}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                    required
                  >
                    <option value="">-- Receiving Branch --</option>
                    {branches.map((b: any) => (
                      <option key={b._id} value={b._id}>{b.name} ({b.code})</option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Transfer Date *</label>
                  <input
                    type="date"
                    required
                    value={editTransferForm.transferDate}
                    onChange={(e) => setEditTransferForm({ ...editTransferForm, transferDate: e.target.value })}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Transfer Amount (₹) *</label>
                  <input
                    type="number"
                    required
                    min={1}
                    value={editTransferForm.amount}
                    onChange={(e) => setEditTransferForm({ ...editTransferForm, amount: e.target.value })}
                    placeholder="e.g. 25000"
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Account Type *</label>
                  <select
                    value={editTransferForm.accountType}
                    onChange={(e) => setEditTransferForm({ ...editTransferForm, accountType: e.target.value as any })}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                  >
                    <option value="CASH">CASH (Vault)</option>
                    <option value="BANK">BANK (Current Account)</option>
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Status *</label>
                  <select
                    value={editTransferForm.status}
                    onChange={(e) => setEditTransferForm({ ...editTransferForm, status: e.target.value as any })}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                  >
                    <option value="COMPLETED">COMPLETED</option>
                    <option value="PENDING">PENDING</option>
                    <option value="CANCELLED">CANCELLED</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-bold text-stone-800 mb-1">Purpose / Specific Ledger Note *</label>
                <input
                  type="text"
                  required
                  value={editTransferForm.purpose}
                  onChange={(e) => setEditTransferForm({ ...editTransferForm, purpose: e.target.value })}
                  placeholder="e.g. STAFF SALARY, OFFICE RENT, LOAN ISSUE PURPOSE"
                  className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900 focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#cde0d3]">
                <button
                  type="button"
                  onClick={() => setEditingTransfer(null)}
                  className="px-4 py-2 border border-[#cde0d3] rounded-xl font-bold text-stone-700 hover:bg-[#edf5ef] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={updateTransferMutation.isPending}
                  className="px-5 py-2.5 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white rounded-xl font-bold shadow-md shadow-emerald-950/20 disabled:opacity-50 cursor-pointer"
                >
                  {updateTransferMutation.isPending ? 'Saving Changes...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Mark Received Confirmation Modal */}
      {receivingTransfer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/70 p-4">
          <div className="bg-[#ffffff] rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-emerald-700/30 text-xs">
            <div className="flex items-center justify-between border-b border-[#cde0d3] pb-3">
              <div>
                <h3 className="text-base font-black text-stone-900 flex items-center gap-2">
                  <CheckCircle2 className="w-5 h-5 text-emerald-700" />
                  <span>Confirm Receipt of Transfer</span>
                </h3>
                <p className="text-[11px] text-stone-500 mt-0.5 font-mono font-bold">
                  {receivingTransfer.transferNumber}
                  {receivingTransfer.counterpartTransferNumber ? ` • Sender Ref: ${receivingTransfer.counterpartTransferNumber}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReceivingTransfer(null)}
                className="p-1 rounded-lg text-stone-400 hover:text-stone-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 space-y-1">
              <p className="font-bold text-stone-900">
                Amount: <span className="text-emerald-800 text-sm font-black">₹{Number(receivingTransfer.amount || 0).toLocaleString('en-IN')}</span> ({receivingTransfer.accountType})
              </p>
              <p className="text-stone-700">
                From <strong>{receivingTransfer.sourceBranchId?.name}</strong> (Sent{' '}
                {receivingTransfer.sentDate || receivingTransfer.transferDate
                  ? new Date(receivingTransfer.sentDate || receivingTransfer.transferDate).toLocaleDateString('en-GB')
                  : '-'})
              </p>
              <p className="text-stone-700">
                To <strong>{receivingTransfer.destinationBranchId?.name}</strong>
              </p>
            </div>

            {receiveError && (
              <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 p-2.5 rounded-xl font-medium">
                {receiveError}
              </p>
            )}

            <div>
              <label className="block font-bold text-stone-800 mb-1">Receipt Acceptance Date *</label>
              <input
                type="date"
                required
                value={receiveDate}
                onChange={(e) => setReceiveDate(e.target.value)}
                className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
              />
              <p className="text-[10px] text-stone-500 mt-1">
                Funds will be credited to {receivingTransfer.destinationBranchId?.name}&apos;s vault &amp; ledger strictly on this acceptance date.
              </p>
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#cde0d3]">
              <button
                type="button"
                onClick={() => setReceivingTransfer(null)}
                className="px-4 py-2 border border-[#cde0d3] rounded-xl font-bold text-stone-700 hover:bg-[#edf5ef] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={receiveTransferMutation.isPending || !receiveDate}
                onClick={async () => {
                  const ok = await uiConfirm({
                    title: 'Confirm Transfer Receipt?',
                    subtitle: `${receivingTransfer.transferNumber || 'Branch Transfer'} • ${receivingTransfer.sourceBranchId?.name || 'Source'} → ${receivingTransfer.destinationBranchId?.name || 'Destination'}`,
                    message: `Are you sure you want to mark ₹${Number(receivingTransfer.amount || 0).toLocaleString('en-IN')} received into ${receivingTransfer.destinationBranchId?.name || 'destination branch'} (${receivingTransfer.accountType || 'CASH'}) on ${receiveDate}?`,
                    details: 'This immediately credits the destination branch balance and creates the Cashbook CREDIT entry.',
                    tone: 'info',
                    confirmLabel: 'Yes, Mark Received'
                  });
                  if (!ok) return;
                  receiveTransferMutation.mutate({
                    id: receivingTransfer._id,
                    receivedDate: receiveDate
                  });
                }}
                className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold shadow-md disabled:opacity-50 cursor-pointer"
              >
                {receiveTransferMutation.isPending ? 'Crediting...' : 'Confirm Mark Received'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
