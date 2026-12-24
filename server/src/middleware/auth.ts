import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { ENV } from '../config/env';
import { BranchPermissionsMap, CollectionsViewMode, User, UserRole } from '../models/User';
import { updateTenantContext, withTenant } from '../config/tenantContext';
import { canUserAccessBranch, extractBranchIdString } from '../utils/permissions';
import { getCachedActiveBranches } from '../utils/branchScope';

export interface AuthUser {
  id: string;
  _id?: string;
  username: string;
  name: string;
  role: UserRole;
  branchId: string | null;
  allowedPages?: string[];
  branchPermissions?: BranchPermissionsMap;
  collectionsViewMode?: CollectionsViewMode;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

interface CachedUserAuth {
  active: boolean;
  role: UserRole;
  branchId: string | null;
  allowedPages: string[];
  branchPermissions: BranchPermissionsMap;
  collectionsViewMode: CollectionsViewMode;
  tokenVersion: number;
  expiresAt: number;
}

const USER_AUTH_CACHE = new Map<string, CachedUserAuth>();
const AUTH_CACHE_TTL_MS = 30 * 1000;

export function invalidateUserAuthCache(userId?: string): void {
  if (userId) {
    USER_AUTH_CACHE.delete(String(userId));
  } else {
    USER_AUTH_CACHE.clear();
  }
}

export async function authenticate(req: Request, res: Response, next: NextFunction): Promise<void> {
  const authHeader = req.headers.authorization;
  let token: string | undefined;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.split(' ')[1];
  } else if (req.query && typeof req.query.token === 'string') {
    token = req.query.token;
  }

  if (!token) {
    res.status(401).json({ success: false, message: 'Authentication token required' });
    return;
  }

  try {
    const decoded = jwt.verify(token, ENV.JWT_SECRET) as AuthUser;
    const userId = String(decoded.id || decoded._id || '');

    const forceRefresh = req.headers['x-force-refresh'] === '1';
    let cached = forceRefresh ? undefined : USER_AUTH_CACHE.get(userId);
    const now = Date.now();
    if (!cached || cached.expiresAt <= now) {
      const dbUser = await withTenant('PP', () =>
        User.findById(userId).select('active role branchId allowedPages branchPermissions collectionsViewMode tokenVersion').lean()
      );
      if (!dbUser) {
        USER_AUTH_CACHE.delete(userId);
        res.status(401).json({ success: false, message: 'Account no longer exists or has been deactivated' });
        return;
      }
      cached = {
        active: dbUser.active !== false,
        role: dbUser.role,
        branchId: dbUser.branchId ? String(dbUser.branchId) : null,
        allowedPages: Array.isArray(dbUser.allowedPages) ? dbUser.allowedPages : [],
        branchPermissions:
          dbUser.branchPermissions && typeof dbUser.branchPermissions === 'object'
            ? dbUser.branchPermissions
            : {},
        collectionsViewMode: dbUser.collectionsViewMode === 'CLASSIC' ? 'CLASSIC' : 'MODERN',
        tokenVersion: typeof (dbUser as any).tokenVersion === 'number' ? (dbUser as any).tokenVersion : 1,
        expiresAt: now + AUTH_CACHE_TTL_MS
      };
      USER_AUTH_CACHE.set(userId, cached);
    }

    if (cached) {
      if (!cached.active) {
        res.status(401).json({ success: false, message: 'Account has been deactivated' });
        return;
      }
      const tokenVer = typeof (decoded as any).tv === 'number' ? (decoded as any).tv : 1;
      if (tokenVer < cached.tokenVersion) {
        res.status(401).json({ success: false, message: 'Session expired or logged out. Please sign in again.' });
        return;
      }
      decoded.role = cached.role;
      decoded.branchId = cached.branchId;
      decoded.allowedPages = cached.allowedPages;
      decoded.branchPermissions = cached.branchPermissions;
      decoded.collectionsViewMode = cached.collectionsViewMode;
    }

    req.user = decoded;

    // Warm active branches cache on non-test authenticated requests so resolveScopedBranchId is deterministic
    if (process.env.NODE_ENV !== 'test') {
      await getCachedActiveBranches(forceRefresh).catch(() => {});
    }

    // Bind tenant context securely after authenticating token and checking branchPermissions
    if (decoded.role !== 'MAIN_ADMIN') {
      const reqBranchRaw =
        (req.headers['x-branch-id'] as string) ||
        (typeof req.query?.branchId === 'string' ? req.query.branchId : '') ||
        (req.body && typeof req.body === 'object' ? req.body.branchId : '');
      const cleanReqBranch = extractBranchIdString(reqBranchRaw);

      if (cleanReqBranch && cleanReqBranch !== 'ALL') {
        if (canUserAccessBranch(decoded, cleanReqBranch)) {
          updateTenantContext(cleanReqBranch);
        } else if (decoded.branchId) {
          updateTenantContext(decoded.branchId);
        }
      } else if (decoded.branchId && cleanReqBranch !== 'ALL') {
        updateTenantContext(decoded.branchId);
      }
    }

    next();
  } catch (error) {
    res.status(401).json({ success: false, message: 'Invalid or expired authentication token' });
  }
}
