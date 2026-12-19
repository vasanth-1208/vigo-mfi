import React, { useState, useEffect, useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { User } from '../types';
import { api, ApiError, isOfflineOrNetworkError } from '../services/api';
import { authStorage, isMobilePwa } from '../utils/authStorage';
import { clearQueryCacheStore, isJwtLocallyValid, refreshOfflineAuthSnapshot } from '../utils/offlineDb';
import { AuthContext } from './appContexts';

const OFFLINE_SESSION_FLAG = 'vigo_offline_session';

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const queryClient = useQueryClient();
  const normalizeUser = (rawUser: any): User | null => {
    if (!rawUser) return null;
    const u = { ...rawUser };
    if (u.branchId && typeof u.branchId === 'object') {
      u.branch = u.branch || u.branchId;
      u.branchId = u.branchId._id ? String(u.branchId._id) : null;
    } else if (u.branchId) {
      const bStr = String(u.branchId).trim();
      u.branchId = (bStr === '[object Object]' || bStr === 'undefined' || bStr === 'null') ? null : bStr;
    }
    return u as User;
  };

  const initialToken = authStorage.getToken();
  const initialUser = authStorage.getUser();
  const hasLocallyValidToken = Boolean(initialToken && initialUser && isJwtLocallyValid(initialToken));
  const wasOfflineUnlock = typeof sessionStorage !== 'undefined' && sessionStorage.getItem(OFFLINE_SESSION_FLAG) === 'true';

  const [token, setToken] = useState<string | null>(() => initialToken);
  const [user, setUser] = useState<User | null>(() => {
    try {
      return initialUser ? normalizeUser(initialUser) : null;
    } catch {
      return null;
    }
  });
  const [isOnline, setIsOnline] = useState<boolean>(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
  const [isOfflineSession, setIsOfflineSession] = useState<boolean>(() => wasOfflineUnlock);

  // Instant 0ms boot whenever a locally valid token & cached user already exist
  const [loading, setLoading] = useState<boolean>(() => {
    if (!initialToken || !initialUser) return false;
    if (hasLocallyValidToken || (wasOfflineUnlock && !navigator.onLine)) return false;
    return true;
  });

  const isPwaApp = isMobilePwa();

  const logout = useCallback(() => {
    setToken(null);
    setUser(null);
    setIsOfflineSession(false);
    try {
      sessionStorage.removeItem(OFFLINE_SESSION_FLAG);
      localStorage.removeItem('vigo_selected_branch');
      localStorage.removeItem('vigo_branch_explicit');
      localStorage.removeItem('vigo_cached_branches');
    } catch {
      // ignore
    }
    queryClient.clear();
    void clearQueryCacheStore();
    authStorage.clearAuth();
    if (!window.location.pathname.includes('/login')) {
      window.location.replace('/login');
    }
  }, [queryClient]);

  // Track browser online / offline events reactively
  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Validate session silently in background when online; NEVER log out on offline/network errors!
  useEffect(() => {
    if (!token) {
      return;
    }

    if (!navigator.onLine) {
      if (!isJwtLocallyValid(token)) {
        Promise.resolve().then(() => {
          logout();
          setLoading(false);
        });
      }
      return;
    }

    let cancelled = false;
    api.getMe()
      .then((res: any) => {
        if (cancelled) return;
        if (res.success && res.user) {
          const cleanUser = normalizeUser(res.user);
          setUser(cleanUser);
          setIsOfflineSession(false);
          try {
            sessionStorage.removeItem(OFFLINE_SESSION_FLAG);
          } catch {
            // ignore
          }
          if (cleanUser) {
            authStorage.updateUser(cleanUser);
            void refreshOfflineAuthSnapshot(cleanUser.username, token, cleanUser);
          }
        } else {
          logout();
        }
      })
      .catch((err: any) => {
        if (cancelled) return;
        // CRITICAL: Only force logout on explicit 401 server rejection; keep session alive on network errors!
        if (err instanceof ApiError && err.status === 401) {
          logout();
        } else if (!isOfflineOrNetworkError(err) && err?.status === 403) {
          logout();
        } else if (!isJwtLocallyValid(token)) {
          logout();
        } else {
          console.warn('Offline / backend wake-up session check deferred:', err?.message || err);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [token, isOnline, logout]);

  const refreshUser = useCallback(async () => {
    if (!navigator.onLine) return;
    try {
      const res: any = await api.getMe();
      if (res.success && res.user) {
        const cleanUser = normalizeUser(res.user);
        if (cleanUser) {
          setUser((prev) => {
            if (prev && JSON.stringify(prev) === JSON.stringify(cleanUser)) {
              return prev;
            }
            return cleanUser;
          });
          authStorage.updateUser(cleanUser);
        }
      }
    } catch {
      // ignore offline
    }
  }, []);

  // Dynamically refresh user permissions when tab regains focus or periodically while online
  useEffect(() => {
    if (!token || !isOnline) return;
    let lastCheckedAt = Date.now();

    const syncPermissions = () => {
      if (!navigator.onLine || document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastCheckedAt < 30000) return;
      lastCheckedAt = now;
      void refreshUser();
    };

    window.addEventListener('focus', syncPermissions);
    document.addEventListener('visibilitychange', syncPermissions);
    const intervalId = window.setInterval(syncPermissions, 5 * 60 * 1000);
    return () => {
      window.removeEventListener('focus', syncPermissions);
      document.removeEventListener('visibilitychange', syncPermissions);
      window.clearInterval(intervalId);
    };
  }, [token, isOnline, refreshUser]);

  const updateUserLocally = (fields: Partial<User>) => {
    setUser(prev => {
      if (!prev) return null;
      const updated = { ...prev, ...fields };
      authStorage.updateUser(updated);
      return updated;
    });
  };

  const login = (newToken: string, newUser: User, isPwaClient?: boolean, offlineUnlock = false) => {
    const cleanUser = normalizeUser(newUser) || newUser;
    try {
      const prevUsername = localStorage.getItem('vigo_last_username');
      if (cleanUser?.username && prevUsername && prevUsername !== cleanUser.username) {
        localStorage.removeItem('vigo_selected_branch');
        localStorage.removeItem('vigo_branch_explicit');
        localStorage.removeItem('vigo_cached_branches');
        queryClient.clear();
        void clearQueryCacheStore();
      }
      if (cleanUser?.username) {
        localStorage.setItem('vigo_last_username', cleanUser.username);
      }
    } catch {
      // ignore storage failures
    }
    setToken(newToken);
    setUser(cleanUser);
    setIsOfflineSession(offlineUnlock);
    try {
      if (offlineUnlock) {
        sessionStorage.setItem(OFFLINE_SESSION_FLAG, 'true');
      } else {
        sessionStorage.removeItem(OFFLINE_SESSION_FLAG);
      }
    } catch {
      // ignore
    }
    authStorage.saveAuth(newToken, cleanUser, isPwaClient);
  };

  const isAdmin = user?.role === 'MAIN_ADMIN';
  const isBranchAdmin = user?.role === 'BRANCH_ADMIN';
  const isManager = user?.role === 'BRANCH_MANAGER';
  const isStaff = user?.role === 'COLLECTION_STAFF';

  const effectiveLoading = Boolean(token && isOnline && loading);

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        loading: effectiveLoading,
        isOnline,
        isOfflineSession,
        login,
        logout,
        refreshUser,
        updateUserLocally,
        isAdmin,
        isBranchAdmin,
        isManager,
        isStaff,
        isPwaApp
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};
