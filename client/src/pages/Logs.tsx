import React, { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  ClipboardList,
  Clock,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Undo2,
  XCircle
} from 'lucide-react';
import { api } from '../services/api';
import { useAuth, useBranch } from '../context/appContexts';
import { useDebounce } from '../hooks/useDebounce';
import { extractBranchId, getPageCapabilities } from '../utils/permissions';
import { formatShortLoanNumber, matchesLoanNumberSearch } from '../utils/loanNumber';

export const Logs: React.FC = () => {
  const { user } = useAuth();
  const { selectedBranchId, isReadOnlyBranch } = useBranch();
  const queryClient = useQueryClient();

  const [reqStatusFilter, setReqStatusFilter] = useState<'PENDING' | 'APPROVED' | 'REJECTED' | 'ALL'>('PENDING');
  const [logSearch, setLogSearch] = useState('');
  const debouncedLogSearch = useDebounce(logSearch, 300);
  const [reviewingReq, setReviewingReq] = useState<{ item: any; action: 'APPROVE' | 'REJECT' } | null>(null);
  const [reviewNotes, setReviewNotes] = useState('');

  const logsCaps = getPageCapabilities(user, 'logs', selectedBranchId);
  const isMainAdmin = user?.role === 'MAIN_ADMIN';
  const isAdminRole = isMainAdmin || user?.role === 'BRANCH_ADMIN';
  const isApproverRole = isAdminRole || user?.role === 'BRANCH_MANAGER';
  const canDeleteLog = isMainAdmin && logsCaps.canDelete;

  const { data: requestsData, isLoading: requestsLoading } = useQuery({
    queryKey: ['collectionReversalRequests', selectedBranchId, reqStatusFilter],
    queryFn: () =>
      api.getReversalRequests({
        branchId: selectedBranchId || undefined,
        status: reqStatusFilter
      }),
    refetchInterval: 20000
  });

  const { data: logsData, isLoading: logsLoading } = useQuery({
    queryKey: ['auditLogs', selectedBranchId, debouncedLogSearch.trim()],
    queryFn: () =>
      api.getLogs({
        branchId: selectedBranchId || undefined,
        search: debouncedLogSearch.trim() || undefined,
        limit: 200
      }),
    refetchInterval: 25000
  });

  const requests: any[] = requestsData?.requests || [];
  const rawLogs: any[] = useMemo(() => logsData?.logs || [], [logsData?.logs]);

  const filteredLogs = useMemo(() => {
    const q = logSearch.trim().toLowerCase();
    if (!q) return rawLogs;
    return rawLogs.filter(
      (l) =>
        (l.receiptNumber || '').toLowerCase().includes(q) ||
        matchesLoanNumberSearch(l.loanNumber, q) ||
        (l.customerName || '').toLowerCase().includes(q) ||
        (l.collectorName || '').toLowerCase().includes(q) ||
        (l.requestedByName || '').toLowerCase().includes(q) ||
        (l.approvedByName || '').toLowerCase().includes(q) ||
        (l.groupName || '').toLowerCase().includes(q) ||
        (l.reason || '').toLowerCase().includes(q)
    );
  }, [rawLogs, logSearch]);

  const approveMutation = useMutation({
    mutationFn: ({ id, notes }: { id: string; notes?: string }) => api.approveCollectionReversal(id, notes),
    onSuccess: () => {
      setReviewingReq(null);
      setReviewNotes('');
      queryClient.invalidateQueries({ queryKey: ['collectionReversalRequests'] });
      queryClient.invalidateQueries({ queryKey: ['auditLogs'] });
      queryClient.invalidateQueries({ queryKey: ['dailySheet'] });
      queryClient.invalidateQueries({ queryKey: ['weeklySheet'] });
      queryClient.invalidateQueries({ queryKey: ['dashboardMetrics'] });
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
    },
    onError: (err: any) => alert(err.message || 'Failed to approve deletion request')
  });

  const rejectMutation = useMutation({
    mutationFn: ({ id, notes }: { id: string; notes?: string }) => api.rejectCollectionReversal(id, notes),
    onSuccess: () => {
      setReviewingReq(null);
      setReviewNotes('');
      queryClient.invalidateQueries({ queryKey: ['collectionReversalRequests'] });
      queryClient.invalidateQueries({ queryKey: ['dailySheet'] });
      queryClient.invalidateQueries({ queryKey: ['weeklySheet'] });
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
    },
    onError: (err: any) => alert(err.message || 'Failed to reject deletion request')
  });

  const deleteLogMutation = useMutation({
    mutationFn: (id: string) => api.deleteLog(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['auditLogs'] });
      queryClient.invalidateQueries({ queryKey: ['collectionReversalRequests'] });
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
    },
    onError: (err: any) => alert(err.message || 'Failed to delete log entry')
  });

  const deleteRequestMutation = useMutation({
    mutationFn: (id: string) => api.deleteReversalRequest(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['collectionReversalRequests'] });
      queryClient.invalidateQueries({ queryKey: ['auditLogs'] });
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
    },
    onError: (err: any) => alert(err.message || 'Failed to delete deletion request record')
  });

  const handleDeleteLog = (logItem: any) => {
    if (!canDeleteLog) return;
    if (
      !window.confirm(
        `Permanently delete audit log and linked deletion request record for ${logItem.receiptNumber} (${logItem.customerName})? This cannot be undone.`
      )
    ) {
      return;
    }
    deleteLogMutation.mutate(logItem._id);
  };

  const handleDeleteRequest = (reqItem: any) => {
    if (!canDeleteLog) return;
    if (
      !window.confirm(
        `Permanently delete collection deletion request ${reqItem.receiptNumber} (${reqItem.customerName}) and any linked audit log? This cannot be undone.`
      )
    ) {
      return;
    }
    deleteRequestMutation.mutate(reqItem._id);
  };

  const canActOnRequest = (reqItem: any) => {
    if (!isApproverRole || reqItem.status !== 'PENDING') return false;
    if (user?.role === 'MAIN_ADMIN') return true;
    if (isReadOnlyBranch) return false;
    const myBranchId = extractBranchId(user?.branchId) || extractBranchId((user as any)?.branch);
    const reqBranchId = extractBranchId(reqItem.branchId);
    if (!myBranchId || !reqBranchId || myBranchId !== reqBranchId) return false;
    const colCaps = getPageCapabilities(user, 'collections', reqBranchId);
    return (
      (user?.role === 'BRANCH_MANAGER' && colCaps.canEdit) ||
      logsCaps.canEdit ||
      colCaps.canDelete
    );
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-black text-stone-900 dark:text-amber-100 flex items-center gap-2">
            <ClipboardList className="w-6 h-6 text-amber-600 dark:text-amber-400" />
            <span>Collection Deletion Requests & Audit Logs</span>
          </h1>
          <p className="text-xs text-stone-600 dark:text-stone-400 font-medium mt-0.5">
            Review staff deletion requests, delete approved receipts cleanly without reversal traces, and inspect immutable logs
          </p>
        </div>

        <div
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-bold self-start sm:self-auto ${
            canDeleteLog
              ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
              : 'bg-amber-50 dark:bg-[#13291c] border-[#cde0d3] dark:border-[#244733] text-amber-900 dark:text-amber-300'
          }`}
        >
          {canDeleteLog ? <ShieldCheck className="w-4 h-4" /> : <ShieldAlert className="w-4 h-4" />}
          <span>{canDeleteLog ? 'Main Admin Mode (Can Delete Logs)' : 'View-Only Audit Policy (Main Admin Delete Only)'}</span>
        </div>
      </div>

      {/* SECTION 1: Pending Collection Reversal / Deletion Requests */}
      <div className="bg-white/90 dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-2xl shadow-xs p-4 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#cde0d3] dark:border-[#244733] pb-3">
          <div>
            <h2 className="text-sm sm:text-base font-black text-stone-900 dark:text-amber-100 flex items-center gap-2">
              <Undo2 className="w-4 h-4 text-rose-600 dark:text-rose-400" />
              <span>Collection Deletion Approval Queue</span>
            </h2>
            <p className="text-[11px] text-stone-500 dark:text-stone-400 mt-0.5">
              Approving removes the collection receipt & cash ledger entry completely and restores the customer installment.
            </p>
          </div>

          <div className="flex items-center gap-1 bg-[#edf5ef] dark:bg-[#163322] p-1 rounded-xl border border-[#cde0d3] dark:border-[#244733] self-start sm:self-auto">
            {(['PENDING', 'APPROVED', 'REJECTED', 'ALL'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setReqStatusFilter(st)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                  reqStatusFilter === st
                    ? 'bg-[#1f6337] dark:bg-emerald-600/35 text-white dark:!text-[#ecc26a] border border-transparent dark:border-[#ecc26a]/40 shadow-xs'
                    : 'text-stone-700 dark:text-stone-300 hover:bg-white/60 dark:hover:bg-[#1c3b29]'
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        </div>

        {requestsLoading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {[0, 1].map((idx) => (
              <div key={idx} className="glass-skeleton p-3.5 rounded-xl space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="space-y-1.5 flex-1">
                    <div className="flex items-center gap-2">
                      <div className="h-4 w-28 bg-stone-300 dark:bg-stone-700 rounded" />
                      <div className="h-4 w-16 bg-rose-500/20 rounded" />
                      <div className="h-4 w-12 bg-stone-200 dark:bg-stone-800 rounded" />
                    </div>
                    <div className="h-3.5 w-44 max-w-full bg-stone-300/80 dark:bg-stone-700 rounded" />
                    <div className="h-3 w-56 max-w-full bg-stone-200 dark:bg-stone-800 rounded" />
                  </div>
                  <div className="h-5 w-16 bg-emerald-500/20 rounded-lg shrink-0" />
                </div>
                <div className="h-8 bg-stone-200/70 dark:bg-stone-800/70 rounded-lg" />
              </div>
            ))}
          </div>
        ) : requests.length === 0 ? (
          <div className="py-6 text-center text-xs text-stone-500 dark:text-stone-400">
            No {reqStatusFilter !== 'ALL' ? reqStatusFilter.toLowerCase() : ''} collection deletion requests found.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {requests.map((r: any) => {
              const payDateStr = r.paymentDate ? new Date(r.paymentDate).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' }) : '-';
              const reqDateStr = r.createdAt
                ? new Date(r.createdAt).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })
                : '-';
              return (
                <div
                  key={r._id}
                  className="p-3.5 rounded-xl border border-[#cde0d3] dark:border-[#244733] bg-[#ffffff] dark:bg-[#173122] space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono text-xs font-black text-stone-900 dark:text-amber-200">
                          {r.receiptNumber || 'No Receipt'}
                        </span>
                        <span className="text-xs font-black text-rose-700 dark:text-rose-400">
                          ₹{Number(r.amount || 0).toLocaleString('en-IN')}
                        </span>
                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-stone-100 dark:bg-[#173122] border border-stone-200 dark:border-[#244733] text-stone-700 dark:text-stone-300">
                          {r.paymentMethod || 'CASH'}
                        </span>
                      </div>
                      <p className="text-xs font-bold text-stone-900 dark:text-stone-100 mt-1">
                        {r.customerName} {r.customerPhone ? `• ${r.customerPhone}` : ''}
                      </p>
                      <p className="text-[11px] text-stone-500 dark:text-stone-400">
                        Loan: <span title={r.loanNumber} className="font-mono font-bold">{formatShortLoanNumber(r.loanNumber)}</span>
                        {r.groupName ? ` • ${r.groupName}${r.groupCode ? ` (#${r.groupCode})` : ''}` : ''}
                        {r.installmentNumber ? ` • Inst. #${r.installmentNumber}` : ''}
                      </p>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <span
                        className={`px-2 py-0.5 rounded-lg text-[10px] font-black shrink-0 ${
                          r.status === 'PENDING'
                            ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border border-amber-300 dark:border-amber-700'
                            : r.status === 'APPROVED'
                            ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-700'
                            : 'bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300 border border-rose-300 dark:border-rose-700'
                        }`}
                      >
                        {r.status}
                      </span>
                      {canDeleteLog && r.status !== 'PENDING' && (
                        <button
                          type="button"
                          disabled={deleteRequestMutation.isPending}
                          onClick={() => handleDeleteRequest(r)}
                          className="p-1 rounded-lg bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/40 dark:hover:bg-rose-950/70 text-rose-700 dark:text-rose-300 border border-rose-300 dark:border-rose-800 cursor-pointer transition"
                          title="Main Admin only: delete request & linked log"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="p-2.5 rounded-lg bg-[#edf5ef] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] text-[11px] space-y-1">
                    <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-stone-700 dark:text-stone-300">
                      <span><strong>Collected By:</strong> {r.collectorName || '-'}</span>
                      <span><strong>Paid On:</strong> {payDateStr}</span>
                    </div>
                    <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-stone-700 dark:text-stone-300">
                      <span><strong>Requested By:</strong> {r.requestedByName} ({reqDateStr})</span>
                    </div>
                    <p className="text-rose-800 dark:text-rose-300 font-semibold">
                      <strong>Reason:</strong> {r.reason}
                    </p>
                    {r.reviewedByName && (
                      <p className="text-stone-600 dark:text-stone-400">
                        <strong>{r.status === 'APPROVED' ? 'Approved' : 'Rejected'} By:</strong> {r.reviewedByName}
                        {r.reviewNotes ? ` — "${r.reviewNotes}"` : ''}
                      </p>
                    )}
                  </div>

                  {canActOnRequest(r) && (
                    <div className="flex items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setReviewNotes('');
                          setReviewingReq({ item: r, action: 'REJECT' });
                        }}
                        className="inline-flex items-center gap-1 px-3 py-1.5 bg-white dark:bg-[#0d1d14] hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-300 dark:border-rose-800 rounded-xl text-xs font-bold cursor-pointer transition"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>Reject</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setReviewNotes('');
                          setReviewingReq({ item: r, action: 'APPROVE' });
                        }}
                        className="inline-flex items-center gap-1 px-3 py-1.5 bg-emerald-700 hover:bg-emerald-600 text-white rounded-xl text-xs font-bold cursor-pointer transition shadow-xs"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Approve & Delete Receipt</span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* SECTION 2: Immutable Audit Log History */}
      <div className="bg-white/90 dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-2xl shadow-xs p-4 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#cde0d3] dark:border-[#244733] pb-3">
          <div>
            <h2 className="text-sm sm:text-base font-black text-stone-900 dark:text-amber-100 flex items-center gap-2">
              <Clock className="w-4 h-4 text-amber-600 dark:text-amber-400" />
              <span>Audit Log History ({filteredLogs.length})</span>
            </h2>
            <p className="text-[11px] text-stone-500 dark:text-stone-400 mt-0.5">
              Records who requested, who approved, collector & customer details, installment changes, and deleted receipts.
            </p>
          </div>

          <div className="relative w-full sm:w-72">
            <Search className="w-3.5 h-3.5 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={logSearch}
              onChange={(e) => setLogSearch(e.target.value)}
              placeholder="Search receipt, customer, staff, approver..."
              className="w-full pl-8 pr-3 py-1.5 bg-[#edf5ef] dark:bg-[#163322] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-medium text-stone-800 dark:text-stone-100 focus:outline-none focus:border-emerald-600"
            />
          </div>
        </div>

        {logsLoading ? (
          <div className="space-y-3">
            {[0, 1, 2, 3].map((idx) => (
              <div key={idx} className="glass-skeleton p-4 rounded-xl space-y-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <div className="h-5 w-32 bg-rose-500/20 rounded-md" />
                  <div className="h-4 w-24 bg-stone-300 dark:bg-stone-700 rounded" />
                  <div className="h-4 w-16 bg-emerald-500/20 rounded" />
                </div>
                <div className="h-3.5 w-72 max-w-full bg-stone-200 dark:bg-stone-800 rounded" />
                <div className="h-3 w-52 max-w-full bg-stone-200/70 dark:bg-stone-800/70 rounded" />
              </div>
            ))}
          </div>
        ) : filteredLogs.length === 0 ? (
          <div className="py-10 text-center text-xs text-stone-500 dark:text-stone-400">
            No audit log records found.
          </div>
        ) : (
          <div className="space-y-3">
            {filteredLogs.map((log: any) => {
              const logTime = log.createdAt
                ? new Date(log.createdAt).toLocaleString('en-IN', {
                    day: '2-digit',
                    month: 'short',
                    year: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                    timeZone: 'Asia/Kolkata'
                  })
                : '-';
              const payDate = log.paymentDate ? new Date(log.paymentDate).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' }) : '-';
              return (
                <div
                  key={log._id}
                  className="p-4 rounded-xl border border-[#cde0d3] dark:border-[#244733] bg-[#ffffff] dark:bg-[#173122] space-y-2.5"
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="px-2 py-0.5 rounded-md bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300 text-[10px] font-black border border-rose-300/70 dark:border-rose-800">
                          {log.actionType || 'COLLECTION_DELETED'}
                        </span>
                        <span className="font-mono text-xs font-black text-stone-900 dark:text-amber-200">
                          {log.receiptNumber}
                        </span>
                        <span className="text-xs font-black text-stone-900 dark:text-amber-100">
                          ₹{Number(log.amount || 0).toLocaleString('en-IN')}
                        </span>
                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[#edf5ef] dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733] text-stone-700 dark:text-amber-300">
                          {log.branchName || log.branchCode || 'Branch'}
                        </span>
                        <span className="text-[11px] text-stone-500 dark:text-stone-400">{logTime}</span>
                      </div>
                      <p className="text-xs text-stone-800 dark:text-stone-200 font-bold">
                        {log.customerName}
                        {log.customerCode ? ` (${log.customerCode})` : ''}
                        {log.customerPhone ? ` • ${log.customerPhone}` : ''}
                        {log.loanNumber ? <> • Loan <span title={log.loanNumber}>{formatShortLoanNumber(log.loanNumber)}</span></> : ''}
                        {log.groupName ? ` • ${log.groupName}` : ''}
                      </p>
                    </div>

                    {canDeleteLog && (
                      <button
                        type="button"
                        disabled={deleteLogMutation.isPending}
                        onClick={() => handleDeleteLog(log)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/40 dark:hover:bg-rose-950/70 text-rose-700 dark:text-rose-300 border border-rose-300 dark:border-rose-800 rounded-xl text-[11px] font-bold cursor-pointer transition self-end sm:self-start shrink-0"
                        title="Main Admin only: permanently delete log & linked request"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Delete Log</span>
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] bg-[#edf5ef] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] p-2.5 rounded-xl">
                    <div>
                      <span className="text-stone-500 dark:text-stone-400 block font-semibold">Collection Staff</span>
                      <span className="font-bold text-stone-900 dark:text-stone-100">
                        {log.collectorName || '-'} ({log.paymentMethod || 'CASH'} • {payDate})
                      </span>
                    </div>
                    <div>
                      <span className="text-stone-500 dark:text-stone-400 block font-semibold">Requested By</span>
                      <span className="font-bold text-stone-900 dark:text-stone-100">
                        {log.requestedByName} {log.requestedByRole ? `(${log.requestedByRole})` : ''}
                      </span>
                    </div>
                    <div>
                      <span className="text-stone-500 dark:text-stone-400 block font-semibold">Approved By</span>
                      <span className="font-bold text-emerald-800 dark:text-emerald-300">
                        {log.approvedByName} {log.approvedByRole ? `(${log.approvedByRole})` : ''}
                      </span>
                    </div>
                  </div>

                  {Array.isArray(log.installmentDetails) && log.installmentDetails.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {log.installmentDetails.map((inst: any, i: number) => (
                        <span
                          key={i}
                          className="px-2 py-0.5 rounded-lg text-[10px] font-bold bg-amber-50 dark:bg-[#173122] text-amber-950 dark:text-amber-300 border border-[#cde0d3] dark:border-[#244733]"
                        >
                          {inst.installmentNumber ? `Inst. #${inst.installmentNumber}` : 'Installment'} • Reverted ₹
                          {Number(inst.revertedAmount || 0).toLocaleString('en-IN')} → {inst.restoredStatus || 'PENDING'}
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="text-xs space-y-0.5">
                    <p className="text-stone-800 dark:text-stone-200 font-medium">
                      <strong>Changes:</strong> {log.changesSummary}
                    </p>
                    {log.reason && (
                      <p className="text-stone-600 dark:text-stone-400 text-[11px]">
                        <strong>Reason:</strong> {log.reason}
                      </p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Approve / Reject Confirmation Modal */}
      {reviewingReq && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/75 p-4">
          <div className="bg-[#ffffff] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl">
            <h3 className="text-base font-black text-stone-900 dark:text-amber-100">
              {reviewingReq.action === 'APPROVE'
                ? 'Approve & Permanently Delete Receipt'
                : 'Reject Deletion Request'}
            </h3>
            <div className="p-3 rounded-xl bg-[#edf5ef] dark:bg-[#163322] border border-[#cde0d3] dark:border-[#244733] text-xs space-y-1">
              <p className="font-bold text-stone-900 dark:text-amber-200">
                {reviewingReq.item.receiptNumber} • ₹{Number(reviewingReq.item.amount || 0).toLocaleString('en-IN')}
              </p>
              <p className="text-stone-700 dark:text-stone-300">
                {reviewingReq.item.customerName} (<span title={reviewingReq.item.loanNumber}>{formatShortLoanNumber(reviewingReq.item.loanNumber)}</span>)
              </p>
              <p className="text-rose-700 dark:text-rose-300 font-semibold">
                Reason: {reviewingReq.item.reason}
              </p>
            </div>
            {reviewingReq.action === 'APPROVE' && (
              <p className="text-[11px] text-rose-700 dark:text-rose-300 font-semibold">
                This will permanently delete the collection receipt and cashbook ledger entry (leaving zero receipt trace), restore the installment as unpaid, and create an immutable audit log entry.
              </p>
            )}
            <div>
              <label className="block text-xs font-bold text-stone-700 dark:text-stone-300 mb-1">
                Reviewer Note (Optional)
              </label>
              <input
                type="text"
                value={reviewNotes}
                onChange={(e) => setReviewNotes(e.target.value)}
                placeholder="Optional note for staff..."
                className="w-full px-3 py-2 bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-medium text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-600"
              />
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setReviewingReq(null)}
                className="px-3.5 py-2 rounded-xl border border-[#cde0d3] dark:border-[#244733] text-xs font-bold text-stone-700 dark:text-stone-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={approveMutation.isPending || rejectMutation.isPending}
                onClick={() => {
                  if (reviewingReq.action === 'APPROVE') {
                    approveMutation.mutate({ id: reviewingReq.item._id, notes: reviewNotes });
                  } else {
                    rejectMutation.mutate({ id: reviewingReq.item._id, notes: reviewNotes });
                  }
                }}
                className={`px-4 py-2 rounded-xl text-xs font-black text-white cursor-pointer transition disabled:opacity-50 ${
                  reviewingReq.action === 'APPROVE' ? 'bg-emerald-700 hover:bg-emerald-600' : 'bg-rose-700 hover:bg-rose-600'
                }`}
              >
                {reviewingReq.action === 'APPROVE'
                  ? approveMutation.isPending
                    ? 'Deleting & Logging...'
                    : 'Confirm Approve & Delete'
                  : rejectMutation.isPending
                  ? 'Rejecting...'
                  : 'Confirm Reject'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
