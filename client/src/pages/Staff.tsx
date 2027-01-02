import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  UserCheck,
  Plus,
  ShieldCheck,
  CheckCircle2,
  XCircle,
  Search,
  Building2,
  Filter,
  ArrowUp,
  ArrowDown,
  ArrowUpDown,
  MapPin,
  Crosshair,
  Copy,
  Check,
  ExternalLink,
  RefreshCw,
  LogOut,
  KeyRound,
  Timer,
  Eye,
  X,
  UserX
} from 'lucide-react';
import { api } from '../services/api';
import { useBranch, useAuth } from '../context/appContexts';
import { usePagePermission } from '../hooks/usePagePermission';
import { uiConfirm, uiAlert } from '../utils/uiConfirm';
import { GlassTableSkeleton } from '../components/GlassTableSkeleton';
import { MemoFreeze } from '../components/MemoFreeze';
import { sanitizePhoneInput, validateOptionalPhone10 } from '../utils/phoneValidation';
import { buildGoogleMapsUrl } from '../utils/location';

const extractId = (val: any): string => {
  if (!val) return '';
  if (typeof val === 'object') {
    const id = val._id || val.id;
    return id ? String(id).trim() : '';
  }
  const str = String(val).trim();
  if (str === '[object Object]' || str === 'undefined' || str === 'null') return '';
  return str;
};

const formatIstPresenceTime = (iso: string): string => {
  try {
    return new Date(iso).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true
    });
  } catch {
    return iso;
  }
};

const formatRelativeLastSeen = (iso: string): string => {
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts) || ts <= 0) return 'Offline';
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return formatIstPresenceTime(iso);
};

export const Staff: React.FC = () => {
  const { branches } = useBranch();
  const { user, isAdmin, logout } = useAuth();
  const { canCreate, canEdit } = usePagePermission('staff');
  const currentUserId = extractId(user?._id || (user as any)?.id);
  const myBranchId = extractId(user?.branchId) || extractId((user as any)?.branch);
  const queryClient = useQueryClient();

  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'ALL' | 'MAIN_ADMIN' | 'BRANCH_ADMIN' | 'BRANCH_MANAGER' | 'COLLECTION_STAFF'>('ALL');
  const [showInactiveOnly, setShowInactiveOnly] = useState(false);
  const [sortCol, setSortCol] = useState<string>('name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');

  const handleSort = (col: string) => {
    if (sortCol === col) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortCol(col);
      setSortDir('asc');
    }
  };

  // Create Modal State
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState({
    username: '',
    password: '',
    name: '',
    role: 'COLLECTION_STAFF' as 'MAIN_ADMIN' | 'BRANCH_ADMIN' | 'BRANCH_MANAGER' | 'COLLECTION_STAFF',
    branchId: '',
    phone: '',
    collectionsViewMode: 'MODERN' as 'MODERN' | 'CLASSIC',
    messageLanguage: 'EN' as 'EN' | 'TA',
    autoLogoutMinutes: 0,
    forcePasswordChange: false
  });

  const [locatingUserId, setLocatingUserId] = useState<string | null>(null);
  const [copiedCoords, setCopiedCoords] = useState(false);

  const { data, isLoading, isFetching, refetch } = useQuery({
    queryKey: ['usersDirectory'],
    queryFn: () => api.getUsers({ includeInactive: true }),
    refetchInterval: 5 * 60 * 1000,
    refetchIntervalInBackground: false
  });

  const createUserMutation = useMutation({
    mutationFn: (newU: any) => api.createUser(newU),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['usersDirectory'] });
      queryClient.invalidateQueries({ queryKey: ['staffList'] });
      queryClient.invalidateQueries({ queryKey: ['staffUsersList'] });
      setIsCreateOpen(false);
      setCreateForm({
        username: '',
        password: '',
        name: '',
        role: 'COLLECTION_STAFF',
        branchId: '',
        phone: '',
        collectionsViewMode: 'MODERN',
        messageLanguage: 'EN',
        autoLogoutMinutes: 0,
        forcePasswordChange: false
      });
    },
    onError: (err: any) => {
      uiAlert(err.message || 'Failed to create staff account');
    }
  });

  const logoutAllMutation = useMutation({
    mutationFn: () => api.logoutAll(),
    onSuccess: async (res: any) => {
      await uiAlert(res?.message || 'All active sessions invalidated.');
      logout();
    },
    onError: (err: any) => {
      uiAlert(err.message || 'Failed to log out all users');
    }
  });

  const approvePwdMutation = useMutation({
    mutationFn: (id: string) => api.approvePasswordChange(id),
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ['usersDirectory'] });
      uiAlert(res?.message || 'Password change approved.');
    },
    onError: (err: any) => {
      uiAlert(err?.message || 'Failed to approve password change');
    }
  });

  const rejectPwdMutation = useMutation({
    mutationFn: (id: string) => api.rejectPasswordChange(id),
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ['usersDirectory'] });
      uiAlert(res?.message || 'Password change rejected.');
    },
    onError: (err: any) => {
      uiAlert(err?.message || 'Failed to reject password change');
    }
  });

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanUsername = createForm.username.trim().toLowerCase();
    const cleanName = createForm.name.trim();
    if (!cleanUsername || /\s/.test(cleanUsername)) {
      uiAlert('Please enter a valid username without spaces.');
      return;
    }
    if (!cleanName) {
      uiAlert('Staff full name is required.');
      return;
    }
    if (!createForm.password || createForm.password.trim().length < 6) {
      uiAlert('Password must be at least 6 characters.');
      return;
    }
    const phoneErr = validateOptionalPhone10(createForm.phone, 'Contact Phone');
    if (phoneErr) {
      uiAlert(phoneErr);
      return;
    }
    const effectiveBranchId = isAdmin
      ? createForm.role === 'MAIN_ADMIN'
        ? null
        : createForm.branchId
      : myBranchId;
    if (isAdmin && createForm.role !== 'MAIN_ADMIN' && !effectiveBranchId) {
      uiAlert('Please select a branch for this staff account.');
      return;
    }
    createUserMutation.mutate({
      ...createForm,
      username: cleanUsername,
      name: cleanName,
      phone: createForm.phone.trim(),
      branchId: effectiveBranchId
    });
  };

  const users: any[] = data?.users || [];
  const inactiveUsersCount = users.filter((u) => u.active === false).length;

  const filteredUsers = users.filter((u) => {
    const matchesActive = showInactiveOnly ? u.active === false : u.active !== false;
    const matchesRole = roleFilter === 'ALL' || u.role === roleFilter;
    const matchesSearch =
      search === '' ||
      u.name?.toLowerCase().includes(search.toLowerCase()) ||
      u.username?.toLowerCase().includes(search.toLowerCase()) ||
      u.phone?.toLowerCase().includes(search.toLowerCase()) ||
      u.role?.toLowerCase().includes(search.toLowerCase()) ||
      u.branchId?.name?.toLowerCase().includes(search.toLowerCase());
    return matchesActive && matchesRole && matchesSearch;
  });

  const pendingPwdUsers = users.filter((u) => {
    if (!u.pendingPasswordChange?.requestedAt || !canEdit) return false;
    if (!isAdmin && user?.role !== 'BRANCH_ADMIN') return false;
    const uid = extractId(u._id || u.id);
    if (currentUserId && uid === currentUserId) return false;
    if (isAdmin) return true;
    return u.role !== 'MAIN_ADMIN' && u.role !== 'BRANCH_ADMIN';
  });

  const sortedUsers = [...filteredUsers].sort((a: any, b: any) => {
    let valA = '';
    let valB = '';
    if (sortCol === 'name') {
      valA = a.name || '';
      valB = b.name || '';
    } else if (sortCol === 'username') {
      valA = a.username || '';
      valB = b.username || '';
    } else if (sortCol === 'role') {
      valA = a.role || '';
      valB = b.role || '';
    } else if (sortCol === 'branch') {
      valA = a.branchId?.name || '';
      valB = b.branchId?.name || '';
    } else if (sortCol === 'phone') {
      valA = a.phone || '';
      valB = b.phone || '';
    } else if (sortCol === 'status') {
      const rank = (u: any) => (!u.active ? 0 : u.isOnline ? 2 : 1);
      const diff = rank(a) - rank(b);
      if (diff !== 0) return sortDir === 'asc' ? -diff : diff;
      return (a.name || '').localeCompare(b.name || '');
    } else if (sortCol === 'lastSeen') {
      const timeA = a.lastSeenAt ? new Date(a.lastSeenAt).getTime() : 0;
      const timeB = b.lastSeenAt ? new Date(b.lastSeenAt).getTime() : 0;
      const diff = timeB - timeA;
      if (diff !== 0) return sortDir === 'asc' ? diff : -diff;
    }
    const cmp = valA.localeCompare(valB);
    return sortDir === 'asc' ? cmp : -cmp;
  });

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-black text-slate-900 dark:text-stone-100 tracking-tight">User Management &amp; Staff Roles</h2>
          <p className="text-xs text-slate-500 dark:text-stone-400">
            Monitor live sessions, devices, permissions, auto-logout policies, and security history from each user&apos;s Details page
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowInactiveOnly((prev) => !prev)}
            className={`inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl text-xs font-bold border transition cursor-pointer ${
              showInactiveOnly
                ? 'bg-[#1f6337] text-white border-[#164b29] shadow-xs'
                : 'bg-[#edf5ef] dark:bg-[#173122] hover:bg-[#dcebe0] dark:hover:bg-[#1f3d2b] text-[#164b29] dark:text-stone-200 border-[#cde0d3] dark:border-[#244733]'
            }`}
            title={showInactiveOnly ? 'Switch back to active users' : 'View inactive users in table'}
          >
            <UserX className="w-4 h-4" />
            <span>{showInactiveOnly ? `Showing Inactive (${inactiveUsersCount})` : `Inactive Users (${inactiveUsersCount})`}</span>
          </button>
          {isAdmin && (
            <button
              type="button"
              disabled={logoutAllMutation.isPending}
              onClick={async () => {
                const ok = await uiConfirm({
                  title: 'Force Logout All Users?',
                  subtitle: 'Global Session Invalidation',
                  message: 'Are you sure you want to log out every user across all browsers and mobile PWAs? Everyone (including you) will need to sign in again.',
                  tone: 'danger',
                  confirmLabel: 'Yes, Logout Everyone'
                });
                if (ok) logoutAllMutation.mutate();
              }}
              className="inline-flex items-center gap-2 px-3.5 py-2.5 bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-900/60 text-rose-700 dark:text-rose-300 border border-rose-300 dark:border-rose-800/60 rounded-xl text-xs font-bold transition cursor-pointer disabled:opacity-50"
            >
              <LogOut className="w-4 h-4" />
              <span>{logoutAllMutation.isPending ? 'Logging Out...' : 'Logout All Users'}</span>
            </button>
          )}
          {canCreate && (
            <button
              onClick={() => setIsCreateOpen(true)}
              className="inline-flex items-center gap-2 px-4 py-2.5 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white rounded-xl text-xs font-bold shadow-md shadow-emerald-950/20 transition cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Create New User</span>
            </button>
          )}
        </div>
      </div>

      {/* Pending Password Change Approvals */}
      {pendingPwdUsers.length > 0 && (
        <div className="bg-amber-50/90 dark:bg-[#1b2e1b] border border-amber-300 dark:border-[#ecc26a]/50 rounded-2xl p-4 space-y-3 shadow-xs text-xs">
          <div className="flex items-center gap-2 text-amber-950 dark:text-[#ecc26a] font-black">
            <KeyRound className="w-4 h-4 text-amber-700 dark:text-[#ecc26a]" />
            <span>Pending Password Change Approvals ({pendingPwdUsers.length})</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {pendingPwdUsers.map((pu: any) => (
              <div
                key={pu._id}
                className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-[#ffffff] dark:bg-[#112419] border border-amber-200 dark:border-[#244733]"
              >
                <div className="min-w-0">
                  <p className="font-bold text-stone-900 dark:text-stone-100">
                    {pu.name} <span className="font-mono text-[11px] text-stone-500">(@{pu.username})</span>
                  </p>
                  <p className="text-[11px] text-stone-500 dark:text-stone-400">
                    Requested {formatIstPresenceTime(pu.pendingPasswordChange.requestedAt)}
                    {pu.pendingPasswordChange.deviceModel ? ` • ${pu.pendingPasswordChange.deviceModel}` : ''}
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={approvePwdMutation.isPending}
                    onClick={async () => {
                      const ok = await uiConfirm({
                        title: 'Approve Password Change?',
                        subtitle: `${pu.name} (@${pu.username})`,
                        message: `Approve new password for ${pu.name}? Their current sessions will be logged out so they sign in with the new password.`,
                        tone: 'info',
                        confirmLabel: 'Yes, Approve'
                      });
                      if (ok) approvePwdMutation.mutate(pu._id);
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold cursor-pointer disabled:opacity-50"
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    disabled={rejectPwdMutation.isPending}
                    onClick={async () => {
                      const ok = await uiConfirm({
                        title: 'Reject Password Request?',
                        subtitle: `${pu.name} (@${pu.username})`,
                        message: `Reject password change request for ${pu.name}? Their existing password will remain unchanged.`,
                        tone: 'warning',
                        confirmLabel: 'Yes, Reject'
                      });
                      if (ok) rejectPwdMutation.mutate(pu._id);
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/50 hover:bg-rose-100 text-rose-700 dark:text-rose-300 border border-rose-300 dark:border-rose-800 font-bold cursor-pointer disabled:opacity-50"
                  >
                    Reject
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Filter and Search Bar */}
      <div className="bg-[#ffffff] dark:bg-[#112419] p-3.5 sm:p-4 rounded-2xl border border-[#cde0d3] dark:border-[#244733] shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-stone-500 dark:text-stone-400 font-semibold mr-1 flex items-center gap-1">
            <Filter className="w-3.5 h-3.5" />
            <span>Role:</span>
          </span>
          {(['ALL', 'MAIN_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER', 'COLLECTION_STAFF'] as const).map((r) => (
            <button
              key={r}
              onClick={() => setRoleFilter(r)}
              className={`px-3 py-1.5 rounded-xl font-semibold transition cursor-pointer text-xs ${
                roleFilter === r
                  ? 'bg-[#163322] dark:bg-amber-500 text-amber-300 dark:text-white font-bold shadow-xs border border-emerald-800/60 dark:border-amber-400'
                  : 'bg-[#edf5ef] dark:bg-[#173122] text-stone-700 dark:text-stone-300 hover:bg-[#dcebe0] dark:hover:bg-[#244733] border border-[#cde0d3] dark:border-[#244733]'
              }`}
            >
              {r === 'ALL' ? 'All Roles' : r.replace('_', ' ')}
            </button>
          ))}
        </div>

        <div className="relative w-full md:w-64">
          <Search className="w-4 h-4 text-stone-400 dark:text-stone-500 absolute left-3 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name, username..."
            className="w-full bg-[#f9fcfa] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] text-slate-900 dark:text-stone-100 placeholder:text-stone-400 dark:placeholder:text-stone-600 rounded-xl pl-9 pr-3 py-2 text-xs focus:outline-none focus:border-emerald-500"
          />
        </div>
      </div>

      {/* Users Table */}
      <MemoFreeze
        frozen={Boolean(isCreateOpen || locatingUserId)}
        version={`${users.length}|${showInactiveOnly ? 1 : 0}|${roleFilter}|${search}|${sortCol}|${sortDir}|${users.map((u: any) => `${u._id}:${u.isOnline ? 1 : 0}:${u.lastSeenAt || ''}:${u.lastLocation?.updatedAt || ''}:${u.pendingPasswordChange?.requestedAt || ''}:${u.autoLogoutMinutes || 0}`).join(',')}`}
      >
        <div className="bg-[#ffffff] dark:bg-[#112419] rounded-2xl border border-[#cde0d3] dark:border-[#244733] shadow-xs overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#edf5ef] dark:bg-[#173122] text-[#164b29] dark:text-amber-200 font-bold uppercase tracking-wider border-b border-[#cde0d3] dark:border-[#244733]">
                <tr>
                  <th className="px-4 py-3 cursor-pointer select-none" onClick={() => handleSort('name')}>
                    <div className="flex items-center gap-1">
                      <span>Full Name</span>
                      {sortCol === 'name' ? (
                        sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700 dark:text-amber-400" /> : <ArrowDown className="w-3 h-3 text-amber-700 dark:text-amber-400" />
                      ) : (
                        <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                      )}
                    </div>
                  </th>
                  <th className="px-4 py-3 cursor-pointer select-none" onClick={() => handleSort('username')}>
                    <div className="flex items-center gap-1">
                      <span>Username</span>
                      {sortCol === 'username' ? (
                        sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700 dark:text-amber-400" /> : <ArrowDown className="w-3 h-3 text-amber-700 dark:text-amber-400" />
                      ) : (
                        <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                      )}
                    </div>
                  </th>
                  <th className="px-4 py-3 cursor-pointer select-none" onClick={() => handleSort('role')}>
                    <div className="flex items-center gap-1">
                      <span>Role</span>
                      {sortCol === 'role' ? (
                        sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700 dark:text-amber-400" /> : <ArrowDown className="w-3 h-3 text-amber-700 dark:text-amber-400" />
                      ) : (
                        <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                      )}
                    </div>
                  </th>
                  <th className="px-4 py-3 cursor-pointer select-none" onClick={() => handleSort('branch')}>
                    <div className="flex items-center gap-1">
                      <span>Assigned Branch</span>
                      {sortCol === 'branch' ? (
                        sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700 dark:text-amber-400" /> : <ArrowDown className="w-3 h-3 text-amber-700 dark:text-amber-400" />
                      ) : (
                        <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                      )}
                    </div>
                  </th>
                  <th className="px-4 py-3 cursor-pointer select-none" onClick={() => handleSort('phone')}>
                    <div className="flex items-center gap-1">
                      <span>Phone</span>
                      {sortCol === 'phone' ? (
                        sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700 dark:text-amber-400" /> : <ArrowDown className="w-3 h-3 text-amber-700 dark:text-amber-400" />
                      ) : (
                        <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                      )}
                    </div>
                  </th>
                  <th className="px-4 py-3 text-center cursor-pointer select-none" onClick={() => handleSort('status')}>
                    <div className="flex items-center justify-center gap-1">
                      <span>Status</span>
                      {sortCol === 'status' ? (
                        sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700 dark:text-amber-400" /> : <ArrowDown className="w-3 h-3 text-amber-700 dark:text-amber-400" />
                      ) : (
                        <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                      )}
                    </div>
                  </th>
                  <th className="px-4 py-3 text-center cursor-pointer select-none" onClick={() => handleSort('lastSeen')}>
                    <div className="flex items-center justify-center gap-1">
                      <span>Last Seen / Locate</span>
                      {sortCol === 'lastSeen' ? (
                        sortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700 dark:text-amber-400" /> : <ArrowDown className="w-3 h-3 text-amber-700 dark:text-amber-400" />
                      ) : (
                        <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                      )}
                    </div>
                  </th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#cde0d3] dark:divide-[#244733]">
                {isLoading ? (
                  <GlassTableSkeleton rows={5} columns={8} />
                ) : sortedUsers.length > 0 ? (
                  sortedUsers.map((u: any) => (
                    <tr key={u._id} className="hover:bg-[#f4fbf6] dark:hover:bg-[#173122] transition">
                      <td className="px-4 py-3 font-semibold text-slate-900 dark:text-stone-100">{u.name}</td>
                      <td className="px-4 py-3 font-mono text-slate-600 dark:text-stone-300">{u.username}</td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold ${
                            u.role === 'MAIN_ADMIN'
                              ? 'bg-purple-100 dark:bg-purple-950/70 text-purple-800 dark:text-purple-300 border border-purple-200 dark:border-purple-800/60'
                              : u.role === 'BRANCH_ADMIN'
                              ? 'bg-indigo-100 dark:bg-indigo-950/70 text-indigo-800 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60'
                              : u.role === 'BRANCH_MANAGER'
                              ? 'bg-blue-100 dark:bg-blue-950/70 text-blue-800 dark:text-blue-300 border border-blue-200 dark:border-blue-800/60'
                              : 'bg-teal-100 dark:bg-teal-950/70 text-teal-800 dark:text-teal-300 border border-teal-200 dark:border-teal-800/60'
                          }`}
                        >
                          <ShieldCheck className="w-3 h-3" />
                          <span>{u.role?.replace('_', ' ')}</span>
                        </span>
                      </td>
                      <td className="px-4 py-3 text-slate-700 dark:text-stone-300 font-medium">
                        {u.branchId ? u.branchId.name : <span className="text-slate-400 dark:text-stone-500 font-mono italic">Global (All Branches)</span>}
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-600 dark:text-stone-400">{u.phone || '-'}</td>
                      <td className="px-4 py-3 text-center">
                        <div className="inline-flex flex-col items-center gap-1">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              u.active
                                ? 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800/60'
                                : 'bg-rose-100 dark:bg-rose-950/70 text-rose-800 dark:text-rose-300 border border-rose-300 dark:border-rose-800/60'
                            }`}
                          >
                            {u.active ? <CheckCircle2 className="w-2.5 h-2.5" /> : <XCircle className="w-2.5 h-2.5" />}
                            <span>{u.active ? 'ACTIVE' : 'INACTIVE'}</span>
                          </span>
                          {(() => {
                            const clientTag = u.lastClientType === 'PWA' ? 'PWA' : u.lastClientType === 'BROWSER' ? 'Web' : '';
                            if (u.active && u.isOnline) {
                              return (
                                <span
                                  className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 dark:!text-emerald-400"
                                  title={u.lastSeenAt ? `Online (${clientTag || 'Web'}) • ${formatIstPresenceTime(u.lastSeenAt)}` : 'Currently online'}
                                >
                                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                                  <span>Online{clientTag ? ` • ${clientTag}` : ''}</span>
                                </span>
                              );
                            }
                            return (
                              <span
                                className="inline-flex items-center gap-1 text-[10px] font-medium text-stone-400 dark:!text-stone-500"
                                title={u.lastSeenAt ? `Last active: ${formatIstPresenceTime(u.lastSeenAt)}` : 'Offline'}
                              >
                                <span className="w-1.5 h-1.5 rounded-full bg-stone-300 dark:bg-stone-600" />
                                <span>Offline</span>
                              </span>
                            );
                          })()}
                          {u.pendingPasswordChange?.requestedAt && (
                            <span className="inline-flex items-center gap-0.5 text-[9px] font-bold text-amber-700 dark:text-[#ecc26a]">
                              <KeyRound className="w-2.5 h-2.5" />
                              <span>Pwd Req</span>
                            </span>
                          )}
                          {typeof u.autoLogoutMinutes === 'number' && u.autoLogoutMinutes > 0 && (
                            <span className="inline-flex items-center gap-0.5 text-[9px] font-bold text-sky-700 dark:text-sky-400">
                              <Timer className="w-2.5 h-2.5" />
                              <span>Auto {u.autoLogoutMinutes}m</span>
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-center">
                        <div className="inline-flex flex-col items-center gap-1">
                          {u.active && u.isOnline ? (
                            <span className="text-[10px] font-bold text-emerald-700 dark:!text-emerald-400">Active now</span>
                          ) : u.lastSeenAt ? (
                            <span
                              className="text-[10px] font-semibold text-stone-600 dark:!text-stone-300"
                              title={`Last seen: ${formatIstPresenceTime(u.lastSeenAt)}`}
                            >
                              {formatRelativeLastSeen(u.lastSeenAt)}
                            </span>
                          ) : (
                            <span className="text-[10px] font-medium text-stone-400 dark:!text-stone-500 italic">Never active</span>
                          )}
                          {u.lastLocation && typeof u.lastLocation.lat === 'number' && typeof u.lastLocation.lng === 'number' ? (
                            <button
                              type="button"
                              onClick={() => {
                                setCopiedCoords(false);
                                setLocatingUserId(String(u._id));
                              }}
                              className="inline-flex items-center justify-center p-1 rounded-md bg-sky-50 dark:bg-sky-950/50 hover:bg-sky-100 dark:hover:bg-sky-900/60 text-sky-700 dark:!text-sky-300 border border-sky-200/80 dark:border-sky-800/60 transition cursor-pointer"
                              title={`Click to locate coordinates${u.lastLocation.updatedAt ? ` (${formatIstPresenceTime(u.lastLocation.updatedAt)})` : ''}`}
                              aria-label={`Locate ${u.name}`}
                            >
                              <MapPin className="w-2.5 h-2.5" />
                            </button>
                          ) : (
                            <span className="text-[10px] font-medium text-stone-400 dark:!text-stone-500" title="No GPS coordinates recorded yet">
                              —
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <Link
                          to={`/staff/${u._id}`}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#edf5ef] dark:bg-[#173122] hover:bg-[#dcebe0] dark:hover:bg-[#244733] text-[#164b29] dark:text-[#ecc26a] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-bold transition shadow-xs"
                        >
                          <Eye className="w-3.5 h-3.5 text-emerald-700 dark:text-[#ecc26a]" />
                          <span>Details</span>
                        </Link>
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={8} className="text-center py-10 text-slate-400 dark:text-stone-500">
                      No matching users found
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </MemoFreeze>

      {/* CREATE USER MODAL */}
      {isCreateOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 dark:bg-black/75 p-4">
          <div className="bg-[#ffffff] dark:bg-[#112419] rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-[#cde0d3] dark:border-[#244733] max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#cde0d3] dark:border-[#244733] pb-3">
              <h3 className="text-lg font-black text-slate-900 dark:text-stone-100 flex items-center gap-2">
                <UserCheck className="w-5 h-5 text-emerald-600 dark:text-[#ecc26a]" />
                <span>Create New User Account</span>
              </h3>
              <button
                type="button"
                onClick={() => setIsCreateOpen(false)}
                className="p-1 rounded-lg text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 hover:bg-[#edf5ef] dark:hover:bg-[#173122] transition cursor-pointer"
                aria-label="Close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateSubmit} className="space-y-3.5 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 dark:text-stone-300 mb-1">Full Name *</label>
                <input
                  type="text"
                  required
                  value={createForm.name}
                  onChange={(e) => setCreateForm({ ...createForm, name: e.target.value })}
                  placeholder="Enter staff full name"
                  className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] text-slate-900 dark:text-stone-100 placeholder:text-stone-400 dark:placeholder:text-stone-600 rounded-xl focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-stone-300 mb-1">Username *</label>
                  <input
                    type="text"
                    required
                    value={createForm.username}
                    onChange={(e) => setCreateForm({ ...createForm, username: e.target.value.replace(/\s+/g, '').toLowerCase() })}
                    placeholder="Enter login username"
                    className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] text-slate-900 dark:text-stone-100 placeholder:text-stone-400 dark:placeholder:text-stone-600 rounded-xl focus:outline-none focus:border-emerald-500 lowercase font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-stone-300 mb-1">Password *</label>
                  <input
                    type="password"
                    required
                    value={createForm.password}
                    onChange={(e) => setCreateForm({ ...createForm, password: e.target.value })}
                    placeholder="Enter password"
                    className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] text-slate-900 dark:text-stone-100 placeholder:text-stone-400 dark:placeholder:text-stone-600 rounded-xl focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-stone-300 mb-1">System Role *</label>
                  <select
                    value={createForm.role}
                    onChange={(e) => setCreateForm({ ...createForm, role: e.target.value as any })}
                    className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] text-slate-900 dark:text-stone-100 rounded-xl font-semibold focus:outline-none focus:border-emerald-500"
                  >
                    <option value="COLLECTION_STAFF" className="dark:bg-[#112419]">Collection Staff</option>
                    <option value="BRANCH_MANAGER" className="dark:bg-[#112419]">Branch Manager</option>
                    {isAdmin && <option value="BRANCH_ADMIN" className="dark:bg-[#112419]">Branch Administrator</option>}
                    {isAdmin && <option value="MAIN_ADMIN" className="dark:bg-[#112419]">Main Administrator</option>}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-stone-300 mb-1">Assigned Branch</label>
                  <select
                    disabled={!isAdmin || createForm.role === 'MAIN_ADMIN'}
                    value={isAdmin ? createForm.branchId : myBranchId || createForm.branchId}
                    onChange={(e) => setCreateForm({ ...createForm, branchId: e.target.value })}
                    className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] text-slate-900 dark:text-stone-100 rounded-xl font-semibold focus:outline-none focus:border-emerald-500 disabled:opacity-50"
                  >
                    <option value="" className="dark:bg-[#112419]">-- Choose Branch --</option>
                    {branches.map((b) => (
                      <option key={b._id} value={b._id} className="dark:bg-[#112419]">
                        {b.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-stone-300 mb-1">Contact Phone</label>
                  <input
                    type="tel"
                    inputMode="numeric"
                    maxLength={10}
                    pattern="[0-9]{10}"
                    value={createForm.phone}
                    onChange={(e) => setCreateForm({ ...createForm, phone: sanitizePhoneInput(e.target.value) })}
                    placeholder="10-digit mobile"
                    className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] text-slate-900 dark:text-stone-100 placeholder:text-stone-400 dark:placeholder:text-stone-600 rounded-xl font-mono focus:outline-none focus:border-emerald-500"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-stone-300 mb-1">Auto-Logout Timer</label>
                  <select
                    value={createForm.autoLogoutMinutes}
                    onChange={(e) => setCreateForm({ ...createForm, autoLogoutMinutes: Number(e.target.value) })}
                    className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] text-slate-900 dark:text-stone-100 rounded-xl font-semibold focus:outline-none focus:border-emerald-500"
                  >
                    <option value={0} className="dark:bg-[#112419]">Disabled (Default)</option>
                    <option value={15} className="dark:bg-[#112419]">15 mins idle</option>
                    <option value={30} className="dark:bg-[#112419]">30 mins idle</option>
                    <option value={60} className="dark:bg-[#112419]">1 hour idle</option>
                    <option value={120} className="dark:bg-[#112419]">2 hours idle</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-stone-300 mb-1">Collections Page View</label>
                  <div className="inline-flex items-center gap-1 bg-[#edf5ef] dark:bg-[#173122] p-1 rounded-xl border border-[#cde0d3] dark:border-[#244733]">
                    {(['MODERN', 'CLASSIC'] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setCreateForm({ ...createForm, collectionsViewMode: mode })}
                        className={`px-3 py-1.5 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                          createForm.collectionsViewMode === mode
                            ? 'bg-[#1f6337] dark:bg-emerald-600/35 text-white dark:!text-[#ecc26a] border border-transparent dark:border-[#ecc26a]/40 shadow-xs'
                            : 'text-stone-600 dark:text-stone-300 hover:bg-white/60'
                        }`}
                      >
                        {mode === 'MODERN' ? 'Modern (Default)' : 'Classic View'}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-stone-300 mb-1">Default SMS / WhatsApp Language</label>
                  <div className="inline-flex items-center gap-1 bg-[#edf5ef] dark:bg-[#173122] p-1 rounded-xl border border-[#cde0d3] dark:border-[#244733]">
                    {(['EN', 'TA'] as const).map((lng) => (
                      <button
                        key={lng}
                        type="button"
                        onClick={() => setCreateForm({ ...createForm, messageLanguage: lng })}
                        className={`px-3 py-1.5 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                          createForm.messageLanguage === lng
                            ? 'bg-[#1f6337] dark:bg-emerald-600/35 text-white dark:!text-[#ecc26a] border border-transparent dark:border-[#ecc26a]/40 shadow-xs'
                            : 'text-stone-600 dark:text-stone-300 hover:bg-white/60'
                        }`}
                      >
                        {lng === 'EN' ? 'English (Default)' : 'தமிழ் (Tamil)'}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#cde0d3] dark:border-[#244733]">
                <button
                  type="button"
                  onClick={() => setIsCreateOpen(false)}
                  className="px-4 py-2 border border-[#cde0d3] dark:border-[#244733] rounded-xl font-semibold text-slate-600 dark:text-stone-300 hover:bg-[#edf5ef] dark:hover:bg-[#173122] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={createUserMutation.isPending}
                  className="px-4 py-2 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white rounded-xl font-bold shadow-md disabled:opacity-50 cursor-pointer"
                >
                  {createUserMutation.isPending ? 'Saving...' : 'Create Account'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* LIGHTWEIGHT LIVE / LAST KNOWN COORDINATES MODAL */}
      {locatingUserId && (() => {
        const target = users.find((x: any) => String(x._id) === locatingUserId);
        if (!target) return null;
        const loc = target.lastLocation;
        const hasCoords = loc && typeof loc.lat === 'number' && typeof loc.lng === 'number';
        const coordString = hasCoords ? `${Number(loc.lat).toFixed(6)}, ${Number(loc.lng).toFixed(6)}` : '';
        const clientTag = target.lastClientType === 'PWA' ? 'PWA' : target.lastClientType === 'BROWSER' ? 'Web' : '';
        const locAgeMs = loc?.updatedAt ? Math.max(0, Date.now() - new Date(loc.updatedAt).getTime()) : Infinity;
        const isLiveGps = Boolean(target.active && target.isOnline && hasCoords && locAgeMs <= 3 * 60 * 1000);

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 dark:bg-black/75 p-4">
            <div className="bg-[#ffffff] dark:bg-[#112419] rounded-2xl max-w-md w-full overflow-hidden shadow-2xl border border-[#cde0d3] dark:border-[#244733] text-xs">
              <div className="px-5 py-3.5 bg-[#edf5ef] dark:bg-[#173122] border-b border-[#cde0d3] dark:border-[#244733] flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Crosshair className="w-4 h-4 text-sky-700 dark:text-sky-400" />
                  <div>
                    <h3 className="text-sm font-black text-stone-900 dark:text-white">
                      {isLiveGps ? 'Live User Coordinates' : 'Last Recorded Coordinates'}
                    </h3>
                    <p className="text-[11px] font-medium text-stone-600 dark:text-stone-400">
                      {target.name} • {target.role?.replace('_', ' ')}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setLocatingUserId(null)}
                  className="p-1 rounded-lg hover:bg-[#dcebe0] dark:hover:bg-[#1f412e] text-stone-600 dark:text-stone-400 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-3.5">
                <div className="flex items-center justify-between bg-[#f4f9f6] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl px-3.5 py-2.5">
                  <span className="font-bold text-stone-600 dark:text-stone-400">Presence Status</span>
                  {target.active && target.isOnline ? (
                    <span className="inline-flex items-center gap-1.5 font-bold text-emerald-700 dark:!text-emerald-400">
                      <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                      <span>Online{clientTag ? ` (${clientTag})` : ''}</span>
                    </span>
                  ) : (
                    <span className="font-semibold text-stone-600 dark:!text-stone-300">
                      Offline{target.lastSeenAt ? ` • Last seen ${formatIstPresenceTime(target.lastSeenAt)}` : ''}
                    </span>
                  )}
                </div>

                {hasCoords ? (
                  <div className="bg-[#edf5ef]/70 dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl p-3.5 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400">
                        GPS Coordinates (Lat, Lng)
                      </span>
                      {typeof loc.accuracy === 'number' && (
                        <span className="text-[10px] font-mono font-bold text-sky-700 dark:text-sky-400">
                          ±{Math.round(loc.accuracy)}m accuracy
                        </span>
                      )}
                    </div>
                    <p className="text-base font-mono font-black text-stone-900 dark:text-amber-200 select-all">
                      {coordString}
                    </p>
                    <div className="flex items-center justify-between text-[11px] text-stone-500 dark:text-stone-400">
                      <span>Captured: {loc.updatedAt ? formatIstPresenceTime(loc.updatedAt) : 'Unknown'}</span>
                      <span className={`font-bold ${isLiveGps ? 'text-emerald-700 dark:!text-emerald-400' : 'text-stone-500 dark:text-stone-400'}`}>
                        {isLiveGps ? 'Live GPS' : 'GPS Off / Last Saved'}
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="p-4 rounded-xl bg-stone-50 dark:bg-[#0d1d14] border border-stone-200 dark:border-[#244733] text-center text-stone-500 dark:text-stone-400">
                    No GPS coordinates recorded for this user yet.
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#cde0d3] dark:border-[#244733]">
                  <button
                    type="button"
                    disabled={isFetching}
                    onClick={() => void refetch()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl font-bold bg-[#edf5ef] dark:bg-[#173122] hover:bg-[#dcebe0] dark:hover:bg-[#1f412e] text-stone-800 dark:text-stone-200 border border-[#cde0d3] dark:border-[#244733] cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isFetching ? 'animate-spin' : ''}`} />
                    <span>{isFetching ? 'Refreshing...' : 'Refresh Live'}</span>
                  </button>

                  <div className="flex items-center gap-2">
                    {hasCoords && (
                      <button
                        type="button"
                        onClick={() => {
                          if (navigator.clipboard?.writeText) {
                            void navigator.clipboard.writeText(coordString);
                            setCopiedCoords(true);
                            setTimeout(() => setCopiedCoords(false), 2000);
                          }
                        }}
                        className="inline-flex items-center gap-1 px-3 py-2 rounded-xl font-bold bg-sky-50 dark:bg-sky-950/60 hover:bg-sky-100 text-sky-800 dark:!text-sky-300 border border-sky-200 dark:border-sky-800/60 cursor-pointer"
                      >
                        {copiedCoords ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{copiedCoords ? 'Copied' : 'Copy'}</span>
                      </button>
                    )}
                    {hasCoords && (
                      <a
                        href={buildGoogleMapsUrl(loc)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-3 py-2 rounded-xl font-bold bg-emerald-600 hover:bg-emerald-500 text-white shadow-xs"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>Google Maps</span>
                      </a>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
