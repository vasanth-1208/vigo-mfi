import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowDownLeft,
  ArrowUp,
  ArrowUpDown,
  ArrowUpRight,
  ClipboardList,
  Edit3,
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
import { formatShortCustomerId, formatShortGroupCode, matchesCustomerIdSearch, matchesGroupCodeSearch } from '../utils/loanNumber';
import { GlassTableSkeleton } from './GlassTableSkeleton';
import { DateInputWithArrows } from './DateInputWithArrows';
import { uiConfirm, uiAlert } from '../utils/uiConfirm';

const extractGroupId = (val: any): string => {
  if (!val) return '';
  if (typeof val === 'object') return String(val._id || val.id || '').trim();
  return String(val).trim();
};

const extractCustomerGroupId = (c: any): string =>
  extractGroupId(c?.activeGroupId) || extractGroupId(c?.loan?.groupId) || extractGroupId(c?.groupId);

const extractCustomerGroupName = (c: any): string =>
  (typeof c?.activeGroupId === 'object' ? c.activeGroupId?.name : '') ||
  (typeof c?.loan?.groupId === 'object' ? c.loan.groupId?.name : '') ||
  (typeof c?.groupId === 'object' ? c.groupId?.name : '') ||
  '';

const formatDisplayDate = (dateKey?: string): string => {
  if (!dateKey) return '—';
  const clean = String(dateKey).split('T')[0];
  const [y, m, d] = clean.split('-');
  if (y && m && d) return `${d}/${m}/${y}`;
  return clean;
};

interface TakeToCoverPanelProps {
  openCreateSignal?: number;
  searchText?: string;
  onSearchTextChange?: (value: string) => void;
}

export const TakeToCoverPanel: React.FC<TakeToCoverPanelProps> = ({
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

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [dateKey, setDateKey] = useState<string>(getIstDateString());
  const [entryType, setEntryType] = useState<'CREDIT' | 'DEBIT'>('CREDIT');
  const [groupId, setGroupId] = useState<string>('');
  const [isOtherGroup, setIsOtherGroup] = useState<boolean>(false);
  const [groupSearch, setGroupSearch] = useState<string>('');
  const [groupDropdownOpen, setGroupDropdownOpen] = useState(false);
  const [customerId, setCustomerId] = useState<string>('');
  const [isOtherCustomer, setIsOtherCustomer] = useState<boolean>(false);
  const [customerSearch, setCustomerSearch] = useState<string>('');
  const [customerDropdownOpen, setCustomerDropdownOpen] = useState(false);
  const [staffId, setStaffId] = useState<string>('');
  const [staffName, setStaffName] = useState<string>('');
  const [amount, setAmount] = useState<string>('');
  const [remarks, setRemarks] = useState<string>('');

  const [sortCol, setSortCol] = useState<'date' | 'customerName' | 'groupName' | 'staffName' | 'amount' | 'remarks'>('date');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  const handleSort = (col: 'date' | 'customerName' | 'groupName' | 'staffName' | 'amount' | 'remarks') => {
    if (sortCol === col) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortCol(col);
      setSortDir('asc');
    }
  };

  const resetForm = () => {
    setEditingId(null);
    setDateKey(getIstDateString());
    setEntryType('CREDIT');
    setGroupId('');
    setIsOtherGroup(false);
    setGroupSearch('');
    setCustomerId('');
    setIsOtherCustomer(false);
    setCustomerSearch('');
    setStaffId('');
    setStaffName('');
    setAmount('');
    setRemarks('');
    setGroupDropdownOpen(false);
    setCustomerDropdownOpen(false);
  };

  const prevSignalRef = useRef(openCreateSignal);
  useEffect(() => {
    if (openCreateSignal > prevSignalRef.current) {
      resetForm();
      setIsModalOpen(true);
    }
    prevSignalRef.current = openCreateSignal;
  }, [openCreateSignal]);

  const { data: coverData, isLoading: isCoverLoading } = useQuery({
    queryKey: ['takeToCover', selectedBranchId, searchText],
    queryFn: () => api.getTakeToCover({ branchId: selectedBranchId, search: searchText.trim() || undefined })
  });

  const { data: groupsData } = useQuery({
    queryKey: ['takeToCoverGroups', selectedBranchId],
    queryFn: () => api.getGroups({ branchId: selectedBranchId, limit: 2000 }),
    enabled: !isConsolidated && Boolean(selectedBranchId),
    staleTime: 5 * 60 * 1000
  });

  const { data: customersData, isLoading: isCustomersLoading } = useQuery({
    queryKey: ['takeToCoverCustomers', selectedBranchId],
    queryFn: () => api.getCustomers({ branchId: selectedBranchId, limit: 5000 }),
    enabled: !isConsolidated && Boolean(selectedBranchId),
    staleTime: 5 * 60 * 1000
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

  const groups = useMemo(() => (groupsData?.groups || []) as any[], [groupsData]);
  const customers = useMemo(() => (customersData?.customers || []) as any[], [customersData]);

  const filteredGroups = useMemo(() => {
    const q = groupSearch.trim().toLowerCase();
    if (!q || (isOtherGroup && q === 'other')) return groups.slice(0, 80);
    return groups
      .filter((g) => !q || (g.name || '').toLowerCase().includes(q) || matchesGroupCodeSearch(g.groupCode, q))
      .slice(0, 80);
  }, [groups, groupSearch, isOtherGroup]);

  const filteredCustomers = useMemo(() => {
    const q = customerSearch.trim().toLowerCase();
    const base = groupId
      ? customers.filter((c) => extractCustomerGroupId(c) === groupId)
      : customers;
    if (!q || (isOtherCustomer && q === 'other')) return base.slice(0, 80);
    return base
      .filter((c) => `${c.name || ''} ${c.phone || ''}`.toLowerCase().includes(q) || matchesCustomerIdSearch(c.customerId, q))
      .slice(0, 80);
  }, [customers, groupId, customerSearch, isOtherCustomer]);

  const saveMutation = useMutation({
    mutationFn: (payload: { id?: string; body: any }) =>
      payload.id
        ? api.updateTakeToCover(payload.id, payload.body)
        : api.createTakeToCover(payload.body),
    onSuccess: (_res, vars) => {
      queryClient.invalidateQueries({ queryKey: ['takeToCover'] });
      setIsModalOpen(false);
      resetForm();
      uiAlert(vars.id ? 'Take to Cover entry updated.' : 'Take to Cover entry added.');
    },
    onError: (err: any) => {
      uiAlert(err.message || 'Failed to save Take to Cover entry');
    }
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteTakeToCover(id, { branchId: selectedBranchId }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['takeToCover'] });
    },
    onError: (err: any) => {
      uiAlert(err.message || 'Failed to delete Take to Cover entry');
    }
  });

  const handleSelectGroup = (g: any) => {
    const nextGid = String(g._id);
    setIsOtherGroup(false);
    setGroupId(nextGid);
    setGroupSearch(g.name || '');
    setGroupDropdownOpen(false);
    if (customerId) {
      const currentCust = customers.find((c) => String(c._id) === customerId);
      if (currentCust && extractCustomerGroupId(currentCust) !== nextGid) {
        setCustomerId('');
        setIsOtherCustomer(false);
        setCustomerSearch('');
      }
    }
  };

  const handleSelectOtherGroup = () => {
    setIsOtherGroup(true);
    setGroupId('');
    setGroupSearch((prev) => (!groupId && prev.trim() ? prev.trim() : 'Other'));
    setGroupDropdownOpen(false);
  };

  const handleSelectCustomer = (c: any) => {
    setIsOtherCustomer(false);
    setCustomerId(String(c._id));
    setCustomerSearch(c.name || '');
    setCustomerDropdownOpen(false);
    const cGrpId = extractCustomerGroupId(c);
    if (!isOtherGroup && cGrpId && cGrpId !== groupId) {
      const matchedGrp = groups.find((g) => String(g._id) === cGrpId);
      setGroupId(cGrpId);
      setGroupSearch(matchedGrp?.name || extractCustomerGroupName(c));
    }
  };

  const handleSelectOtherCustomer = () => {
    setIsOtherCustomer(true);
    setCustomerId('');
    setCustomerSearch((prev) => (!customerId && prev.trim() ? prev.trim() : 'Other'));
    setCustomerDropdownOpen(false);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isConsolidated || !selectedBranchId) {
      uiAlert('Please select a specific branch before adding a Take to Cover entry.');
      return;
    }
    const cleanGroupText = groupSearch.trim();
    const cleanCustomerText = customerSearch.trim();
    const effectiveOtherGroup = isOtherGroup || (!groupId && cleanGroupText.toLowerCase() === 'other');
    const effectiveOtherCustomer = isOtherCustomer || (!customerId && cleanCustomerText.toLowerCase() === 'other');

    if (!groupId && !effectiveOtherGroup) {
      uiAlert('Please select a Group or choose Other from the dropdown.');
      return;
    }
    if (!customerId && !effectiveOtherCustomer) {
      uiAlert('Please select a Customer or choose Other from the dropdown.');
      return;
    }
    const parsedAmt = parseFloat(amount);
    if (!Number.isFinite(parsedAmt) || parsedAmt <= 0) {
      uiAlert('Please enter a valid positive Amount.');
      return;
    }
    const cleanRemarks = remarks.trim();
    if (!cleanRemarks) {
      uiAlert('Remarks are mandatory.');
      return;
    }

    const signedAmt = entryType === 'DEBIT' ? -Math.abs(parsedAmt) : Math.abs(parsedAmt);
    const customGroupName = effectiveOtherGroup ? (cleanGroupText || 'Other') : undefined;
    const customCustomerName = effectiveOtherCustomer ? (cleanCustomerText || 'Other') : undefined;

    saveMutation.mutate({
      id: editingId || undefined,
      body: {
        branchId: selectedBranchId,
        date: dateKey,
        groupId: groupId || null,
        ...(customGroupName ? { groupName: customGroupName } : {}),
        customerId: customerId || null,
        ...(customCustomerName ? { customerName: customCustomerName } : {}),
        staffId: staffId || null,
        staffName: staffName || '',
        amount: signedAmt,
        remarks: cleanRemarks
      }
    });
  };

  const handleStartEdit = (row: any) => {
    const rawAmt = Number(row.amount || 0);
    setEditingId(String(row._id));
    setDateKey(row.dateKey || getIstDateString());
    setEntryType(rawAmt < 0 ? 'DEBIT' : 'CREDIT');
    const gid = extractGroupId(row.groupId);
    const cid = extractGroupId(row.customerId);
    const sid = extractGroupId(row.staffId);
    setGroupId(gid);
    setIsOtherGroup(!gid);
    setGroupSearch(row.groupName || (gid ? '' : 'Other'));
    setCustomerId(cid);
    setIsOtherCustomer(!cid);
    setCustomerSearch(row.customerName || (cid ? '' : 'Other'));
    setStaffId(sid);
    setStaffName(row.staffName || '');
    setAmount(rawAmt ? String(Math.abs(rawAmt)) : '');
    setRemarks(row.remarks || '');
    setGroupDropdownOpen(false);
    setCustomerDropdownOpen(false);
    setIsModalOpen(true);
  };

  const handleDelete = async (row: any) => {
    const rawAmt = Number(row.amount || 0);
    const fmtAmt = `${rawAmt < 0 ? '-' : ''}₹${Math.abs(rawAmt).toLocaleString('en-IN')}`;
    const ok = await uiConfirm({
      title: 'Delete Take to Cover Entry',
      subtitle: row.customerName || 'Take to Cover',
      message: `Permanently delete Take to Cover entry for ${row.customerName} (${fmtAmt})?`,
      tone: 'danger',
      confirmLabel: 'Yes, Delete Entry'
    });
    if (!ok) return;
    deleteMutation.mutate(String(row._id));
  };

  const entries: any[] = coverData?.entries || [];
  const sortedEntries = useMemo(() => {
    return [...entries].sort((a: any, b: any) => {
      if (sortCol === 'date') {
        const cmp = String(a.dateKey || a.date || '').localeCompare(String(b.dateKey || b.date || ''));
        if (cmp !== 0) return sortDir === 'asc' ? cmp : -cmp;
        const tA = new Date(a.createdAt || 0).getTime();
        const tB = new Date(b.createdAt || 0).getTime();
        return sortDir === 'asc' ? tA - tB : tB - tA;
      }
      if (sortCol === 'customerName') {
        const cmp = String(a.customerName || '').localeCompare(String(b.customerName || ''));
        return sortDir === 'asc' ? cmp : -cmp;
      }
      if (sortCol === 'groupName') {
        const cmp = String(a.groupName || '').localeCompare(String(b.groupName || ''));
        return sortDir === 'asc' ? cmp : -cmp;
      }
      if (sortCol === 'staffName') {
        const cmp = String(a.staffName || '').localeCompare(String(b.staffName || ''));
        return sortDir === 'asc' ? cmp : -cmp;
      }
      if (sortCol === 'amount') {
        const cmp = (Number(a.amount) || 0) - (Number(b.amount) || 0);
        return sortDir === 'asc' ? cmp : -cmp;
      }
      if (sortCol === 'remarks') {
        const cmp = String(a.remarks || '').localeCompare(String(b.remarks || ''));
        return sortDir === 'asc' ? cmp : -cmp;
      }
      return 0;
    });
  }, [entries, sortCol, sortDir]);

  const totalAmount: number = Number(coverData?.totalAmount || 0);
  const totalCredit: number = Number(
    coverData?.totalCredit ??
      entries.reduce((s, e) => (Number(e.amount || 0) > 0 ? s + Number(e.amount || 0) : s), 0)
  );
  const totalDebit: number = Number(
    coverData?.totalDebit ??
      entries.reduce((s, e) => (Number(e.amount || 0) < 0 ? s + Math.abs(Number(e.amount || 0)) : s), 0)
  );
  const creditCount = entries.filter((e) => Number(e.amount || 0) > 0).length;
  const debitCount = entries.filter((e) => Number(e.amount || 0) < 0).length;
  const showActionCol = !isConsolidated && (canEdit || canDelete);

  return (
    <div className="space-y-4">
      {/* Compact 3-Card Summary Row (In / Out / Total) */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="glass-card px-4 py-3 rounded-2xl flex items-center justify-between gap-3">
          <div>
            <p className="text-[10px] font-bold text-stone-500 dark:text-stone-400 uppercase tracking-wider">
              In (Credit)
            </p>
            <p className="text-lg font-black text-emerald-700 dark:text-emerald-400 font-mono mt-0.5">
              +₹{totalCredit.toLocaleString('en-IN')}
            </p>
            <p className="text-[10px] text-stone-400 font-medium">{creditCount} incoming entries</p>
          </div>
          <div className="p-2 rounded-xl bg-emerald-500/10 text-emerald-700 dark:text-emerald-400">
            <ArrowDownLeft className="w-4 h-4" />
          </div>
        </div>

        <div className="glass-card px-4 py-3 rounded-2xl flex items-center justify-between gap-3">
          <div>
            <p className="text-[10px] font-bold text-stone-500 dark:text-stone-400 uppercase tracking-wider">
              Out (Debit)
            </p>
            <p className="text-lg font-black text-rose-700 dark:text-rose-400 font-mono mt-0.5">
              -₹{totalDebit.toLocaleString('en-IN')}
            </p>
            <p className="text-[10px] text-stone-400 font-medium">{debitCount} taken entries</p>
          </div>
          <div className="p-2 rounded-xl bg-rose-500/10 text-rose-700 dark:text-rose-400">
            <ArrowUpRight className="w-4 h-4" />
          </div>
        </div>

        <div className="glass-card px-4 py-3 rounded-2xl flex items-center justify-between gap-3">
          <div>
            <p className="text-[10px] font-bold text-stone-500 dark:text-stone-400 uppercase tracking-wider">
              Total Net ({entries.length})
            </p>
            <p
              className={`text-lg font-black font-mono mt-0.5 ${
                totalAmount < 0 ? 'text-rose-700 dark:text-rose-400' : 'text-emerald-900 dark:text-emerald-300'
              }`}
            >
              {totalAmount < 0 ? `-₹${Math.abs(totalAmount).toLocaleString('en-IN')}` : `₹${totalAmount.toLocaleString('en-IN')}`}
            </p>
            <p className="text-[10px] text-stone-400 font-medium">Excluded from Cashbook & Reports</p>
          </div>
          <div className="p-2 rounded-xl bg-emerald-500/15 text-emerald-800 dark:text-emerald-300">
            <Wallet className="w-4 h-4" />
          </div>
        </div>
      </div>

      {isConsolidated && (
        <div className="px-4 py-2.5 rounded-xl border border-emerald-300 dark:border-emerald-800/40 bg-emerald-50/70 dark:bg-emerald-950/20 text-[11px] font-bold text-emerald-900 dark:text-emerald-300">
          Consolidated All-Branches view is read-only. Select a specific branch above to add, edit, or delete entries.
        </div>
      )}

      {/* Entries Table */}
      <div className="glass-card rounded-2xl overflow-hidden">
        <div className="p-3.5 bg-[#edf5ef] dark:bg-[#163322] border-b border-[#cde0d3] dark:border-[#244733] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <ClipboardList className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
            <h4 className="text-xs font-black text-stone-900 dark:text-white">
              Take to Cover Register ({entries.length})
            </h4>
          </div>
          <div className="relative w-full sm:w-72">
            <Search className="w-3.5 h-3.5 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="Search customer, group, staff, remarks..."
              className="w-full pl-8 pr-3 py-1.5 bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-semibold text-stone-900 dark:text-white focus:outline-none focus:border-emerald-600"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-[#f5faf6] dark:bg-[#0d2219] text-emerald-950 dark:text-emerald-200 font-bold uppercase text-[11px] tracking-wider border-b border-[#cde0d3] dark:border-[#244733]">
              <tr>
                <th className="px-4 py-2.5 w-14">S.No</th>
                <th className="px-4 py-2.5 whitespace-nowrap cursor-pointer select-none" onClick={() => handleSort('date')}>
                  <div className="flex items-center gap-1">
                    <span>Date</span>
                    {sortCol === 'date' ? (
                      sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-emerald-700" /> : <ArrowDown className="w-3 h-3 text-emerald-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="px-4 py-2.5 cursor-pointer select-none" onClick={() => handleSort('customerName')}>
                  <div className="flex items-center gap-1">
                    <span>Customer Name</span>
                    {sortCol === 'customerName' ? (
                      sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-emerald-700" /> : <ArrowDown className="w-3 h-3 text-emerald-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="px-4 py-2.5 cursor-pointer select-none" onClick={() => handleSort('groupName')}>
                  <div className="flex items-center gap-1">
                    <span>Group</span>
                    {sortCol === 'groupName' ? (
                      sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-emerald-700" /> : <ArrowDown className="w-3 h-3 text-emerald-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="px-4 py-2.5 cursor-pointer select-none" onClick={() => handleSort('staffName')}>
                  <div className="flex items-center gap-1">
                    <span>Staff</span>
                    {sortCol === 'staffName' ? (
                      sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-emerald-700" /> : <ArrowDown className="w-3 h-3 text-emerald-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="px-4 py-2.5 text-right whitespace-nowrap cursor-pointer select-none" onClick={() => handleSort('amount')}>
                  <div className="flex items-center justify-end gap-1">
                    <span>Amount (₹)</span>
                    {sortCol === 'amount' ? (
                      sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-emerald-700" /> : <ArrowDown className="w-3 h-3 text-emerald-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="px-4 py-2.5 min-w-[200px] cursor-pointer select-none" onClick={() => handleSort('remarks')}>
                  <div className="flex items-center gap-1">
                    <span>Remarks</span>
                    {sortCol === 'remarks' ? (
                      sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-emerald-700" /> : <ArrowDown className="w-3 h-3 text-emerald-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                {showActionCol && <th className="px-4 py-2.5 text-right">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#dcebe0] dark:divide-[#244733]">
              {isCoverLoading ? (
                <GlassTableSkeleton rows={4} columns={showActionCol ? 8 : 7} hasActionColumn={showActionCol} />
              ) : sortedEntries.length > 0 ? (
                sortedEntries.map((row, idx) => {
                  const rowAmt = Number(row.amount || 0);
                  const isDebitRow = rowAmt < 0;
                  return (
                    <tr key={row._id} className="hover:bg-[#edf5ef] dark:hover:bg-[#163322] transition">
                      <td className="px-4 py-3 font-mono font-bold text-stone-500 dark:text-stone-400">{idx + 1}</td>
                      <td className="px-4 py-3 font-mono font-semibold text-stone-700 dark:text-stone-300 whitespace-nowrap">
                        {formatDisplayDate(row.dateKey || row.date)}
                      </td>
                      <td className="px-4 py-3 font-bold text-stone-900 dark:text-white">
                        <span>{row.customerName}</span>
                        {!row.customerId && String(row.customerName || '').trim().toLowerCase() !== 'other' && (
                          <span className="ml-1.5 inline-block px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/50 text-emerald-800 dark:text-emerald-300 text-[9px] font-black uppercase">
                            Other
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 font-semibold text-stone-700 dark:text-stone-300">
                        <span>{row.groupName}</span>
                        {!row.groupId && String(row.groupName || '').trim().toLowerCase() !== 'other' && (
                          <span className="ml-1.5 inline-block px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/50 text-emerald-800 dark:text-emerald-300 text-[9px] font-black uppercase">
                            Other
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 font-semibold text-stone-700 dark:text-stone-300 whitespace-nowrap">
                        {row.staffName || '—'}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-black whitespace-nowrap">
                        <span className={isDebitRow ? 'text-rose-700 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400'}>
                          {isDebitRow ? `-₹${Math.abs(rowAmt).toLocaleString('en-IN')}` : `+₹${rowAmt.toLocaleString('en-IN')}`}
                        </span>
                        <span
                          className={`ml-1.5 inline-block px-1.5 py-0.5 rounded text-[9px] font-black uppercase ${
                            isDebitRow
                              ? 'bg-rose-100 dark:bg-rose-900/40 text-rose-700 dark:text-rose-300'
                              : 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300'
                          }`}
                        >
                          {isDebitRow ? 'Debit' : 'Credit'}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-medium min-w-[200px]">
                        <span className="bg-[#f5faf6] dark:bg-[#173122] text-stone-700 dark:text-stone-300 px-2 py-1 rounded border border-[#cde0d3] dark:border-[#244733] text-[10px] leading-tight block whitespace-normal break-words">
                          {row.remarks || '-'}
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
                                title="Edit entry"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {canDelete && (
                              <button
                                type="button"
                                disabled={deleteMutation.isPending}
                                onClick={() => handleDelete(row)}
                                className="inline-flex items-center gap-1 p-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 hover:bg-rose-100 transition cursor-pointer disabled:opacity-50 text-[10px] font-bold"
                                title="Delete entry"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                {deleteMutation.isPending && <span>Deleting...</span>}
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
                  <td colSpan={showActionCol ? 8 : 7} className="text-center py-8 text-stone-400 font-medium">
                    No Take to Cover entries recorded yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add / Edit Modal Card (Expenses-style) */}
      {isModalOpen && (editingId ? canEdit : canCreate) && !isConsolidated && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/60 p-4">
          <div className="bg-white dark:bg-[#112419] rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-[#cde0d3] dark:border-[#244733]">
            <div className="flex items-center justify-between border-b border-[#dcebe0] dark:border-[#244733] pb-3">
              <h3 className="text-base font-black text-stone-900 dark:text-white flex items-center gap-2">
                <ClipboardList className="w-5 h-5 text-emerald-600" />
                <span>{editingId ? 'Edit Take to Cover Entry' : 'Add Take to Cover'}</span>
              </h3>
              <button
                type="button"
                onClick={() => {
                  setIsModalOpen(false);
                  resetForm();
                }}
                className="p-1 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-[#edf5ef] dark:hover:bg-[#163322] transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
              <div>
                <label className="block font-semibold text-stone-700 dark:text-stone-300 mb-1">
                  Entry Type *
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setEntryType('CREDIT')}
                    className={`py-2 px-3 rounded-xl font-bold border text-xs transition cursor-pointer ${
                      entryType === 'CREDIT'
                        ? 'bg-emerald-700 text-white border-emerald-700 shadow-xs'
                        : 'bg-[#f5faf6] dark:bg-[#0d1d14] text-stone-700 dark:text-stone-300 border-[#cde0d3] dark:border-[#244733] hover:bg-[#edf5ef]'
                    }`}
                  >
                    Credit — Incoming
                  </button>
                  <button
                    type="button"
                    onClick={() => setEntryType('DEBIT')}
                    className={`py-2 px-3 rounded-xl font-bold border text-xs transition cursor-pointer ${
                      entryType === 'DEBIT'
                        ? 'bg-rose-700 text-white border-rose-700 shadow-xs'
                        : 'bg-[#f5faf6] dark:bg-[#0d1d14] text-stone-700 dark:text-stone-300 border-[#cde0d3] dark:border-[#244733] hover:bg-[#edf5ef]'
                    }`}
                  >
                    Debit — Taken
                  </button>
                </div>
              </div>

              {/* Group */}
              <div className="relative">
                <div className="flex items-center justify-between mb-1">
                  <label className="block font-semibold text-stone-700 dark:text-stone-300">
                    Group *
                  </label>
                  {isOtherGroup && (
                    <span className="px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/50 text-emerald-800 dark:text-emerald-300 text-[9px] font-black uppercase">
                      Other / Custom
                    </span>
                  )}
                </div>
                <div className="relative">
                  <input
                    type="text"
                    value={groupSearch}
                    placeholder={isOtherGroup ? 'Enter custom group or keep Other...' : 'Search group name / code...'}
                    onFocus={() => setGroupDropdownOpen(true)}
                    onBlur={() => setTimeout(() => setGroupDropdownOpen(false), 160)}
                    onChange={(e) => {
                      setGroupSearch(e.target.value);
                      if (groupId) setGroupId('');
                      setGroupDropdownOpen(true);
                    }}
                    className="w-full px-3 py-2 pr-7 bg-[#f5faf6] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-semibold text-stone-900 dark:text-white focus:outline-none focus:border-emerald-600"
                  />
                  {(groupId || isOtherGroup || groupSearch) && (
                    <button
                      type="button"
                      onClick={() => {
                        setGroupId('');
                        setIsOtherGroup(false);
                        setGroupSearch('');
                      }}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-700 cursor-pointer"
                      title="Clear group"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                {groupDropdownOpen && (
                  <div className="absolute left-0 right-0 mt-1 max-h-48 overflow-y-auto bg-white dark:bg-[#112419] border border-[#cde0d3] dark:border-[#244733] rounded-xl shadow-xl z-30 divide-y divide-[#dcebe0] dark:divide-[#244733]">
                    <button
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        handleSelectOtherGroup();
                      }}
                      className={`w-full text-left px-3 py-2 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 transition cursor-pointer ${
                        isOtherGroup ? 'bg-emerald-50 dark:bg-emerald-950/30' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-black text-emerald-800 dark:text-emerald-300 text-xs">
                          Other (Unknown / Custom)
                        </span>
                        <span className="text-[9px] font-black px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/50 text-emerald-800 dark:text-emerald-300">
                          OTHER
                        </span>
                      </div>
                      <div className="text-[10px] text-stone-500 dark:text-stone-400 truncate">
                        {!groupId && groupSearch.trim() && groupSearch.trim().toLowerCase() !== 'other'
                          ? `Use "${groupSearch.trim()}" as group`
                          : 'Select when group is unknown or not listed'}
                      </div>
                    </button>
                    {filteredGroups.length === 0 ? (
                      <div className="px-3 py-2 text-[11px] text-stone-500">No matching groups</div>
                    ) : (
                      filteredGroups.map((g) => (
                        <button
                          key={g._id}
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            handleSelectGroup(g);
                          }}
                          className={`w-full text-left px-3 py-2 hover:bg-[#edf5ef] dark:hover:bg-[#163322] transition cursor-pointer ${
                            String(g._id) === groupId ? 'bg-emerald-50 dark:bg-emerald-950/30 font-black' : ''
                          }`}
                        >
                          <div className="font-bold text-stone-900 dark:text-white text-xs truncate">{g.name}</div>
                          <div className="text-[10px] text-stone-500 dark:text-stone-400 font-mono">
                            {g.collectionDay || ''}{g.groupCode ? ` • ${formatShortGroupCode(g.groupCode)}` : ''}
                          </div>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>

              {/* Customer */}
              <div className="relative">
                <div className="flex items-center justify-between mb-1">
                  <label className="block font-semibold text-stone-700 dark:text-stone-300">
                    Customer Name *
                  </label>
                  {isOtherCustomer && (
                    <span className="px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/50 text-emerald-800 dark:text-emerald-300 text-[9px] font-black uppercase">
                      Other / Custom
                    </span>
                  )}
                </div>
                <div className="relative">
                  <input
                    type="text"
                    value={customerSearch}
                    placeholder={
                      isOtherCustomer
                        ? 'Enter custom name or keep Other...'
                        : groupId
                          ? 'Search member in group...'
                          : 'Search customer name / phone...'
                    }
                    onFocus={() => setCustomerDropdownOpen(true)}
                    onBlur={() => setTimeout(() => setCustomerDropdownOpen(false), 160)}
                    onChange={(e) => {
                      setCustomerSearch(e.target.value);
                      if (customerId) setCustomerId('');
                      setCustomerDropdownOpen(true);
                    }}
                    className="w-full px-3 py-2 pr-7 bg-[#f5faf6] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-semibold text-stone-900 dark:text-white focus:outline-none focus:border-emerald-600"
                  />
                  {(customerId || isOtherCustomer || customerSearch) && (
                    <button
                      type="button"
                      onClick={() => {
                        setCustomerId('');
                        setIsOtherCustomer(false);
                        setCustomerSearch('');
                      }}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-700 cursor-pointer"
                      title="Clear customer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                {customerDropdownOpen && (
                  <div className="absolute left-0 right-0 mt-1 max-h-48 overflow-y-auto bg-white dark:bg-[#112419] border border-[#cde0d3] dark:border-[#244733] rounded-xl shadow-xl z-30 divide-y divide-[#dcebe0] dark:divide-[#244733]">
                    <button
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        handleSelectOtherCustomer();
                      }}
                      className={`w-full text-left px-3 py-2 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 transition cursor-pointer ${
                        isOtherCustomer ? 'bg-emerald-50 dark:bg-emerald-950/30' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-black text-emerald-800 dark:text-emerald-300 text-xs">
                          Other (Unknown / Custom)
                        </span>
                        <span className="text-[9px] font-black px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/50 text-emerald-800 dark:text-emerald-300">
                          OTHER
                        </span>
                      </div>
                      <div className="text-[10px] text-stone-500 dark:text-stone-400 truncate">
                        {!customerId && customerSearch.trim() && customerSearch.trim().toLowerCase() !== 'other'
                          ? `Use "${customerSearch.trim()}" as customer`
                          : 'Select when customer is unknown or not listed'}
                      </div>
                    </button>
                    {filteredCustomers.length === 0 ? (
                      <div className="px-3 py-2 text-[11px] text-stone-500">
                        {isCustomersLoading
                          ? 'Loading customers...'
                          : groupId
                            ? 'No customers in selected group'
                            : 'No matching customers'}
                      </div>
                    ) : (
                      filteredCustomers.map((c) => (
                        <button
                          key={c._id}
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            handleSelectCustomer(c);
                          }}
                          className={`w-full text-left px-3 py-2 hover:bg-[#edf5ef] dark:hover:bg-[#163322] transition cursor-pointer ${
                            String(c._id) === customerId ? 'bg-emerald-50 dark:bg-emerald-950/30 font-black' : ''
                          }`}
                        >
                          <div className="font-bold text-stone-900 dark:text-white text-xs truncate">{c.name}</div>
                          <div className="text-[10px] text-stone-500 dark:text-stone-400 font-mono truncate" title={c.customerId}>
                            {formatShortCustomerId(c.customerId)}{c.phone ? ` • ${c.phone}` : ''}
                          </div>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>

              {/* Staff Selection (All Branch Staff Types) */}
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

              {/* Amount + Date */}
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
                    onChange={(e) => {
                      const v = e.target.value;
                      if (v.trim().startsWith('-')) {
                        setAmount(v.replace(/^-+/, ''));
                        setEntryType('DEBIT');
                      } else {
                        setAmount(v);
                      }
                    }}
                    placeholder="e.g. 500"
                    className="w-full px-3 py-2 bg-[#f5faf6] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-sm font-bold font-mono text-stone-900 dark:text-white focus:outline-none focus:border-emerald-600"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-stone-700 dark:text-stone-300 mb-1">
                    Date *
                  </label>
                  <DateInputWithArrows
                    required
                    value={dateKey}
                    onChange={setDateKey}
                    className="w-full"
                  />
                </div>
              </div>

              {/* Mandatory Remarks */}
              <div>
                <label className="block font-semibold text-stone-700 dark:text-stone-300 mb-1">
                  Remarks *
                </label>
                <textarea
                  rows={2}
                  required
                  value={remarks}
                  onChange={(e) => setRemarks(e.target.value)}
                  placeholder="Enter mandatory remarks..."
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
                  className="px-4 py-2 border border-[#cde0d3] dark:border-[#244733] rounded-xl font-semibold text-stone-600 dark:text-stone-300 hover:bg-[#edf5ef] dark:hover:bg-[#163322] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saveMutation.isPending}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-gradient-to-r from-emerald-600 via-emerald-500 to-teal-600 text-white rounded-xl font-black shadow-md shadow-emerald-900/20 hover:from-emerald-500 hover:to-teal-500 transition cursor-pointer disabled:opacity-50"
                >
                  {saveMutation.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                  <span>{saveMutation.isPending ? 'Saving...' : editingId ? 'Update Entry' : 'Add Take to Cover'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
