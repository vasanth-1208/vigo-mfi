import { Router, Request, Response } from 'express';
import { ReportService } from '../services/reportService';
import { Loan } from '../models/Loan';
import { Payment } from '../models/Payment';
import { Expense } from '../models/Expense';
import { Group } from '../models/Group';
import { Branch } from '../models/Branch';
import { getSecondaryConnection, isSecondaryBranch, withTenant } from '../config/tenantContext';
import { authenticate } from '../middleware/auth';
import { enforceBranchScope, requirePagePermission } from '../middleware/roles';
import { getPendingOverdueRegister } from '../services/pendingService';
import { getCachedActiveBranches, resolveScopedBranchId } from '../utils/branchScope';
import { getUserPagePermission, hasMinPermission } from '../utils/permissions';
import { getFullDailyLedger, isTakeToCoverEntry } from './cashbookRoutes';
import { onDashboardCacheInvalidate } from './dashboardRoutes';
import { DISBURSED_LOAN_STATUSES, isActivePortfolioStatus, isOverdueLoanStatus } from '../utils/loanStatus';

const router = Router();

router.use(authenticate);
router.use(enforceBranchScope);
router.use(requirePagePermission('reports', 'VIEW'));

const REPORTS_CACHE_TTL_MS = 5 * 60 * 1000;
const reportsJsonCache = new Map<string, { payload: any; expiresAt: number }>();

onDashboardCacheInvalidate(() => {
  reportsJsonCache.clear();
});

async function getOrCacheReportJson(req: Request, keyParts: string, compute: () => Promise<any>) {
  const forceRefresh = req.headers['x-force-refresh'] === '1';
  const userScope = req.user?.role === 'MAIN_ADMIN' ? 'ADMIN' : String(req.user?._id || req.user?.id || '');
  const fullKey = `${req.path}:${userScope}:${keyParts}`;
  if (!forceRefresh) {
    const hit = reportsJsonCache.get(fullKey);
    if (hit && hit.expiresAt > Date.now()) {
      return hit.payload;
    }
  }
  const payload = await compute();
  if (reportsJsonCache.size >= 100) {
    reportsJsonCache.clear();
  }
  reportsJsonCache.set(fullKey, { payload, expiresAt: Date.now() + REPORTS_CACHE_TTL_MS });
  return payload;
}

const resolveBranchId = (req: Request, branchIdQuery?: any) => {
  return resolveScopedBranchId(req, branchIdQuery, 'reports');
};

const isValidOptionalDateParam = (val: any): boolean => {
  if (val === undefined || val === null || String(val).trim() === '') return true;
  const s = String(val).trim();
  const normalized = s.includes('T') ? s : `${s}T00:00:00.000Z`;
  const parsed = new Date(normalized);
  if (isNaN(parsed.getTime())) return false;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, m, d] = s.split('-').map(Number);
    return parsed.getUTCFullYear() === y && parsed.getUTCMonth() + 1 === m && parsed.getUTCDate() === d;
  }
  return true;
};

const getAllowedReportBranchIds = async (req: Request): Promise<string[]> => {
  const allBranches = await getCachedActiveBranches();
  const hasMd = Boolean(getSecondaryConnection());
  return allBranches
    .filter((b: any) => {
      const bId = String(b._id);
      if (isSecondaryBranch(bId) && !hasMd) return false;
      return req.user?.role === 'MAIN_ADMIN' || hasMinPermission(getUserPagePermission(req.user, 'reports', bId), 'VIEW');
    })
    .map((b: any) => String(b._id));
};

// ==========================================
// 1. DAILY REPORTS (JSON & EXCEL)
// ==========================================
router.get('/daily', async (req: Request, res: Response) => {
  try {
    const branchId = resolveBranchId(req, req.query.branchId);
    const allowedBranchIds = !branchId ? await getAllowedReportBranchIds(req) : undefined;
    const { startDate, endDate, date, staffId, status, mode } = req.query as {
      startDate?: string; endDate?: string; date?: string; staffId?: string; status?: string; mode?: 'LIVE' | 'OVERDUE' | 'ALL';
    };
    if (!isValidOptionalDateParam(date) || !isValidOptionalDateParam(startDate) || !isValidOptionalDateParam(endDate)) {
      res.status(400).json({ success: false, message: 'Invalid date query parameter format' });
      return;
    }
    const payload = await getOrCacheReportJson(
      req,
      `${branchId || 'ALL'}:${allowedBranchIds?.join(',') || ''}:${JSON.stringify(req.query)}`,
      async () => {
        const result = await ReportService.compileDailyData({ branchId, allowedBranchIds, startDate, endDate, date, staffId, status, mode });
        return { success: true, ...result };
      }
    );
    res.json(payload);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/daily/export', async (req: Request, res: Response) => {
  try {
    const branchId = resolveBranchId(req, req.query.branchId);
    const allowedBranchIds = !branchId ? await getAllowedReportBranchIds(req) : undefined;
    const { startDate, endDate, date } = req.query as { startDate?: string; endDate?: string; date?: string };
    if (!isValidOptionalDateParam(date) || !isValidOptionalDateParam(startDate) || !isValidOptionalDateParam(endDate)) {
      res.status(400).json({ success: false, message: 'Invalid date query parameter format' });
      return;
    }
    const buffer = await ReportService.generateDailyReport({
      branchId,
      allowedBranchIds,
      date,
      startDate,
      endDate,
      staffId: req.query.staffId as string,
      status: req.query.status as string,
      mode: req.query.mode as 'LIVE' | 'OVERDUE' | 'ALL'
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const filename = startDate && endDate
      ? `report_${startDate}_to_${endDate}.xlsx`
      : `daily_report_${date || Date.now()}.xlsx`;
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ==========================================
// 2. WEEKLY REPORTS (JSON & EXCEL)
// ==========================================
router.get('/weekly', async (req: Request, res: Response) => {
  try {
    const branchId = resolveBranchId(req, req.query.branchId);
    const allowedBranchIds = !branchId ? await getAllowedReportBranchIds(req) : undefined;
    const payload = await getOrCacheReportJson(
      req,
      `${branchId || 'ALL'}:${allowedBranchIds?.join(',') || ''}:${JSON.stringify(req.query)}`,
      async () => {
        const data = await ReportService.compileWeeklyData({
          branchId,
          allowedBranchIds,
          staffId: req.query.staffId as string,
          status: req.query.status as string,
          mode: req.query.mode as 'LIVE' | 'OVERDUE' | 'ALL'
        });
        return { success: true, ...data };
      }
    );
    res.json(payload);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/weekly/export', async (req: Request, res: Response) => {
  try {
    const branchId = resolveBranchId(req, req.query.branchId);
    const allowedBranchIds = !branchId ? await getAllowedReportBranchIds(req) : undefined;
    const buffer = await ReportService.generateWeeklyReport({
      branchId,
      allowedBranchIds,
      staffId: req.query.staffId as string,
      status: req.query.status as string,
      mode: req.query.mode as 'LIVE' | 'OVERDUE' | 'ALL'
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename=weekly_report_${Date.now()}.xlsx`);
    res.send(buffer);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ==========================================
// 3. MONTHLY REPORTS (JSON & EXCEL)
// ==========================================
router.get('/monthly', async (req: Request, res: Response) => {
  try {
    const branchId = resolveBranchId(req, req.query.branchId);
    const allowedBranchIds = !branchId ? await getAllowedReportBranchIds(req) : undefined;
    const year = parseInt(req.query.year as string, 10) || undefined;
    const month = parseInt(req.query.month as string, 10) || undefined;
    const payload = await getOrCacheReportJson(
      req,
      `${branchId || 'ALL'}:${allowedBranchIds?.join(',') || ''}:${year || ''}:${month || ''}:${JSON.stringify(req.query)}`,
      async () => {
        const data = await ReportService.compileMonthlyData({
          branchId,
          allowedBranchIds,
          year,
          month,
          staffId: req.query.staffId as string,
          status: req.query.status as string,
          mode: req.query.mode as 'LIVE' | 'OVERDUE' | 'ALL'
        });
        return { success: true, ...data };
      }
    );
    res.json(payload);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/monthly/export', async (req: Request, res: Response) => {
  try {
    const branchId = resolveBranchId(req, req.query.branchId);
    const allowedBranchIds = !branchId ? await getAllowedReportBranchIds(req) : undefined;
    const istNow = new Date(Date.now() + 5.5 * 3600 * 1000);
    const year = parseInt(req.query.year as string) || istNow.getUTCFullYear();
    const month = parseInt(req.query.month as string) || (istNow.getUTCMonth() + 1);

    const buffer = await ReportService.generateMonthlyReport({
      branchId,
      allowedBranchIds,
      year,
      month,
      staffId: req.query.staffId as string,
      status: req.query.status as string,
      mode: req.query.mode as 'LIVE' | 'OVERDUE' | 'ALL'
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename=monthly_report_${year}_${month}_${Date.now()}.xlsx`);
    res.send(buffer);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ==========================================
// 4. PENDING EMI REPORTS (JSON & EXCEL)
// Canonical source: getPendingOverdueRegister
// ==========================================
router.get('/pending-emi', async (req: Request, res: Response) => {
  try {
    const branchId = resolveBranchId(req, req.query.branchId);
    const allowedBranchIds = !branchId ? await getAllowedReportBranchIds(req) : undefined;
    const collectionDay = req.query.collectionDay as string;
    const search = req.query.search as string;
    const startDate = req.query.startDate as string;
    const endDate = req.query.endDate as string;
    const staffId = req.query.staffId as string;
    const status = req.query.status as string;

    const payload = await getOrCacheReportJson(
      req,
      `${branchId || 'ALL'}:${allowedBranchIds?.join(',') || ''}:${JSON.stringify(req.query)}`,
      async () => {
        const filterOpts = {
          branchId,
          weekday: collectionDay !== 'ALL' ? collectionDay : undefined,
          search,
          staffId: staffId && staffId !== 'ALL' ? staffId : undefined,
          status: status && status !== 'ALL' ? status : undefined,
          startDate,
          endDate
        };
        const result = branchId
          ? await withTenant(String(branchId), () => getPendingOverdueRegister(filterOpts))
          : await (async () => {
              if (!allowedBranchIds || allowedBranchIds.length === 0) {
                return {
                  followUps: [],
                  summary: {
                    totalActualPending: 0,
                    totalBalancePending: 0,
                    totalCustomerKnown: 0,
                    totalSavings: 0,
                    totalOverdueCount: 0,
                    totalLiveOdCount: 0,
                    totalClosedOdCount: 0,
                    totalBadDebtsCount: 0,
                    totalBadDebtsAmount: 0
                  }
                };
              }
              const branchResults = await Promise.all(
                allowedBranchIds.map(bId => withTenant(bId, () => getPendingOverdueRegister({ ...filterOpts, branchId: bId })))
              );
              return {
                followUps: branchResults.flatMap(r => r.followUps),
                summary: {
                  totalActualPending: branchResults.reduce((s, r) => s + (r.summary.totalActualPending || 0), 0),
                  totalBalancePending: branchResults.reduce((s, r) => s + (r.summary.totalBalancePending || 0), 0),
                  totalCustomerKnown: branchResults.reduce((s, r) => s + (r.summary.totalCustomerKnown || 0), 0),
                  totalSavings: branchResults.reduce((s, r) => s + (r.summary.totalSavings || 0), 0),
                  totalOverdueCount: branchResults.reduce((s, r) => s + (r.summary.totalOverdueCount || 0), 0),
                  totalLiveOdCount: branchResults.reduce((s, r) => s + (r.summary.totalLiveOdCount || 0), 0),
                  totalClosedOdCount: branchResults.reduce((s, r) => s + (r.summary.totalClosedOdCount || 0), 0),
                  totalBadDebtsCount: branchResults.reduce((s, r) => s + (r.summary.totalBadDebtsCount || 0), 0),
                  totalBadDebtsAmount: branchResults.reduce((s, r) => s + (r.summary.totalBadDebtsAmount || 0), 0)
                }
              };
            })();

        const pendingList = result.followUps.map(f => ({
          id: f.id || f._id,
          loanNumber: f.loanNumber,
          customerName: f.customerName,
          groupName: f.groupName,
          collectionDay: f.collectionDay,
          repaymentFrequency: f.repaymentFrequency || (f.collectionDay === 'MONTHLY' ? 'MONTHLY' : 'WEEKLY'),
          phone: f.customerPhone,
          nomineePhone: f.nomineePhone || '-',
          overdueWeeks: f.overdueWeeks,
          actualPending: f.actualPending,
          customerKnown: f.customerKnown || f.actualPending,
          collector: f.staffName || 'Staff',
          remarks: f.remarks || 'Pending field follow-up',
          status: f.status
        }));

        const totalOverdueAmount = result.summary.totalActualPending;
        const highRiskCount = result.followUps.filter(p => typeof p.overdueWeeks === 'number' && p.overdueWeeks >= 3).length;

        return {
          success: true,
          summary: {
            totalBorrowers: pendingList.length,
            totalOverdueAmount,
            totalActualPending: result.summary.totalActualPending,
            totalBalancePending: result.summary.totalBalancePending,
            totalCustomerKnown: result.summary.totalCustomerKnown || 0,
            totalSavings: result.summary.totalSavings,
            totalOverdueCount: result.summary.totalOverdueCount || 0,
            totalLiveOdCount: result.summary.totalLiveOdCount || 0,
            totalClosedOdCount: result.summary.totalClosedOdCount || 0,
            totalBadDebtsCount: result.summary.totalBadDebtsCount || 0,
            totalBadDebtsAmount: result.summary.totalBadDebtsAmount || 0,
            highRiskCount
          },
          pendingList
        };
      }
    );

    res.json(payload);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/pending-emi/export', async (req: Request, res: Response) => {
  try {
    const branchId = resolveBranchId(req, req.query.branchId);
    const allowedBranchIds = !branchId ? await getAllowedReportBranchIds(req) : undefined;
    const buffer = await ReportService.generatePendingEmiReport({
      branchId,
      allowedBranchIds,
      collectionDay: req.query.collectionDay as string,
      staffId: req.query.staffId as string,
      status: req.query.status as string,
      search: req.query.search as string,
      startDate: req.query.startDate as string,
      endDate: req.query.endDate as string
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const filename = req.query.startDate && req.query.endDate
      ? `pending_emi_${req.query.startDate}_to_${req.query.endDate}.xlsx`
      : `pending_emi_report_${Date.now()}.xlsx`;
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ==========================================
// 5. PROFIT AND LOSS (JSON & EXCEL)
// ==========================================
router.get('/profit-loss', async (req: Request, res: Response) => {
  try {
    const branchId = resolveBranchId(req, req.query.branchId);
    const allowedBranchIds = !branchId ? await getAllowedReportBranchIds(req) : undefined;
    const startDate = req.query.startDate as string;
    const endDate = req.query.endDate as string;
    if (!isValidOptionalDateParam(startDate) || !isValidOptionalDateParam(endDate)) {
      res.status(400).json({ success: false, message: 'Invalid startDate or endDate query parameter' });
      return;
    }
    const staffId = req.query.staffId as string;
    const status = req.query.status as string;

    const payload = await getOrCacheReportJson(
      req,
      `${branchId || 'ALL'}:${allowedBranchIds?.join(',') || ''}:${startDate || ''}:${endDate || ''}:${staffId || ''}:${status || ''}`,
      async () => {
        const data = await ReportService.compileProfitLossData({
          branchId,
          allowedBranchIds,
          startDate,
          endDate,
          staffId,
          status,
          forceRefresh: req.headers['x-force-refresh'] === '1'
        });

        return {
          success: true,
          branchName: data.branchName,
          periodLabel: data.periodLabel,
          maxWeeks: data.maxWeeks,
          weekMode: (data as any).weekMode,
          weekRanges: (data as any).weekRanges,
          revenue: data.summary.revenue,
          expenses: data.summary.expenses,
          netProfit: data.summary.netProfit,
          profitMargin: data.summary.profitMargin,
          summary: data.summary,
          totals: data.totals,
          pnlRows: data.pnlRows,
          expenseRows: data.expenseRows
        };
      }
    );

    res.json(payload);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/profit-loss/export', async (req: Request, res: Response) => {
  try {
    const branchId = resolveBranchId(req, req.query.branchId);
    const allowedBranchIds = !branchId ? await getAllowedReportBranchIds(req) : undefined;
    const startDate = req.query.startDate as string;
    const endDate = req.query.endDate as string;
    if (!isValidOptionalDateParam(startDate) || !isValidOptionalDateParam(endDate)) {
      res.status(400).json({ success: false, message: 'Invalid startDate or endDate query parameter' });
      return;
    }
    const buffer = await ReportService.generateProfitLossReport({
      branchId,
      allowedBranchIds,
      startDate,
      endDate,
      staffId: req.query.staffId as string,
      status: req.query.status as string,
      mode: req.query.mode as 'LIVE' | 'OVERDUE' | 'ALL',
      dayFilter: req.query.dayFilter as string,
      search: req.query.search as string,
      expenseCategory: req.query.expenseCategory as string,
      expenseSearch: req.query.expenseSearch as string,
      sortBy: req.query.sortBy as string,
      sortDir: req.query.sortDir as 'asc' | 'desc' | undefined
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const filename = startDate && endDate
      ? `profit_loss_${startDate}_to_${endDate}.xlsx`
      : `profit_loss_${Date.now()}.xlsx`;
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/expenses/export', async (req: Request, res: Response) => {
  try {
    const branchId = resolveBranchId(req, req.query.branchId);
    const allowedBranchIds = !branchId ? await getAllowedReportBranchIds(req) : undefined;
    const startDate = req.query.startDate as string;
    const endDate = req.query.endDate as string;
    if (!isValidOptionalDateParam(startDate) || !isValidOptionalDateParam(endDate)) {
      res.status(400).json({ success: false, message: 'Invalid startDate or endDate query parameter' });
      return;
    }
    const buffer = await ReportService.generateExpensesReport({
      branchId,
      allowedBranchIds,
      startDate,
      endDate,
      staffId: req.query.staffId as string,
      expenseCategory: req.query.expenseCategory as string,
      expenseSearch: req.query.expenseSearch as string,
      search: req.query.search as string
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const filename = startDate && endDate
      ? `expenses_${startDate}_to_${endDate}.xlsx`
      : `expenses_${Date.now()}.xlsx`;
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ==========================================
// 6. BRANCH WISE REPORTS (JSON & EXCEL)
// ==========================================
router.get('/branch-wise', async (req: Request, res: Response) => {
  try {
    const allowedBranchIds = await getAllowedReportBranchIds(req);
    const payload = await getOrCacheReportJson(
      req,
      `${allowedBranchIds.join(',')}`,
      async () => {
        const { branches: branchStats, consolidated } = await ReportService.getBranchWiseSummaryData(allowedBranchIds);
        return {
          success: true,
          branches: branchStats,
          consolidated
        };
      }
    );

    res.json(payload);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/branch-wise/export', async (req: Request, res: Response) => {
  try {
    const allowedBranchIds = await getAllowedReportBranchIds(req);
    const buffer = await ReportService.generateBranchWiseReport(allowedBranchIds);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename=branch_wise_report_${Date.now()}.xlsx`);
    res.send(buffer);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Legacy Excel Export Endpoints (Preserved for compatibility)
router.get('/collections/export', async (req: Request, res: Response) => {
  try {
    const branchId = resolveBranchId(req, req.query.branchId);
    const allowedBranchIds = !branchId ? await getAllowedReportBranchIds(req) : undefined;
    const buffer = await ReportService.generateCollectionReport({
      branchId,
      allowedBranchIds,
      date: req.query.date as string,
      startDate: req.query.startDate as string,
      endDate: req.query.endDate as string,
      staffId: req.query.staffId as string,
      status: req.query.status as string,
      mode: req.query.mode as 'LIVE' | 'OVERDUE' | 'ALL',
      collectionDay: req.query.collectionDay as string
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename=collections_report_${Date.now()}.xlsx`);
    res.send(buffer);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/portfolio/export', async (req: Request, res: Response) => {
  try {
    const branchId = resolveBranchId(req, req.query.branchId);
    const allowedBranchIds = !branchId ? await getAllowedReportBranchIds(req) : undefined;
    const buffer = await ReportService.generateLoanPortfolioReport({
      branchId,
      allowedBranchIds,
      staffId: req.query.staffId as string,
      status: req.query.status as string,
      collectionDay: req.query.collectionDay as string,
      search: req.query.search as string
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename=loan_portfolio_${Date.now()}.xlsx`);
    res.send(buffer);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/pending/export', async (req: Request, res: Response) => {
  try {
    const branchId = resolveBranchId(req, req.query.branchId);
    const allowedBranchIds = !branchId ? await getAllowedReportBranchIds(req) : undefined;
    const buffer = await ReportService.generatePendingReport({
      branchId,
      allowedBranchIds,
      collectionDay: req.query.collectionDay as string,
      staffId: req.query.staffId as string,
      status: req.query.status as string,
      search: req.query.search as string,
      startDate: req.query.startDate as string,
      endDate: req.query.endDate as string
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename=pending_report_${Date.now()}.xlsx`);
    res.send(buffer);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/cashbook/export', async (req: Request, res: Response) => {
  try {
    const branchId = resolveBranchId(req, req.query.branchId);
    const allowedBranchIds = !branchId ? await getAllowedReportBranchIds(req) : undefined;
    const buffer = await ReportService.generateCashbookReport({
      branchId,
      allowedBranchIds,
      date: req.query.date as string,
      startDate: req.query.startDate as string,
      endDate: req.query.endDate as string
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename=cashbook_ledger_${Date.now()}.xlsx`);
    res.send(buffer);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
