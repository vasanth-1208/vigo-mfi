import { User } from '../types';

/**
 * Detects strictly whether the application is running as an installed PWA
 * (Progressive Web App in standalone / installed window mode).
 *
 * NOTE: Mobile web browsers (Chrome/Safari tab on a phone) return FALSE.
 * Desktop web browsers (Chrome/Edge/Firefox tab on PC) return FALSE.
 * ONLY installed PWAs running in standalone mode return TRUE.
 */
export function isPwa(): boolean {
  if (typeof window === 'undefined') return false;

  const isStandaloneDisplay =
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: fullscreen)').matches ||
    window.matchMedia('(display-mode: minimal-ui)').matches;

  // iOS Safari Home Screen standalone mode
  const isIosStandalone = (window.navigator as any).standalone === true;

  // Android TWA / APK wrapper
  const isAndroidApp = typeof document !== 'undefined' && document.referrer.startsWith('android-app://');

  return Boolean(isStandaloneDisplay || isIosStandalone || isAndroidApp);
}

/**
 * Detects whether the client is a mobile/tablet device (Android/iOS/iPadOS)
 * rather than a Windows/macOS/Linux/ChromeOS laptop or desktop.
 */
export function isMobileDevice(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;

  const uaData = (navigator as any).userAgentData;
  if (uaData && typeof uaData.mobile === 'boolean') {
    if (uaData.mobile) return true;
    const platform = String(uaData.platform || '');
    if (/^(Android|iOS)$/i.test(platform)) return true;
    if (/^(Windows|macOS|Linux|Chrome OS)$/i.test(platform)) return false;
  }

  if ((window.navigator as any).standalone === true) return true;
  if (typeof document !== 'undefined' && document.referrer.startsWith('android-app://')) return true;

  const ua = navigator.userAgent || '';
  if (/(Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini)/i.test(ua)) {
    return true;
  }

  // iPadOS 13+ Safari / PWA in desktop UA mode reports MacIntel with multi-touch
  if (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) {
    return true;
  }

  return false;
}

/**
 * Extended persistent PWA mode is restricted strictly to Mobile/Tablet PWAs.
 * Laptop/Desktop PWAs return false and follow standard Desktop/Browser 6h sessions.
 */
export function isMobilePwa(): boolean {
  return isPwa() && isMobileDevice();
}

export const authStorage = {
  /**
   * Retrieves the current auth token.
   * Desktop/Laptop sessions use sessionStorage only (auto-logout on tab/window close);
   * Mobile PWA persists across closes via localStorage.
   */
  getToken(): string | null {
    try {
      if (!isMobilePwa()) {
        localStorage.removeItem('vigo_token');
        return sessionStorage.getItem('vigo_token');
      }
      return sessionStorage.getItem('vigo_token') || localStorage.getItem('vigo_token');
    } catch {
      return null;
    }
  },

  /**
   * Retrieves the cached user object matching the active storage scope.
   */
  getUser(): User | null {
    try {
      if (!isMobilePwa()) {
        localStorage.removeItem('vigo_user');
        const raw = sessionStorage.getItem('vigo_user');
        return raw ? JSON.parse(raw) : null;
      }
      const raw = sessionStorage.getItem('vigo_user') || localStorage.getItem('vigo_user');
      if (!raw) return null;
      return JSON.parse(raw);
    } catch {
      return null;
    }
  },

  /**
   * Persists auth credentials:
   * - Mobile PWA (`isPwaClient === true`): sessionStorage + localStorage (5-day persistent login)
   * - Desktop PWA / Web Browser: sessionStorage only (6h max and clears immediately on tab/window close)
   */
  saveAuth(token: string, user: User, isPwaClient?: boolean) {
    const userStr = JSON.stringify(user);
    const shouldPersist = typeof isPwaClient === 'boolean' ? isPwaClient : isMobilePwa();
    try {
      sessionStorage.setItem('vigo_token', token);
      sessionStorage.setItem('vigo_user', userStr);
      if (shouldPersist) {
        localStorage.setItem('vigo_token', token);
        localStorage.setItem('vigo_user', userStr);
      } else {
        localStorage.removeItem('vigo_token');
        localStorage.removeItem('vigo_user');
      }
    } catch (e) {
      console.warn('Unable to persist auth state to browser storage', e);
    }
  },

  /**
   * Updates cached user profile in active storage.
   */
  updateUser(user: User) {
    const userStr = JSON.stringify(user);
    try {
      sessionStorage.setItem('vigo_user', userStr);
      if (isMobilePwa()) {
        localStorage.setItem('vigo_user', userStr);
      } else {
        localStorage.removeItem('vigo_user');
      }
    } catch (e) {
      console.warn('Unable to update user in storage', e);
    }
  },

  /**
   * Completely purges auth credentials from all storage engines on logout.
   */
  clearAuth() {
    try {
      sessionStorage.removeItem('vigo_token');
      sessionStorage.removeItem('vigo_user');
      localStorage.removeItem('vigo_token');
      localStorage.removeItem('vigo_user');
    } catch (e) {
      console.warn('Unable to clear auth storage', e);
    }
  }
};
