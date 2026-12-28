import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { ENV } from '../config/env';
import { BranchPermissionsMap, CollectionsViewMode, User, UserRole } from '../models/User';
import { updateTenantContext, withPrimary } from '../config/tenantContext';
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

export type PresenceClientType = 'PWA' | 'BROWSER';
export type UserPresenceStatus = 'ONLINE' | 'OFFLINE';

export interface UserLocationSnapshot {
  lat: number;
  lng: number;
  accuracy?: number | null;
  updatedAt: number;
}

interface MemoryPresenceEntry {
  lastSeenAt: number;
  clientType: PresenceClientType;
  isLoggedOut: boolean;
  lastPersistedAt: number;
  lastLocation?: UserLocationSnapshot | null;
}

const USER_PRESENCE_MAP = new Map<string, MemoryPresenceEntry>();
export const PRESENCE_ONLINE_WINDOW_MS = 6 * 60 * 1000;
const PRESENCE_DB_PERSIST_INTERVAL_MS = 5 * 60 * 1000;

function resolveRequestClientType(req: Request): PresenceClientType {
  const hdr = String(req.headers['x-client-type'] || '').trim().toUpperCase();
  if (hdr === 'PWA') return 'PWA';
  if (hdr === 'BROWSER') return 'BROWSER';
  return 'BROWSER';
}

export function sanitizeUserLocationInput(raw: any, now = Date.now()): UserLocationSnapshot | null {
  if (!raw) return null;
  let latVal: unknown = raw.lat;
  let lngVal: unknown = raw.lng;
  let accVal: unknown = raw.accuracy;
  let capturedVal: unknown = raw.capturedAt ?? raw.updatedAt;
  if (typeof raw === 'string') {
    const parts = raw.split(',').map((s) => s.trim());
    if (parts.length < 2) return null;
    latVal = parts[0];
    lngVal = parts[1];
    accVal = parts[2];
    capturedVal = parts[3];
  }
  const lat = Number(latVal);
  const lng = Number(lngVal);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  if (Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001) return null;
  const accNum = Number(accVal);
  let capturedMs = now;
  if (capturedVal !== undefined && capturedVal !== null && capturedVal !== '') {
    const numCaptured = Number(capturedVal);
    const parsedCaptured = Number.isFinite(numCaptured) && numCaptured > 0
      ? numCaptured
      : new Date(String(capturedVal)).getTime();
    if (Number.isFinite(parsedCaptured) && parsedCaptured > 0) {
      if (now - parsedCaptured > 10 * 60 * 1000) return null;
      capturedMs = Math.min(now, parsedCaptured);
    }
  }
  return {
    lat: Number(lat.toFixed(6)),
    lng: Number(lng.toFixed(6)),
    accuracy: Number.isFinite(accNum) && accNum >= 0 ? Math.round(accNum) : null,
    updatedAt: capturedMs
  };
}

function resolveRequestUserLocation(req: Request): UserLocationSnapshot | null {
  const hdr = req.headers['x-user-location'];
  if (typeof hdr === 'string' && hdr.trim()) {
    return sanitizeUserLocationInput(hdr);
  }
  return null;
}

export function recordUserPresence(
  userId: string,
  clientType: PresenceClientType,
  location?: UserLocationSnapshot | null
): void {
  const uid = String(userId || '').trim();
  if (!uid) return;
  const now = Date.now();
  const prev = USER_PRESENCE_MAP.get(uid);
  const lastPersistedAt = prev?.lastPersistedAt || 0;
  const prevLoc = prev?.lastLocation || null;
  const isNewerLoc = Boolean(
    location && (!prevLoc || location.updatedAt > (prevLoc.updatedAt || 0))
  );
  const nextLocation = isNewerLoc ? location! : prevLoc;
  const locationChangedEnough = Boolean(
    isNewerLoc &&
      location &&
      (!prevLoc ||
        Math.abs(location.lat - prevLoc.lat) >= 0.00025 ||
        Math.abs(location.lng - prevLoc.lng) >= 0.00025)
  );
  const shouldPersist =
    process.env.NODE_ENV !== 'test' &&
    (!prev ||
      prev.isLoggedOut ||
      prev.clientType !== clientType ||
      locationChangedEnough ||
      now - lastPersistedAt >= PRESENCE_DB_PERSIST_INTERVAL_MS);

  USER_PRESENCE_MAP.set(uid, {
    lastSeenAt: now,
    clientType,
    isLoggedOut: false,
    lastPersistedAt: shouldPersist ? now : lastPersistedAt,
    lastLocation: nextLocation
  });

  if (shouldPersist) {
    const updateSet: Record<string, any> = {
      lastSeenAt: new Date(now),
      lastClientType: clientType,
      isExplicitlyOffline: false
    };
    if (isNewerLoc && location) {
      updateSet.lastLocation = {
        lat: location.lat,
        lng: location.lng,
        accuracy: location.accuracy ?? null,
        updatedAt: new Date(location.updatedAt)
      };
    }
    void withPrimary(() => User.updateOne({ _id: uid }, { $set: updateSet })).catch(() => {});
  }
}

export async function markUserLoggedIn(
  userId: string,
  clientType: PresenceClientType,
  location?: UserLocationSnapshot | null,
  deviceMeta?: { deviceModel?: string; ipAddress?: string; tokenVersion?: number }
): Promise<void> {
  const uid = String(userId || '').trim();
  if (!uid) return;
  const now = Date.now();
  const prev = USER_PRESENCE_MAP.get(uid);
  const prevLoc = prev?.lastLocation || null;
  const isNewerLoc = Boolean(location && (!prevLoc || location.updatedAt > (prevLoc.updatedAt || 0)));
  const nextLocation = isNewerLoc ? location! : prevLoc;
  USER_PRESENCE_MAP.set(uid, {
    lastSeenAt: now,
    clientType,
    isLoggedOut: false,
    lastPersistedAt: now,
    lastLocation: nextLocation
  });
  const updateSet: Record<string, any> = {
    lastSeenAt: new Date(now),
    lastLoginAt: new Date(now),
    lastClientType: clientType,
    isExplicitlyOffline: false
  };
  if (typeof deviceMeta?.tokenVersion === 'number') {
    updateSet.tokenVersion = deviceMeta.tokenVersion;
  }
  if (deviceMeta?.deviceModel) {
    updateSet.lastDevice = String(deviceMeta.deviceModel).slice(0, 90);
  }
  if (deviceMeta?.ipAddress) {
    updateSet.lastLoginIp = String(deviceMeta.ipAddress).slice(0, 64);
  }
  if (isNewerLoc && location) {
    updateSet.lastLocation = {
      lat: location.lat,
      lng: location.lng,
      accuracy: location.accuracy ?? null,
      updatedAt: new Date(location.updatedAt)
    };
  }
  await withPrimary(() => User.updateOne({ _id: uid }, { $set: updateSet })).catch(() => {});
}

export async function updateUserLiveLocation(
  userId: string,
  clientType: PresenceClientType,
  location: UserLocationSnapshot
): Promise<void> {
  const uid = String(userId || '').trim();
  if (!uid) return;
  const now = Date.now();
  const prev = USER_PRESENCE_MAP.get(uid);
  const prevLoc = prev?.lastLocation || null;
  const isNewerLoc = !prevLoc || location.updatedAt > (prevLoc.updatedAt || 0);
  const nextLocation = isNewerLoc ? location : prevLoc;
  USER_PRESENCE_MAP.set(uid, {
    lastSeenAt: now,
    clientType,
    isLoggedOut: false,
    lastPersistedAt: now,
    lastLocation: nextLocation
  });
  const updateSet: Record<string, any> = {
    lastSeenAt: new Date(now),
    lastClientType: clientType,
    isExplicitlyOffline: false
  };
  if (isNewerLoc) {
    updateSet.lastLocation = {
      lat: location.lat,
      lng: location.lng,
      accuracy: location.accuracy ?? null,
      updatedAt: new Date(location.updatedAt)
    };
  }
  await withPrimary(() => User.updateOne({ _id: uid }, { $set: updateSet })).catch(() => {});
}

export async function markUserOffline(
  userId?: string,
  location?: UserLocationSnapshot | null
): Promise<void> {
  const now = Date.now();
  if (userId) {
    const uid = String(userId).trim();
    const prev = USER_PRESENCE_MAP.get(uid);
    const prevLoc = prev?.lastLocation || null;
    const isNewerLoc = Boolean(location && (!prevLoc || location.updatedAt > (prevLoc.updatedAt || 0)));
    const nextLocation = isNewerLoc ? location! : prevLoc;
    USER_PRESENCE_MAP.set(uid, {
      lastSeenAt: now,
      clientType: prev?.clientType || 'BROWSER',
      isLoggedOut: true,
      lastPersistedAt: now,
      lastLocation: nextLocation
    });
    const updateSet: Record<string, any> = {
      isExplicitlyOffline: true,
      lastSeenAt: new Date(now)
    };
    if (isNewerLoc && location) {
      updateSet.lastLocation = {
        lat: location.lat,
        lng: location.lng,
        accuracy: location.accuracy ?? null,
        updatedAt: new Date(location.updatedAt)
      };
    }
    await withPrimary(() => User.updateOne({ _id: uid }, { $set: updateSet })).catch(() => {});
    return;
  }

  for (const [uid, entry] of USER_PRESENCE_MAP.entries()) {
    USER_PRESENCE_MAP.set(uid, { ...entry, isLoggedOut: true, lastPersistedAt: now });
  }
  await withPrimary(() =>
    User.updateMany({}, { $set: { isExplicitlyOffline: true } })
  ).catch(() => {});
}

export function resolveUserPresence(rawUser: any): {
  isOnline: boolean;
  presenceStatus: UserPresenceStatus;
  lastSeenAt: string | null;
  lastLoginAt: string | null;
  lastClientType: PresenceClientType | null;
  lastDevice: string | null;
  lastLoginIp: string | null;
  autoLogoutMinutes: number;
  forcePasswordChange: boolean;
  pendingPasswordChange: { requestedAt: string; deviceModel?: string; ipAddress?: string } | null;
  lastLocation: { lat: number; lng: number; accuracy?: number | null; updatedAt: string | null } | null;
} {
  const uid = String(rawUser?._id || rawUser?.id || '').trim();
  const mem = uid ? USER_PRESENCE_MAP.get(uid) : undefined;
  const dbLastSeen = rawUser?.lastSeenAt ? new Date(rawUser.lastSeenAt).getTime() : 0;
  const dbLastLogin = rawUser?.lastLoginAt ? new Date(rawUser.lastLoginAt).getTime() : 0;
  const effectiveLastSeen = Math.max(mem?.lastSeenAt || 0, Number.isFinite(dbLastSeen) ? dbLastSeen : 0);
  const isExplicitOffline = mem ? mem.isLoggedOut : Boolean(rawUser?.isExplicitlyOffline);
  const isAccountActive = rawUser?.active !== false;
  const isOnline =
    isAccountActive &&
    !isExplicitOffline &&
    effectiveLastSeen > 0 &&
    Date.now() - effectiveLastSeen <= PRESENCE_ONLINE_WINDOW_MS;

  const dbLocRaw = rawUser?.lastLocation;
  const dbLocValid =
    dbLocRaw && typeof dbLocRaw.lat === 'number' && typeof dbLocRaw.lng === 'number' &&
    (Math.abs(dbLocRaw.lat) >= 0.0001 || Math.abs(dbLocRaw.lng) >= 0.0001)
      ? {
          lat: Number(dbLocRaw.lat),
          lng: Number(dbLocRaw.lng),
          accuracy: typeof dbLocRaw.accuracy === 'number' ? dbLocRaw.accuracy : null,
          updatedAt: dbLocRaw.updatedAt ? new Date(dbLocRaw.updatedAt).getTime() : 0
        }
      : null;

  const memLoc = mem?.lastLocation || null;
  const chosenLoc =
    memLoc && dbLocValid
      ? (memLoc.updatedAt >= dbLocValid.updatedAt ? memLoc : dbLocValid)
      : (memLoc || dbLocValid);

  const pendingPwdReq = rawUser?.pendingPasswordChange;
  const pendingPwdMeta =
    pendingPwdReq && pendingPwdReq.requestedAt
      ? {
          requestedAt: new Date(pendingPwdReq.requestedAt).toISOString(),
          deviceModel: String(pendingPwdReq.deviceModel || ''),
          ipAddress: String(pendingPwdReq.ipAddress || '')
        }
      : null;

  return {
    isOnline,
    presenceStatus: isOnline ? 'ONLINE' : 'OFFLINE',
    lastSeenAt: effectiveLastSeen > 0 ? new Date(effectiveLastSeen).toISOString() : null,
    lastLoginAt: dbLastLogin > 0 ? new Date(dbLastLogin).toISOString() : null,
    lastClientType: mem?.clientType || rawUser?.lastClientType || null,
    lastDevice: rawUser?.lastDevice || null,
    lastLoginIp: rawUser?.lastLoginIp || null,
    autoLogoutMinutes: typeof rawUser?.autoLogoutMinutes === 'number' ? rawUser.autoLogoutMinutes : 0,
    forcePasswordChange: Boolean(rawUser?.forcePasswordChange),
    pendingPasswordChange: pendingPwdMeta,
    lastLocation: chosenLoc
      ? {
          lat: chosenLoc.lat,
          lng: chosenLoc.lng,
          accuracy: chosenLoc.accuracy ?? null,
          updatedAt: chosenLoc.updatedAt > 0 ? new Date(chosenLoc.updatedAt).toISOString() : null
        }
      : null
  };
}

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
  } else if (
    req.query &&
    typeof req.query.token === 'string' &&
    String(req.originalUrl || '').split('?')[0].endsWith('/backup/cli')
  ) {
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
      const dbUser = await withPrimary(() =>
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

    // Track live user presence without touching DB on every request (skip when logging out/closing)
    const cleanUrl = String(req.originalUrl || req.url || '').split('?')[0];
    if (!cleanUrl.endsWith('/auth/logout') && !cleanUrl.endsWith('/auth/offline')) {
      recordUserPresence(userId, resolveRequestClientType(req), resolveRequestUserLocation(req));
    }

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
