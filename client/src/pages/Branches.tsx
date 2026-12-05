import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Building2, Plus, Phone, MapPin, Wallet, BookOpen, Edit3, Trash2, X } from 'lucide-react';
import { api } from '../services/api';
import { useBranch } from '../context/BranchContext';
import { usePagePermission } from '../hooks/usePagePermission';

export const Branches: React.FC = () => {
  const { refreshBranches } = useBranch();
  const { canCreate, canEdit, canDelete } = usePagePermission('branches');
  const queryClient = useQueryClient();
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [formData, setFormData] = useState({
    code: '',
    name: '',
    address: '',
    phone: ''
  });

  // Edit Branch State (Admin Only - All Fields)
  const [editingBranch, setEditingBranch] = useState<any | null>(null);
  const [editBranchForm, setEditBranchForm] = useState<{
    code: string;
    name: string;
    address: string;
    phone: string;
    cashBalance: number | string;
    bankBalance: number | string;
    active: boolean;
  }>({
    code: '',
    name: '',
    address: '',
    phone: '',
    cashBalance: 0,
    bankBalance: 0,
    active: true
  });
  const [editBranchError, setEditBranchError] = useState('');

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['branchesList'],
    queryFn: () => api.getBranches()
  });

  const createBranchMutation = useMutation({
    mutationFn: (newB: any) => api.createBranch(newB),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['branchesList'] });
      queryClient.invalidateQueries({ queryKey: ['branches'] });
      refreshBranches();
      setIsModalOpen(false);
      setFormData({ code: '', name: '', address: '', phone: '' });
    },
    onError: (err: any) => {
      alert(err.message || 'Failed to create branch');
    }
  });

  const updateBranchMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: any }) => api.updateBranch(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['branchesList'] });
      queryClient.invalidateQueries({ queryKey: ['branches'] });
      refreshBranches();
      setEditingBranch(null);
      setEditBranchError('');
    },
    onError: (err: any) => {
      setEditBranchError(err.message || 'Failed to update branch');
    }
  });

  const deleteBranchMutation = useMutation({
    mutationFn: (id: string) => api.deleteBranch(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['branchesList'] });
      queryClient.invalidateQueries({ queryKey: ['branches'] });
      refreshBranches();
    },
    onError: (err: any) => {
      alert(err.message || 'Failed to delete branch');
    }
  });

  const handleOpenEditBranch = (b: any) => {
    setEditingBranch(b);
    setEditBranchForm({
      code: b.code || '',
      name: b.name || '',
      address: b.address || '',
      phone: b.phone || '',
      cashBalance: b.cashBalance ?? 0,
      bankBalance: b.bankBalance ?? 0,
      active: b.active !== false
    });
    setEditBranchError('');
  };

  const handleEditBranchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = editBranchForm.name.trim();
    const cleanCode = editBranchForm.code.trim().toUpperCase();
    if (!cleanName || !cleanCode) {
      setEditBranchError('Branch name and code are required');
      return;
    }
    const parsedCash = Number(editBranchForm.cashBalance);
    const parsedBank = Number(editBranchForm.bankBalance);
    updateBranchMutation.mutate({
      id: editingBranch._id,
      data: {
        ...editBranchForm,
        code: cleanCode,
        name: cleanName,
        address: editBranchForm.address.trim(),
        phone: editBranchForm.phone.trim(),
        cashBalance: Number.isFinite(parsedCash) ? parsedCash : 0,
        bankBalance: Number.isFinite(parsedBank) ? parsedBank : 0
      }
    });
  };

  const handleDeleteBranch = (b: any) => {
    if (window.confirm(`Are you sure you want to permanently delete branch "${b.name}" (${b.code})? This action cannot be undone.`)) {
      deleteBranchMutation.mutate(b._id);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCode = formData.code.trim().toUpperCase();
    const cleanName = formData.name.trim();
    if (!cleanCode || !cleanName) return;
    createBranchMutation.mutate({
      code: cleanCode,
      name: cleanName,
      address: formData.address.trim(),
      phone: formData.phone.trim()
    });
  };

  const branches = data?.branches || [];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-black text-stone-900 dark:text-stone-100 tracking-tight">Branch Management</h2>
          <p className="text-xs text-stone-500 dark:text-stone-400">
            Configure multi-branch locations, track separate physical vault cash reserves, and manage branch parameters
          </p>
        </div>
        {canCreate && (
          <button
            onClick={() => setIsModalOpen(true)}
            className="inline-flex items-center gap-2 px-3.5 py-2 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white rounded-xl text-xs font-bold shadow-md shadow-emerald-950/20 transition cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Add New Branch</span>
          </button>
        )}
      </div>

      {/* Branch Cards Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {isLoading ? (
          <div className="col-span-full py-12 text-center text-xs text-stone-400 dark:text-stone-500">Loading branches...</div>
        ) : isError ? (
          <div className="col-span-full py-10 px-4 text-center text-xs text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 rounded-2xl border border-rose-200 dark:border-rose-800/60">
            {(error as any)?.message || 'Failed to load branches'}
          </div>
        ) : branches.length > 0 ? (
          branches.map((b: any) => (
            <div
              key={b._id}
              className="bg-[#ffffff] dark:bg-[#112419] p-6 rounded-2xl border border-[#cde0d3] dark:border-[#244733] shadow-xs hover:shadow-md transition space-y-4"
            >
              <div className="flex items-start justify-between">
                <div>
                  <span className="font-mono text-xs font-bold px-2.5 py-1 rounded bg-[#edf5ef] dark:bg-[#173122] text-stone-700 dark:text-stone-300 border border-[#cde0d3] dark:border-[#244733]">
                    CODE: {b.code}
                  </span>
                  <h3 className="text-xl font-bold text-stone-900 dark:text-stone-100 mt-2">{b.name}</h3>
                </div>
                <span className={`text-[10px] font-bold px-2.5 py-1 rounded-full ${b.active ? 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800/60' : 'bg-rose-100 dark:bg-rose-950/70 text-rose-800 dark:text-rose-300 border border-rose-300 dark:border-rose-800/60'}`}>
                  {b.active ? 'ACTIVE' : 'INACTIVE'}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3 bg-[#f9fcfa] dark:bg-[#09150e] p-4 rounded-xl border border-[#cde0d3] dark:border-[#244733]">
                <div>
                  <div className="flex items-center gap-1.5 text-stone-500 dark:text-stone-400 text-[11px] mb-1 font-semibold uppercase">
                    <Wallet className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                    <span>Physical Vault Cash</span>
                  </div>
                  <p className="text-xl font-black text-stone-900 dark:text-stone-100">₹{(b.cashBalance ?? 0).toLocaleString('en-IN')}</p>
                </div>
                <div>
                  <div className="flex items-center gap-1.5 text-stone-500 dark:text-stone-400 text-[11px] mb-1 font-semibold uppercase">
                    <BookOpen className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                    <span>Current Bank A/C</span>
                  </div>
                  <p className="text-xl font-black text-stone-900 dark:text-stone-100">₹{(b.bankBalance ?? 0).toLocaleString('en-IN')}</p>
                </div>
              </div>

              <div className="space-y-1 text-xs text-stone-600 dark:text-stone-300 pt-1">
                <div className="flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 text-stone-400 dark:text-stone-500 shrink-0" />
                  <span>{b.address || 'Address not configured'}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <Phone className="w-3.5 h-3.5 text-stone-400 dark:text-stone-500 shrink-0" />
                  <span className="font-mono">{b.phone || 'Phone not configured'}</span>
                </div>
              </div>

              {(canEdit || canDelete) && (
                <div className="pt-3 border-t border-[#cde0d3] dark:border-[#244733] flex items-center justify-end gap-2">
                  {canEdit && (
                    <button
                      onClick={() => handleOpenEditBranch(b)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 bg-amber-50 dark:bg-amber-950/60 hover:bg-amber-100 dark:hover:bg-amber-900/60 text-amber-900 dark:text-amber-300 font-bold rounded-lg text-xs border border-amber-300 dark:border-amber-700/60 transition cursor-pointer"
                      title="Edit Branch (All Fields)"
                    >
                      <Edit3 className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                      <span>Edit Branch</span>
                    </button>
                  )}

                  {canDelete && (
                    <button
                      onClick={() => handleDeleteBranch(b)}
                      disabled={deleteBranchMutation.isPending}
                      className="inline-flex items-center gap-1 px-3 py-1.5 bg-rose-50 dark:bg-rose-950/60 hover:bg-rose-100 dark:hover:bg-rose-900/60 text-rose-700 dark:text-rose-300 font-bold rounded-lg text-xs border border-rose-300 dark:border-rose-700/60 transition cursor-pointer disabled:opacity-50"
                      title="Delete Branch (Admin Only)"
                    >
                      <Trash2 className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400" />
                      <span>Delete</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          ))
        ) : (
          <div className="col-span-full py-12 text-center text-xs text-stone-400 dark:text-stone-500">No branches configured</div>
        )}
      </div>

      {/* Add Branch Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 dark:bg-black/75 p-4 backdrop-blur-xs">
          <div className="bg-[#ffffff] dark:bg-[#112419] rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-[#cde0d3] dark:border-[#244733] max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#cde0d3] dark:border-[#244733] pb-3">
              <h3 className="text-lg font-bold text-stone-900 dark:text-stone-100 flex items-center gap-2">
                <Building2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                <span>Add New Branch Location</span>
              </h3>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="p-1 rounded-lg text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 hover:bg-[#edf5ef] dark:hover:bg-[#173122] transition cursor-pointer"
                aria-label="Close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-stone-700 dark:text-stone-300 mb-1">Branch Code *</label>
                  <input
                    type="text"
                    required
                    value={formData.code}
                    onChange={(e) => setFormData({ ...formData, code: e.target.value.toUpperCase() })}
                    placeholder="e.g. PL, MD"
                    className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] text-stone-900 dark:text-stone-100 placeholder:text-stone-400 dark:placeholder:text-stone-600 rounded-xl font-mono font-bold focus:outline-none focus:border-emerald-500 uppercase"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-stone-700 dark:text-stone-300 mb-1">Phone</label>
                  <input
                    type="text"
                    value={formData.phone}
                    onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                    placeholder="Branch phone"
                    className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] text-stone-900 dark:text-stone-100 placeholder:text-stone-400 dark:placeholder:text-stone-600 rounded-xl font-mono focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-stone-700 dark:text-stone-300 mb-1">Branch Name *</label>
                <input
                  type="text"
                  required
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  placeholder="e.g. Punjai Puliyampatti Branch"
                  className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] text-stone-900 dark:text-stone-100 placeholder:text-stone-400 dark:placeholder:text-stone-600 rounded-xl focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label className="block font-semibold text-stone-700 dark:text-stone-300 mb-1">Address</label>
                <textarea
                  rows={2}
                  value={formData.address}
                  onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                  placeholder="Location address..."
                  className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] text-stone-900 dark:text-stone-100 placeholder:text-stone-400 dark:placeholder:text-stone-600 rounded-xl focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#cde0d3] dark:border-[#244733]">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-4 py-2 border border-[#cde0d3] dark:border-[#244733] rounded-xl font-semibold text-stone-600 dark:text-stone-300 hover:bg-[#edf5ef] dark:hover:bg-[#173122] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={createBranchMutation.isPending}
                  className="px-4 py-2 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white rounded-xl font-bold shadow-md shadow-emerald-950/20 disabled:opacity-50 cursor-pointer"
                >
                  {createBranchMutation.isPending ? 'Creating...' : 'Create Branch'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Edit Branch Modal (Admin Only - All Fields) */}
      {editingBranch && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 dark:bg-black/75 p-4 backdrop-blur-xs">
          <div className="bg-[#ffffff] dark:bg-[#112419] rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-[#cde0d3] dark:border-[#244733] max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#cde0d3] dark:border-[#244733] pb-3">
              <div>
                <h3 className="text-base font-black text-stone-900 dark:text-stone-100 flex items-center gap-2">
                  <Edit3 className="w-5 h-5 text-amber-600 dark:text-amber-400" />
                  <span>Edit Branch: {editingBranch.name}</span>
                </h3>
                <p className="text-xs text-stone-500 dark:text-stone-400 font-medium mt-0.5">
                  Update branch code, name, vault cash reserve, bank balances, contact, and status.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingBranch(null)}
                className="p-1 rounded-lg text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 hover:bg-[#edf5ef] dark:hover:bg-[#173122] transition cursor-pointer"
                aria-label="Close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {editBranchError && (
              <p className="text-xs text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 p-2.5 rounded-xl font-medium">
                {editBranchError}
              </p>
            )}

            <form onSubmit={handleEditBranchSubmit} className="space-y-3.5 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-stone-700 dark:text-stone-300 mb-1">Branch Code *</label>
                  <input
                    type="text"
                    required
                    value={editBranchForm.code}
                    onChange={(e) => setEditBranchForm({ ...editBranchForm, code: e.target.value.toUpperCase() })}
                    className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] rounded-xl font-mono font-bold uppercase text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-500"
                  />
                </div>
                <div>
                  <label className="block font-bold text-stone-700 dark:text-stone-300 mb-1">Phone Number</label>
                  <input
                    type="text"
                    value={editBranchForm.phone}
                    onChange={(e) => setEditBranchForm({ ...editBranchForm, phone: e.target.value })}
                    className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] rounded-xl font-mono text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-stone-700 dark:text-stone-300 mb-1">Branch Name *</label>
                <input
                  type="text"
                  required
                  value={editBranchForm.name}
                  onChange={(e) => setEditBranchForm({ ...editBranchForm, name: e.target.value })}
                  className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] rounded-xl font-bold text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-stone-700 dark:text-stone-300 mb-1">Physical Vault Cash (₹)</label>
                  <input
                    type="number"
                    value={editBranchForm.cashBalance}
                    onChange={(e) => setEditBranchForm({ ...editBranchForm, cashBalance: e.target.value === '' ? '' : parseFloat(e.target.value) })}
                    onBlur={() => setEditBranchForm((prev) => ({ ...prev, cashBalance: Number.isFinite(Number(prev.cashBalance)) ? Number(prev.cashBalance) : 0 }))}
                    className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] rounded-xl font-mono font-bold text-emerald-800 dark:text-emerald-300 focus:outline-none focus:border-emerald-500"
                  />
                </div>
                <div>
                  <label className="block font-bold text-stone-700 dark:text-stone-300 mb-1">Current Bank Balance (₹)</label>
                  <input
                    type="number"
                    value={editBranchForm.bankBalance}
                    onChange={(e) => setEditBranchForm({ ...editBranchForm, bankBalance: e.target.value === '' ? '' : parseFloat(e.target.value) })}
                    onBlur={() => setEditBranchForm((prev) => ({ ...prev, bankBalance: Number.isFinite(Number(prev.bankBalance)) ? Number(prev.bankBalance) : 0 }))}
                    className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] rounded-xl font-mono font-bold text-sky-800 dark:text-sky-300 focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-stone-700 dark:text-stone-300 mb-1">Physical Address</label>
                <textarea
                  rows={2}
                  value={editBranchForm.address}
                  onChange={(e) => setEditBranchForm({ ...editBranchForm, address: e.target.value })}
                  placeholder="Location address..."
                  className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] rounded-xl font-medium text-stone-900 dark:text-stone-100 placeholder:text-stone-400 dark:placeholder:text-stone-600 focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label className="block font-bold text-stone-700 dark:text-stone-300 mb-1">Branch Operating Status</label>
                <select
                  value={editBranchForm.active ? 'ACTIVE' : 'INACTIVE'}
                  onChange={(e) => setEditBranchForm({ ...editBranchForm, active: e.target.value === 'ACTIVE' })}
                  className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] rounded-xl font-bold text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-500"
                >
                  <option value="ACTIVE" className="dark:bg-[#112419]">ACTIVE (Operational)</option>
                  <option value="INACTIVE" className="dark:bg-[#112419]">INACTIVE (Closed / Suspended)</option>
                </select>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#cde0d3] dark:border-[#244733]">
                <button
                  type="button"
                  onClick={() => setEditingBranch(null)}
                  className="px-4 py-2 border border-[#cde0d3] dark:border-[#244733] rounded-xl font-bold text-stone-600 dark:text-stone-300 hover:bg-[#edf5ef] dark:hover:bg-[#173122] transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={updateBranchMutation.isPending}
                  className="px-5 py-2 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white font-bold rounded-xl shadow-md shadow-emerald-950/20 transition cursor-pointer disabled:opacity-50"
                >
                  {updateBranchMutation.isPending ? 'Saving...' : 'Save Branch Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
