import * as XLSX from 'xlsx';

export function parseExcelDate(val: any): Date {
  if (!val) return new Date();

  // If already a Date object
  if (val instanceof Date && !isNaN(val.getTime())) {
    const adj = new Date(val.getTime() + 6 * 3600 * 1000);
    return new Date(Date.UTC(adj.getUTCFullYear(), adj.getUTCMonth(), adj.getUTCDate(), 12, 0, 0));
  }

  // If Excel serial number
  if (typeof val === 'number') {
    const p = (XLSX as any).SSF?.parse_date_code ? (XLSX as any).SSF.parse_date_code(val) : null;
    if (p && p.y) {
      return new Date(Date.UTC(p.y, p.m - 1, p.d, 12, 0, 0));
    }
  }

  // If string date
  if (typeof val === 'string') {
    const trimmed = val.trim();
    const dmyMatch = trimmed.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
    if (dmyMatch) {
      const day = parseInt(dmyMatch[1], 10);
      const month = parseInt(dmyMatch[2], 10) - 1;
      const year = parseInt(dmyMatch[3], 10);
      return new Date(Date.UTC(year, month, day, 12, 0, 0));
    }
    const ymdMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (ymdMatch) {
      const year = parseInt(ymdMatch[1], 10);
      const month = parseInt(ymdMatch[2], 10) - 1;
      const day = parseInt(ymdMatch[3], 10);
      return new Date(Date.UTC(year, month, day, 12, 0, 0));
    }
    const parsed = new Date(trimmed);
    if (!isNaN(parsed.getTime())) {
      return parsed;
    }
  }

  return new Date();
}

const IST_OFFSET_MS = 5.5 * 3600 * 1000;

export function getIstTodayDateKey(refDate: Date = new Date()): string {
  return new Date(refDate.getTime() + IST_OFFSET_MS).toISOString().split('T')[0];
}

export function getUtcDayBounds(dateInput?: string | Date): { dateKey: string; startOfDay: Date; endOfDay: Date } {
  let dateKey: string;
  if (!dateInput) {
    dateKey = getIstTodayDateKey();
  } else if (dateInput instanceof Date) {
    dateKey = getIstTodayDateKey(dateInput);
  } else {
    const raw = String(dateInput).trim();
    const match = raw.match(/^\d{4}-\d{2}-\d{2}/);
    dateKey = match ? match[0] : getIstTodayDateKey(new Date(raw));
  }
  return {
    dateKey,
    startOfDay: new Date(`${dateKey}T00:00:00.000Z`),
    endOfDay: new Date(`${dateKey}T23:59:59.999Z`)
  };
}

export function getUtcMonthBounds(year: number, month: number): { startOfMonth: Date; endOfMonth: Date; startDateKey: string; endDateKey: string } {
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const startDateKey = `${year}-${pad2(month)}-01`;
  const endDateKey = `${year}-${pad2(month)}-${pad2(lastDay)}`;
  return {
    startDateKey,
    endDateKey,
    startOfMonth: new Date(`${startDateKey}T00:00:00.000Z`),
    endOfMonth: new Date(`${endDateKey}T23:59:59.999Z`)
  };
}

export function getIstTodayStartUtc(refDate: Date = new Date()): Date {
  const dateKey = getIstTodayDateKey(refDate);
  return new Date(`${dateKey}T00:00:00.000Z`);
}

export function getIstTodayNoonUtc(refDate: Date = new Date()): Date {
  const dateKey = getIstTodayDateKey(refDate);
  return new Date(`${dateKey}T12:00:00.000Z`);
}

export function getIstWeekday(refDate: Date = new Date()): string {
  const days = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
  const ist = new Date(refDate.getTime() + IST_OFFSET_MS);
  return days[ist.getUTCDay()];
}

export function escapeRegex(input: string): string {
  return String(input).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Checks whether a Monthly-frequency group or loan is scheduled to collect on a given calendar targetDate.
 */
export function doesMonthlyScheduleMatchDate(grp: any, grpLoans: any[], targetDate: Date): boolean {
  const ref = (grp && grp.collectionDay === 'MONTHLY' && grp.monthlyScheduleType)
    ? grp
    : (grpLoans.find((l: any) => (l.repaymentFrequency === 'MONTHLY' || l.collectionDay === 'MONTHLY') && l.monthlyScheduleType) || grp);
  if (!ref) return false;
  const schedType = ref.monthlyScheduleType;
  if (schedType === 'DATE_OF_MONTH') {
    const dom = Number(ref.monthlyDayOfMonth || 5);
    const daysInMonth = new Date(Date.UTC(targetDate.getUTCFullYear(), targetDate.getUTCMonth() + 1, 0)).getUTCDate();
    return targetDate.getUTCDate() === Math.min(dom, daysInMonth);
  }
  if (schedType === 'DAY_OF_WEEK_PATTERN') {
    const dayNames = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
    const targetWeekday = dayNames[targetDate.getUTCDay()];
    const targetOrdinal = Math.ceil(targetDate.getUTCDate() / 7);
    const daysInMonth = new Date(Date.UTC(targetDate.getUTCFullYear(), targetDate.getUTCMonth() + 1, 0)).getUTCDate();
    const reqWeekday = String(ref.monthlyWeekday || '').toUpperCase();
    const reqOrdinal = Number(ref.monthlyWeekOrdinal || 2);
    const matchesOrdinal =
      targetOrdinal === reqOrdinal ||
      (reqOrdinal === 5 && targetOrdinal === 4 && targetDate.getUTCDate() + 7 > daysInMonth);
    return targetWeekday === reqWeekday && matchesOrdinal;
  }
  return false;
}
