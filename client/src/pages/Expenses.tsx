import React, { useState, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { TrendingDown, Plus, Edit3, Trash2, X, ArrowUp, ArrowDown, ArrowUpDown, ArrowUpRight, ArrowDownLeft, Wallet, Calendar, Search, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';
import { api } from '../services/api';
import { useBranch, useAuth } from '../context/appContexts';
import { usePagePermission } from '../hooks/usePagePermission';
import { extractBranchId, getPageCapabilities } from '../utils/permissions';
import { getLocalDateString } from '../utils/dateUtils';
import { GlassTableSkeleton } from '../components/GlassTableSkeleton';
import { uiConfirm, uiAlert } from '../utils/uiConfirm';

const GlassExpenseTableSkeleton: React.FC<{ columnsCount: number; hasActionColumn?: boolean }> = ({
  columnsCount,
  hasActionColumn = true
}) => (
  <GlassTableSkeleton rows={6} columns={columnsCount} hasActionColumn={hasActionColumn} />
);

export const Expenses: React.FC = () => {
  const { selectedBranchId } = useBranch();
  const { user } = useAuth();
  const { canCreate, canEdit } = usePagePermission('expenses');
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

  // Category management (stored centrally in MongoDB via /expenses/categories)
  const [isNewCatModalOpen, setIsNewCatModalOpen] = useState(false);
  const [isRemoveCatModalOpen, setIsRemoveCatModalOpen] = useState(false);
  const [newCatInput, setNewCatInput] = useState('');

  const { data: categoriesData } = useQuery({
    queryKey: ['expenseCategories'],
    queryFn: () => api.getExpenseCategories(),
    staleTime: 5 * 60 * 1000
  });

  const allCategories: string[] = Array.isArray(categoriesData?.categories)
    ? [...categoriesData.categories].sort((a, b) => String(a).localeCompare(String(b)))
    : [];

  const createCategoryMutation = useMutation({
    mutationFn: (name: string) => api.createExpenseCategory(name),
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ['expenseCategories'] });
      if (res?.category) {
        setFormData(prev => ({ ...prev, category: res.category }));
      }
      setNewCatInput('');
      setIsNewCatModalOpen(false);
    },
    onError: (err: any) => {
      uiAlert(err.message || 'Failed to create category');
    }
  });

  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('ALL');
  const [pageSize, setPageSize] = useState<number | 'ALL'>(50);
  const [currentPage, setCurrentPage] = useState<number>(1);

  const deleteCategoryMutation = useMutation({
    mutationFn: (name: string) => api.deleteExpenseCategory(name),
    onSuccess: (res: any, removedName: string) => {
      queryClient.invalidateQueries({ queryKey: ['expenseCategories'] });
      const nextCats: string[] = res?.categories || allCategories.filter(c => c !== removedName);
      if (selectedCategory === removedName) {
        setSelectedCategory('ALL');
      }
      if (formData.category === removedName) {
        setFormData(prev => ({ ...prev, category: nextCats[0] || '' }));
      }
    },
    onError: (err: any) => {
      uiAlert(err.message || 'Failed to remove category');
    }
  });

  const handleCreateCategory = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = newCatInput.trim().toUpperCase();
    if (!cleanName) return;
    createCategoryMutation.mutate(cleanName);
  };

  const [formData, setFormData] = useState({
    voucherType: 'DR' as 'DR' | 'CR',
    category: '',
    amount: '',
    billRef: '',
    description: '',
    staffId: '',
    staffName: '',
    expenseDate: getLocalDateString(),
    paymentMethod: 'CASH' as 'CASH' | 'BANK'
  });

  // Edit Expense State (Manager & Admin - All Fields)
  const [editingExpense, setEditingExpense] = useState<any | null>(null);
  const [editExpenseForm, setEditExpenseForm] = useState({
    voucherType: 'DR' as 'DR' | 'CR',
    category: '',
    amount: '',
    billRef: '',
    description: '',
    staffId: '',
    staffName: '',
    paymentMethod: 'CASH' as 'CASH' | 'BANK',
    status: 'PENDING' as 'PENDING' | 'APPROVED'
  });
  const [editExpenseError, setEditExpenseError] = useState('');

  const { data: usersData } = useQuery({
    queryKey: ['users'],
    queryFn: () => api.getUsers()
  });
  const staffList = (usersData?.users || []).filter((u: any) => u.active !== false);

  const { data, isLoading } = useQuery({
    queryKey: ['expenses', selectedBranchId],
    queryFn: () => api.getExpenses({ branchId: selectedBranchId })
  });

  const invalidateExpenseCaches = () => {
    queryClient.invalidateQueries({ queryKey: ['expenses'] });
    queryClient.invalidateQueries({ queryKey: ['cashbook'] });
    queryClient.invalidateQueries({ queryKey: ['dailyLedger'] });
    queryClient.invalidateQueries({ queryKey: ['denominations'] });
    queryClient.invalidateQueries({ queryKey: ['dashboardMetrics'] });
    queryClient.invalidateQueries({ queryKey: ['branches'] });
    queryClient.invalidateQueries({ queryKey: ['reportDaily'] });
    queryClient.invalidateQueries({ queryKey: ['reportWeekly'] });
    queryClient.invalidateQueries({ queryKey: ['reportMonthly'] });
    queryClient.invalidateQueries({ queryKey: ['reportPendingEmi'] });
    queryClient.invalidateQueries({ queryKey: ['reportProfitLoss'] });
  };

  const createExpenseMutation = useMutation({
    mutationFn: (newExp: any) => api.createExpense(newExp),
    onSuccess: () => {
      invalidateExpenseCaches();
      setIsModalOpen(false);
      setFormData({
        voucherType: 'DR',
        category: allCategories[0] || '',
        amount: '',
        billRef: '',
        description: '',
        staffId: '',
        staffName: '',
        expenseDate: getLocalDateString(),
        paymentMethod: 'CASH'
      });
    },
    onError: (err: any) => {
      uiAlert(err.message || 'Failed to record expense');
    }
  });

  const approveMutation = useMutation({
    mutationFn: (id: string) => api.approveExpense(id),
    onSuccess: () => {
      invalidateExpenseCaches();
    }
  });

  const updateExpenseMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: any }) => api.updateExpense(id, data),
    onSuccess: () => {
      invalidateExpenseCaches();
      setEditingExpense(null);
      setEditExpenseError('');
    },
    onError: (err: any) => {
      setEditExpenseError(err.message || 'Failed to update expense');
    }
  });

  const deleteExpenseMutation = useMutation({
    mutationFn: (id: string) => api.deleteExpense(id),
    onSuccess: () => {
      invalidateExpenseCaches();
    },
    onError: (err: any) => {
      uiAlert(err.message || 'Failed to delete expense');
    }
  });

  const handleOpenEditExpense = (e: any) => {
    setEditingExpense(e);
    const isCredit = Number(e.amount || 0) < 0 || e.voucherType === 'CR';
    setEditExpenseForm({
      voucherType: isCredit ? 'CR' : 'DR',
      category: e.category || allCategories[0] || '',
      amount: String(Math.abs(Number(e.amount || 0))),
      billRef: e.billRef || '',
      description: e.description || '',
      staffId: e.staffId?._id || e.staffId || '',
      staffName: e.staffName || '',
      paymentMethod: e.paymentMethod || 'CASH',
      status: e.status || 'PENDING'
    });
    setEditExpenseError('');
  };

  const handleEditExpenseSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!String(editExpenseForm.category || '').trim()) {
      setEditExpenseError('Expense category is required');
      return;
    }
    const rawAmt = parseFloat(editExpenseForm.amount);
    if (!Number.isFinite(rawAmt) || rawAmt === 0) {
      setEditExpenseError('Expense amount cannot be zero');
      return;
    }
    if (!String(editExpenseForm.description || '').trim()) {
      setEditExpenseError('Expense description / purpose cannot be empty');
      return;
    }
    const effectiveType: 'DR' | 'CR' = rawAmt < 0 ? 'CR' : editExpenseForm.voucherType;
    const signedAmt = effectiveType === 'CR' ? -Math.abs(rawAmt) : Math.abs(rawAmt);
    updateExpenseMutation.mutate({
      id: editingExpense._id,
      data: {
        voucherType: effectiveType,
        category: editExpenseForm.category,
        amount: signedAmt,
        billRef: editExpenseForm.billRef,
        description: editExpenseForm.description.trim(),
        staffId: editExpenseForm.staffId || null,
        staffName: editExpenseForm.staffName,
        paymentMethod: editExpenseForm.paymentMethod,
        status: editExpenseForm.status
      }
    });
  };

  const handleDeleteExpense = async (e: any) => {
    const ok = await uiConfirm({
      title: 'Delete Expense Voucher',
      subtitle: `${e.category || 'Expense'} • ₹${Number(e.amount || 0).toLocaleString('en-IN')}`,
      message: `Are you sure you want to permanently delete this expense of ₹${Number(e.amount || 0).toLocaleString('en-IN')} (${e.category})?`,
      details: 'This action reverses the ledger entry and cannot be undone.',
      tone: 'danger',
      confirmLabel: 'Yes, Delete Expense'
    });
    if (ok) {
      deleteExpenseMutation.mutate(e._id);
    }
  };

  const isConsolidated = !selectedBranchId || selectedBranchId === 'ALL';

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isConsolidated) {
      uiAlert('Select a specific branch (not Consolidated) before recording an expense.');
      return;
    }
    if (!String(formData.category || '').trim()) {
      uiAlert('Please select an expense category.');
      return;
    }
    const rawAmt = parseFloat(formData.amount);
    if (!Number.isFinite(rawAmt) || rawAmt === 0) {
      uiAlert('Please enter a non-zero expense amount.');
      return;
    }
    if (!String(formData.description || '').trim()) {
      uiAlert('Please enter an expense description / purpose.');
      return;
    }
    const effectiveType: 'DR' | 'CR' = rawAmt < 0 ? 'CR' : formData.voucherType;
    const signedAmt = effectiveType === 'CR' ? -Math.abs(rawAmt) : Math.abs(rawAmt);
    createExpenseMutation.mutate({
      ...formData,
      description: formData.description.trim(),
      voucherType: effectiveType,
      amount: signedAmt,
      branchId: selectedBranchId
    });
  };

  const expenses = useMemo(() => data?.expenses || [], [data?.expenses]);
  const totalAmount = data?.totalAmount || 0;

  const [sortCol, setSortCol] = useState<string>('date');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  const handleSort = (col: string) => {
    if (sortCol === col) {
      setSortDir(prev => prev === 'asc' ? 'desc' : 'asc');
    } else {
      setSortCol(col);
      setSortDir('asc');
    }
  };

  const sortedExpenses = useMemo(() => [...expenses].sort((a: any, b: any) => {
    if (sortCol === 'voucherNumber') {
      const cmp = (a.voucherNumber || '').localeCompare(b.voucherNumber || '');
      return sortDir === 'asc' ? cmp : -cmp;
    }
    if (sortCol === 'date') {
      const timeA = new Date(a.expenseDate).getTime();
      const timeB = new Date(b.expenseDate).getTime();
      return sortDir === 'asc' ? timeA - timeB : timeB - timeA;
    }
    if (sortCol === 'category') {
      const cmp = (a.category || '').localeCompare(b.category || '');
      return sortDir === 'asc' ? cmp : -cmp;
    }
    if (sortCol === 'billRef') {
      const cmp = (a.billRef || '').localeCompare(b.billRef || '');
      return sortDir === 'asc' ? cmp : -cmp;
    }
    if (sortCol === 'staff') {
      const cmp = (a.staffName || '').localeCompare(b.staffName || '');
      return sortDir === 'asc' ? cmp : -cmp;
    }
    if (sortCol === 'amount') {
      const numA = Number(a.amount) || 0;
      const numB = Number(b.amount) || 0;
      return sortDir === 'asc' ? numA - numB : numB - numA;
    }
    if (sortCol === 'status') {
      const cmp = (a.status || '').localeCompare(b.status || '');
      return sortDir === 'asc' ? cmp : -cmp;
    }
    if (sortCol === 'description') {
      const cmp = (a.description || '').localeCompare(b.description || '');
      return sortDir === 'asc' ? cmp : -cmp;
    }
    return 0;
  }), [expenses, sortCol, sortDir]);

  const filteredExpenses = useMemo(() => {
    let list = sortedExpenses;
    if (dateFilter) {
      list = list.filter((e: any) => {
        const d = getLocalDateString(e.expenseDate);
        return d === dateFilter;
      });
    }
    if (selectedCategory !== 'ALL') {
      const targetCat = selectedCategory.trim().toUpperCase();
      list = list.filter((e: any) => (e.category || '').trim().toUpperCase() === targetCat);
    }
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter((e: any) => 
        (e.voucherNumber || '').toLowerCase().includes(q) ||
        (e.billRef || '').toLowerCase().includes(q) ||
        (e.description || '').toLowerCase().includes(q) ||
        (e.staffName || '').toLowerCase().includes(q) ||
        (e.category || '').toLowerCase().includes(q) ||
        (e.paymentMethod || '').toLowerCase().includes(q) ||
        String(e.amount || '').includes(q)
      );
    }
    return list;
  }, [sortedExpenses, dateFilter, selectedCategory, search]);

  const totalCount = filteredExpenses.length;
  const totalPages = pageSize === 'ALL' ? 1 : Math.max(1, Math.ceil(totalCount / (typeof pageSize === 'number' ? pageSize : 50)));
  const safePage = Math.min(currentPage, totalPages);
  const startIndex = pageSize === 'ALL' ? 0 : (safePage - 1) * (typeof pageSize === 'number' ? pageSize : 50);
  const endIndex = pageSize === 'ALL' ? totalCount : Math.min(startIndex + (typeof pageSize === 'number' ? pageSize : 50), totalCount);

  const pagedExpenses = useMemo(() => {
    if (pageSize === 'ALL') return filteredExpenses;
    return filteredExpenses.slice(startIndex, endIndex);
  }, [filteredExpenses, pageSize, startIndex, endIndex]);

  const hasActiveFilter = Boolean(dateFilter || selectedCategory !== 'ALL' || search.trim());

  const filteredTotal = useMemo(() => {
    return filteredExpenses.reduce((sum: number, e: any) => sum + (Number(e.amount) || 0), 0);
  }, [filteredExpenses]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-black text-stone-900 dark:text-white tracking-tight">Operating Expenses</h2>
          <p className="text-xs text-stone-500 dark:text-stone-300 font-medium mt-0.5">
            Track branch utility bills, office maintenance, salaries, vendor bills, and operational expenses
          </p>
        </div>
        {canCreate && !isConsolidated && (
          <div className="flex items-center gap-2.5 flex-wrap">
            <button
              type="button"
              onClick={() => setIsRemoveCatModalOpen(true)}
              className="inline-flex items-center gap-2 px-3.5 py-2.5 bg-white dark:bg-[#112419] hover:bg-rose-50 dark:hover:bg-rose-950/30 text-rose-700 dark:text-rose-300 border border-rose-300 dark:border-rose-800/60 rounded-xl text-xs font-bold shadow-xs transition cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
              <span>Remove Category</span>
            </button>
            <button
              onClick={() => setIsModalOpen(true)}
              className="inline-flex items-center gap-2 px-4 py-2.5 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white rounded-xl text-xs font-bold shadow-md shadow-emerald-950/20 transition cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Create Expenses</span>
            </button>
          </div>
        )}
      </div>

      {/* Expense Summary 3-Card Strip (DR / CR / Total) */}
      {isLoading ? (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="glass-skeleton px-4 py-3 rounded-2xl flex items-center justify-between gap-3">
              <div className="space-y-1.5">
                <div className="h-3 w-20 bg-stone-200/80 dark:bg-stone-800 rounded" />
                <div className="h-6 w-28 bg-stone-300/80 dark:bg-stone-700 rounded-md" />
                <div className="h-2.5 w-24 bg-stone-200/70 dark:bg-stone-800 rounded" />
              </div>
              <div className="w-8 h-8 rounded-xl bg-stone-200/70 dark:bg-stone-800" />
            </div>
          ))}
        </div>
      ) : (() => {
        const summaryRows = hasActiveFilter ? filteredExpenses : expenses;
        let drTotal = 0;
        let drCount = 0;
        let crTotal = 0;
        let crCount = 0;
        for (const exp of summaryRows) {
          const amt = Number(exp?.amount || 0);
          if (amt < 0) {
            crTotal += Math.abs(amt);
            crCount += 1;
          } else {
            drTotal += amt;
            drCount += 1;
          }
        }
        const netTotal = hasActiveFilter ? filteredTotal : (totalAmount || (drTotal - crTotal));
        return (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="glass-card px-4 py-3 rounded-2xl flex items-center justify-between gap-3">
              <div>
                <p className="text-[10px] font-bold text-stone-500 dark:text-stone-400 uppercase tracking-wider">
                  DR (Debit / Expenses)
                </p>
                <p className="text-lg font-black text-rose-700 dark:text-rose-400 font-mono mt-0.5">
                  ₹{drTotal.toLocaleString('en-IN')}
                </p>
                <p className="text-[10px] text-stone-400 font-medium">{drCount} debit entries</p>
              </div>
              <div className="p-2 rounded-xl bg-rose-500/10 text-rose-700 dark:text-rose-400">
                <ArrowUpRight className="w-4 h-4" />
              </div>
            </div>

            <div className="glass-card px-4 py-3 rounded-2xl flex items-center justify-between gap-3">
              <div>
                <p className="text-[10px] font-bold text-stone-500 dark:text-stone-400 uppercase tracking-wider">
                  CR (Credit / Recovery)
                </p>
                <p className="text-lg font-black text-emerald-700 dark:text-emerald-400 font-mono mt-0.5">
                  ₹{crTotal.toLocaleString('en-IN')}
                </p>
                <p className="text-[10px] text-stone-400 font-medium">{crCount} credit entries</p>
              </div>
              <div className="p-2 rounded-xl bg-emerald-500/10 text-emerald-700 dark:text-emerald-400">
                <ArrowDownLeft className="w-4 h-4" />
              </div>
            </div>

            <div className="glass-card px-4 py-3 rounded-2xl flex items-center justify-between gap-3">
              <div>
                <p className="text-[10px] font-bold text-stone-500 dark:text-stone-400 uppercase tracking-wider">
                  {dateFilter
                    ? `Total (${dateFilter})`
                    : hasActiveFilter
                      ? `Filtered Total (${summaryRows.length})`
                      : `Total Net (${summaryRows.length})`}
                </p>
                <p className={`text-lg font-black font-mono mt-0.5 ${netTotal < 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-[#164b29] dark:text-[#ecc26a]'}`}>
                  {netTotal < 0 ? `-₹${Math.abs(netTotal).toLocaleString('en-IN')}` : `₹${netTotal.toLocaleString('en-IN')}`}
                </p>
                <p className="text-[10px] text-stone-400 font-medium">Net (DR − CR)</p>
              </div>
              <div className="p-2 rounded-xl bg-[#1f6337]/10 text-[#1f6337] dark:text-[#ecc26a]">
                <Wallet className="w-4 h-4" />
              </div>
            </div>
          </div>
        );
      })()}

      {/* Date Filter Indicator */}
      {dateFilter && (
        <div className="flex items-center justify-between p-3 rounded-2xl glass-card text-xs">
          <div className="flex items-center gap-2">
            <Calendar className="w-4 h-4 text-amber-600" />
            <span className="font-bold text-[#164b29] dark:text-amber-200">
              Filtering for Date: {dateFilter}
            </span>
            <span className="text-amber-700 dark:text-stone-300 font-medium">
              ({filteredExpenses.length} transaction{filteredExpenses.length === 1 ? '' : 's'})
            </span>
          </div>
          <button
            onClick={() => {
              setDateFilter('');
              setCurrentPage(1);
              const newParams = new URLSearchParams(searchParams);
              newParams.delete('date');
              setSearchParams(newParams);
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/80 dark:bg-[#112419]/80 border border-stone-200 dark:border-stone-700 text-stone-700 dark:text-stone-300 hover:text-stone-950 font-semibold cursor-pointer transition text-[11px]"
          >
            <X className="w-3.5 h-3.5" />
            <span>Show All Dates</span>
          </button>
        </div>
      )}

      {/* Controls & Filter Bar */}
      <div className="glass-card p-3 rounded-2xl flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 flex-1">
          {/* Search */}
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-stone-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setCurrentPage(1);
              }}
              placeholder="Search voucher, bill ref, staff, description..."
              className="w-full pl-9 pr-8 py-2 bg-white dark:bg-[#112419] border border-[#cde0d3] dark:border-emerald-900/50 rounded-xl text-xs font-medium focus:outline-none focus:border-emerald-600 shadow-2xs"
            />
            {search && (
              <button
                onClick={() => { setSearch(''); setCurrentPage(1); }}
                className="absolute right-2.5 top-2.5 text-stone-400 hover:text-stone-700 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Category Filter */}
          <select
            value={selectedCategory}
            onChange={(e) => {
              setSelectedCategory(e.target.value);
              setCurrentPage(1);
            }}
            className="px-3 py-2 bg-white dark:bg-[#112419] border border-[#cde0d3] dark:border-emerald-900/50 rounded-xl text-xs font-bold text-stone-700 dark:text-stone-200 focus:outline-none focus:border-emerald-600 cursor-pointer shadow-2xs"
          >
            <option value="ALL">All Categories</option>
            {allCategories.map(cat => (
              <option key={cat} value={cat}>{cat}</option>
            ))}
          </select>
        </div>

        {/* Page Size Selector */}
        <div className="flex items-center gap-1.5 shrink-0 self-end md:self-center">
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

      {/* Expenses Table */}
      <div className="glass-card rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#edf5ef] text-[#164b29] font-bold uppercase tracking-wider border-b border-[#cde0d3]">
              <tr>
                <th className="px-4 py-3 cursor-pointer select-none" onClick={() => handleSort('voucherNumber')}>
                  <div className="flex items-center gap-1">
                    <span>Voucher No</span>
                    {sortCol === 'voucherNumber' ? (
                      sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="px-4 py-3 cursor-pointer select-none" onClick={() => handleSort('billRef')}>
                  <div className="flex items-center gap-1">
                    <span>Bill / Receipt Ref</span>
                    {sortCol === 'billRef' ? (
                      sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="px-4 py-3 cursor-pointer select-none" onClick={() => handleSort('date')}>
                  <div className="flex items-center gap-1">
                    <span>Date</span>
                    {sortCol === 'date' ? (
                      sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="px-4 py-3 cursor-pointer select-none" onClick={() => handleSort('category')}>
                  <div className="flex items-center gap-1">
                    <span>Particulars / Category</span>
                    {sortCol === 'category' ? (
                      sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="px-4 py-3 cursor-pointer select-none" onClick={() => handleSort('staff')}>
                  <div className="flex items-center gap-1">
                    <span>Staff</span>
                    {sortCol === 'staff' ? (
                      sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="px-4 py-3 cursor-pointer select-none" onClick={() => handleSort('amount')}>
                  <div className="flex items-center gap-1">
                    <span>Amount</span>
                    {sortCol === 'amount' ? (
                      sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="px-4 py-3 cursor-pointer select-none" onClick={() => handleSort('status')}>
                  <div className="flex items-center gap-1">
                    <span>Status</span>
                    {sortCol === 'status' ? (
                      sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="px-4 py-3 min-w-[200px] cursor-pointer select-none" onClick={() => handleSort('description')}>
                  <div className="flex items-center gap-1">
                    <span>Description</span>
                    {sortCol === 'description' ? (
                      sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                {canAct && (
                  <th className="px-4 py-3 text-right whitespace-nowrap">
                    Action
                  </th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#dcebe0]">
              {isLoading ? (
                <GlassExpenseTableSkeleton columnsCount={canAct ? 9 : 8} hasActionColumn={canAct} />
              ) : pagedExpenses.length > 0 ? (
                pagedExpenses.map((e: any) => (
                  <tr key={e._id} className="group hover:bg-[#f2f8f4] transition">
                    <td className="px-4 py-3 font-mono whitespace-nowrap">
                      <span className="text-[#164b29] dark:!text-amber-200 font-bold">{e.voucherNumber || '-'}</span>
                    </td>
                    <td className="px-4 py-3 font-mono">
                      <span className="text-stone-700 dark:!text-stone-300">{e.billRef || '-'}</span>
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-600 whitespace-nowrap">
                      {new Date(e.expenseDate).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}
                    </td>
                    <td className="px-4 py-3 font-semibold text-slate-900">{e.category}</td>
                    <td className="px-4 py-3 text-slate-700">{e.staffName || 'Staff'}</td>
                    <td className={`px-4 py-3 font-bold text-sm`}>
                      <span className={e.amount < 0 ? 'text-emerald-700 dark:!text-emerald-400' : 'text-slate-900 dark:!text-white'}>
                        {e.amount < 0 ? `-₹${Math.abs(e.amount).toLocaleString('en-IN')}` : `₹${(e.amount ?? 0).toLocaleString('en-IN')}`}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${e.status === 'APPROVED' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
                        }`}>
                        {e.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-medium min-w-[200px]">
                      <span className="bg-[#f5faf6] dark:bg-[#173122] text-stone-700 dark:!text-stone-300 px-2 py-1 rounded border border-[#cde0d3] dark:border-[#244733] text-[10px] leading-tight block whitespace-normal break-words">
                        {e.description || '-'}
                      </span>
                    </td>
                    {canAct && (() => {
                      const rowCaps = getPageCapabilities(user, 'expenses', extractBranchId(e.branchId) || selectedBranchId);
                      return (
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="flex items-center justify-end gap-1.5">
                            {rowCaps.canEdit && e.status === 'PENDING' && (
                              <button
                                onClick={async () => {
                                  const rawAmt = Number(e.amount || 0);
                                  const isCr = rawAmt < 0;
                                  const ok = await uiConfirm({
                                    title: 'Approve Expense Voucher?',
                                    subtitle: `${e.voucherNumber || e.category || 'Expense'} • ${e.paymentMethod || 'CASH'}`,
                                    message: `Are you sure you want to approve this ${isCr ? 'Credit Recovery (CR)' : 'Expense (DR)'} of ₹${Math.abs(rawAmt).toLocaleString('en-IN')} (${e.category || 'Expense'})?`,
                                    details: 'Approving immediately posts the entry to the Branch Cashbook Ledger.',
                                    tone: 'warning',
                                    confirmLabel: 'Yes, Approve'
                                  });
                                  if (ok) approveMutation.mutate(e._id);
                                }}
                                disabled={approveMutation.isPending}
                                className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded text-[11px] font-semibold transition cursor-pointer"
                              >
                                {approveMutation.isPending ? 'Approving...' : 'Approve'}
                              </button>
                            )}

                            {rowCaps.canEdit && (
                              <button
                                onClick={() => handleOpenEditExpense(e)}
                                className="inline-flex items-center gap-1 px-2 py-1 bg-amber-50 hover:bg-amber-100 text-amber-900 font-bold rounded text-[11px] border border-amber-300 transition cursor-pointer"
                                title="Edit Expense Details (All Fields)"
                              >
                                <Edit3 className="w-3 h-3 text-amber-700" />
                                <span>Edit</span>
                              </button>
                            )}

                            {rowCaps.canDelete && (
                              <button
                                type="button"
                                disabled={deleteExpenseMutation.isPending}
                                onClick={() => handleDeleteExpense(e)}
                                className="inline-flex items-center gap-1 px-2 py-1 bg-rose-50 hover:bg-rose-100 disabled:opacity-50 text-rose-700 font-bold rounded text-[11px] border border-rose-300 transition cursor-pointer"
                                title="Delete Expense"
                              >
                                <Trash2 className="w-3.5 h-3.5 text-rose-600" />
                                <span>{deleteExpenseMutation.isPending ? 'Deleting...' : 'Delete'}</span>
                              </button>
                            )}
                          </div>
                        </td>
                      );
                    })()}
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={canAct ? 9 : 8} className="text-center py-10 text-slate-400">
                    No operating expenses recorded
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
            <span className="font-bold text-amber-900">{totalCount}</span> Recorded Expenses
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
              onClick={() => setCurrentPage(p => Math.max(1, Math.min(totalPages, p) - 1))}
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
              onClick={() => setCurrentPage(p => Math.min(totalPages, Math.min(totalPages, p) + 1))}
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

      {/* Create Expenses Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 shadow-xl border border-slate-200">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                <TrendingDown className="w-5 h-5 text-brand-600" />
                <span>Create Expenses</span>
              </h3>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block font-semibold text-slate-700">Expense Category *</label>
                  <button
                    type="button"
                    onClick={() => setIsNewCatModalOpen(true)}
                    className="text-[11px] font-bold text-brand-600 hover:text-brand-800 flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>Create Category</span>
                  </button>
                </div>
                <select
                  required
                  value={formData.category}
                  onChange={(e) => setFormData({ ...formData, category: e.target.value })}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg font-semibold text-slate-800 focus:outline-none focus:border-brand-500"
                >
                  <option value="">-- Select Category --</option>
                  {allCategories.map(cat => (
                    <option key={cat} value={cat}>{cat}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Assign Staff / Beneficiary (Optional)</label>
                <select
                  value={formData.staffId}
                  onChange={(e) => {
                    const sel = staffList.find((u: any) => u._id === e.target.value);
                    setFormData({
                      ...formData,
                      staffId: e.target.value,
                      staffName: sel ? sel.name : ''
                    });
                  }}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg font-semibold text-slate-800 focus:outline-none focus:border-brand-500"
                >
                  <option value="">-- No Specific Staff / Branch Level --</option>
                  {staffList.map((u: any) => (
                    <option key={u._id} value={u._id}>{u.name} ({u.role})</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Voucher Type *</label>
                <div className="grid grid-cols-2 gap-2 mb-3">
                  <button
                    type="button"
                    onClick={() => setFormData({ ...formData, voucherType: 'DR' })}
                    className={`py-2 px-3 rounded-lg font-bold border text-xs transition cursor-pointer ${
                      formData.voucherType === 'DR'
                        ? 'bg-rose-700 text-white border-rose-700 shadow-xs'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    DR — Debit (Expense Paid)
                  </button>
                  <button
                    type="button"
                    onClick={() => setFormData({ ...formData, voucherType: 'CR' })}
                    className={`py-2 px-3 rounded-lg font-bold border text-xs transition cursor-pointer ${
                      formData.voucherType === 'CR'
                        ? 'bg-emerald-700 text-white border-emerald-700 shadow-xs'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    CR — Credit (Income / Recovery)
                  </button>
                </div>
                <label className="block font-semibold text-slate-700 mb-1">Amount (₹) *</label>
                <input
                  type="number"
                  step="any"
                  required
                  value={formData.amount}
                  min="0.01"
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v.trim().startsWith('-')) {
                      const positive = v.replace(/^-+/, '');
                      setFormData({
                        ...formData,
                        amount: positive,
                        voucherType: 'CR'
                      });
                    } else {
                      setFormData({
                        ...formData,
                        amount: v
                      });
                    }
                  }}
                  placeholder="Enter amount (e.g. 500)"
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm font-bold text-slate-900 focus:outline-none focus:border-brand-500 font-mono"
                />
                <p className="text-[10px] text-stone-500 mt-1">
                  Voucher ID automatically resets to 1 every April 1st separately for DR and CR (`VIGO-BR-VCH-DR/CR-0001`).
                </p>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Bill / Receipt Ref (External Invoice / Vendor Bill)</label>
                <input
                  type="text"
                  value={formData.billRef}
                  onChange={(e) => setFormData({ ...formData, billRef: e.target.value })}
                  placeholder="Vendor bill / receipt ref (optional)"
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:border-brand-500 font-mono"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Description / Purpose *</label>
                <textarea
                  rows={2}
                  required
                  value={formData.description}
                  onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                  placeholder="e.g. Office maintenance, stationery purchase, tea/snacks, electricity bill..."
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:border-brand-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Expense Date</label>
                  <input
                    type="date"
                    required
                    value={formData.expenseDate}
                    onChange={(e) => setFormData({ ...formData, expenseDate: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:border-brand-500"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Payment Method</label>
                  <select
                    value={formData.paymentMethod}
                    onChange={(e) => setFormData({ ...formData, paymentMethod: e.target.value as any })}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg font-semibold text-slate-800 focus:outline-none focus:border-brand-500"
                  >
                    <option value="CASH">Cash Vault</option>
                    <option value="BANK">Bank Account</option>
                  </select>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-4 py-2 border border-slate-200 rounded-lg font-semibold text-slate-600 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={createExpenseMutation.isPending}
                  className="px-4 py-2 bg-brand-600 text-white rounded-lg font-bold hover:bg-brand-700 transition"
                >
                  {createExpenseMutation.isPending ? 'Saving...' : 'Create Expenses'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Create Custom Category Modal */}
      {isNewCatModalOpen && (
        <div className="fixed inset-0 z-60 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full p-5 space-y-4 shadow-2xl border border-slate-200">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-bold text-slate-900">Create New Expense Category</h4>
              <button
                type="button"
                onClick={() => setIsNewCatModalOpen(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateCategory} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Category Name *</label>
                <input
                  type="text"
                  autoFocus
                  required
                  value={newCatInput}
                  onChange={(e) => setNewCatInput(e.target.value)}
                  placeholder="e.g. GENERATOR DIESEL"
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-bold uppercase focus:outline-none focus:border-brand-500"
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsNewCatModalOpen(false)}
                  className="px-3 py-1.5 border border-slate-200 rounded-lg text-xs font-semibold text-slate-600"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={createCategoryMutation.isPending}
                  className="px-3 py-1.5 bg-brand-600 text-white rounded-lg text-xs font-bold hover:bg-brand-700 disabled:opacity-50"
                >
                  {createCategoryMutation.isPending ? 'Saving...' : 'Add Category'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Remove Expense Category Modal */}
      {isRemoveCatModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="bg-white dark:bg-[#112419] rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl border border-slate-200 dark:border-emerald-900/40 max-h-[85vh] flex flex-col">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-emerald-900/30 pb-3 shrink-0">
              <div>
                <h4 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2">
                  <Trash2 className="w-4 h-4 text-rose-600" />
                  <span>Remove Expense Category</span>
                </h4>
                <p className="text-[11px] text-slate-500 dark:text-stone-400 mt-0.5">
                  Categories are saved in the database across all branches. Removing a category hides it from dropdowns without deleting past expense vouchers.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsRemoveCatModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-stone-200 p-1 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-amber-900/20 pr-1">
              {allCategories.map((cat) => {
                const usedCount = expenses.filter((ex: any) => (ex.category || '').trim().toUpperCase() === cat).length;
                const isLast = allCategories.length <= 1;
                return (
                  <div key={cat} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <p className="font-bold text-slate-800 dark:text-stone-100 truncate">{cat}</p>
                      <p className="text-[10px] text-slate-500 dark:text-stone-400">
                        {usedCount > 0 ? `${usedCount} recorded voucher(s) in current view` : 'Unused in current view'}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={isLast || deleteCategoryMutation.isPending}
                      onClick={async () => {
                        const msg = usedCount > 0
                          ? `Remove "${cat}" from the category list?`
                          : `Remove expense category "${cat}" from the database?`;
                        const ok = await uiConfirm({
                          title: 'Remove Expense Category',
                          subtitle: cat,
                          message: msg,
                          details: usedCount > 0 ? `Existing ${usedCount} voucher(s) will remain unchanged.` : undefined,
                          tone: 'danger',
                          confirmLabel: 'Yes, Remove'
                        });
                        if (ok) {
                          deleteCategoryMutation.mutate(cat);
                        }
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/40 dark:hover:bg-rose-900/60 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 rounded-lg font-bold text-[11px] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>{deleteCategoryMutation.isPending ? 'Removing...' : 'Remove'}</span>
                    </button>
                  </div>
                );
              })}
            </div>

            <div className="flex items-center justify-end pt-2 border-t border-slate-200 dark:border-emerald-900/30 shrink-0">
              <button
                type="button"
                onClick={() => setIsRemoveCatModalOpen(false)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 dark:bg-stone-800 dark:hover:bg-stone-700 text-slate-800 dark:text-stone-200 rounded-xl text-xs font-bold cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Edit Expense Modal (Manager & Admin - All Fields) */}
      {editingExpense && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/70 p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-slate-200">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-black text-slate-900 flex items-center gap-2">
                  <Edit3 className="w-5 h-5 text-amber-600" />
                  <span>Edit Expense Record</span>
                </h3>
                <div className="flex items-center gap-2 mt-1">
                  {editingExpense.voucherNumber && (
                    <span className="font-mono text-xs px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-bold border border-amber-300">
                      Voucher: {editingExpense.voucherNumber}
                    </span>
                  )}
                  <p className="text-xs text-slate-500 font-medium">
                    Update category, amount, payment method, bill ref, or status.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setEditingExpense(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {editExpenseError && (
              <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 p-2.5 rounded-xl font-medium">
                {editExpenseError}
              </p>
            )}

            <form onSubmit={handleEditExpenseSubmit} className="space-y-3.5 text-xs">
              <div>
                <label className="block font-bold text-slate-700 mb-1">Expense Category *</label>
                <select
                  value={editExpenseForm.category}
                  onChange={(e) => setEditExpenseForm({ ...editExpenseForm, category: e.target.value })}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-900 focus:outline-none focus:border-emerald-600"
                >
                  {editExpenseForm.category && !allCategories.some(c => c.toUpperCase() === editExpenseForm.category.toUpperCase()) && (
                    <option value={editExpenseForm.category}>{editExpenseForm.category}</option>
                  )}
                  {allCategories.map(cat => (
                    <option key={cat} value={cat}>{cat}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Assigned Staff / Claimed By</label>
                <select
                  value={editExpenseForm.staffId}
                  onChange={(e) => {
                    const sel = staffList.find((u: any) => u._id === e.target.value);
                    setEditExpenseForm({
                      ...editExpenseForm,
                      staffId: e.target.value,
                      staffName: sel ? sel.name : ''
                    });
                  }}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-900 focus:outline-none focus:border-emerald-600"
                >
                  <option value="">-- No Specific Staff / Branch Level --</option>
                  {staffList.map((u: any) => (
                    <option key={u._id} value={u._id}>{u.name} ({u.role})</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Voucher Type *</label>
                <div className="grid grid-cols-2 gap-2 mb-3">
                  <button
                    type="button"
                    onClick={() => setEditExpenseForm({ ...editExpenseForm, voucherType: 'DR' })}
                    className={`py-2 px-3 rounded-xl font-bold border text-xs transition cursor-pointer ${
                      editExpenseForm.voucherType === 'DR'
                        ? 'bg-rose-700 text-white border-rose-700 shadow-xs'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    DR — Debit
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditExpenseForm({ ...editExpenseForm, voucherType: 'CR' })}
                    className={`py-2 px-3 rounded-xl font-bold border text-xs transition cursor-pointer ${
                      editExpenseForm.voucherType === 'CR'
                        ? 'bg-emerald-700 text-white border-emerald-700 shadow-xs'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    CR — Credit
                  </button>
                </div>
                <label className="block font-bold text-slate-700 mb-1">Amount (₹) *</label>
                <input
                  type="number"
                  step="any"
                  required
                  value={editExpenseForm.amount}
                  onChange={(e) => {
                    const v = e.target.value;
                    setEditExpenseForm({
                      ...editExpenseForm,
                      amount: v,
                      voucherType: parseFloat(v) < 0 ? 'CR' : editExpenseForm.voucherType
                    });
                  }}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-mono font-bold text-slate-900 focus:outline-none focus:border-emerald-600"
                />
                <p className="text-[10px] text-stone-500 mt-1">
                  DR: outgoing expense (deducted from vault). CR: incoming credit / recovery (added to vault).
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Payment Method</label>
                  <select
                    value={editExpenseForm.paymentMethod}
                    onChange={(e) => setEditExpenseForm({ ...editExpenseForm, paymentMethod: e.target.value as any })}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-900 focus:outline-none focus:border-emerald-600"
                  >
                    <option value="CASH">CASH</option>
                    <option value="BANK">BANK / ONLINE</option>
                  </select>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">Approval Status</label>
                  <select
                    value={editExpenseForm.status}
                    onChange={(e) => setEditExpenseForm({ ...editExpenseForm, status: e.target.value as any })}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-900 focus:outline-none focus:border-emerald-600"
                  >
                    <option value="PENDING">PENDING</option>
                    <option value="APPROVED">APPROVED</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Bill / Receipt Ref (External Invoice / Vendor Bill)</label>
                <input
                  type="text"
                  value={editExpenseForm.billRef}
                  onChange={(e) => setEditExpenseForm({ ...editExpenseForm, billRef: e.target.value })}
                  placeholder="Vendor bill or receipt reference..."
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-mono text-slate-900 focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Description / Notes</label>
                <textarea
                  rows={2}
                  value={editExpenseForm.description}
                  onChange={(e) => setEditExpenseForm({ ...editExpenseForm, description: e.target.value })}
                  placeholder="Items purchased or justification..."
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-medium text-slate-900 focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEditingExpense(null)}
                  className="px-4 py-2 border border-slate-200 rounded-xl font-bold text-slate-600 hover:bg-slate-50 transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={updateExpenseMutation.isPending}
                  className="px-5 py-2 bg-[#1f6337] hover:bg-[#164b29] text-white font-bold rounded-xl shadow-xs transition cursor-pointer disabled:opacity-50"
                >
                  {updateExpenseMutation.isPending ? 'Saving...' : 'Save Expense Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
