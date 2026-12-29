import React, { useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Users,
  Plus,
  Landmark,
  Wallet,
  BookOpen,
  ArrowRightLeft,
  TrendingUp,
  ArrowUpRight,
  ArrowDownRight,
  RefreshCw,
  Trash2,
  Edit3,
  X,
  CheckCircle2,
  ShieldCheck,
  Filter,
  Download
} from 'lucide-react';
import { api } from '../services/api';
import { useAuth } from '../context/appContexts';
import { usePagePermission } from '../hooks/usePagePermission';
import { getIstDateString } from '../utils/dateUtils';
import { uiAlert, uiConfirm } from '../utils/uiConfirm';
import { invalidateLedgerAndDashboardQueries } from '../utils/queryInvalidation';

type PurposeKey =
  | 'OPENING_BALANCE'
  | 'CAPITAL_CONTRIBUTION'
  | 'CAPITAL_WITHDRAWAL'
  | 'PROFIT_PAYOUT'
  | 'PARTNER_RELIEVING_SETTLEMENT'
  | 'INTERNAL_SHARE_TRANSFER';

const PURPOSE_META: Record<PurposeKey, { label: string; badgeClass: string; sign: '+' | '-' | 'T' | 'P' }> = {
  OPENING_BALANCE: {
    label: 'Opening Balance',
    badgeClass: 'bg-stone-100 text-stone-800 border-stone-300',
    sign: '+'
  },
  CAPITAL_CONTRIBUTION: {
    label: 'Capital Added (+)',
    badgeClass: 'bg-emerald-100 text-emerald-900 border-emerald-300',
    sign: '+'
  },
  CAPITAL_WITHDRAWAL: {
    label: 'Capital Withdrawal (-)',
    badgeClass: 'bg-rose-100 text-rose-900 border-rose-300',
    sign: '-'
  },
  PROFIT_PAYOUT: {
    label: 'Profit / Dividend Payout',
    badgeClass: 'bg-emerald-100 text-emerald-950 border-emerald-300',
    sign: 'P'
  },
  PARTNER_RELIEVING_SETTLEMENT: {
    label: 'Partner Relieving / Exit (-)',
    badgeClass: 'bg-purple-100 text-purple-900 border-purple-300',
    sign: '-'
  },
  INTERNAL_SHARE_TRANSFER: {
    label: 'Internal Share Transfer',
    badgeClass: 'bg-indigo-100 text-indigo-900 border-indigo-300',
    sign: 'T'
  }
};

function fmtRs(n: any) {
  return `₹${Math.round(Number(n || 0)).toLocaleString('en-IN')}`;
}

function fmtDate(val: any) {
  if (!val) return '—';
  const dt = new Date(val);
  if (Number.isNaN(dt.getTime())) return '—';
  return dt.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata'
  });
}

export const PartnerInvestments: React.FC = () => {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { canEdit, canDelete } = usePagePermission('partners');

  // Filters
  const [filterPartnerId, setFilterPartnerId] = useState('ALL');
  const [filterPurpose, setFilterPurpose] = useState('ALL');
  const [filterChannel, setFilterChannel] = useState('ALL');
  const [filterBranchId, setFilterBranchId] = useState('ALL');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  // Partner modal
  const [isPartnerModalOpen, setIsPartnerModalOpen] = useState(false);
  const [editingPartner, setEditingPartner] = useState<any>(null);
  const [partnerForm, setPartnerForm] = useState({
    name: '',
    roleTitle: 'Managing Partner',
    phone: '',
    email: '',
    sharePercent: '',
    status: 'ACTIVE' as 'ACTIVE' | 'RELIEVED',
    joinedDate: getIstDateString(),
    openingCapital: '',
    openingDate: getIstDateString(),
    notes: ''
  });

  // Transaction modal
  const [isTxModalOpen, setIsTxModalOpen] = useState(false);
  const [txForm, setTxForm] = useState({
    partnerId: '',
    counterpartyPartnerId: '',
    purpose: 'CAPITAL_CONTRIBUTION' as PurposeKey,
    paymentChannel: 'CASH' as 'CASH' | 'BANK' | 'LEDGER_ONLY',
    branchId: '',
    currentAccountId: '',
    transactionDate: getIstDateString(),
    amount: '',
    description: '',
    remarks: ''
  });

  const { data, isLoading } = useQuery({
    queryKey: ['partners', filterPartnerId, filterPurpose, filterChannel, filterBranchId, startDate, endDate],
    queryFn: () =>
      api.getPartners({
        partnerId: filterPartnerId,
        purpose: filterPurpose,
        paymentChannel: filterChannel,
        branchId: filterBranchId,
        startDate: startDate || undefined,
        endDate: endDate || undefined
      })
  });

  const partners: any[] = data?.partners || [];
  const transactions: any[] = data?.transactions || [];
  const branches: any[] = data?.branches || [];
  const branchRecon: any[] = data?.branchReconciliation || [];
  const summary: any = data?.summary || {};

  const selectedTxBranch = useMemo(
    () => branches.find((b: any) => String(b._id) === String(txForm.branchId)) || null,
    [branches, txForm.branchId]
  );

  const openNewPartnerModal = () => {
    setEditingPartner(null);
    setPartnerForm({
      name: '',
      roleTitle: 'Managing Partner',
      phone: '',
      email: '',
      sharePercent: '',
      status: 'ACTIVE',
      joinedDate: getIstDateString(),
      openingCapital: '',
      openingDate: getIstDateString(),
      notes: ''
    });
    setIsPartnerModalOpen(true);
  };

  const openEditPartnerModal = (p: any) => {
    setEditingPartner(p);
    setPartnerForm({
      name: p.name || '',
      roleTitle: p.roleTitle || 'Managing Partner',
      phone: p.phone || '',
      email: p.email || '',
      sharePercent: p.sharePercent !== undefined ? String(p.sharePercent) : '',
      status: p.status === 'RELIEVED' ? 'RELIEVED' : 'ACTIVE',
      joinedDate: p.joinedDate ? getIstDateString(p.joinedDate) : getIstDateString(),
      openingCapital: '',
      openingDate: getIstDateString(),
      notes: p.notes || ''
    });
    setIsPartnerModalOpen(true);
  };

  const openNewTxModal = (presetPartnerId?: string, presetPurpose: PurposeKey = 'CAPITAL_CONTRIBUTION') => {
    const defaultPartnerId = presetPartnerId || partners[0]?._id || '';
    const defaultBranchId = branches[0]?._id || '';
    setTxForm({
      partnerId: defaultPartnerId,
      counterpartyPartnerId: partners.find((p) => String(p._id) !== String(defaultPartnerId))?._id || '',
      purpose: presetPurpose,
      paymentChannel:
        presetPurpose === 'INTERNAL_SHARE_TRANSFER' || presetPurpose === 'OPENING_BALANCE'
          ? 'LEDGER_ONLY'
          : 'CASH',
      branchId: defaultBranchId,
      currentAccountId: branches[0]?.currentAccounts?.[0]?._id || '',
      transactionDate: getIstDateString(),
      amount: '',
      description: '',
      remarks: ''
    });
    setIsTxModalOpen(true);
  };

  const savePartnerMutation = useMutation({
    mutationFn: async () => {
      if (editingPartner) {
        return api.updatePartner(editingPartner._id, {
          name: partnerForm.name,
          roleTitle: partnerForm.roleTitle,
          phone: partnerForm.phone,
          email: partnerForm.email,
          sharePercent: Number(partnerForm.sharePercent) || 0,
          status: partnerForm.status,
          joinedDate: partnerForm.joinedDate,
          notes: partnerForm.notes
        });
      }
      return api.createPartner({
        name: partnerForm.name,
        roleTitle: partnerForm.roleTitle,
        phone: partnerForm.phone,
        email: partnerForm.email,
        sharePercent: Number(partnerForm.sharePercent) || 0,
        status: partnerForm.status,
        joinedDate: partnerForm.joinedDate,
        openingCapital: Number(partnerForm.openingCapital) || 0,
        openingDate: partnerForm.openingDate,
        notes: partnerForm.notes
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['partners'] });
      setIsPartnerModalOpen(false);
    },
    onError: (err: any) => uiAlert(err?.message || 'Failed to save partner')
  });

  const deletePartnerMutation = useMutation({
    mutationFn: (id: string) => api.deletePartner(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['partners'] }),
    onError: (err: any) => uiAlert(err?.message || 'Failed to delete partner')
  });

  const createTxMutation = useMutation({
    mutationFn: () =>
      api.createPartnerTransaction({
        partnerId: txForm.partnerId,
        counterpartyPartnerId: txForm.purpose === 'INTERNAL_SHARE_TRANSFER' ? txForm.counterpartyPartnerId : undefined,
        purpose: txForm.purpose,
        paymentChannel: txForm.purpose === 'INTERNAL_SHARE_TRANSFER' ? 'LEDGER_ONLY' : txForm.paymentChannel,
        branchId: txForm.paymentChannel === 'LEDGER_ONLY' || txForm.purpose === 'INTERNAL_SHARE_TRANSFER' ? undefined : txForm.branchId,
        currentAccountId: txForm.paymentChannel === 'BANK' ? txForm.currentAccountId : undefined,
        transactionDate: txForm.transactionDate,
        amount: Number(txForm.amount),
        description: txForm.description,
        remarks: txForm.remarks
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['partners'] });
      if (txForm.paymentChannel !== 'LEDGER_ONLY') {
        invalidateLedgerAndDashboardQueries(queryClient);
      }
      setIsTxModalOpen(false);
    },
    onError: (err: any) => uiAlert(err?.message || 'Failed to record partner transaction')
  });

  const deleteTxMutation = useMutation({
    mutationFn: (id: string) => api.deletePartnerTransaction(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['partners'] });
      invalidateLedgerAndDashboardQueries(queryClient);
    },
    onError: (err: any) => uiAlert(err?.message || 'Failed to delete entry')
  });

  const syncCashbookMutation = useMutation({
    mutationFn: () => api.syncPartnersFromCashbook(),
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ['partners'] });
      uiAlert(res?.message || 'Cashbook Partner entries synced.');
    },
    onError: (err: any) => uiAlert(err?.message || 'Sync failed')
  });

  const handleExportCsv = () => {
    const header = ['Date', 'Voucher #', 'Partner', 'Counterparty', 'Purpose', 'Channel', 'Branch', 'Capital Impact', 'Profit Drawn', 'Description', 'Remarks'];
    const lines = [header.join(',')];
    for (const tx of transactions) {
      const capVal =
        tx.purpose === 'PROFIT_PAYOUT'
          ? 0
          : tx.direction === 'INFLOW'
            ? Number(tx.amount || 0)
            : tx.direction === 'OUTFLOW'
              ? -Number(tx.amount || 0)
              : Number(tx.amount || 0);
      const profVal = tx.purpose === 'PROFIT_PAYOUT' ? Number(tx.amount || 0) : 0;
      const esc = (v: any) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      lines.push(
        [
          esc(fmtDate(tx.transactionDate)),
          esc(tx.voucherNumber),
          esc(tx.partnerName),
          esc(tx.counterpartyPartnerName || ''),
          esc(PURPOSE_META[tx.purpose as PurposeKey]?.label || tx.purpose),
          esc(tx.paymentChannel),
          esc(tx.branchName || 'All / Ledger Only'),
          capVal,
          profVal,
          esc(tx.description || ''),
          esc(tx.remarks || '')
        ].join(',')
      );
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Partner_Investments_Ledger_${getIstDateString()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const totalSharePct = partners
    .filter((p) => p.status === 'ACTIVE')
    .reduce((s, p) => s + Number(p.sharePercent || 0), 0);

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-emerald-100 border border-emerald-300 text-emerald-950">
              <Landmark className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-xl font-black text-stone-900 dark:text-stone-100 tracking-tight">
                Partner Investments & Capital Ledger
              </h1>
              <p className="text-xs text-stone-500 font-medium">
                Z-Ledger capital contributions, withdrawals, profit payouts, relieving settlements & Cashbook sync
                {user?.role === 'MAIN_ADMIN' && (
                  <span className="ml-2 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-stone-900 text-emerald-300">
                    <ShieldCheck className="w-3 h-3" /> Main Admin Controlled
                  </span>
                )}
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canEdit && (
            <>
              <button
                type="button"
                onClick={() => syncCashbookMutation.mutate()}
                disabled={syncCashbookMutation.isPending}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border border-stone-300 bg-white hover:bg-stone-50 text-stone-800 transition cursor-pointer shadow-xs"
                title="Import any historical Cashbook [Partner: ...] adjustments into this ledger"
              >
                <RefreshCw className={`w-3.5 h-3.5 text-emerald-800 ${syncCashbookMutation.isPending ? 'animate-spin' : ''}`} />
                <span>
                  Sync Cashbook
                  {Number(summary.unlinkedCashbookCount || 0) > 0 ? ` (${summary.unlinkedCashbookCount} New)` : ''}
                </span>
              </button>
              <button
                type="button"
                onClick={openNewPartnerModal}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-950 transition cursor-pointer shadow-xs"
              >
                <Users className="w-3.5 h-3.5 text-emerald-800" />
                <span>+ Add Partner</span>
              </button>
              <button
                type="button"
                disabled={partners.length === 0}
                onClick={() => openNewTxModal()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-black bg-gradient-to-r from-emerald-700 to-emerald-600 hover:from-emerald-500 hover:to-emerald-500 text-white transition cursor-pointer shadow-md disabled:opacity-50"
              >
                <Plus className="w-4 h-4" />
                <span>Record Investment / Payout</span>
              </button>
            </>
          )}
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={transactions.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border border-[#ded3be] bg-[#fffdfa] hover:bg-[#f6f0e4] text-stone-700 transition cursor-pointer disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            <span>CSV</span>
          </button>
        </div>
      </div>

      {/* Top KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="bg-[#fffdfa] p-4 rounded-2xl border border-[#ded3be] shadow-xs">
          <p className="text-[11px] font-bold text-stone-500 uppercase tracking-wider">Net Capital Invested</p>
          <p className="text-2xl font-black text-stone-900 mt-1">{fmtRs(summary.netCapitalInvested)}</p>
          <p className="text-[11px] text-emerald-700 font-semibold mt-1">
            {summary.activePartnerCount || 0} Active Partners ({totalSharePct.toFixed(1).replace(/\.0$/, '')}% Share)
          </p>
        </div>
        <div className="bg-[#fffdfa] p-4 rounded-2xl border border-[#ded3be] shadow-xs">
          <p className="text-[11px] font-bold text-stone-500 uppercase tracking-wider">Opening + Added Capital</p>
          <p className="text-2xl font-black text-emerald-700 mt-1">
            {fmtRs((summary.totalOpeningCapital || 0) + (summary.totalCapitalContributions || 0))}
          </p>
          <p className="text-[11px] text-stone-500 mt-1">
            Opening {fmtRs(summary.totalOpeningCapital)} &bull; Added {fmtRs(summary.totalCapitalContributions)}
          </p>
        </div>
        <div className="bg-[#fffdfa] p-4 rounded-2xl border border-[#ded3be] shadow-xs">
          <p className="text-[11px] font-bold text-stone-500 uppercase tracking-wider">Capital Withdrawn / Exit</p>
          <p className="text-2xl font-black text-rose-600 mt-1">
            {fmtRs((summary.totalCapitalWithdrawals || 0) + (summary.totalRelievingSettlements || 0))}
          </p>
          <p className="text-[11px] text-stone-500 mt-1">
            Withdrawn {fmtRs(summary.totalCapitalWithdrawals)} &bull; Exit {fmtRs(summary.totalRelievingSettlements)}
          </p>
        </div>
        <div className="bg-[#fffdfa] p-4 rounded-2xl border border-[#ded3be] shadow-xs">
          <p className="text-[11px] font-bold text-stone-500 uppercase tracking-wider">Profit / Dividend Drawn</p>
          <p className="text-2xl font-black text-emerald-800 mt-1">{fmtRs(summary.totalProfitDrawn)}</p>
          <p className="text-[11px] text-stone-500 mt-1">Tracked separately from Capital</p>
        </div>
        <div className="bg-gradient-to-br from-[#09140e] to-[#0f2418] text-white p-4 rounded-2xl border border-emerald-900/40 shadow-sm">
          <p className="text-[11px] font-bold text-emerald-300 uppercase tracking-wider">Portfolio vs Capital</p>
          <p className="text-2xl font-black text-white mt-1">{fmtRs(summary.totalCompanyAssets)}</p>
          <p className={`text-[11px] font-bold mt-1 ${(summary.capitalSurplusVariance || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
            Surplus / Gap: {(summary.capitalSurplusVariance || 0) >= 0 ? '+' : ''}
            {fmtRs(summary.capitalSurplusVariance)}
          </p>
        </div>
      </div>

      {/* Z-Ledger Branch & Portfolio Asset Reconciliation */}
      <div className="bg-[#fffdfa] rounded-2xl border border-[#ded3be] p-4 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-[#ece3d4]">
          <div className="flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-emerald-800" />
            <h2 className="text-xs font-black text-stone-900 uppercase tracking-wider">
              Live Z-Ledger Capital & Asset Reconciliation (All Active Branches)
            </h2>
          </div>
          <span className="text-[11px] font-semibold text-stone-500">
            Assets = Vault Cash ({fmtRs(summary.totalCashVault)}) + Bank/CA ({fmtRs(summary.totalBankCa)}) + Balance O/S ({fmtRs(summary.totalBalanceCollection)}) + Bad Debts ({fmtRs(summary.totalBadDebts)})
          </span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-3">
          {branchRecon.map((b: any) => {
            const branchAssets = b.cashBalance + b.bankBalance + b.liveAndOverdueBalance + b.badDebtBalance;
            return (
              <div key={b.branchId} className="bg-[#fcf9f2] border border-[#ded3be] rounded-xl p-3 text-xs space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-black text-stone-900">
                    {b.branchName} <span className="font-mono text-[10px] text-emerald-900">({b.branchCode})</span>
                  </span>
                  <span className="font-black text-emerald-950">{fmtRs(branchAssets)}</span>
                </div>
                <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-[11px] text-stone-600 pt-1">
                  <span>Cash Vault: <strong className="text-stone-900">{fmtRs(b.cashBalance)}</strong></span>
                  <span>Bank / CA: <strong className="text-stone-900">{fmtRs(b.bankBalance)}</strong></span>
                  <span>Balance O/S: <strong className="text-emerald-800">{fmtRs(b.liveAndOverdueBalance)}</strong></span>
                  <span>Bad Debts: <strong className="text-purple-800">{fmtRs(b.badDebtBalance)}</strong></span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Partner Capital Register Table */}
      <div className="bg-[#fffdfa] rounded-2xl border border-[#ded3be] shadow-xs overflow-hidden">
        <div className="p-4 bg-[#fbf7f0] border-b border-[#ded3be] flex items-center justify-between">
          <div>
            <h2 className="text-sm font-black text-stone-900 uppercase tracking-wide">Partner Capital Summary</h2>
            <p className="text-[11px] text-stone-500">Click any partner row to filter their detailed entries below</p>
          </div>
          {filterPartnerId !== 'ALL' && (
            <button
              type="button"
              onClick={() => setFilterPartnerId('ALL')}
              className="text-xs font-bold text-emerald-900 hover:underline cursor-pointer"
            >
              Show All Partners
            </button>
          )}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#fbf7f0] text-emerald-950 font-bold uppercase tracking-wider border-b border-[#ded3be]">
              <tr>
                <th className="px-4 py-3">Partner</th>
                <th className="px-3 py-3 text-right">Share %</th>
                <th className="px-3 py-3 text-right">Opening Bal</th>
                <th className="px-3 py-3 text-right">Added (+)</th>
                <th className="px-3 py-3 text-right">Withdrawn / Exit (-)</th>
                <th className="px-3 py-3 text-right">Share Xfer (+/-)</th>
                <th className="px-4 py-3 text-right">Net Capital Invested</th>
                <th className="px-4 py-3 text-right">Profit Drawn</th>
                <th className="px-3 py-3">Status</th>
                {canEdit && <th className="px-4 py-3 text-right">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#ece3d4]">
              {isLoading ? (
                <tr>
                  <td colSpan={10} className="py-8 text-center text-stone-400">Loading partner capital register...</td>
                </tr>
              ) : partners.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-10 text-center text-stone-500">
                    No partners configured yet. Click <strong>+ Add Partner</strong> or <strong>Sync Cashbook</strong> to start tracking.
                  </td>
                </tr>
              ) : (
                partners.map((p: any) => {
                  const netTransfer = Number(p.transfersIn || 0) - Number(p.transfersOut || 0);
                  const withdrawnTotal = Number(p.capitalWithdrawals || 0) + Number(p.relievingSettlements || 0);
                  const isSelected = filterPartnerId === String(p._id);
                  return (
                    <tr
                      key={p._id}
                      onClick={() => setFilterPartnerId(isSelected ? 'ALL' : String(p._id))}
                      className={`cursor-pointer transition ${isSelected ? 'bg-emerald-50/90' : 'hover:bg-[#faf6ee]'}`}
                    >
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-stone-800 text-emerald-300">
                            {p.code}
                          </span>
                          <div>
                            <span className="font-black text-stone-900 block">{p.name}</span>
                            <span className="text-[10px] text-stone-500">
                              {p.roleTitle || 'Partner'}{p.phone ? ` • ${p.phone}` : ''}
                            </span>
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-3 text-right font-mono font-bold text-stone-700">
                        {Number(p.sharePercent || 0)}%
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-stone-700">{fmtRs(p.openingCapital)}</td>
                      <td className="px-3 py-3 text-right font-mono font-semibold text-emerald-700">
                        {fmtRs(p.capitalContributions)}
                      </td>
                      <td className="px-3 py-3 text-right font-mono font-semibold text-rose-600">
                        {fmtRs(withdrawnTotal)}
                      </td>
                      <td className={`px-3 py-3 text-right font-mono font-semibold ${netTransfer > 0 ? 'text-indigo-700' : netTransfer < 0 ? 'text-emerald-800' : 'text-stone-400'}`}>
                        {netTransfer === 0 ? '—' : `${netTransfer > 0 ? '+' : ''}${fmtRs(netTransfer)}`}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-black text-stone-900">
                        {fmtRs(p.netCapitalInvested)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-bold text-emerald-800">
                        {fmtRs(p.profitDrawn)}
                      </td>
                      <td className="px-3 py-3">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                          p.status === 'ACTIVE'
                            ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                            : 'bg-purple-100 text-purple-800 border-purple-300'
                        }`}>
                          {p.status}
                        </span>
                      </td>
                      {canEdit && (
                        <td className="px-4 py-3 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openNewTxModal(String(p._id), 'CAPITAL_CONTRIBUTION')}
                              className="px-2 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 text-[10px] font-bold cursor-pointer"
                            >
                              + Entry
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditPartnerModal(p)}
                              className="p-1.5 rounded-lg bg-stone-100 hover:bg-stone-200 text-stone-700 cursor-pointer"
                              title="Edit partner"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            {canDelete && Number(p.txCount || 0) === 0 && (
                              <button
                                type="button"
                                onClick={async () => {
                                  const ok = await uiConfirm({
                                    title: 'Delete Partner?',
                                    message: `Remove ${p.name} permanently? (Only partners with zero transactions can be deleted.)`,
                                    tone: 'danger'
                                  });
                                  if (ok) deletePartnerMutation.mutate(p._id);
                                }}
                                className="p-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 cursor-pointer"
                                title="Delete empty partner"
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
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Filters + Detailed Transactions Ledger */}
      <div className="bg-[#fffdfa] rounded-2xl border border-[#ded3be] shadow-xs overflow-hidden">
        <div className="p-4 bg-[#fbf7f0] border-b border-[#ded3be] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <BookOpen className="w-4 h-4 text-emerald-800" />
            <h2 className="text-sm font-black text-stone-900 uppercase tracking-wide">
              Partner Capital & Payout Transactions ({transactions.length})
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Filter className="w-3.5 h-3.5 text-stone-400" />
            <select
              value={filterPartnerId}
              onChange={(e) => setFilterPartnerId(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-[#ded3be] bg-white font-semibold text-stone-800"
            >
              <option value="ALL">All Partners</option>
              {partners.map((p) => (
                <option key={p._id} value={p._id}>{p.name}</option>
              ))}
            </select>
            <select
              value={filterPurpose}
              onChange={(e) => setFilterPurpose(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-[#ded3be] bg-white font-semibold text-stone-800"
            >
              <option value="ALL">All Purposes</option>
              {Object.entries(PURPOSE_META).map(([k, v]) => (
                <option key={k} value={k}>{v.label}</option>
              ))}
            </select>
            <select
              value={filterChannel}
              onChange={(e) => setFilterChannel(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-[#ded3be] bg-white font-semibold text-stone-800"
            >
              <option value="ALL">All Channels</option>
              <option value="CASH">Cash Vault</option>
              <option value="BANK">Bank / CA</option>
              <option value="LEDGER_ONLY">Ledger Only</option>
            </select>
            <select
              value={filterBranchId}
              onChange={(e) => setFilterBranchId(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-[#ded3be] bg-white font-semibold text-stone-800"
            >
              <option value="ALL">All Branches</option>
              {branches.map((b) => (
                <option key={b._id} value={b._id}>{b.name}</option>
              ))}
            </select>
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="px-2 py-1.5 rounded-lg border border-[#ded3be] bg-white text-xs"
            />
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="px-2 py-1.5 rounded-lg border border-[#ded3be] bg-white text-xs"
            />
            {(filterPartnerId !== 'ALL' || filterPurpose !== 'ALL' || filterChannel !== 'ALL' || filterBranchId !== 'ALL' || startDate || endDate) && (
              <button
                type="button"
                onClick={() => {
                  setFilterPartnerId('ALL');
                  setFilterPurpose('ALL');
                  setFilterChannel('ALL');
                  setFilterBranchId('ALL');
                  setStartDate('');
                  setEndDate('');
                }}
                className="px-2 py-1 text-[11px] font-bold text-rose-700 hover:underline cursor-pointer"
              >
                Reset
              </button>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#fbf7f0] text-emerald-950 font-bold uppercase tracking-wider border-b border-[#ded3be]">
              <tr>
                <th className="px-4 py-3">Date</th>
                <th className="px-3 py-3">Voucher #</th>
                <th className="px-3 py-3">Partner</th>
                <th className="px-3 py-3">Purpose</th>
                <th className="px-3 py-3">Channel & Branch</th>
                <th className="px-3 py-3">Notes / Description</th>
                <th className="px-4 py-3 text-right">Capital Impact</th>
                <th className="px-4 py-3 text-right">Profit Drawn</th>
                {canDelete && <th className="px-3 py-3 text-right">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#ece3d4]">
              {transactions.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-stone-400">
                    No partner ledger transactions match the selected filters.
                  </td>
                </tr>
              ) : (
                transactions.map((tx: any) => {
                  const pMeta = PURPOSE_META[tx.purpose as PurposeKey] || {
                    label: tx.purpose,
                    badgeClass: 'bg-stone-100 text-stone-700 border-stone-200',
                    sign: '+'
                  };
                  const isProfit = tx.purpose === 'PROFIT_PAYOUT';
                  const isTransfer = tx.purpose === 'INTERNAL_SHARE_TRANSFER';
                  return (
                    <tr key={tx._id} className="hover:bg-[#faf6ee] transition">
                      <td className="px-4 py-2.5 font-mono text-[11px] text-stone-700 whitespace-nowrap">
                        {fmtDate(tx.transactionDate)}
                      </td>
                      <td className="px-3 py-2.5 font-mono font-bold text-emerald-950 whitespace-nowrap">
                        {tx.voucherNumber}
                      </td>
                      <td className="px-3 py-2.5">
                        <span className="font-bold text-stone-900">{tx.partnerName}</span>
                        {isTransfer && tx.counterpartyPartnerName && (
                          <span className="inline-flex items-center gap-1 ml-1.5 text-[11px] font-bold text-indigo-700">
                            <ArrowRightLeft className="w-3 h-3" /> {tx.counterpartyPartnerName}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${pMeta.badgeClass}`}>
                          {pMeta.label}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold border ${
                            tx.paymentChannel === 'CASH'
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                              : tx.paymentChannel === 'BANK'
                                ? 'bg-sky-50 text-sky-800 border-sky-200'
                                : 'bg-stone-100 text-stone-700 border-stone-200'
                          }`}>
                            {tx.paymentChannel === 'CASH' ? 'Cash Vault' : tx.paymentChannel === 'BANK' ? 'Bank / CA' : 'Ledger Only'}
                          </span>
                          {tx.branchName && (
                            <span className="text-[11px] font-semibold text-stone-600">{tx.branchName}</span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 max-w-xs">
                        <p className="text-stone-800 font-medium truncate" title={tx.description || ''}>
                          {tx.description || '—'}
                        </p>
                        {tx.remarks && (
                          <p className="text-[10px] text-stone-500 truncate" title={tx.remarks}>
                            {tx.remarks}
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono font-bold whitespace-nowrap">
                        {isProfit ? (
                          <span className="text-stone-300">—</span>
                        ) : isTransfer ? (
                          <span className="text-indigo-700">{fmtRs(tx.amount)} (Xfer)</span>
                        ) : tx.direction === 'INFLOW' ? (
                          <span className="text-emerald-700 inline-flex items-center gap-0.5">
                            <ArrowUpRight className="w-3.5 h-3.5" /> +{fmtRs(tx.amount)}
                          </span>
                        ) : (
                          <span className="text-rose-600 inline-flex items-center gap-0.5">
                            <ArrowDownRight className="w-3.5 h-3.5" /> -{fmtRs(tx.amount)}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono font-bold whitespace-nowrap">
                        {isProfit ? (
                          <span className="text-emerald-800">{fmtRs(tx.amount)}</span>
                        ) : (
                          <span className="text-stone-300">—</span>
                        )}
                      </td>
                      {canDelete && (
                        <td className="px-3 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={async () => {
                              const ok = await uiConfirm({
                                title: 'Delete Partner Transaction?',
                                message: tx.linkedCashTxId
                                  ? `Delete ${tx.voucherNumber} (${fmtRs(tx.amount)}) and REVERSE its Cashbook / Branch ${tx.paymentChannel} balance?`
                                  : `Delete ledger entry ${tx.voucherNumber} (${fmtRs(tx.amount)})?`,
                                tone: 'danger',
                                confirmLabel: 'Yes, Delete & Reverse'
                              });
                              if (ok) deleteTxMutation.mutate(tx._id);
                            }}
                            disabled={deleteTxMutation.isPending}
                            className="p-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 cursor-pointer"
                            title="Delete entry (reverses Cashbook if Cash/Bank)"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add / Edit Partner Modal */}
      {isPartnerModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/70 p-4">
          <div className="bg-[#fffdfa] rounded-2xl max-w-lg w-full p-6 shadow-2xl border border-emerald-950/30 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#ded3be] pb-3">
              <h3 className="text-base font-black text-stone-900">
                {editingPartner ? `Edit Partner — ${editingPartner.name}` : 'Add New MFI Partner'}
              </h3>
              <button
                type="button"
                onClick={() => setIsPartnerModalOpen(false)}
                className="text-stone-400 hover:text-stone-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                savePartnerMutation.mutate();
              }}
              className="space-y-3 text-xs"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-stone-700 mb-1">Partner Name *</label>
                  <input
                    required
                    value={partnerForm.name}
                    onChange={(e) => setPartnerForm({ ...partnerForm, name: e.target.value })}
                    placeholder="e.g. VIJAY"
                    className="w-full px-3 py-2 rounded-xl border border-[#ded3be] bg-white font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-stone-700 mb-1">Role / Designation</label>
                  <input
                    value={partnerForm.roleTitle}
                    onChange={(e) => setPartnerForm({ ...partnerForm, roleTitle: e.target.value })}
                    placeholder="Managing Partner"
                    className="w-full px-3 py-2 rounded-xl border border-[#ded3be] bg-white"
                  />
                </div>
                <div>
                  <label className="block font-bold text-stone-700 mb-1">Equity / Profit Share %</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    max="100"
                    value={partnerForm.sharePercent}
                    onChange={(e) => setPartnerForm({ ...partnerForm, sharePercent: e.target.value })}
                    placeholder="25"
                    className="w-full px-3 py-2 rounded-xl border border-[#ded3be] bg-white font-mono"
                  />
                </div>
                <div>
                  <label className="block font-bold text-stone-700 mb-1">Status</label>
                  <select
                    value={partnerForm.status}
                    onChange={(e) => setPartnerForm({ ...partnerForm, status: e.target.value as 'ACTIVE' | 'RELIEVED' })}
                    className="w-full px-3 py-2 rounded-xl border border-[#ded3be] bg-white font-bold"
                  >
                    <option value="ACTIVE">ACTIVE</option>
                    <option value="RELIEVED">RELIEVED</option>
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-stone-700 mb-1">Phone</label>
                  <input
                    value={partnerForm.phone}
                    onChange={(e) => setPartnerForm({ ...partnerForm, phone: e.target.value })}
                    placeholder="9876543210"
                    className="w-full px-3 py-2 rounded-xl border border-[#ded3be] bg-white font-mono"
                  />
                </div>
                <div>
                  <label className="block font-bold text-stone-700 mb-1">Joined Date</label>
                  <input
                    type="date"
                    value={partnerForm.joinedDate}
                    onChange={(e) => setPartnerForm({ ...partnerForm, joinedDate: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-[#ded3be] bg-white"
                  />
                </div>
              </div>

              {!editingPartner && (
                <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-200 grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-bold text-emerald-950 mb-1">Z-Ledger Opening Capital (₹)</label>
                    <input
                      type="number"
                      min="0"
                      value={partnerForm.openingCapital}
                      onChange={(e) => setPartnerForm({ ...partnerForm, openingCapital: e.target.value })}
                      placeholder="Optional historical opening"
                      className="w-full px-3 py-2 rounded-xl border border-emerald-300 bg-white font-mono font-bold"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-emerald-950 mb-1">Opening As-Of Date</label>
                    <input
                      type="date"
                      value={partnerForm.openingDate}
                      onChange={(e) => setPartnerForm({ ...partnerForm, openingDate: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl border border-emerald-300 bg-white"
                    />
                  </div>
                  <p className="col-span-full text-[10px] text-emerald-950">
                    Recorded as Ledger-Only Opening Balance (does not double-add into today's Cash Vault).
                  </p>
                </div>
              )}

              <div>
                <label className="block font-bold text-stone-700 mb-1">Notes</label>
                <textarea
                  rows={2}
                  value={partnerForm.notes}
                  onChange={(e) => setPartnerForm({ ...partnerForm, notes: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-[#ded3be] bg-white"
                  placeholder="Optional agreement or Z-Ledger remarks"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsPartnerModalOpen(false)}
                  className="px-4 py-2 rounded-xl bg-stone-200 hover:bg-stone-300 text-stone-800 font-bold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savePartnerMutation.isPending}
                  className="px-5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold cursor-pointer disabled:opacity-50"
                >
                  {savePartnerMutation.isPending ? 'Saving...' : editingPartner ? 'Save Partner' : 'Create Partner'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Record Partner Investment / Withdrawal / Profit / Share Transfer Modal */}
      {isTxModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/70 p-4">
          <div className="bg-[#fffdfa] rounded-2xl max-w-lg w-full p-6 shadow-2xl border border-emerald-950/30 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#ded3be] pb-3">
              <h3 className="text-base font-black text-stone-900 flex items-center gap-2">
                <Wallet className="w-5 h-5 text-emerald-800" />
                <span>Record Partner Capital / Payout Entry</span>
              </h3>
              <button
                type="button"
                onClick={() => setIsTxModalOpen(false)}
                className="text-stone-400 hover:text-stone-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                createTxMutation.mutate();
              }}
              className="space-y-3 text-xs"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-stone-700 mb-1">Partner *</label>
                  <select
                    required
                    value={txForm.partnerId}
                    onChange={(e) => setTxForm({ ...txForm, partnerId: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-[#ded3be] bg-white font-bold"
                  >
                    <option value="">-- Select Partner --</option>
                    {partners.map((p) => (
                      <option key={p._id} value={p._id}>
                        {p.name} ({p.code})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-bold text-stone-700 mb-1">Purpose *</label>
                  <select
                    value={txForm.purpose}
                    onChange={(e) => {
                      const nextPurpose = e.target.value as PurposeKey;
                      setTxForm({
                        ...txForm,
                        purpose: nextPurpose,
                        paymentChannel:
                          nextPurpose === 'INTERNAL_SHARE_TRANSFER' || nextPurpose === 'OPENING_BALANCE'
                            ? 'LEDGER_ONLY'
                            : txForm.paymentChannel
                      });
                    }}
                    className="w-full px-3 py-2 rounded-xl border border-[#ded3be] bg-white font-bold"
                  >
                    <option value="CAPITAL_CONTRIBUTION">Capital Contribution (+)</option>
                    <option value="CAPITAL_WITHDRAWAL">Capital Withdrawal (-)</option>
                    <option value="PROFIT_PAYOUT">Profit / Dividend Payout</option>
                    <option value="PARTNER_RELIEVING_SETTLEMENT">Partner Relieving Settlement (-)</option>
                    <option value="OPENING_BALANCE">Opening Balance Adjustment (+)</option>
                    <option value="INTERNAL_SHARE_TRANSFER">Internal Share Transfer (A → B)</option>
                  </select>
                </div>
              </div>

              {txForm.purpose === 'INTERNAL_SHARE_TRANSFER' && (
                <div className="p-3 rounded-xl bg-indigo-50 border border-indigo-200">
                  <label className="block font-bold text-indigo-950 mb-1">Receiving Partner (To) *</label>
                  <select
                    required
                    value={txForm.counterpartyPartnerId}
                    onChange={(e) => setTxForm({ ...txForm, counterpartyPartnerId: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-indigo-300 bg-white font-bold"
                  >
                    <option value="">-- Select Receiving Partner --</option>
                    {partners
                      .filter((p) => String(p._id) !== String(txForm.partnerId))
                      .map((p) => (
                        <option key={p._id} value={p._id}>
                          {p.name} ({p.code})
                        </option>
                      ))}
                  </select>
                  <p className="text-[10px] text-indigo-800 mt-1">
                    Transfers equity credit directly between partners without altering Branch Cash or Bank balances.
                  </p>
                </div>
              )}

              {txForm.purpose !== 'INTERNAL_SHARE_TRANSFER' && (
                <div>
                  <label className="block font-bold text-stone-700 mb-1">Channel / Vault Impact *</label>
                  <div className="grid grid-cols-3 gap-2">
                    {(['CASH', 'BANK', 'LEDGER_ONLY'] as const).map((ch) => (
                      <button
                        key={ch}
                        type="button"
                        onClick={() => setTxForm({ ...txForm, paymentChannel: ch })}
                        className={`py-2 px-2 rounded-xl border font-bold text-[11px] transition cursor-pointer ${
                          txForm.paymentChannel === ch
                            ? 'bg-emerald-700 text-white border-emerald-800 shadow-xs'
                            : 'bg-white text-stone-700 border-[#ded3be] hover:bg-stone-50'
                        }`}
                      >
                        {ch === 'CASH' ? 'Cash Vault' : ch === 'BANK' ? 'Bank / CA' : 'Ledger Only'}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {txForm.purpose !== 'INTERNAL_SHARE_TRANSFER' && txForm.paymentChannel !== 'LEDGER_ONLY' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 rounded-xl bg-[#fcf9f2] border border-[#ded3be]">
                  <div>
                    <label className="block font-bold text-stone-700 mb-1">Target Branch *</label>
                    <select
                      required
                      value={txForm.branchId}
                      onChange={(e) => {
                        const nextBr = branches.find((b) => String(b._id) === e.target.value);
                        setTxForm({
                          ...txForm,
                          branchId: e.target.value,
                          currentAccountId: nextBr?.currentAccounts?.[0]?._id || ''
                        });
                      }}
                      className="w-full px-3 py-2 rounded-xl border border-[#ded3be] bg-white font-bold"
                    >
                      <option value="">-- Select Branch --</option>
                      {branches.map((b) => (
                        <option key={b._id} value={b._id}>
                          {b.name} (Cash {fmtRs(b.cashBalance)})
                        </option>
                      ))}
                    </select>
                  </div>
                  {txForm.paymentChannel === 'BANK' && selectedTxBranch?.currentAccounts?.length > 0 && (
                    <div>
                      <label className="block font-bold text-stone-700 mb-1">Current Account</label>
                      <select
                        value={txForm.currentAccountId}
                        onChange={(e) => setTxForm({ ...txForm, currentAccountId: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl border border-[#ded3be] bg-white font-semibold"
                      >
                        {selectedTxBranch.currentAccounts.map((ca: any) => (
                          <option key={ca._id} value={ca._id}>
                            {ca.label} ({fmtRs(ca.balance)})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-stone-700 mb-1">Transaction Date *</label>
                  <input
                    required
                    type="date"
                    value={txForm.transactionDate}
                    onChange={(e) => setTxForm({ ...txForm, transactionDate: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-[#ded3be] bg-white"
                  />
                </div>
                <div>
                  <label className="block font-bold text-stone-700 mb-1">Amount (₹) *</label>
                  <input
                    required
                    type="number"
                    min="1"
                    step="any"
                    value={txForm.amount}
                    onChange={(e) => setTxForm({ ...txForm, amount: e.target.value })}
                    placeholder="50000"
                    className="w-full px-3 py-2 rounded-xl border border-[#ded3be] bg-white font-mono font-black text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-stone-700 mb-1">Description / Reason</label>
                <input
                  value={txForm.description}
                  onChange={(e) => setTxForm({ ...txForm, description: e.target.value })}
                  placeholder="e.g. Monthly dividend / Working capital infusion"
                  className="w-full px-3 py-2 rounded-xl border border-[#ded3be] bg-white"
                />
              </div>
              <div>
                <label className="block font-bold text-stone-700 mb-1">Remarks (Optional)</label>
                <input
                  value={txForm.remarks}
                  onChange={(e) => setTxForm({ ...txForm, remarks: e.target.value })}
                  placeholder="Reference / UTR / Resolution note"
                  className="w-full px-3 py-2 rounded-xl border border-[#ded3be] bg-white"
                />
              </div>

              {txForm.purpose === 'PROFIT_PAYOUT' && (
                <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-[11px] text-emerald-950 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-800 shrink-0" />
                  <span>Profit payouts are recorded in the separate <strong>Profit Drawn</strong> column and do not reduce Net Capital Invested.</span>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsTxModalOpen(false)}
                  className="px-4 py-2 rounded-xl bg-stone-200 hover:bg-stone-300 text-stone-800 font-bold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={createTxMutation.isPending}
                  className="px-5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold cursor-pointer disabled:opacity-50"
                >
                  {createTxMutation.isPending ? 'Recording...' : 'Confirm & Save Entry'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

