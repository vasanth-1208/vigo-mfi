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

export function startBackgroundGpsWatcher(): () => void {
  if (typeof navigator === 'undefined' || !navigator.geolocation) return () => {};
  const watchId = navigator.geolocation.watchPosition(
    (pos) => {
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
    () => {
      // Background watcher errors are handled explicitly during active collection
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
  timeoutMs = 7000,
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

/**
 * Strict GPS capture for COLLECTION_STAFF receipts:
 * - Always queries live OS geolocation first so turning OFF Location (code 2) or denying permission (code 1) blocks immediately.
 * - Stage 1 (0-7s): high-accuracy GNSS lock (allows <=5s fresh OS fix from background watchPosition for instant repeat clicks)
 * - Parallel indoor assist (at 1.8s if Stage 1 still pending, 5.2s timeout -> 7.0s ceiling):
 *   fast Wi-Fi/cell A-GPS lock without blocking or exceeding 7s
 * - code 3 (TIMEOUT, weak indoor signal while Location ON) -> prompts user to confirm reusing last permanently saved device GPS fix
 */
export async function captureStrictCollectionLocation(): Promise<{ location?: CapturedLocation; error?: string }> {
  try {
    const loc = await new Promise<CapturedLocation>((resolve, reject) => {
      let settled = false;
      let primaryFinished = false;
      let assistStarted = false;
      let assistFinished = true;
      let lastTimeoutErr: any = null;

      const finishResolve = (captured: CapturedLocation) => {
        if (settled) return;
        settled = true;
        clearTimeout(assistTimer);
        resolve(captured);
      };

      const finishReject = (err: any) => {
        if (settled) return;
        settled = true;
        clearTimeout(assistTimer);
        reject(err);
      };

      const assistTimer = setTimeout(() => {
        if (settled) return;
        assistStarted = true;
        assistFinished = false;
        captureCurrentGps(5200, { enableHighAccuracy: false, maximumAge: 10000 })
          .then(finishResolve)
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
      }, 1800);

      captureCurrentGps(7000, { enableHighAccuracy: true, maximumAge: 5000 })
        .then(finishResolve)
        .catch((primaryErr: any) => {
          primaryFinished = true;
          const code = Number(primaryErr?.code || 0);
          if (code !== 3) {
            finishReject(primaryErr);
            return;
          }
          lastTimeoutErr = primaryErr;
          if (!assistStarted || assistFinished) {
            finishReject(primaryErr);
          }
        });
    });

    return { location: loc };
  } catch (err: any) {
    const code = Number(err?.code || 0);
    if (code === 1) {
      return {
        error: 'Location permission is denied in browser. Please allow Location access and retry.'
      };
    }
    if (code === 2) {
      return {
        error: 'Device GPS / Location is turned OFF or unavailable. Please turn ON Location and try again.'
      };
    }
    if (code === 3) {
      const cached = getLastKnownGps();
      if (!cached) {
        return {
          error: 'Weak GPS signal and no previous location is saved on this device yet. Please step outside / retry.'
        };
      }
      const savedWhen = new Date(cached.capturedAt).toLocaleString('en-IN', {
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit'
      });
      const ok = window.confirm(
        `Weak GPS signal right now (location lock timed out).\n\nLast saved device location:\n${cached.lat.toFixed(6)}, ${cached.lng.toFixed(6)} (captured ${savedWhen})\n\nUpdate receipt with this last saved location?`
      );
      if (!ok) {
        return { error: 'Cancelled: waiting for stronger GPS signal before marking paid.' };
      }
      return {
        location: {
          ...cached,
          isCachedFallback: true
        }
      };
    }
    return {
      error: err?.message || 'Unable to capture GPS location. Please enable Location and retry.'
    };
  }
}
