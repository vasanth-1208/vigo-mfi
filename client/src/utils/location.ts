export interface CapturedLocation {
  lat: number;
  lng: number;
  accuracy?: number;
  capturedAt: string;
  isCachedFallback?: boolean;
}

const LAST_GPS_STORAGE_KEY = 'mfi_last_gps_location';

export function isValidLatLng(lat: unknown, lng: unknown): boolean {
  if (lat === null || lat === undefined || lat === '' || typeof lat === 'boolean') return false;
  if (lng === null || lng === undefined || lng === '' || typeof lng === 'boolean') return false;
  const nLat = typeof lat === 'number' ? lat : Number(lat);
  const nLng = typeof lng === 'number' ? lng : Number(lng);
  if (!Number.isFinite(nLat) || !Number.isFinite(nLng)) return false;
  if (nLat < -90 || nLat > 90 || nLng < -180 || nLng > 180) return false;
  if (Math.abs(nLat) < 0.0001 && Math.abs(nLng) < 0.0001) return false;
  return true;
}

/**
 * Parses typed coordinates ("10.65891, 77.00874" or "10.65891 77.00874") or Google Maps URLs.
 */
export function parseLocationInput(raw: string): { lat: number; lng: number } | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;

  const urlMatch =
    trimmed.match(/[?&](?:q|ll|query)=(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/i) ||
    trimmed.match(/@(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/);
  if (urlMatch) {
    const lat = Number(urlMatch[1]);
    const lng = Number(urlMatch[2]);
    return isValidLatLng(lat, lng) ? { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) } : null;
  }

  const pairMatch = trimmed.match(/^(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)$/);
  if (pairMatch) {
    const lat = Number(pairMatch[1]);
    const lng = Number(pairMatch[2]);
    return isValidLatLng(lat, lng) ? { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) } : null;
  }

  return null;
}

export function formatLocationText(loc?: { lat?: number | null; lng?: number | null } | null): string {
  if (!loc || loc.lat === undefined || loc.lat === null || loc.lng === undefined || loc.lng === null) return '';
  if (!isValidLatLng(loc.lat, loc.lng)) return '';
  return `${Number(loc.lat).toFixed(6)}, ${Number(loc.lng).toFixed(6)}`;
}

export function buildGoogleMapsUrl(loc?: { lat?: number | null; lng?: number | null } | null): string {
  if (!loc || loc.lat === undefined || loc.lat === null || loc.lng === undefined || loc.lng === null) return '';
  if (!isValidLatLng(loc.lat, loc.lng)) return '';
  return `https://www.google.com/maps?q=${Number(loc.lat)},${Number(loc.lng)}`;
}

export function getLastKnownGps(): CapturedLocation | null {
  try {
    const raw = localStorage.getItem(LAST_GPS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!isValidLatLng(parsed?.lat, parsed?.lng)) return null;
    return {
      lat: Number(parsed.lat),
      lng: Number(parsed.lng),
      accuracy: typeof parsed.accuracy === 'number' ? parsed.accuracy : undefined,
      capturedAt: String(parsed.capturedAt || new Date().toISOString())
    };
  } catch {
    return null;
  }
}

/**
 * Returns live GPS coordinates ONLY when active OS GPS is verified `'ready'` on this session
 * and the reading was genuinely captured within `maxAgeMs` (default 2 minutes).
 * Prevents turned-off or cached localStorage coordinates from reporting as "live".
 */
export function getFreshLiveGps(maxAgeMs = 2 * 60 * 1000): CapturedLocation | null {
  if (currentGpsStatus !== 'ready') return null;
  const cached = getLastKnownGps();
  if (!cached || !cached.capturedAt) return null;
  const ts = new Date(cached.capturedAt).getTime();
  if (!Number.isFinite(ts) || ts <= 0 || Date.now() - ts > maxAgeMs) return null;
  return cached;
}

export function saveLastKnownGps(loc: CapturedLocation): void {
  try {
    if (!isValidLatLng(loc.lat, loc.lng)) return;
    localStorage.setItem(
      LAST_GPS_STORAGE_KEY,
      JSON.stringify({
        lat: Number(loc.lat.toFixed(6)),
        lng: Number(loc.lng.toFixed(6)),
        accuracy: typeof loc.accuracy === 'number' ? Math.round(loc.accuracy) : undefined,
        capturedAt: loc.capturedAt || new Date().toISOString()
      })
    );
  } catch {
    // Ignore storage quota errors
  }
}

export type GpsDeviceStatus = 'unknown' | 'ready' | 'prompt' | 'denied' | 'off';

let currentGpsStatus: GpsDeviceStatus = 'unknown';
const gpsStatusListeners = new Set<(status: GpsDeviceStatus) => void>();

export function getGpsStatus(): GpsDeviceStatus {
  return currentGpsStatus;
}

export function setGpsStatus(next: GpsDeviceStatus): void {
  if (currentGpsStatus === next) return;
  currentGpsStatus = next;
  gpsStatusListeners.forEach((fn) => {
    try {
      fn(next);
    } catch {
      // Ignore subscriber errors
    }
  });
}

export function subscribeGpsStatus(listener: (status: GpsDeviceStatus) => void): () => void {
  gpsStatusListeners.add(listener);
  listener(currentGpsStatus);
  return () => {
    gpsStatusListeners.delete(listener);
  };
}

export function startBackgroundGpsWatcher(): () => void {
  if (typeof navigator === 'undefined' || !navigator.geolocation) return () => {};
  const watchId = navigator.geolocation.watchPosition(
    (pos) => {
      setGpsStatus('ready');
      const lat = Number(pos.coords.latitude.toFixed(6));
      const lng = Number(pos.coords.longitude.toFixed(6));
      if (isValidLatLng(lat, lng)) {
        saveLastKnownGps({
          lat,
          lng,
          accuracy: typeof pos.coords.accuracy === 'number' ? Math.round(pos.coords.accuracy) : undefined,
          capturedAt: new Date().toISOString(),
          isCachedFallback: false
        });
      }
    },
    (err) => {
      const code = Number(err?.code || 0);
      if (code === 1) setGpsStatus('denied');
      else if (code === 2) setGpsStatus('off');
    },
    { enableHighAccuracy: true, maximumAge: 15000, timeout: 10000 }
  );
  return () => {
    try {
      navigator.geolocation.clearWatch(watchId);
    } catch {
      // Ignore cleanup error
    }
  };
}

export function captureCurrentGps(
  timeoutMs = 5000,
  opts?: { enableHighAccuracy?: boolean; maximumAge?: number }
): Promise<CapturedLocation> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject({ code: 2, message: 'Geolocation is not supported by this browser.' });
      return;
    }
    const enableHighAccuracy = opts?.enableHighAccuracy ?? true;
    const maximumAge = opts?.maximumAge ?? 0;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = Number(pos.coords.latitude.toFixed(6));
        const lng = Number(pos.coords.longitude.toFixed(6));
        if (!isValidLatLng(lat, lng)) {
          reject({ code: 2, message: 'Received invalid GPS coordinates.' });
          return;
        }
        const captured: CapturedLocation = {
          lat,
          lng,
          accuracy: typeof pos.coords.accuracy === 'number' ? Math.round(pos.coords.accuracy) : undefined,
          capturedAt: new Date().toISOString(),
          isCachedFallback: false
        };
        saveLastKnownGps(captured);
        resolve(captured);
      },
      (err) => {
        reject({ code: err.code, message: err.message });
      },
      { enableHighAccuracy, timeout: timeoutMs, maximumAge }
    );
  });
}

export type GpsUiPromptPayload =
  | {
      kind: 'login-consent';
    }
  | {
      kind: 'cached-fallback';
      cached: CapturedLocation;
      savedWhen: string;
      savedAgeText?: string;
      isStaleOver30m?: boolean;
    }
  | {
      kind: 'error';
      title: string;
      message: string;
      code?: number;
    }
  | {
      kind: 'open-maps';
      customerName: string;
      location: { lat: number; lng: number };
      mapsUrl: string;
    };

let gpsUiPromptHandler: ((req: GpsUiPromptPayload) => Promise<boolean>) | null = null;
let gpsAcquiringHandler: ((acquiring: boolean) => void) | null = null;
const pendingGpsHandlerCallbacks: Array<() => void> = [];

export function setGpsUiPromptHandler(handler: ((req: GpsUiPromptPayload) => Promise<boolean>) | null): void {
  gpsUiPromptHandler = handler;
  if (handler && pendingGpsHandlerCallbacks.length > 0) {
    const callbacks = pendingGpsHandlerCallbacks.splice(0);
    callbacks.forEach((cb) => {
      try {
        cb();
      } catch {
        // Ignore queued callback errors
      }
    });
  }
}

export function setGpsAcquiringHandler(handler: ((acquiring: boolean) => void) | null): void {
  gpsAcquiringHandler = handler;
}

export async function promptGpsErrorCard(info: {
  title?: string;
  message: string;
  code?: number;
}): Promise<void> {
  if (gpsUiPromptHandler) {
    await gpsUiPromptHandler({
      kind: 'error',
      title: info.title || 'GPS / Location Required',
      message: info.message,
      code: info.code
    });
    return;
  }
  if (typeof window !== 'undefined' && typeof window.alert === 'function') {
    window.alert(info.message);
  }
}

export async function promptOpenMapsCard(
  customerName: string,
  location: { lat?: number | null; lng?: number | null }
): Promise<boolean> {
  const mapsUrl = buildGoogleMapsUrl(location);
  if (!mapsUrl || !isValidLatLng(location.lat, location.lng)) return false;
  if (gpsUiPromptHandler) {
    return gpsUiPromptHandler({
      kind: 'open-maps',
      customerName: customerName || 'Customer',
      location: { lat: Number(location.lat), lng: Number(location.lng) },
      mapsUrl
    });
  }
  if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
    return window.confirm(`Did you want to open Maps for ${customerName || 'this customer'}?`);
  }
  return true;
}

export function prewarmGpsLocation(): void {
  if (typeof navigator === 'undefined' || !navigator.geolocation) return;
  try {
    // maximumAge: 0 guarantees we actually verify live device GPS / Location is ON right now
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGpsStatus('ready');
        const lat = Number(pos.coords.latitude.toFixed(6));
        const lng = Number(pos.coords.longitude.toFixed(6));
        if (isValidLatLng(lat, lng)) {
          saveLastKnownGps({
            lat,
            lng,
            accuracy: typeof pos.coords.accuracy === 'number' ? Math.round(pos.coords.accuracy) : undefined,
            capturedAt: new Date().toISOString(),
            isCachedFallback: false
          });
        }
      },
      (err) => {
        const code = Number(err?.code || 0);
        if (code === 1) setGpsStatus('denied');
        else if (code === 2) setGpsStatus('off');
      },
      { enableHighAccuracy: false, maximumAge: 0, timeout: 4000 }
    );
  } catch {
    // Ignore pre-warm errors
  }
}

let activeStaffWatcherCleanup: (() => void) | null = null;
const GPS_LOGIN_DISMISSED_KEY = 'mfi_gps_login_dismissed';

export function ensureStaffGpsWatcher(): void {
  if (activeStaffWatcherCleanup) return;
  activeStaffWatcherCleanup = startBackgroundGpsWatcher();
}

export function stopStaffGpsWatcher(): void {
  if (!activeStaffWatcherCleanup) return;
  activeStaffWatcherCleanup();
  activeStaffWatcherCleanup = null;
}

async function queryBrowserGeoPermission(): Promise<PermissionState | 'unsupported'> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) return 'denied';
  if (!navigator.permissions || typeof navigator.permissions.query !== 'function') return 'unsupported';
  try {
    const perm = await navigator.permissions.query({ name: 'geolocation' });
    return perm.state;
  } catch {
    return 'unsupported';
  }
}

let activeRefreshPromise: Promise<GpsDeviceStatus> | null = null;

/**
 * Re-checks both browser geolocation permission AND live OS Device Location status
 * (for example when returning to Collections or returning from Phone Settings).
 */
export function refreshGpsStatus(): Promise<GpsDeviceStatus> {
  if (activeRefreshPromise) return activeRefreshPromise;
  activeRefreshPromise = (async (): Promise<GpsDeviceStatus> => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGpsStatus('off');
      return 'off';
    }
    const permState = await queryBrowserGeoPermission();
    if (permState === 'denied') {
      stopStaffGpsWatcher();
      setGpsStatus('denied');
      return 'denied';
    }
    if (permState === 'prompt') {
      stopStaffGpsWatcher();
      setGpsStatus('prompt');
      return 'prompt';
    }
    if (permState === 'unsupported' && currentGpsStatus !== 'ready' && currentGpsStatus !== 'off') {
      // Do not trigger native geolocation popup silently on browsers without Permissions API (e.g. Safari)
      setGpsStatus('prompt');
      return 'prompt';
    }
    // Permission is 'granted' (or previously active on Safari): probe OS GPS live (maximumAge: 0)
    try {
      const captured = await captureCurrentGps(3500, { enableHighAccuracy: false, maximumAge: 0 });
      saveLastKnownGps(captured);
      setGpsStatus('ready');
      ensureStaffGpsWatcher();
      return 'ready';
    } catch (err: any) {
      const code = Number(err?.code || 0);
      if (code === 1) {
        stopStaffGpsWatcher();
        setGpsStatus('denied');
        return 'denied';
      }
      if (code === 2) {
        setGpsStatus('off');
        return 'off';
      }
      // code 3 timeout: keep watcher alive if permission granted, keep 'off' if never locked yet
      ensureStaffGpsWatcher();
      return currentGpsStatus === 'ready' ? 'ready' : 'off';
    }
  })().finally(() => {
    activeRefreshPromise = null;
  });
  return activeRefreshPromise;
}

export async function requestEnableGps(showErrorCardOnFail = true): Promise<{
  ok: boolean;
  status: GpsDeviceStatus;
  error?: string;
}> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    const msg = 'Geolocation is not supported by this browser.';
    setGpsStatus('off');
    if (showErrorCardOnFail) {
      await promptGpsErrorCard({ title: 'GPS Unsupported', message: msg, code: 2 });
    }
    return { ok: false, status: 'off', error: msg };
  }

  try {
    await runParallelRaceGps(3500, 0, 0);
    setGpsStatus('ready');
    ensureStaffGpsWatcher();
    return { ok: true, status: 'ready' };
  } catch (err: any) {
    const code = Number(err?.code || 0);
    if (code === 1) {
      const msg = 'Location permission is denied in browser. Please allow Location access and retry.';
      setGpsStatus('denied');
      if (showErrorCardOnFail) {
        await promptGpsErrorCard({ title: 'Location Permission Blocked', message: msg, code: 1 });
      }
      return { ok: false, status: 'denied', error: msg };
    }
    if (code === 2) {
      const msg = 'Device GPS / Location is turned OFF or unavailable. Please turn ON phone Location and try again.';
      setGpsStatus('off');
      if (showErrorCardOnFail) {
        await promptGpsErrorCard({ title: 'Device Location / GPS is OFF', message: msg, code: 2 });
      }
      return { ok: false, status: 'off', error: msg };
    }
    // code === 3: verify real permission state and don't falsely mark 'ready' before any fix is acquired
    const permState = await queryBrowserGeoPermission();
    if (permState === 'denied') {
      setGpsStatus('denied');
      return { ok: false, status: 'denied', error: 'Location permission is blocked in browser.' };
    }
    if (permState === 'prompt') {
      setGpsStatus('prompt');
      return { ok: false, status: 'prompt', error: 'Please allow Location permission in browser.' };
    }
    ensureStaffGpsWatcher();
    const nextStatus: GpsDeviceStatus = currentGpsStatus === 'ready' ? 'ready' : 'off';
    setGpsStatus(nextStatus);
    const msg =
      'Unable to confirm a live GPS fix yet (device Location may be OFF or indoor signal is very weak). Please ensure phone Location is ON.';
    if (showErrorCardOnFail) {
      await promptGpsErrorCard({ title: 'Live GPS Signal Not Confirmed', message: msg, code: 3 });
    }
    return { ok: false, status: nextStatus, error: msg };
  }
}

export function initStaffGpsOnLogin(): () => void {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    setGpsStatus('off');
    return () => {};
  }

  let cancelled = false;
  let permStatusObj: PermissionStatus | null = null;
  let handlePermChange: (() => void) | null = null;
  let lastFocusCheckAt = 0;

  const promptConsentIfNotDismissed = async () => {
    if (cancelled) return;
    try {
      if (sessionStorage.getItem(GPS_LOGIN_DISMISSED_KEY) === '1') return;
    } catch {
      // Ignore storage errors
    }
    if (!gpsUiPromptHandler) {
      // Wait for <GpsPromptHost /> to mount instead of dropping the login UI prompt
      pendingGpsHandlerCallbacks.push(() => {
        if (!cancelled) void promptConsentIfNotDismissed();
      });
      return;
    }
    const accepted = await gpsUiPromptHandler({ kind: 'login-consent' });
    if (cancelled) return;
    if (accepted) {
      await requestEnableGps(true);
    } else {
      try {
        sessionStorage.setItem(GPS_LOGIN_DISMISSED_KEY, '1');
      } catch {
        // Ignore storage errors
      }
    }
  };

  const evaluateState = (state: PermissionState | 'unsupported') => {
    if (cancelled) return;
    if (state === 'granted') {
      // Do not blindly assume OS GPS is ON — probe live with maximumAge: 0 and start watcher
      ensureStaffGpsWatcher();
      prewarmGpsLocation();
      return;
    }
    if (state === 'denied') {
      stopStaffGpsWatcher();
      setGpsStatus('denied');
      return;
    }
    // 'prompt' or 'unsupported': show optional UI card once per session without forcing native popup
    setGpsStatus('prompt');
    void promptConsentIfNotDismissed();
  };

  if (navigator.permissions && typeof navigator.permissions.query === 'function') {
    navigator.permissions
      .query({ name: 'geolocation' })
      .then((perm) => {
        if (cancelled) return;
        permStatusObj = perm;
        handlePermChange = () => evaluateState(perm.state);
        perm.addEventListener?.('change', handlePermChange);
        evaluateState(perm.state);
      })
      .catch(() => {
        evaluateState('unsupported');
      });
  } else {
    evaluateState('unsupported');
  }

  // Re-check live OS Location status whenever staff returns from Phone Settings or switches back to app
  const handleAppReturn = () => {
    if (cancelled) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    const now = Date.now();
    if (now - lastFocusCheckAt < 2000) return;
    lastFocusCheckAt = now;
    void refreshGpsStatus();
  };

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('focus', handleAppReturn);
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', handleAppReturn);
  }

  return () => {
    cancelled = true;
    if (permStatusObj && handlePermChange) {
      permStatusObj.removeEventListener?.('change', handlePermChange);
    }
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('focus', handleAppReturn);
    }
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', handleAppReturn);
    }
    stopStaffGpsWatcher();
  };
}

function runParallelRaceGps(timeoutMs: number, primaryMaxAge: number, assistMaxAge: number): Promise<CapturedLocation> {
  return new Promise<CapturedLocation>((resolve, reject) => {
    let settled = false;
    let primaryFinished = false;
    let assistFinished = false;
    let bufferedAssistResult: CapturedLocation | null = null;
    let assistGraceTimer: ReturnType<typeof setTimeout> | null = null;
    let lastTimeoutErr: any = null;

    const cleanup = () => {
      if (assistGraceTimer !== null) {
        clearTimeout(assistGraceTimer);
        assistGraceTimer = null;
      }
    };

    const finishResolve = (captured: CapturedLocation) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(captured);
    };

    const finishReject = (err: any) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    // High-accuracy GNSS / fused location
    captureCurrentGps(timeoutMs, { enableHighAccuracy: true, maximumAge: primaryMaxAge })
      .then(finishResolve)
      .catch((primaryErr: any) => {
        primaryFinished = true;
        const code = Number(primaryErr?.code || 0);
        if (code !== 3) {
          finishReject(primaryErr);
          return;
        }
        if (bufferedAssistResult) {
          finishResolve(bufferedAssistResult);
          return;
        }
        lastTimeoutErr = primaryErr;
        if (assistFinished) {
          finishReject(primaryErr);
        }
      });

    // Immediate parallel Wi-Fi/Cell A-GPS assist: holds 250ms so outdoor GNSS wins if fast,
    // otherwise unlocks indoor/urban fix in ~250ms instead of stalling 1.8s+
    const assistTimeout = Math.min(timeoutMs, 3500);
    captureCurrentGps(assistTimeout, { enableHighAccuracy: false, maximumAge: assistMaxAge })
      .then((assistLoc) => {
        assistFinished = true;
        if (settled) return;
        if (primaryFinished) {
          finishResolve(assistLoc);
          return;
        }
        bufferedAssistResult = assistLoc;
        assistGraceTimer = setTimeout(() => {
          if (!settled && bufferedAssistResult) {
            finishResolve(bufferedAssistResult);
          }
        }, 250);
      })
      .catch((assistErr: any) => {
        assistFinished = true;
        const code = Number(assistErr?.code || 0);
        if (code === 1 || code === 2) {
          finishReject(assistErr);
          return;
        }
        if (primaryFinished) {
          finishReject(lastTimeoutErr || assistErr);
        }
      });
  });
}

/**
 * Fast GPS lock for forms & customer location pickers (CustomerLocationModal, Loans, Enquiries):
 * - Parallel GNSS + A-GPS race (~10ms-250ms when warm or Wi-Fi/cell assisted)
 */
export function captureFastGps(timeoutMs = 3500): Promise<CapturedLocation> {
  return runParallelRaceGps(timeoutMs, 10000, 15000);
}

/**
 * Strict GPS capture for receipts:
 * - Always queries live OS geolocation with maximumAge=0 so turning OFF Location (code 2) or denying permission (code 1) blocks immediately even 1 second later.
 * - Parallel live high-accuracy GNSS (3.5s ceiling) + live A-GPS assist (250ms GNSS preference window)
 * - code 3 (TIMEOUT, weak indoor signal while Location ON) -> auto-uses <200m saved fix silently or prompts via React UI card otherwise
 */
function formatSavedGpsAge(capturedAt?: string): { ageText: string; isOver30m: boolean } {
  const ts = capturedAt ? new Date(capturedAt).getTime() : NaN;
  if (!Number.isFinite(ts)) return { ageText: 'Saved earlier', isOver30m: false };
  const diffMins = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (diffMins < 1) return { ageText: 'Just now (<1m)', isOver30m: false };
  if (diffMins < 60) return { ageText: `${diffMins} min${diffMins === 1 ? '' : 's'} ago`, isOver30m: diffMins > 30 };
  const diffHrs = Math.floor(diffMins / 60);
  const remMins = diffMins % 60;
  return {
    ageText: remMins > 0 ? `${diffHrs}h ${remMins}m ago` : `${diffHrs} hr${diffHrs === 1 ? '' : 's'} ago`,
    isOver30m: true
  };
}

export async function captureStrictCollectionLocation(): Promise<{
  location?: CapturedLocation;
  error?: string;
  errorCode?: number;
  cancelledByUser?: boolean;
}> {
  const priorStatus = getGpsStatus();
  let acquiringTimer: ReturnType<typeof setTimeout> | null = null;
  let acquiringShown = false;

  if (gpsAcquiringHandler) {
    acquiringTimer = setTimeout(() => {
      acquiringShown = true;
      gpsAcquiringHandler?.(true);
    }, 280);
  }

  try {
    const loc = await runParallelRaceGps(3500, 0, 0);
    setGpsStatus('ready');
    return { location: loc };
  } catch (err: any) {
    const code = Number(err?.code || 0);
    if (code === 1) {
      setGpsStatus('denied');
      return {
        errorCode: 1,
        error: 'Location permission is denied in browser. Please allow Location access and retry.'
      };
    }
    if (code === 2) {
      setGpsStatus('off');
      return {
        errorCode: 2,
        error: 'Device GPS / Location is turned OFF or unavailable. Please turn ON Location and try again.'
      };
    }
    if (code === 3) {
      // If background watcher or focus probe already detected Phone Location OFF (code 2),
      // block immediately instead of letting staff use the last-saved location fallback.
      if (priorStatus === 'off' || getGpsStatus() === 'off') {
        setGpsStatus('off');
        return {
          errorCode: 2,
          error: 'Device GPS / Location is turned OFF. Please turn ON phone Location and try again.'
        };
      }
      const permState = await queryBrowserGeoPermission();
      if (permState === 'denied') {
        setGpsStatus('denied');
        return {
          errorCode: 1,
          error: 'Location permission is blocked in browser. Please allow Location access and retry.'
        };
      }
      if (permState === 'prompt') {
        setGpsStatus('prompt');
        return {
          errorCode: 1,
          error: 'Location permission is not enabled yet. Please allow Location access in your browser and try again.'
        };
      }

      const cached = getLastKnownGps();
      if (!cached) {
        return {
          errorCode: 3,
          error: 'Weak GPS signal and no previous location is saved on this device yet. Please step outside / retry.'
        };
      }

      // When Location is ON (not off/denied/prompt) and last saved accuracy is tighter than ±200m,
      // directly reuse the saved location without interrupting with a Yes/No prompt.
      if (typeof cached.accuracy === 'number' && cached.accuracy < 200) {
        return {
          location: {
            ...cached,
            isCachedFallback: true
          }
        };
      }

      const savedWhen = new Date(cached.capturedAt).toLocaleString('en-IN', {
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit'
      });
      const { ageText: savedAgeText, isOver30m: isStaleOver30m } = formatSavedGpsAge(cached.capturedAt);

      if (acquiringTimer) {
        clearTimeout(acquiringTimer);
        acquiringTimer = null;
      }
      if (acquiringShown) {
        acquiringShown = false;
        gpsAcquiringHandler?.(false);
      }

      const ok = gpsUiPromptHandler
        ? await gpsUiPromptHandler({
            kind: 'cached-fallback',
            cached,
            savedWhen,
            savedAgeText,
            isStaleOver30m
          })
        : window.confirm(
            `Weak GPS signal right now (location lock timed out).\n\nLast saved device location:\n${cached.lat.toFixed(6)}, ${cached.lng.toFixed(6)} (captured ${savedWhen})\n\nEnsure Phone Location is ON — GPS OFF receipts are audited.\nUpdate receipt with this last saved location?`
          );

      if (!ok) {
        return {
          errorCode: 3,
          cancelledByUser: true,
          error: 'Cancelled: waiting for stronger GPS signal before marking paid.'
        };
      }
      return {
        location: {
          ...cached,
          isCachedFallback: true
        }
      };
    }
    return {
      errorCode: code || undefined,
      error: err?.message || 'Unable to capture GPS location. Please enable Location and retry.'
    };
  } finally {
    if (acquiringTimer) {
      clearTimeout(acquiringTimer);
    }
    if (acquiringShown) {
      gpsAcquiringHandler?.(false);
    }
  }
}
