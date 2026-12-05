import { useMemo } from 'react';
import { useAuth } from '../context/AuthContext';
import { useBranch } from '../context/BranchContext';
import { extractBranchId, getPageCapabilities, PageCapabilities } from '../utils/permissions';

export interface UsePagePermissionResult extends PageCapabilities {
  branchId: string;
  isConsolidated: boolean;
  isOwnBranch: boolean;
}

export function usePagePermission(pageKey: string): UsePagePermissionResult {
  const { user } = useAuth();
  const { selectedBranchId } = useBranch();

  return useMemo(() => {
    const caps = getPageCapabilities(user, pageKey, selectedBranchId);
    const staffBranchId = extractBranchId(user?.branchId) || extractBranchId(user?.branch);
    const cleanSelected = extractBranchId(selectedBranchId);
    const isConsolidated = !cleanSelected;
    const isOwnBranch = Boolean(cleanSelected && staffBranchId && cleanSelected === staffBranchId);

    return {
      ...caps,
      branchId: cleanSelected,
      isConsolidated,
      isOwnBranch
    };
  }, [user, pageKey, selectedBranchId]);
}
