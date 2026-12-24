import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { 
  UserCheck, 
  Plus, 
  ShieldCheck, 
  CheckCircle2, 
  XCircle, 
  Edit3, 
  Trash2,
  Search, 
  Users, 
  Building2, 
  KeyRound,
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
  X
} from 'lucide-react';
import { api } from '../services/api';
import { useBranch, useAuth } from '../context/appContexts';
import { usePagePermission } from '../hooks/usePagePermission';
import { BranchPermissionsMap, PermissionLevel } from '../types';
import { uiConfirm, uiAlert } from '../utils/uiConfirm';
import {
  ALL_PAGE_PERMISSIONS,
  buildEditableBranchPermissions,
  getDefaultBranchMapForRole,
  getPageCapabilities
} from '../utils/permissions';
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
  const { user, isAdmin, updateUserLocally, refreshUser } = useAuth();
  const { canCreate, canEdit, canDelete, isReadOnly } = usePagePermission('staff');
  const currentUserId = extractId(user?._id || (user as any)?.id);
  const myBranchId = extractId(user?.branchId) || extractId((user as any)?.branch);
  const queryClient = useQueryClient();

  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'ALL' | 'MAIN_ADMIN' | 'BRANCH_ADMIN' | 'BRANCH_MANAGER' | 'COLLECTION_STAFF'>('ALL');
  const [sortCol, setSortCol] = useState<string>('name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');

  const handleSort = (col: string) => {
    if (sortCol === col) {
      setSortDir(prev => prev === 'asc' ? 'desc' : 'asc');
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
    collectionsViewMode: 'MODERN' as 'MODERN' | 'CLASSIC'
  });

  // Edit / Reset Password Modal State
  const [editingUser, setEditingUser] = useState<any | null>(null);
  const [editForm, setEditForm] = useState({
    username: '',
    name: '',
    role: 'COLLECTION_STAFF' as 'MAIN_ADMIN' | 'BRANCH_ADMIN' | 'BRANCH_MANAGER' | 'COLLECTION_STAFF',
    branchId: '',
    phone: '',
    password: '',
    active: true,
    collectionsViewMode: 'MODERN' as 'MODERN' | 'CLASSIC'
  });

  // Dynamic Per-Branch 4-Level Permissions Modal State
  const [permissionsUser, setPermissionsUser] = useState<any | null>(null);
  const [branchPermsMap, setBranchPermsMap] = useState<BranchPermissionsMap>({});
  const [activePermBranchId, setActivePermBranchId] = useState<string>('');
  const [applyToAllRole, setApplyToAllRole] = useState<boolean>(false);
  const [permCollectionsViewMode, setPermCollectionsViewMode] = useState<'MODERN' | 'CLASSIC'>('MODERN');
  const [locatingUserId, setLocatingUserId] = useState<string | null>(null);
  const [copiedCoords, setCopiedCoords] = useState(false);

  const { data, isLoading, isFetching, refetch } = useQuery({
    queryKey: ['usersDirectory'],
    queryFn: () => api.getUsers({ includeInactive: true }),
    refetchInterval: locatingUserId ? 15 * 1000 : 60 * 1000,
    refetchIntervalInBackground: false
  });

  const createUserMutation = useMutation({
    mutationFn: (newU: any) => api.createUser(newU),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['usersDirectory'] });
      queryClient.invalidateQueries({ queryKey: ['staffList'] });
      queryClient.invalidateQueries({ queryKey: ['staffUsersList'] });
      setIsCreateOpen(false);
      setCreateForm({ username: '', password: '', name: '', role: 'COLLECTION_STAFF', branchId: '', phone: '', collectionsViewMode: 'MODERN' });
    },
    onError: (err: any) => {
      uiAlert(err.message || 'Failed to create staff account');
    }
  });

  const updateUserMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: any }) => api.updateUser(id, data),
    onSuccess: (_res, variables) => {
      queryClient.invalidateQueries({ queryKey: ['usersDirectory'] });
      queryClient.invalidateQueries({ queryKey: ['staffList'] });
      queryClient.invalidateQueries({ queryKey: ['staffUsersList'] });
      if (currentUserId && String(variables.id) === String(currentUserId)) {
        if (variables.data?.collectionsViewMode) {
          updateUserLocally({ collectionsViewMode: variables.data.collectionsViewMode });
        }
        refreshUser();
      }
      setEditingUser(null);
    },
    onError: (err: any) => {
      uiAlert(err.message || 'Failed to update staff account');
    }
  });

  const deleteUserMutation = useMutation({
    mutationFn: (id: string) => api.deleteUser(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['usersDirectory'] });
      queryClient.invalidateQueries({ queryKey: ['staffList'] });
      queryClient.invalidateQueries({ queryKey: ['staffUsersList'] });
    },
    onError: (err: any) => {
      uiAlert(err.message || 'Failed to delete user account');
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
      ? (createForm.role === 'MAIN_ADMIN' ? null : createForm.branchId)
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

  const handleOpenEdit = (user: any) => {
    setEditingUser(user);
    setEditForm({
      username: user.username || '',
      name: user.name || '',
      role: user.role || 'COLLECTION_STAFF',
      branchId: user.branchId ? (user.branchId._id || user.branchId) : '',
      phone: user.phone || '',
      password: '',
      active: user.active !== false,
      collectionsViewMode: user.collectionsViewMode === 'CLASSIC' ? 'CLASSIC' : 'MODERN'
    });
  };

  const handleEditSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUser) return;
    const cleanUsername = editForm.username.trim().toLowerCase();
    const cleanName = editForm.name.trim();
    if (!cleanName) {
      uiAlert('Staff full name cannot be blank.');
      return;
    }
    if (!cleanUsername || /\s/.test(cleanUsername)) {
      uiAlert('Please enter a valid username without spaces.');
      return;
    }
    if (editForm.password.length > 0 && editForm.password.trim().length < 6) {
      uiAlert('New password must be at least 6 characters.');
      return;
    }
    const phoneErr = validateOptionalPhone10(editForm.phone, 'Contact Phone', editingUser?.phone || '');
    if (phoneErr) {
      uiAlert(phoneErr);
      return;
    }
    const effectiveRole = isAdmin ? editForm.role : editingUser.role;
    const effectiveBranchId = isAdmin ? (effectiveRole === 'MAIN_ADMIN' ? null : editForm.branchId) : (editingUser.branchId?._id || editingUser.branchId);
    if (isAdmin && effectiveRole !== 'MAIN_ADMIN' && !effectiveBranchId) {
      uiAlert('Please select a branch for this staff account.');
      return;
    }
    const payload: any = {
      username: cleanUsername,
      name: cleanName,
      role: effectiveRole,
      branchId: effectiveBranchId,
      phone: editForm.phone,
      active: editForm.active,
      collectionsViewMode: editForm.collectionsViewMode
    };
    if (editForm.password.trim()) {
      payload.password = editForm.password.trim();
    }
    updateUserMutation.mutate({ id: editingUser._id, data: payload });
  };

  const handleOpenPermissions = (u: any) => {
    const matrix = buildEditableBranchPermissions(u, branches);
    const targetOwnBranch = extractId(u.branchId) || extractId(u.branch);
    const firstTab = (targetOwnBranch && matrix[targetOwnBranch]) ? targetOwnBranch : (branches[0]?._id || Object.keys(matrix)[0] || '');
    setPermissionsUser(u);
    setBranchPermsMap(matrix);
    setActivePermBranchId(firstTab);
    setApplyToAllRole(false);
    setPermCollectionsViewMode(u.collectionsViewMode === 'CLASSIC' ? 'CLASSIC' : 'MODERN');
  };

  const setPagePermissionLevel = (branchId: string, pageKey: string, level: PermissionLevel) => {
    const safeLevel = !isAdmin && level === 'DELETE' ? 'EDIT' : level;
    setBranchPermsMap((prev) => ({
      ...prev,
      [branchId]: {
        ...(prev[branchId] || {}),
        [pageKey]: safeLevel
      }
    }));
  };

  const setAllForBranchTab = (branchId: string, level: PermissionLevel) => {
    if (!permissionsUser || !branchId) return;
    const safeLevel = !isAdmin && level === 'DELETE' ? 'EDIT' : level;
    setBranchPermsMap((prev) => {
      const nextMap: Record<string, PermissionLevel> = {};
      for (const p of ALL_PAGE_PERMISSIONS) {
        if (!isAdmin && p.key === 'branches') {
          nextMap[p.key] = 'NONE';
        } else if (permissionsUser.role === 'MAIN_ADMIN' && (p.key === 'staff' || p.key === 'branches')) {
          nextMap[p.key] = 'DELETE';
        } else {
          nextMap[p.key] = safeLevel;
        }
      }
      return { ...prev, [branchId]: nextMap };
    });
  };

  const copyFromOwnBranchTab = (targetBranchId: string) => {
    if (!permissionsUser || !targetBranchId) return;
    const targetOwn = extractId(permissionsUser.branchId) || extractId(permissionsUser.branch);
    const sourceMap = (targetOwn && branchPermsMap[targetOwn]) || null;
    if (!sourceMap) return;
    const isTargetOwn = targetBranchId === targetOwn;
    const mapped: Record<string, PermissionLevel> = {};
    for (const p of ALL_PAGE_PERMISSIONS) {
      let lvl = sourceMap[p.key] || 'NONE';
      if (!isTargetOwn && permissionsUser.role !== 'MAIN_ADMIN' && (lvl === 'EDIT' || lvl === 'DELETE')) {
        lvl = 'VIEW';
      }
      mapped[p.key] = lvl;
    }
    setBranchPermsMap((prev) => ({
      ...prev,
      [targetBranchId]: mapped
    }));
  };

  const savePermissionsMutation = useMutation({
    mutationFn: async () => {
      if (!permissionsUser) return;
      if (applyToAllRole) {
        const targetUserBranch = extractId(permissionsUser.branchId) || extractId(permissionsUser.branch);
        return api.updateRolePermissions({
          role: permissionsUser.role,
          branchPermissions: branchPermsMap,
          collectionsViewMode: permCollectionsViewMode,
          ...(targetUserBranch ? { branchId: targetUserBranch } : {})
        });
      }
      return api.updateUser(permissionsUser._id, {
        branchPermissions: branchPermsMap,
        collectionsViewMode: permCollectionsViewMode
      });
    },
    onSuccess: (res: any) => {
      if (permissionsUser) {
        const curUserId = user?._id || (user as any)?.id;
        const targetUserId = permissionsUser._id || permissionsUser.id;
        const targetUserBranch = extractId(permissionsUser.branchId) || extractId(permissionsUser.branch);
        const isCurrent = curUserId && targetUserId && String(curUserId) === String(targetUserId);
        const isSameRole =
          applyToAllRole &&
          user?.role === permissionsUser.role &&
          (!targetUserBranch || !myBranchId || targetUserBranch === myBranchId);

        if (isCurrent || isSameRole) {
          updateUserLocally({ branchPermissions: branchPermsMap, collectionsViewMode: permCollectionsViewMode });
        }
        refreshUser();
      }
      queryClient.invalidateQueries({ queryKey: ['usersDirectory'] });
      queryClient.invalidateQueries({ queryKey: ['users'] });
      queryClient.invalidateQueries({ queryKey: ['staffUsersList'] });
      setPermissionsUser(null);
      uiAlert(res?.message || 'Per-branch permissions updated successfully!');
    },
    onError: (err: any) => {
      uiAlert(err.message || 'Failed to update permissions');
    }
  });

  const users: any[] = data?.users || [];

  // Filtered users
  const filteredUsers = users.filter((u) => {
    const matchesRole = roleFilter === 'ALL' || u.role === roleFilter;
    const matchesSearch = 
      search === '' || 
      u.name?.toLowerCase().includes(search.toLowerCase()) || 
      u.username?.toLowerCase().includes(search.toLowerCase()) ||
      u.phone?.toLowerCase().includes(search.toLowerCase()) ||
      u.role?.toLowerCase().includes(search.toLowerCase()) ||
      u.branchId?.name?.toLowerCase().includes(search.toLowerCase());
    return matchesRole && matchesSearch;
  });

  // Role stats
  const totalUsers = users.length;
  const adminCount = users.filter(u => u.role === 'MAIN_ADMIN').length;
  const branchAdminCount = users.filter(u => u.role === 'BRANCH_ADMIN').length;
  const managerCount = users.filter(u => u.role === 'BRANCH_MANAGER').length;
  const staffCount = users.filter(u => u.role === 'COLLECTION_STAFF').length;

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
          <h2 className="text-2xl font-black text-slate-900 dark:text-stone-100 tracking-tight">User Management & Staff Roles</h2>
          <p className="text-xs text-slate-500 dark:text-stone-400">
            Create, manage, and configure role-based permissions and passwords for all administrators, managers, and field staff
          </p>
        </div>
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

      {/* Summary Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <div className="bg-[#ffffff] dark:bg-[#112419] p-4 rounded-2xl border border-[#cde0d3] dark:border-[#244733] shadow-xs">
          <div className="flex items-center justify-between text-stone-500 dark:text-stone-400">
            <span className="text-[11px] font-semibold uppercase">Total Users</span>
            <Users className="w-4 h-4 text-amber-600 dark:text-amber-400" />
          </div>
          <p className="text-2xl font-black text-slate-900 dark:text-stone-100 mt-1">{totalUsers}</p>
          <p className="text-[10px] text-slate-400 dark:text-stone-500">All registered accounts</p>
        </div>
        <div className="bg-[#ffffff] dark:bg-[#112419] p-4 rounded-2xl border border-[#cde0d3] dark:border-[#244733] shadow-xs">
          <div className="flex items-center justify-between text-purple-600 dark:text-purple-400">
            <span className="text-[11px] font-semibold uppercase">Main Admins</span>
            <ShieldCheck className="w-4 h-4" />
          </div>
          <p className="text-2xl font-black text-purple-900 dark:text-purple-200 mt-1">{adminCount}</p>
          <p className="text-[10px] text-slate-400 dark:text-stone-500">Cross-branch & approvals</p>
        </div>
        <div className="bg-[#ffffff] dark:bg-[#112419] p-4 rounded-2xl border border-[#cde0d3] dark:border-[#244733] shadow-xs">
          <div className="flex items-center justify-between text-indigo-600 dark:text-indigo-400">
            <span className="text-[11px] font-semibold uppercase">Branch Admins</span>
            <ShieldCheck className="w-4 h-4" />
          </div>
          <p className="text-2xl font-black text-indigo-900 dark:text-indigo-200 mt-1">{branchAdminCount}</p>
          <p className="text-[10px] text-slate-400 dark:text-stone-500">Branch admins & controls</p>
        </div>
        <div className="bg-[#ffffff] dark:bg-[#112419] p-4 rounded-2xl border border-[#cde0d3] dark:border-[#244733] shadow-xs">
          <div className="flex items-center justify-between text-blue-600 dark:text-blue-400">
            <span className="text-[11px] font-semibold uppercase">Branch Managers</span>
            <Building2 className="w-4 h-4" />
          </div>
          <p className="text-2xl font-black text-blue-900 dark:text-blue-200 mt-1">{managerCount}</p>
          <p className="text-[10px] text-slate-400 dark:text-stone-500">Branch operations heads</p>
        </div>
        <div className="bg-[#ffffff] dark:bg-[#112419] p-4 rounded-2xl border border-[#cde0d3] dark:border-[#244733] shadow-xs col-span-2 sm:col-span-1">
          <div className="flex items-center justify-between text-teal-600 dark:text-teal-400">
            <span className="text-[11px] font-semibold uppercase">Collection Staff</span>
            <UserCheck className="w-4 h-4" />
          </div>
          <p className="text-2xl font-black text-teal-900 dark:text-teal-200 mt-1">{staffCount}</p>
          <p className="text-[10px] text-slate-400 dark:text-stone-500">Route field officers</p>
        </div>
      </div>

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
                  ? 'bg-[#163322] dark:bg-amber-500 text-amber-300 dark:text-stone-950 font-bold shadow-xs border border-emerald-800/60 dark:border-amber-400'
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
        frozen={Boolean(isCreateOpen || editingUser || permissionsUser || locatingUserId)}
        version={`${users.length}|${roleFilter}|${search}|${sortCol}|${sortDir}|${users.map((u: any) => `${u._id}:${u.isOnline ? 1 : 0}:${u.lastSeenAt || ''}:${u.lastLocation?.updatedAt || ''}`).join(',')}`}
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
            <tbody className="divide-y divide-[#dcebe0] dark:divide-[#244733]">
              {isLoading ? (
                <GlassTableSkeleton rows={5} columns={8} />
              ) : sortedUsers.length > 0 ? (
                sortedUsers.map((u: any) => {
                  const targetUserId = extractId(u._id || u.id);
                  const isSelf = Boolean(currentUserId && targetUserId && currentUserId === targetUserId);
                  const targetBranchId = extractId(u.branchId) || extractId(u.branch);
                  const rowCaps = getPageCapabilities(user, 'staff', targetBranchId || myBranchId);

                  const canConfigurePermissions = !isReadOnly && canEdit && rowCaps.canEdit && (
                    isAdmin
                    || (!isSelf && u.role !== 'MAIN_ADMIN' && u.role !== 'BRANCH_ADMIN')
                  );

                  const canEditUser = !isReadOnly && canEdit && rowCaps.canEdit && (
                    isAdmin
                    || (isSelf || (u.role !== 'MAIN_ADMIN' && u.role !== 'BRANCH_ADMIN'))
                  );

                  const canDeleteUser = !isReadOnly && canDelete && rowCaps.canDelete && !isSelf && u.role !== 'MAIN_ADMIN' && (
                    isAdmin
                    || u.role !== 'BRANCH_ADMIN'
                  );

                  const hasAnyAction = canConfigurePermissions || canEditUser || canDeleteUser;

                  return (
                    <tr key={u._id} className="hover:bg-[#edf5ef] dark:hover:bg-[#173122] transition">
                      <td className="px-4 py-3 font-semibold"><span className="text-slate-900 dark:!text-stone-100">{u.name}</span></td>
                      <td className="px-4 py-3 font-mono"><span className="text-slate-600 dark:!text-stone-300">{u.username}</span></td>
                      <td className="px-4 py-3">
                        <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold ${
                          u.role === 'MAIN_ADMIN' ? 'bg-purple-100 dark:bg-purple-950/70 text-purple-800 dark:!text-purple-300 border border-purple-200 dark:border-purple-800/60' :
                          u.role === 'BRANCH_ADMIN' ? 'bg-indigo-100 dark:bg-indigo-950/70 text-indigo-800 dark:!text-indigo-300 border border-indigo-200 dark:border-indigo-800/60' :
                          u.role === 'BRANCH_MANAGER' ? 'bg-blue-100 dark:bg-blue-950/70 text-blue-800 dark:!text-blue-300 border border-blue-200 dark:border-blue-800/60' :
                          'bg-teal-100 dark:bg-teal-950/70 text-teal-800 dark:!text-teal-300 border border-teal-200 dark:border-teal-800/60'
                        }`}>
                          <ShieldCheck className="w-3 h-3" />
                          <span>{u.role?.replace('_', ' ')}</span>
                        </span>
                      </td>
                      <td className="px-4 py-3 font-medium">
                        {u.branchId ? <span className="text-slate-700 dark:!text-stone-300">{u.branchId.name}</span> : <span className="text-slate-400 dark:!text-stone-500 font-mono italic">Global (All Branches)</span>}
                      </td>
                      <td className="px-4 py-3 font-mono"><span className="text-slate-600 dark:!text-stone-400">{u.phone || '-'}</span></td>
                      <td className="px-4 py-3 text-center">
                        <div className="inline-flex flex-col items-center gap-1">
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            u.active ? 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:!text-emerald-300 border border-emerald-300 dark:border-emerald-800/60' : 'bg-rose-100 dark:bg-rose-950/70 text-rose-800 dark:!text-rose-300 border border-rose-300 dark:border-rose-800/60'
                          }`}>
                            {u.active ? <CheckCircle2 className="w-2.5 h-2.5" /> : <XCircle className="w-2.5 h-2.5" />}
                            <span>{u.active ? 'ACTIVE' : 'INACTIVE'}</span>
                          </span>
                          {(() => {
                            const clientTag = u.lastClientType === 'PWA' ? 'PWA' : (u.lastClientType === 'BROWSER' ? 'Web' : '');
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
                        </div>
                      </td>
                      <td className="px-4 py-3 text-center">
                        <div className="inline-flex flex-col items-center gap-1">
                          {u.active && u.isOnline ? (
                            <span className="text-[10px] font-bold text-emerald-700 dark:!text-emerald-400">
                              Active now
                            </span>
                          ) : u.lastSeenAt ? (
                            <span
                              className="text-[10px] font-semibold text-stone-600 dark:!text-stone-300"
                              title={`Last seen: ${formatIstPresenceTime(u.lastSeenAt)}`}
                            >
                              {formatRelativeLastSeen(u.lastSeenAt)}
                            </span>
                          ) : (
                            <span className="text-[10px] font-medium text-stone-400 dark:!text-stone-500 italic">
                              Never active
                            </span>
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
                        {!hasAnyAction ? (
                          <span className="text-stone-400 dark:text-stone-500 font-mono text-[11px]">Read-Only</span>
                        ) : (
                          <div className="flex items-center justify-end gap-1.5">
                            {canConfigurePermissions && (
                              <button
                                onClick={() => handleOpenPermissions(u)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/60 text-amber-900 dark:text-amber-300 border border-amber-300 dark:border-amber-700/60 rounded-xl text-xs font-bold transition cursor-pointer"
                                title="Configure Dynamic Page Access Permissions"
                              >
                                <ShieldCheck className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                                <span>Permissions</span>
                              </button>
                            )}
                            {canEditUser && (
                              <button
                                onClick={() => handleOpenEdit(u)}
                                className="inline-flex items-center gap-1.5 px-3 py-1 bg-[#edf5ef] dark:bg-[#173122] hover:bg-[#dcebe0] dark:hover:bg-[#244733] text-stone-700 dark:text-stone-200 border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-semibold transition cursor-pointer"
                              >
                                <Edit3 className="w-3.5 h-3.5 text-stone-500 dark:text-stone-400" />
                                <span>Edit / Reset</span>
                              </button>
                            )}
                            {canDeleteUser && (
                              <button
                                type="button"
                                disabled={deleteUserMutation.isPending}
                                onClick={async () => {
                                  const ok = await uiConfirm({
                                    title: 'Delete User Account',
                                    subtitle: `${u.name} (${u.username})`,
                                    message: `Are you sure you want to permanently delete user account "${u.name}" (${u.username})?`,
                                    details: 'This action cannot be undone.',
                                    tone: 'danger',
                                    confirmLabel: 'Yes, Delete Account'
                                  });
                                  if (ok) {
                                    deleteUserMutation.mutate(u._id);
                                  }
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-900/60 disabled:opacity-50 text-rose-700 dark:text-rose-300 font-bold rounded-xl text-xs border border-rose-300 dark:border-rose-800/60 transition cursor-pointer"
                                title="Delete User Account"
                              >
                                <Trash2 className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400" />
                                <span>{deleteUserMutation.isPending ? 'Deleting...' : 'Delete'}</span>
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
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
                <UserCheck className="w-5 h-5 text-amber-600 dark:text-amber-400" />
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
                    value={isAdmin ? createForm.branchId : (myBranchId || createForm.branchId)}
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
                <label className="block font-semibold text-slate-700 dark:text-stone-300 mb-1">Collections Page View</label>
                <div className="inline-flex items-center gap-1 bg-[#edf5ef] dark:bg-[#173122] p-1 rounded-xl border border-[#cde0d3] dark:border-[#244733]">
                  {(['MODERN', 'CLASSIC'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setCreateForm({ ...createForm, collectionsViewMode: mode })}
                      className={`px-3 py-1.5 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                        createForm.collectionsViewMode === mode
                          ? 'bg-[#1f6337] text-white shadow-xs'
                          : 'text-stone-600 dark:text-stone-300 hover:bg-white/60'
                      }`}
                    >
                      {mode === 'MODERN' ? 'Modern (Default)' : 'Classic View'}
                    </button>
                  ))}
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
                  className="px-4 py-2 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white rounded-xl font-bold shadow-md shadow-emerald-950/20 disabled:opacity-50 cursor-pointer"
                >
                  {createUserMutation.isPending ? 'Saving...' : 'Create Account'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* EDIT USER & RESET PASSWORD MODAL */}
      {editingUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 dark:bg-black/75 p-4">
          <div className="bg-[#ffffff] dark:bg-[#112419] rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-[#cde0d3] dark:border-[#244733] max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#cde0d3] dark:border-[#244733] pb-3">
              <h3 className="text-lg font-black text-slate-900 dark:text-stone-100 flex items-center gap-2">
                <KeyRound className="w-5 h-5 text-amber-600 dark:text-amber-400" />
                <span>Edit User: {editingUser.username}</span>
              </h3>
              <button
                type="button"
                onClick={() => setEditingUser(null)}
                className="p-1 rounded-lg text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 hover:bg-[#edf5ef] dark:hover:bg-[#173122] transition cursor-pointer"
                aria-label="Close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleEditSubmit} className="space-y-3.5 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-stone-300 mb-1">Full Name *</label>
                  <input
                    type="text"
                    required
                    value={editForm.name}
                    onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                    className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] text-slate-900 dark:text-stone-100 rounded-xl focus:outline-none focus:border-emerald-500"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-stone-300 mb-1">Username *</label>
                  <input
                    type="text"
                    required
                    value={editForm.username}
                    onChange={(e) => setEditForm({ ...editForm, username: e.target.value.replace(/\s+/g, '').toLowerCase() })}
                    placeholder="Enter login username"
                    className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] text-slate-900 dark:text-stone-100 placeholder:text-stone-400 dark:placeholder:text-stone-600 rounded-xl focus:outline-none focus:border-emerald-500 lowercase font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-stone-300 mb-1">System Role *</label>
                  <select
                    disabled={!isAdmin}
                    value={editForm.role}
                    onChange={(e) => setEditForm({ ...editForm, role: e.target.value as any })}
                    className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] text-slate-900 dark:text-stone-100 rounded-xl font-semibold focus:outline-none focus:border-emerald-500 disabled:opacity-50"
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
                    disabled={!isAdmin || editForm.role === 'MAIN_ADMIN'}
                    value={editForm.branchId}
                    onChange={(e) => setEditForm({ ...editForm, branchId: e.target.value })}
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

              <div>
                <label className="block font-semibold text-slate-700 dark:text-stone-300 mb-1">Contact Phone</label>
                <input
                  type="tel"
                  inputMode="numeric"
                  maxLength={10}
                  pattern="[0-9]{10}"
                  value={editForm.phone}
                  onChange={(e) => setEditForm({ ...editForm, phone: sanitizePhoneInput(e.target.value) })}
                  placeholder="10-digit mobile"
                  className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] text-slate-900 dark:text-stone-100 rounded-xl font-mono focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="pt-2 border-t border-[#cde0d3] dark:border-[#244733]">
                <label className="block font-semibold text-slate-700 dark:text-stone-300 mb-1 flex items-center gap-1.5">
                  <KeyRound className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                  <span>Reset Password (leave empty to keep current password)</span>
                </label>
                <input
                  type="password"
                  value={editForm.password}
                  onChange={(e) => setEditForm({ ...editForm, password: e.target.value })}
                  placeholder="Enter new password to reset"
                  className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] text-slate-900 dark:text-stone-100 placeholder:text-stone-400 dark:placeholder:text-stone-600 rounded-xl focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="flex items-center gap-2 pt-2">
                <input
                  type="checkbox"
                  id="userActiveToggle"
                  checked={editForm.active}
                  onChange={(e) => setEditForm({ ...editForm, active: e.target.checked })}
                  className="rounded text-amber-600 focus:ring-emerald-500 accent-amber-600 w-4 h-4 cursor-pointer"
                />
                <label htmlFor="userActiveToggle" className="font-semibold text-slate-700 dark:text-stone-300 cursor-pointer">
                  Account is Active (uncheck to deactivate access)
                </label>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 dark:text-stone-300 mb-1">Collections Route View Mode</label>
                <div className="inline-flex items-center gap-1 bg-[#edf5ef] dark:bg-[#173122] p-1 rounded-xl border border-[#cde0d3] dark:border-[#244733]">
                  {(['MODERN', 'CLASSIC'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setEditForm({ ...editForm, collectionsViewMode: mode })}
                      className={`px-3 py-1.5 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                        editForm.collectionsViewMode === mode
                          ? 'bg-[#1f6337] text-white shadow-xs'
                          : 'text-stone-600 dark:text-stone-300 hover:bg-white/60'
                      }`}
                    >
                      {mode === 'MODERN' ? 'Modern (Pay Accordion)' : 'Classic (Open Tables)'}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#cde0d3] dark:border-[#244733]">
                <button
                  type="button"
                  onClick={() => setEditingUser(null)}
                  className="px-4 py-2 border border-[#cde0d3] dark:border-[#244733] rounded-xl font-semibold text-slate-600 dark:text-stone-300 hover:bg-[#edf5ef] dark:hover:bg-[#173122] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={updateUserMutation.isPending}
                  className="px-4 py-2 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white rounded-xl font-bold shadow-md shadow-emerald-950/20 disabled:opacity-50 cursor-pointer"
                >
                  {updateUserMutation.isPending ? 'Updating...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* DYNAMIC PER-BRANCH 4-LEVEL PERMISSIONS MODAL */}
      {permissionsUser && (() => {
        const targetOwnBranchId = extractId(permissionsUser.branchId) || extractId(permissionsUser.branch);
        const currentTabMap = branchPermsMap[activePermBranchId] || {};
        const isCurrentTabOwnBranch = Boolean(targetOwnBranchId && activePermBranchId === targetOwnBranchId);
        const countLevel = (lvl: PermissionLevel) =>
          ALL_PAGE_PERMISSIONS.filter((p) => (currentTabMap[p.key] || 'NONE') === lvl).length;

        const LEVEL_OPTIONS: { value: PermissionLevel; label: string; hint: string; activeCls: string }[] = [
          {
            value: 'NONE',
            label: 'None',
            hint: 'Hidden & Blocked',
            activeCls: 'bg-stone-700 text-white border-stone-800 dark:bg-stone-600'
          },
          {
            value: 'VIEW',
            label: 'View',
            hint: 'Read Only',
            activeCls: 'bg-amber-500 text-stone-950 border-amber-600'
          },
          {
            value: 'EDIT',
            label: 'Edit',
            hint: 'Create & Edit (No Delete)',
            activeCls: 'bg-sky-600 text-white border-sky-700'
          },
          {
            value: 'DELETE',
            label: 'Full / Del',
            hint: 'Full Access (Incl. Delete)',
            activeCls: 'bg-emerald-600 text-white border-emerald-700'
          }
        ];

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/65 dark:bg-black/80 p-3 sm:p-4 overflow-y-auto">
            <div className="bg-[#ffffff] dark:bg-[#112419] rounded-2xl max-w-4xl w-full p-5 sm:p-6 space-y-4 shadow-2xl border border-[#cde0d3] dark:border-[#244733] text-xs max-h-[94vh] flex flex-col">
              {/* Header */}
              <div className="flex items-start justify-between border-b border-[#cde0d3] dark:border-[#244733] pb-3 shrink-0">
                <div>
                  <h3 className="text-base font-black text-stone-900 dark:text-white flex items-center gap-2">
                    <ShieldCheck className="w-5 h-5 text-amber-700 dark:text-amber-500" />
                    <span>Branch & Action Permissions: {permissionsUser.name}</span>
                  </h3>
                  <p className="text-[11px] text-stone-500 dark:text-stone-400 mt-1">
                    Configure per-branch page access separately for each branch: <strong>View</strong> = Read-Only, <strong>Edit</strong> = Create, edit &amp; approvals (no delete), <strong>Full / Del</strong> = Delete, reverse &amp; resets (Main Admin assigned).
                  </p>
                  <div className="flex flex-wrap items-center gap-2 mt-2">
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 dark:bg-amber-950/80 text-amber-900 dark:text-amber-300 border border-amber-300 dark:border-amber-700/60">
                      Role: {permissionsUser.role}
                    </span>
                    <span className="text-[11px] text-stone-600 dark:text-stone-400 font-medium">
                      Username: <strong className="font-mono text-stone-900 dark:text-amber-200">{permissionsUser.username}</strong>
                    </span>
                    {permissionsUser.branchId?.name && (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 dark:bg-emerald-950/60 text-emerald-900 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800">
                        Home Branch: {permissionsUser.branchId.name} ({permissionsUser.branchId.code})
                      </span>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setPermissionsUser(null)}
                  className="text-stone-400 hover:text-stone-700 dark:text-stone-400 dark:hover:text-stone-200 text-xl font-bold p-1 cursor-pointer"
                >
                  &times;
                </button>
              </div>

              {/* Per-Branch Tabs */}
              <div className="flex flex-wrap items-center gap-2 border-b border-[#cde0d3] dark:border-[#244733] pb-3 shrink-0">
                {branches.map((b) => {
                  const bid = String(b._id);
                  const isOwn = Boolean(targetOwnBranchId && bid === targetOwnBranchId);
                  const isActive = activePermBranchId === bid;
                  const tabMap = branchPermsMap[bid] || {};
                  const activeCount = ALL_PAGE_PERMISSIONS.filter((p) => (tabMap[p.key] || 'NONE') !== 'NONE').length;

                  return (
                    <button
                      key={bid}
                      type="button"
                      onClick={() => setActivePermBranchId(bid)}
                      className={`flex items-center gap-2 px-3 py-2 rounded-xl border text-xs font-bold transition cursor-pointer ${
                        isActive
                          ? 'bg-[#1f6337] text-white border-amber-700 shadow-sm'
                          : 'bg-[#edf5ef] dark:bg-[#173122] text-stone-700 dark:text-stone-300 border-[#cde0d3] dark:border-[#244733] hover:bg-[#dcebe0]'
                      }`}
                    >
                      <Building2 className="w-3.5 h-3.5 shrink-0" />
                      <span>{b.name} ({b.code})</span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[9px] font-black uppercase ${
                          isActive
                            ? 'bg-white/20 text-white border border-white/40'
                            : isOwn
                            ? 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-800 dark:!text-emerald-300 border border-emerald-300 dark:border-emerald-500/40'
                            : 'bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:!text-amber-300 border border-amber-300 dark:border-amber-500/40'
                        }`}
                      >
                        {isOwn ? 'Own Branch' : 'Other Branch'}
                      </span>
                      <span className="text-[10px] opacity-75">({activeCount})</span>
                    </button>
                  );
                })}
              </div>

              {/* Quick Actions Bar for Selected Branch */}
              <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-[#edf5ef] dark:bg-[#173122] border border-emerald-800/20 dark:border-emerald-800/50 shrink-0">
                <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
                  {(isCurrentTabOwnBranch || permissionsUser.role === 'MAIN_ADMIN') && (
                    <>
                      <span className="text-emerald-800 dark:text-emerald-300">{countLevel('DELETE')} Full/Del</span>
                      <span className="text-stone-400">•</span>
                      <span className="text-sky-800 dark:text-sky-300">{countLevel('EDIT')} Edit</span>
                      <span className="text-stone-400">•</span>
                    </>
                  )}
                  <span className="text-amber-800 dark:text-amber-300">{countLevel('VIEW')} View</span>
                  <span className="text-stone-400">•</span>
                  <span className="text-stone-500 dark:text-stone-400">{countLevel('NONE')} None</span>
                  {!isCurrentTabOwnBranch && permissionsUser.role !== 'MAIN_ADMIN' && (
                    <span className="ml-1 px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-black">
                      Other Branch: View-Only Permitted
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setAllForBranchTab(activePermBranchId, 'VIEW')}
                    className="px-2 py-1 bg-amber-100 hover:bg-amber-200 text-amber-950 font-bold rounded-lg border border-amber-300 cursor-pointer text-[11px]"
                  >
                    All View
                  </button>
                  {(isCurrentTabOwnBranch || permissionsUser.role === 'MAIN_ADMIN') && (
                    <>
                      <button
                        type="button"
                        onClick={() => setAllForBranchTab(activePermBranchId, 'EDIT')}
                        className="px-2 py-1 bg-sky-100 hover:bg-sky-200 text-sky-950 font-bold rounded-lg border border-sky-300 cursor-pointer text-[11px]"
                      >
                        All Edit
                      </button>
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() => setAllForBranchTab(activePermBranchId, 'DELETE')}
                          className="px-2 py-1 bg-emerald-100 hover:bg-emerald-200 text-emerald-950 font-bold rounded-lg border border-emerald-300 cursor-pointer text-[11px]"
                        >
                          All Full/Del
                        </button>
                      )}
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => setAllForBranchTab(activePermBranchId, 'NONE')}
                    className="px-2 py-1 bg-white dark:bg-[#112419] hover:bg-stone-100 text-stone-700 dark:text-stone-300 font-bold rounded-lg border border-[#cde0d3] dark:border-[#244733] cursor-pointer text-[11px]"
                  >
                    Clear All
                  </button>
                  {!isCurrentTabOwnBranch && targetOwnBranchId && (
                    <button
                      type="button"
                      onClick={() => copyFromOwnBranchTab(activePermBranchId)}
                      className="px-2 py-1 bg-purple-100 hover:bg-purple-200 text-purple-900 font-bold rounded-lg border border-purple-300 cursor-pointer text-[11px]"
                    >
                      Mirror Allowed as View
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      setBranchPermsMap((prev) => ({
                        ...prev,
                        [activePermBranchId]: getDefaultBranchMapForRole(permissionsUser.role, isCurrentTabOwnBranch)
                      }))
                    }
                    className="px-2 py-1 bg-white dark:bg-[#112419] hover:bg-stone-100 text-amber-900 dark:text-amber-200 font-bold rounded-lg border border-amber-300 dark:border-amber-700/60 cursor-pointer text-[11px]"
                  >
                    Role Defaults
                  </button>
                </div>
              </div>

              {/* Scrollable Page Rows Grouped by Category */}
              <div className="flex-1 overflow-y-auto space-y-4 pr-1">
                {(['OPERATIONS', 'FINANCE', 'ADMINISTRATION'] as const).map((cat) => {
                  const catPages = ALL_PAGE_PERMISSIONS.filter((p) => p.category === cat);
                  if (catPages.length === 0) return null;

                  const catLabels: Record<string, string> = {
                    OPERATIONS: 'Operations & Field Collections',
                    FINANCE: 'Finance & Cashbook Ledger',
                    ADMINISTRATION: 'System Administration & Master DB'
                  };

                  return (
                    <div key={cat} className="space-y-2">
                      <h4 className="text-[10px] font-black uppercase tracking-wider text-amber-900 dark:text-amber-300 bg-amber-50 dark:bg-[#173122] px-2 py-1 rounded-md border border-amber-200 dark:border-emerald-800/60 inline-block">
                        {catLabels[cat]}
                      </h4>
                      <div className="space-y-1.5">
                        {catPages.map((p) => {
                          const currentLvl: PermissionLevel = currentTabMap[p.key] || 'NONE';
                          const isLockedForRole =
                            (!isAdmin && p.key === 'branches') ||
                            (permissionsUser.role === 'MAIN_ADMIN' && (p.key === 'staff' || p.key === 'branches'));

                          return (
                            <div
                              key={p.key}
                              className={`flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 rounded-xl border transition ${
                                currentLvl !== 'NONE'
                                  ? 'bg-[#f5faf6] dark:bg-[#173122] border-amber-300/80 dark:border-amber-700/50'
                                  : 'bg-white dark:bg-[#0d1d14] border-[#cde0d3] dark:border-[#244733]'
                              }`}
                            >
                              <div className="min-w-0 flex-1">
                                <span className="font-bold block text-stone-900 dark:text-stone-100 text-xs">
                                  {p.label}
                                </span>
                                <span className="text-[10px] text-stone-500 dark:text-stone-400 block leading-tight mt-0.5">
                                  {p.description}
                                </span>
                              </div>

                              <div className="flex items-center gap-1 shrink-0 bg-stone-100 dark:bg-[#09150e] p-1 rounded-xl border border-[#cde0d3] dark:border-[#244733]">
                                {LEVEL_OPTIONS.map((opt) => {
                                  const isOtherBranchRestricted =
                                    !isCurrentTabOwnBranch &&
                                    permissionsUser.role !== 'MAIN_ADMIN' &&
                                    (opt.value === 'EDIT' || opt.value === 'DELETE');
                                  const isFullDelRestricted = !isAdmin && opt.value === 'DELETE';
                                  if (isOtherBranchRestricted || isFullDelRestricted) return null;

                                  const isSelected = currentLvl === opt.value;
                                  return (
                                    <button
                                      key={opt.value}
                                      type="button"
                                      disabled={isLockedForRole}
                                      title={isLockedForRole ? 'Locked for this role' : opt.hint}
                                      onClick={() => setPagePermissionLevel(activePermBranchId, p.key, opt.value)}
                                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                                        isSelected
                                          ? `${opt.activeCls} shadow-xs`
                                          : 'bg-transparent border-transparent text-stone-600 dark:text-stone-400 hover:bg-white/70 dark:hover:bg-[#173122]'
                                      }`}
                                    >
                                      {opt.label}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Bulk Role Option, Collections Layout Mode & Footer Submit */}
              <div className="pt-3 border-t border-[#cde0d3] dark:border-[#244733] shrink-0 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 rounded-xl bg-[#f5faf6] dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733]">
                  <div>
                    <span className="font-bold text-stone-900 dark:text-stone-100 block text-xs">
                      Collections Page Layout Mode
                    </span>
                    <span className="text-[10px] text-stone-500 dark:text-stone-400">
                      Modern starts groups collapsed with Pay / Paid; Classic keeps tables expanded with Collect Full Group.
                    </span>
                  </div>
                  <div className="inline-flex items-center gap-1 bg-white dark:bg-[#0d1d14] p-1 rounded-xl border border-[#cde0d3] dark:border-[#244733] shrink-0">
                    {(['MODERN', 'CLASSIC'] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setPermCollectionsViewMode(mode)}
                        className={`px-3 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                          permCollectionsViewMode === mode
                            ? mode === 'MODERN'
                              ? 'bg-emerald-700 text-white shadow-xs'
                              : 'bg-[#1f6337] text-white shadow-xs'
                            : 'text-stone-600 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-[#173122]'
                        }`}
                      >
                        {mode === 'MODERN' ? 'Modern (Default)' : 'Classic'}
                      </button>
                    ))}
                  </div>
                </div>

                <label className="flex items-center gap-2 p-2.5 rounded-xl bg-orange-50/70 dark:bg-[#173122] border border-orange-300 dark:border-amber-700/60 text-orange-950 dark:text-amber-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={applyToAllRole}
                    onChange={(e) => setApplyToAllRole(e.target.checked)}
                    className="rounded text-amber-600 focus:ring-emerald-500 accent-amber-600 w-4 h-4 cursor-pointer"
                  />
                  <span className="font-bold text-[11px]">
                    Apply this branch permission matrix to ALL users with role "{permissionsUser.role}" in {permissionsUser.branchId?.name || 'their home scope'}
                  </span>
                </label>

                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setPermissionsUser(null)}
                    className="px-4 py-2 border border-[#cde0d3] dark:border-[#244733] rounded-xl font-bold text-stone-700 dark:text-stone-300 hover:bg-[#edf5ef] dark:hover:bg-[#173122] cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={savePermissionsMutation.isPending}
                    onClick={async () => {
                      const ok = await uiConfirm({
                        title: applyToAllRole ? `Apply Permissions to All ${permissionsUser.role} Users?` : 'Save Branch Permissions?',
                        subtitle: `${permissionsUser.name} • ${permissionsUser.role}`,
                        message: applyToAllRole
                          ? `Are you sure you want to overwrite permissions and collections UI mode for ALL ${permissionsUser.role} users in this branch scope?`
                          : `Save updated per-branch permissions for ${permissionsUser.name}?`,
                        tone: applyToAllRole ? 'warning' : 'info',
                        confirmLabel: applyToAllRole ? 'Yes, Apply to All' : 'Yes, Save Permissions'
                      });
                      if (ok) savePermissionsMutation.mutate();
                    }}
                    className="px-5 py-2 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white font-bold rounded-xl shadow-xs transition cursor-pointer disabled:opacity-50"
                  >
                    {savePermissionsMutation.isPending
                      ? 'Saving Permissions...'
                      : applyToAllRole
                      ? `Save & Apply to All ${permissionsUser.role} Users`
                      : 'Save Per-Branch Permissions'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}
      {/* LIGHTWEIGHT LIVE / LAST KNOWN COORDINATES MODAL */}
      {locatingUserId && (() => {
        const target = users.find((x: any) => String(x._id) === locatingUserId);
        if (!target) return null;
        const loc = target.lastLocation;
        const hasCoords = loc && typeof loc.lat === 'number' && typeof loc.lng === 'number';
        const coordString = hasCoords ? `${Number(loc.lat).toFixed(6)}, ${Number(loc.lng).toFixed(6)}` : '';
        const clientTag = target.lastClientType === 'PWA' ? 'PWA' : (target.lastClientType === 'BROWSER' ? 'Web' : '');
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
