import { Request, Response, NextFunction } from 'express';
import { PermissionLevel, UserRole } from '../models/User';
import { updateTenantContext } from '../config/tenantContext';
import { getCachedActiveBranches, isBranchScopeCacheWarm } from '../utils/branchScope';
import {
  canUserAccessBranch,
  extractBranchIdString,
  getUserPagePermission,
  hasMinPermission,
  hasOtherBranchAccess
} from '../utils/permissions';

export { extractBranchIdString };

function buildPermissionDeniedMessage(pageKey: string, actual: PermissionLevel, required: PermissionLevel): string {
  if (actual === 'NONE') {
    return `Forbidden: You do not have access to '${pageKey}' in this branch`;
  }
  if (actual === 'VIEW') {
    return `Forbidden: '${pageKey}' is Read-Only (VIEW) in this branch — editing and deleting are disabled`;
  }
  if (actual === 'EDIT' && required === 'DELETE') {
    return `Forbidden: Deleting or full-restricted actions in '${pageKey}' requires FULL / DELETE permission (you have EDIT-only access)`;
  }
  return `Forbidden: Insufficient permission (${actual}) for '${pageKey}' (requires ${required})`;
}

/**
 * Extracts explicit branch selector from headers, route params, query, or body (preserving 'ALL').
 */
export function getRequestTargetBranchId(req: Request): string {
  const candidates = [
    req.params?.branchId,
    req.query?.branchId,
    req.body?.branchId,
    req.headers['x-branch-id'],
    req.headers['x-branch-code']
  ];
  for (const c of candidates) {
    if (!c) continue;
    if (String(c).trim() === 'ALL') return 'ALL';
    const id = extractBranchIdString(c);
    if (id) return id;
  }
  return '';
}

/**
 * Verifies the user holds at least `minLevel` on `pageKey` for a specific document's branch.
 */
export function assertBranchActionPermission(
  req: Request,
  res: Response,
  pageKey: string,
  minLevel: PermissionLevel,
  docBranchRef: any
): boolean {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Unauthenticated' });
    return false;
  }
  if (req.user.role === 'MAIN_ADMIN') return true;

  const targetBranchId =
    extractBranchIdString(docBranchRef) ||
    (getRequestTargetBranchId(req) !== 'ALL' ? getRequestTargetBranchId(req) : '') ||
    extractBranchIdString(req.user.branchId);

  if (!targetBranchId) {
    res.status(403).json({ success: false, message: 'Forbidden: Target branch context could not be resolved' });
    return false;
  }

  const level = getUserPagePermission(req.user, pageKey, targetBranchId);
  if (!hasMinPermission(level, minLevel)) {
    res.status(403).json({
      success: false,
      message: buildPermissionDeniedMessage(pageKey, level, minLevel)
    });
    return false;
  }
  return true;
}

/**
 * Legacy helper preserved for compatibility. Respects per-branch permissions if branch access is granted.
 */
export function assertOwnBranch(req: Request, res: Response, docBranchRef: any): boolean {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Unauthenticated' });
    return false;
  }
  if (req.user.role === 'MAIN_ADMIN') return true;

  const userBranch = extractBranchIdString(req.user.branchId);
  const docBranch = extractBranchIdString(docBranchRef);
  if (!docBranch) {
    res.status(403).json({
      success: false,
      message: 'Forbidden: You cannot modify records outside your assigned branch'
    });
    return false;
  }
  if (docBranch === userBranch) return true;
  if (canUserAccessBranch(req.user, docBranch)) return true;

  res.status(403).json({
    success: false,
    message: 'Forbidden: You cannot modify records outside your assigned branch'
  });
  return false;
}

export function requireRole(...permittedRoles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ success: false, message: 'Unauthenticated' });
      return;
    }

    if (req.user.role === 'MAIN_ADMIN') {
      next();
      return;
    }

    if (req.user.role === 'BRANCH_ADMIN' || req.user.role === 'BRANCH_MANAGER') {
      const pathToCheck = (req.baseUrl + req.path).toLowerCase();
      if (pathToCheck.includes('/branches') || pathToCheck.includes('/api/branches')) {
        res.status(403).json({
          success: false,
          message: 'Forbidden: Branch Admin / Manager cannot access or modify global branch configurations'
        });
        return;
      }
    }

    if (!permittedRoles.includes(req.user.role)) {
      res.status(403).json({
        success: false,
        message: `Forbidden: Action requires one of [${permittedRoles.join(', ')}] roles`
      });
      return;
    }

    next();
  };
}

/**
 * Granular per-branch, per-page permission middleware.
 * Enforces NONE < VIEW < EDIT < DELETE on the resolved target branch.
 */
export function requirePagePermission(pageKey: string, minLevel: PermissionLevel = 'VIEW') {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ success: false, message: 'Unauthenticated' });
      return;
    }

    const reqTarget = getRequestTargetBranchId(req);
    const targetBranchId = reqTarget || extractBranchIdString(req.user.branchId) || 'ALL';

    if (req.user.role === 'MAIN_ADMIN') {
      const level = getUserPagePermission(req.user, pageKey, targetBranchId);
      if (!hasMinPermission(level, minLevel)) {
        res.status(403).json({
          success: false,
          message: buildPermissionDeniedMessage(pageKey, level, minLevel)
        });
        return;
      }
      next();
      return;
    }

    if (reqTarget === 'ALL' && minLevel !== 'VIEW') {
      res.status(403).json({
        success: false,
        message: 'Forbidden: Select a specific branch before creating, editing, or deleting records'
      });
      return;
    }

    const level = getUserPagePermission(req.user, pageKey, targetBranchId);
    if (!hasMinPermission(level, minLevel)) {
      res.status(403).json({
        success: false,
        message: buildPermissionDeniedMessage(pageKey, level, minLevel)
      });
      return;
    }

    next();
  };
}

/**
 * Alias for requirePagePermission(pageKey, 'VIEW').
 */
export function requirePageAccess(pageKey: string) {
  return requirePagePermission(pageKey, 'VIEW');
}

/**
 * Ensures the caller has branch access to whichever branch tenant their request targets.
 * Respects per-user `branchPermissions` so admins can grant VIEW/EDIT/DELETE on other branches.
 */
export function enforceBranchScope(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Unauthenticated' });
    return;
  }

  if (req.user.role === 'MAIN_ADMIN') {
    const reqBranch = getRequestTargetBranchId(req);
    if (process.env.NODE_ENV !== 'test' && !isBranchScopeCacheWarm()) {
      getCachedActiveBranches()
        .catch(() => {})
        .finally(() => {
          if (reqBranch && reqBranch !== 'ALL') updateTenantContext(reqBranch);
          next();
        });
      return;
    }
    if (reqBranch && reqBranch !== 'ALL') updateTenantContext(reqBranch);
    next();
    return;
  }

  if (process.env.NODE_ENV !== 'test' && !isBranchScopeCacheWarm()) {
    getCachedActiveBranches()
      .catch(() => {})
      .finally(() => continueBranchScope(req, res, next));
    return;
  }

  continueBranchScope(req, res, next);
}

function continueBranchScope(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Unauthenticated' });
    return;
  }

  const reqBranch = getRequestTargetBranchId(req);
  const ownBranchId = extractBranchIdString(req.user.branchId);

  if (reqBranch === 'ALL') {
    if (req.method !== 'GET') {
      res.status(403).json({
        success: false,
        message: 'Forbidden: Consolidated All-Branches mode is read-only. Select a specific branch to save changes.'
      });
      return;
    }
    // Single-branch users requesting ALL are automatically scoped down to own branch by resolveScopedBranchId
    next();
    return;
  }

  if (reqBranch) {
    if (!canUserAccessBranch(req.user, reqBranch)) {
      res.status(403).json({
        success: false,
        message: 'Forbidden: You do not have permission to access this branch'
      });
      return;
    }
    updateTenantContext(reqBranch);
    next();
    return;
  }

  if (!ownBranchId && !hasOtherBranchAccess(req.user)) {
    res.status(403).json({ success: false, message: 'User is not assigned to any branch' });
    return;
  }

  if (ownBranchId) {
    updateTenantContext(ownBranchId);
  }
  next();
}
