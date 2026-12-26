import { Request } from 'express';
import { Branch } from '../models/Branch';
import { getAllTenantTargets, hasDedicatedConnection, withPrimary, withTenant } from '../config/tenantContext';
import {
  canUserAccessBranch,
  extractBranchIdString,
  getUserPagePermission,
  hasMinPermission,
  hasOtherBranchAccess
} from './permissions';

export interface ScopedBranchInfo {
  _id: any;
  code?: string;
  name?: string;
  dbMode?: 'PRIMARY' | 'DEDICATED';
  cashBalance?: number;
  bankBalance?: number;
}

export function isBranchTenantReady(branch: { _id?: any; dbMode?: string }): boolean {
  const bId = String(branch?._id || '');
  if (branch?.dbMode === 'DEDICATED') {
    return hasDedicatedConnection(bId);
  }
  return true;
}

const BRANCH_CACHE_TTL_MS = 60 * 1000;
let activeBranchesCache: { data: ScopedBranchInfo[]; expiresAt: number } | null = null;
const branchByIdCache = new Map<string, { data: ScopedBranchInfo | null; expiresAt: number }>();

/**
 * Clears cached branch scope metadata (call after creating, updating, or deleting a branch).
 */
export function invalidateBranchScopeCache(branchId?: any): void {
  activeBranchesCache = null;
  if (branchId) {
    branchByIdCache.delete(String(branchId));
  } else {
    branchByIdCache.clear();
  }
}

async function getCachedBranchById(targetBranchId: string): Promise<ScopedBranchInfo> {
  const useCache = process.env.NODE_ENV !== 'test';
  const key = String(targetBranchId);
  const now = Date.now();
  if (useCache) {
    const cached = branchByIdCache.get(key);
    if (cached && cached.expiresAt > now && cached.data) {
      return cached.data;
    }
  }
  const branchDoc = await withPrimary(() =>
    Branch.findById(targetBranchId).select('_id code name dbMode cashBalance bankBalance').lean()
  ).catch(() => null);
  const branchInfo: ScopedBranchInfo = (branchDoc as any) || { _id: targetBranchId };
  if (useCache && branchDoc) {
    branchByIdCache.set(key, { data: branchInfo, expiresAt: now + BRANCH_CACHE_TTL_MS });
  }
  return branchInfo;
}

export function isBranchScopeCacheWarm(): boolean {
  return Boolean(activeBranchesCache && activeBranchesCache.expiresAt > Date.now());
}

export async function getCachedActiveBranches(forceRefresh = false): Promise<ScopedBranchInfo[]> {
  const useCache = process.env.NODE_ENV !== 'test' && !forceRefresh;
  const now = Date.now();
  if (useCache && activeBranchesCache && activeBranchesCache.expiresAt > now) {
    return activeBranchesCache.data;
  }
  const allBranches = await withPrimary(() =>
    Branch.find({}).select('_id code name active dbMode cashBalance bankBalance').sort({ createdAt: 1 }).lean()
  );
  const allList: any[] = Array.isArray(allBranches) ? (allBranches as any[]) : [];
  const normalized: ScopedBranchInfo[] = allList.filter((b: any) => b.active !== false);
  if (useCache && normalized.length > 0) {
    activeBranchesCache = { data: normalized, expiresAt: now + BRANCH_CACHE_TTL_MS };
    for (const b of normalized) {
      if (b._id) branchByIdCache.set(String(b._id), { data: b, expiresAt: now + BRANCH_CACHE_TTL_MS });
    }
  }
  return normalized;
}

/**
 * Resolves the optional target branchId from request query and caller permissions.
 * Returns `undefined` when viewing Consolidated All Branches ('', 'ALL') if the user has multi-branch access.
 */
export function resolveScopedBranchId(req: Request, explicitBranchId?: any, pageKey?: string): string | undefined {
  const user = req.user;
  const candidate = explicitBranchId !== undefined
    ? explicitBranchId
    : (req.headers['x-branch-id'] || req.headers['x-branch-code']);
  const raw = String(candidate ?? '').trim() === 'ALL'
    ? 'ALL'
    : extractBranchIdString(candidate);
  const userBranchId = extractBranchIdString(user?.branchId);

  if (user?.role === 'MAIN_ADMIN') {
    if (!raw || raw === 'ALL') return undefined;
    return raw;
  }

  if (raw && raw !== 'ALL') {
    const allowed = pageKey
      ? hasMinPermission(getUserPagePermission(user, pageKey, raw), 'VIEW')
      : canUserAccessBranch(user, raw);
    if (allowed) {
      return raw;
    }
    return userBranchId || undefined;
  }

  const cachedIds = activeBranchesCache?.data?.map((b) => String(b._id)).filter(Boolean);
  if (hasOtherBranchAccess(user, cachedIds, pageKey)) {
    return undefined;
  }

  return userBranchId || undefined;
}

/**
 * Runs an operation either against a single scoped branch tenant or concurrently across
 * all active branches (in both dual-cluster and single-database modes without double-counting).
 */
export async function mapAcrossBranches<T>(
  targetBranchId: string | undefined,
  fn: (branch: ScopedBranchInfo) => Promise<T>
): Promise<T[]> {
  if (targetBranchId) {
    const branchInfo = await getCachedBranchById(targetBranchId);
    return [await withTenant(String(targetBranchId), () => fn(branchInfo))];
  }

  const branches = await getCachedActiveBranches();

  if (!branches || branches.length === 0) {
    return [await withPrimary(() => fn({ _id: undefined, code: 'PRIMARY', name: 'Primary Branch' }))];
  }

  return Promise.all(
    branches.map((b: any) => withTenant(String(b._id), () => fn(b)))
  );
}

/**
 * Resolves accessible branches for a specific user + pageKey and executes `fn` only on branches
 * where the user holds at least VIEW permission. Prevents Consolidated ('ALL') leaks.
 */
export async function mapAcrossUserBranches<T>(
  req: Request,
  explicitBranchId: any,
  pageKey: string,
  fn: (branch: ScopedBranchInfo) => Promise<T>
): Promise<T[]> {
  const scoped = resolveScopedBranchId(req, explicitBranchId, pageKey);
  if (scoped) {
    const branchInfo = await getCachedBranchById(scoped);
    return [await withTenant(String(scoped), () => fn(branchInfo))];
  }

  const branches = await getCachedActiveBranches();
  if (!branches || branches.length === 0) {
    return [await withPrimary(() => fn({ _id: undefined, code: 'PRIMARY', name: 'Primary Branch' }))];
  }

  const allowedBranches =
    req.user?.role === 'MAIN_ADMIN'
      ? branches
      : branches.filter((b: any) => hasMinPermission(getUserPagePermission(req.user, pageKey, b._id), 'VIEW'));

  return Promise.all(
    allowedBranches.map((b: any) => withTenant(String(b._id), () => fn(b)))
  );
}

/**
 * Resolves which active database cluster/tenant holds a specific document by ID.
 */
export async function findTenantForId<T = any>(
  fetcher: () => Promise<T | null>
): Promise<{ tenant: string; doc: T } | null> {
  try {
    for (const target of getAllTenantTargets()) {
      const doc = await withTenant(target.key, fetcher);
      if (doc) return { tenant: target.key, doc };
    }
    return null;
  } catch (err: any) {
    if (err?.name === 'CastError' || String(err?.message || '').includes('Cast to ObjectId failed')) {
      return null;
    }
    throw err;
  }
}

/**
 * Ensures populated branch metadata is always present even across cluster boundaries.
 */
export function attachBranchRef<T extends Record<string, any>>(doc: T, branch: ScopedBranchInfo): T {
  if (!doc) return doc;
  const plain: any = typeof (doc as any).toObject === 'function' ? (doc as any).toObject() : { ...doc };
  if ((!plain.branchId || typeof plain.branchId !== 'object' || !plain.branchId.name) && branch._id) {
    plain.branchId = {
      _id: branch._id,
      name: branch.name || (plain.branchId?.name ?? ''),
      code: branch.code || (plain.branchId?.code ?? '')
    };
  }
  return plain;
}
