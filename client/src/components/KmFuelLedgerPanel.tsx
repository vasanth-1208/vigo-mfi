import React, { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  Coins,
  Filter,
  Fuel,
  Gauge,
  Plus,
  Trash2,
  XCircle
} from 'lucide-react';
import { api } from '../services/api';
import { useAuth, useBranch } from '../context/appContexts';
import { usePagePermission } from '../hooks/usePagePermission';
import { getIstDateString } from '../utils/dateUtils';
import { SortableTh } from './SortableTh';
import { useTableSort } from '../utils/tableSort';
import { uiConfirm, uiPrompt, uiAlert } from '../utils/uiConfirm';

interface KmFuelLedgerPanelProps {
  embeddedInCashbook?: boolean;
}

export const KmFuelLedgerPanel: React.FC<KmFuelLedgerPanelProps> = ({ embeddedInCashbook = false }) => {
  const { user, isAdmin, isBranchAdmin, isManager } = useAuth();
  const { selectedBranchId, isReadOnlyBranch } = useBranch();
  const isManagerOrAdmin = isAdmin || isBranchAdmin || isManager;
  const isCollectionStaff = user?.role === 'COLLECTION_STAFF';
  const { canEdit: canEditKm, canDelete: canDeleteKm } = usePagePermission('km-tracker');
  const canCreateTripPerm = isAdmin || canEditKm;
  const canReviewKm = isManagerOrAdmin && (isAdmin || canEditKm) && !isReadOnlyBranch;
  const queryClient = useQueryClient();

  const [tripDate, setTripDate] = useState<string>(getIstDateString());
  const [travelledKm, setTravelledKm] = useState<string>('');
  const [routeNote, setRouteNote] = useState<string>('');
  const [formStaffId, setFormStaffId] = useState<string>('');

  const [statusFilter, setStatusFilter] = useState<string>(embeddedInCashbook ? 'PENDING' : 'ALL');
  const [staffFilter, setStaffFilter] = useState<string>('ALL');
  const [dateFilter, setDateFilter] = useState<string>('');

  const [selectedPayIds, setSelectedPayIds] = useState<Record<string, boolean>>({});
  const [ratePerKmInput, setRatePerKmInput] = useState<string>('');
  const [payoutMethod, setPayoutMethod] = useState<'CASH' | 'BANK'>('CASH');
  const [payoutDate, setPayoutDate] = useState<string>(getIstDateString());

  const [rejectTargetId, setRejectTargetId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState<string>('');

  const { data: staffListData } = useQuery({
    queryKey: ['staffList', selectedBranchId],
    queryFn: () => api.getStaffList({ branchId: selectedBranchId }),
    enabled: !isCollectionStaff
  });
  const staffList: any[] = staffListData?.staff || [];

  const { data: kmData, isLoading } = useQuery({
    queryKey: ['kmLogs', selectedBranchId, staffFilter, statusFilter, dateFilter],
    queryFn: () =>
      api.getKmLogs({
        branchId: selectedBranchId,
        staffId: staffFilter !== 'ALL' ? staffFilter : undefined,
        status: statusFilter !== 'ALL' ? statusFilter : undefined,
        date: dateFilter || undefined
      })
  });

  const logs: any[] = useMemo(() => kmData?.logs || [], [kmData?.logs]);
  const { sortState: kmSortState, toggleSort: toggleKmSort, sortedRows: sortedLogs } = useTableSort(
    logs,
    {
      dateKey: (l: any) => `${l.dateKey || ''}#${String(l.tripNumber || 1).padStart(4, '0')}`,
      staffName: (l: any) => l.staffName || '',
      totalKm: (l: any) => Number(l.totalKm || 0),
      routeNote: (l: any) => l.routeNote || '',
      status: (l: any) => l.status || '',
      payoutAmount: (l: any) => Number(l.payoutAmount || 0)
    },
    null
  );
  const summary = kmData?.summary || {
    totalKm: 0,
    pendingKm: 0,
    pendingCount: 0,
    approvedUnpaidKm: 0,
    approvedUnpaidCount: 0,
    paidKm: 0,
    paidCount: 0,
    totalPaidAmount: 0
  };

  const parsedTotalKm = parseFloat(travelledKm);
  const calcDistance =
    !isNaN(parsedTotalKm) && parsedTotalKm > 0
      ? Math.round(parsedTotalKm * 100) / 100
      : 0;

  const createMutation = useMutation({
    mutationFn: (payload: any) => api.createKmLog(payload),
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ['kmLogs'] });
      setTravelledKm('');
      setRouteNote('');
      uiAlert(res?.message || 'Trip KM recorded');
    },
    onError: (err: any) => {
      uiAlert(err?.message || 'Failed to record KM trip');
    }
  });

  const reviewMutation = useMutation({
    mutationFn: (payload: { id: string; action: 'APPROVE' | 'REJECT'; rejectionReason?: string }) =>
      api.reviewKmLog(payload.id, { action: payload.action, rejectionReason: payload.rejectionReason }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['kmLogs'] });
      setRejectTargetId(null);
      setRejectReason('');
    },
    onError: (err: any) => {
      uiAlert(err?.message || 'Failed to update KM trip status');
    }
  });

  const approveStaffMutation = useMutation({
    mutationFn: (payload: { branchId?: string; staffId: string; date?: string }) =>
      api.approveStaffKmLogs(payload),
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ['kmLogs'] });
      if (res?.message) uiAlert(res.message);
    },
    onError: (err: any) => {
      uiAlert(err?.message || 'Failed to approve staff KM trips');
    }
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteKmLog(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['kmLogs'] });
    },
    onError: (err: any) => {
      uiAlert(err?.message || 'Failed to delete KM trip');
    }
  });

  const requestDeleteMutation = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason?: string }) => api.requestDeleteKmLog(id, reason),
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ['kmLogs'] });
      uiAlert(res?.message || 'Deletion request submitted for manager approval');
    },
    onError: (err: any) => {
      uiAlert(err?.message || 'Failed to submit deletion request');
    }
  });

  const reviewDeleteMutation = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'APPROVE' | 'REJECT' }) => api.reviewKmDeleteRequest(id, action),
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ['kmLogs'] });
      uiAlert(res?.message || 'Deletion request updated');
    },
    onError: (err: any) => {
      uiAlert(err?.message || 'Failed to process deletion request');
    }
  });

  const payMutation = useMutation({
    mutationFn: (payload: { logIds: string[]; ratePerKm: number; paymentMethod: 'CASH' | 'BANK'; paymentDate: string }) =>
      api.payKmLogs(payload),
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ['kmLogs'] });
      queryClient.invalidateQueries({ queryKey: ['expenses'] });
      queryClient.invalidateQueries({ queryKey: ['dailyLedger'] });
      queryClient.invalidateQueries({ queryKey: ['cashbook'] });
      queryClient.invalidateQueries({ queryKey: ['dashboardMetrics'] });
      setSelectedPayIds({});
      setRatePerKmInput('');
      uiAlert(res?.message || 'Fuel allowance paid and booked in Expenses & Cashbook');
    },
    onError: (err: any) => {
      uiAlert(err?.message || 'Failed to process KM payout');
    }
  });

  const handleSubmitTrip = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBranchId || selectedBranchId === 'ALL' || isReadOnlyBranch) {
      uiAlert('Please select a specific active branch to add a KM trip.');
      return;
    }
    if (isNaN(parsedTotalKm) || parsedTotalKm <= 0) {
      uiAlert('Enter valid travelled KM greater than 0.');
      return;
    }
    createMutation.mutate({
      branchId: selectedBranchId,
      date: tripDate,
      totalKm: Math.round(parsedTotalKm * 100) / 100,
      routeNote: routeNote.trim(),
      staffId: isManagerOrAdmin && formStaffId ? formStaffId : undefined
    });
  };

  const pendingByStaff = useMemo(() => {
    const map = new Map<string, { staffId: string; staffName: string; totalKm: number; totalCount: number; approvableCount: number; deletableSkipped: number }>();
    for (const l of logs) {
      if (l.status !== 'PENDING') continue;
      const sid = String(l.staffId || l.staffName || '');
      const cur = map.get(sid) || {
        staffId: String(l.staffId || ''),
        staffName: l.staffName || 'Staff',
        totalKm: 0,
        totalCount: 0,
        approvableCount: 0,
        deletableSkipped: 0
      };
      cur.totalCount += 1;
      cur.totalKm = Math.round((cur.totalKm + Number(l.totalKm || 0)) * 100) / 100;
      if (l.deletionRequested) cur.deletableSkipped += 1;
      else cur.approvableCount += 1;
      map.set(sid, cur);
    }
    return Array.from(map.values());
  }, [logs]);

  const approvedUnpaidLogs = useMemo(
    () => logs.filter((l: any) => l.status === 'APPROVED'),
    [logs]
  );

  const approvedByStaff = useMemo(() => {
    const map = new Map<string, { staffId: string; staffName: string; trips: any[]; totalKm: number }>();
    for (const l of approvedUnpaidLogs) {
      const sid = String(l.staffId || l.staffName || '');
      const cur = map.get(sid) || {
        staffId: sid,
        staffName: l.staffName || 'Staff',
        trips: [] as any[],
        totalKm: 0
      };
      cur.trips.push(l);
      cur.totalKm = Math.round((cur.totalKm + Number(l.totalKm || 0)) * 100) / 100;
      map.set(sid, cur);
    }
    return Array.from(map.values());
  }, [approvedUnpaidLogs]);

  const selectedApprovedLogs = useMemo(
    () => approvedUnpaidLogs.filter((l: any) => selectedPayIds[String(l._id)]),
    [approvedUnpaidLogs, selectedPayIds]
  );

  const selectedStaffCount = useMemo(
    () => new Set(selectedApprovedLogs.map((l: any) => String(l.staffId || l.staffName || ''))).size,
    [selectedApprovedLogs]
  );

  const selectedTotalKm = useMemo(
    () => Math.round(selectedApprovedLogs.reduce((s: number, l: any) => s + Number(l.totalKm || 0), 0) * 100) / 100,
    [selectedApprovedLogs]
  );

  const parsedRate = parseFloat(ratePerKmInput);
  const previewPayoutAmount =
    selectedTotalKm > 0 && !isNaN(parsedRate) && parsedRate > 0
      ? Math.round(selectedTotalKm * parsedRate)
      : 0;

  const handlePaySelected = async () => {
    if (selectedApprovedLogs.length === 0) {
      uiAlert('Select at least one approved KM trip to pay.');
      return;
    }
    if (isNaN(parsedRate) || parsedRate <= 0) {
      uiAlert('Please enter the ₹ / KM rate.');
      return;
    }
    const ok = await uiConfirm({
      title: 'Confirm KM & Fuel Payout?',
      subtitle: `${selectedApprovedLogs.length} trip(s) • ${selectedTotalKm} km @ ₹${parsedRate}/km`,
      message: `Are you sure you want to pay ₹${previewPayoutAmount.toLocaleString('en-IN')} via ${payoutMethod} on ${payoutDate}?`,
      details: 'This creates an approved Fuel Expense voucher and posts a Cashbook DEBIT outflow.',
      tone: 'warning',
      confirmLabel: 'Yes, Pay Fuel'
    });
    if (!ok) return;
    payMutation.mutate({
      logIds: selectedApprovedLogs.map((l: any) => String(l._id)),
      ratePerKm: parsedRate,
      paymentMethod: payoutMethod,
      paymentDate: payoutDate
    });
  };

  const canAddTrip = Boolean(selectedBranchId && selectedBranchId !== 'ALL' && !isReadOnlyBranch);

  return (
    <div className="space-y-5">
      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="glass-card p-3.5 rounded-2xl">
          <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Pending Approval</p>
          <p className="text-xl font-black text-amber-800 dark:text-amber-300 mt-0.5">{summary.pendingKm} km</p>
          <span className="text-[10px] text-stone-500 font-medium">{summary.pendingCount} trip(s) awaiting review</span>
        </div>
        <div className="glass-card p-3.5 rounded-2xl">
          <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Approved (Unpaid)</p>
          <p className="text-xl font-black text-sky-800 dark:text-sky-300 mt-0.5">{summary.approvedUnpaidKm} km</p>
          <span className="text-[10px] text-stone-500 font-medium">{summary.approvedUnpaidCount} trip(s) ready to pay</span>
        </div>
        <div className="glass-card p-3.5 rounded-2xl">
          <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Paid Fuel KM</p>
          <p className="text-xl font-black text-emerald-700 dark:text-emerald-400 mt-0.5">{summary.paidKm} km</p>
          <span className="text-[10px] text-stone-500 font-medium">{summary.paidCount} settled trip(s)</span>
        </div>
        <div className="glass-card p-3.5 rounded-2xl">
          <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Total Fuel Paid</p>
          <p className="text-xl font-black text-stone-900 dark:text-white mt-0.5">₹{Number(summary.totalPaidAmount || 0).toLocaleString('en-IN')}</p>
          <span className="text-[10px] text-emerald-700 dark:text-emerald-400 font-semibold">Auto-booked to Expenses &amp; Cashbook</span>
        </div>
      </div>

      {/* Add Travel Trip Form (Supports Multiple Trips Per Day) */}
      {(isCollectionStaff || isManagerOrAdmin) && canCreateTripPerm && (
        <form onSubmit={handleSubmitTrip} className="glass-card p-4 sm:p-5 rounded-2xl space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-black text-stone-900 dark:text-white flex items-center gap-2">
                <Gauge className="w-4 h-4 text-[#1f6337] dark:text-[#ecc26a]" />
                <span>Log Field Travel Trip (KM Entry)</span>
              </h3>
              <p className="text-[11px] text-stone-500 dark:text-stone-400">
                Enter how many KM were travelled for the trip. Multiple trips can be entered on the same day.
              </p>
            </div>
            {calcDistance > 0 && (
              <span className="px-3 py-1 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-900 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-700 text-xs font-black font-mono">
                Trip Distance: {calcDistance} km
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs items-end">
            <div>
              <label className="block font-bold text-stone-700 dark:text-stone-300 mb-1">Travel Date *</label>
              <input
                type="date"
                required
                value={tripDate}
                onChange={(e) => setTripDate(e.target.value)}
                className="w-full px-3 py-2 bg-[#f5faf6] dark:bg-[#0f2418] border border-[#cde0d3] dark:border-emerald-800/60 rounded-xl font-bold text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-600"
              />
            </div>

            {isManagerOrAdmin && (
              <div>
                <label className="block font-bold text-stone-700 dark:text-stone-300 mb-1">Field Staff</label>
                <select
                  value={formStaffId}
                  onChange={(e) => setFormStaffId(e.target.value)}
                  className="w-full px-3 py-2 bg-[#f5faf6] dark:bg-[#0f2418] border border-[#cde0d3] dark:border-emerald-800/60 rounded-xl font-bold text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-600"
                >
                  <option value="">Self ({user?.name})</option>
                  {staffList.map((s: any) => (
                    <option key={s._id} value={s._id}>{s.name}</option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label className="block font-bold text-stone-700 dark:text-stone-300 mb-1">Travelled KM *</label>
              <input
                type="number"
                required
                min="0.1"
                step="0.1"
                value={travelledKm}
                onChange={(e) => setTravelledKm(e.target.value)}
                placeholder="e.g. 42"
                className="w-full px-3 py-2 bg-[#f5faf6] dark:bg-[#0f2418] border border-[#cde0d3] dark:border-emerald-800/60 rounded-xl font-mono font-bold text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-600"
              />
            </div>

            <div className={isManagerOrAdmin ? 'lg:col-span-1' : 'lg:col-span-2'}>
              <label className="block font-bold text-stone-700 dark:text-stone-300 mb-1">Route / Purpose Note</label>
              <input
                type="text"
                value={routeNote}
                onChange={(e) => setRouteNote(e.target.value)}
                placeholder="e.g. Morning route / Evening recovery"
                className="w-full px-3 py-2 bg-[#f5faf6] dark:bg-[#0f2418] border border-[#cde0d3] dark:border-emerald-800/60 rounded-xl font-medium text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-600"
              />
            </div>

            <div>
              <button
                type="submit"
                disabled={createMutation.isPending || !canAddTrip || calcDistance <= 0}
                className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 bg-gradient-to-r from-[#1f6337] to-[#164b29] hover:from-[#164b29] hover:to-[#0f381e] text-[#ecc26a] font-black rounded-xl shadow-md transition cursor-pointer disabled:opacity-50"
              >
                <Plus className="w-4 h-4" />
                <span>{createMutation.isPending ? 'Saving...' : 'Submit Trip KM'}</span>
              </button>
            </div>
          </div>

          {!canAddTrip && (
            <p className="text-[11px] font-bold text-amber-800 dark:text-amber-300">
              Select a specific branch from the header dropdown to record a KM trip.
            </p>
          )}
        </form>
      )}

      {/* Staff-Wise Pending KM Approval Bar */}
      {canReviewKm && pendingByStaff.length > 0 && (
        <div className="p-3.5 rounded-2xl bg-amber-50/90 dark:bg-[#173122] border border-amber-300 dark:border-emerald-800/60 space-y-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-black text-amber-950 dark:text-amber-200 flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 text-amber-700 dark:text-amber-400" />
              <span>Pending KM Approval — Staff-Wise</span>
            </span>
            <span className="text-[11px] text-amber-800/90 dark:text-amber-300/80 font-medium">
              Approve all pending trips per staff member in 1 click (or inspect individually below).
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {pendingByStaff.map((st) => (
              <div
                key={st.staffId || st.staffName}
                className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-white dark:bg-[#0f2418] border border-amber-300 dark:border-emerald-700/70 shadow-2xs"
              >
                <button
                  type="button"
                  onClick={() => st.staffId && setStaffFilter(staffFilter === st.staffId ? 'ALL' : st.staffId)}
                  className="font-black text-stone-900 dark:text-amber-100 hover:underline cursor-pointer"
                  title="Click to filter table to this staff"
                >
                  {st.staffName}
                </button>
                <span className="font-mono text-[11px] font-bold text-amber-900 dark:text-amber-300">
                  {st.totalCount} trip{st.totalCount > 1 ? 's' : ''} • {st.totalKm} km
                </span>
                {st.approvableCount > 0 && st.staffId && (
                  <button
                    type="button"
                    disabled={approveStaffMutation.isPending || !canAddTrip}
                    onClick={async () => {
                      if (!canAddTrip) {
                        uiAlert('Select a specific branch in the top bar before bulk-approving.');
                        return;
                      }
                      const ok = await uiConfirm({
                        title: 'Approve Staff KM Trips',
                        subtitle: st.staffName,
                        message: `Approve ${st.approvableCount} pending trip(s) totaling ${st.totalKm} km for ${st.staffName}?`,
                        tone: 'success',
                        confirmLabel: 'Approve Trips'
                      });
                      if (ok) {
                        approveStaffMutation.mutate({
                          branchId: selectedBranchId,
                          staffId: st.staffId,
                          date: dateFilter || undefined
                        });
                      }
                    }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-black cursor-pointer disabled:opacity-50"
                  >
                    <CheckCircle2 className="w-3 h-3" />
                    <span>Approve Staff</span>
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Manager Fuel Payout Action Bar */}
      {canReviewKm && approvedUnpaidLogs.length > 0 && (
        <div className="p-4 rounded-2xl bg-sky-50/90 dark:bg-[#1a222b] border border-sky-300 dark:border-sky-800/60 space-y-3 text-xs">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="space-y-0.5">
              <p className="font-black text-sky-950 dark:text-sky-200 flex items-center gap-1.5">
                <Fuel className="w-4 h-4 text-sky-700 dark:text-sky-400" />
                <span>Disburse Fuel Allowance for Approved KM Trips</span>
              </p>
              <p className="text-[11px] text-sky-900/80 dark:text-sky-300/80">
                Selected: <strong>{selectedApprovedLogs.length}</strong> trip(s) • <strong>{selectedTotalKm} km</strong>
                {selectedStaffCount > 0 && (
                  <span className="ml-1.5 text-sky-900 dark:text-sky-200">
                    ({selectedStaffCount} staff → books {selectedStaffCount} separate Expense voucher{selectedStaffCount > 1 ? 's' : ''})
                  </span>
                )}
                {previewPayoutAmount > 0 && (
                  <span className="ml-2 font-black text-emerald-700 dark:text-emerald-300">
                    → Payable: ₹{previewPayoutAmount.toLocaleString('en-IN')}
                  </span>
                )}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const allSelected = approvedUnpaidLogs.every((l: any) => selectedPayIds[String(l._id)]);
                  if (allSelected) {
                    setSelectedPayIds({});
                  } else {
                    const next: Record<string, boolean> = {};
                    approvedUnpaidLogs.forEach((l: any) => {
                      next[String(l._id)] = true;
                    });
                    setSelectedPayIds(next);
                  }
                }}
                className="px-3 py-1.5 rounded-xl bg-white dark:bg-[#0f2418] border border-sky-300 dark:border-sky-700 font-bold text-sky-900 dark:text-sky-200 cursor-pointer"
              >
                {approvedUnpaidLogs.every((l: any) => selectedPayIds[String(l._id)]) ? 'Unselect All' : 'Select All Approved'}
              </button>

              <input
                type="number"
                min="0.1"
                step="0.1"
                value={ratePerKmInput}
                onChange={(e) => setRatePerKmInput(e.target.value)}
                placeholder="Enter ₹ / KM rate"
                className="w-32 px-3 py-1.5 bg-white dark:bg-[#0f2418] border border-sky-400 dark:border-sky-700 rounded-xl font-mono font-black text-stone-900 dark:text-white focus:outline-none"
              />

              <select
                value={payoutMethod}
                onChange={(e) => setPayoutMethod(e.target.value as 'CASH' | 'BANK')}
                className="px-2.5 py-1.5 bg-white dark:bg-[#0f2418] border border-sky-300 dark:border-sky-700 rounded-xl font-bold text-stone-900 dark:text-white"
              >
                <option value="CASH">CASH</option>
                <option value="BANK">BANK</option>
              </select>

              <input
                type="date"
                value={payoutDate}
                onChange={(e) => setPayoutDate(e.target.value)}
                className="px-2.5 py-1.5 bg-white dark:bg-[#0f2418] border border-sky-300 dark:border-sky-700 rounded-xl font-bold text-stone-900 dark:text-white"
              />

              <button
                type="button"
                onClick={handlePaySelected}
                disabled={payMutation.isPending || selectedApprovedLogs.length === 0 || !(parsedRate > 0)}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-black rounded-xl shadow-sm transition cursor-pointer disabled:opacity-50"
              >
                <Coins className="w-3.5 h-3.5" />
                <span>{payMutation.isPending ? 'Paying...' : 'Pay & Book Expense'}</span>
              </button>
            </div>
          </div>

          {approvedByStaff.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-sky-200 dark:border-sky-800/50">
              <span className="text-[10px] font-black uppercase tracking-wider text-sky-900/80 dark:text-sky-300">
                Select Staff-Wise:
              </span>
              {approvedByStaff.map((st) => {
                const isThisStaffOnly =
                  st.trips.every((t: any) => selectedPayIds[String(t._id)]) &&
                  selectedApprovedLogs.length === st.trips.length;
                return (
                  <button
                    key={st.staffId}
                    type="button"
                    onClick={() => {
                      if (isThisStaffOnly) {
                        setSelectedPayIds({});
                      } else {
                        const next: Record<string, boolean> = {};
                        st.trips.forEach((t: any) => {
                          next[String(t._id)] = true;
                        });
                        setSelectedPayIds(next);
                      }
                    }}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl border text-[11px] font-bold transition cursor-pointer ${
                      isThisStaffOnly
                        ? 'bg-emerald-600 text-white border-emerald-700 shadow-xs'
                        : 'bg-white dark:bg-[#0f2418] text-sky-950 dark:text-sky-200 border-sky-300 dark:border-sky-700 hover:bg-sky-100/70'
                    }`}
                    title={`Select only ${st.staffName}'s approved KM trips to pay separately`}
                  >
                    <span>{st.staffName}</span>
                    <span className={`font-mono text-[10px] ${isThisStaffOnly ? 'text-emerald-100' : 'text-sky-700 dark:text-sky-300'}`}>
                      ({st.trips.length} • {st.totalKm} km)
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Filter Bar + Trips Table */}
      <div className="glass-card rounded-2xl overflow-hidden">
        <div className="p-4 bg-[#edf5ef] dark:bg-[#173122] border-b border-[#cde0d3] dark:border-emerald-800/50 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Fuel className="w-4 h-4 text-[#1f6337] dark:text-[#ecc26a]" />
            <h3 className="text-sm font-black text-stone-900 dark:text-white">
              {embeddedInCashbook ? 'Staff KM & Fuel Ledger' : 'KM Travel Logs'} ({logs.length})
            </h3>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="flex items-center bg-[#dcebe0] dark:bg-[#0f2418] p-1 rounded-xl border border-[#cde0d3] dark:border-emerald-800/50 font-bold">
              {(['ALL', 'PENDING', 'APPROVED', 'PAID', 'REJECTED'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] transition cursor-pointer ${
                    statusFilter === st
                      ? 'bg-[#164b29] dark:bg-[#ecc26a] text-[#ecc26a] dark:text-[#0f2418]'
                      : 'text-stone-600 dark:text-stone-300 hover:text-stone-900'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>

            {isManagerOrAdmin && (
              <div className="flex items-center gap-1 bg-white dark:bg-[#0f2418] border border-[#cde0d3] dark:border-emerald-800/50 rounded-xl px-2 py-1">
                <Filter className="w-3 h-3 text-stone-400" />
                <select
                  value={staffFilter}
                  onChange={(e) => setStaffFilter(e.target.value)}
                  className="bg-transparent font-bold text-stone-800 dark:text-stone-200 focus:outline-none text-xs"
                >
                  <option value="ALL">All Staff</option>
                  {staffList.map((s: any) => (
                    <option key={s._id} value={s._id}>{s.name}</option>
                  ))}
                </select>
              </div>
            )}

            <input
              type="date"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
              className="px-2.5 py-1 bg-white dark:bg-[#0f2418] border border-[#cde0d3] dark:border-emerald-800/50 rounded-xl font-bold text-stone-800 dark:text-stone-200 text-xs"
            />
            {dateFilter && (
              <button
                type="button"
                onClick={() => setDateFilter('')}
                className="text-[11px] font-bold text-[#1f6337] dark:text-[#ecc26a] underline cursor-pointer"
              >
                All Dates
              </button>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#f5faf6] dark:bg-[#142b1d] text-[#164b29] dark:text-[#ecc26a] font-bold uppercase tracking-wider border-b border-[#cde0d3] dark:border-emerald-800/50">
              <tr>
                {isManagerOrAdmin && <th className="px-3 py-3 w-8 text-center">Pay</th>}
                <SortableTh label="Date & Trip #" sortKey="dateKey" sortState={kmSortState} onSort={toggleKmSort} defaultDir="desc" className="py-3" />
                <SortableTh label="Staff" sortKey="staffName" sortState={kmSortState} onSort={toggleKmSort} className="py-3" />
                <SortableTh label="Distance (KM)" sortKey="totalKm" sortState={kmSortState} onSort={toggleKmSort} align="right" defaultDir="desc" className="py-3" />
                <SortableTh label="Route / Notes" sortKey="routeNote" sortState={kmSortState} onSort={toggleKmSort} className="py-3" />
                <SortableTh label="Status" sortKey="status" sortState={kmSortState} onSort={toggleKmSort} className="py-3" />
                <SortableTh label="Rate & Payout" sortKey="payoutAmount" sortState={kmSortState} onSort={toggleKmSort} align="right" defaultDir="desc" className="py-3" />
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#dcebe0] dark:divide-emerald-900/30">
              {isLoading ? (
                <tr>
                  <td colSpan={isManagerOrAdmin ? 8 : 7} className="text-center py-8 text-stone-400">
                    Loading KM travel logs...
                  </td>
                </tr>
              ) : sortedLogs.length > 0 ? (
                sortedLogs.map((l: any) => {
                  const lid = String(l._id);
                  const canSelectPay = isManagerOrAdmin && l.status === 'APPROVED';
                  return (
                    <tr key={lid} className="hover:bg-[#f2f8f4] dark:hover:bg-[#173122]/40 transition">
                      {isManagerOrAdmin && (
                        <td className="px-3 py-3 text-center">
                          {canSelectPay ? (
                            <input
                              type="checkbox"
                              checked={Boolean(selectedPayIds[lid])}
                              onChange={(e) =>
                                setSelectedPayIds((prev) => ({ ...prev, [lid]: e.target.checked }))
                              }
                              className="w-4 h-4 accent-emerald-600 cursor-pointer"
                            />
                          ) : (
                            <span className="text-stone-300">—</span>
                          )}
                        </td>
                      )}
                      <td className="px-4 py-3 font-mono whitespace-nowrap">
                        <span className="font-bold text-stone-900 dark:text-stone-100 block">
                          {String(l.dateKey || '').split('-').reverse().join('/')}
                        </span>
                        <span className="inline-block px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 font-bold text-[10px]">
                          Trip #{l.tripNumber || 1}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-bold text-stone-900 dark:text-stone-100">
                        {l.staffName}
                        {l.branchId?.name && (
                          <span className="block text-[10px] font-medium text-stone-500">{l.branchId.name}</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-black font-mono text-stone-900 dark:text-stone-100 whitespace-nowrap">
                        {l.totalKm} km
                      </td>
                      <td className="px-4 py-3 text-stone-700 dark:text-stone-300 font-medium min-w-[200px] max-w-xs">
                        <span className="bg-[#fcf9f2] dark:bg-[#142b1d] px-2 py-1 rounded border border-[#cde0d3] dark:border-emerald-800/60 text-[10px] leading-tight block whitespace-normal break-words">
                          {l.routeNote || <span className="text-stone-400 italic">—</span>}
                        </span>
                        {l.status === 'REJECTED' && l.rejectionReason && (
                          <span className="block text-[10px] font-bold text-rose-700 mt-1 whitespace-normal break-words">
                            Rejected: {l.rejectionReason}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-col items-start gap-1">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-black border ${
                              l.status === 'PAID'
                                ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                                : l.status === 'APPROVED'
                                ? 'bg-sky-100 text-sky-800 border-sky-300'
                                : l.status === 'REJECTED'
                                ? 'bg-rose-100 text-rose-800 border-rose-300'
                                : 'bg-amber-100 text-amber-900 border-amber-300'
                            }`}
                          >
                            {l.status}
                          </span>
                          {l.status === 'PENDING' && l.deletionRequested && (
                            <span
                              className="px-2 py-0.5 rounded-full text-[9px] font-black bg-rose-100 text-rose-800 border border-rose-300"
                              title={l.deletionReason || 'Deletion requested by staff'}
                            >
                              Delete Requested
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right font-mono whitespace-nowrap">
                        {l.status === 'PAID' ? (
                          <div>
                            <span className="font-black text-emerald-700 block">
                              ₹{Number(l.payoutAmount || 0).toLocaleString('en-IN')}
                            </span>
                            <span className="text-[10px] text-stone-500">
                              @ ₹{l.ratePerKm}/km {l.voucherNumber ? `• ${l.voucherNumber}` : ''}
                            </span>
                          </div>
                        ) : (
                          <span className="text-stone-400">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {canReviewKm && l.status === 'PENDING' && (
                            <>
                              <button
                                type="button"
                                disabled={reviewMutation.isPending}
                                onClick={async () => {
                                  const ok = await uiConfirm({
                                    title: 'Approve KM Trip Log?',
                                    subtitle: `${l.staffName || 'Staff'} • Trip #${l.tripNumber || 1}`,
                                    message: `Are you sure you want to approve ${l.staffName || 'Staff'}'s ${l.totalKm} km trip on ${l.dateKey || ''}?`,
                                    tone: 'info',
                                    confirmLabel: 'Yes, Approve Trip'
                                  });
                                  if (ok) reviewMutation.mutate({ id: lid, action: 'APPROVE' });
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-lg text-[11px] font-bold cursor-pointer"
                              >
                                <CheckCircle2 className="w-3 h-3" /> {reviewMutation.isPending ? 'Approving...' : 'Approve'}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setRejectTargetId(lid);
                                  setRejectReason('');
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-[11px] font-bold cursor-pointer"
                              >
                                <XCircle className="w-3 h-3" /> Reject
                              </button>
                            </>
                          )}
                          {canReviewKm && l.status === 'PENDING' && l.deletionRequested && (
                            <>
                              <button
                                type="button"
                                disabled={reviewDeleteMutation.isPending}
                                onClick={async () => {
                                  const ok = await uiConfirm({
                                    title: 'Approve Trip Deletion',
                                    subtitle: `Trip #${l.tripNumber || 1} • ${l.totalKm} km`,
                                    message: `Approve staff request to permanently delete Trip #${l.tripNumber || 1} (${l.totalKm} km)?`,
                                    details: l.deletionReason ? `Staff Reason: ${l.deletionReason}` : undefined,
                                    tone: 'danger',
                                    confirmLabel: 'Approve Deletion'
                                  });
                                  if (ok) {
                                    reviewDeleteMutation.mutate({ id: lid, action: 'APPROVE' });
                                  }
                                }}
                                className="inline-flex items-center gap-1 px-2 py-1 bg-rose-700 hover:bg-rose-800 disabled:opacity-50 text-white rounded-lg text-[10px] font-black cursor-pointer"
                                title={l.deletionReason || 'Approve staff deletion request'}
                              >
                                <Trash2 className="w-3 h-3" /> {reviewDeleteMutation.isPending ? 'Deleting...' : 'Approve Del'}
                              </button>
                              <button
                                type="button"
                                disabled={reviewDeleteMutation.isPending}
                                onClick={async () => {
                                  const ok = await uiConfirm({
                                    title: 'Keep KM Trip (Reject Deletion)?',
                                    subtitle: `${l.staffName || 'Staff'} • Trip #${l.tripNumber || 1}`,
                                    message: `Reject staff deletion request and keep ${l.totalKm} km trip pending for approval?`,
                                    tone: 'info',
                                    confirmLabel: 'Yes, Keep Trip'
                                  });
                                  if (ok) reviewDeleteMutation.mutate({ id: lid, action: 'REJECT' });
                                }}
                                className="inline-flex items-center gap-1 px-2 py-1 bg-stone-200 hover:bg-stone-300 disabled:opacity-50 text-stone-800 rounded-lg text-[10px] font-bold cursor-pointer"
                                title="Reject deletion request and keep trip pending"
                              >
                                {reviewDeleteMutation.isPending ? 'Updating...' : 'Keep'}
                              </button>
                            </>
                          )}
                          {isManagerOrAdmin && l.status !== 'PAID' && canDeleteKm && !isReadOnlyBranch && (
                            <button
                              type="button"
                              disabled={deleteMutation.isPending}
                              onClick={async () => {
                                const ok = await uiConfirm({
                                  title: 'Delete KM Trip',
                                  subtitle: `Trip #${l.tripNumber || 1} • ${l.totalKm} km`,
                                  message: `Permanently delete Trip #${l.tripNumber || 1} (${l.totalKm} km)? This will be archived in 7-day Deleted Records.`,
                                  tone: 'danger',
                                  confirmLabel: 'Yes, Delete Trip'
                                });
                                if (ok) {
                                  deleteMutation.mutate(lid);
                                }
                              }}
                              className="inline-flex items-center gap-1 p-1.5 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-50 rounded-lg cursor-pointer text-[10px] font-bold"
                              title="Delete Trip"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              {deleteMutation.isPending && <span>Deleting...</span>}
                            </button>
                          )}
                          {!isManagerOrAdmin && canEditKm && !isReadOnlyBranch && l.status === 'PENDING' && !l.deletionRequested && (
                            <button
                              type="button"
                              disabled={requestDeleteMutation.isPending}
                              onClick={async () => {
                                const reason = await uiPrompt({
                                  title: 'Request KM Trip Deletion',
                                  subtitle: `Trip #${l.tripNumber || 1} • ${l.totalKm} km`,
                                  message: `Submit a deletion request for Trip #${l.tripNumber || 1} (${l.totalKm} km) to your Branch Manager.`,
                                  inputLabel: 'Reason for Deletion',
                                  inputType: 'textarea',
                                  placeholder: 'e.g. Wrong odometer reading entered...',
                                  tone: 'warning',
                                  confirmLabel: 'Submit Request'
                                });
                                if (reason === null) return;
                                requestDeleteMutation.mutate({ id: lid, reason: reason.trim() });
                              }}
                              className="inline-flex items-center gap-1 px-2 py-1 bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/40 dark:hover:bg-rose-900/50 text-rose-700 dark:text-rose-300 border border-rose-300 dark:border-rose-800/60 rounded-lg text-[10px] font-bold cursor-pointer"
                              title="Request manager approval to delete this pending trip"
                            >
                              <Trash2 className="w-3 h-3" /> Request Delete
                            </button>
                          )}
                          {!isManagerOrAdmin && l.status === 'PENDING' && l.deletionRequested && (
                            <span
                              className="text-[10px] font-bold text-amber-800 italic"
                              title={l.deletionReason || 'Awaiting manager approval'}
                            >
                              Awaiting Delete Review
                            </span>
                          )}
                          {!isManagerOrAdmin && l.status !== 'PENDING' && (
                            <span className="text-stone-400">—</span>
                          )}
                        </div>
                        {rejectTargetId === lid && (
                          <div className="flex items-center gap-1 mt-1.5 justify-end">
                            <input
                              type="text"
                              value={rejectReason}
                              onChange={(e) => setRejectReason(e.target.value)}
                              placeholder="Reason..."
                              className="w-32 px-2 py-1 text-[11px] bg-white border border-rose-300 rounded-lg"
                            />
                            <button
                              type="button"
                              disabled={reviewMutation.isPending}
                              onClick={() =>
                                reviewMutation.mutate({
                                  id: lid,
                                  action: 'REJECT',
                                  rejectionReason: rejectReason.trim() || 'Rejected by manager'
                                })
                              }
                              className="px-2 py-1 bg-rose-700 disabled:opacity-50 text-white rounded-lg text-[10px] font-black cursor-pointer"
                            >
                              {reviewMutation.isPending ? 'Saving...' : 'OK'}
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={isManagerOrAdmin ? 8 : 7} className="text-center py-8 text-stone-400">
                    No KM trips logged matching the current filters.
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
