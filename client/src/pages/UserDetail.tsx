import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Building2,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Crosshair,
  Edit3,
  ExternalLink,
  KeyRound,
  Laptop,
  LogOut,
  MapPin,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Timer,
  Trash2,
  UserCheck,
  XCircle
} from 'lucide-react';
import { api } from '../services/api';
import { useAuth, useBranch } from '../context/appContexts';
import { usePagePermission } from '../hooks/usePagePermission';
import { BranchPermissionsMap, PermissionLevel } from '../types';
import {
  ALL_PAGE_PERMISSIONS,
  buildEditableBranchPermissions,
  getDefaultBranchMapForRole,
  getPageCapabilities
} from '../utils/permissions';
import { sanitizePhoneInput, validateOptionalPhone10 } from '../utils/phoneValidation';
import { buildGoogleMapsUrl } from '../utils/location';
import { uiAlert, uiConfirm } from '../utils/uiConfirm';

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

const formatIstTime = (iso?: string | null): string => {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true
    });
  } catch {
    return String(iso);
  }
};

const formatRelativeLastSeen = (iso?: string | null): string => {
  if (!iso) return 'Never active';
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts) || ts <= 0) return 'Offline';
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return formatIstTime(iso);
};

const EVENT_BADGE_MAP: Record<string, { label: string; cls: string }> = {
  LOGIN_SUCCESS: {
    label: 'Login Success',
    cls: 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800'
  },
  LOGIN_FAILED: {
    label: 'Login Failed',
    cls: 'bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300 border-rose-300 dark:border-rose-800'
  },
  LOGOUT: {
    label: 'Logout',
    cls: 'bg-stone-100 dark:bg-stone-800/70 text-stone-700 dark:text-stone-300 border-stone-300 dark:border-stone-700'
  },
  AUTO_LOGOUT: {
    label: 'Auto-Logout',
    cls: 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800'
  },
  FORCE_LOGOUT_USER: {
    label: 'Force Logout',
    cls: 'bg-rose-100 dark:bg-rose-950/60 text-rose-900 dark:text-rose-300 border-rose-300 dark:border-rose-800'
  },
  FORCE_LOGOUT_ALL: {
    label: 'Global Logout',
    cls: 'bg-rose-100 dark:bg-rose-950/60 text-rose-900 dark:text-rose-300 border-rose-300 dark:border-rose-800'
  },
  PASSWORD_CHANGE_REQUESTED: {
    label: 'Pwd Change Req',
    cls: 'bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border-amber-300 dark:border-amber-800'
  },
  PASSWORD_CHANGED: {
    label: 'Password Changed',
    cls: 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800'
  },
  PASSWORD_CHANGE_REJECTED: {
    label: 'Pwd Req Rejected',
    cls: 'bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300 border-rose-300 dark:border-rose-800'
  },
  PASSWORD_RESET: {
    label: 'Password Reset',
    cls: 'bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border-amber-300 dark:border-amber-800'
  },
  PERMISSION_CHANGED: {
    label: 'Permissions Changed',
    cls: 'bg-indigo-100 dark:bg-indigo-950/60 text-indigo-800 dark:text-indigo-300 border-indigo-300 dark:border-indigo-800'
  },
  USER_CREATED: {
    label: 'Account Created',
    cls: 'bg-teal-100 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300 border-teal-300 dark:border-teal-800'
  },
  USER_UPDATED: {
    label: 'Profile Updated',
    cls: 'bg-stone-100 dark:bg-stone-800/70 text-stone-700 dark:text-stone-300 border-stone-300 dark:border-stone-700'
  },
  USER_DELETED: {
    label: 'Account Deleted',
    cls: 'bg-rose-100 dark:bg-rose-950/60 text-rose-900 dark:text-rose-300 border-rose-300 dark:border-rose-800'
  }
};

export const UserDetail: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { branches } = useBranch();
  const { user: currentUser, isAdmin, updateUserLocally, refreshUser } = useAuth();
  const { canEdit, canDelete, isReadOnly } = usePagePermission('staff');

  const currentUserId = extractId(currentUser?._id || (currentUser as any)?.id);
  const myBranchId = extractId(currentUser?.branchId) || extractId((currentUser as any)?.branch);

  const [activeTab, setActiveTab] = useState<'OVERVIEW' | 'EDIT' | 'PERMISSIONS' | 'SECURITY_LOGS'>('OVERVIEW');
  const [copiedCoords, setCopiedCoords] = useState(false);

  const [editForm, setEditForm] = useState({
    username: '',
    name: '',
    role: 'COLLECTION_STAFF' as 'MAIN_ADMIN' | 'BRANCH_ADMIN' | 'BRANCH_MANAGER' | 'COLLECTION_STAFF',
    branchId: '',
    phone: '',
    password: '',
    active: true,
    collectionsViewMode: 'MODERN' as 'MODERN' | 'CLASSIC',
    messageLanguage: 'EN' as 'EN' | 'TA',
    autoLogoutMinutes: 0,
    forcePasswordChange: false
  });

  const [branchPermsMap, setBranchPermsMap] = useState<BranchPermissionsMap>({});
  const [activePermBranchId, setActivePermBranchId] = useState<string>('');
  const [applyToAllRole, setApplyToAllRole] = useState<boolean>(false);
  const [permCollectionsViewMode, setPermCollectionsViewMode] = useState<'MODERN' | 'CLASSIC'>('MODERN');
  const [permMessageLanguage, setPermMessageLanguage] = useState<'EN' | 'TA'>('EN');

  const { data, isLoading, isFetching, refetch } = useQuery({
    queryKey: ['userDetail', id],
    queryFn: () => api.getUser(id!),
    enabled: Boolean(id),
    refetchInterval: 5 * 60 * 1000,
    refetchIntervalInBackground: false
  });

  const target = data?.user || null;
  const securityLogs: any[] = data?.securityLogs || [];

  useEffect(() => {
    if (!target) return;
    setEditForm({
      username: target.username || '',
      name: target.name || '',
      role: target.role || 'COLLECTION_STAFF',
      branchId: target.branchId ? (target.branchId._id || target.branchId) : '',
      phone: target.phone || '',
      password: '',
      active: target.active !== false,
      collectionsViewMode: target.collectionsViewMode === 'CLASSIC' ? 'CLASSIC' : 'MODERN',
      messageLanguage: target.messageLanguage === 'TA' ? 'TA' : 'EN',
      autoLogoutMinutes: typeof target.autoLogoutMinutes === 'number' ? target.autoLogoutMinutes : 0,
      forcePasswordChange: Boolean(target.forcePasswordChange)
    });

    const matrix = buildEditableBranchPermissions(target, branches);
    const targetOwnBranch = extractId(target.branchId) || extractId(target.branch);
    const firstTab = (targetOwnBranch && matrix[targetOwnBranch]) ? targetOwnBranch : (branches[0]?._id || Object.keys(matrix)[0] || '');
    setBranchPermsMap(matrix);
    setActivePermBranchId((prev) => (prev && matrix[prev] ? prev : firstTab));
    setPermCollectionsViewMode(target.collectionsViewMode === 'CLASSIC' ? 'CLASSIC' : 'MODERN');
    setPermMessageLanguage(target.messageLanguage === 'TA' ? 'TA' : 'EN');
  }, [target, branches]);

  const targetUserId = extractId(target?._id || target?.id);
  const isSelf = Boolean(currentUserId && targetUserId && currentUserId === targetUserId);
  const targetBranchId = extractId(target?.branchId) || extractId(target?.branch);
  const rowCaps = getPageCapabilities(currentUser, 'staff', targetBranchId || myBranchId);

  const canConfigurePermissions = Boolean(
    target &&
      !isReadOnly &&
      canEdit &&
      rowCaps.canEdit &&
      (isAdmin || (!isSelf && target.role !== 'MAIN_ADMIN' && target.role !== 'BRANCH_ADMIN'))
  );

  const canEditUser = Boolean(
    target &&
      !isReadOnly &&
      canEdit &&
      rowCaps.canEdit &&
      (isAdmin || isSelf || (target.role !== 'MAIN_ADMIN' && target.role !== 'BRANCH_ADMIN'))
  );

  // Strictly Main Admin only for Delete
  const canDeleteUser = Boolean(
    target && isAdmin && !isReadOnly && canDelete && !isSelf && target.role !== 'MAIN_ADMIN'
  );

  const updateUserMutation = useMutation({
    mutationFn: (payload: any) => api.updateUser(target._id, payload),
    onSuccess: (res: any, variables: any) => {
      queryClient.invalidateQueries({ queryKey: ['userDetail', id] });
      queryClient.invalidateQueries({ queryKey: ['usersDirectory'] });
      queryClient.invalidateQueries({ queryKey: ['staffList'] });
      queryClient.invalidateQueries({ queryKey: ['staffUsersList'] });
      if (isSelf) {
        if (variables?.collectionsViewMode) {
          updateUserLocally({ collectionsViewMode: variables.collectionsViewMode });
        }
        if (variables?.messageLanguage) {
          updateUserLocally({ messageLanguage: variables.messageLanguage });
        }
        if (typeof variables?.autoLogoutMinutes === 'number') {
          updateUserLocally({ autoLogoutMinutes: variables.autoLogoutMinutes });
        }
        refreshUser();
      }
      setEditForm((prev) => ({ ...prev, password: '' }));
      uiAlert(res?.message || 'User details updated successfully.');
    },
    onError: (err: any) => {
      uiAlert(err?.message || 'Failed to update user details');
    }
  });

  const savePermissionsMutation = useMutation({
    mutationFn: async () => {
      if (!target) return;
      if (applyToAllRole) {
        const targetUserBranch = extractId(target.branchId) || extractId(target.branch);
        return api.updateRolePermissions({
          role: target.role,
          branchPermissions: branchPermsMap,
          collectionsViewMode: permCollectionsViewMode,
          messageLanguage: permMessageLanguage,
          ...(targetUserBranch ? { branchId: targetUserBranch } : {})
        });
      }
      return api.updateUser(target._id, {
        branchPermissions: branchPermsMap,
        collectionsViewMode: permCollectionsViewMode,
        messageLanguage: permMessageLanguage
      });
    },
    onSuccess: (res: any) => {
      const targetUserBranch = extractId(target?.branchId) || extractId(target?.branch);
      const isSameRole =
        applyToAllRole &&
        currentUser?.role === target?.role &&
        (!targetUserBranch || !myBranchId || targetUserBranch === myBranchId);
      if (isSelf || isSameRole) {
        updateUserLocally({ branchPermissions: branchPermsMap, collectionsViewMode: permCollectionsViewMode, messageLanguage: permMessageLanguage });
      }
      refreshUser();
      queryClient.invalidateQueries({ queryKey: ['userDetail', id] });
      queryClient.invalidateQueries({ queryKey: ['usersDirectory'] });
      queryClient.invalidateQueries({ queryKey: ['users'] });
      queryClient.invalidateQueries({ queryKey: ['staffUsersList'] });
      setApplyToAllRole(false);
      uiAlert(res?.message || 'Per-branch permissions updated successfully!');
    },
    onError: (err: any) => {
      uiAlert(err?.message || 'Failed to update permissions');
    }
  });

  const forceLogoutMutation = useMutation({
    mutationFn: () => api.forceLogoutUser(target._id),
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ['userDetail', id] });
      queryClient.invalidateQueries({ queryKey: ['usersDirectory'] });
      uiAlert(res?.message || 'User session terminated.');
    },
    onError: (err: any) => {
      uiAlert(err?.message || 'Failed to force-logout user');
    }
  });

  const approvePwdMutation = useMutation({
    mutationFn: () => api.approvePasswordChange(target._id),
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ['userDetail', id] });
      queryClient.invalidateQueries({ queryKey: ['usersDirectory'] });
      uiAlert(res?.message || 'Password change approved.');
    },
    onError: (err: any) => {
      uiAlert(err?.message || 'Failed to approve password change');
    }
  });

  const rejectPwdMutation = useMutation({
    mutationFn: () => api.rejectPasswordChange(target._id),
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ['userDetail', id] });
      queryClient.invalidateQueries({ queryKey: ['usersDirectory'] });
      uiAlert(res?.message || 'Password change rejected.');
    },
    onError: (err: any) => {
      uiAlert(err?.message || 'Failed to reject password change');
    }
  });

  const deleteUserMutation = useMutation({
    mutationFn: () => api.deleteUser(target._id),
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ['usersDirectory'] });
      queryClient.invalidateQueries({ queryKey: ['staffList'] });
      queryClient.invalidateQueries({ queryKey: ['staffUsersList'] });
      uiAlert(res?.message || 'User account deleted.');
      navigate('/staff', { replace: true });
    },
    onError: (err: any) => {
      uiAlert(err?.message || 'Failed to delete user');
    }
  });

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!target || !canEditUser) return;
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
    const phoneErr = validateOptionalPhone10(editForm.phone, 'Contact Phone', target.phone || '');
    if (phoneErr) {
      uiAlert(phoneErr);
      return;
    }
    const effectiveRole = isAdmin ? editForm.role : target.role;
    const effectiveBranchId = isAdmin
      ? effectiveRole === 'MAIN_ADMIN'
        ? null
        : editForm.branchId
      : target.branchId?._id || target.branchId;
    if (isAdmin && effectiveRole !== 'MAIN_ADMIN' && !effectiveBranchId) {
      uiAlert('Please select a branch for this staff account.');
      return;
    }

    const isResettingPwd = Boolean(editForm.password.trim());
    if (isResettingPwd || editForm.active !== (target.active !== false) || effectiveRole !== target.role) {
      const ok = await uiConfirm({
        title: isResettingPwd ? 'Reset Password & Save Changes?' : 'Save Account Changes?',
        subtitle: `${target.name} (@${target.username})`,
        message: isResettingPwd
          ? `Resetting ${target.name}'s password will immediately log out their active sessions on all devices.`
          : `Apply updated profile & security settings for ${target.name}?`,
        tone: isResettingPwd ? 'warning' : 'info',
        confirmLabel: 'Yes, Save Changes'
      });
      if (!ok) return;
    }

    const payload: any = {
      username: cleanUsername,
      name: cleanName,
      role: effectiveRole,
      branchId: effectiveBranchId,
      phone: editForm.phone,
      active: editForm.active,
      collectionsViewMode: editForm.collectionsViewMode,
      messageLanguage: editForm.messageLanguage,
      ...(isAdmin || !isSelf
        ? {
            autoLogoutMinutes: editForm.autoLogoutMinutes,
            forcePasswordChange: editForm.forcePasswordChange
          }
        : {})
    };
    if (isResettingPwd) {
      payload.password = editForm.password.trim();
    }
    updateUserMutation.mutate(payload);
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
    if (!target || !branchId) return;
    const safeLevel = !isAdmin && level === 'DELETE' ? 'EDIT' : level;
    setBranchPermsMap((prev) => {
      const nextMap: Record<string, PermissionLevel> = {};
      for (const p of ALL_PAGE_PERMISSIONS) {
        if (!isAdmin && p.key === 'branches') {
          nextMap[p.key] = 'NONE';
        } else if (target.role === 'MAIN_ADMIN' && (p.key === 'staff' || p.key === 'branches')) {
          nextMap[p.key] = 'DELETE';
        } else {
          nextMap[p.key] = safeLevel;
        }
      }
      return { ...prev, [branchId]: nextMap };
    });
  };

  const copyFromOwnBranchTab = (targetBId: string) => {
    if (!target || !targetBId) return;
    const targetOwn = extractId(target.branchId) || extractId(target.branch);
    const sourceMap = (targetOwn && branchPermsMap[targetOwn]) || null;
    if (!sourceMap) return;
    const isTargetOwn = targetBId === targetOwn;
    const mapped: Record<string, PermissionLevel> = {};
    for (const p of ALL_PAGE_PERMISSIONS) {
      let lvl = sourceMap[p.key] || 'NONE';
      if (!isTargetOwn && target.role !== 'MAIN_ADMIN' && (lvl === 'EDIT' || lvl === 'DELETE')) {
        lvl = 'VIEW';
      }
      mapped[p.key] = lvl;
    }
    setBranchPermsMap((prev) => ({
      ...prev,
      [targetBId]: mapped
    }));
  };

  if (isLoading) {
    return (
      <div className="space-y-4">
        <div className="h-8 w-44 rounded-xl bg-stone-200 dark:bg-[#173122] animate-pulse" />
        <div className="h-36 rounded-2xl bg-[#ffffff] dark:bg-[#112419] border border-[#cde0d3] dark:border-[#244733] animate-pulse" />
        <div className="h-72 rounded-2xl bg-[#ffffff] dark:bg-[#112419] border border-[#cde0d3] dark:border-[#244733] animate-pulse" />
      </div>
    );
  }

  if (!target) {
    return (
      <div className="space-y-4">
        <Link
          to="/staff"
          className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#edf5ef] dark:bg-[#173122] text-stone-700 dark:text-stone-200 border border-[#cde0d3] dark:border-[#244733] text-xs font-bold"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Back to User Management</span>
        </Link>
        <div className="p-8 rounded-2xl bg-[#ffffff] dark:bg-[#112419] border border-[#cde0d3] dark:border-[#244733] text-center text-sm text-stone-500">
          User account not found or you do not have permission to view this account.
        </div>
      </div>
    );
  }

  const loc = target.lastLocation;
  const hasCoords = loc && typeof loc.lat === 'number' && typeof loc.lng === 'number';
  const coordString = hasCoords ? `${Number(loc.lat).toFixed(6)}, ${Number(loc.lng).toFixed(6)}` : '';
  const clientTag = target.lastClientType === 'PWA' ? 'Mobile PWA' : target.lastClientType === 'BROWSER' ? 'Web Browser' : 'Unknown';
  const locAgeMs = loc?.updatedAt ? Math.max(0, Date.now() - new Date(loc.updatedAt).getTime()) : Infinity;
  const isLiveGps = Boolean(target.active && target.isOnline && hasCoords && locAgeMs <= 3 * 60 * 1000);
  const autoLogoutMins = typeof target.autoLogoutMinutes === 'number' ? target.autoLogoutMinutes : 0;
  const pendingPwd = target.pendingPasswordChange;
  const canReviewPendingPwd = Boolean(
    pendingPwd?.requestedAt &&
      canEditUser &&
      !isSelf &&
      (isAdmin || (currentUser?.role === 'BRANCH_ADMIN' && target.role !== 'MAIN_ADMIN' && target.role !== 'BRANCH_ADMIN'))
  );

  return (
    <div className="space-y-5">
      {/* Top Breadcrumb & Quick Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to="/staff"
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#edf5ef] dark:bg-[#173122] hover:bg-[#dcebe0] dark:hover:bg-[#244733] text-stone-800 dark:text-stone-200 border border-[#cde0d3] dark:border-[#244733] text-xs font-bold transition"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Back to User Management</span>
        </Link>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isFetching}
            onClick={() => void refetch()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-[#edf5ef] dark:bg-[#173122] hover:bg-[#dcebe0] dark:hover:bg-[#244733] text-stone-800 dark:text-stone-200 border border-[#cde0d3] dark:border-[#244733] cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isFetching ? 'animate-spin' : ''}`} />
            <span>{isFetching ? 'Refreshing...' : 'Refresh'}</span>
          </button>

          {isAdmin && (
            <button
              type="button"
              disabled={forceLogoutMutation.isPending}
              onClick={async () => {
                const ok = await uiConfirm({
                  title: 'Force Logout This User?',
                  subtitle: `${target.name} (@${target.username})`,
                  message: `Immediately sign out ${target.name} from all active browsers & PWAs? They will need to enter their password again.`,
                  tone: 'warning',
                  confirmLabel: 'Yes, Force Logout'
                });
                if (ok) forceLogoutMutation.mutate();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-amber-100 dark:bg-amber-950/60 hover:bg-amber-200 dark:hover:bg-amber-900/60 text-amber-900 dark:text-[#ecc26a] border border-amber-300 dark:border-[#ecc26a]/40 cursor-pointer disabled:opacity-50"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>{forceLogoutMutation.isPending ? 'Logging Out...' : 'Force Logout User'}</span>
            </button>
          )}

          {canDeleteUser && (
            <button
              type="button"
              disabled={deleteUserMutation.isPending}
              onClick={async () => {
                const ok = await uiConfirm({
                  title: 'Delete User Account Permanently?',
                  subtitle: `${target.name} (@${target.username})`,
                  message: `Are you sure you want to permanently delete "${target.name}" (@${target.username})?`,
                  details: 'Deleted user snapshot will be archived permanently, and the account will no longer be able to log in.',
                  tone: 'danger',
                  confirmLabel: 'Yes, Delete Account'
                });
                if (ok) deleteUserMutation.mutate();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-rose-50 dark:bg-rose-950/50 hover:bg-rose-100 dark:hover:bg-rose-900/60 text-rose-700 dark:text-rose-300 border border-rose-300 dark:border-rose-800/60 cursor-pointer disabled:opacity-50"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{deleteUserMutation.isPending ? 'Deleting...' : 'Delete User'}</span>
            </button>
          )}
        </div>
      </div>

      {/* User Identity Banner */}
      <div className="bg-[#ffffff] dark:bg-[#112419] rounded-2xl border border-[#cde0d3] dark:border-[#244733] p-5 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-start gap-4">
          <div className="w-12 h-12 rounded-2xl bg-[#163322] dark:bg-emerald-600/20 text-[#ecc26a] border border-emerald-700/50 flex items-center justify-center font-black text-base shrink-0">
            {String(target.name || '?').slice(0, 2).toUpperCase()}
          </div>
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-black text-slate-900 dark:text-stone-100">{target.name}</h1>
              <span className="font-mono text-xs font-bold px-2 py-0.5 rounded-lg bg-[#edf5ef] dark:bg-[#173122] text-stone-700 dark:text-[#ecc26a] border border-[#cde0d3] dark:border-[#244733]">
                @{target.username}
              </span>
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 dark:bg-emerald-950/60 text-emerald-900 dark:text-[#ecc26a] border border-emerald-300 dark:border-[#244733]">
                <ShieldCheck className="w-3 h-3" />
                <span>{target.role?.replace('_', ' ')}</span>
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs text-stone-600 dark:text-stone-400">
              <span className="inline-flex items-center gap-1">
                <Building2 className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                <span>{target.branchId ? `${target.branchId.name} (${target.branchId.code})` : 'Global (All Branches)'}</span>
              </span>
              {target.phone && <span className="font-mono">• {target.phone}</span>}
              <span>• View: <strong>{target.collectionsViewMode === 'CLASSIC' ? 'Classic' : 'Modern'}</strong></span>
              <span>• Msg Lang: <strong>{target.messageLanguage === 'TA' ? 'தமிழ் (Tamil)' : 'English'}</strong></span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold ${
              target.active
                ? 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800/60'
                : 'bg-rose-100 dark:bg-rose-950/70 text-rose-800 dark:text-rose-300 border border-rose-300 dark:border-rose-800/60'
            }`}
          >
            {target.active ? <CheckCircle2 className="w-3.5 h-3.5" /> : <XCircle className="w-3.5 h-3.5" />}
            <span>{target.active ? 'ACTIVE' : 'INACTIVE'}</span>
          </span>

          {target.active && target.isOnline ? (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/50">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              <span>Online ({target.lastClientType === 'PWA' ? 'PWA' : 'Web'})</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-stone-100 dark:bg-[#173122] text-stone-600 dark:text-stone-400 border border-stone-200 dark:border-[#244733]">
              <span className="w-2 h-2 rounded-full bg-stone-400" />
              <span>Offline • {formatRelativeLastSeen(target.lastSeenAt)}</span>
            </span>
          )}

          {autoLogoutMins > 0 && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-sky-50 dark:bg-sky-950/50 text-sky-800 dark:text-sky-300 border border-sky-200 dark:border-sky-800/60">
              <Timer className="w-3 h-3" />
              <span>Auto-Logout: {autoLogoutMins}m</span>
            </span>
          )}

          {pendingPwd?.requestedAt && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-[#ecc26a] border border-amber-300 dark:border-[#ecc26a]/40">
              <KeyRound className="w-3 h-3" />
              <span>Password Change Pending</span>
            </span>
          )}
        </div>
      </div>

      {pendingPwd?.requestedAt && (
        <div className="bg-amber-50/90 dark:bg-[#1b2e1b] border border-amber-300 dark:border-[#ecc26a]/50 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs shadow-xs">
          <div className="space-y-1">
            <div className="font-black text-amber-950 dark:text-[#ecc26a] flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-amber-700 dark:text-[#ecc26a]" />
              <span>Pending Password Change Approval Request</span>
            </div>
            <p className="text-[11px] text-amber-900/90 dark:text-stone-300">
              Requested on <strong>{formatIstTime(pendingPwd.requestedAt)}</strong>
              {pendingPwd.deviceModel ? ` from ${pendingPwd.deviceModel}` : ''}
              {pendingPwd.ipAddress ? ` (${pendingPwd.ipAddress})` : ''}.
            </p>
          </div>
          {canReviewPendingPwd && (
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={approvePwdMutation.isPending}
                onClick={async () => {
                  const ok = await uiConfirm({
                    title: 'Approve Password Change?',
                    subtitle: `${target.name} (@${target.username})`,
                    message: `Approve new password for ${target.name}? Their active sessions will be logged out so they sign in with the new password.`,
                    tone: 'info',
                    confirmLabel: 'Yes, Approve'
                  });
                  if (ok) approvePwdMutation.mutate();
                }}
                className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold shadow-xs cursor-pointer disabled:opacity-50"
              >
                {approvePwdMutation.isPending ? 'Approving...' : 'Approve Password'}
              </button>
              <button
                type="button"
                disabled={rejectPwdMutation.isPending}
                onClick={async () => {
                  const ok = await uiConfirm({
                    title: 'Reject Password Request?',
                    subtitle: `${target.name} (@${target.username})`,
                    message: `Reject password change request for ${target.name}? Their previous password remains active.`,
                    tone: 'warning',
                    confirmLabel: 'Yes, Reject'
                  });
                  if (ok) rejectPwdMutation.mutate();
                }}
                className="px-3.5 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/60 hover:bg-rose-100 text-rose-700 dark:text-rose-300 border border-rose-300 dark:border-rose-800 font-bold cursor-pointer disabled:opacity-50"
              >
                {rejectPwdMutation.isPending ? 'Rejecting...' : 'Reject'}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Organized Section Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 bg-[#edf5ef] dark:bg-[#112419] p-1.5 rounded-2xl border border-[#cde0d3] dark:border-[#244733]">
        <button
          type="button"
          onClick={() => setActiveTab('OVERVIEW')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
            activeTab === 'OVERVIEW'
              ? 'bg-[#1f6337] dark:bg-emerald-600/35 text-white dark:!text-[#ecc26a] border border-transparent dark:border-[#ecc26a]/40 shadow-xs'
              : 'text-stone-700 dark:text-stone-300 hover:bg-white/70 dark:hover:bg-[#173122]'
          }`}
        >
          <UserCheck className="w-3.5 h-3.5" />
          <span>Overview &amp; Device</span>
        </button>

        {canEditUser && (
          <button
            type="button"
            onClick={() => setActiveTab('EDIT')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
              activeTab === 'EDIT'
                ? 'bg-[#1f6337] dark:bg-emerald-600/35 text-white dark:!text-[#ecc26a] border border-transparent dark:border-[#ecc26a]/40 shadow-xs'
                : 'text-stone-700 dark:text-stone-300 hover:bg-white/70 dark:hover:bg-[#173122]'
            }`}
          >
            <Edit3 className="w-3.5 h-3.5" />
            <span>Edit / Reset &amp; Auto-Logout</span>
          </button>
        )}

        {canConfigurePermissions && (
          <button
            type="button"
            onClick={() => setActiveTab('PERMISSIONS')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
              activeTab === 'PERMISSIONS'
                ? 'bg-[#1f6337] dark:bg-emerald-600/35 text-white dark:!text-[#ecc26a] border border-transparent dark:border-[#ecc26a]/40 shadow-xs'
                : 'text-stone-700 dark:text-stone-300 hover:bg-white/70 dark:hover:bg-[#173122]'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Permissions</span>
          </button>
        )}

        {isAdmin && (
          <button
            type="button"
            onClick={() => setActiveTab('SECURITY_LOGS')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
              activeTab === 'SECURITY_LOGS'
                ? 'bg-sky-700 text-white shadow-xs'
                : 'text-sky-800 dark:text-sky-300 hover:bg-sky-50 dark:hover:bg-sky-950/40'
            }`}
          >
            <ShieldAlert className="w-3.5 h-3.5" />
            <span>Security Logs (7d)</span>
          </button>
        )}
      </div>

      {/* TAB 1: OVERVIEW, DEVICE & GPS */}
      {activeTab === 'OVERVIEW' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
          {/* Device, Network & Policy Card */}
          <div className="bg-[#ffffff] dark:bg-[#112419] rounded-2xl border border-[#cde0d3] dark:border-[#244733] p-5 space-y-4 shadow-xs">
            <h2 className="text-sm font-black text-stone-900 dark:text-emerald-100 flex items-center gap-2 border-b border-[#cde0d3] dark:border-[#244733] pb-2.5">
              {target.lastClientType === 'PWA' ? (
                <Smartphone className="w-4 h-4 text-emerald-600 dark:text-[#ecc26a]" />
              ) : (
                <Laptop className="w-4 h-4 text-emerald-600 dark:text-[#ecc26a]" />
              )}
              <span>Session, Device Model &amp; Security Policy</span>
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="p-3 rounded-xl bg-[#f9fcfa] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733]">
                <span className="text-[10px] font-bold uppercase text-stone-500 dark:text-stone-400 block">
                  Last Login Device Model
                </span>
                <p className="font-bold text-stone-900 dark:text-stone-100 mt-1 break-words">
                  {target.lastDevice || 'Not captured yet (records on next login)'}
                </p>
              </div>
              <div className="p-3 rounded-xl bg-[#f9fcfa] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733]">
                <span className="text-[10px] font-bold uppercase text-stone-500 dark:text-stone-400 block">
                  Last Login IP Address
                </span>
                <p className="font-mono font-bold text-stone-900 dark:text-[#ecc26a] mt-1">
                  {target.lastLoginIp || 'Not captured yet'}
                </p>
              </div>
              <div className="p-3 rounded-xl bg-[#f9fcfa] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733]">
                <span className="text-[10px] font-bold uppercase text-stone-500 dark:text-stone-400 block">
                  Client App Type
                </span>
                <p className="font-bold text-stone-900 dark:text-stone-100 mt-1">{clientTag}</p>
              </div>
              <div className="p-3 rounded-xl bg-[#f9fcfa] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733]">
                <span className="text-[10px] font-bold uppercase text-stone-500 dark:text-stone-400 block">
                  Last Login Timestamp
                </span>
                <p className="font-semibold text-stone-800 dark:text-stone-200 mt-1">{formatIstTime(target.lastLoginAt)}</p>
              </div>
              <div className="p-3 rounded-xl bg-[#f9fcfa] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733]">
                <span className="text-[10px] font-bold uppercase text-stone-500 dark:text-stone-400 block">
                  Last Active Seen
                </span>
                <p className="font-semibold text-stone-800 dark:text-stone-200 mt-1">
                  {target.isOnline ? 'Active now' : formatIstTime(target.lastSeenAt)}
                </p>
              </div>
              <div className="p-3 rounded-xl bg-[#f9fcfa] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733]">
                <span className="text-[10px] font-bold uppercase text-stone-500 dark:text-stone-400 block">
                  Inactivity Auto-Logout
                </span>
                <p className="font-bold text-stone-900 dark:text-stone-100 mt-1">
                  {autoLogoutMins > 0 ? `After ${autoLogoutMins} minutes idle` : 'Disabled (Standard 6h/5d session)'}
                </p>
              </div>
            </div>

            {target.forcePasswordChange && (
              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200 font-semibold flex items-center gap-2">
                <KeyRound className="w-4 h-4 shrink-0" />
                <span>User is flagged to change their password on next update.</span>
              </div>
            )}
          </div>

          {/* Live / Last GPS Card */}
          <div className="bg-[#ffffff] dark:bg-[#112419] rounded-2xl border border-[#cde0d3] dark:border-[#244733] p-5 space-y-4 shadow-xs flex flex-col justify-between">
            <div className="space-y-4">
              <div className="flex items-center justify-between border-b border-[#cde0d3] dark:border-[#244733] pb-2.5">
                <h2 className="text-sm font-black text-stone-900 dark:text-emerald-100 flex items-center gap-2">
                  <Crosshair className="w-4 h-4 text-sky-700 dark:text-sky-400" />
                  <span>{isLiveGps ? 'Live User GPS Coordinates' : 'Last Recorded GPS Coordinates'}</span>
                </h2>
                {hasCoords && (
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                      isLiveGps
                        ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300'
                        : 'bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-400'
                    }`}
                  >
                    {isLiveGps ? 'Live GPS' : 'Last Saved'}
                  </span>
                )}
              </div>

              {hasCoords ? (
                <div className="bg-[#edf5ef]/70 dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl p-4 space-y-2.5">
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
                  <p className="text-lg font-mono font-black text-stone-900 dark:text-[#ecc26a] select-all">
                    {coordString}
                  </p>
                  <p className="text-[11px] text-stone-500 dark:text-stone-400 flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5" />
                    <span>Captured: {formatIstTime(loc.updatedAt)}</span>
                  </p>
                </div>
              ) : (
                <div className="p-6 rounded-xl bg-stone-50 dark:bg-[#0d1d14] border border-stone-200 dark:border-[#244733] text-center text-stone-500 dark:text-stone-400">
                  No GPS coordinates recorded for this user yet.
                </div>
              )}
            </div>

            {hasCoords && (
              <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[#cde0d3] dark:border-[#244733]">
                <button
                  type="button"
                  onClick={() => {
                    if (navigator.clipboard?.writeText) {
                      void navigator.clipboard.writeText(coordString);
                      setCopiedCoords(true);
                      setTimeout(() => setCopiedCoords(false), 2000);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl font-bold bg-sky-50 dark:bg-sky-950/60 hover:bg-sky-100 text-sky-800 dark:text-sky-300 border border-sky-200 dark:border-sky-800/60 cursor-pointer"
                >
                  {copiedCoords ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedCoords ? 'Copied' : 'Copy Coordinates'}</span>
                </button>
                <a
                  href={buildGoogleMapsUrl(loc)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl font-bold bg-emerald-600 hover:bg-emerald-500 text-white shadow-xs"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Open in Google Maps</span>
                </a>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: EDIT / RESET PASSWORD & AUTO-LOGOUT */}
      {activeTab === 'EDIT' && canEditUser && (
        <form
          onSubmit={handleEditSubmit}
          className="bg-[#ffffff] dark:bg-[#112419] rounded-2xl border border-[#cde0d3] dark:border-[#244733] p-5 sm:p-6 space-y-5 shadow-xs text-xs max-w-3xl"
        >
          <div className="border-b border-[#cde0d3] dark:border-[#244733] pb-3">
            <h2 className="text-sm font-black text-slate-900 dark:text-stone-100 flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-emerald-600 dark:text-[#ecc26a]" />
              <span>Edit Profile, Password Reset &amp; Auto-Logout Settings</span>
            </h2>
            <p className="text-[11px] text-stone-500 dark:text-stone-400 mt-0.5">
              Update profile details, reset login password, or configure user-specific inactivity auto-logout.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block font-semibold text-slate-700 dark:text-stone-300 mb-1">Full Name *</label>
              <input
                type="text"
                required
                value={editForm.name}
                onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] text-slate-900 dark:text-stone-100 rounded-xl focus:outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 dark:text-stone-300 mb-1">Username *</label>
              <input
                type="text"
                required
                value={editForm.username}
                onChange={(e) => setEditForm({ ...editForm, username: e.target.value.replace(/\s+/g, '').toLowerCase() })}
                className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] text-slate-900 dark:text-stone-100 rounded-xl focus:outline-none focus:border-emerald-500 lowercase font-mono"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 dark:text-stone-300 mb-1">System Role *</label>
              <select
                disabled={!isAdmin}
                value={editForm.role}
                onChange={(e) => setEditForm({ ...editForm, role: e.target.value as any })}
                className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] text-slate-900 dark:text-stone-100 rounded-xl font-semibold focus:outline-none focus:border-emerald-500 disabled:opacity-50"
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
                className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] text-slate-900 dark:text-stone-100 rounded-xl font-semibold focus:outline-none focus:border-emerald-500 disabled:opacity-50"
              >
                <option value="" className="dark:bg-[#112419]">-- Choose Branch --</option>
                {branches.map((b) => (
                  <option key={b._id} value={b._id} className="dark:bg-[#112419]">
                    {b.name}
                  </option>
                ))}
              </select>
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
                className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] text-slate-900 dark:text-stone-100 rounded-xl font-mono focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 dark:text-stone-300 mb-1 flex items-center gap-1">
                <Timer className="w-3.5 h-3.5 text-emerald-600 dark:text-[#ecc26a]" />
                <span>Inactivity Auto-Logout</span>
              </label>
              <select
                disabled={!isAdmin && isSelf}
                value={editForm.autoLogoutMinutes}
                onChange={(e) => setEditForm({ ...editForm, autoLogoutMinutes: Number(e.target.value) })}
                className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] text-slate-900 dark:text-stone-100 rounded-xl font-semibold focus:outline-none focus:border-emerald-500 disabled:opacity-50"
              >
                <option value={0} className="dark:bg-[#112419]">Disabled (Standard 6h / 5d session)</option>
                <option value={5} className="dark:bg-[#112419]">5 minutes idle</option>
                <option value={15} className="dark:bg-[#112419]">15 minutes idle</option>
                <option value={30} className="dark:bg-[#112419]">30 minutes idle</option>
                <option value={60} className="dark:bg-[#112419]">1 hour idle</option>
                <option value={120} className="dark:bg-[#112419]">2 hours idle</option>
                <option value={240} className="dark:bg-[#112419]">4 hours idle</option>
              </select>
            </div>
          </div>

          <div className="pt-3 border-t border-[#cde0d3] dark:border-[#244733] space-y-3">
            <div>
              <label className="block font-semibold text-slate-700 dark:text-stone-300 mb-1 flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-emerald-600 dark:text-[#ecc26a]" />
                <span>Reset Password (leave empty to keep current password)</span>
              </label>
              <input
                type="password"
                value={editForm.password}
                onChange={(e) => setEditForm({ ...editForm, password: e.target.value })}
                placeholder="Enter new password (min 6 chars) — auto logs out old sessions"
                className="w-full px-3 py-2 bg-[#f9fcfa] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] text-slate-900 dark:text-stone-100 placeholder:text-stone-400 dark:placeholder:text-stone-600 rounded-xl focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center gap-4 pt-1">
              {!isSelf && (
                <label className="flex items-center gap-2 font-semibold text-slate-700 dark:text-stone-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editForm.active}
                    onChange={(e) => setEditForm({ ...editForm, active: e.target.checked })}
                    className="rounded text-emerald-600 focus:ring-emerald-500 accent-emerald-600 w-4 h-4 cursor-pointer"
                  />
                  <span>Account is Active</span>
                </label>
              )}

              {(isAdmin || !isSelf) && (
                <label className="flex items-center gap-2 font-semibold text-slate-700 dark:text-stone-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editForm.forcePasswordChange}
                    onChange={(e) => setEditForm({ ...editForm, forcePasswordChange: e.target.checked })}
                    className="rounded text-emerald-600 focus:ring-emerald-500 accent-emerald-600 w-4 h-4 cursor-pointer"
                  />
                  <span>Flag user for password change notice</span>
                </label>
              )}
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
                        ? 'bg-[#1f6337] dark:bg-emerald-600/35 text-white dark:!text-[#ecc26a] border border-transparent dark:border-[#ecc26a]/40 shadow-xs'
                        : 'text-stone-600 dark:text-stone-300 hover:bg-white/60'
                    }`}
                  >
                    {mode === 'MODERN' ? 'Modern (Pay Accordion)' : 'Classic (Open Tables)'}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block font-semibold text-slate-700 dark:text-stone-300 mb-1">Default SMS / WhatsApp Message Language</label>
              <div className="inline-flex items-center gap-1 bg-[#edf5ef] dark:bg-[#173122] p-1 rounded-xl border border-[#cde0d3] dark:border-[#244733]">
                {(['EN', 'TA'] as const).map((lng) => (
                  <button
                    key={lng}
                    type="button"
                    onClick={() => setEditForm({ ...editForm, messageLanguage: lng })}
                    className={`px-3 py-1.5 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                      editForm.messageLanguage === lng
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
              type="submit"
              disabled={updateUserMutation.isPending}
              className="px-5 py-2.5 bg-gradient-to-r from-[#1f6337] via-[#277843] to-[#2e854c] hover:from-[#277843] hover:to-[#359456] text-white rounded-xl font-bold shadow-md disabled:opacity-50 cursor-pointer"
            >
              {updateUserMutation.isPending ? 'Updating...' : 'Save Changes'}
            </button>
          </div>
        </form>
      )}

      {/* TAB 3: DYNAMIC PER-BRANCH 4-LEVEL PERMISSIONS */}
      {activeTab === 'PERMISSIONS' && canConfigurePermissions && (() => {
        const targetOwnBranchId = extractId(target.branchId) || extractId(target.branch);
        const currentTabMap = branchPermsMap[activePermBranchId] || {};
        const isCurrentTabOwnBranch = Boolean(targetOwnBranchId && activePermBranchId === targetOwnBranchId);
        const countLevel = (lvl: PermissionLevel) =>
          ALL_PAGE_PERMISSIONS.filter((p) => (currentTabMap[p.key] || 'NONE') === lvl).length;

        const LEVEL_OPTIONS: { value: PermissionLevel; label: string; hint: string; activeCls: string }[] = [
          { value: 'NONE', label: 'None', hint: 'Hidden & Blocked', activeCls: 'bg-stone-700 text-white border-stone-800 dark:bg-stone-600' },
          { value: 'VIEW', label: 'View', hint: 'Read Only', activeCls: 'bg-amber-500 text-stone-950 border-amber-600' },
          { value: 'EDIT', label: 'Edit', hint: 'Create & Edit (No Delete)', activeCls: 'bg-sky-600 text-white border-sky-700' },
          { value: 'DELETE', label: 'Full / Del', hint: 'Full Access (Incl. Delete)', activeCls: 'bg-emerald-600 text-white border-emerald-700' }
        ];

        return (
          <div className="bg-[#ffffff] dark:bg-[#112419] rounded-2xl border border-[#cde0d3] dark:border-[#244733] p-5 space-y-4 shadow-xs text-xs">
            <div>
              <h2 className="text-sm font-black text-stone-900 dark:text-white flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-700 dark:text-[#ecc26a]" />
                <span>Branch &amp; Action Permissions: {target.name}</span>
              </h2>
              <p className="text-[11px] text-stone-500 dark:text-stone-400 mt-0.5">
                Configure per-branch page access separately for each branch: <strong>View</strong> = Read-Only, <strong>Edit</strong> = Create, edit &amp; approvals, <strong>Full / Del</strong> = Delete, reverse &amp; resets.
              </p>
            </div>

            {/* Per-Branch Tabs */}
            <div className="flex flex-wrap items-center gap-2 border-b border-[#cde0d3] dark:border-[#244733] pb-3">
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
                        ? 'bg-[#1f6337] dark:bg-emerald-600/35 text-white dark:!text-[#ecc26a] border-emerald-700 dark:border-[#ecc26a]/40 shadow-sm'
                        : 'bg-[#edf5ef] dark:bg-[#173122] text-stone-700 dark:text-stone-300 border-[#cde0d3] dark:border-[#244733] hover:bg-[#dcebe0]'
                    }`}
                  >
                    <Building2 className="w-3.5 h-3.5 shrink-0" />
                    <span>{b.name} ({b.code})</span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[9px] font-black uppercase ${
                        isOwn
                          ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                          : 'bg-amber-500/20 text-amber-600 dark:text-amber-300 border border-amber-500/40'
                      }`}
                    >
                      {isOwn ? 'Own Branch' : 'Other Branch'}
                    </span>
                    <span className="text-[10px] opacity-75">({activeCount})</span>
                  </button>
                );
              })}
            </div>

            {/* Quick Actions Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-[#edf5ef] dark:bg-[#173122] border border-emerald-800/20 dark:border-[#244733]">
              <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
                {(isCurrentTabOwnBranch || target.role === 'MAIN_ADMIN') && (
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
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button type="button" onClick={() => setAllForBranchTab(activePermBranchId, 'VIEW')} className="px-2 py-1 bg-amber-100 hover:bg-amber-200 text-amber-950 font-bold rounded-lg border border-amber-300 cursor-pointer text-[11px]">
                  All View
                </button>
                {(isCurrentTabOwnBranch || target.role === 'MAIN_ADMIN') && (
                  <>
                    <button type="button" onClick={() => setAllForBranchTab(activePermBranchId, 'EDIT')} className="px-2 py-1 bg-sky-100 hover:bg-sky-200 text-sky-950 font-bold rounded-lg border border-sky-300 cursor-pointer text-[11px]">
                      All Edit
                    </button>
                    {isAdmin && (
                      <button type="button" onClick={() => setAllForBranchTab(activePermBranchId, 'DELETE')} className="px-2 py-1 bg-emerald-100 hover:bg-emerald-200 text-emerald-950 font-bold rounded-lg border border-emerald-300 cursor-pointer text-[11px]">
                        All Full/Del
                      </button>
                    )}
                  </>
                )}
                <button type="button" onClick={() => setAllForBranchTab(activePermBranchId, 'NONE')} className="px-2 py-1 bg-white dark:bg-[#0d1d14] hover:bg-stone-100 text-stone-700 dark:text-stone-300 font-bold rounded-lg border border-[#cde0d3] dark:border-[#244733] cursor-pointer text-[11px]">
                  Clear All
                </button>
                {!isCurrentTabOwnBranch && targetOwnBranchId && (
                  <button type="button" onClick={() => copyFromOwnBranchTab(activePermBranchId)} className="px-2 py-1 bg-purple-100 hover:bg-purple-200 text-purple-900 font-bold rounded-lg border border-purple-300 cursor-pointer text-[11px]">
                    Mirror Allowed as View
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    setBranchPermsMap((prev) => ({
                      ...prev,
                      [activePermBranchId]: getDefaultBranchMapForRole(target.role, isCurrentTabOwnBranch)
                    }))
                  }
                  className="px-2 py-1 bg-white dark:bg-[#0d1d14] hover:bg-stone-100 text-emerald-900 dark:text-[#ecc26a] font-bold rounded-lg border border-emerald-300 dark:border-[#244733] cursor-pointer text-[11px]"
                >
                  Role Defaults
                </button>
              </div>
            </div>

            {/* Category Rows */}
            <div className="space-y-4">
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
                    <h4 className="text-[10px] font-black uppercase tracking-wider text-emerald-900 dark:text-[#ecc26a] bg-emerald-50 dark:bg-[#173122] px-2 py-1 rounded-md border border-emerald-200 dark:border-[#244733] inline-block">
                      {catLabels[cat]}
                    </h4>
                    <div className="space-y-1.5">
                      {catPages.map((p) => {
                        const currentLvl: PermissionLevel = currentTabMap[p.key] || 'NONE';
                        const isLockedForRole =
                          (!isAdmin && p.key === 'branches') ||
                          (target.role === 'MAIN_ADMIN' && (p.key === 'staff' || p.key === 'branches'));
                        return (
                          <div
                            key={p.key}
                            className={`flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 rounded-xl border transition ${
                              currentLvl !== 'NONE'
                                ? 'bg-[#f4fbf6] dark:bg-[#152d1f] border-emerald-300/80 dark:border-emerald-700/50'
                                : 'bg-white dark:bg-[#0d1d14] border-[#cde0d3] dark:border-[#244733]'
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <span className="font-bold block text-stone-900 dark:text-stone-100 text-xs">{p.label}</span>
                              <span className="text-[10px] text-stone-500 dark:text-stone-400 block leading-tight mt-0.5">{p.description}</span>
                            </div>
                            <div className="flex items-center gap-1 shrink-0 bg-stone-100 dark:bg-[#09140e] p-1 rounded-xl border border-[#cde0d3] dark:border-[#244733]">
                              {LEVEL_OPTIONS.map((opt) => {
                                const isOtherBranchRestricted =
                                  !isCurrentTabOwnBranch && target.role !== 'MAIN_ADMIN' && (opt.value === 'EDIT' || opt.value === 'DELETE');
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

            {/* Footer Save Bar */}
            <div className="pt-3 border-t border-[#cde0d3] dark:border-[#244733] space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 rounded-xl bg-[#f4fbf6] dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733]">
                <div>
                  <span className="font-bold text-stone-900 dark:text-stone-100 block text-xs">Collections Page Layout Mode</span>
                  <span className="text-[10px] text-stone-500 dark:text-stone-400">
                    Modern starts groups collapsed with Pay / Paid; Classic keeps tables expanded.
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
                            : 'bg-amber-600 text-white shadow-xs'
                          : 'text-stone-600 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-[#173122]'
                      }`}
                    >
                      {mode === 'MODERN' ? 'Modern (Default)' : 'Classic'}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 rounded-xl bg-[#f4fbf6] dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733]">
                <div>
                  <span className="font-bold text-stone-900 dark:text-stone-100 block text-xs">Default SMS / WhatsApp Language</span>
                  <span className="text-[10px] text-stone-500 dark:text-stone-400">
                    Sets the default language for 1-tap customer SMS and WhatsApp reminders/receipts.
                  </span>
                </div>
                <div className="inline-flex items-center gap-1 bg-white dark:bg-[#0d1d14] p-1 rounded-xl border border-[#cde0d3] dark:border-[#244733] shrink-0">
                  {(['EN', 'TA'] as const).map((lng) => (
                    <button
                      key={lng}
                      type="button"
                      onClick={() => setPermMessageLanguage(lng)}
                      className={`px-3 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                        permMessageLanguage === lng
                          ? 'bg-emerald-700 text-white shadow-xs'
                          : 'text-stone-600 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-[#173122]'
                      }`}
                    >
                      {lng === 'EN' ? 'English (Default)' : 'தமிழ் (Tamil)'}
                    </button>
                  ))}
                </div>
              </div>

              <label className="flex items-center gap-2 p-2.5 rounded-xl bg-amber-50/70 dark:bg-[#1b2e1b] border border-amber-300 dark:border-[#ecc26a]/40 text-amber-950 dark:text-[#ecc26a] cursor-pointer">
                <input
                  type="checkbox"
                  checked={applyToAllRole}
                  onChange={(e) => setApplyToAllRole(e.target.checked)}
                  className="rounded text-emerald-600 focus:ring-emerald-500 accent-emerald-600 w-4 h-4 cursor-pointer"
                />
                <span className="font-bold text-[11px]">
                  Apply this branch permission matrix to ALL users with role &quot;{target.role}&quot; in {target.branchId?.name || 'their home scope'}
                </span>
              </label>

              <div className="flex items-center justify-end">
                <button
                  type="button"
                  disabled={savePermissionsMutation.isPending}
                  onClick={async () => {
                    const ok = await uiConfirm({
                      title: applyToAllRole ? `Apply Permissions to All ${target.role} Users?` : 'Save Branch Permissions?',
                      subtitle: `${target.name} • ${target.role}`,
                      message: applyToAllRole
                        ? `Are you sure you want to overwrite permissions and collections UI mode for ALL ${target.role} users in this branch scope?`
                        : `Save updated per-branch permissions for ${target.name}?`,
                      tone: applyToAllRole ? 'warning' : 'info',
                      confirmLabel: applyToAllRole ? 'Yes, Apply to All' : 'Yes, Save Permissions'
                    });
                    if (ok) savePermissionsMutation.mutate();
                  }}
                  className="px-5 py-2.5 bg-gradient-to-r from-[#1f6337] via-[#277843] to-[#2e854c] hover:from-[#277843] hover:to-[#359456] text-white font-bold rounded-xl shadow-xs transition cursor-pointer disabled:opacity-50"
                >
                  {savePermissionsMutation.isPending
                    ? 'Saving Permissions...'
                    : applyToAllRole
                    ? `Save & Apply to All ${target.role} Users`
                    : 'Save Per-Branch Permissions'}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* TAB 4: 7-DAY SECURITY AUDIT TRAIL (MAIN_ADMIN ONLY) */}
      {activeTab === 'SECURITY_LOGS' && isAdmin && (
        <div className="bg-[#ffffff] dark:bg-[#112419] rounded-2xl border border-[#cde0d3] dark:border-[#244733] p-5 space-y-4 shadow-xs text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#cde0d3] dark:border-[#244733] pb-3">
            <div>
              <h2 className="text-sm font-black text-stone-900 dark:text-emerald-100 flex items-center gap-2">
                <Clock className="w-4 h-4 text-sky-600 dark:text-sky-400" />
                <span>Security &amp; Login Trail (Last 7 Days)</span>
              </h2>
              <p className="text-[11px] text-stone-500 dark:text-stone-400 mt-0.5">
                Auto-expires after 7 days. Shows logins, failed attempts, password resets, auto-logouts &amp; permission edits for {target.name}.
              </p>
            </div>
            <Link
              to="/logs"
              className="px-3 py-1.5 rounded-xl font-bold bg-sky-50 dark:bg-sky-950/50 text-sky-800 dark:text-sky-300 border border-sky-200 dark:border-sky-800 text-[11px]"
            >
              View All System Logs →
            </Link>
          </div>

          {securityLogs.length === 0 ? (
            <div className="py-8 text-center text-stone-400 dark:text-stone-500">
              No security events recorded for this user in the last 7 days.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#edf5ef] dark:bg-[#173122] text-[#164b29] dark:text-amber-200 font-bold uppercase tracking-wider border-b border-[#cde0d3] dark:border-[#244733]">
                  <tr>
                    <th className="px-3 py-2.5">Timestamp</th>
                    <th className="px-3 py-2.5">Event</th>
                    <th className="px-3 py-2.5">Device &amp; Client</th>
                    <th className="px-3 py-2.5">IP Address</th>
                    <th className="px-3 py-2.5">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#cde0d3] dark:divide-[#244733]">
                  {securityLogs.map((log: any) => {
                    const badge = EVENT_BADGE_MAP[log.eventType] || {
                      label: log.eventType,
                      cls: 'bg-stone-100 text-stone-700 border-stone-300'
                    };
                    return (
                      <tr key={log._id} className="hover:bg-[#f4fbf6] dark:hover:bg-[#173122]">
                        <td className="px-3 py-2.5 whitespace-nowrap text-stone-700 dark:text-stone-300">
                          {formatIstTime(log.createdAt)}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold border ${badge.cls}`}>
                            {badge.label}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-stone-800 dark:text-stone-200">
                          <div className="font-semibold">{log.deviceModel || '—'}</div>
                          {log.clientType && (
                            <span className="text-[10px] text-stone-500 dark:text-stone-400 font-mono">{log.clientType}</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-stone-700 dark:text-[#ecc26a] whitespace-nowrap">
                          {log.ipAddress || '—'}
                        </td>
                        <td className="px-3 py-2.5 text-stone-600 dark:text-stone-300">
                          {log.details || '—'}
                          {log.actorName && log.actorUsername !== log.targetUsername && (
                            <span className="block text-[10px] text-stone-400">By: {log.actorName} (@{log.actorUsername})</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
