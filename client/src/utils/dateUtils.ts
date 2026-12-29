/**
 * Formats a Date (or date-like input) in local YYYY-MM-DD calendar format
 * instead of UTC toISOString(), preventing off-by-1-day shifts between 00:00 and 05:30 IST.
 */
export function getLocalDateString(input?: Date | string | number | null): string {
  if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.trim())) {
    return input.trim();
  }
  const d = input ? new Date(input) : new Date();
  if (isNaN(d.getTime())) {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getFirstOfMonthLocalDateString(): string {
  const d = new Date();
  d.setDate(1);
  return getLocalDateString(d);
}

const IST_OFFSET_MS = 5.5 * 3600 * 1000;

export function getIstDateString(input?: Date | string | number | null): string {
  if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.trim())) {
    return input.trim();
  }
  const d = input ? new Date(input) : new Date();
  const valid = isNaN(d.getTime()) ? new Date() : d;
  return new Date(valid.getTime() + IST_OFFSET_MS).toISOString().split('T')[0];
}

const UTC_SENTINEL_HOURS = new Set([0, 12]);
const IST_SENTINEL_HOUR_PAIRS = [
  [18, 30], // 00:00:00 IST in UTC
  [6, 30]   // 12:00:00 IST in UTC
];

/**
 * Detects whether a Date carries a meaningful non-sentinel clock time (i.e. not pure
 * midnight/noon UTC or IST date-only sentinel timestamps).
 */
export function hasExplicitClockTime(
  dateVal?: Date | string | number | null,
  createdAtVal?: Date | string | number | null,
  opts?: { isSynthetic?: boolean }
): boolean {
  if (opts?.isSynthetic) return false;
  const candidate = createdAtVal ?? dateVal;
  if (!candidate) return false;
  const dt = new Date(candidate);
  if (Number.isNaN(dt.getTime())) return false;

  const h = dt.getUTCHours();
  const m = dt.getUTCMinutes();
  const s = dt.getUTCSeconds();
  if (m === 0 && s === 0 && UTC_SENTINEL_HOURS.has(h)) return false;
  if (s === 0 && IST_SENTINEL_HOUR_PAIRS.some(([sh, sm]) => h === sh && m === sm)) return false;

  if (dateVal && createdAtVal) {
    const bizDay = getIstDateString(dateVal);
    const createdDay = getIstDateString(createdAtVal);
    if (bizDay && createdDay && bizDay !== createdDay) {
      return false;
    }
  }
  return true;
}

/**
 * Formats a collection / payment date in Asia/Kolkata IST, automatically appending
 * `hh:mm am/pm` when a real clock timestamp is present and omitting time for
 * date-only / historical / synthetic entries.
 */
export function formatCollectedDateTime(
  dateVal?: Date | string | number | null,
  createdAtVal?: Date | string | number | null,
  opts?: {
    style?: 'numeric' | 'short';
    isSynthetic?: boolean;
  }
): string {
  const showTime = hasExplicitClockTime(dateVal, createdAtVal, { isSynthetic: opts?.isSynthetic });
  const target = showTime && createdAtVal ? createdAtVal : dateVal || createdAtVal;
  if (!target) return '-';
  const dt = new Date(target);
  if (Number.isNaN(dt.getTime())) return '-';

  const monthFormat: '2-digit' | 'short' = opts?.style === 'short' ? 'short' : '2-digit';
  const datePart = dt.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: monthFormat,
    year: 'numeric',
    timeZone: 'Asia/Kolkata'
  });

  if (!showTime) return datePart;

  const timePart = dt
    .toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
      timeZone: 'Asia/Kolkata'
    })
    .replace(/\b(AM|PM)\b/gi, (m) => m.toUpperCase());

  return `${datePart}, ${timePart}`;
}

/**
 * Returns only `HH:MM AM/PM` (IST) when a genuine clock time exists, otherwise `''`.
 */
export function formatClockTimeIst(
  createdAtVal?: Date | string | number | null,
  dateVal?: Date | string | number | null,
  opts?: { isSynthetic?: boolean }
): string {
  if (!hasExplicitClockTime(dateVal, createdAtVal, opts)) return '';
  const dt = new Date(createdAtVal || dateVal || 0);
  if (Number.isNaN(dt.getTime())) return '';
  return dt
    .toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
      timeZone: 'Asia/Kolkata'
    })
    .replace(/\b(AM|PM)\b/gi, (m) => m.toUpperCase());
}
