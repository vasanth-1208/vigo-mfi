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
