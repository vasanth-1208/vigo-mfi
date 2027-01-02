import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Building2,
  Plus,
  Phone,
  MapPin,
  Wallet,
  BookOpen,
  Edit3,
  Trash2,
  X,
  Database,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Eye,
  EyeOff,
  Download
} from 'lucide-react';
import { api } from '../services/api';
import { useAuth, useBranch } from '../context/appContexts';
import { usePagePermission } from '../hooks/usePagePermission';
import { sanitizePhoneInput, validateOptionalPhone10, validateBranchCode } from '../utils/phoneValidation';
import { BranchCardConfig, EMPTY_COLLECTION_CARD_CONFIG, mergeCardConfig } from '../utils/collectionCardConfig';
import { uiConfirm, uiAlert } from '../utils/uiConfirm';
import { numInputValue, parseNumInput } from '../utils/numberInput';
import { DbBackupModal, DbBackupTarget } from '../components/DbBackupModal';
import { DbBackupStatusPill } from '../components/DbBackupStatusPill';
import { BranchMessageTemplateEditor } from '../components/BranchMessageTemplateEditor';
import { BranchMessageTemplates } from '../types';
import { createEmptyBranchMessageTemplates, mergeBranchMessageTemplates } from '../utils/customerMessaging';

export const Branches: React.FC = () => {
  const { user } = useAuth();
  const isMainAdmin = user?.role === 'MAIN_ADMIN';
  const { branches: allBranches, refreshBranches } = useBranch();
  const { canCreate, canEdit, canDelete } = usePagePermission('branches');
  const queryClient = useQueryClient();
  const [backupTarget, setBackupTarget] = useState<DbBackupTarget | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [showCreateUri, setShowCreateUri] = useState(false);
  const [createDbTest, setCreateDbTest] = useState<{ testing: boolean; ok?: boolean; message?: string } | null>(null);
  const [formData, setFormData] = useState({
    code: '',
    name: '',
    address: '',
    phone: '',
    dbMode: 'PRIMARY' as 'PRIMARY' | 'DEDICATED',
    mongoUri: '',
    currentAccounts: [{ label: 'Primary CA', accountNumber: '', balance: 0 }] as Array<{ label: string; accountNumber: string; balance: number }>
  });

  // Edit Branch State (Admin Only - All Fields)
  const [editingBranch, setEditingBranch] = useState<any | null>(null);
  const [showEditUri, setShowEditUri] = useState(false);
  const [editDbTest, setEditDbTest] = useState<{ testing: boolean; ok?: boolean; message?: string } | null>(null);
  const [editBranchForm, setEditBranchForm] = useState<{
    code: string;
    name: string;
    address: string;
    phone: string;
    currentAccounts: Array<{ _id?: string; label: string; accountNumber: string; balance: number }>;
    cashBalance: number | string;
    bankBalance: number | string;
    active: boolean;
    dbMode: 'PRIMARY' | 'DEDICATED';
    mongoUri: string;
    cardConfig: BranchCardConfig;
    messageTemplates: BranchMessageTemplates;
  }>({
    code: '',
    name: '',
    address: '',
    phone: '',
    currentAccounts: [],
    cashBalance: 0,
    bankBalance: 0,
    active: true,
    dbMode: 'PRIMARY',
    mongoUri: '',
    cardConfig: { ...EMPTY_COLLECTION_CARD_CONFIG },
    messageTemplates: createEmptyBranchMessageTemplates()
  });
  const [applyTemplatesToAllBranches, setApplyTemplatesToAllBranches] = useState(false);
  const [editBranchError, setEditBranchError] = useState('');

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['branchesList'],
    queryFn: () => api.getBranches()
  });

  const createBranchMutation = useMutation({
    mutationFn: (newB: any) => api.createBranch(newB),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['branchesList'] });
      queryClient.invalidateQueries({ queryKey: ['dashboardMetrics'] });
      refreshBranches();
      setIsModalOpen(false);
      setCreateDbTest(null);
      setShowCreateUri(false);
      setFormData({
        code: '',
        name: '',
        address: '',
        phone: '',
        dbMode: 'PRIMARY',
        mongoUri: '',
        currentAccounts: [{ label: 'Primary CA', accountNumber: '', balance: 0 }]
      });
    },
    onError: (err: any) => {
      uiAlert(err.message || 'Failed to create branch');
    }
  });

  const updateBranchMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: any }) => api.updateBranch(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['branchesList'] });
      queryClient.invalidateQueries({ queryKey: ['dailyLedger'] });
      queryClient.invalidateQueries({ queryKey: ['denominations'] });
      queryClient.invalidateQueries({ queryKey: ['dashboardMetrics'] });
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
      queryClient.invalidateQueries({ queryKey: ['dashboardMetrics'] });
      refreshBranches();
    },
    onError: (err: any) => {
      uiAlert(err.message || 'Failed to delete branch');
    }
  });

  const handleTestMongoUri = async (mode: 'create' | 'edit') => {
    const uri = (mode === 'create' ? formData.mongoUri : editBranchForm.mongoUri).trim();
    const excludeId = mode === 'edit' ? editingBranch?._id : undefined;
    if (!uri) {
      const msg = { testing: false, ok: false, message: 'Enter a MongoDB URI first.' };
      if (mode === 'create') setCreateDbTest(msg);
      else setEditDbTest(msg);
      return;
    }
    if (mode === 'create') setCreateDbTest({ testing: true });
    else setEditDbTest({ testing: true });
    try {
      const res: any = await api.testBranchConnection(uri, excludeId);
      const status = {
        testing: false,
        ok: Boolean(res?.ok),
        message: res?.ok
          ? `Connected (${res.latencyMs}ms) • ${res.maskedHost}`
          : res?.message || 'Connection test failed'
      };
      if (mode === 'create') setCreateDbTest(status);
      else setEditDbTest(status);
    } catch (err: any) {
      const status = {
        testing: false,
        ok: false,
        message: err?.message || 'Connection test failed'
      };
      if (mode === 'create') setCreateDbTest(status);
      else setEditDbTest(status);
    }
  };

  const handleOpenEditBranch = (b: any) => {
    setEditingBranch(b);
    setEditDbTest(null);
    setShowEditUri(false);
    const existingCAs = Array.isArray(b.currentAccounts) && b.currentAccounts.length > 0
      ? b.currentAccounts.map((ca: any) => ({
          _id: ca._id,
          label: ca.label || '',
          accountNumber: ca.accountNumber || '',
          balance: Number(ca.balance || 0)
        }))
      : (b.currentAccountNumber
          ? [{ label: 'Primary CA', accountNumber: b.currentAccountNumber, balance: Number(b.bankBalance || 0) }]
          : [{ label: 'Primary CA', accountNumber: '', balance: 0 }]);
    setEditBranchForm({
      code: b.code || '',
      name: b.name || '',
      address: b.address || '',
      phone: b.phone || '',
      currentAccounts: existingCAs,
      cashBalance: b.cashBalance ?? 0,
      bankBalance: b.bankBalance ?? 0,
      active: b.active !== false,
      dbMode: b.dbMode === 'DEDICATED' ? 'DEDICATED' : 'PRIMARY',
      mongoUri: '',
      cardConfig: mergeCardConfig(b.cardConfig, b),
      messageTemplates: mergeBranchMessageTemplates(b.messageTemplates)
    });
    setApplyTemplatesToAllBranches(false);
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
    const codeErr = validateBranchCode(cleanCode);
    if (codeErr) {
      setEditBranchError(codeErr);
      return;
    }
    const brPhErr = validateOptionalPhone10(editBranchForm.phone, 'Branch Phone Number', editingBranch?.phone || '');
    if (brPhErr) {
      setEditBranchError(brPhErr);
      return;
    }
    const cardPhErr = validateOptionalPhone10(editBranchForm.cardConfig?.phone, 'Card Phone Number', editingBranch?.cardConfig?.phone || '');
    if (cardPhErr) {
      setEditBranchError(cardPhErr);
      return;
    }
    for (let i = 0; i < editBranchForm.currentAccounts.length; i++) {
      const ca = editBranchForm.currentAccounts[i];
      const acc = (ca.accountNumber || '').trim();
      const lbl = (ca.label || '').trim();
      const bal = Number(ca.balance ?? 0);
      if (!Number.isFinite(bal) || bal < 0) {
        setEditBranchError(`Current Account #${i + 1} balance cannot be negative.`);
        return;
      }
      const isAutoLbl = !lbl || lbl === 'Primary CA' || lbl === 'CA' || /^CA #\d+$/i.test(lbl);
      if (!acc && (bal > 0 || !isAutoLbl)) {
        setEditBranchError(`Please enter an Account Number for "${lbl || `CA #${i + 1}`}" or remove that row.`);
        return;
      }
    }
    const parsedCash = Number(editBranchForm.cashBalance);
    const parsedBank = Number(editBranchForm.bankBalance);
    if (Number.isFinite(parsedCash) && parsedCash < 0) {
      setEditBranchError('Cash Balance cannot be negative.');
      return;
    }
    if (Number.isFinite(parsedBank) && parsedBank < 0) {
      setEditBranchError('Bank Balance cannot be negative.');
      return;
    }
    const existingMode = editingBranch?.dbMode === 'DEDICATED' ? 'DEDICATED' : 'PRIMARY';
    const nextDbMode = isMainAdmin ? editBranchForm.dbMode : existingMode;
    const trimmedUri = editBranchForm.mongoUri.trim();
    if (isMainAdmin && nextDbMode === 'DEDICATED' && existingMode !== 'DEDICATED' && !trimmedUri) {
      setEditBranchError('MongoDB URI is required when enabling Dedicated Database mode.');
      return;
    }
    const cleanedCAs = editBranchForm.currentAccounts
      .map((ca) => ({
        ...(ca._id ? { _id: ca._id } : {}),
        label: (ca.label || '').trim() || 'CA',
        accountNumber: (ca.accountNumber || '').trim(),
        balance: Number(ca.balance || 0)
      }))
      .filter((ca) => ca.accountNumber.length > 0);
    const fallbackBank = Number.isFinite(parsedBank) ? parsedBank : 0;
    const dbPayload =
      isMainAdmin && (nextDbMode !== existingMode || trimmedUri.length > 0)
        ? {
            dbMode: nextDbMode,
            ...(trimmedUri.length > 0 ? { mongoUri: trimmedUri } : {})
          }
        : {};
    const { dbMode: _omitMode, mongoUri: _omitUri, ...restEditForm } = editBranchForm;
    updateBranchMutation.mutate({
      id: editingBranch._id,
      data: {
        ...restEditForm,
        ...dbPayload,
        ...(isMainAdmin ? { applyMessageTemplatesToAllBranches: applyTemplatesToAllBranches } : {}),
        code: cleanCode,
        name: cleanName,
        address: editBranchForm.address.trim(),
        phone: editBranchForm.phone.trim(),
        currentAccounts: cleanedCAs,
        currentAccountNumber: cleanedCAs[0]?.accountNumber || '',
        cashBalance: Number.isFinite(parsedCash) ? parsedCash : 0,
        bankBalance: cleanedCAs.length > 0
          ? cleanedCAs.reduce((s, c) => s + (Number(c.balance) || 0), 0)
          : fallbackBank
      }
    });
  };

  const handleDeleteBranch = async (b: any) => {
    const ok = await uiConfirm({
      title: 'Delete Branch',
      subtitle: `${b.name} (${b.code})`,
      message: `Are you sure you want to permanently delete branch "${b.name}" (${b.code})?`,
      details: 'This action cannot be undone.',
      tone: 'danger',
      confirmLabel: 'Yes, Delete Branch'
    });
    if (ok) {
      deleteBranchMutation.mutate(b._id);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCode = formData.code.trim().toUpperCase();
    const cleanName = formData.name.trim();
    if (!cleanCode || !cleanName) {
      uiAlert('Branch code and name are required.');
      return;
    }
    const codeErr = validateBranchCode(cleanCode);
    if (codeErr) {
      uiAlert(codeErr);
      return;
    }
    const brPhErr = validateOptionalPhone10(formData.phone, 'Branch Phone');
    if (brPhErr) {
      uiAlert(brPhErr);
      return;
    }
    for (let i = 0; i < formData.currentAccounts.length; i++) {
      const ca = formData.currentAccounts[i];
      const acc = (ca.accountNumber || '').trim();
      const lbl = (ca.label || '').trim();
      const bal = Number(ca.balance ?? 0);
      if (!Number.isFinite(bal) || bal < 0) {
        uiAlert(`Current Account #${i + 1} balance cannot be negative.`);
        return;
      }
      const isAutoLbl = !lbl || lbl === 'Primary CA' || lbl === 'CA' || /^CA #\d+$/i.test(lbl);
      if (!acc && (bal > 0 || !isAutoLbl)) {
        uiAlert(`Please enter an Account Number for "${lbl || `CA #${i + 1}`}" or remove that row.`);
        return;
      }
    }
    if (isMainAdmin && formData.dbMode === 'DEDICATED' && !formData.mongoUri.trim()) {
      uiAlert('Please enter a MongoDB URI for Dedicated Database mode.');
      return;
    }
    const cleanedCAs = formData.currentAccounts
      .map((ca) => ({
        label: (ca.label || '').trim() || 'CA',
        accountNumber: (ca.accountNumber || '').trim(),
        balance: Number(ca.balance || 0)
      }))
      .filter((ca) => ca.accountNumber.length > 0);
    createBranchMutation.mutate({
      code: cleanCode,
      name: cleanName,
      address: formData.address.trim(),
      phone: formData.phone.trim(),
      currentAccounts: cleanedCAs,
      currentAccountNumber: cleanedCAs[0]?.accountNumber || '',
      ...(isMainAdmin
        ? {
            dbMode: formData.dbMode,
            ...(formData.dbMode === 'DEDICATED' ? { mongoUri: formData.mongoUri.trim() } : {})
          }
        : {})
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
        {canCreate || isMainAdmin ? (
          <div className="flex flex-wrap items-center gap-2">
            {isMainAdmin && (
              <>
                <DbBackupStatusPill onClick={() => setBackupTarget({ scope: 'ALL' })} />
                <button
                  type="button"
                  onClick={() => setBackupTarget({ scope: 'ALL' })}
                  className="inline-flex items-center gap-2 px-3.5 py-2 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white rounded-xl text-xs font-bold shadow-md shadow-emerald-950/20 transition cursor-pointer"
                  title="Download complete multi-branch database backup (.zip)"
                >
                  <Database className="w-4 h-4" />
                  <span>Full DB Backup</span>
                </button>
              </>
            )}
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
        ) : null}
      </div>

      {/* Branch Cards Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {isLoading ? (
          [0, 1].map((idx) => (
            <div key={idx} className="glass-skeleton p-6 rounded-2xl space-y-4">
              <div className="flex items-start justify-between">
                <div className="space-y-2">
                  <div className="h-5 w-20 bg-stone-300 dark:bg-stone-700 rounded" />
                  <div className="h-6 w-44 bg-stone-300 dark:bg-stone-700 rounded-md" />
                </div>
                <div className="h-5 w-16 bg-emerald-500/20 rounded-full" />
              </div>
              <div className="grid grid-cols-2 gap-3 bg-white/50 dark:bg-black/20 p-4 rounded-xl border border-[#cde0d3]/50 dark:border-[#244733]/50">
                <div className="space-y-1.5">
                  <div className="h-3 w-28 max-w-full bg-stone-200 dark:bg-stone-800 rounded" />
                  <div className="h-6 w-24 max-w-full bg-stone-300 dark:bg-stone-700 rounded-md" />
                </div>
                <div className="space-y-1.5">
                  <div className="h-3 w-28 max-w-full bg-stone-200 dark:bg-stone-800 rounded" />
                  <div className="h-6 w-24 max-w-full bg-stone-300 dark:bg-stone-700 rounded-md" />
                </div>
              </div>
              <div className="space-y-1.5 pt-1">
                <div className="h-3.5 w-48 max-w-full bg-stone-200 dark:bg-stone-800 rounded" />
                <div className="h-3.5 w-32 max-w-full bg-stone-200 dark:bg-stone-800 rounded" />
              </div>
              {(canEdit || canDelete) && (
                <div className="pt-3 border-t border-[#cde0d3]/50 dark:border-[#244733]/50 flex items-center justify-end gap-2">
                  <div className="h-7 w-24 bg-emerald-500/20 rounded-lg" />
                  <div className="h-7 w-16 bg-rose-500/15 rounded-lg" />
                </div>
              )}
            </div>
          ))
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
                    <span>
                      Current Bank A/C
                      {(() => {
                        const cas = Array.isArray(b.currentAccounts) && b.currentAccounts.length > 0
                          ? b.currentAccounts
                          : (b.currentAccountNumber ? [{ label: 'CA', accountNumber: b.currentAccountNumber }] : []);
                        return cas.length === 1 ? ` (****${String(cas[0].accountNumber).slice(-4)})` : cas.length > 1 ? ` (${cas.length} A/Cs)` : '';
                      })()}
                    </span>
                  </div>
                  <p className="text-xl font-black text-stone-900 dark:text-stone-100">
                    ₹{(Array.isArray(b.currentAccounts) && b.currentAccounts.length > 0
                      ? Math.max(b.bankBalance ?? 0, b.currentAccounts.reduce((s: number, c: any) => s + (Number(c.balance) || 0), 0))
                      : (b.bankBalance ?? 0)
                    ).toLocaleString('en-IN')}
                  </p>
                  {((Array.isArray(b.currentAccounts) && b.currentAccounts.length > 0) || b.currentAccountNumber) && (
                    <div className="flex flex-wrap gap-1 mt-1.5">
                      {(Array.isArray(b.currentAccounts) && b.currentAccounts.length > 0
                        ? b.currentAccounts
                        : [{ label: 'Primary CA', accountNumber: b.currentAccountNumber, balance: b.bankBalance || 0 }]
                      ).map((ca: any, idx: number) => (
                        <span
                          key={ca._id || idx}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-sky-50 dark:bg-sky-900/30 text-sky-800 dark:text-sky-200 border border-sky-200 dark:border-sky-800 font-mono text-[10px] font-bold"
                          title={`${ca.label || 'CA'}: ${ca.accountNumber}`}
                        >
                          <span>{ca.label ? `${ca.label} ` : ''}****{String(ca.accountNumber || '').slice(-4)}</span>
                          {Number(ca.balance || 0) > 0 && (
                            <span className="text-sky-950 dark:text-sky-100 font-black">• ₹{Number(ca.balance).toLocaleString('en-IN')}</span>
                          )}
                        </span>
                      ))}
                    </div>
                  )}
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

              {(canEdit || canDelete || isMainAdmin) && (
                <div className="pt-3 border-t border-[#cde0d3] dark:border-[#244733] flex flex-wrap items-center justify-end gap-2">
                  {isMainAdmin && (
                    <button
                      type="button"
                      onClick={() =>
                        setBackupTarget({
                          scope: 'BRANCH',
                          branchId: b._id,
                          branchName: b.name,
                          branchCode: b.code
                        })
                      }
                      className="inline-flex items-center gap-1 px-3 py-1.5 bg-sky-50 dark:bg-sky-950/60 hover:bg-sky-100 dark:hover:bg-sky-900/60 text-sky-900 dark:text-sky-200 font-bold rounded-lg text-xs border border-sky-300 dark:border-sky-700/60 transition cursor-pointer"
                      title={`Download isolated ZIP backup for ${b.name} (${b.code})`}
                    >
                      <Download className="w-3.5 h-3.5 text-sky-700 dark:text-sky-400" />
                      <span>Backup Branch</span>
                    </button>
                  )}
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
                      <span>{deleteBranchMutation.isPending ? 'Deleting...' : 'Delete'}</span>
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
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 dark:bg-black/75 p-4">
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
                    type="tel"
                    inputMode="numeric"
                    maxLength={10}
                    pattern="[0-9]{10}"
                    value={formData.phone}
                    onChange={(e) => setFormData({ ...formData, phone: sanitizePhoneInput(e.target.value) })}
                    placeholder="10-digit branch phone"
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

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="block font-semibold text-stone-700 dark:text-stone-300">Current Accounts (CA)</label>
                  <button
                    type="button"
                    onClick={() =>
                      setFormData({
                        ...formData,
                        currentAccounts: [...formData.currentAccounts, { label: `CA #${formData.currentAccounts.length + 1}`, accountNumber: '', balance: 0 }]
                      })
                    }
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-sky-700 dark:text-sky-400 hover:text-sky-900 dark:hover:text-sky-300 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" /> Add Another A/C
                  </button>
                </div>
                <div className="space-y-2 max-h-40 overflow-y-auto pr-1">
                  {formData.currentAccounts.map((ca, idx) => (
                    <div key={idx} className="grid grid-cols-12 gap-1.5 items-center">
                      <input
                        type="text"
                        value={ca.label}
                        onChange={(e) => {
                          const next = [...formData.currentAccounts];
                          next[idx] = { ...next[idx], label: e.target.value };
                          setFormData({ ...formData, currentAccounts: next });
                        }}
                        placeholder="Bank / Label"
                        className="col-span-4 px-2 py-1.5 bg-stone-50 dark:bg-stone-800 border border-stone-200 dark:border-stone-700 rounded-lg text-xs text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-500"
                      />
                      <input
                        type="text"
                        value={ca.accountNumber}
                        onChange={(e) => {
                          const next = [...formData.currentAccounts];
                          next[idx] = { ...next[idx], accountNumber: e.target.value };
                          setFormData({ ...formData, currentAccounts: next });
                        }}
                        placeholder="Account Number"
                        className="col-span-5 px-2 py-1.5 bg-stone-50 dark:bg-stone-800 border border-stone-200 dark:border-stone-700 rounded-lg font-mono text-xs text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-500"
                      />
                      <input
                        type="number"
                        value={ca.balance || ''}
                        onChange={(e) => {
                          const next = [...formData.currentAccounts];
                          next[idx] = { ...next[idx], balance: parseFloat(e.target.value) || 0 };
                          setFormData({ ...formData, currentAccounts: next });
                        }}
                        placeholder="Bal ₹"
                        className="col-span-2 px-2 py-1.5 bg-stone-50 dark:bg-stone-800 border border-stone-200 dark:border-stone-700 rounded-lg font-mono text-xs text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-500"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const next = formData.currentAccounts.filter((_, i) => i !== idx);
                          setFormData({ ...formData, currentAccounts: next });
                        }}
                        className="col-span-1 p-1 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 rounded cursor-pointer"
                        title="Remove"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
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

              {isMainAdmin && (
                <div className="p-3 rounded-xl bg-emerald-50/60 dark:bg-emerald-950/30 border border-[#cde0d3] dark:border-[#244733] space-y-2.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-black text-emerald-900 dark:text-emerald-200 uppercase tracking-wide">
                    <Database className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                    <span>Database Storage (Main Admin)</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setFormData({ ...formData, dbMode: 'PRIMARY' });
                        setCreateDbTest(null);
                      }}
                      className={`px-2.5 py-2 rounded-lg text-[11px] font-bold border text-left transition cursor-pointer ${
                        formData.dbMode === 'PRIMARY'
                          ? 'bg-emerald-700 text-white border-emerald-800 shadow-xs'
                          : 'bg-white dark:bg-[#09150e] text-stone-700 dark:text-stone-300 border-[#cde0d3] dark:border-[#244733] hover:bg-[#edf5ef] dark:hover:bg-[#173122]'
                      }`}
                    >
                      <div>Shared Primary DB</div>
                      <div className="text-[10px] font-normal opacity-80">Scoped by Branch ID</div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setFormData({ ...formData, dbMode: 'DEDICATED' })}
                      className={`px-2.5 py-2 rounded-lg text-[11px] font-bold border text-left transition cursor-pointer ${
                        formData.dbMode === 'DEDICATED'
                          ? 'bg-emerald-700 text-white border-emerald-800 shadow-xs'
                          : 'bg-white dark:bg-[#09150e] text-stone-700 dark:text-stone-300 border-[#cde0d3] dark:border-[#244733] hover:bg-[#edf5ef] dark:hover:bg-[#173122]'
                      }`}
                    >
                      <div>Dedicated MongoDB</div>
                      <div className="text-[10px] font-normal opacity-80">Own cluster / DB URI</div>
                    </button>
                  </div>

                  {formData.dbMode === 'DEDICATED' && (
                    <div className="space-y-2 pt-1">
                      <label className="block text-[11px] font-bold text-stone-700 dark:text-stone-300">
                        MongoDB Connection URI *
                      </label>
                      <div className="relative">
                        <input
                          type={showCreateUri ? 'text' : 'password'}
                          value={formData.mongoUri}
                          onChange={(e) => {
                            setFormData({ ...formData, mongoUri: e.target.value });
                            setCreateDbTest(null);
                          }}
                          placeholder="mongodb+srv://user:pass@cluster.mongodb.net/branch_db"
                          className="w-full pl-3 pr-9 py-2 bg-white dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] rounded-lg font-mono text-[11px] text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-500"
                        />
                        <button
                          type="button"
                          onClick={() => setShowCreateUri(!showCreateUri)}
                          className="absolute right-2.5 top-2 text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 cursor-pointer"
                          title={showCreateUri ? 'Hide URI' : 'Show URI'}
                        >
                          {showCreateUri ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => handleTestMongoUri('create')}
                          disabled={createDbTest?.testing}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white dark:bg-[#09150e] hover:bg-emerald-100 dark:hover:bg-[#173122] text-emerald-900 dark:text-emerald-200 border border-emerald-300 dark:border-[#244733] rounded-lg text-[11px] font-bold cursor-pointer disabled:opacity-50"
                        >
                          {createDbTest?.testing ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Database className="w-3.5 h-3.5" />
                          )}
                          <span>{createDbTest?.testing ? 'Testing...' : 'Test Connection'}</span>
                        </button>
                        <span className="text-[10px] text-stone-500 dark:text-stone-400">AES-256 encrypted at rest</span>
                      </div>
                      {createDbTest && !createDbTest.testing && (
                        <div
                          className={`flex items-start gap-1.5 p-2 rounded-lg text-[11px] font-semibold border ${
                            createDbTest.ok
                              ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800'
                              : 'bg-rose-50 dark:bg-rose-950/60 text-rose-800 dark:text-rose-200 border-rose-200 dark:border-rose-800'
                          }`}
                        >
                          {createDbTest.ok ? (
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          ) : (
                            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          )}
                          <span>{createDbTest.message}</span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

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
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 dark:bg-black/75 p-4">
          <div className="bg-[#ffffff] dark:bg-[#112419] rounded-2xl max-w-2xl w-full p-6 space-y-4 shadow-2xl border border-[#cde0d3] dark:border-[#244733] max-h-[90vh] overflow-y-auto">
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
                    type="tel"
                    inputMode="numeric"
                    maxLength={10}
                    pattern="[0-9]{10}"
                    value={editBranchForm.phone}
                    onChange={(e) => setEditBranchForm({ ...editBranchForm, phone: sanitizePhoneInput(e.target.value) })}
                    placeholder="10-digit number"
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
                    value={numInputValue(editBranchForm.cashBalance)}
                    placeholder="0"
                    onChange={(e) => setEditBranchForm({ ...editBranchForm, cashBalance: e.target.value === '' ? '' : parseNumInput(e, 'float', 0) })}
                    onBlur={() => setEditBranchForm((prev) => ({ ...prev, cashBalance: Number.isFinite(Number(prev.cashBalance)) ? Number(prev.cashBalance) : 0 }))}
                    className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] rounded-xl font-mono font-bold text-emerald-800 dark:text-emerald-300 focus:outline-none focus:border-emerald-500"
                  />
                </div>
                <div>
                  <label className="block font-bold text-stone-700 dark:text-stone-300 mb-1">Current Bank Balance (₹)</label>
                  <input
                    type="number"
                    value={numInputValue(editBranchForm.bankBalance)}
                    placeholder="0"
                    onChange={(e) => setEditBranchForm({ ...editBranchForm, bankBalance: e.target.value === '' ? '' : parseNumInput(e, 'float', 0) })}
                    onBlur={() => setEditBranchForm((prev) => ({ ...prev, bankBalance: Number.isFinite(Number(prev.bankBalance)) ? Number(prev.bankBalance) : 0 }))}
                    className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] rounded-xl font-mono font-bold text-sky-800 dark:text-sky-300 focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="block font-bold text-stone-700 dark:text-stone-300">Current Accounts (CA)</label>
                  <button
                    type="button"
                    onClick={() =>
                      setEditBranchForm({
                        ...editBranchForm,
                        currentAccounts: [
                          ...editBranchForm.currentAccounts,
                          { label: `CA #${editBranchForm.currentAccounts.length + 1}`, accountNumber: '', balance: 0 }
                        ]
                      })
                    }
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-sky-700 dark:text-sky-400 hover:text-sky-900 dark:hover:text-sky-300 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" /> Add Another CA
                  </button>
                </div>
                <div className="space-y-2 max-h-44 overflow-y-auto pr-1">
                  {editBranchForm.currentAccounts.map((ca, idx) => (
                    <div key={ca._id || idx} className="grid grid-cols-12 gap-1.5 items-center">
                      <input
                        type="text"
                        value={ca.label}
                        onChange={(e) => {
                          const next = [...editBranchForm.currentAccounts];
                          next[idx] = { ...next[idx], label: e.target.value };
                          setEditBranchForm({ ...editBranchForm, currentAccounts: next });
                        }}
                        placeholder="Bank / Label"
                        className="col-span-4 px-2 py-1.5 bg-stone-50 dark:bg-stone-800 border border-stone-200 dark:border-stone-700 rounded-lg font-semibold text-xs text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-600"
                      />
                      <input
                        type="text"
                        value={ca.accountNumber}
                        onChange={(e) => {
                          const next = [...editBranchForm.currentAccounts];
                          next[idx] = { ...next[idx], accountNumber: e.target.value };
                          setEditBranchForm({ ...editBranchForm, currentAccounts: next });
                        }}
                        placeholder="Account Number"
                        className="col-span-4 px-2 py-1.5 bg-stone-50 dark:bg-stone-800 border border-stone-200 dark:border-stone-700 rounded-lg font-mono font-bold text-xs text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-600"
                      />
                      <input
                        type="number"
                        value={ca.balance || ''}
                        onChange={(e) => {
                          const next = [...editBranchForm.currentAccounts];
                          next[idx] = { ...next[idx], balance: parseFloat(e.target.value) || 0 };
                          const nextTotal = next.reduce((s, c) => s + (Number(c.balance) || 0), 0);
                          setEditBranchForm({ ...editBranchForm, currentAccounts: next, bankBalance: nextTotal });
                        }}
                        placeholder="Bal ₹"
                        className="col-span-3 px-2 py-1.5 bg-stone-50 dark:bg-stone-800 border border-stone-200 dark:border-stone-700 rounded-lg font-mono font-bold text-xs text-sky-800 dark:text-sky-300 focus:outline-none focus:border-emerald-600"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const next = editBranchForm.currentAccounts.filter((_, i) => i !== idx);
                          const nextTotal = next.reduce((s, c) => s + (Number(c.balance) || 0), 0);
                          setEditBranchForm({
                            ...editBranchForm,
                            currentAccounts: next,
                            bankBalance: next.length > 0 ? nextTotal : editBranchForm.bankBalance
                          });
                        }}
                        className="col-span-1 p-1 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 rounded cursor-pointer"
                        title="Remove CA"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                  {editBranchForm.currentAccounts.length === 0 && (
                    <p className="text-[11px] text-stone-400 italic">No current accounts added yet.</p>
                  )}
                  <p className="text-[10px] text-blue-700 font-medium pt-0.5">
                    Updating CA balance here automatically syncs to Today&apos;s Vault Denomination CA tally.
                  </p>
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

              {isMainAdmin && (
                <div className="p-3 rounded-xl bg-emerald-50/60 dark:bg-emerald-950/30 border border-[#cde0d3] dark:border-[#244733] space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-[11px] font-black text-emerald-900 dark:text-emerald-200 uppercase tracking-wide">
                      <Database className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                      <span>Database Storage (Main Admin)</span>
                    </div>
                    {editingBranch?.dbHostMasked && (
                      <span className="font-mono text-[10px] font-bold text-emerald-800 dark:text-emerald-300 truncate max-w-[165px]" title={editingBranch.dbHostMasked}>
                        {editingBranch.dbHostMasked}
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setEditBranchForm({ ...editBranchForm, dbMode: 'PRIMARY' });
                        setEditDbTest(null);
                      }}
                      className={`px-2.5 py-2 rounded-lg text-[11px] font-bold border text-left transition cursor-pointer ${
                        editBranchForm.dbMode === 'PRIMARY'
                          ? 'bg-emerald-700 text-white border-emerald-800 shadow-xs'
                          : 'bg-white dark:bg-[#09150e] text-stone-700 dark:text-stone-300 border-[#cde0d3] dark:border-[#244733] hover:bg-[#edf5ef] dark:hover:bg-[#173122]'
                      }`}
                    >
                      <div>Shared Primary DB</div>
                      <div className="text-[10px] font-normal opacity-80">Scoped by Branch ID</div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditBranchForm({ ...editBranchForm, dbMode: 'DEDICATED' })}
                      className={`px-2.5 py-2 rounded-lg text-[11px] font-bold border text-left transition cursor-pointer ${
                        editBranchForm.dbMode === 'DEDICATED'
                          ? 'bg-emerald-700 text-white border-emerald-800 shadow-xs'
                          : 'bg-white dark:bg-[#09150e] text-stone-700 dark:text-stone-300 border-[#cde0d3] dark:border-[#244733] hover:bg-[#edf5ef] dark:hover:bg-[#173122]'
                      }`}
                    >
                      <div>Dedicated MongoDB</div>
                      <div className="text-[10px] font-normal opacity-80">Own cluster / DB URI</div>
                    </button>
                  </div>

                  {editBranchForm.dbMode === 'DEDICATED' && (
                    <div className="space-y-2 pt-1">
                      <label className="block text-[11px] font-bold text-stone-700 dark:text-stone-300">
                        {editingBranch?.dbMode === 'DEDICATED'
                          ? 'Replace MongoDB URI (Leave blank to keep existing)'
                          : 'MongoDB Connection URI *'}
                      </label>
                      <div className="relative">
                        <input
                          type={showEditUri ? 'text' : 'password'}
                          value={editBranchForm.mongoUri}
                          onChange={(e) => {
                            setEditBranchForm({ ...editBranchForm, mongoUri: e.target.value });
                            setEditDbTest(null);
                          }}
                          placeholder={
                            editingBranch?.dbMode === 'DEDICATED'
                              ? 'Leave blank to keep current saved URI...'
                              : 'mongodb+srv://user:pass@cluster.mongodb.net/branch_db'
                          }
                          className="w-full pl-3 pr-9 py-2 bg-white dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] rounded-lg font-mono text-[11px] text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-500"
                        />
                        <button
                          type="button"
                          onClick={() => setShowEditUri(!showEditUri)}
                          className="absolute right-2.5 top-2 text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 cursor-pointer"
                          title={showEditUri ? 'Hide URI' : 'Show URI'}
                        >
                          {showEditUri ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => handleTestMongoUri('edit')}
                          disabled={editDbTest?.testing}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white dark:bg-[#09150e] hover:bg-emerald-100 dark:hover:bg-[#173122] text-emerald-900 dark:text-emerald-200 border border-emerald-300 dark:border-[#244733] rounded-lg text-[11px] font-bold cursor-pointer disabled:opacity-50"
                        >
                          {editDbTest?.testing ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Database className="w-3.5 h-3.5" />
                          )}
                          <span>{editDbTest?.testing ? 'Testing...' : 'Test Connection'}</span>
                        </button>
                        <span className="text-[10px] text-stone-500 dark:text-stone-400">Locked once loans/customers exist</span>
                      </div>
                      {editDbTest && !editDbTest.testing && (
                        <div
                          className={`flex items-start gap-1.5 p-2 rounded-lg text-[11px] font-semibold border ${
                            editDbTest.ok
                              ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800'
                              : 'bg-rose-50 dark:bg-rose-950/60 text-rose-800 dark:text-rose-200 border-rose-200 dark:border-rose-800'
                          }`}
                        >
                          {editDbTest.ok ? (
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          ) : (
                            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          )}
                          <span>{editDbTest.message}</span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              <div className="p-3 rounded-xl bg-emerald-50/60 dark:bg-emerald-950/30 border border-[#cde0d3] dark:border-[#244733] space-y-2">
                <div className="text-[11px] font-black text-emerald-900 dark:text-emerald-200 uppercase tracking-wide">
                  Collection Card Passbook Details (Stored in DB)
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] font-bold text-stone-700 dark:text-stone-300 mb-0.5">Head Office (தலைமை)</label>
                    <input
                      type="text"
                      value={editBranchForm.cardConfig.headOfficeValue}
                      onChange={(e) =>
                        setEditBranchForm({
                          ...editBranchForm,
                          cardConfig: { ...editBranchForm.cardConfig, headOfficeValue: e.target.value }
                        })
                      }
                      className="w-full px-2.5 py-1.5 bg-white dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] rounded-lg font-medium text-xs text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-stone-700 dark:text-stone-300 mb-0.5">Card Phone (தொலைபேசி)</label>
                    <input
                      type="tel"
                      inputMode="numeric"
                      maxLength={10}
                      pattern="[0-9]{10}"
                      value={editBranchForm.cardConfig.phone}
                      onChange={(e) =>
                        setEditBranchForm({
                          ...editBranchForm,
                          cardConfig: { ...editBranchForm.cardConfig, phone: sanitizePhoneInput(e.target.value) }
                        })
                      }
                      className="w-full px-2.5 py-1.5 bg-white dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] rounded-lg font-medium text-xs text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-stone-700 dark:text-stone-300 mb-0.5">Card Branch Address (கிளை முகவரி)</label>
                  <textarea
                    rows={2}
                    value={editBranchForm.cardConfig.branchAddress}
                    onChange={(e) =>
                      setEditBranchForm({
                        ...editBranchForm,
                        cardConfig: { ...editBranchForm.cardConfig, branchAddress: e.target.value }
                      })
                    }
                    className="w-full px-2.5 py-1.5 bg-white dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] rounded-lg font-medium text-xs text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              {isMainAdmin && (
                <BranchMessageTemplateEditor
                  value={editBranchForm.messageTemplates}
                  onChange={(nextTemplates) =>
                    setEditBranchForm({ ...editBranchForm, messageTemplates: nextTemplates })
                  }
                  applyToAllBranches={applyTemplatesToAllBranches}
                  onToggleApplyToAllBranches={setApplyTemplatesToAllBranches}
                  branchName={editBranchForm.name || editingBranch?.name}
                  branchPhone={editBranchForm.cardConfig?.phone || editBranchForm.phone || editingBranch?.phone}
                  branchCount={Math.max(1, allBranches.filter((b: any) => b.active !== false).length)}
                />
              )}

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

      <DbBackupModal target={backupTarget} onClose={() => setBackupTarget(null)} />
    </div>
  );
};
