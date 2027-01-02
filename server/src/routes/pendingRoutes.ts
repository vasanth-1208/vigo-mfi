import { Router, Request, Response } from 'express';
import ExcelJS from 'exceljs';
import { FollowUp } from '../models/FollowUp';
import { Loan } from '../models/Loan';
import { Installment } from '../models/Installment';
import { Customer } from '../models/Customer';
import { Group } from '../models/Group';
import { Branch } from '../models/Branch';
import { Payment } from '../models/Payment';
import { User } from '../models/User';
import { Notification } from '../models/Notification';
import { createNotification } from '../services/notificationService';
import { adjustBranchCurrentAccountBalance, recordCashbookEntry, recordSavingsReturnRefundOnClosure } from '../services/cashbookService';
import { getNextReceiptNumber } from '../services/receiptService';
import { getPendingOverdueRegister, PendingOverdueSummary } from '../services/pendingService';
import { invalidateLedgerCache, validateStaffCashCoversSavingsRefund } from './cashbookRoutes';
import { invalidateDashboardCache, onDashboardCacheInvalidate } from './dashboardRoutes';
import { withTenant, withPrimary } from '../config/tenantContext';
import { authenticate } from '../middleware/auth';
import { assertBranchActionPermission, enforceBranchScope, requirePagePermission } from '../middleware/roles';
import { findTenantForId, mapAcrossUserBranches } from '../utils/branchScope';
import { resolveOverdueLoanStatus } from '../utils/loanStatus';
import { formatIstDateTime, formatIstDmy, getIstTodayDateKey, getIstTodayNoonUtc, getIstTodayStartUtc } from '../utils/dateUtils';
import { formatShortLoanNumber } from '../utils/loanNumberSearch';

const router = Router();

router.use(authenticate);
router.use(enforceBranchScope);

const PENDING_CACHE_TTL_MS = 5 * 60 * 1000;
const pendingRegisterCache = new Map<string, { payload: any; expiresAt: number }>();

onDashboardCacheInvalidate(() => {
  pendingRegisterCache.clear();
});

type PendingSplitPageKey = 'pending' | 'overdue' | 'bad-debts';

function resolvePendingPageKey(req: Request): PendingSplitPageKey {
  const explicitKey = String(req.query?.pageKey || req.body?.pageKey || '').toLowerCase().trim();
  if (explicitKey === 'overdue') return 'overdue';
  if (explicitKey === 'bad-debts') return 'bad-debts';
  if (explicitKey === 'pending') return 'pending';

  const statusVal = String(req.query?.status || req.body?.status || '').toUpperCase().trim();
  if (statusVal === 'CLOSED_OD' || statusVal === 'OVERDUE') return 'overdue';
  if (statusVal === 'BAD_DEBT' || statusVal === 'BAD_DEBTS') return 'bad-debts';
  return 'pending';
}

// Get pending overdue register
router.get('/', async (req: Request, res: Response) => {
  const pageKey = resolvePendingPageKey(req);
  let permitted = false;
  requirePagePermission(pageKey, 'VIEW')(req, res, () => {
    permitted = true;
  });
  if (!permitted) return;

  try {
    const { weekday, branchId, status = 'PENDING', search, staffId, year, disbursedStartDate, disbursedEndDate } = req.query;
    const forceRefresh = req.headers['x-force-refresh'] === '1';
    const userScope = req.user?.role === 'MAIN_ADMIN' ? 'ADMIN' : String(req.user?._id || req.user?.id || '');
    const cacheKey = `${pageKey}:${userScope}:${String(branchId || 'ALL')}:${String(weekday || 'ALL')}:${String(status)}:${String(staffId || 'ALL')}:${String(year || 'ALL')}:${String(disbursedStartDate || '')}:${String(disbursedEndDate || '')}:${String(search || '')}`;
    const cached = !forceRefresh ? pendingRegisterCache.get(cacheKey) : undefined;
    if (cached && cached.expiresAt > Date.now()) {
      res.json(cached.payload);
      return;
    }

    const results = await mapAcrossUserBranches(req, branchId, pageKey, async (b) =>
      getPendingOverdueRegister({
        branchId: b._id,
        weekday: weekday as string,
        status: status as string,
        search: search as string,
        staffId: staffId as string,
        year: year as string,
        disbursedStartDate: disbursedStartDate as string,
        disbursedEndDate: disbursedEndDate as string
      })
    );

    const followUps = results.flatMap((r) => r.followUps || []);
    const availableYearsSet = new Set<string>();
    const days = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY', 'MONTHLY'];
    const summary: PendingOverdueSummary = {
      totalActualPending: 0,
      totalSavings: 0,
      totalBalancePending: 0,
      totalCustomerKnown: 0,
      totalRecords: 0,
      totalOverdueCount: 0,
      totalLiveOdCount: 0,
      totalClosedOdCount: 0,
      totalBadDebtsCount: 0,
      totalBadDebtsAmount: 0,
      availableYears: [],
      summaryByDay: {}
    };

    for (const d of days) {
      summary.summaryByDay[d] = { actualTotal: 0, savingsTotal: 0, balanceTotal: 0, count: 0 };
    }

    for (const resItem of results) {
      const s = resItem.summary;
      if (!s) continue;
      summary.totalActualPending += s.totalActualPending || 0;
      summary.totalSavings += s.totalSavings || 0;
      summary.totalBalancePending += s.totalBalancePending || 0;
      summary.totalCustomerKnown += s.totalCustomerKnown || 0;
      summary.totalRecords += s.totalRecords || 0;
      summary.totalOverdueCount += s.totalOverdueCount || 0;
      summary.totalLiveOdCount = (summary.totalLiveOdCount || 0) + (s.totalLiveOdCount || 0);
      summary.totalClosedOdCount = (summary.totalClosedOdCount || 0) + (s.totalClosedOdCount || 0);
      summary.totalBadDebtsCount += s.totalBadDebtsCount || 0;
      summary.totalBadDebtsAmount += s.totalBadDebtsAmount || 0;
      for (const yr of s.availableYears || []) {
        if (yr) availableYearsSet.add(yr);
      }
      for (const d of days) {
        const daySum = s.summaryByDay?.[d];
        if (!daySum) continue;
        summary.summaryByDay[d].actualTotal += daySum.actualTotal || 0;
        summary.summaryByDay[d].savingsTotal += daySum.savingsTotal || 0;
        summary.summaryByDay[d].balanceTotal += daySum.balanceTotal || 0;
        summary.summaryByDay[d].count += daySum.count || 0;
      }
    }
    summary.availableYears = Array.from(availableYearsSet).sort((a, b) => b.localeCompare(a));

    const payload = {
      success: true,
      followUps,
      summary
    };
    if (pendingRegisterCache.size >= 100) {
      pendingRegisterCache.clear();
    }
    pendingRegisterCache.set(cacheKey, { payload, expiresAt: Date.now() + PENDING_CACHE_TTL_MS });
    res.json(payload);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Export filtered & sorted pending/overdue/bad-debt list to Excel (.xlsx)
router.get('/export', async (req: Request, res: Response) => {
  const pageKey = resolvePendingPageKey(req);
  let permitted = false;
  requirePagePermission(pageKey, 'EDIT')(req, res, () => {
    permitted = true;
  });
  if (!permitted) return;

  try {
    const {
      weekday,
      branchId,
      status = 'PENDING',
      search,
      staffId,
      year,
      disbursedStartDate,
      disbursedEndDate,
      sortCol = 'customerName',
      sortDir = 'asc'
    } = req.query as Record<string, string | undefined>;

    const results = await mapAcrossUserBranches(req, branchId, pageKey, async (b) =>
      getPendingOverdueRegister({
        branchId: b._id,
        weekday,
        status: status || 'PENDING',
        search,
        staffId,
        year,
        disbursedStartDate,
        disbursedEndDate
      })
    );

    const followUps = results.flatMap((r) => r.followUps || []);
    const dirFactor = String(sortDir).toLowerCase() === 'desc' ? -1 : 1;
    const sorted = [...followUps].sort((a: any, b: any) => {
      switch (sortCol) {
        case 'customerName':
          return String(a.customerName || '').localeCompare(String(b.customerName || '')) * dirFactor;
        case 'groupName':
          return String(a.groupName || '').localeCompare(String(b.groupName || '')) * dirFactor;
        case 'status':
          return String(a.status || '').localeCompare(String(b.status || '')) * dirFactor;
        case 'overdueWeeks':
          return ((Number(a.overdueWeeks) || 0) - (Number(b.overdueWeeks) || 0)) * dirFactor;
        case 'principal':
          return ((Number(a.principal) || 0) - (Number(b.principal) || 0)) * dirFactor;
        case 'actualPending':
          return ((Number(a.actualPending) || 0) - (Number(b.actualPending) || 0)) * dirFactor;
        case 'totalSavings':
          return ((Number(a.totalSavings) || 0) - (Number(b.totalSavings) || 0)) * dirFactor;
        case 'balancePending':
          return ((Number(a.balancePending) || 0) - (Number(b.balancePending) || 0)) * dirFactor;
        case 'staffName':
          return String(a.staffName || '').localeCompare(String(b.staffName || '')) * dirFactor;
        case 'customerPhone':
          return String(a.customerPhone || '').localeCompare(String(b.customerPhone || ''), undefined, { numeric: true }) * dirFactor;
        case 'nomineePhone':
          return String(a.nomineePhone || '').localeCompare(String(b.nomineePhone || ''), undefined, { numeric: true }) * dirFactor;
        case 'remarks':
          return String(a.remarks || '').localeCompare(String(b.remarks || '')) * dirFactor;
        default:
          return 0;
      }
    });

    const isLiveOd = pageKey === 'pending';
    const pageTitle = pageKey === 'bad-debts' ? 'Bad Debts' : pageKey === 'overdue' ? 'Overdue' : 'Pending';
    const branchScopeLabel = branchId && branchId !== 'ALL'
      ? (sorted[0]?.branchId?.name || branchId)
      : 'All Branches';
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet(pageTitle, { views: [{ state: 'frozen', ySplit: 4 }] });

    ws.addRow([`${pageTitle} Register Export`]).font = { bold: true, size: 13 };
    ws.addRow([
      `Branch: ${branchScopeLabel} | Route: ${weekday && weekday !== 'ALL' ? weekday : 'All Weekdays'} | Staff: ${staffId && staffId !== 'ALL' ? (sorted[0]?.staffName || staffId) : 'All Staff'}${search ? ` | Search: "${search}"` : ''} | Count: ${sorted.length} | Exported: ${formatIstDateTime(new Date())}`
    ]).font = { italic: true, size: 10 };
    ws.addRow([]);

    const borderThin: Partial<ExcelJS.Borders> = {
      top: { style: 'thin', color: { argb: 'FFD6D3D1' } },
      bottom: { style: 'thin', color: { argb: 'FFD6D3D1' } },
      left: { style: 'thin', color: { argb: 'FFD6D3D1' } },
      right: { style: 'thin', color: { argb: 'FFD6D3D1' } }
    };

    const headers = [
      'S.No',
      'Branch',
      'Customer Name',
      'Loan Account',
      'Group',
      'Route Day',
      'Customer Phone',
      'Nominee Name',
      'Nominee Phone',
      'Status',
      'Loan Date (IST)',
      'Overdue Period',
      'Principal (₹)',
      'Loan Balance (₹)',
      'Actual Pending (₹)',
      ...(!isLiveOd ? ['Total Savings (₹)', 'Balance Pending (₹)', 'Cover Status'] : []),
      'Customer Known Due (₹)',
      'Last Due Date (IST)',
      'Assigned Staff',
      'Next Follow-Up (IST)',
      'Last Updated (IST)',
      'Remarks'
    ];
    const headerRow = ws.addRow(headers);
    headerRow.height = 24;
    headerRow.eachCell((c) => {
      c.font = { bold: true, size: 10, color: { argb: 'FFFFFFFF' } };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF164B29' } };
      c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      c.border = borderThin;
    });

    let totalPrincipal = 0;
    let totalLoanBalance = 0;
    let totalActualPending = 0;
    let totalSavings = 0;
    let totalBalancePending = 0;
    let totalCustomerKnown = 0;

    sorted.forEach((f: any, idx: number) => {
      const freq = String(f.repaymentFrequency || '').toUpperCase();
      const day = String(f.collectionDay || '').toUpperCase();
      const unit = freq === 'MONTHLY' || day === 'MONTHLY' ? 'M' : 'W';
      const statusLabel =
        f.status === 'BAD_DEBT' ? 'BAD DEBTS'
        : f.status === 'CLOSED_OD' ? 'OVERDUE'
        : f.status === 'PARTIAL' ? 'PARTIAL'
        : 'PENDING';
      const rn = String(f.nomineeName || f.customerId?.nomineeName || '').trim();
      const nomName = rn && rn !== '-' ? rn : '';
      const nextFollow = f.nextFollowUpDate
        ? (f.nextFollowUpHasTime ? formatIstDateTime(f.nextFollowUpDate) : formatIstDmy(f.nextFollowUpDate))
        : '';
      const lastDueStr = f.lastDueDate ? formatIstDmy(f.lastDueDate) : '';
      const disbursedStr = f.disbursedDate ? formatIstDmy(f.disbursedDate) : '';
      const latestHistDate = Array.isArray(f.history) && f.history.length > 0 ? f.history[f.history.length - 1]?.date : null;
      const lastUpdated = (f.updatedAt || latestHistDate) ? formatIstDateTime(f.updatedAt || latestHistDate) : '';
      const prin = Number(f.principal || 0);
      const loanBal = Number(f.outstandingTotal || 0);
      const actPend = Number(f.actualPending || 0);
      const sav = Number(f.totalSavings || 0);
      const balPend = Number(f.balancePending || 0);
      const custKnown = Number(f.customerKnown ?? actPend);

      totalPrincipal += prin;
      totalLoanBalance += loanBal;
      totalActualPending += actPend;
      totalSavings += sav;
      totalBalancePending += balPend;
      totalCustomerKnown += custKnown;

      const row = ws.addRow([
        idx + 1,
        f.branchId?.name || '',
        f.customerName || '',
        f.loanNumber ? formatShortLoanNumber(f.loanNumber) : '',
        f.groupName || '',
        f.collectionDay || '',
        f.customerPhone && f.customerPhone !== '-' ? f.customerPhone : 'No phone',
        nomName,
        f.nomineePhone && f.nomineePhone !== '-' ? f.nomineePhone : '',
        statusLabel,
        disbursedStr,
        `${f.overdueWeeks || 0} ${unit}`,
        prin,
        loanBal,
        actPend,
        ...(!isLiveOd ? [sav, balPend, balPend <= 0 ? '₹0 (Covered)' : 'Pending Due'] : []),
        custKnown,
        lastDueStr,
        f.staffName || 'Staff',
        nextFollow,
        lastUpdated,
        f.remarks && f.remarks !== 'No notes' ? f.remarks : ''
      ]);
      row.eachCell((cell, colNum) => {
        cell.border = borderThin;
        const hText = headers[colNum - 1] || '';
        if (hText.includes('(₹)')) {
          cell.numFmt = '₹#,##0';
          cell.alignment = { horizontal: 'right', vertical: 'middle' };
        } else if (colNum === 1 || hText === 'Status' || hText === 'Overdue Period') {
          cell.alignment = { horizontal: 'center', vertical: 'middle' };
        } else {
          cell.alignment = { vertical: 'middle' };
        }
      });
    });

    const totalRow = ws.addRow([
      '',
      '',
      `TOTAL (${sorted.length} Accounts)`,
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      totalPrincipal,
      totalLoanBalance,
      totalActualPending,
      ...(!isLiveOd ? [totalSavings, totalBalancePending, ''] : []),
      totalCustomerKnown,
      '',
      '',
      '',
      '',
      ''
    ]);
    totalRow.font = { bold: true };
    totalRow.eachCell((cell, colNum) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDCFCE7' } };
      cell.border = borderThin;
      const hText = headers[colNum - 1] || '';
      if (hText.includes('(₹)')) {
        cell.numFmt = '₹#,##0';
        cell.alignment = { horizontal: 'right', vertical: 'middle' };
      }
    });

    ws.columns.forEach((col, i) => {
      const widths = [
        6, 16, 22, 16, 24, 12, 14, 18, 14, 12, 13, 14, 15, 16,
        ...(!isLiveOd ? [15, 16, 14] : []),
        16, 14, 16, 15, 20, 30
      ];
      col.width = widths[i] || 15;
    });

    const buffer = await wb.xlsx.writeBuffer();
    const todayKey = getIstTodayDateKey();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename=${pageKey}_export_${todayKey}.xlsx`);
    res.send(Buffer.from(buffer));
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Record follow-up remark, promise date, payment recovery, and status update (Requires EDIT permission)
router.post('/follow-up', async (req: Request, res: Response) => {
  const reqPageKey = resolvePendingPageKey(req);
  let permitted = false;
  requirePagePermission(reqPageKey, 'EDIT')(req, res, () => {
    permitted = true;
  });
  if (!permitted) return;

  try {
    const {
      id,
      loanId,
      branchId: bodyBranchId,
      remarks,
      nextFollowUpDate,
      nextFollowUpTime = '',
      nextFollowUpHasTime = false,
      status = 'LIVE_OD',
      actionTaken,
      amountPaidNow = 0,
      paymentMethod = 'CASH',
      currentAccountId = '',
      referenceNo = '',
      returnSavings = true,
      savingsReturnSource = null,
      collectionSource = null
    } = req.body;
    const shouldReturnSavings = returnSavings !== false && returnSavings !== 'false';
    const rawPendSavSrc = String(savingsReturnSource || '').trim().toUpperCase();
    const resolvedPendCashSavSource: 'BRANCH_VAULT' | 'STAFF_HANDOVER' | null =
      shouldReturnSavings && paymentMethod === 'CASH'
        ? (req.user?.role === 'COLLECTION_STAFF'
            ? 'STAFF_HANDOVER'
            : rawPendSavSrc === 'STAFF_HANDOVER'
            ? 'STAFF_HANDOVER'
            : 'BRANCH_VAULT')
        : null;
    const rawPendColSrc = String(collectionSource || '').trim().toUpperCase();
    const resolvedPendCashColSource: 'STAFF_HANDOVER' | 'BRANCH_VAULT' | null =
      paymentMethod === 'CASH' && req.user?.role !== 'COLLECTION_STAFF'
        ? (rawPendColSrc === 'BRANCH_VAULT' || rawPendColSrc === 'OFFICE' || rawPendColSrc === 'OFFICE_COUNTER'
            ? 'BRANCH_VAULT'
            : rawPendColSrc === 'STAFF_HANDOVER' || rawPendColSrc === 'STAFF'
            ? 'STAFF_HANDOVER'
            : null)
        : null;
    const cleanRemarks = String(remarks || '').trim();
    const lookupId = id || loanId;
    if (!lookupId || !cleanRemarks) {
      res.status(400).json({ success: false, message: 'ID and remarks are required' });
      return;
    }

    const executeFollowUp = async (): Promise<{
      handledByAssert?: boolean;
      errorStatus?: number;
      errorMessage?: string;
      followUp?: any;
      payment?: any;
      payAmt?: number;
    }> => {
      let followUp = await FollowUp.findById(lookupId);
      if (!followUp) {
        const orClauses: any[] = [{ loanId: lookupId }];
        if (loanId && loanId !== lookupId) {
          orClauses.unshift({ loanId });
        }
        followUp = await FollowUp.findOne({ $or: orClauses });
      }

      let loan: any = null;
      if (followUp?.loanId) {
        loan = await Loan.findById(followUp.loanId).populate('customerId').populate('groupId');
      } else {
        loan = await Loan.findById(loanId || lookupId).populate('customerId').populate('groupId');
      }

      if (loan && !assertBranchActionPermission(req, res, reqPageKey, 'EDIT', loan.branchId)) {
        return { handledByAssert: true };
      }
      if (!loan && (followUp as any)?.branchId && !assertBranchActionPermission(req, res, reqPageKey, 'EDIT', (followUp as any).branchId)) {
        return { handledByAssert: true };
      }

      if (!followUp && loan) {
        const c: any = loan.customerId;
        const g: any = loan.groupId;
        const todayStart = new Date(`${new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0]}T00:00:00.000Z`);
        const overdueInsts = await Installment.find({
          loanId: loan._id,
          balanceAmount: { $gt: 0 },
          $or: [
            { status: { $in: ['OVERDUE', 'BAD_DEBT'] } },
            { dueDate: { $lt: todayStart } }
          ]
        }).select('balanceAmount').lean();
        const computedActualPending = overdueInsts.reduce((sum, inst: any) => sum + (Number(inst.balanceAmount) || 0), 0);
        const computedOverdueWeeks = overdueInsts.length || 1;
        const knownAmt = req.body.customerKnown !== undefined
          ? Number(req.body.customerKnown) || 0
          : computedActualPending;

        followUp = new FollowUp({
          branchId: loan.branchId,
          loanId: loan._id,
          customerId: c?._id || loan.customerId,
          customerName: c?.name || 'Customer',
          customerPhone: c?.phone || c?.mobileNumber || '',
          nomineePhone: c?.nomineePhone || '',
          groupId: g?._id || loan.groupId,
          groupName: g?.name || 'Group',
          collectionDay: g?.collectionDay || 'TUESDAY',
          actualPending: computedActualPending,
          customerKnown: knownAmt,
          overdueWeeks: computedOverdueWeeks,
          staffName: loan.assignedStaffName || g?.staffName || req.user?.name || '',
          status: await resolveOverdueLoanStatus(loan._id),
          history: []
        });
      }

      if (!followUp) {
        return { errorStatus: 404, errorMessage: 'Follow-up or loan record not found' };
      }

      // Guard against legacy FollowUp records missing required numeric fields
      if (followUp.actualPending === undefined || followUp.actualPending === null) {
        followUp.actualPending = 0;
      }
      if (followUp.customerKnown === undefined || followUp.customerKnown === null) {
        followUp.customerKnown = followUp.actualPending || 0;
      }

    const payAmt = Number(amountPaidNow);
    let paymentRecord: any = null;

    if (loan && !isNaN(payAmt) && payAmt > 0) {
      const paymentDate = getIstTodayNoonUtc(); // Physical cash received today in IST

      const pendSavAmt = Number(loan.savingsAmount) || 0;
      if (
        resolvedPendCashSavSource === 'STAFF_HANDOVER' &&
        req.user?.role !== 'COLLECTION_STAFF' &&
        pendSavAmt > 0 &&
        loan.outstandingTotal - payAmt <= 0
      ) {
        await validateStaffCashCoversSavingsRefund({
          branchId: loan.branchId,
          loan,
          transactionDate: paymentDate,
          refundAmt: pendSavAmt,
          currentCashInflow: resolvedPendCashColSource === 'BRANCH_VAULT' ? 0 : payAmt
        });
      }

      // Find overdue / pending installments in sequence
      const targetInsts = await Installment.find({
        loanId: loan._id,
        status: { $in: ['OVERDUE', 'PARTIAL', 'PENDING', 'BAD_DEBT'] }
      }).sort({ installmentNumber: 1 });

      let rem = payAmt;
      const allocations: any[] = [];
      let totalAllocatedP = 0;
      let totalAllocatedI = 0;

      for (const inst of targetInsts) {
        if (rem <= 0) break;
        const due = inst.balanceAmount;
        const alloc = Math.min(rem, due);
        const prevPaid = inst.paidAmount || 0;
        inst.paidAmount += alloc;
        inst.balanceAmount -= alloc;
        rem -= alloc;

        if (inst.balanceAmount <= 0) {
          inst.status = 'PAID';
          inst.paidDate = paymentDate;
        } else if (inst.status !== 'BAD_DEBT') {
          inst.status = 'PARTIAL';
        }
        await inst.save();

        const prevP = Math.min(prevPaid, inst.allocatedPrincipal || 0);
        const prevI = Math.min(Math.max(0, prevPaid - prevP), inst.allocatedInterest || 0);
        const prevS = Math.min(Math.max(0, prevPaid - prevP - prevI), inst.allocatedSavings || 0);

        const capP = Math.max(0, (inst.allocatedPrincipal || 0) - prevP);
        const capI = Math.max(0, (inst.allocatedInterest || 0) - prevI);
        const capS = Math.max(0, (inst.allocatedSavings || 0) - prevS);

        let principalPortion = Math.min(alloc, capP);
        let r = alloc - principalPortion;
        const interestPortion = Math.min(r, capI);
        r -= interestPortion;
        const savingsPortion = Math.min(r, capS);
        r -= savingsPortion;
        if (r > 0) principalPortion += r;

        totalAllocatedP += principalPortion;
        totalAllocatedI += interestPortion;

        allocations.push({
          installmentId: inst._id,
          installmentNumber: inst.installmentNumber,
          amount: alloc,
          principalPortion,
          interestPortion,
          savingsPortion
        });
      }

      // Generate unique collision-proof receipt with atomic retry
      let attempts = 0;
      while (attempts < 5) {
        try {
          const loanBranch = await withPrimary(() => Branch.findById(loan.branchId));
          const receiptNumber = await getNextReceiptNumber(loanBranch?.code || 'PP');
          paymentRecord = await Payment.create({
            receiptNumber,
            loanId: loan._id,
            customerId: loan.customerId,
            groupId: loan.groupId,
            branchId: loan.branchId,
            collectorId: req.user?.id,
            paymentDate,
            amount: payAmt,
            paymentMethod,
            currentAccountId: currentAccountId || null,
            collectionSource: resolvedPendCashColSource,
            referenceNo: referenceNo || '',
            remarks: `Delinquency Recovery: ${cleanRemarks}`,
            allocations
          });
          break;
        } catch (err: any) {
          if (err.code === 11000) {
            attempts++;
            continue;
          }
          throw err;
        }
      }

      // Update loan balance using waterfall-allocated Principal & Interest
      loan.totalPaid += payAmt;
      loan.outstandingTotal = Math.max(0, loan.outstandingTotal - payAmt);
      loan.outstandingInterest = Math.max(0, loan.outstandingInterest - totalAllocatedI);
      loan.outstandingPrincipal = Math.max(0, loan.outstandingPrincipal - totalAllocatedP);

      const todayMidnight = getIstTodayStartUtc();
      const remainingPastDueCount = await Installment.countDocuments({
        loanId: loan._id,
        balanceAmount: { $gt: 0 },
        $or: [
          { status: { $in: ['OVERDUE', 'BAD_DEBT'] } },
          { dueDate: { $lt: todayMidnight } }
        ]
      });

      const wasAlreadyClosed = loan.status === 'CLOSED' || loan.status === 'SETTLED';
      if (loan.outstandingTotal <= 0) {
        loan.status = 'CLOSED';
        loan.closedDate = paymentDate;
      } else if (loan.status === 'BAD_DEBT') {
        loan.status = 'BAD_DEBT';
      } else if (remainingPastDueCount === 0) {
        loan.status = 'ACTIVE';
      }
      await loan.save();

      if (!paymentRecord) {
        throw new Error('Failed to generate unique recovery receipt number');
      }

      // Record cashbook inflow for TODAY
      await recordCashbookEntry({
        branchId: loan.branchId,
        transactionDate: paymentDate,
        type: 'CREDIT',
        accountType: paymentMethod === 'CASH' ? 'CASH' : 'BANK',
        category: `${followUp.groupName || 'OVERDUE'} RECOVERY RECEIVED`,
        amount: payAmt,
        vNo: paymentRecord.receiptNumber,
        relatedEntityType: 'COLLECTION',
        relatedEntityId: paymentRecord._id,
        description: `Delinquency recovery receipt ${paymentRecord.receiptNumber} (${paymentMethod}). Remarks: ${cleanRemarks}`,
        createdById: req.user?.id
      });
      if (paymentMethod === 'BANK_TRANSFER') {
        await adjustBranchCurrentAccountBalance(loan.branchId, {
          currentAccountId,
          referenceNo,
          delta: payAmt,
          fallbackSingleCa: true
        });
      }

      const savingsAmt = Number(loan.savingsAmount) || 0;
      if (!wasAlreadyClosed && loan.status === 'CLOSED' && savingsAmt > 0) {
        const isSavingsCollected =
          Number(loan.totalPayable || 0) > (Number(loan.principal || 0) + Number(loan.interestAmount || 0)) ||
          Boolean(await Installment.exists({ loanId: loan._id, allocatedSavings: { $gt: 0 } }));
        if (isSavingsCollected) {
          if (shouldReturnSavings) {
            loan.savingsReturned = true;
            loan.savingsReturnedDate = paymentDate;
            loan.savingsReturnMethod = paymentMethod;
            (loan as any).savingsReturnCurrentAccountId =
              paymentMethod === 'BANK_TRANSFER' && currentAccountId ? currentAccountId : null;
            (loan as any).savingsReturnedBy = req.user?.id || null;
            (loan as any).savingsReturnSource = resolvedPendCashSavSource;
            await loan.save();
            await recordSavingsReturnRefundOnClosure({
              branchId: loan.branchId,
              loanId: loan._id,
              loanNumber: loan.loanNumber,
              groupName: followUp.groupName || loan.groupName || 'GROUP',
              savingsAmount: savingsAmt,
              transactionDate: paymentDate,
              accountType: paymentMethod === 'CASH' ? 'CASH' : 'BANK',
              paymentMethod,
              currentAccountId,
              referenceNo,
              createdById: req.user?.id,
              savingsReturnSource: resolvedPendCashSavSource
            });
          } else {
            loan.savingsReturned = false;
            loan.savingsReturnedDate = null;
            loan.savingsReturnMethod = '';
            (loan as any).savingsReturnCurrentAccountId = null;
            (loan as any).savingsReturnedBy = null;
            (loan as any).savingsReturnSource = null;
            await loan.save();
          }
        }
      }
      await invalidateLedgerCache(loan.branchId, paymentDate, ['portfolio', 'todayRoute', 'cashbook', 'overdue', 'interest']);

      // Reduce follow-up actualPending
      if (followUp.actualPending !== undefined && followUp.actualPending !== null) {
        followUp.actualPending = Math.max(0, followUp.actualPending - payAmt);
      }
    }

    followUp.remarks = cleanRemarks;
    let rawNextDate = nextFollowUpDate ? String(nextFollowUpDate).trim() : '';
    let cleanNextTime = String(nextFollowUpTime || '').trim();
    const remarkDateTimeMatch = cleanRemarks.match(/Next Action Date:\s*(\d{2})-(\d{2})-(\d{4})(?:[\s,]+(\d{1,2}):(\d{2})\s*(AM|PM)?)?/i);
    if (!rawNextDate && remarkDateTimeMatch) {
      rawNextDate = `${remarkDateTimeMatch[3]}-${remarkDateTimeMatch[2]}-${remarkDateTimeMatch[1]}`;
    }
    if (!cleanNextTime) {
      const isoTimeMatch = rawNextDate.match(/T(\d{2}):(\d{2})/);
      if (isoTimeMatch && (Boolean(nextFollowUpHasTime) || isoTimeMatch[1] !== '00' || isoTimeMatch[2] !== '00')) {
        cleanNextTime = `${isoTimeMatch[1]}:${isoTimeMatch[2]}`;
      } else if (remarkDateTimeMatch && remarkDateTimeMatch[4] && remarkDateTimeMatch[5]) {
        let hh = parseInt(remarkDateTimeMatch[4], 10);
        const mm = parseInt(remarkDateTimeMatch[5], 10);
        const ampm = String(remarkDateTimeMatch[6] || '').toUpperCase();
        if (ampm === 'PM' && hh < 12) hh += 12;
        if (ampm === 'AM' && hh === 12) hh = 0;
        if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
          cleanNextTime = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
        }
      }
    }
    const hasTimeSelected = /^\d{2}:\d{2}$/.test(cleanNextTime);
    if (rawNextDate) {
      const dateOnlyMatch = rawNextDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
      if (dateOnlyMatch && hasTimeSelected) {
        followUp.nextFollowUpDate = new Date(`${dateOnlyMatch[1]}-${dateOnlyMatch[2]}-${dateOnlyMatch[3]}T${cleanNextTime}:00+05:30`);
        (followUp as any).nextFollowUpHasTime = true;
      } else if (dateOnlyMatch) {
        followUp.nextFollowUpDate = new Date(`${dateOnlyMatch[1]}-${dateOnlyMatch[2]}-${dateOnlyMatch[3]}T00:00:00+05:30`);
        (followUp as any).nextFollowUpHasTime = false;
      } else {
        followUp.nextFollowUpDate = new Date(rawNextDate);
        (followUp as any).nextFollowUpHasTime = hasTimeSelected;
      }
    }
    
    // Set status
    if (status === 'BAD_DEBT') {
      followUp.status = 'BAD_DEBT';
      if (loan) {
        loan.status = 'BAD_DEBT';
        if (!loan.closedDate) loan.closedDate = new Date();
        await loan.save();
        await Installment.updateMany(
          { loanId: loan._id, status: { $in: ['OVERDUE', 'PENDING', 'PARTIAL'] } },
          { $set: { status: 'BAD_DEBT' } }
        );
      }
    } else if (status === 'RESOLVED' || (followUp.actualPending === 0 && payAmt > 0)) {
      followUp.status = 'RESOLVED';
    } else if (status === 'PARTIAL' || (payAmt > 0 && followUp.actualPending > 0)) {
      followUp.status = loan?.status === 'BAD_DEBT' ? 'BAD_DEBT' : 'PARTIAL';
    } else if (status === 'OVERDUE' || status === 'LIVE_OD' || status === 'CLOSED_OD') {
      const resolvedOdStatus = loan
        ? await resolveOverdueLoanStatus(loan._id)
        : (status === 'CLOSED_OD' ? 'CLOSED_OD' : 'LIVE_OD');
      followUp.status = resolvedOdStatus;
      if (loan && loan.status === 'BAD_DEBT') {
        loan.status = resolvedOdStatus;
        await loan.save();
        await Installment.updateMany(
          { loanId: loan._id, status: 'BAD_DEBT' },
          { $set: { status: 'OVERDUE' } }
        );
      }
    } else {
      followUp.status = 'PENDING';
    }

    followUp.history.push({
      date: new Date(),
      remarks: cleanRemarks + (payAmt > 0 ? ` (Collected ₹${payAmt})` : ''),
      staffName: req.user?.name || 'Staff',
      actionTaken: payAmt > 0 
        ? `Collected ₹${payAmt} on field recovery` 
        : (actionTaken || (status === 'BAD_DEBT' ? 'Moved account to Bad Debts' : 'Follow-up visit'))
    });

    await followUp.save();
    const targetBranchId = loan?.branchId || (followUp as any)?.branchId;
    if (payAmt <= 0) {
      invalidateDashboardCache(targetBranchId, undefined, { slices: ['overdue'] });
    }

    if (rawNextDate) {
      const format12hTime = (hhmm: string): string => {
        const [hStr, mStr] = hhmm.split(':');
        const h = parseInt(hStr, 10);
        const ampm = h >= 12 ? 'PM' : 'AM';
        const h12 = h % 12 || 12;
        return `${String(h12).padStart(2, '0')}:${mStr} ${ampm}`;
      };
      let actionDateDisplay = rawNextDate;
      let scheduledFor: Date | null = null;
      const isoMatch = rawNextDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
      if (isoMatch) {
        const timeSuffix = hasTimeSelected ? ` ${format12hTime(cleanNextTime)}` : '';
        actionDateDisplay = `${isoMatch[3]}-${isoMatch[2]}-${isoMatch[1]}${timeSuffix}`;
        scheduledFor = new Date(`${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}T${hasTimeSelected ? cleanNextTime : '00:00'}:00+05:30`);
      } else {
        const parsedDate = new Date(rawNextDate);
        if (!isNaN(parsedDate.getTime())) {
          const dd = String(parsedDate.getUTCDate()).padStart(2, '0');
          const mm = String(parsedDate.getUTCMonth() + 1).padStart(2, '0');
          const yyyy = parsedDate.getUTCFullYear();
          const timeSuffix = hasTimeSelected ? ` ${format12hTime(cleanNextTime)}` : '';
          actionDateDisplay = `${dd}-${mm}-${yyyy}${timeSuffix}`;
          scheduledFor = new Date(`${yyyy}-${mm}-${dd}T${hasTimeSelected ? cleanNextTime : '00:00'}:00+05:30`);
        }
      }

      const populatedGroup: any =
        loan?.groupId && typeof loan.groupId === 'object' ? loan.groupId : null;
      const assignedStaffId =
        loan?.assignedStaffId || populatedGroup?.staffId || followUp.staffId || null;
      const assignedStaffName =
        String(
          loan?.assignedStaffName ||
            populatedGroup?.staffName ||
            followUp.staffName ||
            req.user?.name ||
            'Staff'
        ).trim() || 'Staff';

      const [branchDoc, assignedStaffUser] = await withPrimary(async () => {
        const bPromise = targetBranchId
          ? Branch.findById(targetBranchId).select('name code').lean()
          : Promise.resolve(null);
        let uDoc: any = null;
        if (assignedStaffId) {
          uDoc = await User.findById(assignedStaffId).select('_id role active name').lean();
        } else if (assignedStaffName && assignedStaffName.toLowerCase() !== 'staff' && targetBranchId) {
          const escaped = assignedStaffName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          uDoc = await User.findOne({
            branchId: targetBranchId,
            active: true,
            name: new RegExp(`^${escaped}$`, 'i')
          })
            .select('_id role active name')
            .lean();
        }
        return [await bPromise, uDoc] as const;
      });

      const pendingAmt = Number(followUp.actualPending || 0);
      const amountText =
        !isNaN(payAmt) && payAmt > 0
          ? `Paid ₹${payAmt.toLocaleString('en-IN')} (Pending ₹${pendingAmt.toLocaleString('en-IN')})`
          : `₹${pendingAmt.toLocaleString('en-IN')} Pending`;

      const pageLabel =
        reqPageKey === 'overdue'
          ? 'Overdue'
          : reqPageKey === 'bad-debts'
          ? 'Bad Debts'
          : 'Pending';
      const pageLink =
        reqPageKey === 'overdue'
          ? '/overdue'
          : reqPageKey === 'bad-debts'
          ? '/bad-debts'
          : '/pending';

      const notifRemark =
        cleanRemarks
          .replace(/^Next Action Date:\s*\d{2}-\d{2}-\d{4}(?:[\s,]+\d{1,2}:\d{2}\s*(?:AM|PM)?)?\s*(?:[-–—:]\s*)?/i, '')
          .trim() || cleanRemarks;
      const notifTitle = `Next Action (${actionDateDisplay}) • ${pageLabel}: ${followUp.customerName}`;
      const notifMessage = `Customer: ${followUp.customerName} | Group: ${followUp.groupName || '-'} | Staff: ${assignedStaffName} | Amount: ${amountText} | Next Action Date: ${actionDateDisplay} | Remarks: ${notifRemark}`;

      await withPrimary(() =>
        Notification.deleteMany({
          type: 'FOLLOW_UP_ACTION',
          relatedEntityId: String(followUp._id),
          $or: [
            { scheduledFor: { $gte: getIstTodayStartUtc() } },
            ...(scheduledFor ? [{ scheduledFor }] : [])
          ]
        })
      );

      await createNotification({
        recipientRoles: ['MAIN_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER'],
        recipientBranchId: targetBranchId,
        type: 'FOLLOW_UP_ACTION',
        title: notifTitle,
        message: notifMessage,
        link: pageLink,
        relatedEntityId: String(followUp._id),
        actorId: req.user?.id || req.user?._id,
        actorName: req.user?.name || '',
        actorBranchName: branchDoc?.name || '',
        scheduledFor
      });

      if (
        assignedStaffUser &&
        assignedStaffUser.active !== false &&
        !['MAIN_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER'].includes(assignedStaffUser.role)
      ) {
        await createNotification({
          recipientUserId: assignedStaffUser._id,
          recipientBranchId: targetBranchId,
          type: 'FOLLOW_UP_ACTION',
          title: notifTitle,
          message: notifMessage,
          link: pageLink,
          relatedEntityId: String(followUp._id),
          actorId: req.user?.id || req.user?._id,
          actorName: req.user?.name || '',
          actorBranchName: branchDoc?.name || '',
          scheduledFor
        });
      }
    }

    return { followUp, payment: paymentRecord, payAmt };
    };

    const explicitBranch = bodyBranchId && String(bodyBranchId).trim() !== '' && String(bodyBranchId).trim() !== 'ALL'
      ? String(bodyBranchId).trim()
      : undefined;

    let result: Awaited<ReturnType<typeof executeFollowUp>>;
    if (explicitBranch) {
      result = await withTenant(explicitBranch, executeFollowUp);
    } else if (req.user?.role === 'MAIN_ADMIN') {
      const located = await findTenantForId(async () => {
        const f = await FollowUp.findById(lookupId).select('_id').lean();
        if (f) return f;
        return Loan.findById(loanId || lookupId).select('_id').lean();
      });
      if (!located) {
        res.status(404).json({ success: false, message: 'Follow-up or loan record not found' });
        return;
      }
      result = await withTenant(located.tenant, executeFollowUp);
    } else {
      result = await executeFollowUp();
    }

    if (result.handledByAssert) return;
    if (result.errorStatus) {
      res.status(result.errorStatus).json({ success: false, message: result.errorMessage });
      return;
    }

    res.json({
      success: true,
      followUp: result.followUp,
      payment: result.payment,
      message: (result.payAmt || 0) > 0
        ? `Collected ₹${result.payAmt} and updated follow-up record`
        : 'Follow-up remarks saved'
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
