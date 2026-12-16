import { LoanTier } from '../models/LoanTier';
export async function ensureDefaultTiers(): Promise<void> {
  // Loan tiers are managed solely in MongoDB LoanTier collection (no hardcoded defaults seeded from code).
  return;
}

export interface ScheduleItem {
  installmentNumber: number;
  dueDate: Date;
  expectedAmount: number;
  allocatedPrincipal: number;
  allocatedInterest: number;
  allocatedSavings: number;
}

export type WeekdayName = 'MONDAY' | 'TUESDAY' | 'WEDNESDAY' | 'THURSDAY' | 'FRIDAY' | 'SATURDAY' | 'SUNDAY';

export interface LoanCalculationInput {
  principal: number;
  productType?: string;
  interestRate?: number; // e.g. 19.0
  docCharges?: number;
  savingsAmount?: number;
  tenureWeeks?: number;
  startDate: Date;
  firstInstallmentDate?: Date | null;
  collectionDay?: WeekdayName | string;
  frequency?: 'WEEKLY' | 'MONTHLY' | 'DAILY' | string;
  monthlyScheduleType?: 'DATE_OF_MONTH' | 'DAY_OF_WEEK_PATTERN';
  monthlyDayOfMonth?: number;
  monthlyWeekOrdinal?: number;
  monthlyWeekday?: string;
}

export interface LoanCalculationResult {
  productType: string;
  principal: number;
  interestRate: number;
  interestAmount: number;
  docCharges: number;
  savingsAmount: number;
  totalPayable: number;
  tenureWeeks: number;
  schedule: ScheduleItem[];
}

const WEEKDAY_INDEX: Record<string, number> = {
  SUNDAY: 0,
  MONDAY: 1,
  TUESDAY: 2,
  WEDNESDAY: 3,
  THURSDAY: 4,
  FRIDAY: 5,
  SATURDAY: 6
};

export function getNextWeekdayDate(startDate: Date, targetDay?: string): Date {
  const date = new Date(startDate);
  date.setUTCHours(12, 0, 0, 0);

  if (!targetDay) {
    date.setUTCDate(date.getUTCDate() + 7);
    return date;
  }

  const targetDayIdx = WEEKDAY_INDEX[targetDay.toUpperCase().trim()];
  if (targetDayIdx === undefined) {
    date.setUTCDate(date.getUTCDate() + 7);
    return date;
  }

  const currentDayIdx = date.getUTCDay();
  let daysToAdd = (targetDayIdx - currentDayIdx + 7) % 7;
  if (daysToAdd === 0) {
    daysToAdd = 7; // Next week's collection day
  }
  date.setUTCDate(date.getUTCDate() + daysToAdd);
  return date;
}

export function getNthWeekdayOfMonth(year: number, month: number, weekdayName: string, ordinal: number): Date {
  const dayIdx = WEEKDAY_INDEX[weekdayName.toUpperCase().trim()] ?? 5; // default Friday
  const firstOfMonth = new Date(Date.UTC(year, month, 1, 12, 0, 0));
  const firstDayOfWeek = firstOfMonth.getUTCDay();
  let dayOffset = dayIdx - firstDayOfWeek;
  if (dayOffset < 0) dayOffset += 7;

  let targetDay = 1 + dayOffset + ((ordinal - 1) * 7);
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();

  if (targetDay > daysInMonth) {
    targetDay -= 7;
  }

  return new Date(Date.UTC(year, month, targetDay, 12, 0, 0));
}

export function calculateInstallmentDueDate(
  loanDate: Date,
  installmentIndex: number, // 0-based
  frequency: 'WEEKLY' | 'MONTHLY' | 'DAILY' | string = 'WEEKLY',
  collectionDay?: string,
  monthlyScheduleType: 'DATE_OF_MONTH' | 'DAY_OF_WEEK_PATTERN' = 'DATE_OF_MONTH',
  monthlyDayOfMonth: number = 5,
  monthlyWeekOrdinal: number = 2,
  monthlyWeekday: string = 'FRIDAY',
  firstInstallmentDate?: Date | null
): Date {
  const effectiveFreq = collectionDay === 'MONTHLY' ? 'MONTHLY' : (frequency || 'WEEKLY');
  const customFirst =
    firstInstallmentDate && !isNaN(new Date(firstInstallmentDate).getTime())
      ? (() => {
          const d = new Date(firstInstallmentDate);
          d.setUTCHours(12, 0, 0, 0);
          return d;
        })()
      : null;

  if (effectiveFreq === 'WEEKLY') {
    const firstDueDate = customFirst || getNextWeekdayDate(loanDate, collectionDay || 'MONDAY');
    const d = new Date(firstDueDate);
    d.setUTCDate(firstDueDate.getUTCDate() + (installmentIndex * 7));
    return d;
  }

  if (effectiveFreq === 'DAILY') {
    if (customFirst) {
      const d = new Date(customFirst);
      d.setUTCDate(customFirst.getUTCDate() + installmentIndex);
      return d;
    }
    const d = new Date(loanDate);
    d.setUTCHours(12, 0, 0, 0);
    d.setUTCDate(d.getUTCDate() + installmentIndex + 1);
    return d;
  }

  // MONTHLY
  if (customFirst) {
    if (installmentIndex === 0) return customFirst;
    const targetMonthIndex = customFirst.getUTCMonth() + installmentIndex;
    const targetYear = customFirst.getUTCFullYear() + Math.floor(targetMonthIndex / 12);
    const targetMonth = ((targetMonthIndex % 12) + 12) % 12;
    if (monthlyScheduleType === 'DAY_OF_WEEK_PATTERN') {
      return getNthWeekdayOfMonth(targetYear, targetMonth, monthlyWeekday || 'FRIDAY', monthlyWeekOrdinal || 2);
    }
    const daysInMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
    const clampedDay = Math.min(daysInMonth, Math.max(1, customFirst.getUTCDate()));
    return new Date(Date.UTC(targetYear, targetMonth, clampedDay, 12, 0, 0));
  }

  const start = new Date(loanDate);
  const targetMonthIndex = start.getUTCMonth() + installmentIndex + 1;
  const targetYear = start.getUTCFullYear() + Math.floor(targetMonthIndex / 12);
  const targetMonth = ((targetMonthIndex % 12) + 12) % 12;

  if (monthlyScheduleType === 'DAY_OF_WEEK_PATTERN') {
    return getNthWeekdayOfMonth(targetYear, targetMonth, monthlyWeekday || 'FRIDAY', monthlyWeekOrdinal || 2);
  } else {
    const daysInMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
    const clampedDay = Math.min(daysInMonth, Math.max(1, monthlyDayOfMonth || 5));
    return new Date(Date.UTC(targetYear, targetMonth, clampedDay, 12, 0, 0));
  }
}

export async function calculateLoanSchedule(input: LoanCalculationInput): Promise<LoanCalculationResult> {
  const { principal, startDate, collectionDay } = input;
  const productType = input.productType || 'CUSTOM';
  const isExplicitCustom = input.productType === 'CUSTOM';

  // Always load tiers from MongoDB LoanTier collection (allow inactive tier when matching an existing loan's productType code; skip for CUSTOM)
  let matchingPreset: any = undefined;
  if (!isExplicitCustom) {
    const reqFreq = input.frequency ? String(input.frequency).toUpperCase() : undefined;
    if (input.productType) {
      matchingPreset = await LoanTier.findOne({ code: input.productType }).lean();
    }
    if (!matchingPreset) {
      const dbTiers = await LoanTier.find({ isActive: true }).sort({ sortOrder: 1, principal: 1 }).lean();
      matchingPreset = dbTiers.find(p =>
        p.principal === principal &&
        (input.tenureWeeks ? p.tenureWeeks === input.tenureWeeks : true) &&
        (reqFreq ? p.frequency === reqFreq : true) &&
        (input.savingsAmount !== undefined ? p.savingsAmount === input.savingsAmount : true)
      );
    }
  }

  if (matchingPreset) {
    const tenureWeeks = matchingPreset.tenureWeeks;
    const interestAmount = matchingPreset.interestAmount;
    const docCharges = input.docCharges ?? matchingPreset.docCharges;
    const savingsAmount = matchingPreset.savingsAmount;
    const totalPayable = matchingPreset.totalPayable;
    const interestRate = matchingPreset.principal > 0
      ? Math.round((matchingPreset.interestAmount / matchingPreset.principal) * 100 * 10) / 10
      : 0;

    const schedule: ScheduleItem[] = [];
    const firstDueDate = getNextWeekdayDate(startDate, collectionDay);

    for (let i = 0; i < matchingPreset.schedule.length; i++) {
      const item = matchingPreset.schedule[i];
      const currentDueDate = calculateInstallmentDueDate(
        startDate,
        i,
        input.frequency || (matchingPreset.frequency as any) || 'WEEKLY',
        collectionDay,
        input.monthlyScheduleType,
        input.monthlyDayOfMonth,
        input.monthlyWeekOrdinal,
        input.monthlyWeekday,
        input.firstInstallmentDate
      );

      schedule.push({
        installmentNumber: item.week,
        dueDate: currentDueDate,
        expectedAmount: item.total,
        allocatedPrincipal: item.principal,
        allocatedInterest: item.interest,
        allocatedSavings: item.savings
      });
    }

    return {
      productType: productType !== 'CUSTOM' ? productType : matchingPreset.code,
      principal: matchingPreset.principal,
      interestRate,
      interestAmount,
      docCharges,
      savingsAmount,
      totalPayable,
      tenureWeeks,
      schedule
    };
  }

  // Custom calculation for non-standard loans
  const interestRate = input.interestRate ?? 20.0;
  const interestAmount = Math.round((principal * interestRate) / 100);
  const tenureWeeks = Math.max(1, Number(input.tenureWeeks ?? 30) || 30);
  const docCharges = input.docCharges ?? 0;
  const savingsAmount = input.savingsAmount ?? 0;
  const totalPayable = principal + interestAmount + savingsAmount;
  const weeklyInstallments: number[] = [];

  const weeklyBase = Math.round(totalPayable / tenureWeeks);
  let assignedWeeklyTotal = 0;
  for (let w = 1; w <= tenureWeeks; w++) {
    if (w === tenureWeeks) {
      weeklyInstallments.push(Math.max(0, totalPayable - assignedWeeklyTotal));
    } else {
      weeklyInstallments.push(weeklyBase);
      assignedWeeklyTotal += weeklyBase;
    }
  }

  const schedule: ScheduleItem[] = [];
  const principalRatio = totalPayable > 0 ? principal / totalPayable : 0;
  const interestRatio = totalPayable > 0 ? interestAmount / totalPayable : 0;

  let remP = principal;
  let remI = interestAmount;
  let remS = savingsAmount;

  for (let i = 0; i < weeklyInstallments.length; i++) {
    const currentDueDate = calculateInstallmentDueDate(
      startDate,
      i,
      input.frequency || 'WEEKLY',
      collectionDay,
      input.monthlyScheduleType,
      input.monthlyDayOfMonth,
      input.monthlyWeekOrdinal,
      input.monthlyWeekday,
      input.firstInstallmentDate
    );

    const expAmt = weeklyInstallments[i];
    let allocP = 0;
    let allocI = 0;
    let allocS = 0;

    if (i === weeklyInstallments.length - 1) {
      allocP = remP;
      allocI = remI;
      allocS = remS;
    } else {
      allocP = Math.max(0, Math.min(remP, Math.round(expAmt * principalRatio)));
      allocI = Math.max(0, Math.min(remI, Math.round(expAmt * interestRatio)));
      if (allocP + allocI > expAmt) {
        const excess = allocP + allocI - expAmt;
        const cutI = Math.min(allocI, excess);
        allocI -= cutI;
        allocP -= (excess - cutI);
      }
      allocS = expAmt - allocP - allocI;
      if (allocS > remS) {
        const extra = allocS - remS;
        allocS = remS;
        const addP = Math.min(extra, remP - allocP);
        allocP += addP;
        const remExtra = extra - addP;
        allocI += Math.min(remExtra, remI - allocI);
      }
    }

    remP -= allocP;
    remI -= allocI;
    remS -= allocS;

    schedule.push({
      installmentNumber: i + 1,
      dueDate: currentDueDate,
      expectedAmount: expAmt,
      allocatedPrincipal: allocP,
      allocatedInterest: allocI,
      allocatedSavings: allocS
    });
  }

  return {
    productType,
    principal,
    interestRate,
    interestAmount,
    docCharges,
    savingsAmount,
    totalPayable,
    tenureWeeks,
    schedule
  };
}

