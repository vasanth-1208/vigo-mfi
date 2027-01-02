import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeftRight,
  ArrowRight,
  Building2,
  Edit3,
  Landmark,
  Loader2,
  Plus,
  Search,
  Trash2,
  Wallet,
  X
} from 'lucide-react';
import { api } from '../services/api';
import { useBranch } from '../context/appContexts';
import { usePagePermission } from '../hooks/usePagePermission';
import { getIstDateString } from '../utils/dateUtils';
import { GlassTableSkeleton } from './GlassTableSkeleton';
import { DateInputWithArrows } from './DateInputWithArrows';
import { uiConfirm, uiAlert } from '../utils/uiConfirm';

const formatDisplayDate = (dateKey?: string): string => {
  if (!dateKey) return '—';
  const clean = String(dateKey).split('T')[0];
  const [y, m, d] = clean.split('-');
  if (!y || !m || !d) return clean;
  return `${d}/${m}/${y}`;
};

interface CashBankNotesPanelProps {
  openCreateSignal?: number;
  searchText?: string;
  onSearchTextChange?: (val: string) => void;
}

export const CashBankNotesPanel: React.FC<CashBankNotesPanelProps> = ({
  openCreateSignal = 0,
  searchText: controlledSearch,
  onSearchTextChange
}) => {
  const { selectedBranchId, isReadOnlyBranch } = useBranch();
  const isConsolidated = !selectedBranchId || selectedBranchId === 'ALL' || isReadOnlyBranch;
  const { canCreate, canEdit, canDelete } = usePagePermission('cashbook');
  const queryClient = useQueryClient();

  const [localSearch, setLocalSearch] = useState('');
  const searchText = controlledSearch !== undefined ? controlledSearch : localSearch;
  const setSearchText = onSearchTextChange || setLocalSearch;
  const [directionFilter, setDirectionFilter] = useState<'ALL' | 'CASH_TO_BANK' | 'BANK_TO_CASH'>('ALL');

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [dateKey, setDateKey] = useState<string>(getIstDateString());
  const [direction, setDirection] = useState<'CASH_TO_BANK' | 'BANK_TO_CASH'>('CASH_TO_BANK');
  const [amount, setAmount] = useState<string>('');
  const [bankAccountId, setBankAccountId] = useState<string>('');
  const [bankAccountLabel, setBankAccountLabel] = useState<string>('');
  const [staffId, setStaffId] = useState<string>('');
  const [staffName, setStaffName] = useState<string>('');
  const [remarks, setRemarks] = useState<string>('');

  const resetForm = () => {
    setEditingId(null);
    setDateKey(getIstDateString());
    setDirection('CASH_TO_BANK');
    setAmount('');
    setBankAccountId('');
    setBankAccountLabel('');
    setStaffId('');
    setStaffName('');
    setRemarks('');
  };

  const prevSignalRef = useRef(openCreateSignal);
  useEffect(() => {
    if (openCreateSignal > prevSignalRef.current) {
      resetForm();
      setIsModalOpen(true);
    }
    prevSignalRef.current = openCreateSignal;
  }, [openCreateSignal]);

  const { data: notesData, isLoading: isNotesLoading } = useQuery({
    queryKey: ['cashBankNotes', selectedBranchId, searchText, directionFilter],
    queryFn: () =>
      api.getCashBankNotes({
        branchId: selectedBranchId,
        search: searchText.trim() || undefined,
        direction: directionFilter !== 'ALL' ? directionFilter : undefined
      })
  });

  const { data: usersData } = useQuery({
    queryKey: ['users', selectedBranchId],
    queryFn: () => api.getUsers({ branchId: selectedBranchId && selectedBranchId !== 'ALL' ? selectedBranchId : undefined }),
    enabled: Boolean(selectedBranchId),
    staleTime: 5 * 60 * 1000
  });

  const staffOptions = useMemo(() => {
    const rawUsers = (usersData?.users || []) as any[];
    return rawUsers
      .filter((u: any) => {
        if (u.active === false || u.isActive === false) return false;
        if (!selectedBranchId || selectedBranchId === 'ALL') return true;
        const uBranchId = u.branchId?._id ? String(u.branchId._id) : (u.branchId ? String(u.branchId) : '');
        return !uBranchId || uBranchId === String(selectedBranchId);
      })
      .sort((a: any, b: any) => String(a.name || '').localeCompare(String(b.name || '')));
  }, [usersData, selectedBranchId]);

  const saveMutation = useMutation({
    mutationFn: (payload: { id?: string; body: any }) =>
      payload.id
        ? api.updateCashBankNote(payload.id, payload.body)
        : api.createCashBankNote(payload.body),
    onSuccess: (_res, vars) => {
      queryClient.invalidateQueries({ queryKey: ['cashBankNotes'] });
      setIsModalOpen(false);
      resetForm();
      uiAlert(vars.id ? 'Cash <-> Bank note updated.' : 'Cash <-> Bank note logged (Ledger unaffected).');
    },
    onError: (err: any) => {
      uiAlert(err.message || 'Failed to save Cash <-> Bank note');
    }
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteCashBankNote(id, { branchId: selectedBranchId }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['cashBankNotes'] });
      uiAlert('Cash <-> Bank note deleted.');
    },
    onError: (err: any) => {
      uiAlert(err.message || 'Failed to delete Cash <-> Bank note');
    }
  });

  const entries: any[] = notesData?.entries || [];
  const cashToBankTotal: number = Number(notesData?.cashToBankTotal || 0);
  const bankToCashTotal: number = Number(notesData?.bankToCashTotal || 0);
  const liveBalances = notesData?.liveBalances || { cashBalance: 0, bankBalance: 0, currentAccounts: [] };
  const currentAccounts: any[] = liveBalances.currentAccounts || [];
  const showActionCol = !isConsolidated && (canEdit || canDelete);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isConsolidated || !selectedBranchId) {
      uiAlert('Please select a specific branch before adding a Cash <-> Bank note.');
      return;
    }
    const parsedAmt = parseFloat(amount);
    if (!Number.isFinite(parsedAmt) || parsedAmt <= 0) {
      uiAlert('Please enter a valid positive Amount.');
      return;
    }
    saveMutation.mutate({
      id: editingId || undefined,
      body: {
        branchId: selectedBranchId,
        date: dateKey,
        direction,
        amount: parsedAmt,
        bankAccountId: bankAccountId || '',
        bankAccountLabel: bankAccountLabel.trim(),
        staffId: staffId || null,
        staffName: staffName || '',
        remarks: remarks.trim()
      }
    });
  };

  const handleStartEdit = (row: any) => {
    setEditingId(String(row._id));
    setDateKey(row.dateKey || getIstDateString());
    setDirection(row.direction === 'BANK_TO_CASH' ? 'BANK_TO_CASH' : 'CASH_TO_BANK');
    setAmount(String(Number(row.amount || 0) || ''));
    setBankAccountId(row.bankAccountId ? String(row.bankAccountId) : '');
    setBankAccountLabel(row.bankAccountLabel || '');
    setStaffId(row.staffId ? String(row.staffId._id || row.staffId) : '');
    setStaffName(row.staffName || '');
    setRemarks(row.remarks || '');
    setIsModalOpen(true);
  };

  const handleDelete = async (row: any) => {
    const label = row.direction === 'CASH_TO_BANK' ? 'Cash -> Bank' : 'Bank -> Cash';
    const ok = await uiConfirm({
      title: 'Delete Cash <-> Bank Note',
      subtitle: `${label} • ₹${Number(row.amount || 0).toLocaleString('en-IN')}`,
      message: `Permanently delete this memo note from ${formatDisplayDate(row.dateKey)}?`,
      tone: 'danger',
      confirmLabel: 'Yes, Delete Note'
    });
    if (!ok) return;
    deleteMutation.mutate(String(row._id));
  };

  return (
    <div className="space-y-4">
      {/* Live Balances Snapshot Banner */}
      <div className="glass-card p-4 rounded-2xl border border-[#cde0d3] dark:border-[#244733] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="p-2.5 rounded-xl bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 shrink-0">
            <ArrowLeftRight className="w-5 h-5" />
          </div>
          <div>
            <p className="text-xs font-black text-stone-900 dark:text-white">
              Live Branch Balances Snapshot (Memo Only — Does Not Modify Ledger)
            </p>
            <p className="text-[11px] text-stone-500 dark:text-stone-400 font-medium mt-0.5">
              Records physical Cash Vault & Bank/CA balances live at entry time for tracking Cash ↔ Bank handovers separately from Cashbook.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="px-3.5 py-2 rounded-xl bg-[#f5faf6] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733]">
            <p className="text-[10px] font-bold uppercase tracking-wider text-stone-500">Live Cash Vault</p>
            <p className="text-sm font-black font-mono text-emerald-800 dark:text-emerald-300">
              ₹{Number(liveBalances.cashBalance || 0).toLocaleString('en-IN')}
            </p>
          </div>
          <div className="px-3.5 py-2 rounded-xl bg-[#f5faf6] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733]">
            <p className="text-[10px] font-bold uppercase tracking-wider text-stone-500">Live Bank / CA Total</p>
            <p className="text-sm font-black font-mono text-blue-700 dark:text-blue-400">
              ₹{Number(liveBalances.bankBalance || 0).toLocaleString('en-IN')}
            </p>
          </div>
        </div>
      </div>

      {/* 3-Card Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="glass-card px-4 py-3 rounded-2xl flex items-center justify-between gap-3">
          <div>
            <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Cash → Bank</p>
            <p className="text-lg font-black text-blue-700 dark:text-blue-400 font-mono mt-0.5">
              ₹{cashToBankTotal.toLocaleString('en-IN')}
            </p>
            <p className="text-[10px] text-stone-400 font-medium">
              {entries.filter((e) => e.direction === 'CASH_TO_BANK').length} cash deposit notes
            </p>
          </div>
          <div className="p-2 rounded-xl bg-blue-500/10 text-blue-700 dark:text-blue-400">
            <Landmark className="w-4 h-4" />
          </div>
        </div>

        <div className="glass-card px-4 py-3 rounded-2xl flex items-center justify-between gap-3">
          <div>
            <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Bank → Cash</p>
            <p className="text-lg font-black text-emerald-700 dark:text-emerald-400 font-mono mt-0.5">
              ₹{bankToCashTotal.toLocaleString('en-IN')}
            </p>
            <p className="text-[10px] text-stone-400 font-medium">
              {entries.filter((e) => e.direction === 'BANK_TO_CASH').length} bank withdrawal notes
            </p>
          </div>
          <div className="p-2 rounded-xl bg-emerald-500/10 text-emerald-700 dark:text-emerald-400">
            <Wallet className="w-4 h-4" />
          </div>
        </div>

        <div className="glass-card px-4 py-3 rounded-2xl flex items-center justify-between gap-3">
          <div>
            <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">
              Net Memo Diff ({entries.length})
            </p>
            <p className="text-lg font-black text-emerald-950 dark:text-emerald-300 font-mono mt-0.5">
              {bankToCashTotal - cashToBankTotal < 0
                ? `-₹${Math.abs(bankToCashTotal - cashToBankTotal).toLocaleString('en-IN')}`
                : `₹${(bankToCashTotal - cashToBankTotal).toLocaleString('en-IN')}`}
            </p>
            <p className="text-[10px] text-stone-400 font-medium">Unlinked from Cashbook & Ledger</p>
          </div>
          <div className="p-2 rounded-xl bg-emerald-500/15 text-emerald-800 dark:text-emerald-300">
            <Building2 className="w-4 h-4" />
          </div>
        </div>
      </div>

      {isConsolidated && (
        <div className="px-4 py-2.5 rounded-xl border border-emerald-300 dark:border-emerald-800/40 bg-emerald-50/70 dark:bg-emerald-950/20 text-[11px] font-bold text-emerald-900 dark:text-emerald-300">
          Consolidated All-Branches view is read-only. Select a specific branch above to log a Cash ↔ Bank note.
        </div>
      )}

      {/* Register Table */}
      <div className="glass-card rounded-2xl overflow-hidden">
        <div className="p-3.5 bg-[#edf5ef] dark:bg-[#163322] border-b border-[#cde0d3] dark:border-[#244733] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <ArrowLeftRight className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
            <h4 className="text-xs font-black text-stone-900 dark:text-white">
              Cash ↔ Bank Notes Register ({entries.length})
            </h4>
            <div className="flex items-center gap-1 ml-2">
              {(['ALL', 'CASH_TO_BANK', 'BANK_TO_CASH'] as const).map((dirOpt) => (
                <button
                  key={dirOpt}
                  type="button"
                  onClick={() => setDirectionFilter(dirOpt)}
                  className={`px-2.5 py-1 rounded-lg text-[10px] font-bold transition cursor-pointer ${
                    directionFilter === dirOpt
                      ? 'bg-[#1f6337] text-white'
                      : 'bg-white dark:bg-[#0d1d14] text-stone-600 dark:text-stone-300 border border-[#cde0d3] dark:border-[#244733]'
                  }`}
                >
                  {dirOpt === 'ALL' ? 'All' : dirOpt === 'CASH_TO_BANK' ? 'Cash → Bank' : 'Bank → Cash'}
                </button>
              ))}
            </div>
          </div>
          <div className="relative w-full sm:w-72">
            <Search className="w-3.5 h-3.5 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="Search staff, bank, remarks..."
              className="w-full pl-8 pr-3 py-1.5 bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-semibold text-stone-900 dark:text-white focus:outline-none focus:border-emerald-600"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-[#f5faf6] dark:bg-[#0d2219] text-emerald-950 dark:text-emerald-200 font-bold uppercase text-[11px] tracking-wider border-b border-[#cde0d3] dark:border-[#244733]">
              <tr>
                <th className="px-4 py-2.5 w-12">S.No</th>
                <th className="px-4 py-2.5 whitespace-nowrap">Date</th>
                <th className="px-4 py-2.5 whitespace-nowrap">Direction</th>
                <th className="px-4 py-2.5 text-right whitespace-nowrap">Amount (₹)</th>
                <th className="px-4 py-2.5">Bank / CA Account</th>
                <th className="px-4 py-2.5">Staff</th>
                <th className="px-4 py-2.5 text-right whitespace-nowrap">Live Cash (At Entry)</th>
                <th className="px-4 py-2.5 text-right whitespace-nowrap">Live Bank (At Entry)</th>
                <th className="px-4 py-2.5 min-w-[180px]">Remarks</th>
                {showActionCol && <th className="px-4 py-2.5 text-right">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#dcebe0] dark:divide-[#244733]">
              {isNotesLoading ? (
                <GlassTableSkeleton rows={4} columns={showActionCol ? 10 : 9} hasActionColumn={showActionCol} />
              ) : entries.length > 0 ? (
                entries.map((row, idx) => {
                  const isC2B = row.direction === 'CASH_TO_BANK';
                  return (
                    <tr key={row._id} className="hover:bg-[#edf5ef] dark:hover:bg-[#163322] transition">
                      <td className="px-4 py-3 font-mono font-bold text-stone-500">{idx + 1}</td>
                      <td className="px-4 py-3 font-mono font-semibold text-stone-700 dark:text-stone-300 whitespace-nowrap">
                        {formatDisplayDate(row.dateKey || row.date)}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-black uppercase ${
                            isC2B
                              ? 'bg-blue-100 dark:bg-blue-950/50 text-blue-800 dark:text-blue-300'
                              : 'bg-emerald-100 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300'
                          }`}
                        >
                          {isC2B ? 'Cash → Bank' : 'Bank → Cash'}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-black whitespace-nowrap text-stone-900 dark:text-white">
                        ₹{Number(row.amount || 0).toLocaleString('en-IN')}
                      </td>
                      <td className="px-4 py-3 font-semibold text-stone-700 dark:text-stone-300">
                        {row.bankAccountLabel || 'Branch Bank / CA'}
                      </td>
                      <td className="px-4 py-3 font-semibold text-stone-700 dark:text-stone-300 whitespace-nowrap">
                        {row.staffName || '—'}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-bold text-emerald-800 dark:text-emerald-300 whitespace-nowrap">
                        ₹{Number(row.liveCashBalanceAtEntry || 0).toLocaleString('en-IN')}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-bold text-blue-700 dark:text-blue-400 whitespace-nowrap">
                        ₹{Number(row.liveBankBalanceAtEntry || 0).toLocaleString('en-IN')}
                      </td>
                      <td className="px-4 py-3 text-stone-700 dark:text-stone-300">
                        <span className="bg-[#f5faf6] dark:bg-[#173122] px-2 py-1 rounded border border-[#cde0d3] dark:border-[#244733] text-[10px] leading-tight block whitespace-normal break-words">
                          {row.remarks || '—'}
                        </span>
                      </td>
                      {showActionCol && (
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {canEdit && (
                              <button
                                type="button"
                                onClick={() => handleStartEdit(row)}
                                className="p-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 transition cursor-pointer"
                                title="Edit note"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {canDelete && (
                              <button
                                type="button"
                                disabled={deleteMutation.isPending}
                                onClick={() => handleDelete(row)}
                                className="p-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 hover:bg-rose-100 transition cursor-pointer disabled:opacity-50"
                                title="Delete note"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={showActionCol ? 10 : 9} className="text-center py-8 text-stone-400 font-medium">
                    No Cash ↔ Bank notes recorded yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add / Edit Modal */}
      {isModalOpen && (editingId ? canEdit : canCreate) && !isConsolidated && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/60 p-4">
          <div className="bg-white dark:bg-[#112419] rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-[#cde0d3] dark:border-[#244733]">
            <div className="flex items-center justify-between border-b border-[#dcebe0] dark:border-[#244733] pb-3">
              <h3 className="text-base font-black text-stone-900 dark:text-white flex items-center gap-2">
                <ArrowLeftRight className="w-5 h-5 text-emerald-600" />
                <span>{editingId ? 'Edit Cash ↔ Bank Note' : 'Log Cash ↔ Bank Note'}</span>
              </h3>
              <button
                type="button"
                onClick={() => {
                  setIsModalOpen(false);
                  resetForm();
                }}
                className="p-1 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-[#edf5ef] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Entry-Time Live Balances Preview */}
            <div className="grid grid-cols-2 gap-2.5 p-3 rounded-xl bg-[#f5faf6] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733]">
              <div>
                <p className="text-[10px] font-bold uppercase text-stone-500">Live Cash Vault Now</p>
                <p className="text-sm font-black font-mono text-emerald-800 dark:text-emerald-300">
                  ₹{Number(liveBalances.cashBalance || 0).toLocaleString('en-IN')}
                </p>
              </div>
              <div>
                <p className="text-[10px] font-bold uppercase text-stone-500">Live Bank / CA Now</p>
                <p className="text-sm font-black font-mono text-blue-700 dark:text-blue-400">
                  ₹{Number(liveBalances.bankBalance || 0).toLocaleString('en-IN')}
                </p>
              </div>
            </div>

            <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
              <div>
                <label className="block font-semibold text-stone-700 dark:text-stone-300 mb-1">
                  Transfer Direction *
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setDirection('CASH_TO_BANK')}
                    className={`flex items-center justify-center gap-1.5 py-2.5 rounded-xl border font-bold transition cursor-pointer ${
                      direction === 'CASH_TO_BANK'
                        ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                        : 'bg-[#f5faf6] dark:bg-[#0d1d14] text-stone-700 dark:text-stone-300 border-[#cde0d3] dark:border-[#244733]'
                    }`}
                  >
                    <span>Cash</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                    <span>Bank</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setDirection('BANK_TO_CASH')}
                    className={`flex items-center justify-center gap-1.5 py-2.5 rounded-xl border font-bold transition cursor-pointer ${
                      direction === 'BANK_TO_CASH'
                        ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                        : 'bg-[#f5faf6] dark:bg-[#0d1d14] text-stone-700 dark:text-stone-300 border-[#cde0d3] dark:border-[#244733]'
                    }`}
                  >
                    <span>Bank</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                    <span>Cash</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-stone-700 dark:text-stone-300 mb-1">
                    Amount (₹) *
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="1"
                    required
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    placeholder="e.g. 50000"
                    className="w-full px-3 py-2 bg-[#f5faf6] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-sm font-bold font-mono text-stone-900 dark:text-white focus:outline-none focus:border-emerald-600"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-stone-700 dark:text-stone-300 mb-1">
                    Date *
                  </label>
                  <DateInputWithArrows required value={dateKey} onChange={setDateKey} className="w-full" />
                </div>
              </div>

              {currentAccounts.length > 0 ? (
                <div>
                  <label className="block font-semibold text-stone-700 dark:text-stone-300 mb-1">
                    Bank / Current Account
                  </label>
                  <select
                    value={bankAccountId}
                    onChange={(e) => {
                      const id = e.target.value;
                      setBankAccountId(id);
                      const ca = currentAccounts.find((c: any) => String(c._id) === id);
                      setBankAccountLabel(ca ? `${ca.label}${ca.accountNumber ? ` (${ca.accountNumber})` : ''}` : '');
                    }}
                    className="w-full px-3 py-2 bg-[#f5faf6] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-semibold text-stone-900 dark:text-white focus:outline-none focus:border-emerald-600"
                  >
                    <option value="">-- Branch Bank / CA (Total ₹{Number(liveBalances.bankBalance || 0).toLocaleString('en-IN')}) --</option>
                    {currentAccounts.map((ca: any) => (
                      <option key={ca._id} value={ca._id}>
                        {ca.label} {ca.accountNumber ? `(${ca.accountNumber})` : ''} — ₹{Number(ca.balance || 0).toLocaleString('en-IN')}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div>
                  <label className="block font-semibold text-stone-700 dark:text-stone-300 mb-1">
                    Bank / Account Label
                  </label>
                  <input
                    type="text"
                    value={bankAccountLabel}
                    onChange={(e) => setBankAccountLabel(e.target.value)}
                    placeholder="e.g. Branch CA / SBI"
                    className="w-full px-3 py-2 bg-[#f5faf6] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-semibold text-stone-900 dark:text-white focus:outline-none focus:border-emerald-600"
                  />
                </div>
              )}

              <div>
                <label className="block font-semibold text-stone-700 dark:text-stone-300 mb-1">
                  Staff (All Branch Staff)
                </label>
                <select
                  value={staffId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setStaffId(id);
                    const matched = staffOptions.find((u: any) => String(u._id) === id);
                    setStaffName(matched ? String(matched.name || matched.username || '') : '');
                  }}
                  className="w-full px-3 py-2 bg-[#f5faf6] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-semibold text-stone-900 dark:text-white focus:outline-none focus:border-emerald-600"
                >
                  <option value="">-- Select Staff (Optional) --</option>
                  {staffOptions.map((u: any) => (
                    <option key={u._id} value={u._id}>
                      {u.name} ({String(u.role || '').replace('_', ' ')})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-semibold text-stone-700 dark:text-stone-300 mb-1">
                  Remarks
                </label>
                <textarea
                  rows={2}
                  value={remarks}
                  onChange={(e) => setRemarks(e.target.value)}
                  placeholder="Optional reference / slip note..."
                  className="w-full px-3 py-2 bg-[#f5faf6] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-semibold text-stone-900 dark:text-white focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#dcebe0] dark:border-[#244733]">
                <button
                  type="button"
                  onClick={() => {
                    setIsModalOpen(false);
                    resetForm();
                  }}
                  className="px-4 py-2 border border-[#cde0d3] dark:border-[#244733] rounded-xl font-semibold text-stone-600 dark:text-stone-300 hover:bg-[#edf5ef] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saveMutation.isPending}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] text-white rounded-xl font-black shadow-md shadow-emerald-950/20 hover:from-emerald-600 hover:to-[#1f6337] transition cursor-pointer disabled:opacity-50"
                >
                  {saveMutation.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                  <span>{saveMutation.isPending ? 'Saving...' : editingId ? 'Update Note' : 'Save Note'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
