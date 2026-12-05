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

export const authStorage = {
  /**
   * Retrieves the current auth token from localStorage or sessionStorage.
   * Ensures auth persistence across multiple browser tabs (target="_blank" redirects).
   */
  getToken(): string | null {
    try {
      return localStorage.getItem('vigo_token') || sessionStorage.getItem('vigo_token');
    } catch {
      return null;
    }
  },

  /**
   * Retrieves the cached user object from localStorage or sessionStorage.
   */
  getUser(): User | null {
    try {
      const raw = localStorage.getItem('vigo_user') || sessionStorage.getItem('vigo_user');
      if (!raw) return null;
      return JSON.parse(raw);
    } catch {
      return null;
    }
  },

  /**
   * Saves authentication session to both localStorage and sessionStorage.
   * Guarantees that opening links in new tabs keeps the user authenticated.
   */
  saveAuth(token: string, user: User, _isPwaClient?: boolean) {
    const userStr = JSON.stringify(user);
    try {
      localStorage.setItem('vigo_token', token);
      localStorage.setItem('vigo_user', userStr);
      sessionStorage.setItem('vigo_token', token);
      sessionStorage.setItem('vigo_user', userStr);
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
      localStorage.setItem('vigo_user', userStr);
      sessionStorage.setItem('vigo_user', userStr);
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
