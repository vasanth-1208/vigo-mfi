import React, { useState, useEffect, useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { User } from '../types';
import { api, API_BASE, ApiError, isOfflineOrNetworkError } from '../services/api';
import { authStorage, isMobilePwa } from '../utils/authStorage';
import { clearQueryCacheStore, isJwtLocallyValid, refreshOfflineAuthSnapshot } from '../utils/offlineDb';
import { ensureStaffGpsWatcher, getFreshLiveGps, refreshGpsStatus, stopStaffGpsWatcher } from '../utils/location';
import { disableWebPushAlerts, syncPushSubscriptionIfGranted } from '../utils/pushNotifications';
import { AuthContext } from './appContexts';

const OFFLINE_SESSION_FLAG = 'vigo_offline_session';
const ACTIVE_TABS_KEY = 'vigo_active_tabs';
const AUTH_CHANNEL_NAME = 'vigo_auth_sync';
const TAB_TTL_MS = 6 * 60 * 60 * 1000;

const TAB_ID = (() => {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // ignore
  }
  return `tab_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
})();

const readActiveTabs = (): Record<string, number> => {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(ACTIVE_TABS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const now = Date.now();
    const fresh: Record<string, number> = {};
    for (const [id, ts] of Object.entries(parsed)) {
      if (typeof ts === 'number' && now - ts < TAB_TTL_MS) {
        fresh[id] = ts;
      }
    }
    return fresh;
  } catch {
    return {};
  }
};

const writeActiveTabs = (tabs: Record<string, number>) => {
  try {
    if (typeof localStorage === 'undefined') return;
    if (Object.keys(tabs).length === 0) {
      localStorage.removeItem(ACTIVE_TABS_KEY);
    } else {
      localStorage.setItem(ACTIVE_TABS_KEY, JSON.stringify(tabs));
    }
  } catch {
    // ignore
  }
};

const registerActiveTab = (tabId: string) => {
  const tabs = readActiveTabs();
  tabs[tabId] = Date.now();
  writeActiveTabs(tabs);
};

const unregisterActiveTab = (tabId: string): number => {
  const tabs = readActiveTabs();
  delete tabs[tabId];
  writeActiveTabs(tabs);
  return Object.keys(tabs).length;
};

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

  // For desktop new-tab opens ("Open link in new tab"), briefly request active session via BroadcastChannel
  const [isWaitingCrossTab, setIsWaitingCrossTab] = useState<boolean>(() => {
    if (initialToken || isMobilePwa()) return false;
    if (typeof BroadcastChannel === 'undefined' || typeof window === 'undefined') return false;
    if (window.location.pathname.includes('/login')) return false;
    return Object.keys(readActiveTabs()).length > 0;
  });

  const isPwaApp = isMobilePwa();

  const clearLocalSession = useCallback(() => {
    stopStaffGpsWatcher();
    unregisterActiveTab(TAB_ID);
    setToken(null);
    setUser(null);
    setIsOfflineSession(false);
    setIsWaitingCrossTab(false);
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

  const logout = useCallback((reason: 'LOGOUT' | 'AUTO_LOGOUT' = 'LOGOUT') => {
    const activeToken = authStorage.getToken();
    const gps = getFreshLiveGps(2 * 60 * 1000);
    if (activeToken && typeof navigator !== 'undefined' && navigator.onLine) {
      fetch(`${API_BASE}/auth/logout`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${activeToken}`,
          'Content-Type': 'application/json',
          'X-Client-Type': isMobilePwa() ? 'PWA' : 'BROWSER'
        },
        body: JSON.stringify({ ...(gps ? { location: gps } : {}), reason }),
        keepalive: true
      }).catch(() => {});
    }
    writeActiveTabs({});
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        const ch = new BroadcastChannel(AUTH_CHANNEL_NAME);
        ch.postMessage({ type: 'LOGOUT', senderId: TAB_ID });
        ch.close();
      } catch {
        // ignore
      }
    }
    clearLocalSession();
    void disableWebPushAlerts();
  }, [clearLocalSession]);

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
          if (cleanUser) {
            setUser((prev) => (prev && JSON.stringify(prev) === JSON.stringify(cleanUser) ? prev : cleanUser));
            authStorage.updateUser(cleanUser);
            void refreshOfflineAuthSnapshot(cleanUser.username, token, cleanUser);
          }
          setIsOfflineSession(false);
          try {
            sessionStorage.removeItem(OFFLINE_SESSION_FLAG);
          } catch {
            // ignore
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

  // Dynamically refresh user permissions strictly on 5-minute interval while online & visible (no tab-switch refetches)
  useEffect(() => {
    if (!token || !isOnline) return;

    const syncPermissions = () => {
      if (!navigator.onLine || document.visibilityState !== 'visible') return;
      void refreshUser();
    };

    const intervalId = window.setInterval(syncPermissions, 5 * 60 * 1000);
    return () => {
      window.clearInterval(intervalId);
    };
  }, [token, isOnline, refreshUser]);

  // Passive live location sync while online & foreground visible + final closing coords on pagehide/tab close
  useEffect(() => {
    if (!token || !user) return;
    let lastSentLat = 0;
    let lastSentLng = 0;
    let lastSentAt = 0;
    let cancelled = false;

    const tryPushLiveLocation = () => {
      if (cancelled || !navigator.onLine || document.visibilityState !== 'visible') return;
      const gps = getFreshLiveGps(2 * 60 * 1000);
      if (!gps) return;
      // Only send an extra /auth/location call when user actually moved >= ~30m (stationary users piggyback zero-cost on normal requests)
      const moved =
        Math.abs(gps.lat - lastSentLat) >= 0.0003 ||
        Math.abs(gps.lng - lastSentLng) >= 0.0003;
      const now = Date.now();
      if (!moved || now - lastSentAt < 2 * 60 * 1000) return;
      lastSentLat = gps.lat;
      lastSentLng = gps.lng;
      lastSentAt = now;
      void api.updatePresenceLocation({
        lat: gps.lat,
        lng: gps.lng,
        accuracy: gps.accuracy,
        capturedAt: gps.capturedAt
      }).catch(() => {});
    };

    const startWatcherIfPermitted = async () => {
      if (user.role === 'COLLECTION_STAFF') {
        ensureStaffGpsWatcher();
        await refreshGpsStatus();
        tryPushLiveLocation();
        return;
      }
      if (navigator.permissions && typeof navigator.permissions.query === 'function') {
        try {
          const perm = await navigator.permissions.query({ name: 'geolocation' });
          if (!cancelled && perm.state === 'granted') {
            await refreshGpsStatus();
            tryPushLiveLocation();
          }
        } catch {
          // ignore unsupported Permissions API
        }
      }
    };

    void startWatcherIfPermitted();

    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        void startWatcherIfPermitted();
      }
    };

    const locInterval = window.setInterval(tryPushLiveLocation, 2 * 60 * 1000);

    const handlePageHide = () => {
      const remainingTabs = unregisterActiveTab(TAB_ID);
      const activeToken = authStorage.getToken();
      if (!activeToken || !navigator.onLine || remainingTabs > 0) return;
      const gps = getFreshLiveGps(2 * 60 * 1000);
      fetch(`${API_BASE}/auth/offline`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${activeToken}`,
          'Content-Type': 'application/json',
          'X-Client-Type': isMobilePwa() ? 'PWA' : 'BROWSER'
        },
        body: JSON.stringify(gps ? { location: gps } : {}),
        keepalive: true
      }).catch(() => {});
    };

    window.addEventListener('pagehide', handlePageHide);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      cancelled = true;
      window.clearInterval(locInterval);
      window.removeEventListener('pagehide', handlePageHide);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [token, user, isOnline]);

  // Cross-tab BroadcastChannel session handoff ("Open link in new tab") + synchronized logout
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') {
      if (isWaitingCrossTab) setIsWaitingCrossTab(false);
      return;
    }

    if (token && user) {
      registerActiveTab(TAB_ID);
    }

    const channel = new BroadcastChannel(AUTH_CHANNEL_NAME);
    let fallbackTimer: number | undefined;

    channel.onmessage = (event: MessageEvent) => {
      const msg = event.data;
      if (!msg || msg.senderId === TAB_ID) return;

      if (msg.type === 'REQUEST_SESSION') {
        const liveToken = authStorage.getToken();
        const liveUser = authStorage.getUser();
        if (liveToken && liveUser) {
          channel.postMessage({
            type: 'SESSION_RESPONSE',
            senderId: TAB_ID,
            targetId: msg.senderId,
            token: liveToken,
            user: liveUser,
            isOfflineSession: sessionStorage.getItem(OFFLINE_SESSION_FLAG) === 'true'
          });
        }
      } else if (msg.type === 'SESSION_RESPONSE' && (!msg.targetId || msg.targetId === TAB_ID)) {
        if (!authStorage.getToken() && msg.token && msg.user) {
          const validToken = isJwtLocallyValid(msg.token) || (Boolean(msg.isOfflineSession) && !navigator.onLine);
          if (validToken) {
            const cleanUser = normalizeUser(msg.user) || msg.user;
            authStorage.saveAuth(msg.token, cleanUser, isMobilePwa());
            try {
              if (msg.isOfflineSession) {
                sessionStorage.setItem(OFFLINE_SESSION_FLAG, 'true');
              } else {
                sessionStorage.removeItem(OFFLINE_SESSION_FLAG);
              }
            } catch {
              // ignore
            }
            registerActiveTab(TAB_ID);
            setToken(msg.token);
            setUser(cleanUser);
            setIsOfflineSession(Boolean(msg.isOfflineSession));
            setLoading(false);
            setIsWaitingCrossTab(false);
            if (fallbackTimer !== undefined) window.clearTimeout(fallbackTimer);
          }
        }
      } else if (msg.type === 'LOGOUT') {
        clearLocalSession();
      }
    };

    if (isWaitingCrossTab) {
      if (authStorage.getToken()) {
        setIsWaitingCrossTab(false);
      } else {
        channel.postMessage({ type: 'REQUEST_SESSION', senderId: TAB_ID });
        fallbackTimer = window.setTimeout(() => {
          if (!authStorage.getToken()) {
            writeActiveTabs({});
          }
          setIsWaitingCrossTab(false);
        }, 200);
      }
    }

    return () => {
      if (fallbackTimer !== undefined) window.clearTimeout(fallbackTimer);
      channel.close();
    };
  }, [token, user, isWaitingCrossTab, clearLocalSession]);

  // Per-user inactivity auto-logout timer (configured in User Details)
  useEffect(() => {
    const mins = typeof user?.autoLogoutMinutes === 'number' ? user.autoLogoutMinutes : 0;
    if (!token || !user || mins <= 0) return;

    const timeoutMs = mins * 60 * 1000;
    let lastActivityAt = Date.now();
    let loggedOut = false;

    const touchActivity = () => {
      const now = Date.now();
      if (now - lastActivityAt > 5000) {
        lastActivityAt = now;
      }
    };

    const checkIdle = () => {
      if (loggedOut) return;
      if (Date.now() - lastActivityAt >= timeoutMs) {
        loggedOut = true;
        logout('AUTO_LOGOUT');
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkIdle();
      }
    };

    window.addEventListener('pointerdown', touchActivity, { passive: true });
    window.addEventListener('keydown', touchActivity, { passive: true });
    window.addEventListener('touchstart', touchActivity, { passive: true });
    window.addEventListener('scroll', touchActivity, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);
    const intervalId = window.setInterval(checkIdle, 15 * 1000);

    return () => {
      window.removeEventListener('pointerdown', touchActivity);
      window.removeEventListener('keydown', touchActivity);
      window.removeEventListener('touchstart', touchActivity);
      window.removeEventListener('scroll', touchActivity);
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(intervalId);
    };
  }, [token, user, logout]);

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
    registerActiveTab(TAB_ID);
    setToken(newToken);
    setUser(cleanUser);
    setIsOfflineSession(offlineUnlock);
    setIsWaitingCrossTab(false);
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
    if (!offlineUnlock) {
      void syncPushSubscriptionIfGranted();
    }
  };

  const isAdmin = user?.role === 'MAIN_ADMIN';
  const isBranchAdmin = user?.role === 'BRANCH_ADMIN';
  const isManager = user?.role === 'BRANCH_MANAGER';
  const isStaff = user?.role === 'COLLECTION_STAFF';

  const effectiveLoading = Boolean(isWaitingCrossTab || (token && isOnline && loading));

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
