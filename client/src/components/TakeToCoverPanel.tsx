import React, { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ClipboardList,
  Edit3,
  Loader2,
  Plus,
  Search,
  Trash2,
  X
} from 'lucide-react';
import { api } from '../services/api';
import { useBranch } from '../context/appContexts';
import { usePagePermission } from '../hooks/usePagePermission';
import { getIstDateString } from '../utils/dateUtils';
import { GlassTableSkeleton } from './GlassTableSkeleton';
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

export const TakeToCoverPanel: React.FC = () => {
  const { selectedBranchId, isReadOnlyBranch } = useBranch();
  const isConsolidated = !selectedBranchId || selectedBranchId === 'ALL' || isReadOnlyBranch;
  const { canCreate, canEdit, canDelete } = usePagePermission('cashbook');
  const queryClient = useQueryClient();

  const [searchText, setSearchText] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [dateKey, setDateKey] = useState<string>(getIstDateString());
  const [groupId, setGroupId] = useState<string>('');
  const [groupSearch, setGroupSearch] = useState<string>('');
  const [groupDropdownOpen, setGroupDropdownOpen] = useState(false);
  const [customerId, setCustomerId] = useState<string>('');
  const [customerSearch, setCustomerSearch] = useState<string>('');
  const [customerDropdownOpen, setCustomerDropdownOpen] = useState(false);
  const [amount, setAmount] = useState<string>('');
  const [remarks, setRemarks] = useState<string>('');

  const { data: coverData, isLoading: isCoverLoading } = useQuery({
    queryKey: ['takeToCover', selectedBranchId, searchText],
    queryFn: () => api.getTakeToCover({ branchId: selectedBranchId, search: searchText.trim() || undefined })
  });

  const { data: groupsData } = useQuery({
    queryKey: ['takeToCoverGroups', selectedBranchId],
    queryFn: () => api.getGroups({ branchId: selectedBranchId, limit: 2000 }),
    enabled: !isConsolidated && Boolean(selectedBranchId),
    staleTime: 3 * 60 * 1000
  });

  const { data: customersData, isLoading: isCustomersLoading } = useQuery({
    queryKey: ['takeToCoverCustomers', selectedBranchId],
    queryFn: () => api.getCustomers({ branchId: selectedBranchId, limit: 5000 }),
    enabled: !isConsolidated && Boolean(selectedBranchId),
    staleTime: 3 * 60 * 1000
  });

  const groups = useMemo(() => (groupsData?.groups || []) as any[], [groupsData]);
  const customers = useMemo(() => (customersData?.customers || []) as any[], [customersData]);

  const filteredGroups = useMemo(() => {
    const q = groupSearch.trim().toLowerCase();
    if (!q) return groups.slice(0, 80);
    return groups
      .filter((g) => `${g.name || ''} ${g.groupCode || ''}`.toLowerCase().includes(q))
      .slice(0, 80);
  }, [groups, groupSearch]);

  const filteredCustomers = useMemo(() => {
    const q = customerSearch.trim().toLowerCase();
    const base = groupId
      ? customers.filter((c) => extractCustomerGroupId(c) === groupId)
      : customers;
    if (!q) return base.slice(0, 80);
    return base
      .filter((c) => `${c.name || ''} ${c.customerId || ''} ${c.phone || ''}`.toLowerCase().includes(q))
      .slice(0, 80);
  }, [customers, groupId, customerSearch]);

  const resetForm = () => {
    setEditingId(null);
    setDateKey(getIstDateString());
    setGroupId('');
    setGroupSearch('');
    setCustomerId('');
    setCustomerSearch('');
    setAmount('');
    setRemarks('');
    setGroupDropdownOpen(false);
    setCustomerDropdownOpen(false);
  };

  const saveMutation = useMutation({
    mutationFn: (payload: { id?: string; body: any }) =>
      payload.id
        ? api.updateTakeToCover(payload.id, payload.body)
        : api.createTakeToCover(payload.body),
    onSuccess: (_res, vars) => {
      queryClient.invalidateQueries({ queryKey: ['takeToCover'] });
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
    setGroupId(nextGid);
    setGroupSearch(g.name || '');
    setGroupDropdownOpen(false);
    if (customerId) {
      const currentCust = customers.find((c) => String(c._id) === customerId);
      if (currentCust && extractCustomerGroupId(currentCust) !== nextGid) {
        setCustomerId('');
        setCustomerSearch('');
      }
    }
  };

  const handleSelectCustomer = (c: any) => {
    setCustomerId(String(c._id));
    setCustomerSearch(c.name || '');
    setCustomerDropdownOpen(false);
    const cGrpId = extractCustomerGroupId(c);
    if (cGrpId && cGrpId !== groupId) {
      const matchedGrp = groups.find((g) => String(g._id) === cGrpId);
      setGroupId(cGrpId);
      setGroupSearch(matchedGrp?.name || extractCustomerGroupName(c));
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isConsolidated || !selectedBranchId) {
      uiAlert('Please select a specific branch before adding a Take to Cover entry.');
      return;
    }
    if (!groupId || !customerId) {
      uiAlert('Please select both Group and Customer from the dropdowns.');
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

    saveMutation.mutate({
      id: editingId || undefined,
      body: {
        branchId: selectedBranchId,
        date: dateKey,
        groupId,
        customerId,
        amount: parsedAmt,
        remarks: cleanRemarks
      }
    });
  };

  const handleStartEdit = (row: any) => {
    setEditingId(String(row._id));
    setDateKey(row.dateKey || getIstDateString());
    const gid = extractGroupId(row.groupId);
    const cid = extractGroupId(row.customerId);
    setGroupId(gid);
    setGroupSearch(row.groupName || '');
    setCustomerId(cid);
    setCustomerSearch(row.customerName || '');
    setAmount(String(row.amount || ''));
    setRemarks(row.remarks || '');
    setGroupDropdownOpen(false);
    setCustomerDropdownOpen(false);
  };

  const handleDelete = async (row: any) => {
    const ok = await uiConfirm({
      title: 'Delete Take to Cover Entry',
      subtitle: row.customerName || 'Take to Cover',
      message: `Permanently delete Take to Cover entry for ${row.customerName} (₹${Number(row.amount || 0).toLocaleString('en-IN')})?`,
      tone: 'danger',
      confirmLabel: 'Yes, Delete Entry'
    });
    if (!ok) return;
    deleteMutation.mutate(String(row._id));
  };

  const entries: any[] = coverData?.entries || [];
  const totalAmount: number = Number(coverData?.totalAmount || 0);
  const canAddOrEdit = editingId ? canEdit : canCreate;
  const showActionCol = !isConsolidated && (canEdit || canDelete);

  return (
    <div className="space-y-5">
      {/* Header Summary Card */}
      <div className="glass-card p-5 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="p-2.5 rounded-xl bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border border-emerald-300/60 dark:border-emerald-700/40 shrink-0">
            <ClipboardList className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm font-black text-stone-900 dark:text-white">Take to Cover Amount</h3>
            <p className="text-[11px] text-stone-500 dark:text-stone-400 font-medium mt-0.5">
              Standalone branch memo register — kept separate from Cashbook Balance, Vault Tally, Loans, and Reports.
            </p>
          </div>
        </div>
        <div className="px-4 py-2.5 rounded-xl bg-[#edf5ef] dark:bg-[#163322] border border-[#cde0d3] dark:border-[#244733] text-right shrink-0">
          <div className="text-[10px] font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400">
            Listed Total ({entries.length})
          </div>
          <div className="text-lg font-black text-emerald-900 dark:text-emerald-300 font-mono">
            ₹{totalAmount.toLocaleString('en-IN')}
          </div>
        </div>
      </div>

      {/* Add / Edit Form Card */}
      {isConsolidated ? (
        <div className="glass-card p-4 rounded-2xl border border-emerald-300 dark:border-emerald-800/40 bg-emerald-50/70 dark:bg-emerald-950/20 text-xs font-bold text-emerald-900 dark:text-emerald-300">
          Consolidated All-Branches view is read-only. Select a specific branch above to add, edit, or delete Take to Cover entries.
        </div>
      ) : canAddOrEdit ? (
        <form onSubmit={handleSubmit} className="glass-card p-5 rounded-2xl space-y-4">
          <div className="flex items-center justify-between border-b border-[#dcebe0] dark:border-[#244733] pb-3">
            <h4 className="text-xs font-black uppercase tracking-wider text-emerald-950 dark:text-emerald-300 flex items-center gap-1.5">
              <Plus className="w-4 h-4 text-emerald-600" />
              <span>{editingId ? 'Edit Take to Cover Entry' : 'Add Take to Cover Entry'}</span>
            </h4>
            {editingId && (
              <button
                type="button"
                onClick={resetForm}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-stone-100 dark:bg-[#163322] text-stone-700 dark:text-stone-300 text-[11px] font-bold hover:bg-stone-200 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                <span>Cancel Edit</span>
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
            {/* Date */}
            <div>
              <label className="block text-[11px] font-bold text-stone-700 dark:text-stone-300 mb-1">
                Date *
              </label>
              <input
                type="date"
                required
                value={dateKey}
                onChange={(e) => setDateKey(e.target.value)}
                className="w-full px-3 py-2 bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-bold text-stone-900 dark:text-white focus:outline-none focus:border-emerald-600"
              />
            </div>

            {/* Searchable Group */}
            <div className="relative">
              <label className="block text-[11px] font-bold text-stone-700 dark:text-stone-300 mb-1">
                Group *
              </label>
              <div className="relative">
                <input
                  type="text"
                  value={groupSearch}
                  placeholder="Search group name / code..."
                  onFocus={() => setGroupDropdownOpen(true)}
                  onBlur={() => setTimeout(() => setGroupDropdownOpen(false), 160)}
                  onChange={(e) => {
                    setGroupSearch(e.target.value);
                    setGroupId('');
                    setGroupDropdownOpen(true);
                  }}
                  className="w-full px-3 py-2 pr-7 bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-bold text-stone-900 dark:text-white focus:outline-none focus:border-emerald-600"
                />
                {(groupId || groupSearch) && (
                  <button
                    type="button"
                    onClick={() => {
                      setGroupId('');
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
                <div className="absolute left-0 right-0 mt-1 max-h-52 overflow-y-auto bg-white dark:bg-[#112419] border border-[#cde0d3] dark:border-[#244733] rounded-xl shadow-xl z-30 divide-y divide-[#dcebe0] dark:divide-[#244733]">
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
                          {g.collectionDay || ''}{g.groupCode ? ` • Code ${g.groupCode}` : ''}
                        </div>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>

            {/* Searchable Customer */}
            <div className="relative">
              <label className="block text-[11px] font-bold text-stone-700 dark:text-stone-300 mb-1">
                Customer Name *
              </label>
              <div className="relative">
                <input
                  type="text"
                  value={customerSearch}
                  placeholder={groupId ? 'Search member in group...' : 'Search customer name / phone...'}
                  onFocus={() => setCustomerDropdownOpen(true)}
                  onBlur={() => setTimeout(() => setCustomerDropdownOpen(false), 160)}
                  onChange={(e) => {
                    setCustomerSearch(e.target.value);
                    setCustomerId('');
                    setCustomerDropdownOpen(true);
                  }}
                  className="w-full px-3 py-2 pr-7 bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-bold text-stone-900 dark:text-white focus:outline-none focus:border-emerald-600"
                />
                {(customerId || customerSearch) && (
                  <button
                    type="button"
                    onClick={() => {
                      setCustomerId('');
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
                <div className="absolute left-0 right-0 mt-1 max-h-52 overflow-y-auto bg-white dark:bg-[#112419] border border-[#cde0d3] dark:border-[#244733] rounded-xl shadow-xl z-30 divide-y divide-[#dcebe0] dark:divide-[#244733]">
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
                        <div className="text-[10px] text-stone-500 dark:text-stone-400 font-mono truncate">
                          {c.customerId || ''}{c.phone ? ` • ${c.phone}` : ''}
                        </div>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>

            {/* Amount */}
            <div>
              <label className="block text-[11px] font-bold text-stone-700 dark:text-stone-300 mb-1">
                Amount (₹) *
              </label>
              <input
                type="number"
                required
                min="1"
                step="1"
                placeholder="Enter amount"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="w-full px-3 py-2 bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-bold font-mono text-stone-900 dark:text-white focus:outline-none focus:border-emerald-600"
              />
            </div>

            {/* Mandatory Remarks */}
            <div>
              <label className="block text-[11px] font-bold text-stone-700 dark:text-stone-300 mb-1">
                Remarks *
              </label>
              <input
                type="text"
                required
                placeholder="Enter mandatory remarks..."
                value={remarks}
                onChange={(e) => setRemarks(e.target.value)}
                className="w-full px-3 py-2 bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-bold text-stone-900 dark:text-white focus:outline-none focus:border-emerald-600"
              />
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={saveMutation.isPending}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-gradient-to-r from-emerald-600 via-emerald-500 to-teal-600 text-white rounded-xl text-xs font-black shadow-md shadow-emerald-900/20 hover:from-emerald-500 hover:to-teal-500 transition cursor-pointer disabled:opacity-50"
            >
              {saveMutation.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
              <span>{saveMutation.isPending ? 'Saving...' : editingId ? 'Update Entry' : 'Add Take to Cover'}</span>
            </button>
          </div>
        </form>
      ) : null}

      {/* Entries Table */}
      <div className="glass-card rounded-2xl overflow-hidden">
        <div className="p-4 bg-[#edf5ef] dark:bg-[#163322] border-b border-[#cde0d3] dark:border-[#244733] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h4 className="text-xs font-black text-stone-900 dark:text-white">
            Take to Cover Register ({entries.length})
          </h4>
          <div className="relative w-full sm:w-72">
            <Search className="w-3.5 h-3.5 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="Search customer, group, remarks..."
              className="w-full pl-8 pr-3 py-1.5 bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-semibold text-stone-900 dark:text-white focus:outline-none focus:border-emerald-600"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-[#f5faf6] dark:bg-[#0d2219] text-emerald-950 dark:text-emerald-200 font-bold uppercase text-[11px] tracking-wider border-b border-[#cde0d3] dark:border-[#244733]">
              <tr>
                <th className="px-4 py-2.5 w-14">S.No</th>
                <th className="px-4 py-2.5 whitespace-nowrap">Date</th>
                <th className="px-4 py-2.5">Customer Name</th>
                <th className="px-4 py-2.5">Group</th>
                <th className="px-4 py-2.5 text-right whitespace-nowrap">Amount (₹)</th>
                <th className="px-4 py-2.5">Remarks</th>
                {showActionCol && <th className="px-4 py-2.5 text-right">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#dcebe0] dark:divide-[#244733]">
              {isCoverLoading ? (
                <GlassTableSkeleton rows={4} columns={showActionCol ? 7 : 6} hasActionColumn={showActionCol} />
              ) : entries.length > 0 ? (
                entries.map((row, idx) => (
                  <tr key={row._id} className="hover:bg-[#edf5ef] dark:hover:bg-[#163322] transition">
                    <td className="px-4 py-3 font-mono font-bold text-stone-500 dark:text-stone-400">{idx + 1}</td>
                    <td className="px-4 py-3 font-mono font-semibold text-stone-700 dark:text-stone-300 whitespace-nowrap">
                      {formatDisplayDate(row.dateKey || row.date)}
                    </td>
                    <td className="px-4 py-3 font-bold text-stone-900 dark:text-white">{row.customerName}</td>
                    <td className="px-4 py-3 font-semibold text-stone-700 dark:text-stone-300">{row.groupName}</td>
                    <td className="px-4 py-3 text-right font-mono font-black text-emerald-800 dark:text-emerald-300 whitespace-nowrap">
                      ₹{Number(row.amount || 0).toLocaleString('en-IN')}
                    </td>
                    <td className="px-4 py-3 text-stone-700 dark:text-stone-300 font-medium">{row.remarks}</td>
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
                              className="p-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 hover:bg-rose-100 transition cursor-pointer disabled:opacity-50"
                              title="Delete entry"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={showActionCol ? 7 : 6} className="text-center py-8 text-stone-400 font-medium">
                    No Take to Cover entries recorded yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
