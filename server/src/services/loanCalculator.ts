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

export function shiftSundayToSaturday(date: Date): Date {
  const d = new Date(date);
  d.setUTCHours(12, 0, 0, 0);
  if (d.getUTCDay() === 0) {
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return d;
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

  // MONTHLY (any monthly due date falling on Sunday automatically shifts to previous Saturday)
  if (customFirst) {
    if (installmentIndex === 0) return shiftSundayToSaturday(customFirst);

    if (monthlyScheduleType === 'DAY_OF_WEEK_PATTERN') {
      let anchorYear = customFirst.getUTCFullYear();
      let anchorMonth = customFirst.getUTCMonth();
      if (String(monthlyWeekday || '').toUpperCase() === 'SUNDAY' && customFirst.getUTCDay() === 6) {
        const nextDay = new Date(Date.UTC(anchorYear, anchorMonth, customFirst.getUTCDate() + 1, 12, 0, 0));
        if (nextDay.getUTCDay() === 0) {
          anchorYear = nextDay.getUTCFullYear();
          anchorMonth = nextDay.getUTCMonth();
        }
      }
      const targetMonthIndex = anchorMonth + installmentIndex;
      const targetYear = anchorYear + Math.floor(targetMonthIndex / 12);
      const targetMonth = ((targetMonthIndex % 12) + 12) % 12;
      return shiftSundayToSaturday(
        getNthWeekdayOfMonth(targetYear, targetMonth, monthlyWeekday || 'FRIDAY', monthlyWeekOrdinal || 2)
      );
    }

    // DATE_OF_MONTH: if customFirst is Saturday shifted back from Sunday matching monthlyDayOfMonth,
    // keep the nominal anchor on that Sunday's month & monthlyDayOfMonth so subsequent months stay on the configured day.
    let anchorYear = customFirst.getUTCFullYear();
    let anchorMonth = customFirst.getUTCMonth();
    let anchorDay = customFirst.getUTCDate();
    if (monthlyDayOfMonth !== undefined && monthlyDayOfMonth !== null && customFirst.getUTCDay() === 6) {
      const domNum = Math.max(1, Number(monthlyDayOfMonth));
      const nextDay = new Date(Date.UTC(customFirst.getUTCFullYear(), customFirst.getUTCMonth(), customFirst.getUTCDate() + 1, 12, 0, 0));
      const daysInNextMonth = new Date(Date.UTC(nextDay.getUTCFullYear(), nextDay.getUTCMonth() + 1, 0)).getUTCDate();
      if (nextDay.getUTCDay() === 0 && nextDay.getUTCDate() === Math.min(daysInNextMonth, domNum)) {
        anchorYear = nextDay.getUTCFullYear();
        anchorMonth = nextDay.getUTCMonth();
        anchorDay = domNum;
      }
    }

    const targetMonthIndex = anchorMonth + installmentIndex;
    const targetYear = anchorYear + Math.floor(targetMonthIndex / 12);
    const targetMonth = ((targetMonthIndex % 12) + 12) % 12;
    const daysInMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
    const clampedDay = Math.min(daysInMonth, Math.max(1, anchorDay));
    return shiftSundayToSaturday(new Date(Date.UTC(targetYear, targetMonth, clampedDay, 12, 0, 0)));
  }

  const start = new Date(loanDate);
  const targetMonthIndex = start.getUTCMonth() + installmentIndex + 1;
  const targetYear = start.getUTCFullYear() + Math.floor(targetMonthIndex / 12);
  const targetMonth = ((targetMonthIndex % 12) + 12) % 12;

  if (monthlyScheduleType === 'DAY_OF_WEEK_PATTERN') {
    return shiftSundayToSaturday(
      getNthWeekdayOfMonth(targetYear, targetMonth, monthlyWeekday || 'FRIDAY', monthlyWeekOrdinal || 2)
    );
  } else {
    const daysInMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
    const clampedDay = Math.min(daysInMonth, Math.max(1, monthlyDayOfMonth || 5));
    return shiftSundayToSaturday(new Date(Date.UTC(targetYear, targetMonth, clampedDay, 12, 0, 0)));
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

  // Rounding up can collect more than totalPayable on small, long loans; round down only then
  const rounded = Math.round(totalPayable / tenureWeeks);
  const weeklyBase = rounded * (tenureWeeks - 1) > totalPayable ? Math.floor(totalPayable / tenureWeeks) : rounded;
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

/**
 * Enforces strict Loan Product Tier & read-only balance rules during loan edits.
 * Derived totals (`totalPayable`, `totalPaid`, `outstandingTotal`) can never be edited directly;
 * tier financial terms can be switched atomically via `productType`, re-allocating any recorded `totalPaid`
 * FIFO across the new schedule while preserving existing installment IDs.
 */
export async function applyLoanTierAndBalanceGuard(
  loan: any,
  body: { productType?: string },
  InstallmentModel: any
): Promise<void> {
  const requestedTier = typeof body?.productType === 'string' ? body.productType.trim() : '';
  const currentTier = String(loan.productType || '').trim();

  if (requestedTier && requestedTier !== currentTier && requestedTier !== 'CUSTOM') {
    const tier: any = await LoanTier.findOne({ code: requestedTier, isActive: true }).lean();
    if (!tier) {
      const err: any = new Error('Selected Loan Product Tier was not found or is inactive.');
      err.statusCode = 400;
      throw err;
    }

    const existingInstallments = await InstallmentModel.find({ loanId: loan._id })
      .sort({ installmentNumber: 1 })
      .lean();

    const paidFromInstallments = existingInstallments.reduce(
      (sum: number, ins: any) => sum + Number(ins.paidAmount || 0),
      0
    );
    const effectivePaid = Math.max(Number(loan.totalPaid || 0), paidFromInstallments);
    const newTotalPayable =
      Number(tier.principal || 0) + Number(tier.interestAmount || 0) + Number(tier.savingsAmount || 0);

    if (effectivePaid > newTotalPayable) {
      const err: any = new Error(
        `Cannot switch to ${tier.name} (Total Payable ₹${newTotalPayable.toLocaleString('en-IN')}) because ₹${effectivePaid.toLocaleString('en-IN')} has already been collected.`
      );
      err.statusCode = 400;
      throw err;
    }

    loan.productType = tier.code;
    loan.loanCategory = tier.category || loan.loanCategory || 'REGULAR';
    loan.repaymentFrequency = tier.frequency || loan.repaymentFrequency || 'WEEKLY';
    loan.principal = Number(tier.principal || 0);
    loan.interestAmount = Number(tier.interestAmount || 0);
    loan.docCharges = Number(tier.docCharges || 0);
    loan.savingsAmount = Number(tier.savingsAmount || 0);
    loan.tenureWeeks = Number(tier.tenureWeeks || 0);
    loan.interestRate =
      loan.principal > 0 ? Math.round((loan.interestAmount / loan.principal) * 100 * 10) / 10 : 0;

    if (existingInstallments.length > 0) {
      const calc = await calculateLoanSchedule({
        principal: loan.principal,
        productType: tier.code,
        docCharges: loan.docCharges,
        savingsAmount: loan.savingsAmount,
        tenureWeeks: loan.tenureWeeks,
        startDate: loan.disbursedDate || loan.loanDate || loan.createdAt || new Date(),
        firstInstallmentDate: existingInstallments[0]?.dueDate || null,
        collectionDay: loan.collectionDay,
        frequency: loan.repaymentFrequency,
        monthlyScheduleType: loan.monthlyScheduleType,
        monthlyDayOfMonth: loan.monthlyDayOfMonth,
        monthlyWeekOrdinal: loan.monthlyWeekOrdinal,
        monthlyWeekday: loan.monthlyWeekday
      });

      const existingByNum = new Map<number, any>(
        existingInstallments.map((inst: any) => [Number(inst.installmentNumber), inst])
      );
      const latestExistingPaidDate =
        existingInstallments
          .map((ins: any) => ins.paidDate)
          .filter(Boolean)
          .sort((a: any, b: any) => new Date(b).getTime() - new Date(a).getTime())[0] ||
        loan.disbursedDate ||
        new Date();
      const todayMidnight = new Date(
        `${new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0]}T00:00:00.000Z`
      );

      let remainingPaid = effectivePaid;
      const docsToInsert: any[] = [];

      for (const item of calc.schedule) {
        const paidForWeek = Math.min(item.expectedAmount, Math.max(0, remainingPaid));
        remainingPaid = Math.max(0, remainingPaid - paidForWeek);
        const balanceForWeek = Math.max(0, item.expectedAmount - paidForWeek);
        const existing = existingByNum.get(item.installmentNumber);

        let instStatus: string = 'PENDING';
        if (loan.status === 'BAD_DEBT') {
          instStatus = 'BAD_DEBT';
        } else if (balanceForWeek <= 0) {
          instStatus = 'PAID';
        } else if (new Date(item.dueDate).getTime() < todayMidnight.getTime()) {
          instStatus = 'OVERDUE';
        } else if (paidForWeek > 0) {
          instStatus = 'PARTIAL';
        }

        const instPaidDate = paidForWeek > 0 ? existing?.paidDate || latestExistingPaidDate : null;

        if (existing) {
          await InstallmentModel.updateOne(
            { _id: existing._id },
            {
              $set: {
                dueDate: item.dueDate,
                expectedAmount: item.expectedAmount,
                allocatedPrincipal: item.allocatedPrincipal,
                allocatedInterest: item.allocatedInterest,
                allocatedSavings: item.allocatedSavings,
                paidAmount: paidForWeek,
                balanceAmount: balanceForWeek,
                status: instStatus,
                paidDate: instPaidDate
              }
            }
          );
        } else {
          docsToInsert.push({
            loanId: loan._id,
            branchId: loan.branchId,
            customerId: loan.customerId,
            groupId: loan.groupId,
            installmentNumber: item.installmentNumber,
            dueDate: item.dueDate,
            expectedAmount: item.expectedAmount,
            allocatedPrincipal: item.allocatedPrincipal,
            allocatedInterest: item.allocatedInterest,
            allocatedSavings: item.allocatedSavings,
            paidAmount: paidForWeek,
            balanceAmount: balanceForWeek,
            status: instStatus,
            paidDate: instPaidDate
          });
        }
      }

      await InstallmentModel.deleteMany({
        loanId: loan._id,
        installmentNumber: { $gt: calc.schedule.length }
      });

      if (docsToInsert.length > 0) {
        await InstallmentModel.insertMany(docsToInsert);
      }
    }
  }

  loan.totalPayable =
    Number(loan.principal || 0) + Number(loan.interestAmount || 0) + Number(loan.savingsAmount || 0);

  if (loan.status === 'CLOSED' || loan.status === 'SETTLED') {
    loan.outstandingTotal = 0;
  } else {
    loan.outstandingTotal = Math.max(
      0,
      Number(loan.totalPayable || 0) -
        Number(loan.totalPaid || 0) -
        Number(loan.earlySettlementDiscount || 0)
    );
  }
}

