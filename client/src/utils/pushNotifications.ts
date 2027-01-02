import { api } from '../services/api';
import { isMobilePwa } from './authStorage';

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function isWebPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export async function getActivePushEndpoint(): Promise<string> {
  if (!isWebPushSupported()) return '';
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    return sub?.endpoint || '';
  } catch {
    return '';
  }
}

export async function syncPushSubscriptionIfGranted(): Promise<boolean> {
  if (!isWebPushSupported() || (typeof navigator !== 'undefined' && !navigator.onLine)) return false;
  if (Notification.permission !== 'granted') return false;
  try {
    const keyRes = await api.getPushVapidKey();
    const pubKey = String(keyRes?.publicKey || '').trim();
    if (!keyRes?.enabled || !pubKey) return false;

    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(pubKey) as BufferSource
      });
    }
    const jsonSub = sub.toJSON();
    if (!jsonSub.endpoint || !jsonSub.keys?.p256dh || !jsonSub.keys?.auth) return false;
    await api.subscribePush({
      endpoint: jsonSub.endpoint,
      keys: {
        p256dh: jsonSub.keys.p256dh,
        auth: jsonSub.keys.auth
      },
      clientType: isMobilePwa() ? 'PWA' : 'BROWSER'
    });
    return true;
  } catch {
    return false;
  }
}

export async function enableWebPushAlerts(): Promise<{ ok: boolean; reason?: string }> {
  if (!isWebPushSupported()) {
    return {
      ok: false,
      reason: 'Push notifications require Chrome/Edge, Android PWA, or iOS 16.4+ installed to Home Screen.'
    };
  }
  const keyRes = await api.getPushVapidKey().catch(() => null);
  if (!keyRes?.enabled || !keyRes?.publicKey) {
    return {
      ok: false,
      reason: 'Server Web Push keys (VAPID) are not configured yet.'
    };
  }

  let perm = Notification.permission;
  if (perm === 'default') {
    perm = await Notification.requestPermission();
  }
  if (perm !== 'granted') {
    return {
      ok: false,
      reason:
        perm === 'denied'
          ? 'Browser notifications are blocked for this site. Please allow notifications in browser/site settings.'
          : 'Notification permission was dismissed.'
    };
  }

  const ok = await syncPushSubscriptionIfGranted();
  return ok
    ? { ok: true }
    : { ok: false, reason: 'Could not register this device for push alerts. Please check network connection.' };
}

export async function disableWebPushAlerts(): Promise<void> {
  if (!isWebPushSupported()) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    const ep = sub?.endpoint || '';
    if (ep && navigator.onLine) {
      await api.unsubscribePush({ endpoint: ep }).catch(() => {});
    }
    if (sub) {
      await sub.unsubscribe().catch(() => {});
    }
  } catch {
    // ignore cleanup failures
  }
}
