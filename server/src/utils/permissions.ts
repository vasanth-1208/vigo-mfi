import { BranchPermissionsMap, PermissionLevel, UserRole } from '../models/User';

export type { PermissionLevel, BranchPermissionsMap };

export const PERMISSION_RANK: Record<PermissionLevel, number> = {
  NONE: 0,
  VIEW: 1,
  EDIT: 2,
  DELETE: 3
};

export const ROLE_RANK: Record<UserRole, number> = {
  COLLECTION_STAFF: 1,
  BRANCH_MANAGER: 2,
  BRANCH_ADMIN: 3,
  MAIN_ADMIN: 4
};

export function isValidUserRole(val: any): val is UserRole {
  return val === 'MAIN_ADMIN' || val === 'BRANCH_ADMIN' || val === 'BRANCH_MANAGER' || val === 'COLLECTION_STAFF';
}

export function canCallerManageTargetRole(callerRole: UserRole, targetRole: UserRole): boolean {
  if (!isValidUserRole(callerRole) || !isValidUserRole(targetRole)) return false;
  if (callerRole === 'MAIN_ADMIN') return true;
  return ROLE_RANK[targetRole] < ROLE_RANK[callerRole];
}

export const ALL_PAGE_KEYS = [
  'dashboard',
  'customers',
  'groups',
  'enquiries',
  'reloans',
  'loans',
  'loan-tiers',
  'collections',
  'km-tracker',
  'pending',
  'overdue',
  'bad-debts',
  'cashbook',
  'expenses',
  'transfers',
  'reports',
  'master-data',
  'logs',
  'branches',
  'partners',
  'staff'
] as const;

export type PageKey = (typeof ALL_PAGE_KEYS)[number];

export interface PermissionUserLike {
  id?: string;
  _id?: any;
  role: UserRole;
  branchId?: any;
  allowedPages?: string[];
  branchPermissions?: BranchPermissionsMap | null;
}

export function extractBranchIdString(branchRef: any): string {
  if (!branchRef) return '';
  if (typeof branchRef === 'object' && ('_id' in branchRef || 'id' in branchRef)) {
    return String(branchRef._id || branchRef.id || '').trim();
  }
  const s = String(branchRef).trim();
  if (!s || s === '[object Object]' || s === 'undefined' || s === 'null') return '';
  return s;
}

export function isValidPermissionLevel(val: any): val is PermissionLevel {
  return val === 'NONE' || val === 'VIEW' || val === 'EDIT' || val === 'DELETE';
}

export function normalizePermissionLevel(val: any): PermissionLevel {
  const upper = String(val || '').toUpperCase().trim();
  if (isValidPermissionLevel(upper)) return upper;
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

/**
 * Default permission level for a role on a page when no explicit branchPermissions override exists.
 */
export function getDefaultPagePermissionForRole(
  role: UserRole,
  pageKey: string,
  isOwnBranch: boolean
): PermissionLevel {
  if (role === 'MAIN_ADMIN') {
    return 'DELETE';
  }

  // Global branch settings, partner capital ledger & legacy import default to NONE for non-Main-Admin unless explicitly granted
  if (pageKey === 'branches' || pageKey === 'partners' || pageKey === 'import') {
    return 'NONE';
  }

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
    if (pageKey === 'logs') return 'NONE';
    return 'NONE';
  }

  return 'NONE';
}

/**
 * Resolves effective permission level ('NONE' | 'VIEW' | 'EDIT' | 'DELETE') for a user,
 * a pageKey, and a target branchId (or 'ALL' for consolidated view).
 */
export function getUserPagePermission(
  user: PermissionUserLike | null | undefined,
  pageKey: string,
  targetBranchId?: any
): PermissionLevel {
  if (!user) return 'NONE';

  const normalizedKey = String(pageKey || '').trim();
  const userBranchId = extractBranchIdString(user.branchId);
  const rawTarget = targetBranchId === 'ALL' ? 'ALL' : extractBranchIdString(targetBranchId);
  const effectiveTarget = rawTarget || (user.role === 'MAIN_ADMIN' ? 'ALL' : userBranchId || 'ALL');
  const bp = user.branchPermissions && typeof user.branchPermissions === 'object'
    ? user.branchPermissions
    : null;

  // 1. Explicit per-branch override on the target branch
  if (effectiveTarget !== 'ALL' && bp && bp[effectiveTarget] && typeof bp[effectiveTarget] === 'object') {
    const isSplitPendingKey = normalizedKey === 'overdue' || normalizedKey === 'bad-debts';
    const rawLevel =
      bp[effectiveTarget][normalizedKey] !== undefined
        ? bp[effectiveTarget][normalizedKey]
        : (isSplitPendingKey ? bp[effectiveTarget]['pending'] : undefined);
    if (user.role === 'MAIN_ADMIN' && (normalizedKey === 'staff' || normalizedKey === 'branches')) {
      return 'DELETE';
    }
    const isOwnTarget = Boolean(userBranchId && effectiveTarget === userBranchId);
    const resolved = isValidPermissionLevel(rawLevel)
      ? rawLevel
      : resolveMissingNewPageKey(user.role, bp[effectiveTarget], normalizedKey, isOwnTarget);
    if (normalizedKey === 'logs' && user.role !== 'MAIN_ADMIN' && user.role !== 'BRANCH_ADMIN') {
      return resolved === 'NONE' ? 'NONE' : 'VIEW';
    }
    if (user.role !== 'MAIN_ADMIN' && (!userBranchId || effectiveTarget !== userBranchId)) {
      return resolved === 'EDIT' || resolved === 'DELETE' ? 'VIEW' : resolved;
    }
    return resolved;
  }

  // 2. Consolidated ('ALL') view resolution
  if (effectiveTarget === 'ALL') {
    const isSplitPendingKey = normalizedKey === 'overdue' || normalizedKey === 'bad-debts';
    const allSection = bp?.ALL && typeof bp.ALL === 'object' ? bp.ALL : null;
    const rawAllLevel = allSection
      ? (allSection[normalizedKey] !== undefined
          ? allSection[normalizedKey]
          : (isSplitPendingKey ? allSection['pending'] : undefined))
      : undefined;

    if (user.role === 'MAIN_ADMIN') {
      if (isValidPermissionLevel(rawAllLevel)) {
        if (normalizedKey === 'staff' || normalizedKey === 'branches') return 'DELETE';
        return rawAllLevel;
      }
      return 'DELETE';
    }

    if (isValidPermissionLevel(rawAllLevel)) {
      // Consolidated mutations are restricted separately unless branch-scoped; read views respect 'ALL' map
      return rawAllLevel;
    }

    // Derive consolidated permission from configured branches + defaults
    const configuredBranchIds = bp ? Object.keys(bp).filter((k) => k !== 'ALL') : [];
    if (configuredBranchIds.length > 0) {
      const otherIds = configuredBranchIds.filter((bid) => bid !== userBranchId);
      const anyOtherHasView = otherIds.some((bid) =>
        hasMinPermission(getUserPagePermission(user, normalizedKey, bid), 'VIEW')
      );
      if (anyOtherHasView) {
        return 'VIEW';
      }
      if (user.role === 'BRANCH_ADMIN' && otherIds.length === 0) {
        // Other branch not explicitly configured -> BRANCH_ADMIN keeps read-only cross-branch default if own allows view
        const ownLvl = userBranchId ? getUserPagePermission(user, normalizedKey, userBranchId) : 'NONE';
        const defOther = getDefaultPagePermissionForRole(user.role, normalizedKey, false);
        return hasMinPermission(ownLvl, 'VIEW') && hasMinPermission(defOther, 'VIEW') ? 'VIEW' : 'NONE';
      }
      return 'NONE';
    }

    // Legacy fallback for Consolidated mode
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

  // 3. Specific branch without an explicit bp[effectiveTarget] entry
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
    const defaultOwn = getDefaultPagePermissionForRole(user.role, normalizedKey, true);
    if (defaultOwn !== 'NONE') return defaultOwn;
    return user.role === 'MAIN_ADMIN' || user.role === 'BRANCH_ADMIN' ? 'DELETE' : 'EDIT';
  }

  return getDefaultPagePermissionForRole(user.role, normalizedKey, isOwnBranch);
}

/**
 * Checks whether the user can access ANY page on a specific branch (used by tenant middleware & branch switcher).
 */
export function canUserAccessBranch(
  user: PermissionUserLike | null | undefined,
  targetBranchRef: any
): boolean {
  if (!user) return false;
  if (user.role === 'MAIN_ADMIN') return true;

  const targetBranchId = extractBranchIdString(targetBranchRef);
  if (!targetBranchId || targetBranchId === 'ALL') return false;

  const userBranchId = extractBranchIdString(user.branchId);
  const bp = user.branchPermissions && typeof user.branchPermissions === 'object' ? user.branchPermissions : null;

  // If this branch has an explicit map, require at least one page with VIEW+ access
  if (bp && bp[targetBranchId] && typeof bp[targetBranchId] === 'object') {
    return ALL_PAGE_KEYS.some((k) => hasMinPermission(getUserPagePermission(user, k, targetBranchId), 'VIEW'));
  }

  // Own branch is accessible unless explicitly wiped to NONE
  if (userBranchId && targetBranchId === userBranchId) {
    return ALL_PAGE_KEYS.some((k) => hasMinPermission(getUserPagePermission(user, k, targetBranchId), 'VIEW'));
  }

  // Other branch without explicit map: BRANCH_ADMIN defaults to cross-branch VIEW
  return user.role === 'BRANCH_ADMIN';
}

/**
 * Returns true if a non-MAIN_ADMIN user can access at least one branch outside their assigned own branch.
 */
export function hasOtherBranchAccess(
  user: PermissionUserLike | null | undefined,
  knownBranchIds?: string[],
  pageKey?: string
): boolean {
  if (!user) return false;
  if (user.role === 'MAIN_ADMIN') return true;

  const ownId = extractBranchIdString(user.branchId);
  const bp = user.branchPermissions && typeof user.branchPermissions === 'object' ? user.branchPermissions : null;
  const candidateIds = new Set<string>(knownBranchIds || []);
  if (bp) {
    for (const k of Object.keys(bp)) {
      if (k !== 'ALL') candidateIds.add(k);
    }
  }

  const checkPage = (bid: string) =>
    pageKey
      ? hasMinPermission(getUserPagePermission(user, pageKey, bid), 'VIEW')
      : canUserAccessBranch(user, bid);

  for (const bid of candidateIds) {
    if (bid && bid !== ownId && checkPage(bid)) {
      return true;
    }
  }

  // If no explicit override exists for other branches yet, BRANCH_ADMIN has cross-branch read access
  if (user.role === 'BRANCH_ADMIN') {
    if (candidateIds.size === 0) return true;
    const unconfiguredOther = Array.from(candidateIds).some((bid) => bid && bid !== ownId && !bp?.[bid]);
    if (unconfiguredOther) return true;
  }

  return false;
}

/**
 * Validates and normalizes incoming branchPermissions payloads from the admin UI.
 */
export function sanitizeBranchPermissions(
  raw: any,
  callerRole: UserRole,
  targetUserRole: UserRole,
  targetUserBranchId?: string | null,
  callerUser?: PermissionUserLike | null
): BranchPermissionsMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }

  const sanitized: BranchPermissionsMap = {};
  const validPageSet = new Set<string>(ALL_PAGE_KEYS);
  const cleanTargetBranchId = extractBranchIdString(targetUserBranchId);

  for (const [rawBranchId, rawPageMap] of Object.entries(raw)) {
    const branchId = String(rawBranchId || '').trim();
    if (!branchId || !rawPageMap || typeof rawPageMap !== 'object' || Array.isArray(rawPageMap)) {
      continue;
    }

    const isOtherBranch =
      targetUserRole !== 'MAIN_ADMIN' &&
      branchId !== 'ALL' &&
      Boolean(cleanTargetBranchId) &&
      branchId !== cleanTargetBranchId;

    const cleanPageMap: Record<string, PermissionLevel> = {};
    for (const pageKey of ALL_PAGE_KEYS) {
      let level = normalizePermissionLevel((rawPageMap as Record<string, any>)[pageKey]);

      // Non-MAIN_ADMIN callers cannot grant global 'branches' admin access or DELETE (Full Access)
      if (callerRole !== 'MAIN_ADMIN') {
        if (pageKey === 'branches') {
          level = 'NONE';
        } else if (level === 'DELETE') {
          level = 'EDIT';
        }
      }

      // Cross-branch rule: only VIEW / NONE is permitted on other branches (no EDIT or DELETE)
      if ((isOtherBranch || branchId === 'ALL') && targetUserRole !== 'MAIN_ADMIN') {
        if (level === 'EDIT' || level === 'DELETE') {
          level = 'VIEW';
        }
      }

      // Strict cap: non-MAIN_ADMIN callers cannot grant higher access on a page than their own permission
      if (callerRole !== 'MAIN_ADMIN' && callerUser) {
        const callerLevel = getUserPagePermission(callerUser, pageKey, branchId);
        if (PERMISSION_RANK[level] > PERMISSION_RANK[callerLevel]) {
          level = callerLevel;
        }
      }

      // MAIN_ADMIN accounts always retain admin access to staff & branches
      if (targetUserRole === 'MAIN_ADMIN' && (pageKey === 'staff' || pageKey === 'branches')) {
        level = 'DELETE';
      }

      cleanPageMap[pageKey] = level;
    }

    // Preserve only known page keys
    for (const extraKey of Object.keys(cleanPageMap)) {
      if (!validPageSet.has(extraKey)) {
        delete cleanPageMap[extraKey];
      }
    }

    sanitized[branchId] = cleanPageMap;
  }

  return sanitized;
}

/**
 * Keeps legacy allowedPages array synchronized with the user's own branch permissions.
 */
export function syncAllowedPagesFromBranchPermissions(
  branchPermissions: BranchPermissionsMap,
  ownBranchId: string | null | undefined,
  fallbackAllowedPages?: string[]
): string[] {
  const bid = extractBranchIdString(ownBranchId);
  const sourceMap = (bid && branchPermissions[bid]) || branchPermissions.ALL;
  if (!sourceMap || typeof sourceMap !== 'object') {
    return Array.isArray(fallbackAllowedPages) ? fallbackAllowedPages : [];
  }

  const allowed = ALL_PAGE_KEYS.filter((k) => hasMinPermission(normalizePermissionLevel(sourceMap[k]), 'VIEW'));
  return allowed.length > 0 ? allowed : ['__NONE__'];
}
