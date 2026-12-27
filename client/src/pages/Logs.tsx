import React, { useEffect, useMemo, useState } from 'react';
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
import { formatCustomerIdIfCanonical, formatShortCustomerId, formatShortGroupCode, formatShortLoanNumber, matchesLoanNumberSearch } from '../utils/loanNumber';
import { uiConfirm, uiAlert } from '../utils/uiConfirm';
import { SortableTh } from '../components/SortableTh';
import { sortRowsByKey, SortDirection, SortState } from '../utils/tableSort';
import { DbBackupStatusPill } from '../components/DbBackupStatusPill';

export const Logs: React.FC = () => {
  const { user } = useAuth();
  const { selectedBranchId, isReadOnlyBranch } = useBranch();
  const queryClient = useQueryClient();

  const [reqStatusFilter, setReqStatusFilter] = useState<'PENDING' | 'APPROVED' | 'REJECTED' | 'ALL' | 'DB_LOGS' | 'DELETED_7D' | 'SECURITY_7D'>('PENDING');
  const [dbSubFilter, setDbSubFilter] = useState<'ALL' | 'EDITS' | 'DELETES'>('ALL');
  const [secEventFilter, setSecEventFilter] = useState<string>('ALL');
  const [secSearch, setSecSearch] = useState('');
  const debouncedSecSearch = useDebounce(secSearch, 300);
  const [secPage, setSecPage] = useState(1);
  const isDbLogsMode = reqStatusFilter === 'DB_LOGS';
  const isDeleted7dMode = reqStatusFilter === 'DELETED_7D';
  const isSecurity7dMode = reqStatusFilter === 'SECURITY_7D';
  const isReversalMode = !isDbLogsMode && !isDeleted7dMode && !isSecurity7dMode;
  const [logSearch, setLogSearch] = useState('');
  const debouncedLogSearch = useDebounce(logSearch, 300);
  const [delSourceFilter, setDelSourceFilter] = useState('ALL');
  const [delSearch, setDelSearch] = useState('');
  const debouncedDelSearch = useDebounce(delSearch, 300);
  const [delPage, setDelPage] = useState(1);
  const [delSort, setDelSort] = useState<SortState<'sourcePage' | 'recordLabel' | 'amount' | 'details' | 'deletedByName' | 'deletedAt'> | null>(null);
  const toggleDelSort = (
    key: 'sourcePage' | 'recordLabel' | 'amount' | 'details' | 'deletedByName' | 'deletedAt',
    defaultDir: SortDirection = 'asc'
  ) => {
    setDelSort((prev) =>
      prev && prev.key === key
        ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: defaultDir }
    );
  };
  const [viewingDeletedItem, setViewingDeletedItem] = useState<any | null>(null);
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
        status: isReversalMode ? reqStatusFilter : 'ALL'
      }),
    enabled: isReversalMode,
    refetchInterval: 5 * 60 * 1000
  });

  const [logPage, setLogPage] = useState(1);
  const logLimit = 50;

  useEffect(() => {
    setLogPage(1);
  }, [selectedBranchId, debouncedLogSearch, reqStatusFilter, dbSubFilter]);

  useEffect(() => {
    setDelPage(1);
  }, [selectedBranchId, delSourceFilter, debouncedDelSearch]);

  useEffect(() => {
    setSecPage(1);
  }, [secEventFilter, debouncedSecSearch]);

  const { data: logsData, isLoading: logsLoading } = useQuery({
    queryKey: ['auditLogs', selectedBranchId, debouncedLogSearch.trim(), logPage, logLimit, isDbLogsMode ? 'DB_LOGS' : 'REVERSAL', dbSubFilter],
    queryFn: () =>
      api.getLogs({
        branchId: selectedBranchId || undefined,
        search: debouncedLogSearch.trim() || undefined,
        category: isDbLogsMode ? 'DB_LOGS' : 'REVERSAL',
        subType: isDbLogsMode ? dbSubFilter : undefined,
        page: logPage,
        limit: logLimit
      }),
    enabled: !isDeleted7dMode && !isSecurity7dMode,
    refetchInterval: 5 * 60 * 1000
  });

  const { data: securityLogsData, isLoading: securityLogsLoading } = useQuery({
    queryKey: ['securityAuditLogs', secEventFilter, debouncedSecSearch.trim(), secPage],
    queryFn: () =>
      api.getSecurityLogs({
        eventType: secEventFilter !== 'ALL' ? secEventFilter : undefined,
        search: debouncedSecSearch.trim() || undefined,
        page: secPage,
        limit: 50
      }),
    enabled: isSecurity7dMode && isMainAdmin,
    refetchInterval: 5 * 60 * 1000
  });

  const securityLogsList: any[] = securityLogsData?.logs || [];
  const secPagination = securityLogsData?.pagination || { page: 1, limit: 50, total: securityLogsList.length, pages: 1 };

  const { data: deletedData, isLoading: deletedLoading } = useQuery({
    queryKey: ['deletedRecords7d', selectedBranchId, delSourceFilter, debouncedDelSearch.trim(), delPage],
    queryFn: () =>
      api.getDeletedRecords({
        branchId: selectedBranchId || undefined,
        sourcePage: delSourceFilter !== 'ALL' ? delSourceFilter : undefined,
        search: debouncedDelSearch.trim() || undefined,
        page: delPage,
        limit: 50
      }),
    enabled: isDeleted7dMode,
    refetchInterval: 5 * 60 * 1000
  });

  const deletedRecords: any[] = deletedData?.records || [];
  const delPagination = deletedData?.pagination || { page: 1, limit: 50, total: deletedRecords.length, pages: 1 };

  const requests: any[] = requestsData?.requests || [];
  const rawLogs: any[] = useMemo(() => logsData?.logs || [], [logsData?.logs]);
  const logPagination = logsData?.pagination || { page: 1, limit: 50, total: rawLogs.length, pages: 1 };

  const filteredLogs = useMemo(() => {
    const q = logSearch.trim().toLowerCase();
    if (!q) return rawLogs;
    return rawLogs.filter(
      (l) =>
        (l.receiptNumber || '').toLowerCase().includes(q) ||
        matchesLoanNumberSearch(l.loanNumber, q) ||
        (l.entityLabel || '').toLowerCase().includes(q) ||
        (l.entityType || '').toLowerCase().includes(q) ||
        (l.actionType || '').toLowerCase().includes(q) ||
        (l.changesSummary || '').toLowerCase().includes(q) ||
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
    onError: (err: any) => uiAlert(err.message || 'Failed to approve deletion request')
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
    onError: (err: any) => uiAlert(err.message || 'Failed to reject deletion request')
  });

  const deleteLogMutation = useMutation({
    mutationFn: (id: string) => api.deleteLog(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['auditLogs'] });
      queryClient.invalidateQueries({ queryKey: ['collectionReversalRequests'] });
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
    },
    onError: (err: any) => uiAlert(err.message || 'Failed to delete log entry')
  });

  const deleteRequestMutation = useMutation({
    mutationFn: (id: string) => api.deleteReversalRequest(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['collectionReversalRequests'] });
      queryClient.invalidateQueries({ queryKey: ['auditLogs'] });
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
    },
    onError: (err: any) => uiAlert(err.message || 'Failed to delete deletion request record')
  });

  const handleDeleteLog = async (logItem: any) => {
    if (!canDeleteLog) return;
    const ok = await uiConfirm({
      title: 'Delete Audit Log Entry',
      subtitle: logItem.receiptNumber || logItem.entityLabel || 'Audit Log',
      message: `Permanently delete audit log and linked deletion request record for ${logItem.receiptNumber || logItem.entityLabel || 'this entry'}${logItem.customerName ? ` (${logItem.customerName})` : ''}?`,
      details: 'This action cannot be undone.',
      tone: 'danger',
      confirmLabel: 'Yes, Delete Log'
    });
    if (!ok) return;
    deleteLogMutation.mutate(logItem._id);
  };

  const handleDeleteRequest = async (reqItem: any) => {
    if (!canDeleteLog) return;
    const ok = await uiConfirm({
      title: 'Delete Reversal Request',
      subtitle: reqItem.receiptNumber || 'Collection Reversal',
      message: `Permanently delete collection deletion request ${reqItem.receiptNumber} (${reqItem.customerName}) and any linked audit log?`,
      details: 'This action cannot be undone.',
      tone: 'danger',
      confirmLabel: 'Yes, Delete Request'
    });
    if (!ok) return;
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

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          {isMainAdmin && <DbBackupStatusPill />}
          <div
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-bold ${
              canDeleteLog
                ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
                : 'bg-amber-50 dark:bg-[#13291c] border-[#cde0d3] dark:border-[#244733] text-amber-900 dark:text-amber-300'
            }`}
          >
            {canDeleteLog ? <ShieldCheck className="w-4 h-4" /> : <ShieldAlert className="w-4 h-4" />}
            <span>{canDeleteLog ? 'Main Admin Mode (Can Delete Logs)' : 'View-Only Audit Policy (Main Admin Delete Only)'}</span>
          </div>
        </div>
      </div>

      {/* SECTION 1: Pending Collection Reversal / Deletion Requests */}
      <div className="bg-white/90 dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-2xl shadow-xs p-4 space-y-4">
        <div className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${isReversalMode ? 'border-b border-[#cde0d3] dark:border-[#244733] pb-3' : ''}`}>
          <div>
            <h2 className="text-sm sm:text-base font-black text-stone-900 dark:text-amber-100 flex items-center gap-2">
              <Undo2 className="w-4 h-4 text-rose-600 dark:text-rose-400" />
              <span>Collection Deletion Approval Queue</span>
            </h2>
            <p className="text-[11px] text-stone-500 dark:text-stone-400 mt-0.5">
              Approving removes the collection receipt & cash ledger entry completely and restores the customer installment.
            </p>
          </div>

          <div className="flex items-center gap-1 bg-[#edf5ef] dark:bg-[#163322] p-1 rounded-xl border border-[#cde0d3] dark:border-[#244733] self-start sm:self-auto flex-wrap">
            {([
              'PENDING',
              'APPROVED',
              'REJECTED',
              'ALL',
              'DB_LOGS',
              'DELETED_7D',
              ...(isMainAdmin ? (['SECURITY_7D'] as const) : [])
            ] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setReqStatusFilter(st)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                  reqStatusFilter === st
                    ? st === 'DB_LOGS'
                      ? 'bg-sky-700 text-white shadow-xs'
                      : st === 'DELETED_7D'
                        ? 'bg-rose-700 text-white shadow-xs'
                        : st === 'SECURITY_7D'
                          ? 'bg-indigo-700 text-white shadow-xs'
                          : 'bg-[#1f6337] dark:bg-emerald-600/35 text-white dark:!text-[#ecc26a] border border-transparent dark:border-[#ecc26a]/40 shadow-xs'
                    : st === 'DB_LOGS'
                      ? 'text-sky-800 dark:text-sky-300 hover:bg-sky-50 dark:hover:bg-sky-950/40'
                      : st === 'DELETED_7D'
                        ? 'text-rose-800 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40'
                        : st === 'SECURITY_7D'
                          ? 'text-indigo-800 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40'
                          : 'text-stone-700 dark:text-stone-300 hover:bg-white/60 dark:hover:bg-[#1c3b29]'
                }`}
              >
                {st === 'DB_LOGS' ? 'DB LOGS' : st === 'DELETED_7D' ? 'DELETED ARCHIVE' : st === 'SECURITY_7D' ? 'SECURITY (7D)' : st}
              </button>
            ))}
          </div>
        </div>

        {!isReversalMode ? null : requestsLoading ? (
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
                        {r.groupName ? ` • ${r.groupName}${r.groupCode ? ` (${formatShortGroupCode(r.groupCode)})` : ''}` : ''}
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
                          className="inline-flex items-center gap-1 p-1 rounded-lg bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/40 dark:hover:bg-rose-950/70 text-rose-700 dark:text-rose-300 border border-rose-300 dark:border-rose-800 cursor-pointer transition disabled:opacity-50 text-[10px] font-bold"
                          title="Main Admin only: delete request & linked log"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          {deleteRequestMutation.isPending && <span>Deleting...</span>}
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

      {/* SECTION 2: Immutable Audit Log History OR Permanent Deleted Records Table */}
      {isDeleted7dMode ? (
        <div className="bg-white/90 dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-2xl shadow-xs p-4 space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-[#cde0d3] dark:border-[#244733] pb-3">
            <div>
              <h2 className="text-sm sm:text-base font-black text-stone-900 dark:text-amber-100 flex items-center gap-2">
                <Trash2 className="w-4 h-4 text-rose-600 dark:text-rose-400" />
                <span>Deleted Records Archive ({delPagination.total})</span>
              </h2>
              <p className="text-[11px] text-stone-500 dark:text-stone-400 mt-0.5">
                Permanent archive of records deleted across all pages (snapshots preserved permanently).
              </p>
            </div>

            <div className="flex items-center gap-2 flex-nowrap">
              <select
                value={delSourceFilter}
                onChange={(e) => setDelSourceFilter(e.target.value)}
                className="px-2.5 py-1.5 bg-[#edf5ef] dark:bg-[#163322] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-bold text-stone-800 dark:text-stone-100 focus:outline-none focus:border-emerald-600 shrink-0"
              >
                <option value="ALL">All Pages</option>
                <option value="Master Data">Master Data</option>
                <option value="Loans">Loans</option>
                <option value="Customers">Customers</option>
                <option value="Groups">Groups</option>
                <option value="Collections">Collections</option>
                <option value="Expenses">Expenses</option>
                <option value="Transfers">Transfers</option>
                <option value="Cashbook">Cashbook</option>
                <option value="KM Tracker">KM Tracker</option>
                <option value="Loan Enquiries">Loan Enquiries</option>
                <option value="Loan Tiers">Loan Tiers</option>
                <option value="Branches">Branches</option>
                <option value="Staff">Staff</option>
                <option value="Logs">Logs</option>
              </select>

              <div className="relative w-48 sm:w-56 shrink-0">
                <Search className="w-3.5 h-3.5 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={delSearch}
                  onChange={(e) => setDelSearch(e.target.value)}
                  placeholder="Search deleted record..."
                  className="w-full pl-8 pr-3 py-1.5 bg-[#edf5ef] dark:bg-[#163322] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-medium text-stone-800 dark:text-stone-100 focus:outline-none focus:border-emerald-600"
                />
              </div>
            </div>
          </div>

          {deletedLoading ? (
            <div className="py-10 text-center text-xs text-stone-500 dark:text-stone-400">
              Loading deleted archive...
            </div>
          ) : deletedRecords.length === 0 ? (
            <div className="py-10 text-center text-xs text-stone-500 dark:text-stone-400">
              No deleted records found.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-[#cde0d3] dark:border-[#244733]">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#edf5ef] dark:bg-[#163322] text-[10px] font-black uppercase tracking-wider text-stone-600 dark:text-amber-300 border-b border-[#cde0d3] dark:border-[#244733]">
                  <tr>
                    <th className="px-3 py-2.5">#</th>
                    <SortableTh label="Page / Type" sortKey="sourcePage" sortState={delSort} onSort={toggleDelSort} className="!px-3 !py-2.5" />
                    <SortableTh label="Deleted Record" sortKey="recordLabel" sortState={delSort} onSort={toggleDelSort} className="!px-3 !py-2.5" />
                    <SortableTh label="Amount" sortKey="amount" sortState={delSort} onSort={toggleDelSort} defaultDir="desc" className="!px-3 !py-2.5" />
                    <SortableTh label="Details" sortKey="details" sortState={delSort} onSort={toggleDelSort} className="!px-3 !py-2.5" />
                    <SortableTh label="Deleted By" sortKey="deletedByName" sortState={delSort} onSort={toggleDelSort} className="!px-3 !py-2.5" />
                    <SortableTh label="Deleted At (IST)" sortKey="deletedAt" sortState={delSort} onSort={toggleDelSort} defaultDir="desc" className="!px-3 !py-2.5" />
                    <th className="px-3 py-2.5">Retention</th>
                    <th className="px-3 py-2.5 text-right">Snapshot</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#dfece3] dark:divide-[#1e3e2b] text-[11px]">
                  {(delSort
                    ? sortRowsByKey(deletedRecords, delSort, {
                        sourcePage: (r: any) => `${r.sourcePage || ''} ${r.entityType || ''}`,
                        recordLabel: (r: any) => r.recordLabel || '',
                        amount: (r: any) => Number(r.amount || 0),
                        details: (r: any) => (Array.isArray(r.summaryLines) ? r.summaryLines.join(' ') : r.reason || ''),
                        deletedByName: (r: any) => r.deletedByName || '',
                        deletedAt: (r: any) => (r.deletedAt ? new Date(r.deletedAt).getTime() : 0)
                      })
                    : deletedRecords
                  ).map((rec: any, idx: number) => {
                    const delTime = rec.deletedAt
                      ? new Date(rec.deletedAt).toLocaleString('en-IN', {
                          day: '2-digit',
                          month: 'short',
                          year: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                          timeZone: 'Asia/Kolkata'
                        })
                      : '-';
                    return (
                      <tr key={rec._id} className="hover:bg-[#edf5ef]/60 dark:hover:bg-[#163322]/60">
                        <td className="px-3 py-2.5 font-mono text-stone-500">{(delPage - 1) * 50 + idx + 1}</td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span className="px-2 py-0.5 rounded-md bg-rose-50 dark:bg-rose-950/50 text-rose-800 dark:text-rose-300 font-bold border border-rose-200 dark:border-rose-800/60">
                            {rec.sourcePage}
                          </span>
                          <span className="block text-[10px] text-stone-500 dark:text-stone-400 mt-0.5 font-mono">
                            {rec.entityType}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 font-bold text-stone-900 dark:text-amber-100">
                          {rec.recordLabel}
                          {rec.branchCode && (
                            <span className="ml-1.5 px-1.5 py-0.5 rounded text-[9px] font-bold bg-[#edf5ef] dark:bg-[#173122] text-stone-600 dark:text-amber-300">
                              {rec.branchCode}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 font-mono font-bold text-stone-900 dark:text-stone-100 whitespace-nowrap">
                          {Number(rec.amount || 0) > 0 ? `₹${Number(rec.amount).toLocaleString('en-IN')}` : '—'}
                        </td>
                        <td className="px-3 py-2.5 text-stone-600 dark:text-stone-300 max-w-xs">
                          {Array.isArray(rec.summaryLines) && rec.summaryLines.length > 0 ? (
                            <div className="space-y-0.5">
                              {rec.summaryLines.map((ln: string, i: number) => (
                                <p key={i} className="truncate" title={ln}>{ln}</p>
                              ))}
                            </div>
                          ) : (
                            <span>{rec.reason || '—'}</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span className="font-bold text-stone-900 dark:text-stone-100">{rec.deletedByName}</span>
                          {rec.deletedByRole && (
                            <span className="block text-[10px] text-stone-500 dark:text-stone-400">{rec.deletedByRole}</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap text-stone-600 dark:text-stone-300">{delTime}</td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300">
                            Permanent
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => setViewingDeletedItem(rec)}
                            className="px-2.5 py-1 rounded-lg border border-[#cde0d3] dark:border-[#244733] bg-white dark:bg-[#163322] hover:bg-[#edf5ef] text-[11px] font-bold text-stone-800 dark:text-amber-200 cursor-pointer"
                          >
                            View JSON
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {delPagination.pages > 1 && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-3 border-t border-[#cde0d3] dark:border-[#244733] text-xs">
              <span className="text-stone-500 dark:text-stone-400 font-medium">
                Page <strong className="text-stone-800 dark:text-amber-200">{delPagination.page}</strong> of{' '}
                <strong className="text-stone-800 dark:text-amber-200">{delPagination.pages}</strong> ({delPagination.total} total)
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={delPage <= 1}
                  onClick={() => setDelPage((p) => Math.max(1, p - 1))}
                  className="px-2.5 py-1 rounded-lg border border-[#cde0d3] dark:border-[#244733] bg-white dark:bg-[#112419] font-bold text-stone-700 dark:text-stone-200 disabled:opacity-40 cursor-pointer"
                >
                  Prev
                </button>
                <button
                  type="button"
                  disabled={delPage >= delPagination.pages}
                  onClick={() => setDelPage((p) => Math.min(delPagination.pages, p + 1))}
                  className="px-2.5 py-1 rounded-lg border border-[#cde0d3] dark:border-[#244733] bg-white dark:bg-[#112419] font-bold text-stone-700 dark:text-stone-200 disabled:opacity-40 cursor-pointer"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      ) : isSecurity7dMode && isMainAdmin ? (
        <div className="bg-white/90 dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-2xl shadow-xs p-4 space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-[#cde0d3] dark:border-[#244733] pb-3">
            <div>
              <h2 className="text-sm sm:text-base font-black text-stone-900 dark:text-amber-100 flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                <span>Auth &amp; Security Audit Trail (7-Day Auto-Expire • {secPagination.total})</span>
              </h2>
              <p className="text-[11px] text-stone-500 dark:text-stone-400 mt-0.5">
                Main Admin only: tracks logins, failed attempts, force/auto-logouts, password resets &amp; permission edits. Automatically removed after 7 days.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={secEventFilter}
                onChange={(e) => setSecEventFilter(e.target.value)}
                className="px-2.5 py-1.5 bg-[#edf5ef] dark:bg-[#163322] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-bold text-stone-800 dark:text-stone-100"
              >
                <option value="ALL">All Events</option>
                <option value="LOGIN_SUCCESS">Login Success</option>
                <option value="LOGIN_FAILED">Login Failed</option>
                <option value="LOGOUT">Logout</option>
                <option value="AUTO_LOGOUT">Auto-Logout</option>
                <option value="FORCE_LOGOUT_USER">Force Logout User</option>
                <option value="FORCE_LOGOUT_ALL">Force Logout All</option>
                <option value="PASSWORD_CHANGE_REQUESTED">Password Change Requested</option>
                <option value="PASSWORD_CHANGED">Password Changed</option>
                <option value="PASSWORD_CHANGE_REJECTED">Password Change Rejected</option>
                <option value="PASSWORD_RESET">Password Reset</option>
                <option value="PERMISSION_CHANGED">Permission Changed</option>
                <option value="USER_CREATED">User Created</option>
                <option value="USER_DELETED">User Deleted</option>
                <option value="DB_BACKUP_EXPORTED">DB Backup Exported</option>
              </select>
              <div className="relative w-52">
                <Search className="w-3.5 h-3.5 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={secSearch}
                  onChange={(e) => setSecSearch(e.target.value)}
                  placeholder="Search user, IP, device..."
                  className="w-full pl-8 pr-3 py-1.5 bg-[#edf5ef] dark:bg-[#163322] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-medium text-stone-800 dark:text-stone-100 focus:outline-none focus:border-emerald-600"
                />
              </div>
            </div>
          </div>

          {securityLogsLoading ? (
            <div className="py-8 text-center text-xs text-stone-500">Loading security logs...</div>
          ) : securityLogsList.length === 0 ? (
            <div className="py-8 text-center text-xs text-stone-500 dark:text-stone-400">
              No security events recorded in the last 7 days matching the filter.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#edf5ef] dark:bg-[#163322] text-[#164b29] dark:text-amber-200 font-bold uppercase tracking-wider border-b border-[#cde0d3] dark:border-[#244733]">
                  <tr>
                    <th className="px-3 py-2.5">Timestamp (IST)</th>
                    <th className="px-3 py-2.5">Event</th>
                    <th className="px-3 py-2.5">Target User</th>
                    <th className="px-3 py-2.5">Device / Client</th>
                    <th className="px-3 py-2.5">IP Address</th>
                    <th className="px-3 py-2.5">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#cde0d3] dark:divide-[#244733]">
                  {securityLogsList.map((s: any) => (
                    <tr key={s._id} className="hover:bg-[#f4fbf6] dark:hover:bg-[#173122]">
                      <td className="px-3 py-2 whitespace-nowrap text-stone-700 dark:text-stone-300">
                        {new Date(s.createdAt).toLocaleString('en-IN', {
                          timeZone: 'Asia/Kolkata',
                          day: '2-digit',
                          month: 'short',
                          hour: '2-digit',
                          minute: '2-digit',
                          hour12: true
                        })}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                            s.eventType === 'LOGIN_FAILED' || s.eventType === 'FORCE_LOGOUT_USER' || s.eventType === 'FORCE_LOGOUT_ALL' || s.eventType === 'USER_DELETED' || s.eventType === 'PASSWORD_CHANGE_REJECTED'
                              ? 'bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300 border-rose-300 dark:border-rose-800'
                              : s.eventType === 'LOGIN_SUCCESS' || s.eventType === 'PASSWORD_CHANGED' || s.eventType === 'DB_BACKUP_EXPORTED'
                              ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800'
                              : 'bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border-amber-300 dark:border-amber-800'
                          }`}
                        >
                          {String(s.eventType || '').replace(/_/g, ' ')}
                        </span>
                      </td>
                      <td className="px-3 py-2">
                        <div className="font-bold text-stone-900 dark:text-stone-100">{s.targetName || s.targetUsername || '—'}</div>
                        {s.targetUsername && <div className="text-[10px] font-mono text-stone-500">@{s.targetUsername}</div>}
                      </td>
                      <td className="px-3 py-2 text-stone-700 dark:text-stone-300">
                        <div className="font-semibold">{s.deviceModel || '—'}</div>
                        {s.clientType && <div className="text-[10px] font-mono text-stone-500">{s.clientType}</div>}
                      </td>
                      <td className="px-3 py-2 font-mono text-stone-700 dark:text-[#ecc26a] whitespace-nowrap">
                        {s.ipAddress || '—'}
                      </td>
                      <td className="px-3 py-2 text-stone-600 dark:text-stone-300">
                        <div>{s.details || '—'}</div>
                        {s.actorName && s.actorUsername !== s.targetUsername && (
                          <div className="text-[10px] text-stone-400">By: {s.actorName} (@{s.actorUsername})</div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {secPagination.pages > 1 && (
            <div className="flex items-center justify-between pt-2 border-t border-[#cde0d3] dark:border-[#244733] text-xs">
              <span className="text-stone-500">
                Page {secPagination.page} of {secPagination.pages} ({secPagination.total} events)
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={secPage <= 1}
                  onClick={() => setSecPage((p) => Math.max(1, p - 1))}
                  className="px-2.5 py-1 rounded-lg border border-[#cde0d3] dark:border-[#244733] bg-white dark:bg-[#112419] font-bold text-stone-700 dark:text-stone-200 disabled:opacity-40 cursor-pointer"
                >
                  Prev
                </button>
                <button
                  type="button"
                  disabled={secPage >= secPagination.pages}
                  onClick={() => setSecPage((p) => Math.min(secPagination.pages, p + 1))}
                  className="px-2.5 py-1 rounded-lg border border-[#cde0d3] dark:border-[#244733] bg-white dark:bg-[#112419] font-bold text-stone-700 dark:text-stone-200 disabled:opacity-40 cursor-pointer"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      ) : (
      <div className="bg-white/90 dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-2xl shadow-xs p-4 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-[#cde0d3] dark:border-[#244733] pb-3">
          <div>
            <h2 className="text-sm sm:text-base font-black text-stone-900 dark:text-amber-100 flex items-center gap-2">
              <Clock className="w-4 h-4 text-amber-600 dark:text-amber-400" />
              <span>
                {isDbLogsMode
                  ? `Master DB Audit Logs (${logPagination.total})`
                  : `Collection Deletion Audit Logs (${logPagination.total})`}
              </span>
            </h2>
            <p className="text-[11px] text-stone-500 dark:text-stone-400 mt-0.5">
              {isDbLogsMode
                ? 'Master Data edits, merges, schedule realignments & deletes with who changed, IST time, and From -> To values.'
                : 'Records who requested, who approved, collector & customer details, installment changes, and deleted receipts.'}
            </p>
          </div>

          <div className="flex items-center gap-2 flex-nowrap">
            {isDbLogsMode && (
              <div className="flex items-center gap-1 bg-[#edf5ef] dark:bg-[#163322] p-1 rounded-xl border border-[#cde0d3] dark:border-[#244733] shrink-0">
                {([
                  { key: 'ALL', label: 'All' },
                  { key: 'EDITS', label: 'Edits' },
                  { key: 'DELETES', label: 'Deletes' }
                ] as const).map((sub) => (
                  <button
                    key={sub.key}
                    type="button"
                    onClick={() => setDbSubFilter(sub.key)}
                    className={`px-2 py-1 rounded-lg text-[10px] font-bold transition cursor-pointer whitespace-nowrap ${
                      dbSubFilter === sub.key
                        ? 'bg-sky-700 text-white shadow-xs'
                        : 'text-stone-700 dark:text-stone-300 hover:bg-white/60 dark:hover:bg-[#1c3b29]'
                    }`}
                  >
                    {sub.label}
                  </button>
                ))}
              </div>
            )}

            <div className={`relative shrink-0 ${isDbLogsMode ? 'w-44 sm:w-48' : 'w-full sm:w-64'}`}>
              <Search className="w-3.5 h-3.5 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={logSearch}
                onChange={(e) => setLogSearch(e.target.value)}
                placeholder={isDbLogsMode ? 'Search user, loan, field...' : 'Search receipt, customer, staff...'}
                className="w-full pl-8 pr-3 py-1.5 bg-[#edf5ef] dark:bg-[#163322] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-medium text-stone-800 dark:text-stone-100 focus:outline-none focus:border-emerald-600"
              />
            </div>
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
              const isDbEntry = log.logCategory === 'MASTER_DB' || log.logCategory === 'LEDGER';
              const isDeleteAction = /_(DELETED|WITHDRAWN)$/i.test(String(log.actionType || ''));
              const fieldChanges: Array<{ field?: string; label: string; from: string; to: string }> = Array.isArray(log.fieldChanges)
                ? log.fieldChanges
                : [];
              return (
                <div
                  key={log._id}
                  className="p-4 rounded-xl border border-[#cde0d3] dark:border-[#244733] bg-[#ffffff] dark:bg-[#173122] space-y-2.5"
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          className={`px-2 py-0.5 rounded-md text-[10px] font-black border ${
                            isDeleteAction || !isDbEntry
                              ? 'bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300 border-rose-300/70 dark:border-rose-800'
                              : log.logCategory === 'LEDGER'
                                ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border-amber-300/70 dark:border-amber-800'
                                : 'bg-sky-100 dark:bg-sky-950/60 text-sky-900 dark:text-sky-300 border-sky-300/70 dark:border-sky-800'
                          }`}
                        >
                          {String(log.actionType || 'COLLECTION_DELETED').replace(/_/g, ' ')}
                        </span>
                        {isDbEntry && (
                          <span className="px-1.5 py-0.5 rounded bg-stone-100 dark:bg-[#0d1d14] text-stone-700 dark:text-stone-300 text-[10px] font-bold border border-[#cde0d3] dark:border-[#244733]">
                            {log.logCategory === 'LEDGER' ? 'Ledger' : 'Master DB'} • {log.entityType}
                          </span>
                        )}
                        {(log.entityLabel || log.receiptNumber) && (
                          <span className="font-mono text-xs font-black text-stone-900 dark:text-amber-200" title={log.entityLabel || log.receiptNumber}>
                            {formatCustomerIdIfCanonical(log.entityLabel || log.receiptNumber)}
                          </span>
                        )}
                        {Number(log.amount || 0) > 0 && (
                          <span className="text-xs font-black text-stone-900 dark:text-amber-100">
                            ₹{Number(log.amount || 0).toLocaleString('en-IN')}
                          </span>
                        )}
                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[#edf5ef] dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733] text-stone-700 dark:text-amber-300">
                          {log.branchName || log.branchCode || 'Branch'}
                        </span>
                        <span className="text-[11px] font-semibold text-stone-500 dark:text-stone-400">{logTime}</span>
                      </div>
                      {(log.customerName || log.loanNumber || log.groupName) && (
                        <p className="text-xs text-stone-800 dark:text-stone-200 font-bold">
                          {log.customerName || ''}
                          {log.customerCode ? ` (${formatShortCustomerId(log.customerCode)})` : ''}
                          {log.customerPhone ? ` • ${log.customerPhone}` : ''}
                          {log.loanNumber ? <>{log.customerName ? ' • ' : ''}Loan <span title={log.loanNumber}>{formatShortLoanNumber(log.loanNumber)}</span></> : ''}
                          {log.groupName ? ` • ${log.groupName}` : ''}
                        </p>
                      )}
                    </div>

                    {canDeleteLog && (
                      <button
                        type="button"
                        disabled={deleteLogMutation.isPending}
                        onClick={() => handleDeleteLog(log)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/40 dark:hover:bg-rose-950/70 text-rose-700 dark:text-rose-300 border border-rose-300 dark:border-rose-800 rounded-xl text-[11px] font-bold cursor-pointer transition disabled:opacity-50 self-end sm:self-start shrink-0"
                        title="Main Admin only: permanently delete log"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>{deleteLogMutation.isPending ? 'Deleting...' : 'Delete Log'}</span>
                      </button>
                    )}
                  </div>

                  {isDbEntry ? (
                    <div className="space-y-2">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] bg-[#edf5ef] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] p-2.5 rounded-xl">
                        <div>
                          <span className="text-stone-500 dark:text-stone-400 block font-semibold">Changed By</span>
                          <span className="font-bold text-stone-900 dark:text-stone-100">
                            {log.requestedByName} {log.requestedByRole ? `(${log.requestedByRole})` : ''}
                          </span>
                        </div>
                        <div>
                          <span className="text-stone-500 dark:text-stone-400 block font-semibold">Changed At (IST)</span>
                          <span className="font-bold text-stone-900 dark:text-stone-100">{logTime}</span>
                        </div>
                        <div>
                          <span className="text-stone-500 dark:text-stone-400 block font-semibold">Module &amp; Record</span>
                          <span className="font-bold text-stone-900 dark:text-stone-100">
                            {log.logCategory === 'LEDGER' ? 'Cashbook Ledger' : 'Master Database'} • {log.entityType}
                          </span>
                        </div>
                      </div>

                      {fieldChanges.length > 0 && (
                        <div className="rounded-xl border border-[#cde0d3] dark:border-[#244733] overflow-hidden">
                          <div className="grid grid-cols-12 bg-[#edf5ef] dark:bg-[#163322] text-[10px] font-black uppercase tracking-wider text-stone-600 dark:text-amber-300 px-3 py-1.5 border-b border-[#cde0d3] dark:border-[#244733]">
                            <div className="col-span-4">Field</div>
                            <div className="col-span-4">From (Before)</div>
                            <div className="col-span-4">To (After)</div>
                          </div>
                          <div className="divide-y divide-[#dfece3] dark:divide-[#1e3e2b] text-[11px]">
                            {fieldChanges.map((fc, idx) => (
                              <div key={idx} className="grid grid-cols-12 px-3 py-1.5 items-center gap-2 bg-white/80 dark:bg-[#0d1d14]">
                                <div className="col-span-4 font-bold text-stone-800 dark:text-stone-200 truncate">
                                  {fc.label}
                                </div>
                                <div className="col-span-4 font-mono text-rose-700 dark:text-rose-300 break-words">
                                  {fc.from}
                                </div>
                                <div className="col-span-4 font-mono font-bold text-emerald-700 dark:text-emerald-300 break-words">
                                  &rarr; {fc.to}
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  ) : (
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
                  )}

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
                      <strong>Summary:</strong> {log.changesSummary}
                    </p>
                    {log.reason && (
                      <p className="text-stone-600 dark:text-stone-400 text-[11px]">
                        <strong>Reason / Note:</strong> {log.reason}
                      </p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {logPagination.pages > 1 && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-3 border-t border-[#cde0d3] dark:border-[#244733] text-xs">
            <span className="text-stone-500 dark:text-stone-400 font-medium">
              Page <strong className="text-stone-800 dark:text-amber-200">{logPagination.page}</strong> of{' '}
              <strong className="text-stone-800 dark:text-amber-200">{logPagination.pages}</strong> ({logPagination.total} total)
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={logPage <= 1}
                onClick={() => setLogPage(1)}
                className="px-2.5 py-1 rounded-lg border border-[#cde0d3] dark:border-[#244733] bg-white dark:bg-[#112419] font-bold text-stone-700 dark:text-stone-200 disabled:opacity-40 cursor-pointer"
              >
                First
              </button>
              <button
                type="button"
                disabled={logPage <= 1}
                onClick={() => setLogPage((p) => Math.max(1, p - 1))}
                className="px-2.5 py-1 rounded-lg border border-[#cde0d3] dark:border-[#244733] bg-white dark:bg-[#112419] font-bold text-stone-700 dark:text-stone-200 disabled:opacity-40 cursor-pointer"
              >
                Prev
              </button>
              <button
                type="button"
                disabled={logPage >= logPagination.pages}
                onClick={() => setLogPage((p) => Math.min(logPagination.pages, p + 1))}
                className="px-2.5 py-1 rounded-lg border border-[#cde0d3] dark:border-[#244733] bg-white dark:bg-[#112419] font-bold text-stone-700 dark:text-stone-200 disabled:opacity-40 cursor-pointer"
              >
                Next
              </button>
              <button
                type="button"
                disabled={logPage >= logPagination.pages}
                onClick={() => setLogPage(logPagination.pages)}
                className="px-2.5 py-1 rounded-lg border border-[#cde0d3] dark:border-[#244733] bg-white dark:bg-[#112419] font-bold text-stone-700 dark:text-stone-200 disabled:opacity-40 cursor-pointer"
              >
                Last
              </button>
            </div>
          </div>
        )}
      </div>
      )}

      {/* Snapshot Modal for Deleted Record */}
      {viewingDeletedItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/75 p-4">
          <div className="bg-[#ffffff] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-2xl max-w-2xl w-full p-5 space-y-3 shadow-2xl max-h-[85vh] flex flex-col">
            <div className="flex items-center justify-between gap-2 border-b border-[#cde0d3] dark:border-[#244733] pb-2.5">
              <div>
                <h3 className="text-sm font-black text-stone-900 dark:text-amber-100">
                  Deleted Snapshot — {viewingDeletedItem.recordLabel}
                </h3>
                <p className="text-[11px] text-stone-500 dark:text-stone-400">
                  {viewingDeletedItem.sourcePage} • {viewingDeletedItem.entityType} • Deleted by {viewingDeletedItem.deletedByName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setViewingDeletedItem(null)}
                className="px-3 py-1 rounded-lg border border-[#cde0d3] dark:border-[#244733] text-xs font-bold text-stone-700 dark:text-stone-300 cursor-pointer"
              >
                Close
              </button>
            </div>
            <pre className="text-[11px] font-mono bg-[#edf5ef] dark:bg-[#09140e] border border-[#cde0d3] dark:border-[#244733] rounded-xl p-3 overflow-auto flex-1 text-stone-800 dark:text-stone-200">
              {JSON.stringify(viewingDeletedItem.snapshot || {}, null, 2)}
            </pre>
          </div>
        </div>
      )}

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
