import React, { createContext, useContext, useState, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Branch } from '../types';
import { api } from '../services/api';
import { useAuth } from './AuthContext';
import { ALL_PAGE_KEYS } from '../utils/permissionKeys';
import {
  extractBranchId,
  getAccessibleBranches,
  getPagePermissionLevel,
  hasMinPermission
} from '../utils/permissions';

interface BranchContextType {
  branches: Branch[];
  accessibleBranches: Branch[];
  selectedBranchId: string;
  setSelectedBranchId: (id: string) => void;
  selectedBranch: Branch | null;
  refreshBranches: () => void;
  canSwitchBranch: boolean;
  canViewConsolidated: boolean;
  isReadOnlyBranch: boolean;
}

const BranchContext = createContext<BranchContextType | undefined>(undefined);

const CACHED_BRANCHES_KEY = 'vigo_cached_branches';

export const BranchProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const queryClient = useQueryClient();
  const { user, isAdmin, isBranchAdmin, isManager } = useAuth();
  const [branches, setBranches] = useState<Branch[]>(() => {
    try {
      const raw = localStorage.getItem(CACHED_BRANCHES_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });

  const staffBranchId = extractBranchId(user?.branchId) || extractBranchId(user?.branch);
  const accessibleBranches = getAccessibleBranches(user, branches);
  const canViewConsolidated = Boolean(isAdmin || accessibleBranches.length >= 2);
  const canSwitchBranch = Boolean(
    isAdmin ||
      accessibleBranches.length > 1 ||
      (accessibleBranches.length === 1 && accessibleBranches[0]._id !== staffBranchId)
  );

  const [selectedBranchId, setSelectedBranchId] = useState<string>(() => {
    const raw = localStorage.getItem('vigo_selected_branch');
    const cleaned = extractBranchId(raw);
    if (raw && !cleaned) {
      localStorage.removeItem('vigo_selected_branch');
    }
    return cleaned;
  });

  const applyBranchesList = (branchList: Branch[]) => {
    setBranches(branchList);
    const permittedBranches = getAccessibleBranches(user, branchList);
    const primaryBranch = branchList.find(
      (b: Branch) => b.code === 'PP' || b.name?.toUpperCase().includes('PUNJAI')
    );
    const defaultBranch =
      (staffBranchId && permittedBranches.find((b) => b._id === staffBranchId)) ||
      permittedBranches[0] ||
      primaryBranch ||
      branchList[0];

    const canSwitchNow = Boolean(
      isAdmin ||
        permittedBranches.length > 1 ||
        (permittedBranches.length === 1 && permittedBranches[0]._id !== staffBranchId)
    );
    const canConsolidatedNow = Boolean(isAdmin || permittedBranches.length >= 2);

    if (!canSwitchNow) {
      const onlyId = permittedBranches[0]?._id || staffBranchId || '';
      setSelectedBranchId(onlyId);
      if (onlyId) {
        localStorage.setItem('vigo_selected_branch', onlyId);
      } else {
        localStorage.removeItem('vigo_selected_branch');
      }
      return;
    }

    const rawStored = localStorage.getItem('vigo_selected_branch');
    const storedId = extractBranchId(rawStored);
    const isExplicit = localStorage.getItem('vigo_branch_explicit') === 'true';
    const existsInAccessible = isAdmin
      ? branchList.some((b: Branch) => b._id === storedId)
      : permittedBranches.some((b: Branch) => b._id === storedId);

    if (canConsolidatedNow && isExplicit && rawStored === '') {
      setSelectedBranchId('');
    } else if (isExplicit && existsInAccessible && storedId) {
      setSelectedBranchId(storedId);
    } else {
      const chosenId = defaultBranch ? defaultBranch._id : '';
      setSelectedBranchId(chosenId);
      if (chosenId) {
        localStorage.setItem('vigo_selected_branch', chosenId);
      }
    }
  };

  const loadBranches = () => {
    if (!user) return;
    if (!navigator.onLine) {
      if (branches.length > 0) {
        applyBranchesList(branches);
      } else if (!canSwitchBranch && staffBranchId) {
        setSelectedBranchId(staffBranchId);
        localStorage.setItem('vigo_selected_branch', staffBranchId);
      }
      return;
    }
    api.getBranches()
      .then((res: any) => {
        if (res.success && Array.isArray(res.branches)) {
          try {
            localStorage.setItem(CACHED_BRANCHES_KEY, JSON.stringify(res.branches));
          } catch {
            // ignore quota
          }
          applyBranchesList(res.branches);
        }
      })
      .catch((err) => {
        console.warn('Failed to load branches online, using cached copy:', err);
        if (branches.length > 0) {
          applyBranchesList(branches);
        } else if (!canSwitchBranch && staffBranchId) {
          setSelectedBranchId(staffBranchId);
          localStorage.setItem('vigo_selected_branch', staffBranchId);
        }
      });
  };

  useEffect(() => {
    loadBranches();
  }, [user, isAdmin, isBranchAdmin, isManager]);

  const handleSetSelectedBranch = (id: string) => {
    if (!canSwitchBranch) return;
    const cleanId = extractBranchId(id);
    if (!cleanId && !canViewConsolidated) return;
    if (cleanId && !isAdmin && !accessibleBranches.some((b) => b._id === cleanId)) return;

    setSelectedBranchId(cleanId);
    if (cleanId) {
      localStorage.setItem('vigo_selected_branch', cleanId);
    } else {
      localStorage.setItem('vigo_selected_branch', '');
    }
    localStorage.setItem('vigo_branch_explicit', 'true');

    // Instantly invalidate all TanStack query caches so every active page refetches real-time without a refresh
    queryClient.invalidateQueries();
  };

  const selectedBranch = selectedBranchId
    ? (branches.find((b) => b._id === selectedBranchId) ||
      (!isAdmin && user?.branch && typeof user.branch === 'object' && extractBranchId(user.branch) === selectedBranchId
        ? (user.branch as any)
        : null))
    : null;

  // Read-only globally if non-MAIN_ADMIN in Consolidated mode OR if every accessible page in effectiveSelectedId is VIEW-only
  const effectiveSelectedId = selectedBranchId || (!canSwitchBranch ? staffBranchId : '');
  const hasAnyEditablePageInBranch = Boolean(
    user &&
      effectiveSelectedId &&
      ALL_PAGE_KEYS.some((k) => hasMinPermission(getPagePermissionLevel(user, k, effectiveSelectedId), 'EDIT'))
  );
  const isReadOnlyBranch = !isAdmin && (!effectiveSelectedId || !hasAnyEditablePageInBranch);

  return (
    <BranchContext.Provider
      value={{
        branches,
        accessibleBranches,
        selectedBranchId,
        setSelectedBranchId: handleSetSelectedBranch,
        selectedBranch,
        refreshBranches: loadBranches,
        canSwitchBranch,
        canViewConsolidated,
        isReadOnlyBranch
      }}
    >
      {children}
    </BranchContext.Provider>
  );
};

export const useBranch = () => {
  const ctx = useContext(BranchContext);
  if (!ctx) throw new Error('useBranch must be used within a BranchProvider');
  return ctx;
};
