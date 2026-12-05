export interface MonthlyScheduleInfo {
  collectionDay?: string;
  repaymentFrequency?: string;
  monthlyScheduleType?: string;
  monthlyDayOfMonth?: number;
  monthlyWeekOrdinal?: number;
  monthlyWeekday?: string;
}

/**
 * Formats a concise human-readable badge for Monthly collection schedules
 * (e.g., "5th of Month", "2nd Thursday", or "Monthly Schedule").
 * Strictly returns null unless the entity uses a MONTHLY route or frequency
 * so legacy weekly documents with schema-default fields never display a Monthly badge.
 */
export function formatMonthlyScheduleLabel(obj?: MonthlyScheduleInfo | null): string | null {
  if (!obj) return null;
  const routeDay = String(obj.collectionDay || '').toUpperCase();
  const freq = String(obj.repaymentFrequency || '').toUpperCase();
  if (routeDay !== 'MONTHLY' && freq !== 'MONTHLY') {
    return null;
  }
  if (obj.monthlyScheduleType === 'DATE_OF_MONTH' && obj.monthlyDayOfMonth) {
    const d = Number(obj.monthlyDayOfMonth);
    if (!Number.isFinite(d) || d <= 0) return 'Monthly Schedule';
    const suf =
      d % 10 === 1 && d !== 11 ? 'st' :
      d % 10 === 2 && d !== 12 ? 'nd' :
      d % 10 === 3 && d !== 13 ? 'rd' : 'th';
    return `${d}${suf} of Month`;
  }
  if (obj.monthlyScheduleType === 'DAY_OF_WEEK_PATTERN' && obj.monthlyWeekday) {
    const ord = Number(obj.monthlyWeekOrdinal || 2);
    const ordLbl = ord === 1 ? '1st' : ord === 2 ? '2nd' : ord === 3 ? '3rd' : `${ord}th`;
    const wd = obj.monthlyWeekday.trim();
    return `${ordLbl} ${wd.charAt(0).toUpperCase() + wd.slice(1).toLowerCase()}`;
  }
  return 'Monthly Schedule';
}

export function isMonthlyLoan(loan?: any): boolean {
  if (!loan) return false;
  const grp = typeof loan.groupId === 'object' ? loan.groupId : (typeof loan.group === 'object' ? loan.group : null);
  const routeDay = String(grp?.collectionDay || loan.collectionDay || '').toUpperCase();
  const freq = String(loan.repaymentFrequency || '').toUpperCase();
  return routeDay === 'MONTHLY' || freq === 'MONTHLY';
}

export function getInstallmentUnits(loan?: any) {
  const monthly = isMonthlyLoan(loan);
  return {
    isMonthly: monthly,
    singular: monthly ? 'Month' : 'Week',
    plural: monthly ? 'Months' : 'Weeks',
    lowerSingular: monthly ? 'month' : 'week',
    lowerPlural: monthly ? 'months' : 'weeks',
    shortCode: monthly ? 'M' : 'W',
    shortLower: monthly ? 'm' : 'w',
    shortAbbr: monthly ? 'Mo' : 'Wk',
    shortAbbrPlural: monthly ? 'Mos' : 'Wks',
  };
}

/**
 * Resolves the Monthly schedule label for a Loan document combined with its populated groupId,
 * strictly gated on the loan or group actually being MONTHLY.
 */
export function getLoanMonthlyScheduleLabel(loan?: any): string | null {
  if (!isMonthlyLoan(loan)) return null;
  const grp = typeof loan.groupId === 'object' ? loan.groupId : (typeof loan.group === 'object' ? loan.group : null);
  return formatMonthlyScheduleLabel({
    collectionDay: 'MONTHLY',
    repaymentFrequency: loan.repaymentFrequency,
    monthlyScheduleType: loan.monthlyScheduleType || grp?.monthlyScheduleType,
    monthlyDayOfMonth: loan.monthlyDayOfMonth || grp?.monthlyDayOfMonth,
    monthlyWeekOrdinal: loan.monthlyWeekOrdinal || grp?.monthlyWeekOrdinal,
    monthlyWeekday: loan.monthlyWeekday || grp?.monthlyWeekday,
  });
}
