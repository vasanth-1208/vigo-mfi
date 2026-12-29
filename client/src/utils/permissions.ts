import { ALL_PAGE_KEYS } from './permissionKeys';
import { Branch, BranchPermissionsMap, PermissionLevel, User, UserRole } from '../types';

export interface PagePermissionDefinition {
  key: string;
  label: string;
  description: string;
  path: string;
  category: 'OPERATIONS' | 'FINANCE' | 'ADMINISTRATION';
  defaultRoles: UserRole[];
}

export const PERMISSION_RANK: Record<PermissionLevel, number> = {
  NONE: 0,
  VIEW: 1,
  EDIT: 2,
  DELETE: 3
};

export const ALL_PAGE_PERMISSIONS: PagePermissionDefinition[] = [
  // Operations Category
  {
    key: 'dashboard',
    label: 'Dashboard',
    description: 'Executive financial metrics, vault cash & portfolio charts',
    path: '/',
    category: 'OPERATIONS',
    defaultRoles: ['MAIN_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER']
  },
  {
    key: 'customers',
    label: 'Customers Directory',
    description: 'Customer KYC files, phone numbers, Aadhaar and smart cards',
    path: '/customers',
    category: 'OPERATIONS',
    defaultRoles: ['MAIN_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER']
  },
  {
    key: 'groups',
    label: 'Group Details',
    description: 'Customer groups, centers, route days and staff assignments',
    path: '/groups',
    category: 'OPERATIONS',
    defaultRoles: ['MAIN_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER', 'COLLECTION_STAFF']
  },
  {
    key: 'enquiries',
    label: 'Loan Enquiries',
    description: 'Field applicant verification and multi-member KYC checklist',
    path: '/enquiries',
    category: 'OPERATIONS',
    defaultRoles: ['MAIN_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER', 'COLLECTION_STAFF']
  },
  {
    key: 'reloans',
    label: 'Reloan Eligible',
    description: 'Closed & finishing-soon reloan pipeline and No-Reloan flags',
    path: '/reloans',
    category: 'OPERATIONS',
    defaultRoles: ['MAIN_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER', 'COLLECTION_STAFF']
  },
  {
    key: 'loans',
    label: 'Loans & Applications',
    description: 'Formal loan creation, approvals, slab amortization & schedule',
    path: '/loans',
    category: 'OPERATIONS',
    defaultRoles: ['MAIN_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER']
  },
  {
    key: 'loan-tiers',
    label: 'Loan Tiers & Slabs',
    description: 'Product templates, slab breakdowns and interest configurations',
    path: '/loan-tiers',
    category: 'OPERATIONS',
    defaultRoles: ['MAIN_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER']
  },
  {
    key: 'collections',
    label: 'Daily Collections',
    description: 'Daily and weekly collection sheet, mark paid & partial repayments',
    path: '/collections',
    category: 'OPERATIONS',
    defaultRoles: ['MAIN_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER', 'COLLECTION_STAFF']
  },
  {
    key: 'km-tracker',
    label: 'KM & Fuel Log',
    description: 'Daily field travel KM entries, manager approvals & fuel payout ledger',
    path: '/km-tracker',
    category: 'OPERATIONS',
    defaultRoles: ['MAIN_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER', 'COLLECTION_STAFF']
  },
  {
    key: 'pending',
    label: 'Pending',
    description: 'Live overdue customer follow-ups and active loan pending dues',
    path: '/pending',
    category: 'OPERATIONS',
    defaultRoles: ['MAIN_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER']
  },
  {
    key: 'overdue',
    label: 'Overdue',
    description: 'Closed overdue (matured loan) follow-ups and overdue recovery records',
    path: '/overdue',
    category: 'OPERATIONS',
    defaultRoles: ['MAIN_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER']
  },
  {
    key: 'bad-debts',
    label: 'Bad Debts',
    description: 'Written-off and chronic bad debt recovery accounts',
    path: '/bad-debts',
    category: 'OPERATIONS',
    defaultRoles: ['MAIN_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER']
  },

  // Finance & Ledger Category
  {
    key: 'cashbook',
    label: 'Cashbook & General Ledger',
    description: 'Double-entry vault journal, daily receipts, payments & tally',
    path: '/cashbook',
    category: 'FINANCE',
    defaultRoles: ['MAIN_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER']
  },
  {
    key: 'expenses',
    label: 'Operating Expenses',
    description: 'Branch expense register, voucher numbers, bills & travel allowance',
    path: '/expenses',
    category: 'FINANCE',
    defaultRoles: ['MAIN_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER']
  },
  {
    key: 'transfers',
    label: 'Branch Transfers',
    description: 'Inter-branch cash settlement and liquidity movements',
    path: '/transfers',
    category: 'FINANCE',
    defaultRoles: ['MAIN_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER']
  },
  {
    key: 'reports',
    label: 'Reports & Audits',
    description: 'Daily, Weekly, Monthly financial sheets, P&L and Excel exports',
    path: '/reports',
    category: 'FINANCE',
    defaultRoles: ['MAIN_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER']
  },

  // Administration Category
  {
    key: 'master-data',
    label: 'Master Database Inspection',
    description: 'Global database records, deduplication, inline editor and schedule realign',
    path: '/master-data',
    category: 'ADMINISTRATION',
    defaultRoles: ['MAIN_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER']
  },
  {
    key: 'logs',
    label: 'Audit & Reversal Logs',
    description: 'Collection deletion requests, approvals, and immutable deletion logs',
    path: '/logs',
    category: 'ADMINISTRATION',
    defaultRoles: ['MAIN_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER']
  },
  {
    key: 'branches',
    label: 'Branch Management',
    description: 'Configure branch offices, codes, addresses and contact numbers',
    path: '/branches',
    category: 'ADMINISTRATION',
    defaultRoles: ['MAIN_ADMIN']
  },
  {
    key: 'partners',
    label: 'Partner Investments',
    description: 'Partner capital register, profit drawings, share transfers and Z-Ledger reconciliation',
    path: '/partners',
    category: 'ADMINISTRATION',
    defaultRoles: ['MAIN_ADMIN']
  },
  {
    key: 'staff',
    label: 'Staff & User Management',
    description: 'Staff accounts, password resets and per-user page permissions',
    path: '/staff',
    category: 'ADMINISTRATION',
    defaultRoles: ['MAIN_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER']
  }
];

export function extractBranchId(branchRef: any): string {
  if (!branchRef) return '';
  if (typeof branchRef === 'object' && ('_id' in branchRef || 'id' in branchRef)) {
    return String(branchRef._id || branchRef.id || '').trim();
  }
  const s = String(branchRef).trim();
  if (!s || s === '[object Object]' || s === 'undefined' || s === 'null') return '';
  return s;
}

export function normalizePermissionLevel(val: any): PermissionLevel {
  const up = String(val || '').toUpperCase().trim();
  if (up === 'VIEW' || up === 'EDIT' || up === 'DELETE' || up === 'NONE') return up;
  return 'NONE';
}

export function hasMinPermission(level: PermissionLevel, required: PermissionLevel): boolean {
  return PERMISSION_RANK[level] >= PERMISSION_RANK[required];
}

function maxPermissionLevel(...levels: PermissionLevel[]): PermissionLevel {
  let best: PermissionLevel = 'NONE';
  for (const lvl of levels) {
    if (PERMISSION_RANK[lvl] > PERMISSION_RANK[best]) best = lvl;
  }
  return best;
}

function resolveMissingNewPageKey(
  role: UserRole,
  bpSection: Record<string, any> | null,
  normalizedKey: string,
  isOwnBranch: boolean
): PermissionLevel {
  if (normalizedKey === 'logs') {
    return getDefaultPagePermissionForRole(role, 'logs', isOwnBranch);
  }
  if (normalizedKey === 'reloans') {
    if (bpSection && (bpSection['loans'] !== undefined || bpSection['enquiries'] !== undefined)) {
      return maxPermissionLevel(
        normalizePermissionLevel(bpSection['loans']),
        normalizePermissionLevel(bpSection['enquiries'])
      );
    }
    return getDefaultPagePermissionForRole(role, 'reloans', isOwnBranch);
  }
  if (normalizedKey === 'km-tracker') {
    if (
      bpSection &&
      (bpSection['collections'] !== undefined ||
        bpSection['cashbook'] !== undefined ||
        bpSection['expenses'] !== undefined)
    ) {
      return maxPermissionLevel(
        normalizePermissionLevel(bpSection['collections']),
        normalizePermissionLevel(bpSection['cashbook']),
        normalizePermissionLevel(bpSection['expenses'])
      );
    }
    return getDefaultPagePermissionForRole(role, 'km-tracker', isOwnBranch);
  }
  return 'NONE';
}

export function getDefaultPagePermissionForRole(
  role: UserRole,
  pageKey: string,
  isOwnBranch: boolean
): PermissionLevel {
  if (role === 'MAIN_ADMIN') return 'DELETE';
  if (pageKey === 'branches' || pageKey === 'partners' || pageKey === 'import') return 'NONE';

  if (role === 'BRANCH_ADMIN') {
    return isOwnBranch ? 'DELETE' : 'VIEW';
  }
  if (role === 'BRANCH_MANAGER') {
    if (pageKey === 'logs') return isOwnBranch ? 'VIEW' : 'NONE';
    return isOwnBranch ? 'EDIT' : 'NONE';
  }
  if (role === 'COLLECTION_STAFF') {
    if (!isOwnBranch) return 'NONE';
    if (pageKey === 'enquiries') return 'EDIT';
    if (pageKey === 'collections') return 'EDIT';
    if (pageKey === 'km-tracker') return 'EDIT';
    if (pageKey === 'reloans') return 'VIEW';
    if (pageKey === 'groups') return 'VIEW';
    return 'NONE';
  }
  return 'NONE';
}

export function getDefaultPagesForRole(role: UserRole): string[] {
  return ALL_PAGE_PERMISSIONS.filter((p) => p.defaultRoles.includes(role)).map((p) => p.key);
}

export function getDefaultBranchMapForRole(role: UserRole, isOwnBranch: boolean): Record<string, PermissionLevel> {
  const map: Record<string, PermissionLevel> = {};
  for (const p of ALL_PAGE_PERMISSIONS) {
    map[p.key] = getDefaultPagePermissionForRole(role, p.key, isOwnBranch);
  }
  return map;
}

/**
 * Resolves effective PermissionLevel ('NONE' | 'VIEW' | 'EDIT' | 'DELETE')
 * for a user, a pageKey, and an optional branchId ('' or 'ALL' means Consolidated view).
 */
export function getPagePermissionLevel(
  user: User | null | undefined,
  pageKey: string,
  targetBranchId?: string | null
): PermissionLevel {
  if (!user) return 'NONE';

  const normalizedKey = String(pageKey || '').trim();
  const userBranchId = extractBranchId(user.branchId) || extractBranchId(user.branch);
  const rawTarget = targetBranchId === 'ALL' ? 'ALL' : extractBranchId(targetBranchId);
  const effectiveTarget = rawTarget || (user.role === 'MAIN_ADMIN' ? 'ALL' : userBranchId || 'ALL');
  const bp = user.branchPermissions && typeof user.branchPermissions === 'object' ? user.branchPermissions : null;

  // 1. Specific branch explicitly configured in branchPermissions
  if (effectiveTarget !== 'ALL' && bp && bp[effectiveTarget] && typeof bp[effectiveTarget] === 'object') {
    if (user.role === 'MAIN_ADMIN' && (normalizedKey === 'staff' || normalizedKey === 'branches')) {
      return 'DELETE';
    }
    const isSplitPendingKey = normalizedKey === 'overdue' || normalizedKey === 'bad-debts';
    const rawVal =
      bp[effectiveTarget][normalizedKey] !== undefined
        ? bp[effectiveTarget][normalizedKey]
        : (isSplitPendingKey ? bp[effectiveTarget]['pending'] : undefined);
    const isOwnTarget = Boolean(userBranchId && effectiveTarget === userBranchId);
    const lvl = rawVal
      ? normalizePermissionLevel(rawVal)
      : resolveMissingNewPageKey(user.role, bp[effectiveTarget], normalizedKey, isOwnTarget);
    if (normalizedKey === 'logs' && user.role !== 'MAIN_ADMIN' && user.role !== 'BRANCH_ADMIN') {
      return lvl === 'NONE' ? 'NONE' : 'VIEW';
    }
    if (user.role !== 'MAIN_ADMIN' && (!userBranchId || effectiveTarget !== userBranchId)) {
      return lvl === 'EDIT' || lvl === 'DELETE' ? 'VIEW' : lvl;
    }
    return lvl;
  }

  // 2. Consolidated ('ALL' / empty branchId)
  if (effectiveTarget === 'ALL') {
    const isSplitPendingKey = normalizedKey === 'overdue' || normalizedKey === 'bad-debts';
    const allSection = bp?.ALL && typeof bp.ALL === 'object' ? bp.ALL : null;
    const rawAllVal = allSection
      ? (allSection[normalizedKey] !== undefined
          ? allSection[normalizedKey]
          : (isSplitPendingKey ? allSection['pending'] : undefined))
      : undefined;

    if (user.role === 'MAIN_ADMIN') {
      if (rawAllVal) {
        if (normalizedKey === 'staff' || normalizedKey === 'branches') return 'DELETE';
        return normalizePermissionLevel(rawAllVal);
      }
      return 'DELETE';
    }

    if (rawAllVal) {
      return normalizePermissionLevel(rawAllVal);
    }

    const configuredBranchIds = bp ? Object.keys(bp).filter((k) => k !== 'ALL') : [];
    if (configuredBranchIds.length > 0) {
      const otherIds = configuredBranchIds.filter((bid) => bid !== userBranchId);
      const hasAnyOtherView = otherIds.some((bid) =>
        hasMinPermission(getPagePermissionLevel(user, normalizedKey, bid), 'VIEW')
      );
      if (hasAnyOtherView) return 'VIEW';
      if (user.role === 'BRANCH_ADMIN' && otherIds.length === 0) {
        const defOther = getDefaultPagePermissionForRole(user.role, normalizedKey, false);
        const ownLvl = userBranchId ? getPagePermissionLevel(user, normalizedKey, userBranchId) : 'NONE';
        return hasMinPermission(ownLvl, 'VIEW') && hasMinPermission(defOther, 'VIEW') ? 'VIEW' : 'NONE';
      }
      return 'NONE';
    }

    if (user.role === 'BRANCH_ADMIN') {
      if (normalizedKey === 'branches' || normalizedKey === 'partners' || normalizedKey === 'import') return 'NONE';
      if (Array.isArray(user.allowedPages) && user.allowedPages.length > 0) {
        const hasSplitLegacy = !bp && isSplitPendingKey && user.allowedPages.includes('pending');
        return user.allowedPages.includes(normalizedKey) || hasSplitLegacy ? 'VIEW' : 'NONE';
      }
      return 'VIEW';
    }
    return 'NONE';
  }

  // 3. Specific branch without an explicit override in bp
  const isOwnBranch = Boolean(userBranchId && effectiveTarget === userBranchId);
  const isSplitPendingKey = normalizedKey === 'overdue' || normalizedKey === 'bad-debts';

  if (isOwnBranch && Array.isArray(user.allowedPages) && user.allowedPages.length > 0) {
    if (user.role === 'MAIN_ADMIN' && (normalizedKey === 'staff' || normalizedKey === 'branches')) {
      return 'DELETE';
    }
    if (normalizedKey === 'logs' && !user.allowedPages.includes('__NONE__') && (user.role === 'BRANCH_ADMIN' || user.role === 'BRANCH_MANAGER')) {
      return getDefaultPagePermissionForRole(user.role, 'logs', true);
    }
    const hasSplitLegacy = !bp && isSplitPendingKey && user.allowedPages.includes('pending');
    if (user.allowedPages.includes('__NONE__') || (!user.allowedPages.includes(normalizedKey) && !hasSplitLegacy)) {
      return 'NONE';
    }
    const defOwn = getDefaultPagePermissionForRole(user.role, normalizedKey, true);
    if (defOwn !== 'NONE') return defOwn;
    return user.role === 'MAIN_ADMIN' || user.role === 'BRANCH_ADMIN' ? 'DELETE' : 'EDIT';
  }

  return getDefaultPagePermissionForRole(user.role, normalizedKey, isOwnBranch);
}

export interface PageCapabilities {
  level: PermissionLevel;
  canView: boolean;
  canEdit: boolean;
  canCreate: boolean;
  canDelete: boolean;
  isReadOnly: boolean;
}

export function getPageCapabilities(
  user: User | null | undefined,
  pageKey: string,
  selectedBranchId?: string | null
): PageCapabilities {
  const cleanSelected = extractBranchId(selectedBranchId);
  // If non-MAIN_ADMIN is viewing Consolidated All Branches (no specific selectedBranchId), mutations are blocked
  if (user && user.role !== 'MAIN_ADMIN' && !cleanSelected) {
    const viewLevel = getPagePermissionLevel(user, pageKey, 'ALL');
    const canView = viewLevel !== 'NONE';
    return {
      level: canView ? 'VIEW' : 'NONE',
      canView,
      canEdit: false,
      canCreate: false,
      canDelete: false,
      isReadOnly: canView
    };
  }

  const level = getPagePermissionLevel(user, pageKey, cleanSelected || 'ALL');
  const canView = level !== 'NONE';
  const canEdit = level === 'EDIT' || level === 'DELETE';
  const canDelete = level === 'DELETE';
  // Users with EDIT or FULL (DELETE) permission on a page can create records on that page
  const canCreate = canEdit;

  return {
    level,
    canView,
    canEdit,
    canCreate,
    canDelete,
    isReadOnly: level === 'VIEW'
  };
}

export function hasPageAccess(
  user: User | null | undefined,
  pageKey: string,
  selectedBranchId?: string | null
): boolean {
  if (!user) return false;
  const cleanSelected = extractBranchId(selectedBranchId);
  const target = cleanSelected || (user.role === 'MAIN_ADMIN' ? 'ALL' : extractBranchId(user.branchId) || 'ALL');
  return getPagePermissionLevel(user, pageKey, target) !== 'NONE';
}

export function canUserAccessBranch(user: User | null | undefined, branchId: string): boolean {
  if (!user) return false;
  if (user.role === 'MAIN_ADMIN') return true;
  const bid = extractBranchId(branchId);
  if (!bid) return false;
  return ALL_PAGE_KEYS.some((key) => getPagePermissionLevel(user, key, bid) !== 'NONE');
}

export function getAccessibleBranches(user: User | null | undefined, branches: Branch[]): Branch[] {
  if (!user) return [];
  if (user.role === 'MAIN_ADMIN') return branches;
  return branches.filter((b) => canUserAccessBranch(user, b._id));
}

export function getRoutePageKey(pathname: string): string {
  const path = pathname.toLowerCase();
  if (path === '/' || path === '') return 'dashboard';
  if (path.startsWith('/customers')) return 'customers';
  if (path.startsWith('/groups')) return 'groups';
  if (path.startsWith('/enquiries')) return 'enquiries';
  if (path.startsWith('/reloans')) return 'reloans';
  if (path.startsWith('/loans')) return 'loans';
  if (path.startsWith('/loan-tiers')) return 'loan-tiers';
  if (path.startsWith('/collections')) return 'collections';
  if (path.startsWith('/km-tracker')) return 'km-tracker';
  if (path.startsWith('/pending')) return 'pending';
  if (path.startsWith('/overdue')) return 'overdue';
  if (path.startsWith('/bad-debts')) return 'bad-debts';
  if (path.startsWith('/cashbook')) return 'cashbook';
  if (path.startsWith('/expenses')) return 'expenses';
  if (path.startsWith('/transfers')) return 'transfers';
  if (path.startsWith('/reports')) return 'reports';
  if (path.startsWith('/master-data')) return 'master-data';
  if (path.startsWith('/branches')) return 'branches';
  if (path.startsWith('/partners')) return 'partners';
  if (path.startsWith('/staff') || path.startsWith('/users')) return 'staff';
  if (path.startsWith('/logs')) return 'logs';
  return '';
}

/**
 * Builds an initialized editable BranchPermissionsMap covering all branches for the Staff modal.
 */
export function buildEditableBranchPermissions(
  targetUser: { role: UserRole; branchId?: any; allowedPages?: string[]; branchPermissions?: BranchPermissionsMap | null },
  branches: Branch[]
): BranchPermissionsMap {
  const result: BranchPermissionsMap = {};
  const ownBranchId = extractBranchId(targetUser.branchId);
  const userLike = { ...targetUser, id: '', username: '', name: '' } as User;

  for (const b of branches) {
    const bid = String(b._id);
    const branchMap: Record<string, PermissionLevel> = {};
    for (const p of ALL_PAGE_PERMISSIONS) {
      branchMap[p.key] = getPagePermissionLevel(userLike, p.key, bid);
    }
    result[bid] = branchMap;
  }

  if (ownBranchId && !result[ownBranchId]) {
    const ownMap: Record<string, PermissionLevel> = {};
    for (const p of ALL_PAGE_PERMISSIONS) {
      ownMap[p.key] = getPagePermissionLevel(userLike, p.key, ownBranchId);
    }
    result[ownBranchId] = ownMap;
  }

  return result;
}
