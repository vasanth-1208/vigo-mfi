import { Router, Request, Response } from 'express';
import { Customer } from '../models/Customer';
import { Loan } from '../models/Loan';
import { Installment } from '../models/Installment';
import { Group } from '../models/Group';
import { authenticate } from '../middleware/auth';
import { assertBranchActionPermission, enforceBranchScope } from '../middleware/roles';
import { getCachedActiveBranches, attachBranchRef, findTenantForId, mapAcrossBranches, resolveScopedBranchId } from '../utils/branchScope';
import { withTenant } from '../config/tenantContext';
import { getUserPagePermission, hasMinPermission } from '../utils/permissions';
import { isLastInstallmentCrossed } from '../utils/loanStatus';
import { buildCustomerIdSearchRegex, buildLoanNumberSearchRegex } from '../utils/loanNumberSearch';
import { onDashboardCacheInvalidate } from './dashboardRoutes';

const router = Router();

const RELOAN_BASE_CACHE_TTL_MS = process.env.NODE_ENV === 'test' ? 0 : 2 * 60 * 1000;
const reloanBaseCache = new Map<
  string,
  {
    dateKey: string;
    expiresAt: number;
    customers: any[];
    instStatsByLoan: Map<string, any>;
    loansByCust: Map<string, any[]>;
    groupById: Map<string, any>;
    badDebtInstLoanIds: Set<string>;
  }
>();

onDashboardCacheInvalidate((branchId) => {
  if (!branchId) {
    reloanBaseCache.clear();
  } else {
    reloanBaseCache.delete(String((branchId as any)?._id || branchId));
  }
});

router.use(authenticate);
router.use(enforceBranchScope);

const MANAGER_ROLES = new Set(['MAIN_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER']);

const canViewReloansOnBranch = (user: any, branchId: any): boolean => {
  if (!user) return false;
  if (user.role === 'MAIN_ADMIN') return true;
  return hasMinPermission(getUserPagePermission(user, 'reloans', branchId), 'VIEW');
};

// GET /api/reloans - Customers eligible for next loan (Closed OR active LIVE with <= maxWeeks balance weeks left)
router.get('/', async (req: Request, res: Response) => {
  try {
    const {
      branchId,
      view = 'ELIGIBLE',
      stage = 'ALL',
      maxWeeks = '10',
      collectionDay = 'ALL',
      staffId = 'ALL',
      search = ''
    } = req.query;

    const maxWeeksNum = Math.min(52, Math.max(1, parseInt(String(maxWeeks), 10) || 10));
    const viewStr = String(view || 'ELIGIBLE').toUpperCase();
    const stageStr = String(stage || 'ALL').toUpperCase();
    const dayFilter = String(collectionDay || 'ALL').toUpperCase();
    const staffFilter = String(staffId || 'ALL');
    const searchLower = String(search || '').trim().toLowerCase();

    const scopedBranch = resolveScopedBranchId(req, branchId, 'reloans');

    if (branchId && branchId !== 'ALL' && branchId !== 'undefined' && !canViewReloansOnBranch(req.user, branchId)) {
      res.status(403).json({ success: false, message: 'Forbidden: Missing permission to view reloan pipeline' });
      return;
    }

    const activeBranches = scopedBranch ? [] : await getCachedActiveBranches();
    if (!scopedBranch && activeBranches.length > 0 && req.user?.role !== 'MAIN_ADMIN') {
      const hasAnyAccess = activeBranches.some((b) => canViewReloansOnBranch(req.user, b._id));
      if (!hasAnyAccess) {
        res.status(403).json({ success: false, message: 'Forbidden: Missing permission to view reloan pipeline' });
        return;
      }
    }

    const todayKey = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
    const todayStart = new Date(`${todayKey}T00:00:00.000Z`);

    let readyClosedCount = 0;
    let finishingSoonCount = 0;
    let hiddenCount = 0;

    const perBranchResults = await mapAcrossBranches(scopedBranch, async (branch) => {
      if (branch._id && !canViewReloansOnBranch(req.user, branch._id)) {
        return [];
      }

      const bCacheKey = branch._id ? String(branch._id) : 'ALL';
      const nowMs = Date.now();
      const cachedBase = RELOAN_BASE_CACHE_TTL_MS > 0 ? reloanBaseCache.get(bCacheKey) : undefined;

      let customers: any[];
      let instStatsByLoan: Map<string, any>;
      let loansByCust: Map<string, any[]>;
      let groupById: Map<string, any>;
      let badDebtInstLoanIds: Set<string>;

      if (cachedBase && cachedBase.dateKey === todayKey && cachedBase.expiresAt > nowMs) {
        customers = cachedBase.customers;
        instStatsByLoan = cachedBase.instStatsByLoan;
        loansByCust = cachedBase.loansByCust;
        groupById = cachedBase.groupById;
        badDebtInstLoanIds = cachedBase.badDebtInstLoanIds;
      } else {
        const bQuery: any = branch._id ? { branchId: branch._id } : {};
        const [fetchedCustomers, allLoans, allGroups, badDebtLoanIdsRaw] = await Promise.all([
          Customer.find(bQuery)
            .select('customerId name phone area branchId activeGroupId status noReloan noReloanReason noReloanByName noReloanAt')
            .lean(),
          Loan.find(bQuery)
            .select('customerId groupId loanNumber cycle productType principal interestAmount savingsAmount totalPayable tenureWeeks status outstandingTotal totalPaid disbursedDate closedDate lastPaymentDate collectionDay repaymentFrequency assignedStaffId assignedStaffName interestDiscount earlyClosed createdAt')
            .sort({ disbursedDate: -1, createdAt: -1 })
            .lean(),
          Group.find(bQuery)
            .select('_id name groupCode collectionDay staffId staffName cycle area headName leaderName totalMembers status')
            .lean(),
          Installment.find({ ...bQuery, status: 'BAD_DEBT' }).distinct('loanId')
        ]);

        groupById = new Map<string, any>((allGroups as any[]).map((g: any) => [String(g._id), g]));
        badDebtInstLoanIds = new Set<string>((badDebtLoanIdsRaw || []).map((id: any) => String(id)));

        loansByCust = new Map<string, any[]>();
        for (const l of allLoans as any[]) {
          const cid = String(l.customerId?._id || l.customerId || '');
          if (!cid) continue;
          if (!loansByCust.has(cid)) loansByCust.set(cid, []);
          loansByCust.get(cid)!.push(l);
        }

        // Only aggregate installments for open loans + latest closed loan lacking tenure/dates (skips historical prior cycles)
        const unDisbursedSet = new Set(['DRAFT', 'SUBMITTED', 'APPROVED', 'PENDING_VERIFICATION', 'VERIFIED']);
        const neededLoanIds: any[] = [];
        for (const [, cLoans] of loansByCust) {
          let hasOpen = false;
          let firstClosed: any = null;
          for (const l of cLoans) {
            if (l.status === 'REJECTED' || unDisbursedSet.has(l.status)) continue;
            const isClosed =
              l.status === 'CLOSED' ||
              l.status === 'SETTLED' ||
              (l.status !== 'BAD_DEBT' && Number(l.outstandingTotal || 0) <= 0);
            if (!isClosed) {
              hasOpen = true;
              neededLoanIds.push(l._id);
            } else if (!firstClosed) {
              firstClosed = l;
            }
          }
          if (!hasOpen && firstClosed && (!firstClosed.tenureWeeks || (!firstClosed.lastPaymentDate && !firstClosed.closedDate))) {
            neededLoanIds.push(firstClosed._id);
          }
        }

        const instStatsAgg = neededLoanIds.length > 0
          ? await Installment.aggregate([
              { $match: { loanId: { $in: neededLoanIds } } },
              {
                $group: {
                  _id: '$loanId',
                  totalInsts: { $sum: 1 },
                  paidInsts: { $sum: { $cond: [{ $eq: ['$status', 'PAID'] }, 1, 0] } },
                  unpaidInsts: {
                    $sum: {
                      $cond: [
                        {
                          $and: [
                            { $ne: ['$status', 'PAID'] },
                            { $ne: ['$status', 'WAIVED'] },
                            { $gt: [{ $ifNull: ['$balanceAmount', 0] }, 0] }
                          ]
                        },
                        1,
                        0
                      ]
                    }
                  },
                  overduePastDueCount: {
                    $sum: {
                      $cond: [
                        {
                          $and: [
                            { $gt: [{ $ifNull: ['$balanceAmount', 0] }, 0] },
                            {
                              $or: [
                                { $eq: ['$status', 'OVERDUE'] },
                                { $eq: ['$status', 'BAD_DEBT'] },
                                { $lt: ['$dueDate', todayStart] }
                              ]
                            }
                          ]
                        },
                        1,
                        0
                      ]
                    }
                  },
                  hasBadDebtInst: { $max: { $cond: [{ $eq: ['$status', 'BAD_DEBT'] }, 1, 0] } },
                  maxDueDate: { $max: '$dueDate' },
                  lastPaidDate: { $max: '$paidDate' }
                }
              }
            ])
          : [];

        instStatsByLoan = new Map<string, any>(
          instStatsAgg.map((row: any) => [String(row._id), row])
        );

        customers = fetchedCustomers as any[];
        if (RELOAN_BASE_CACHE_TTL_MS > 0) {
          reloanBaseCache.set(bCacheKey, {
            dateKey: todayKey,
            expiresAt: Date.now() + RELOAN_BASE_CACHE_TTL_MS,
            customers,
            instStatsByLoan,
            loansByCust,
            groupById,
            badDebtInstLoanIds
          });
        }
      }

      const resolveGrp = (ref: any) => {
        if (!ref) return null;
        if (typeof ref === 'object' && ref.name) return ref;
        return groupById.get(String(ref._id || ref)) || null;
      };

      const items: any[] = [];
      for (const cust of customers as any[]) {
        const cid = String(cust._id);
        const custLoans = loansByCust.get(cid) || [];
        const isHidden = Boolean(cust.noReloan);

        if (custLoans.length === 0) {
          if (isHidden && (viewStr === 'HIDDEN' || viewStr === 'ALL')) {
            hiddenCount++;
            items.push({
              customer: attachBranchRef({ ...cust, _id: cid }, branch),
              stage: 'CLOSED',
              balanceWeeks: 0,
              totalWeeks: 0,
              paidWeeks: 0,
              loan: null,
              group: resolveGrp(cust.activeGroupId),
              trackStatus: 'CLEAN',
              overdueWeeksCount: 0,
              lastCollectedDate: null,
              nextSuggestedCycle: 1,
              isHidden: true
            });
          }
          continue;
        }

        // Skip customers who already have an un-disbursed renewal / pending loan application
        const unDisbursedStatuses = ['DRAFT', 'SUBMITTED', 'APPROVED', 'PENDING_VERIFICATION', 'VERIFIED'];
        const hasPendingApp = custLoans.some((l: any) => unDisbursedStatuses.includes(l.status));
        if (hasPendingApp && !(isHidden && viewStr === 'HIDDEN')) {
          continue;
        }

        const openLoans = custLoans.filter(
          (l: any) => !['CLOSED', 'SETTLED', 'REJECTED', ...unDisbursedStatuses].includes(l.status) &&
            (Number(l.outstandingTotal || 0) > 0 || l.status === 'BAD_DEBT')
        );
        const closedLoans = custLoans.filter(
          (l: any) => l.status === 'CLOSED' || l.status === 'SETTLED' || (l.status !== 'REJECTED' && ![...unDisbursedStatuses, 'BAD_DEBT'].includes(l.status) && Number(l.outstandingTotal || 0) <= 0)
        );

        let itemStage: 'CLOSED' | 'FINISHING' | null = null;
        let refLoan: any = null;
        let balanceWeeks = 0;
        let totalWeeks = 0;
        let paidWeeks = 0;
        let overdueWeeksCount = 0;
        let lastCollectedDate: Date | null = null;
        let trackStatus: 'CLEAN' | 'EARLY_SETTLED' | 'DELAYED' | 'BAD_HISTORY' = 'CLEAN';

        const hasBadOpenLoan = openLoans.some((ol: any) => {
          const st = instStatsByLoan.get(String(ol._id));
          return (
            ol.status === 'BAD_DEBT' ||
            ol.status === 'CLOSED_OD' ||
            Boolean(st?.hasBadDebtInst) ||
            isLastInstallmentCrossed(st?.maxDueDate || null, todayKey)
          );
        });

        let handledOpenLoan = false;
        if (openLoans.length > 0 && !hasBadOpenLoan) {
          for (const candidateOpen of openLoans) {
            const st = instStatsByLoan.get(String(candidateOpen._id));
            const totW = st?.totalInsts || Number(candidateOpen.tenureWeeks || 0);
            const paidW = st?.paidInsts || 0;
            const balW = st ? Number(st.unpaidInsts || 0) : Math.max(0, totW - paidW);
            const odW = st ? Number(st.overduePastDueCount || 0) : 0;
            if (balW === 0 || balW <= maxWeeksNum) {
              refLoan = candidateOpen;
              itemStage = balW === 0 ? 'CLOSED' : 'FINISHING';
              totalWeeks = totW;
              paidWeeks = paidW;
              balanceWeeks = balW;
              overdueWeeksCount = odW;
              lastCollectedDate = candidateOpen.lastPaymentDate || st?.lastPaidDate || null;
              handledOpenLoan = true;
              break;
            }
          }
        }

        if (handledOpenLoan && refLoan) {
          if (custLoans.some((l: any) => l.status === 'BAD_DEBT' || l.status === 'CLOSED_OD')) {
            trackStatus = 'BAD_HISTORY';
          } else if (overdueWeeksCount > 0) {
            trackStatus = 'DELAYED';
          }
        } else if (openLoans.length === 0 && closedLoans.length > 0) {
          refLoan = closedLoans[0];
          const st = instStatsByLoan.get(String(refLoan._id));
          totalWeeks = st?.totalInsts || Number(refLoan.tenureWeeks || 0);
          paidWeeks = st ? Number(st.paidInsts || 0) : totalWeeks;
          balanceWeeks = 0;
          lastCollectedDate = refLoan.lastPaymentDate || st?.lastPaidDate || refLoan.closedDate || refLoan.disbursedDate || null;
          itemStage = 'CLOSED';

          const hadBadHistory = custLoans.some((l: any) =>
            l.status === 'BAD_DEBT' ||
            badDebtInstLoanIds.has(String(l._id)) ||
            Boolean(instStatsByLoan.get(String(l._id))?.hasBadDebtInst)
          );
          if (hadBadHistory) {
            trackStatus = 'BAD_HISTORY';
          } else if (Boolean(refLoan.earlyClosed) || Number(refLoan.interestDiscount || 0) > 0) {
            trackStatus = 'EARLY_SETTLED';
          }
        } else if (openLoans.length > 0 && isHidden && (viewStr === 'HIDDEN' || viewStr === 'ALL')) {
          const primaryOpen = openLoans[0];
          const st = instStatsByLoan.get(String(primaryOpen._id));
          refLoan = primaryOpen;
          itemStage = primaryOpen.status === 'BAD_DEBT' ? 'CLOSED' : 'FINISHING';
          totalWeeks = st?.totalInsts || Number(primaryOpen.tenureWeeks || 0);
          paidWeeks = st?.paidInsts || 0;
          balanceWeeks = st ? Number(st.unpaidInsts || 0) : 0;
          overdueWeeksCount = st ? Number(st.overduePastDueCount || 0) : 0;
          lastCollectedDate = primaryOpen.lastPaymentDate || st?.lastPaidDate || null;
          trackStatus = hasBadOpenLoan ? 'BAD_HISTORY' : (overdueWeeksCount > 0 ? 'DELAYED' : 'CLEAN');
        }

        if (!itemStage || !refLoan) continue;

        if (isHidden) {
          hiddenCount++;
        } else {
          if (itemStage === 'CLOSED') readyClosedCount++;
          else if (itemStage === 'FINISHING') finishingSoonCount++;
        }

        if (viewStr === 'ELIGIBLE' && isHidden) continue;
        if (viewStr === 'HIDDEN' && !isHidden) continue;
        if (stageStr === 'CLOSED' && itemStage !== 'CLOSED') continue;
        if (stageStr === 'FINISHING' && itemStage !== 'FINISHING') continue;

        const grpObj = resolveGrp(refLoan.groupId) || resolveGrp(cust.activeGroupId) || null;
        const effectiveDay = String(refLoan.collectionDay || grpObj?.collectionDay || '').toUpperCase();
        if (dayFilter !== 'ALL' && effectiveDay !== dayFilter) continue;

        const assignedStaffId = String(refLoan.assignedStaffId || grpObj?.staffId || '');
        const assignedStaffName = String(refLoan.assignedStaffName || grpObj?.staffName || '');
        if (staffFilter !== 'ALL' && assignedStaffId !== staffFilter) continue;

        if (searchLower) {
          const rawSearchStr = String(search || '').trim();
          const loanSearchRegex = buildLoanNumberSearchRegex(rawSearchStr);
          const custIdSearchRegex = buildCustomerIdSearchRegex(rawSearchStr);
          const matchesSearch =
            (cust.name || '').toLowerCase().includes(searchLower) ||
            (cust.customerId || '').toLowerCase().includes(searchLower) ||
            custIdSearchRegex.test(cust.customerId || '') ||
            (cust.phone || '').toLowerCase().includes(searchLower) ||
            (cust.area || '').toLowerCase().includes(searchLower) ||
            (cust.nomineeName || '').toLowerCase().includes(searchLower) ||
            (cust.nomineePhone || '').toLowerCase().includes(searchLower) ||
            (refLoan.loanNumber || '').toLowerCase().includes(searchLower) ||
            loanSearchRegex.test(refLoan.loanNumber || '') ||
            (grpObj?.name || '').toLowerCase().includes(searchLower) ||
            String(grpObj?.groupCode || '').includes(searchLower) ||
            assignedStaffName.toLowerCase().includes(searchLower);
          if (!matchesSearch) continue;
        }

        const maxCycle = custLoans.reduce((m: number, l: any) => Math.max(m, Number(l.cycle || 0)), 0);
        const nextSuggestedCycle = Math.max(custLoans.length + 1, maxCycle + 1);

        items.push({
          customer: attachBranchRef({ ...cust, _id: cid }, branch),
          stage: itemStage,
          balanceWeeks,
          totalWeeks,
          paidWeeks,
          overdueWeeksCount,
          trackStatus,
          lastCollectedDate,
          nextSuggestedCycle,
          isHidden,
          assignedStaffId,
          assignedStaffName,
          group: grpObj,
          loan: {
            _id: refLoan._id,
            loanNumber: refLoan.loanNumber,
            principal: Number(refLoan.principal || 0),
            outstandingTotal: Number(refLoan.outstandingTotal || 0),
            totalPaid: Number(refLoan.totalPaid || 0),
            cycle: Number(refLoan.cycle || 1),
            status: refLoan.status,
            productType: refLoan.productType || 'CUSTOM',
            collectionDay: effectiveDay,
            repaymentFrequency: refLoan.repaymentFrequency || (effectiveDay === 'MONTHLY' ? 'MONTHLY' : 'WEEKLY'),
            interestDiscount: Number(refLoan.interestDiscount || 0),
            earlyClosed: Boolean(refLoan.earlyClosed)
          }
        });
      }

      return items;
    });

    const records = perBranchResults.flat().sort((a, b) => {
      if (a.balanceWeeks !== b.balanceWeeks) return a.balanceWeeks - b.balanceWeeks;
      const aTs = a.lastCollectedDate ? new Date(a.lastCollectedDate).getTime() : 0;
      const bTs = b.lastCollectedDate ? new Date(b.lastCollectedDate).getTime() : 0;
      if (aTs !== bTs) return bTs - aTs;
      return String(a.customer?.name || '').localeCompare(String(b.customer?.name || ''));
    });

    res.json({
      success: true,
      maxWeeks: maxWeeksNum,
      summary: {
        readyClosedCount,
        finishingSoonCount,
        totalEligibleCount: readyClosedCount + finishingSoonCount,
        hiddenCount
      },
      records
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// PATCH /api/reloans/customers/:customerId/no-reloan - Manager & Upper only: mark or unhide No-Reloan status
router.patch('/customers/:customerId/no-reloan', async (req: Request, res: Response) => {
  try {
    const role = req.user?.role || '';
    if (!MANAGER_ROLES.has(role)) {
      res.status(403).json({
        success: false,
        message: 'Only Branch Manager, Branch Admin, or Main Admin can mark or unhide No-Reloan status'
      });
      return;
    }

    const located = await findTenantForId<any>(() => Customer.findById(req.params.customerId));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Customer not found' });
      return;
    }

    const customer: any = located.doc;
    if (
      role !== 'MAIN_ADMIN' &&
      !assertBranchActionPermission(req, res, 'reloans', 'EDIT', customer.branchId)
    ) {
      return;
    }

    const nextFlag = Boolean(req.body?.noReloan);
    const reason = String(req.body?.reason || '').trim();

    customer.noReloan = nextFlag;
    customer.noReloanReason = nextFlag ? (reason || 'Marked as Do Not Give Reloan') : '';
    customer.noReloanBy = nextFlag ? (req.user?.id || req.user?._id || null) : null;
    customer.noReloanByName = nextFlag ? (req.user?.name || req.user?.username || 'Manager') : '';
    customer.noReloanAt = nextFlag ? new Date() : null;
    await withTenant(located.tenant, () => customer.save());
    reloanBaseCache.delete(String(customer.branchId || ''));

    res.json({
      success: true,
      message: nextFlag ? `${customer.name} marked as No Reloan (hidden)` : `${customer.name} restored to Reloan Eligible list`,
      customer: {
        _id: customer._id,
        customerId: customer.customerId,
        name: customer.name,
        noReloan: customer.noReloan,
        noReloanReason: customer.noReloanReason,
        noReloanByName: customer.noReloanByName,
        noReloanAt: customer.noReloanAt
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
