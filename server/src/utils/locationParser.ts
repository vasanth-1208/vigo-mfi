export interface ParsedGeoLocation {
  lat: number;
  lng: number;
  accuracy?: number;
  capturedAt?: Date;
  isCachedFallback?: boolean;
}

export function isValidCoordinates(lat: unknown, lng: unknown): boolean {
  if (lat === null || lat === undefined || lat === '' || typeof lat === 'boolean') return false;
  if (lng === null || lng === undefined || lng === '' || typeof lng === 'boolean') return false;
  const nLat = typeof lat === 'number' ? lat : Number(lat);
  const nLng = typeof lng === 'number' ? lng : Number(lng);
  if (!Number.isFinite(nLat) || !Number.isFinite(nLng)) return false;
  if (nLat < -90 || nLat > 90 || nLng < -180 || nLng > 180) return false;
  if (Math.abs(nLat) < 0.0001 && Math.abs(nLng) < 0.0001) return false;
  return true;
}

export function parseGeoLocation(input: unknown): ParsedGeoLocation | null | 'INVALID' | undefined {
  if (input === undefined) return undefined;
  if (input === null || input === '') return null;

  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return null;
    const urlMatch =
      trimmed.match(/[?&](?:q|ll|query)=(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/i) ||
      trimmed.match(/@(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/);
    if (urlMatch) {
      const lat = Number(urlMatch[1]);
      const lng = Number(urlMatch[2]);
      return isValidCoordinates(lat, lng)
        ? { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) }
        : 'INVALID';
    }
    const pairMatch = trimmed.match(/^(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)$/);
    if (pairMatch) {
      const lat = Number(pairMatch[1]);
      const lng = Number(pairMatch[2]);
      return isValidCoordinates(lat, lng)
        ? { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) }
        : 'INVALID';
    }
    return 'INVALID';
  }

  if (typeof input === 'object') {
    const raw = input as Record<string, unknown>;
    if ((raw.lat === undefined || raw.lat === null || raw.lat === '') && (raw.lng === undefined || raw.lng === null || raw.lng === '')) {
      return null;
    }
    if (!isValidCoordinates(raw.lat, raw.lng)) return 'INVALID';
    const lat = Number(raw.lat);
    const lng = Number(raw.lng);
    const out: ParsedGeoLocation = {
      lat: Number(lat.toFixed(6)),
      lng: Number(lng.toFixed(6))
    };
    if (raw.accuracy !== undefined && raw.accuracy !== null && Number.isFinite(Number(raw.accuracy))) {
      out.accuracy = Math.max(0, Math.round(Number(raw.accuracy)));
    }
    if (raw.capturedAt) {
      const d = new Date(String(raw.capturedAt));
      if (!isNaN(d.getTime())) out.capturedAt = d;
    }
    if (raw.isCachedFallback !== undefined) {
      out.isCachedFallback = Boolean(raw.isCachedFallback);
    }
    return out;
  }

  return 'INVALID';
}
