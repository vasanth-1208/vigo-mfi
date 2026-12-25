import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { 
  Plus, 
  Edit3, 
  Trash2, 
  CheckCircle2, 
  AlertCircle, 
  ChevronDown, 
  ChevronUp, 
  Sliders
} from 'lucide-react';
import { api } from '../services/api';
import { usePagePermission } from '../hooks/usePagePermission';
import { SortableTh } from '../components/SortableTh';
import { useTableSort } from '../utils/tableSort';
import { GlassTableSkeleton } from '../components/GlassTableSkeleton';
import { uiConfirm, uiAlert } from '../utils/uiConfirm';
import { numInputValue, parseNumInput } from '../utils/numberInput';

interface SlabItem {
  fromWeek: number;
  toWeek: number;
  principal: number;
  interest: number;
  savings: number;
  total: number;
}

interface LoanTierItem {
  _id: string;
  code: string;
  name: string;
  category: 'REGULAR' | 'SPECIAL';
  frequency: 'WEEKLY' | 'MONTHLY';
  principal: number;
  interestAmount: number;
  docCharges: number;
  savingsAmount: number;
  totalPayable: number;
  tenureWeeks: number;
  slabs: SlabItem[];
  schedule: any[];
  isActive: boolean;
  sortOrder: number;
}

export const LoanTiers: React.FC = () => {
  const { canCreate, canEdit, canDelete } = usePagePermission('loan-tiers');
  const queryClient = useQueryClient();

  const [filterTab, setFilterTab] = useState<'ALL' | 'WEEKLY' | 'MONTHLY' | 'SPECIAL'>('ALL');
  const [statusFilter, setStatusFilter] = useState<'ACTIVE' | 'INACTIVE' | 'ALL'>('ACTIVE');
  const [expandedTierId, setExpandedTierId] = useState<string | null>(null);

  // Edit / Create Modal state
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingTierId, setEditingTierId] = useState<string | null>(null);
  const [formData, setFormData] = useState({
    code: '',
    name: '',
    category: 'REGULAR' as 'REGULAR' | 'SPECIAL',
    frequency: 'WEEKLY' as 'WEEKLY' | 'MONTHLY',
    principal: 0,
    docCharges: 0,
    sortOrder: 1,
    isActive: true,
    slabs: [] as SlabItem[]
  });

  const { data, isLoading } = useQuery({
    queryKey: ['loanTiers'],
    queryFn: () => api.getLoanTiers()
  });

  const tiers: LoanTierItem[] = data?.tiers || [];

  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: any }) => api.updateLoanTier(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['loanTiers'] });
      queryClient.invalidateQueries({ queryKey: ['loanPresets'] });
      setIsModalOpen(false);
      setEditingTierId(null);
    },
    onError: (err: any) => uiAlert(err.message || 'Failed to update loan tier')
  });

  const createMutation = useMutation({
    mutationFn: (data: any) => api.createLoanTier(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['loanTiers'] });
      queryClient.invalidateQueries({ queryKey: ['loanPresets'] });
      setIsModalOpen(false);
      setEditingTierId(null);
    },
    onError: (err: any) => uiAlert(err.message || 'Failed to create loan tier')
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteLoanTier(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['loanTiers'] });
      queryClient.invalidateQueries({ queryKey: ['loanPresets'] });
    },
    onError: (err: any) => uiAlert(err.message || 'Failed to delete loan tier')
  });

  const handleOpenCreate = () => {
    setEditingTierId(null);
    setFormData({
      code: '',
      name: '',
      category: 'REGULAR',
      frequency: 'WEEKLY',
      principal: 0,
      docCharges: 0,
      sortOrder: tiers.length + 1,
      isActive: true,
      slabs: [
        { fromWeek: 1, toWeek: 1, principal: 0, interest: 0, savings: 0, total: 0 }
      ]
    });
    setIsModalOpen(true);
  };

  const handleOpenEdit = (tier: LoanTierItem) => {
    setEditingTierId(tier._id);
    setFormData({
      code: tier.code,
      name: tier.name,
      category: tier.category,
      frequency: tier.frequency,
      principal: tier.principal,
      docCharges: tier.docCharges,
      sortOrder: tier.sortOrder ?? 1,
      isActive: tier.isActive,
      slabs: (tier.slabs || []).map(s => ({ ...s }))
    });
    setIsModalOpen(true);
  };

  const handleSlabChange = (index: number, field: keyof SlabItem, val: number) => {
    setFormData(prev => {
      const nextSlabs = [...prev.slabs];
      const cur = { ...nextSlabs[index], [field]: val };
      if (field === 'principal' || field === 'interest' || field === 'savings') {
        cur.total = (cur.principal || 0) + (cur.interest || 0) + (cur.savings || 0);
      }
      nextSlabs[index] = cur;
      return { ...prev, slabs: nextSlabs };
    });
  };

  const handleAddSlab = () => {
    setFormData(prev => {
      const isMon = prev.frequency === 'MONTHLY';
      const last = prev.slabs[prev.slabs.length - 1];
      const nextFrom = last ? last.toWeek + 1 : 1;
      const nextTo = isMon ? nextFrom : nextFrom + 9;
      return {
        ...prev,
        slabs: [
          ...prev.slabs,
          { fromWeek: nextFrom, toWeek: nextTo, principal: 0, interest: 0, savings: 0, total: 0 }
        ]
      };
    });
  };

  const handleRemoveSlab = (index: number) => {
    setFormData(prev => ({
      ...prev,
      slabs: prev.slabs.filter((_, idx) => idx !== index)
    }));
  };

  // Calculations for current form modal
  const calcTenure = formData.slabs.reduce((acc, s) => acc + Math.max(0, (s.toWeek - s.fromWeek + 1)), 0);
  const calcPrincipalSum = formData.slabs.reduce((acc, s) => {
    const count = Math.max(0, s.toWeek - s.fromWeek + 1);
    return acc + count * (s.principal || 0);
  }, 0);
  const calcInterestSum = formData.slabs.reduce((acc, s) => {
    const count = Math.max(0, s.toWeek - s.fromWeek + 1);
    return acc + count * (s.interest || 0);
  }, 0);
  const calcSavingsSum = formData.slabs.reduce((acc, s) => {
    const count = Math.max(0, s.toWeek - s.fromWeek + 1);
    return acc + count * (s.savings || 0);
  }, 0);
  const calcPayableSum = formData.slabs.reduce((acc, s) => {
    const count = Math.max(0, s.toWeek - s.fromWeek + 1);
    return acc + count * (s.total || 0);
  }, 0);

  const isPrincipalMatched = calcPrincipalSum === Number(formData.principal);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.code.trim()) return uiAlert('Product code is required.');
    if (!formData.name.trim()) return uiAlert('Tier name is required.');
    if (!Number.isFinite(Number(formData.principal)) || Number(formData.principal) <= 0) {
      return uiAlert('Principal amount must be greater than zero.');
    }
    if (!Number.isFinite(Number(formData.docCharges)) || Number(formData.docCharges) < 0) {
      return uiAlert('Doc / Processing Charges cannot be negative.');
    }
    if (formData.slabs.length === 0) return uiAlert('At least one amortization slab is required.');
    const sortedSlabs = [...formData.slabs].sort((a, b) => a.fromWeek - b.fromWeek);
    let expectedNext = 1;
    for (const s of sortedSlabs) {
      if (!Number.isInteger(s.fromWeek) || !Number.isInteger(s.toWeek) || s.fromWeek > s.toWeek || s.fromWeek < 1 || s.principal < 0 || s.interest < 0 || (s.savings || 0) < 0) {
        return uiAlert('Please fix invalid slab week range or negative amounts before saving.');
      }
      if (s.fromWeek < expectedNext) {
        return uiAlert(`Overlapping slab range at ${unitShort} ${s.fromWeek}–${s.toWeek} (previous slab ended at ${unitShort} ${expectedNext - 1}).`);
      }
      if (s.fromWeek > expectedNext) {
        return uiAlert(`Gap in slab sequence before ${unitShort} ${s.fromWeek} (expected ${unitShort} ${expectedNext}).`);
      }
      expectedNext = s.toWeek + 1;
    }
    if (!isPrincipalMatched) {
      return uiAlert(`Slab principal sum (₹${calcPrincipalSum.toLocaleString('en-IN')}) must equal Principal (₹${Number(formData.principal).toLocaleString('en-IN')}).`);
    }

    const payload = {
      code: formData.code.trim().toUpperCase(),
      name: formData.name.trim(),
      category: formData.category,
      frequency: formData.frequency,
      principal: Number(formData.principal),
      docCharges: Number(formData.docCharges),
      sortOrder: Number(formData.sortOrder),
      isActive: formData.isActive,
      slabs: sortedSlabs
    };

    if (editingTierId) {
      updateMutation.mutate({ id: editingTierId, data: payload });
    } else {
      createMutation.mutate(payload);
    }
  };

  const isFormMonthly = formData.frequency === 'MONTHLY';
  const unitShort = isFormMonthly ? 'Mo' : 'Wk';
  const unitPlural = isFormMonthly ? 'Months' : 'Weeks';

  const activeCount = tiers.filter(t => t.isActive !== false).length;
  const inactiveCount = tiers.filter(t => t.isActive === false).length;

  const visibleTiers = tiers.filter(t => {
    if (statusFilter === 'ACTIVE' && t.isActive === false) return false;
    if (statusFilter === 'INACTIVE' && t.isActive !== false) return false;
    if (filterTab === 'ALL') return true;
    const isTierMonthly = t.frequency === 'MONTHLY';
    if (filterTab === 'WEEKLY') return !isTierMonthly && t.category !== 'SPECIAL';
    if (filterTab === 'MONTHLY') return isTierMonthly;
    if (filterTab === 'SPECIAL') return t.category === 'SPECIAL';
    return true;
  });

  const { sortState: tierSortState, toggleSort: toggleTierSort, sortedRows: sortedTiers } = useTableSort(visibleTiers, {
    name: (t: LoanTierItem) => t.name || t.code || '',
    category: (t: LoanTierItem) => t.category || '',
    frequency: (t: LoanTierItem) => t.frequency || '',
    tenureWeeks: (t: LoanTierItem) => Number(t.tenureWeeks || 0),
    principal: (t: LoanTierItem) => Number(t.principal || 0),
    interestAmount: (t: LoanTierItem) => Number(t.interestAmount || 0),
    docCharges: (t: LoanTierItem) => Number(t.docCharges || 0),
    savingsAmount: (t: LoanTierItem) => Number(t.savingsAmount || 0),
    totalPayable: (t: LoanTierItem) => Number(t.totalPayable || 0),
    isActive: (t: LoanTierItem) => (t.isActive ? 'ACTIVE' : 'INACTIVE')
  });

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <Sliders className="w-6 h-6 text-amber-700" />
            <h2 className="text-2xl font-black text-stone-900 tracking-tight">Loan Tiers & Slab Management</h2>
          </div>
          <p className="text-xs text-stone-500 font-medium mt-1">
            Standardized loan product tiers with graduated weekly and monthly repayment distributions. Any modification updates the defaults when creating new loans.
          </p>
        </div>

        {canCreate && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleOpenCreate}
              className="px-4 py-2 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white font-bold rounded-xl text-xs transition flex items-center gap-1.5 cursor-pointer shadow-md shadow-emerald-950/20"
            >
              <Plus className="w-4 h-4 text-[#ecc26a]" />
              <span>Add Loan Tier</span>
            </button>
          </div>
        )}
      </div>

      {/* Filter Tabs */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-[#cde0d3] pb-3">
        <div className="flex items-center gap-2 flex-wrap">
          {[
            { id: 'ALL', label: 'All Products' },
            { id: 'WEEKLY', label: 'Weekly Regular' },
            { id: 'MONTHLY', label: 'Monthly Loans' },
            { id: 'SPECIAL', label: 'Special Business' }
          ].map(tab => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilterTab(tab.id as any)}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                filterTab === tab.id
                  ? 'bg-[#1f6337] text-white shadow-xs'
                  : 'bg-white text-stone-600 border border-[#cde0d3] hover:bg-[#edf5ef]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {[
            { id: 'ACTIVE', label: `Active (${activeCount})` },
            { id: 'INACTIVE', label: `Inactive (${inactiveCount})` },
            { id: 'ALL', label: `All (${tiers.length})` }
          ].map(st => (
            <button
              key={st.id}
              type="button"
              onClick={() => setStatusFilter(st.id as any)}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                statusFilter === st.id
                  ? st.id === 'INACTIVE'
                    ? 'bg-[#173122] text-white border border-[#244733] shadow-xs'
                    : 'bg-emerald-700 text-white shadow-xs'
                  : 'bg-white text-stone-600 border border-[#cde0d3] hover:bg-[#edf5ef]'
              }`}
            >
              {st.label}
            </button>
          ))}

          <span className="text-xs font-semibold text-stone-500 pl-1">
            Showing <strong>{visibleTiers.length}</strong> Products
          </span>
        </div>
      </div>

      {/* Tiers Table Container */}
      <div className="glass-card rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1040px] text-left text-xs">
            <thead className="bg-[#edf5ef] text-[#164b29] font-bold uppercase tracking-wider border-b border-[#cde0d3]">
              <tr>
                <SortableTh label="Product Name & Code" sortKey="name" sortState={tierSortState} onSort={toggleTierSort} className="!px-2.5 min-w-[180px]" />
                <SortableTh label="Category" sortKey="category" sortState={tierSortState} onSort={toggleTierSort} className="!px-2" />
                <SortableTh label="Repayment" sortKey="frequency" sortState={tierSortState} onSort={toggleTierSort} className="!px-2" />
                <SortableTh label="Tenure" sortKey="tenureWeeks" sortState={tierSortState} onSort={toggleTierSort} className="!px-2" />
                <SortableTh label="Principal" sortKey="principal" sortState={tierSortState} onSort={toggleTierSort} defaultDir="desc" className="!px-2" />
                <SortableTh label="Interest" sortKey="interestAmount" sortState={tierSortState} onSort={toggleTierSort} defaultDir="desc" className="!px-2" />
                <SortableTh label="Doc Charges" sortKey="docCharges" sortState={tierSortState} onSort={toggleTierSort} defaultDir="desc" className="!px-2" />
                <SortableTh label="Savings" sortKey="savingsAmount" sortState={tierSortState} onSort={toggleTierSort} defaultDir="desc" className="!px-2" />
                <SortableTh label="Total Payable" sortKey="totalPayable" sortState={tierSortState} onSort={toggleTierSort} defaultDir="desc" className="!px-2" />
                <SortableTh label="Status" sortKey="isActive" sortState={tierSortState} onSort={toggleTierSort} className="!px-2.5" />
                <th className="px-3 py-3 text-right whitespace-nowrap">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#dcebe0]">
              {isLoading ? (
                <GlassTableSkeleton rows={6} columns={11} density="compact" hasActionColumn={true} />
              ) : sortedTiers.length > 0 ? (
                sortedTiers.map(tier => {
                  const isExpanded = expandedTierId === tier._id;
                  const intPercent = tier.principal > 0 ? ((tier.interestAmount / tier.principal) * 100).toFixed(1) : '0';
                  const isTierMonthly = tier.frequency === 'MONTHLY';
                  const tUnit = isTierMonthly ? 'Month' : 'Week';
                  const tPlural = isTierMonthly ? 'Months' : 'Weeks';
                  const tShort = isTierMonthly ? 'Mo' : 'Wk';

                  return (
                    <React.Fragment key={tier._id}>
                      <tr className={`hover:bg-[#f2f8f4] transition ${isExpanded ? 'bg-[#f5faf6]' : ''}`}>
                        <td className="px-2.5 py-3">
                          <div className="min-w-0">
                            <strong className="text-stone-900 block font-bold leading-snug break-words">{tier.name}</strong>
                            <span className="font-mono text-[10px] text-amber-800 font-semibold break-all">{tier.code}</span>
                          </div>
                        </td>
                        <td className="px-2 py-3">
                          <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full border ${
                            tier.category === 'SPECIAL'
                              ? 'bg-purple-100 text-purple-900 border-purple-300'
                              : 'bg-emerald-100 text-emerald-900 border-emerald-300'
                          }`}>
                            {tier.category}
                          </span>
                        </td>
                        <td className="px-2 py-3">
                          <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full border ${
                            isTierMonthly
                              ? 'bg-sky-100 text-sky-900 border-sky-300'
                              : 'bg-amber-100 text-amber-900 border-amber-300'
                          }`}>
                            {tier.frequency || (isTierMonthly ? 'MONTHLY' : 'WEEKLY')}
                          </span>
                        </td>
                        <td className="px-2 py-3 font-bold text-stone-800 whitespace-nowrap">
                          {tier.tenureWeeks} {tPlural}
                        </td>
                        <td className="px-2 py-3 font-black text-stone-900 whitespace-nowrap">
                          ₹{(tier.principal ?? 0).toLocaleString('en-IN')}
                        </td>
                        <td className="px-2 py-3 whitespace-nowrap">
                          <div className="leading-tight">
                            <span className="font-bold text-[#164b29] dark:!text-[#ecc26a] block">₹{(tier.interestAmount ?? 0).toLocaleString('en-IN')}</span>
                            <span className="text-[10px] text-stone-500 font-medium">({intPercent}%)</span>
                          </div>
                        </td>
                        <td className="px-2 py-3 font-bold text-stone-700 whitespace-nowrap">
                          ₹{(tier.docCharges ?? 0).toLocaleString('en-IN')}
                        </td>
                        <td className="px-2 py-3 font-bold text-emerald-700 whitespace-nowrap">
                          ₹{(tier.savingsAmount ?? 0).toLocaleString('en-IN')}
                        </td>
                        <td className="px-2 py-3 font-black text-[#164b29] text-xs whitespace-nowrap">
                          ₹{(tier.totalPayable ?? 0).toLocaleString('en-IN')}
                        </td>
                        <td className="px-2 py-3 whitespace-nowrap">
                          {tier.isActive !== false ? (
                            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200">
                              Active ✓
                            </span>
                          ) : (
                            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-stone-100 text-stone-600 border border-stone-300">
                              Inactive
                            </span>
                          )}
                        </td>
                        <td className="px-2.5 py-3 text-right whitespace-nowrap">
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setExpandedTierId(isExpanded ? null : tier._id)}
                              className="px-2.5 py-1.5 bg-white border border-[#cde0d3] hover:bg-[#edf5ef] text-stone-800 rounded-lg text-xs font-bold transition cursor-pointer flex items-center gap-1 shadow-2xs"
                              title={isExpanded ? 'Hide Slabs' : `View ${tier.slabs?.length || 0} Slabs`}
                            >
                              <span>{isExpanded ? 'Hide' : `Slabs (${tier.slabs?.length || 0})`}</span>
                              {isExpanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                            </button>

                            {canEdit && (
                              <button
                                type="button"
                                onClick={() => handleOpenEdit(tier)}
                                className="p-1.5 bg-white border border-[#cde0d3] hover:bg-amber-100 text-amber-900 rounded-lg transition cursor-pointer shadow-2xs"
                                title="Edit Tier & Slabs"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                            )}

                            {canDelete && tier.isActive === false && (
                              <button
                                type="button"
                                disabled={deleteMutation.isPending}
                                onClick={async () => {
                                  const ok = await uiConfirm({
                                    title: 'Delete Loan Tier',
                                    subtitle: tier.name,
                                    message: `Permanently delete inactive tier "${tier.name}"?`,
                                    tone: 'danger',
                                    confirmLabel: 'Yes, Delete Tier'
                                  });
                                  if (ok) {
                                    deleteMutation.mutate(tier._id);
                                  }
                                }}
                                className="inline-flex items-center gap-1 p-1.5 bg-white border border-[#cde0d3] hover:bg-rose-100 text-rose-700 rounded-lg transition cursor-pointer shadow-2xs disabled:opacity-50 text-[11px] font-bold"
                                title="Delete Inactive Tier"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                {deleteMutation.isPending && <span>Deleting...</span>}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>

                      {/* Expandable Sub-Row for Slabs */}
                      {isExpanded && (
                        <tr className="bg-[#f5faf6]">
                          <td colSpan={11} className="p-4 border-b border-[#cde0d3]">
                            <div className="space-y-3">
                              <div className="flex items-center justify-between">
                                <h4 className="text-xs font-black uppercase text-[#164b29] tracking-wider">
                                  {isTierMonthly
                                    ? `Monthly Amortization Schedule (${tier.tenureWeeks} Total Months)`
                                    : `Graduated Installment Schedule (${tier.tenureWeeks} Total Weeks)`}
                                </h4>
                                <span className="text-[11px] text-stone-500 font-medium">
                                  Standard microfinance graduated repayment slab structure
                                </span>
                              </div>

                              <div className="overflow-x-auto rounded-xl border border-[#dcebe0] bg-white">
                                <table className="w-full min-w-[640px] text-left text-xs">
                                <thead className="bg-[#f5faf6] text-[#164b29] font-bold uppercase tracking-wider border-b border-[#dcebe0]">
                                  <tr>
                                    <th className="px-4 py-2.5">{isTierMonthly ? 'Month Interval' : 'Week Interval'}</th>
                                    <th className="px-4 py-2.5">Duration</th>
                                    <th className="px-4 py-2.5">Principal / {tShort}</th>
                                    <th className="px-4 py-2.5">Interest / {tShort}</th>
                                    <th className="px-4 py-2.5">Savings / {tShort}</th>
                                    <th className="px-4 py-2.5">Expected Due / {tShort}</th>
                                    <th className="px-4 py-2.5 text-right">Interval Subtotal</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-[#dcebe0]">
                                  {(tier.slabs || []).length === 0 ? (
                                    <tr>
                                      <td colSpan={7} className="px-4 py-4 text-center text-stone-500">
                                        No slabs configured for this tier.
                                      </td>
                                    </tr>
                                  ) : tier.slabs?.map((slab, idx) => {
                                    const durationCount = Math.max(1, slab.toWeek - slab.fromWeek + 1);
                                    const subtotal = durationCount * (slab.total || 0);

                                    return (
                                      <tr key={idx} className="hover:bg-[#edf5ef] transition font-medium">
                                        <td className="px-4 py-2.5 font-bold text-stone-900">
                                          {isTierMonthly
                                            ? (slab.fromWeek === slab.toWeek ? `Month ${slab.fromWeek}` : `Month ${slab.fromWeek} to Month ${slab.toWeek}`)
                                            : (slab.fromWeek === slab.toWeek ? `Week ${slab.fromWeek}` : `Week ${slab.fromWeek} to Week ${slab.toWeek}`)}
                                        </td>
                                        <td className="px-4 py-2.5 text-stone-600">
                                          {durationCount} {durationCount === 1 ? tUnit : tPlural}
                                        </td>
                                        <td className="px-4 py-2.5 font-bold text-stone-800">
                                          ₹{(slab.principal ?? 0).toLocaleString('en-IN')}
                                        </td>
                                        <td className="px-4 py-2.5 font-bold text-amber-900">
                                          ₹{(slab.interest ?? 0).toLocaleString('en-IN')}
                                        </td>
                                        <td className="px-4 py-2.5 font-bold text-emerald-700">
                                          ₹{(slab.savings ?? 0).toLocaleString('en-IN')}
                                        </td>
                                        <td className="px-4 py-2.5 font-black text-stone-950">
                                          ₹{(slab.total ?? 0).toLocaleString('en-IN')}
                                        </td>
                                        <td className="px-4 py-2.5 text-right font-black text-[#164b29]">
                                          ₹{subtotal.toLocaleString('en-IN')}
                                        </td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                                <tfoot className="bg-[#edf5ef] font-black text-stone-900 border-t border-[#cde0d3]">
                                  <tr>
                                    <td className="px-4 py-2.5" colSpan={2}>
                                      TOTALS ({tier.tenureWeeks} {tPlural.toUpperCase()})
                                    </td>
                                    <td className="px-4 py-2.5">₹{(tier.principal ?? 0).toLocaleString('en-IN')}</td>
                                    <td className="px-4 py-2.5"><span className="text-amber-900 dark:!text-[#ecc26a]">₹{(tier.interestAmount ?? 0).toLocaleString('en-IN')}</span></td>
                                    <td className="px-4 py-2.5"><span className="text-emerald-800 dark:!text-emerald-300">₹{(tier.savingsAmount ?? 0).toLocaleString('en-IN')}</span></td>
                                    <td className="px-4 py-2.5">-</td>
                                    <td className="px-4 py-2.5 text-right">
                                      <span className="text-emerald-900 dark:!text-emerald-300">₹{(tier.totalPayable ?? 0).toLocaleString('en-IN')}</span>
                                    </td>
                                  </tr>
                                </tfoot>
                              </table>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={11} className="p-12 text-center text-xs text-stone-400 font-medium">
                    No loan tiers found matching filter: {filterTab}.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Edit / Create Tier Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/70 p-4 overflow-y-auto">
          <div className="bg-[#ffffff] rounded-2xl max-w-3xl w-full p-6 space-y-5 shadow-2xl border border-emerald-900/30 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#cde0d3] pb-3">
              <div>
                <h3 className="text-base font-black text-stone-900 flex items-center gap-2">
                  <Sliders className="w-5 h-5 text-amber-700" />
                  <span>{editingTierId ? 'Edit Loan Tier & Slabs' : 'Add New Loan Product Tier'}</span>
                </h3>
                <p className="text-xs text-stone-500 font-medium mt-0.5">
                  Modifying this tier directly affects newly disbursed loans under this product code.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="text-stone-400 hover:text-stone-700 text-lg font-bold px-2 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              {/* Basic Fields */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="text-[11px] font-bold text-stone-700 uppercase block mb-1">Product Code</label>
                  <input
                    type="text"
                    value={formData.code}
                    onChange={e => setFormData({ ...formData, code: e.target.value.toUpperCase() })}
                    required
                    placeholder="e.g. VIGO_10K_17W"
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl text-xs font-mono font-bold text-stone-800 focus:outline-none focus:border-emerald-600"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="text-[11px] font-bold text-stone-700 uppercase block mb-1">Product Name</label>
                  <input
                    type="text"
                    value={formData.name}
                    onChange={e => setFormData({ ...formData, name: e.target.value })}
                    required
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl text-xs font-bold text-stone-800"
                  />
                </div>

                <div>
                  <label className="text-[11px] font-bold text-stone-700 uppercase block mb-1">Frequency</label>
                  <select
                    value={formData.frequency}
                    onChange={e => setFormData({ ...formData, frequency: e.target.value as any })}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl text-xs font-bold text-stone-800"
                  >
                    <option value="WEEKLY">WEEKLY</option>
                    <option value="MONTHLY">MONTHLY</option>
                  </select>
                </div>

                <div>
                  <label className="text-[11px] font-bold text-stone-700 uppercase block mb-1">Category</label>
                  <select
                    value={formData.category}
                    onChange={e => setFormData({ ...formData, category: e.target.value as any })}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl text-xs font-bold text-stone-800"
                  >
                    <option value="REGULAR">REGULAR</option>
                    <option value="SPECIAL">SPECIAL (Business)</option>
                  </select>
                </div>

                <div>
                  <label className="text-[11px] font-bold text-stone-700 uppercase block mb-1">Principal Amount (₹)</label>
                  <input
                    type="number"
                    value={numInputValue(formData.principal)}
                    placeholder="0"
                    onChange={e => setFormData({ ...formData, principal: parseNumInput(e, 'int', 0) })}
                    required
                    min={1}
                    step={1}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl text-xs font-bold text-stone-800"
                  />
                </div>

                <div>
                  <label className="text-[11px] font-bold text-stone-700 uppercase block mb-1">Doc / Processing Charges (₹)</label>
                  <input
                    type="number"
                    value={numInputValue(formData.docCharges)}
                    placeholder="0"
                    onChange={e => setFormData({ ...formData, docCharges: parseNumInput(e, 'int', 0) })}
                    min={0}
                    step={1}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl text-xs font-bold text-stone-800"
                  />
                </div>

                <div>
                  <label className="text-[11px] font-bold text-stone-700 uppercase block mb-1">Tier Status</label>
                  <select
                    value={formData.isActive ? 'ACTIVE' : 'INACTIVE'}
                    onChange={e => setFormData({ ...formData, isActive: e.target.value === 'ACTIVE' })}
                    className={`w-full px-3 py-2 border rounded-xl text-xs font-bold ${
                      formData.isActive
                        ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                        : 'bg-stone-100 border-stone-300 text-stone-700'
                    }`}
                  >
                    <option value="ACTIVE">Active (Shown in Loan Creation)</option>
                    <option value="INACTIVE">Inactive (Hidden in Loan Creation)</option>
                  </select>
                </div>
              </div>

              {/* Slabs Builder */}
              <div className="space-y-3 pt-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-black uppercase text-[#164b29] tracking-wider">
                    {isFormMonthly ? `Monthly Amortization Schedule (${calcTenure} Months)` : 'Graduated Amortization Slabs'}
                  </label>
                  <button
                    type="button"
                    onClick={handleAddSlab}
                    className="px-3 py-1 bg-amber-100 text-amber-900 border border-amber-300 hover:bg-amber-200 rounded-lg text-xs font-bold transition flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Slab</span>
                  </button>
                </div>

                <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                  {formData.slabs.map((slab, idx) => (
                    <div 
                      key={idx} 
                      className="grid grid-cols-2 sm:grid-cols-7 gap-2 p-2.5 bg-[#edf5ef] rounded-xl border border-[#cde0d3] items-center text-xs"
                    >
                      <div className="col-span-1">
                        <span className="text-[9px] font-bold uppercase text-stone-500 block">From {unitShort}</span>
                        <input
                          type="number"
                          min={1}
                          value={numInputValue(slab.fromWeek)}
                          placeholder="1"
                          onChange={e => handleSlabChange(idx, 'fromWeek', parseNumInput(e, 'int', 0))}
                          className="w-full px-2 py-1 bg-white border border-[#cde0d3] rounded text-xs font-bold text-stone-900"
                        />
                      </div>

                      <div className="col-span-1">
                        <span className="text-[9px] font-bold uppercase text-stone-500 block">To {unitShort}</span>
                        <input
                          type="number"
                          min={1}
                          value={numInputValue(slab.toWeek)}
                          placeholder="1"
                          onChange={e => handleSlabChange(idx, 'toWeek', parseNumInput(e, 'int', 0))}
                          className="w-full px-2 py-1 bg-white border border-[#cde0d3] rounded text-xs font-bold text-stone-900"
                        />
                      </div>

                      <div className="col-span-1">
                        <span className="text-[9px] font-bold uppercase text-stone-500 block">Principal</span>
                        <input
                          type="number"
                          min={0}
                          value={numInputValue(slab.principal)}
                          placeholder="0"
                          onChange={e => handleSlabChange(idx, 'principal', parseNumInput(e, 'float', 0))}
                          className="w-full px-2 py-1 bg-white border border-[#cde0d3] rounded text-xs font-bold text-stone-900"
                        />
                      </div>

                      <div className="col-span-1">
                        <span className="text-[9px] font-bold uppercase text-stone-500 block">Interest</span>
                        <input
                          type="number"
                          min={0}
                          value={numInputValue(slab.interest)}
                          placeholder="0"
                          onChange={e => handleSlabChange(idx, 'interest', parseNumInput(e, 'float', 0))}
                          className="w-full px-2 py-1 bg-white border border-[#cde0d3] rounded text-xs font-bold text-stone-900"
                        />
                      </div>

                      <div className="col-span-1">
                        <span className="text-[9px] font-bold uppercase text-stone-500 block">Savings</span>
                        <input
                          type="number"
                          min={0}
                          value={numInputValue(slab.savings)}
                          placeholder="0"
                          onChange={e => handleSlabChange(idx, 'savings', parseNumInput(e, 'float', 0))}
                          className="w-full px-2 py-1 bg-white border border-[#cde0d3] rounded text-xs font-bold text-stone-900"
                        />
                      </div>

                      <div className="col-span-1 text-right">
                        <span className="text-[9px] font-bold uppercase text-stone-500 block">Due / {unitShort}</span>
                        <span className="font-black text-stone-900 text-xs">₹{slab.total}</span>
                      </div>

                      <div className="col-span-1 text-right">
                        <button
                          type="button"
                          onClick={() => handleRemoveSlab(idx)}
                          className="p-1 text-rose-600 hover:text-rose-800 transition cursor-pointer"
                          title="Remove Slab"
                        >
                          ✕
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Validation and Summary Banner */}
                <div className={`p-3 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-3 ${
                  isPrincipalMatched
                    ? 'bg-emerald-50 border-emerald-300 text-emerald-950'
                    : 'bg-rose-50 border-rose-300 text-rose-950'
                }`}>
                  <div className="flex items-center gap-2">
                    {isPrincipalMatched ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    ) : (
                      <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                    )}
                    <span>
                      Tenure: <strong>{calcTenure} {unitPlural}</strong> &bull; Total Principal Sum:{' '}
                      <strong>₹{calcPrincipalSum.toLocaleString('en-IN')}</strong>{' '}
                      {isPrincipalMatched ? '✓ Matches' : `⚠️ Mismatch (Expected ₹${(formData.principal ?? 0).toLocaleString('en-IN')})`}
                    </span>
                  </div>

                  <div className="font-bold flex items-center gap-3">
                    <span>Int: ₹{calcInterestSum.toLocaleString('en-IN')}</span>
                    <span>Sav: ₹{calcSavingsSum.toLocaleString('en-IN')}</span>
                    <span className="font-black">Total Payable: ₹{calcPayableSum.toLocaleString('en-IN')}</span>
                  </div>
                </div>
              </div>

              {/* Form Buttons */}
              <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#cde0d3]">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-4 py-2 border border-[#cde0d3] hover:bg-stone-100 rounded-xl text-xs font-bold text-stone-700 transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={updateMutation.isPending || createMutation.isPending}
                  className="px-5 py-2 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white rounded-xl text-xs font-bold transition cursor-pointer shadow-md shadow-emerald-950/20"
                >
                  {updateMutation.isPending || createMutation.isPending ? 'Saving...' : 'Save Tier Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

