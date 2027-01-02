import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { invalidateLedgerAndDashboardQueries } from '../utils/queryInvalidation';
import {
  Calendar,
  CheckCircle2,
  Search,
  HandCoins,
  Coins,
  AlertCircle,
  Clock,
  Phone,
  ArrowRight,
  FolderTree,
  Users,
  ChevronUp,
  ChevronDown,
  Building2,
  Wallet,
  Save,
  X,
  SlidersHorizontal,
  RotateCcw,
  Undo2,
  FastForward,
  WifiOff,
  Wifi,
  CloudUpload,
  CloudDownload,
  AlertTriangle,
  Trash2,
  MapPin,
  Navigation,
  Loader2,
  ShieldAlert,
  Lock
} from 'lucide-react';
import { api, isOfflineOrNetworkError } from '../services/api';
import { useBranch, useAuth } from '../context/appContexts';
import { usePagePermission } from '../hooks/usePagePermission';
import { extractBranchId, getPageCapabilities } from '../utils/permissions';
import { GlassStatCardSkeleton } from '../components/GlassStatCardSkeleton';
import { MemoFreeze } from '../components/MemoFreeze';
import { CustomerContactActions } from '../components/CustomerContactActions';
import { GlassTableSkeleton } from '../components/GlassTableSkeleton';
import { DateInputWithArrows } from '../components/DateInputWithArrows';
import { SortableTh } from '../components/SortableTh';
import { useProgressiveRender } from '../utils/useProgressiveRender';
import { sortRowsByKey, SortDirection, SortState } from '../utils/tableSort';
import { formatShortLoanNumber, matchesCustomerIdSearch, matchesGroupCodeSearch, matchesLoanNumberSearch } from '../utils/loanNumber';
import {
  addManyToOutbox,
  addToOutbox,
  generateClientMutationId,
  getOfflineMeta,
  getOutboxItems,
  OfflineCollectionItem,
  OUTBOX_CHANGED_EVENT,
  PREFETCH_UPDATED_EVENT,
  removeOutboxItem
} from '../utils/offlineDb';
import { formatCollectedDateTime, getIstDateString, getLocalDateString } from '../utils/dateUtils';
import { useScopedState, useUrlRouteDate } from '../hooks/useScopedState';
import { formatMonthlyScheduleLabel, getInstallmentUnits, isMonthlyLoan } from '../utils/scheduleLabel';
import {
  buildGoogleMapsUrl,
  captureStrictCollectionLocation,
  CapturedLocation,
  getGpsStatus,
  GpsDeviceStatus,
  isValidLatLng,
  promptGpsErrorCard,
  promptOpenMapsCard,
  refreshGpsStatus,
  requestEnableGps,
  subscribeGpsStatus
} from '../utils/location';
import {
  prefetchStaffRoutesForOffline,
  resolveConflictApplyNextWeek,
  resolveConflictDiscard,
  syncOfflineOutbox
} from '../utils/offlineSync';
import { uiConfirm, uiPrompt, uiAlert } from '../utils/uiConfirm';

const WEEKLY_DAYS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
const DAYS = [...WEEKLY_DAYS, 'MONTHLY'];
const EMPTY_OPTIMISTIC_LOANS: Record<string, { amount: number; time: number; collectionDate?: string }> = {};
const EMPTY_EXPANDED_GROUPS: Record<string, boolean> = {};

const getDayNameFromDate = (dateStr: string): string => {
  const dayNames = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
  const parts = dateStr.split('-');
  if (parts.length === 3) {
    const d = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
    return dayNames[d.getDay()] || 'MONDAY';
  }
  return 'MONDAY';
};

const findDenomStaffMatch = (rawName: string, candidates: Array<{ id?: string; name: string }>) => {
  const rawClean = (rawName || '').toUpperCase().trim();
  if (!rawClean) return null;
  const exact = candidates.find(candidate => candidate.name.toUpperCase().trim() === rawClean);
  if (exact) return exact;
  const firstMatches = candidates.filter(candidate => {
    const cClean = candidate.name.toUpperCase().trim();
    const cParts = cClean.split(/\s+/);
    const rParts = rawClean.split(/\s+/);
    return cParts.length > 1 && rParts.length === 1 && cParts[0] === rawClean;
  });
  return firstMatches.length === 1 ? firstMatches[0] : null;
};

interface OfflineOutboxContext {
  activeUserId: string;
  userName: string;
  activeBranchId: string;
  selectedDay: string;
  entryCollectionDate: string;
  dailySheetUpdatedAt?: number;
}

const createOfflineOutboxItem = (
  variables: any,
  ctx: OfflineOutboxContext
): OfflineCollectionItem => {
  const nowTs = Date.now();
  const m = variables._offlineMeta?.member || {};
  const groupObj = variables._offlineMeta?.group || {};
  const parsedAmt = parseFloat(variables.amount);
  return {
    clientMutationId: variables.clientMutationId || generateClientMutationId(),
    userId: ctx.activeUserId,
    userName: ctx.userName || 'Staff',
    branchId: ctx.activeBranchId,
    groupId: String(groupObj._id || m.groupId || ''),
    groupName: groupObj.name || variables._offlineMeta?.groupName || 'Route Group',
    loanId: String(variables.loanId),
    loanNumber: m.loanNumber || variables._offlineMeta?.loanNumber || '',
    customerId: m.customer?._id ? String(m.customer._id) : undefined,
    customerName: m.customer?.name || variables._offlineMeta?.customerName || 'Customer',
    installmentId: variables.installmentId ? String(variables.installmentId) : undefined,
    installmentNumber: variables._offlineMeta?.installmentNumber ?? m.installmentNumber,
    expectedInstallmentBalance:
      variables._offlineMeta?.expectedInstallmentBalance ?? (m.expectedAmount || undefined),
    amount: isNaN(parsedAmt) ? 0 : parsedAmt,
    paymentMethod: 'CASH',
    weekday: variables.weekday || ctx.selectedDay,
    collectionDate: variables.collectionDate || ctx.entryCollectionDate,
    actionType: variables._offlineMeta?.actionType || 'COLLECT',
    remarks: variables.remarks || '',
    recordedAtClient: nowTs,
    syncedSnapshotAt: ctx.dailySheetUpdatedAt || nowTs,
    status: 'PENDING',
    ...(variables.collectionLocation ? { collectionLocation: variables.collectionLocation } : {})
  };
};

const getTodayWeekday = (): string => {
  const todayName = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    weekday: 'long'
  })
    .format(new Date())
    .toUpperCase();
  return todayName || 'MONDAY';
};

const getTodayDateString = () => getIstDateString();

type PayInstallmentChoice = {
  key: string;
  kind: 'PRIOR_SINGLE' | 'ALL_PRIOR_PENDING' | 'THIS_WEEK';
  title: string;
  badgeText: string;
  badgeTone: 'rose' | 'amber' | 'orange' | 'sky';
  installmentId?: string;
  installmentNumber?: number;
  dueDate?: string;
  expectedAmount: number;
  paidAmount: number;
  balanceAmount: number;
  targetInstallmentOnly: boolean;
  remarks: string;
  paidPreviousPending: boolean;
  disabledOffline?: boolean;
};

const toRouteIstKey = (dt?: any): string => {
  if (!dt) return '';
  const d = new Date(dt);
  if (isNaN(d.getTime())) return '';
  return new Date(d.getTime() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
};

const formatChoiceDueDate = (dt?: any): string => {
  const key = toRouteIstKey(dt);
  if (!key) return '-';
  const [y, m, d] = key.split('-');
  return y && m && d ? `${d}/${m}/${y}` : key;
};

const isClosedOdMemberRow = (m: any): boolean =>
  Boolean(m?.isLastInstallmentCrossed || m?.overdueType === 'CLOSED_OD' || m?.installmentStatus === 'CLOSED_OD');

const getMemberDueAmountForMode = (m: any, mode: 'LIVE' | 'OVERDUE' | 'ALL'): number => {
  if (mode === 'OVERDUE' || (mode === 'ALL' && isClosedOdMemberRow(m))) {
    return Number(m?.totalOverdueDue ?? m?.expectedAmount ?? 0);
  }
  return Number(m?.routeRemaining ?? m?.expectedAmount ?? 0);
};

const getMemberExpectedDisplayForMode = (
  m: any,
  mode: 'LIVE' | 'OVERDUE' | 'ALL',
  isCurrentPeriodPaid = false
): number => {
  if (mode === 'OVERDUE' || (mode === 'ALL' && isClosedOdMemberRow(m))) {
    return Number(m?.totalOverdueDue ?? m?.expectedAmount ?? 0);
  }
  if (m?.routeExpected !== undefined) {
    const routeExp = Number(m.routeExpected);
    if (routeExp === 0 && !m?.hasScheduledOnRoute && !isCurrentPeriodPaid && Number(m?.balanceDueUpToToday || 0) > 0) {
      return Number(m?.expectedAmount || m?.balanceDueUpToToday || 0);
    }
    return routeExp;
  }
  return Number(isCurrentPeriodPaid ? 0 : (m?.installmentExpected || m?.expectedAmount || m?.todayPaid || 0));
};

const getNextAdvanceInstallment = (member: any, routeDateStr: string, queuedOutbox?: OfflineCollectionItem[]) => {
  const list: any[] = member?.upcomingInstallments || [];
  const queuedInstIds = new Set(
    (queuedOutbox || [])
      .filter((q) => (q.status === 'PENDING' || q.status === 'SYNCING' || q.status === 'CONFLICT') && q.installmentId)
      .map((q) => String(q.installmentId))
  );
  const futureInst = list.find((inst: any) => {
    if (member?.installmentId && String(inst._id) === String(member.installmentId)) return false;
    if (queuedInstIds.has(String(inst._id))) return false;
    if (inst.dueDate && getIstDateString(inst.dueDate) <= routeDateStr) return false;
    return true;
  });
  return (
    futureInst ||
    list.find((inst: any) => (!member?.installmentId || String(inst._id) !== String(member.installmentId)) && !queuedInstIds.has(String(inst._id))) ||
    list.find((inst: any) => !member?.installmentId || String(inst._id) !== String(member.installmentId)) ||
    list[0]
  );
};

const getAdvanceOrderedInstallments = (member: any, routeDateStr: string, queuedOutbox?: OfflineCollectionItem[]) => {
  const list: any[] = [...(member?.upcomingInstallments || [])].sort(
    (a: any, b: any) => Number(a.installmentNumber || 0) - Number(b.installmentNumber || 0)
  );
  if (list.length <= 1) return list;
  const nextInst = getNextAdvanceInstallment(member, routeDateStr, queuedOutbox);
  if (!nextInst) return list;
  const idx = list.findIndex((i: any) => String(i._id) === String(nextInst._id));
  if (idx <= 0) return list;
  return [...list.slice(idx), ...list.slice(0, idx)];
};

const GlassGroupSkeleton: React.FC<{ showTable?: boolean }> = ({ showTable = false }) => (
  <div className="glass-skeleton rounded-2xl overflow-hidden">
    <div className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
      <div className="space-y-1.5">
        <div className="flex items-center gap-2 flex-wrap">
          <div className="h-5 w-36 max-w-full bg-stone-300 dark:bg-stone-700 rounded-md" />
          <div className="h-5 w-20 bg-emerald-500/20 rounded-full" />
        </div>
        <div className="h-3.5 w-52 max-w-full bg-stone-200 dark:bg-stone-800 rounded" />
      </div>
      <div className="flex items-center gap-3 sm:gap-4 bg-white/40 dark:bg-black/20 px-3.5 py-2 rounded-xl border border-white/40 dark:border-emerald-900/20">
        <div className="space-y-1">
          <div className="h-2.5 w-14 bg-stone-300 dark:bg-stone-700 rounded" />
          <div className="h-4 w-16 bg-stone-300 dark:bg-stone-700 rounded" />
        </div>
        <div className="h-6 w-px bg-[#cde0d3]/60 dark:bg-[#244733]/60" />
        <div className="space-y-1">
          <div className="h-2.5 w-14 bg-stone-300 dark:bg-stone-700 rounded" />
          <div className="h-4 w-16 bg-emerald-500/30 rounded" />
        </div>
        <div className="h-6 w-px bg-[#cde0d3]/60 dark:bg-[#244733]/60" />
        <div className="space-y-1">
          <div className="h-2.5 w-14 bg-stone-300 dark:bg-stone-700 rounded" />
          <div className="h-4 w-16 bg-rose-500/25 rounded" />
        </div>
      </div>
    </div>
    {showTable && (
      <div className="overflow-x-auto border-t border-[#cde0d3]/60 dark:border-[#244733]/60">
        <table className="w-full text-left text-xs">
          <tbody>
            <GlassTableSkeleton rows={4} columns={6} density="relaxed" hasActionColumn={true} />
          </tbody>
        </table>
      </div>
    )}
  </div>
);

export const Collections: React.FC = () => {
  const { selectedBranchId, branches, isReadOnlyBranch } = useBranch();
  const navigate = useNavigate();
  const { user, isAdmin, isBranchAdmin, isManager, isOnline } = useAuth();
  const { canEdit } = usePagePermission('collections');
  const { canEdit: canEditCashbook } = usePagePermission('cashbook');
  const isManagerOrAdmin = isAdmin || isBranchAdmin || isManager;
  const canReviewStaffDenom = isManagerOrAdmin && !isReadOnlyBranch && (canEdit || canEditCashbook);

  const getBranchCurrentAccounts = (branchIdVal?: any) => {
    const id = extractBranchId(branchIdVal) || (selectedBranchId !== 'ALL' ? selectedBranchId : '');
    const br = branches.find((b) => String(b._id) === String(id)) || (branches.length === 1 ? branches[0] : undefined);
    if (br && Array.isArray(br.currentAccounts) && br.currentAccounts.length > 0) {
      return br.currentAccounts.filter((ca) => String(ca.accountNumber || '').trim().length > 0);
    }
    const caNum = String(br?.currentAccountNumber || '').trim();
    return caNum ? [{ label: 'Primary CA', accountNumber: caNum, balance: br?.bankBalance || 0 }] : [];
  };

  const getBranchCaLast4 = (branchIdVal?: any): string => {
    const cas = getBranchCurrentAccounts(branchIdVal);
    return cas[0]?.accountNumber ? String(cas[0].accountNumber).slice(-4) : '';
  };
  const isCollectionStaffRole = user?.role === 'COLLECTION_STAFF';
  const canUseOfflineOutbox = isCollectionStaffRole && canEdit;
  const isOffline = !isOnline;
  const queryClient = useQueryClient();

  const [outboxItems, setOutboxItems] = useState<OfflineCollectionItem[]>([]);
  const [lastPrefetchAt, setLastPrefetchAt] = useState<number | null>(null);
  const [isPrefetchingRoutes, setIsPrefetchingRoutes] = useState(false);
  const [isManualSyncing, setIsManualSyncing] = useState(false);
  const [isConflictModalOpen, setIsConflictModalOpen] = useState(false);
  const [offlineBannerMsg, setOfflineBannerMsg] = useState<string | null>(null);
  const [reversalReason, setReversalReason] = useState('');
  const [reversalFeedbackMsg, setReversalFeedbackMsg] = useState<string | null>(null);

  const requestReversalMutation = useMutation({
    mutationFn: (payload: { paymentId: string; reason: string }) => api.requestCollectionReversal(payload),
    onSuccess: (res: any) => {
      setIsActionModalOpen(false);
      setReversalReason('');
      setReversalFeedbackMsg(res?.message || 'Collection deletion request submitted for manager/admin approval.');
      queryClient.invalidateQueries({ queryKey: ['dailySheet'] });
      queryClient.invalidateQueries({ queryKey: ['weeklySheet'] });
      queryClient.invalidateQueries({ queryKey: ['collectionReversalRequests'] });
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
      setTimeout(() => setReversalFeedbackMsg(null), 6000);
    },
    onError: (err: any) => {
      uiAlert(err.message || 'Failed to submit reversal request');
    }
  });

  const activeUserId = String(user?._id || user?.id || '');
  const activeBranchId = selectedBranchId || String(user?.branchId || '');

  useEffect(() => {
    const loadOutboxAndMeta = async () => {
      if (!activeUserId) {
        setOutboxItems([]);
        return;
      }
      const items = await getOutboxItems(activeUserId);
      setOutboxItems(items);
      if (activeBranchId) {
        const meta = await getOfflineMeta<{ syncedAt: number }>(`routePrefetch_${activeUserId}_${activeBranchId}`);
        setLastPrefetchAt(meta?.value?.syncedAt || null);
      }
    };
    void loadOutboxAndMeta();
    window.addEventListener(OUTBOX_CHANGED_EVENT, loadOutboxAndMeta);
    window.addEventListener(PREFETCH_UPDATED_EVENT, loadOutboxAndMeta);
    return () => {
      window.removeEventListener(OUTBOX_CHANGED_EVENT, loadOutboxAndMeta);
      window.removeEventListener(PREFETCH_UPDATED_EVENT, loadOutboxAndMeta);
    };
  }, [activeUserId, activeBranchId]);

  const todayWeekday = getTodayWeekday();
  const [searchParams] = useSearchParams();
  const urlDate = searchParams.get('date');

  const initialRouteDate = urlDate && /^\d{4}-\d{2}-\d{2}$/.test(urlDate) ? urlDate : getTodayDateString();
  const initialDay = urlDate && /^\d{4}-\d{2}-\d{2}$/.test(urlDate) ? getDayNameFromDate(urlDate) : todayWeekday;

  // selectedDate & selectedDay control which weekday and route is currently viewed
  const validUrlDate = urlDate && /^\d{4}-\d{2}-\d{2}$/.test(urlDate) ? urlDate : null;
  const [collectionMode, setCollectionMode] = useState<'LIVE' | 'OVERDUE' | 'ALL'>('LIVE');
  const [selectedDate, setSelectedDate, selectedDay, setSelectedDay] = useUrlRouteDate(
    validUrlDate,
    initialRouteDate,
    initialDay,
    getDayNameFromDate
  );

  const outboxByLoanId = useMemo(() => {
    const map: Record<string, OfflineCollectionItem[]> = {};
    for (const item of outboxItems) {
      // Index all non-synced active outbox items by loanId across route dates to prevent double-queueing
      if (item.status !== 'PENDING' && item.status !== 'SYNCING' && item.status !== 'CONFLICT' && item.status !== 'FAILED') {
        continue;
      }
      if (!map[item.loanId]) map[item.loanId] = [];
      map[item.loanId].push(item);
    }
    return map;
  }, [outboxItems]);

  const pendingOutboxItems = useMemo(
    () => outboxItems.filter((i) => i.status === 'PENDING' || i.status === 'SYNCING' || i.status === 'FAILED'),
    [outboxItems]
  );
  const conflictOutboxItems = useMemo(
    () => outboxItems.filter((i) => i.status === 'CONFLICT'),
    [outboxItems]
  );
  const offlineCollectedCashTotal = useMemo(
    () => pendingOutboxItems.reduce((sum, i) => sum + (i.amount || 0), 0),
    [pendingOutboxItems]
  );

  // entryCollectionDate is fixed to today; modalCollectionDate allows adjusting inside individual Actions modal
  const entryCollectionDate = getTodayDateString();
  const [modalCollectionDate, setModalCollectionDate] = useState<string>(getTodayDateString());

  // Helper to synchronize date when day of the week is changed
  const getDateForDayInSameWeek = (currentDateStr: string, targetDayName: string): string => {
    const dayIndexMap: Record<string, number> = {
      'SUNDAY': 0,
      'MONDAY': 1,
      'TUESDAY': 2,
      'WEDNESDAY': 3,
      'THURSDAY': 4,
      'FRIDAY': 5,
      'SATURDAY': 6
    };
    const targetDayIdx = dayIndexMap[targetDayName.toUpperCase()];
    if (targetDayIdx === undefined) return currentDateStr;

    const parts = currentDateStr.split('-');
    const d = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
    
    // Calculate Monday as the start of the week (ISO week: Monday=1 ... Sunday=7)
    const currentDayIdx = d.getDay();
    const currentIsoDay = currentDayIdx === 0 ? 7 : currentDayIdx;
    const targetIsoDay = targetDayIdx === 0 ? 7 : targetDayIdx;
    
    const diffDays = targetIsoDay - currentIsoDay;
    d.setDate(d.getDate() + diffDays);
    
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  };

  const handleDaySelect = (day: string) => {
    setSelectedDay(day);
    if (day === 'MONTHLY') {
      const todayIst = getIstDateString();
      setSelectedDate(todayIst);
      setDenomDate(todayIst);
    } else if (day !== 'WEEKLY') {
      const newDate = getDateForDayInSameWeek(selectedDate, day);
      setSelectedDate(newDate);
      setDenomDate(newDate);
    }
  };
  const [selectedStaffId, setSelectedStaffId] = useState<string>('ALL');
  const [search, setSearch] = useState('');
  const [activeSummaryPanel, setActiveSummaryPanel] = useState<'COLLECTED' | 'SHORTFALL' | 'NOT_COLLECTED' | null>(null);
  const [summaryPanelSearch, setSummaryPanelSearch] = useState('');
  const [expandedPostCloseStaff, setExpandedPostCloseStaff] = useState<Record<string, boolean>>({});
  const [payingLoanIds, setPayingLoanIds] = useState<Record<string, boolean>>({});
  const [payingGroupId, setPayingGroupId] = useState<string | null>(null);
  const [memberSort, setMemberSort] = useState<SortState<'customerName' | 'principal' | 'installmentNumber' | 'expectedAmount' | 'status'> | null>(null);
  const [summaryPanelSort, setSummaryPanelSort] = useState<SortState<'customerName' | 'groupName' | 'staffName' | 'detail' | 'amount'> | null>(null);
  const [payModePrompt, setPayModePrompt] = useState<{
    type: 'MEMBER' | 'GROUP';
    title: string;
    subtitle: string;
    amount: number;
    branchId?: any;
    member?: any;
    groupObj?: any;
    groupItem?: any;
    closingSavings?: number;
    returnSavings?: boolean;
    savingsReturnSource?: 'BRANCH_VAULT' | 'STAFF_HANDOVER';
    collectionSource?: 'BRANCH_VAULT' | 'STAFF_HANDOVER';
    assignedStaffLabel?: string;
    installmentChoices?: PayInstallmentChoice[];
    selectedChoiceKey?: string;
    isOfflinePrompt?: boolean;
  } | null>(null);

  const toggleMemberSort = (
    key: 'customerName' | 'principal' | 'installmentNumber' | 'expectedAmount' | 'status',
    defaultDir: SortDirection = 'asc'
  ) => {
    setMemberSort(prev =>
      prev && prev.key === key
        ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: defaultDir }
    );
  };

  const toggleSummaryPanelSort = (
    key: 'customerName' | 'groupName' | 'staffName' | 'detail' | 'amount',
    defaultDir: SortDirection = 'asc'
  ) => {
    setSummaryPanelSort(prev =>
      prev && prev.key === key
        ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: defaultDir }
    );
  };

  // Optimistic tracking for instant zero-latency updates without waiting for server refetch
  const [optimisticPaidLoans, setOptimisticPaidLoans] = useScopedState<Record<string, { amount: number; time: number; collectionDate?: string }>>(
    EMPTY_OPTIMISTIC_LOANS,
    `${selectedDate}|${selectedDay}`
  );

  // Action Modal State (Current Collection, Advance Due, Payment Reversal)
  const [isActionModalOpen, setIsActionModalOpen] = useState(false);
  const [actionMember, setActionMember] = useState<any | null>(null);
  const [actionTab, setActionTab] = useState<'COLLECT' | 'ADVANCE' | 'REVERSE'>('COLLECT');
  const [actionAmount, setActionAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<'CASH' | 'BANK_TRANSFER'>('CASH');
  const [selectedCurrentAccountKey, setSelectedCurrentAccountKey] = useState<string>('');
  const [actionReturnSavings, setActionReturnSavings] = useState<boolean>(true);
  const [actionSavingsSource, setActionSavingsSource] = useState<'' | 'BRANCH_VAULT' | 'STAFF_HANDOVER'>('');
  const [actionCollectionSource, setActionCollectionSource] = useState<'' | 'BRANCH_VAULT' | 'STAFF_HANDOVER'>('');
  const [actionTargetInstId, setActionTargetInstId] = useState<string | null>(null);
  const [actionTargetLabel, setActionTargetLabel] = useState<string>('');
  const [remarks, setRemarks] = useState('');
  const [isSubmittingAction, setIsSubmittingAction] = useState(false);
  const submittingLoanIdsRef = useRef<Set<string>>(new Set());
  const payingGroupIdRef = useRef<string | null>(null);
  const isSubmittingActionRef = useRef(false);

  const isCollectionStaff = user?.role === 'COLLECTION_STAFF';

  // Staff Denominations Handover Modal State
  const [isStaffDenomModalOpen, setIsStaffDenomModalOpen] = useState(false);
  const [modalStaffTab, setModalStaffTab] = useState<string>('ALL');
  const [denomDate, setDenomDate] = useState<string>(getTodayDateString());
  const [rejectTargetStaff, setRejectTargetStaff] = useState<string | null>(null);
  const [rejectReasonText, setRejectReasonText] = useState<string>('');
  const [openRemarksMap, setOpenRemarksMap] = useState<Record<string, boolean>>({});

  // Staff List Query (Enabled for all roles to discover branch collection staff)
  const { data: staffListData } = useQuery({
    queryKey: ['staffList', selectedBranchId],
    queryFn: () => api.getStaffList({ branchId: selectedBranchId }),
  });
  const staffList = useMemo(() => staffListData?.staff || [], [staffListData?.staff]);

  // Denominations Query for Handover Modal (syncs with denomDate / selectedDate)
  const { data: denomData } = useQuery({
    queryKey: ['denominations', selectedBranchId, denomDate],
    queryFn: () => api.getDenominations({ branchId: selectedBranchId, date: denomDate }),
    enabled: isStaffDenomModalOpen
  });

  // Dynamic Staff Handover Form State: Map of staffKey (uppercase trimmed name) -> counts
  interface StaffDenomForm {
    notes500: number;
    notes200: number;
    notes100: number;
    notes50: number;
    notes20: number;
    notes10: number;
    coins: number;
    sbAcc: number;
    caAcc: number;
    remarks: string;
  }

  const emptyStaffForm: StaffDenomForm = {
    notes500: 0,
    notes200: 0,
    notes100: 0,
    notes50: 0,
    notes20: 0,
    notes10: 0,
    coins: 0,
    sbAcc: 0,
    caAcc: 0,
    remarks: ''
  };

  const calcStaffTotal = (form?: StaffDenomForm) => {
    if (!form) return 0;
    return (
      (form.notes500 * 500) +
      (form.notes200 * 200) +
      (form.notes100 * 100) +
      (form.notes50 * 50) +
      (form.notes20 * 20) +
      (form.notes10 * 10) +
      (form.coins || 0) +
      (form.sbAcc || 0) +
      (form.caAcc || 0)
    );
  };

  // Compute active collection staff dynamically for this branch without duplicates
  const activeStaffList = useMemo(() => {
    const list: Array<{ id?: string; name: string }> = [];

    // 1. Staff from branch user database (source of truth)
    staffList.forEach((s: any) => {
      if (s.name && !list.some(item => item.name.toUpperCase().trim() === s.name.toUpperCase().trim())) {
        list.push({ id: s._id, name: s.name });
      }
    });

    // 2. Staff from saved denomination records if any (only add if not matched to existing staff!)
    if (denomData?.denomination?.staffDenominations) {
      denomData.denomination.staffDenominations.forEach((s: any) => {
        if (s.staffName) {
          const match = findDenomStaffMatch(s.staffName, list);
          if (!match) {
            list.push({ name: s.staffName });
          }
        }
      });
    }

    // 3. Logged-in collection staff if not in list
    if (isCollectionStaff && user?.name) {
      const match = findDenomStaffMatch(user.name, list);
      if (!match) {
        list.push({ id: user.id || user._id, name: user.name });
      }
    }

    return list;
  }, [staffList, denomData, isCollectionStaff, user]);

  const lookupStaffExpectedInfo = useMemo(() => {
    const expectedMap = denomData?.staffExpectedCollections || {};
    return (sKey: string) => {
      const normLookupKey = sKey.replace(/[^A-Z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
      return (
        expectedMap[sKey] ||
        expectedMap[normLookupKey] ||
        (Object.values(expectedMap).find((e: any) => {
          const en = String(e?.staffName || '').toUpperCase().replace(/[^A-Z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
          return en === normLookupKey;
        }) as any) ||
        null
      );
    };
  }, [denomData?.staffExpectedCollections]);

  const baseStaffDenomForms = useMemo(() => {
    const savedList = denomData?.denomination?.staffDenominations || [];
    const nextForms: Record<string, StaffDenomForm> = {};

    savedList.forEach((s: any) => {
      const match = findDenomStaffMatch(s.staffName, activeStaffList);
      const targetKey = match ? match.name.toUpperCase().trim() : s.staffName?.toUpperCase().trim();
      if (!targetKey) return;
      const sessNum: 1 | 2 = Number(s.sessionNumber || 1) === 2 ? 2 : 1;
      const compositeKey = `${targetKey}::${sessNum}`;
      const hasVals = (s.notes500 || s.notes200 || s.notes100 || s.notes50 || s.notes20 || s.notes10 || s.coins || s.sbAcc || s.caAcc);
      const existing = nextForms[compositeKey];
      if (!existing || hasVals || s.remarks) {
        nextForms[compositeKey] = {
          notes500: s.notes500 || 0,
          notes200: s.notes200 || 0,
          notes100: s.notes100 || 0,
          notes50: s.notes50 || 0,
          notes20: s.notes20 || 0,
          notes10: s.notes10 || 0,
          coins: s.coins || 0,
          sbAcc: s.sbAcc || 0,
          caAcc: s.caAcc || 0,
          remarks: s.remarks || ''
        };
      }
    });

    // Keep CA Acc blank/0 until Staff/Manager enters it manually (never auto-fill)
    activeStaffList.forEach((staffObj: any) => {
      const targetKey = staffObj.name.toUpperCase().trim();
      ([1, 2] as const).forEach((sessNum) => {
        const compositeKey = `${targetKey}::${sessNum}`;
        if (!nextForms[compositeKey]) {
          nextForms[compositeKey] = { ...emptyStaffForm };
        }
      });
    });

    return nextForms;
  }, [denomData, activeStaffList]);

  const [editedStaffDenomsState, setEditedStaffDenomsState] = useState<{
    base: Record<string, StaffDenomForm>;
    forms: Record<string, StaffDenomForm>;
  } | null>(null);
  const staffDenomForms =
    editedStaffDenomsState && editedStaffDenomsState.base === baseStaffDenomForms
      ? editedStaffDenomsState.forms
      : baseStaffDenomForms;
  const setStaffDenomForms = (
    updater:
      | Record<string, StaffDenomForm>
      | ((prev: Record<string, StaffDenomForm>) => Record<string, StaffDenomForm>)
  ) => {
    setEditedStaffDenomsState((prev) => {
      const current = prev && prev.base === baseStaffDenomForms ? prev.forms : baseStaffDenomForms;
      const next = typeof updater === 'function' ? updater(current) : updater;
      return { base: baseStaffDenomForms, forms: next };
    });
  };

  const handleOpenStaffDenomModal = () => {
    if (isCollectionStaff) {
      const myStaffObj = activeStaffList.find((s: any) => 
        s.name.toUpperCase().trim() === user?.name?.toUpperCase().trim() ||
        (user?.name && s.name.toUpperCase().includes(user.name.toUpperCase().trim())) ||
        (s.id && (s.id === user?.id || s.id === user?._id))
      );
      setModalStaffTab(myStaffObj?.name?.toUpperCase().trim() || activeStaffList[0]?.name?.toUpperCase().trim() || 'ALL');
    } else if (selectedStaffId !== 'ALL') {
      const selectedStaffObj = staffList.find((s: any) => s._id === selectedStaffId);
      const stKey = selectedStaffObj?.name?.toUpperCase().trim();
      if (stKey && activeStaffList.some((s: any) => s.name.toUpperCase().trim() === stKey)) {
        setModalStaffTab(stKey);
      } else {
        setModalStaffTab('ALL');
      }
    } else {
      setModalStaffTab('ALL');
    }
    setDenomDate(selectedDate);
    setIsStaffDenomModalOpen(true);
  };

  const handleUpdateStaffField = (staffKey: string, sessionNum: 1 | 2, field: keyof StaffDenomForm, value: number) => {
    const compositeKey = `${staffKey}::${sessionNum}`;
    setStaffDenomForms(prev => ({
      ...prev,
      [compositeKey]: {
        ...(prev[compositeKey] || emptyStaffForm),
        [field]: value
      }
    }));
  };

  const grandCombinedTotal = useMemo(() => {
    return activeStaffList.reduce((sum: number, s: any) => {
      const key = s.name.toUpperCase().trim();
      return sum + calcStaffTotal(staffDenomForms[`${key}::1`]) + calcStaffTotal(staffDenomForms[`${key}::2`]);
    }, 0);
  }, [activeStaffList, staffDenomForms]);

  const saveDenomMutation = useMutation({
    mutationFn: (payload: any) => api.saveDenominations(payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['denominations'] });
      queryClient.invalidateQueries({ queryKey: ['dailyLedger'] });
      queryClient.invalidateQueries({ queryKey: ['dailySheet'] });
      queryClient.invalidateQueries({ queryKey: ['weeklySheet'] });
      uiAlert('Staff denomination handover tally successfully saved.');
    },
    onError: (err: any) => {
      uiAlert(err.message || 'Failed to save staff denominations');
    }
  });

  const reviewDenomMutation = useMutation({
    mutationFn: (payload: { branchId?: string; date: string; staffName: string; sessionNumber?: 1 | 2; action: 'APPROVE' | 'REJECT'; rejectionReason?: string }) =>
      api.reviewStaffDenomination(payload),
    onSuccess: (_res, vars) => {
      queryClient.invalidateQueries({ queryKey: ['denominations'] });
      queryClient.invalidateQueries({ queryKey: ['dailyLedger'] });
      queryClient.invalidateQueries({ queryKey: ['dailySheet'] });
      queryClient.invalidateQueries({ queryKey: ['weeklySheet'] });
      setRejectTargetStaff(null);
      setRejectReasonText('');
      uiAlert(
        vars.action === 'APPROVE'
          ? `${vars.staffName} Session #${vars.sessionNumber || 1} handover approved.`
          : `${vars.staffName} Session #${vars.sessionNumber || 1} handover rejected.`
      );
    },
    onError: (err: any) => {
      uiAlert(err.message || 'Failed to review staff denomination');
    }
  });

  const isPastDenomDate = Boolean(denomDate && denomDate < getTodayDateString());

  const handleSaveStaffSession = async (sessNum: 1 | 2, singleStaffKey?: string) => {
    if (isPastDenomDate) {
      uiAlert('Denominations for yesterday and previous days cannot be altered.');
      return;
    }
    const targetList = singleStaffKey
      ? activeStaffList.filter((s: any) => s.name.toUpperCase().trim() === singleStaffKey)
      : (modalStaffTab !== 'ALL'
          ? activeStaffList.filter((s: any) => s.name.toUpperCase().trim() === modalStaffTab)
          : activeStaffList);

    const savedList = denomData?.denomination?.staffDenominations || [];
    const payloadStaffDenoms: any[] = [];

    for (const s of targetList) {
      const key = s.name.toUpperCase().trim();
      const normKey = key.replace(/[^A-Z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
      if (sessNum === 2) {
        const s1Saved = savedList.find((sd: any) => {
          const sn = String(sd.staffName || '').toUpperCase().trim();
          const snNorm = sn.replace(/[^A-Z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
          return (sn === key || snNorm === normKey) && Number(sd.sessionNumber || 1) === 1;
        });
        if (!s1Saved || s1Saved.approvalStatus !== 'APPROVED') {
          if (singleStaffKey || modalStaffTab !== 'ALL') {
            uiAlert(`Session #1 handover for ${s.name} must be approved before saving Session #2.`);
            return;
          }
          continue;
        }
      }
      const existingSessEntry = savedList.find((sd: any) => {
        const sn = String(sd.staffName || '').toUpperCase().trim();
        const snNorm = sn.replace(/[^A-Z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
        return (sn === key || snNorm === normKey) && (Number(sd.sessionNumber || 1) === 2 ? 2 : 1) === sessNum;
      });
      if (isCollectionStaff && existingSessEntry?.approvalStatus === 'APPROVED') {
        if (singleStaffKey || modalStaffTab !== 'ALL') {
          uiAlert(`Session #${sessNum} handover for ${s.name} is already approved and locked.`);
          return;
        }
        continue;
      }
      const form = staffDenomForms[`${key}::${sessNum}`] || emptyStaffForm;
      payloadStaffDenoms.push({
        staffName: existingSessEntry?.staffName || s.name,
        sessionNumber: sessNum,
        explicitSubmit: Boolean(singleStaffKey || modalStaffTab !== 'ALL'),
        ...form,
        total: calcStaffTotal(form)
      });
    }

    if (payloadStaffDenoms.length === 0) {
      uiAlert(`No eligible Session #${sessNum} handovers to save right now.`);
      return;
    }

    const totalSubmitting = payloadStaffDenoms.reduce((sum, d) => sum + Number(d.total || 0), 0);
    const staffSummary = payloadStaffDenoms.length === 1
      ? `${payloadStaffDenoms[0].staffName} (Session #${sessNum})`
      : `${payloadStaffDenoms.length} Staff (${payloadStaffDenoms.map((d) => d.staffName).join(', ')}) — Session #${sessNum}`;
    const confirmed = await uiConfirm({
      title: `Submit Session #${sessNum} Staff Denomination?`,
      subtitle: `${denomDate} • ${staffSummary}`,
      message: `Are you sure you want to submit Session #${sessNum} handover denomination totalling ₹${totalSubmitting.toLocaleString('en-IN')}?`,
      details: 'Please confirm all currency note counts and digital receipts before submitting.',
      tone: 'warning',
      confirmLabel: `Yes, Submit S${sessNum}`
    });
    if (!confirmed) return;

    saveDenomMutation.mutate({
      branchId: selectedBranchId,
      date: denomDate,
      staffOnly: true,
      sessionNumber: sessNum,
      staffDenominations: payloadStaffDenoms
    });
  };

  const effectiveSheetCollectionDate = selectedDate;

  // Daily Sheet Query (dynamically filtered by selected staff, date, collectionDate, and collection mode LIVE/OVERDUE/ALL)
  const { data: dailySheetData, isLoading: isDailyLoading, isFetching: isDailyFetching, isPlaceholderData: isDailyPlaceholder, dataUpdatedAt: dailySheetUpdatedAt } = useQuery({
    queryKey: ['dailySheet', selectedBranchId, selectedDay, selectedStaffId, selectedDate, effectiveSheetCollectionDate, collectionMode],
    queryFn: () => api.getDailySheet({ 
      branchId: selectedBranchId, 
      weekday: selectedDay,
      staffId: selectedStaffId !== 'ALL' ? selectedStaffId : undefined,
      date: selectedDate,
      collectionDate: effectiveSheetCollectionDate,
      mode: collectionMode
    }),
    enabled: selectedDay !== 'WEEKLY',
    placeholderData: (previousData) => previousData,
    staleTime: 5 * 60 * 1000,
    gcTime: 24 * 60 * 60 * 1000,
  });

  // Weekly Sheet Query (Manager & Admin - dynamically filtered by selected staff, date, and collection mode)
  const { data: weeklySheetData, isLoading: isWeeklyLoading, isFetching: isWeeklyFetching, isPlaceholderData: isWeeklyPlaceholder, dataUpdatedAt: weeklySheetUpdatedAt } = useQuery({
    queryKey: ['weeklySheet', selectedBranchId, selectedStaffId, selectedDate, collectionMode],
    queryFn: () => api.getWeeklySheet({ 
      branchId: selectedBranchId,
      staffId: selectedStaffId !== 'ALL' ? selectedStaffId : undefined,
      date: selectedDate,
      mode: collectionMode
    }),
    enabled: isManagerOrAdmin && selectedDay === 'WEEKLY',
    placeholderData: (previousData) => previousData,
    staleTime: 5 * 60 * 1000,
    gcTime: 24 * 60 * 60 * 1000,
  });

  const registerBgSync = () => {
    try {
      if ('serviceWorker' in navigator && 'SyncManager' in window) {
        void navigator.serviceWorker.ready.then((reg: any) => {
          reg?.sync?.register('vigo-sync-collections').catch(() => {});
        });
      }
    } catch {
      // ignore unsupported browsers
    }
  };

  const recordMutation = useMutation({
    mutationFn: async (payData: any) => {
      if (!navigator.onLine) {
        if (!canUseOfflineOutbox) {
          throw new Error('Internet connection required to record collections.');
        }
        if (payData.paymentMethod !== 'CASH') {
          throw new Error('Offline mode strictly allows CASH collections only.');
        }
        const outboxItem = createOfflineOutboxItem(payData, {
          activeUserId,
          userName: user?.name || 'Staff',
          activeBranchId,
          selectedDay,
          entryCollectionDate,
          dailySheetUpdatedAt
        });
        await addToOutbox(outboxItem);
        registerBgSync();
        return { offlineQueued: true, outboxItem };
      }

      // Strip internal _offlineMeta before sending over HTTP
      const { _offlineMeta, ...apiPayload } = payData;
      return api.recordCollection(apiPayload);
    },
    onSuccess: async (data: any, variables: any) => {
      if (variables?.loanId) {
        submittingLoanIdsRef.current.delete(String(variables.loanId));
        setPayingLoanIds(prev => {
          const next = { ...prev };
          delete next[variables.loanId];
          return next;
        });
      }

      if (data?.offlineQueued) {
        // Clear temporary optimistic override since IndexedDB outbox now owns the optimistic row state cleanly
        if (variables?.loanId) {
          setOptimisticPaidLoans(prev => {
            const next = { ...prev };
            delete next[variables.loanId];
            return next;
          });
        }
        setOfflineBannerMsg(`Saved ₹${Number(variables.amount).toLocaleString('en-IN')} offline for ${variables._offlineMeta?.customerName || 'customer'}. Will sync automatically when internet returns.`);
        setIsActionModalOpen(false);
        setActionMember(null);
        setActionAmount('');
        setRemarks('');
        return;
      }

      setIsActionModalOpen(false);
      setActionMember(null);
      setActionAmount('');
      setRemarks('');

      // Patch cached route sheets in memory so UI reflects the payment immediately without waiting on refetch
      const paidAmt = Number(data?.payment?.amount ?? variables?.amount ?? 0);
      const isAdvance = variables?._offlineMeta?.actionType === 'ADVANCE';
      const paidPreviousPending = Boolean(variables?._offlineMeta?.paidPreviousPending);
      const isMatchingSelectedDate = collectionMode === 'OVERDUE' || !variables?.collectionDate || variables.collectionDate === selectedDate;
      if (variables?.loanId && paidAmt > 0) {
        let weeklyAppliedToDue = isAdvance || paidPreviousPending ? 0 : paidAmt;
        const patchGroupMembers = (grpItem: any) => {
          if (!grpItem?.members?.some((m: any) => String(m.loanId) === String(variables.loanId))) {
            return grpItem;
          }
          let appliedToDue = 0;
          const nextMembers = grpItem.members.map((m: any) => {
            if (String(m.loanId) !== String(variables.loanId)) return m;
            if (paidPreviousPending) {
              appliedToDue = 0;
              weeklyAppliedToDue = 0;
              const remInsts = Array.isArray(m.upcomingInstallments)
                ? m.upcomingInstallments.filter((u: any) => Number(u.installmentNumber || 0) >= Number(m.installmentNumber || 0))
                : m.upcomingInstallments;
              return {
                ...m,
                outstandingTotal: data?.updatedLoan?.outstandingTotal ?? Math.max(0, (m.outstandingTotal || 0) - paidAmt),
                totalOverdueDue: m.totalOverdueDue !== undefined ? Math.max(0, (m.totalOverdueDue || 0) - paidAmt) : m.totalOverdueDue,
                balanceDueUpToToday: m.balanceDueUpToToday !== undefined ? Math.max(0, (m.balanceDueUpToToday || 0) - paidAmt) : m.balanceDueUpToToday,
                upcomingInstallments: remInsts,
                lastPaymentId: data?.payment?._id || m.lastPaymentId,
                lastReceiptNumber: data?.payment?.receiptNumber || m.lastReceiptNumber,
                lastPaymentAmount: paidAmt,
                lastPaymentDate: data?.payment?.paymentDate || m.lastPaymentDate,
                lastPaymentMethod: data?.payment?.paymentMethod || m.lastPaymentMethod
              };
            }
            const prevExp = m.expectedAmount || 0;
            const nextExp = isAdvance ? prevExp : Math.max(0, prevExp - paidAmt);
            const dueScope = collectionMode === 'OVERDUE' ? (m.balanceDueUpToToday ?? m.totalOverdueDue ?? prevExp) : prevExp;
            appliedToDue = isAdvance ? 0 : Math.min(dueScope, paidAmt);
            weeklyAppliedToDue = appliedToDue;
            const clearedCurrent = !isAdvance && nextExp === 0;
            return {
              ...m,
              todayPaid: (m.todayPaid || 0) + (isMatchingSelectedDate ? paidAmt : 0),
              outstandingTotal: data?.updatedLoan?.outstandingTotal ?? Math.max(0, (m.outstandingTotal || 0) - paidAmt),
              totalOverdueDue: m.totalOverdueDue !== undefined ? (isAdvance ? m.totalOverdueDue : Math.max(0, (m.totalOverdueDue || 0) - appliedToDue)) : m.totalOverdueDue,
              balanceDueUpToToday: m.balanceDueUpToToday !== undefined ? (isAdvance ? m.balanceDueUpToToday : Math.max(0, (m.balanceDueUpToToday || 0) - appliedToDue)) : m.balanceDueUpToToday,
              expectedAmount: nextExp,
              liveRemaining: m.liveRemaining !== undefined ? (isAdvance ? m.liveRemaining : Math.max(0, (m.liveRemaining || 0) - appliedToDue)) : m.liveRemaining,
              isPaidToday: clearedCurrent ? true : m.isPaidToday,
              isCurrentPeriodPaid: clearedCurrent ? true : m.isCurrentPeriodPaid,
              overdueWeeks: clearedCurrent ? Math.max(0, (m.overdueWeeks || 0) - 1) : m.overdueWeeks,
              installmentStatus:
                clearedCurrent && Math.max(0, (m.overdueWeeks || 0) - 1) === 0
                  ? 'PAID'
                  : (paidAmt > 0 && !isAdvance && m.installmentStatus === 'PENDING' ? 'PARTIAL' : m.installmentStatus),
              lastPaymentId: data?.payment?._id || m.lastPaymentId,
              lastReceiptNumber: data?.payment?.receiptNumber || m.lastReceiptNumber,
              lastPaymentAmount: paidAmt,
              lastPaymentDate: data?.payment?.paymentDate || m.lastPaymentDate,
              lastPaymentMethod: data?.payment?.paymentMethod || m.lastPaymentMethod
            };
          });
          return {
            ...grpItem,
            collectedToday: (grpItem.collectedToday || 0) + (!paidPreviousPending && isMatchingSelectedDate ? paidAmt : 0),
            remainingDue: Math.max(0, (grpItem.remainingDue ?? 0) - (!paidPreviousPending && isMatchingSelectedDate ? appliedToDue : 0)),
            liveRemainingDue: grpItem.liveRemainingDue !== undefined ? Math.max(0, (grpItem.liveRemainingDue ?? 0) - appliedToDue) : undefined,
            members: nextMembers
          };
        };

        const paidCollDate = variables?.collectionDate || entryCollectionDate;
        queryClient.setQueriesData({ queryKey: ['dailySheet'] }, (old: any) =>
          old?.groups
            ? {
                ...old,
                ...(old.collectedOnCollectionDate !== undefined && old.collectionDate === paidCollDate
                  ? { collectedOnCollectionDate: (old.collectedOnCollectionDate || 0) + paidAmt }
                  : {}),
                groups: old.groups.map(patchGroupMembers)
              }
            : old
        );
        queryClient.setQueriesData({ queryKey: ['weeklySheet'] }, (old: any) => {
          if (!old?.groups) return old;
          return {
            ...old,
            weeklySummary: old.weeklySummary
              ? {
                  ...old.weeklySummary,
                  weeklyCollected: (old.weeklySummary.weeklyCollected || 0) + (isMatchingSelectedDate ? paidAmt : 0),
                  weeklyRemaining: Math.max(0, (old.weeklySummary.weeklyRemaining || 0) - (!isAdvance && isMatchingSelectedDate ? weeklyAppliedToDue : 0)),
                  weeklyLiveRemaining: old.weeklySummary.weeklyLiveRemaining !== undefined ? Math.max(0, (old.weeklySummary.weeklyLiveRemaining || 0) - weeklyAppliedToDue) : old.weeklySummary.weeklyLiveRemaining
                }
              : old.weeklySummary,
            groups: old.groups.map(patchGroupMembers)
          };
        });
      }

      if (variables?.loanId) {
        setOptimisticPaidLoans(prev => {
          const next = { ...prev };
          delete next[variables.loanId];
          return next;
        });
      }
      invalidateLedgerAndDashboardQueries(queryClient, [
        ['dailySheet'],
        ['weeklySheet'],
        ['staffCollections'],
        ['loans']
      ]);
    },
    onError: async (err: any, variables: any) => {
      if (variables?.loanId) {
        submittingLoanIdsRef.current.delete(String(variables.loanId));
        setPayingLoanIds(prev => {
          const next = { ...prev };
          delete next[variables.loanId];
          return next;
        });
      }

      // Network timeout / 503 mid-flight fallback for COLLECTION_STAFF CASH collections (same clientMutationId!)
      if (isOfflineOrNetworkError(err) && canUseOfflineOutbox && variables?.paymentMethod === 'CASH') {
        if (variables?.loanId) {
          setOptimisticPaidLoans(prev => {
            const next = { ...prev };
            delete next[variables.loanId];
            return next;
          });
        }
        try {
          const outboxItem = createOfflineOutboxItem(variables, {
            activeUserId,
            userName: user?.name || 'Staff',
            activeBranchId,
            selectedDay,
            entryCollectionDate,
            dailySheetUpdatedAt
          });
          await addToOutbox(outboxItem);
          registerBgSync();
          setOfflineBannerMsg(`Weak network detected: Saved ₹${Number(variables.amount).toLocaleString('en-IN')} offline safely. Auto-sync will verify & post when signal returns.`);
          setIsActionModalOpen(false);
          setActionMember(null);
          setActionAmount('');
          setRemarks('');
          return;
        } catch {
          // fall through to alert
        }
      }

      if (variables?.loanId) {
        setOptimisticPaidLoans(prev => {
          const next = { ...prev };
          delete next[variables.loanId];
          return next;
        });
      }
      uiAlert(err.message || 'Failed to record collection');
    }
  });

  const [gpsStatus, setGpsStatus] = useState<GpsDeviceStatus>(() => getGpsStatus());
  const [enablingGps, setEnablingGps] = useState(false);

  // Sync live GPS permission / device status so top banner appears only when Location is OFF / blocked / not yet enabled
  useEffect(() => {
    if (!isCollectionStaffRole) return;
    const unsub = subscribeGpsStatus(setGpsStatus);
    void refreshGpsStatus();
    return unsub;
  }, [isCollectionStaffRole]);

  // Enforce strict GPS verification on any Mark Paid / Full Group Paid / Action collection
  // for all non-admin roles (COLLECTION_STAFF, BRANCH_MANAGER, etc.);
  // Only MAIN_ADMIN & BRANCH_ADMIN skip GPS. Non-staff users are asked only when tapping Mark Paid / Collect.
  const isAnyAdminRole = isAdmin || isBranchAdmin || user?.role === 'MAIN_ADMIN' || user?.role === 'BRANCH_ADMIN';
  const requiresCollectionGps = Boolean(user) && !isAnyAdminRole;

  const resolveCollectionSubmitAuthAndLocation = async (): Promise<{
    ok: boolean;
    collectionLocation?: CapturedLocation;
  } | null> => {
    if (requiresCollectionGps) {
      const gpsRes = await captureStrictCollectionLocation();
      if (gpsRes.error || !gpsRes.location) {
        if (!gpsRes.cancelledByUser) {
          await promptGpsErrorCard({
            title: 'Location Required Before Marking Paid',
            message: gpsRes.error || 'Location is required before marking paid.',
            code: gpsRes.errorCode
          });
        }
        return null;
      }
      if (!isCollectionStaffRole) {
        const actorName = String(user?.name || user?.username || 'Manager').trim();
        const confirmed = await uiConfirm({
          title: 'Confirm Manager Collection',
          subtitle: actorName,
          message: `Are you sure you want to mark paid from ${actorName}?`,
          tone: 'success',
          confirmLabel: 'Yes, Mark Paid'
        });
        if (!confirmed) return null;
      }
      return { ok: true, collectionLocation: gpsRes.location };
    }
    const actorName = String(user?.name || user?.username || 'Admin').trim();
    const confirmed = await uiConfirm({
      title: 'Confirm Admin Collection',
      subtitle: actorName,
      message: `Are you sure you want to mark paid from ${actorName}?`,
      tone: 'warning',
      confirmLabel: 'Yes, Mark Paid'
    });
    if (!confirmed) return null;
    return { ok: true };
  };

  // Execute 1-click Mark Full Expected Installment as Paid with chosen payment mode (CASH / BANK_TRANSFER)
  const executeQuickMarkPaid = async (
    member: any,
    groupObj: any,
    chosenMethod: 'CASH' | 'BANK_TRANSFER',
    selectedCa?: { _id?: string; label?: string; accountNumber: string },
    returnSavings = true,
    savingsReturnSource?: 'BRANCH_VAULT' | 'STAFF_HANDOVER',
    collectionSource?: 'BRANCH_VAULT' | 'STAFF_HANDOVER',
    overrideTarget?: PayInstallmentChoice
  ) => {
    const payAmt = Number(overrideTarget?.balanceAmount ?? member.expectedAmount ?? 0);
    if (!payAmt || payAmt <= 0) return;
    const loanKey = String(member.loanId);
    if (payingLoanIds[member.loanId] || submittingLoanIdsRef.current.has(loanKey)) return;

    const targetInstId = overrideTarget ? overrideTarget.installmentId : member.installmentId;
    const targetInstNum = overrideTarget ? overrideTarget.installmentNumber : member.installmentNumber;
    const existingOutbox = outboxByLoanId[member.loanId] || [];
    const alreadyQueued = existingOutbox.some(
      (i) =>
        (i.status === 'PENDING' || i.status === 'SYNCING') &&
        i.actionType === 'COLLECT' &&
        (!targetInstId || i.installmentId === String(targetInstId))
    );
    if (alreadyQueued) return;

    if (!navigator.onLine && !canUseOfflineOutbox) {
      uiAlert('You are currently offline. Only Field Collection Staff can queue offline cash receipts.');
      return;
    }

    submittingLoanIdsRef.current.add(loanKey);
    setPayingLoanIds(prev => ({ ...prev, [member.loanId]: true }));

    let authAndLoc: { ok: boolean; collectionLocation?: CapturedLocation } | null = null;
    try {
      authAndLoc = await resolveCollectionSubmitAuthAndLocation();
    } catch {
      authAndLoc = null;
    }
    if (!authAndLoc) {
      submittingLoanIdsRef.current.delete(loanKey);
      setPayingLoanIds(prev => {
        const next = { ...prev };
        delete next[member.loanId];
        return next;
      });
      return;
    }

    if (navigator.onLine && !overrideTarget?.paidPreviousPending) {
      setOptimisticPaidLoans(prev => ({
        ...prev,
        [member.loanId]: { amount: payAmt, time: Date.now(), collectionDate: entryCollectionDate }
      }));
    }

    const mUnits = getInstallmentUnits({
      ...member,
      group: groupObj,
      collectionDay: member.collectionDay || groupObj?.collectionDay || (selectedDay === 'MONTHLY' ? 'MONTHLY' : undefined)
    });
    const caLast4 = chosenMethod === 'BANK_TRANSFER'
      ? (selectedCa?.accountNumber ? String(selectedCa.accountNumber).slice(-4) : getBranchCaLast4(groupObj?.branchId))
      : '';
    const refStr = chosenMethod === 'BANK_TRANSFER' && caLast4
      ? `CA ****${caLast4}${selectedCa?.label ? ` (${selectedCa.label})` : ''}`
      : undefined;

    recordMutation.mutate({
      clientMutationId: generateClientMutationId(),
      loanId: member.loanId,
      amount: payAmt,
      paymentMethod: !navigator.onLine ? 'CASH' : chosenMethod,
      referenceNo: refStr,
      currentAccountId: chosenMethod === 'BANK_TRANSFER' ? selectedCa?._id : undefined,
      remarks: overrideTarget?.remarks || `Full ${mUnits.lowerSingular} ${targetInstNum || ''} payment`,
      weekday: selectedDay === 'WEEKLY' ? (member.collectionDay || todayWeekday) : selectedDay,
      installmentId: targetInstId,
      targetInstallmentOnly: overrideTarget ? overrideTarget.targetInstallmentOnly : Boolean(targetInstId),
      collectionDate: entryCollectionDate,
      returnSavings,
      ...(chosenMethod === 'CASH' && returnSavings && savingsReturnSource ? { savingsReturnSource } : {}),
      ...(chosenMethod === 'CASH' && collectionSource ? { collectionSource } : {}),
      ...(authAndLoc.collectionLocation ? { collectionLocation: authAndLoc.collectionLocation } : {}),
      _offlineMeta: {
        member,
        group: groupObj,
        actionType: 'COLLECT',
        installmentNumber: targetInstNum,
        expectedInstallmentBalance: payAmt,
        paidPreviousPending: Boolean(overrideTarget?.paidPreviousPending),
        customerName: member.customer?.name
      }
    });
  };

  // Fast 1-click Mark Paid (prompts Previous Pending vs This Week on upcoming routes + Cash vs CA)
  const handleQuickMarkPaid = (member: any, groupObj?: any) => {
    if (!member.expectedAmount || member.expectedAmount <= 0) return;
    if (payingLoanIds[member.loanId]) return;

    const existingOutbox = outboxByLoanId[member.loanId] || [];
    const activeCollectOutbox = existingOutbox.filter(
      (i) => (i.status === 'PENDING' || i.status === 'SYNCING') && i.actionType === 'COLLECT'
    );

    const todayKey = getIstDateString();
    const targetInstId = String(member.installmentId || '');
    const targetInstNum = Number(member.installmentNumber || 0);
    const targetDueKey = toRouteIstKey(member.dueDate);
    const routeIsUpcoming = Boolean((selectedDate && selectedDate > todayKey) || (targetDueKey && targetDueKey > todayKey));
    const mUnits = getInstallmentUnits({
      ...member,
      group: groupObj,
      collectionDay: member.collectionDay || groupObj?.collectionDay || (selectedDay === 'MONTHLY' ? 'MONTHLY' : undefined)
    });

    const priorPending =
      routeIsUpcoming && targetInstId
        ? (Array.isArray(member.upcomingInstallments) ? member.upcomingInstallments : []).filter((u: any) => {
            if (Number(u?.balanceAmount || 0) <= 0) return false;
            if (String(u?._id || '') === targetInstId) return false;
            const uNum = Number(u?.installmentNumber || 0);
            if (targetInstNum > 0 && uNum > 0) return uNum < targetInstNum;
            const uKey = toRouteIstKey(u?.dueDate);
            return Boolean(targetDueKey && uKey && uKey < targetDueKey);
          })
        : [];

    const expAmt = Number(member.expectedAmount || 0);
    const outAmt = Number(member.outstandingTotal || 0);
    const savAmt = Number(member.savingsAmount || 0);

    let installmentChoices: PayInstallmentChoice[] | undefined;
    if (priorPending.length > 0) {
      const choices: PayInstallmentChoice[] = priorPending.map((p: any) => {
        const pId = String(p._id);
        const pBal = Math.max(0, Number(p.balanceAmount || 0));
        const pPaid = Math.max(0, Number(p.paidAmount || 0));
        const pExp = Math.max(pBal, Number(p.expectedAmount || pBal));
        const pDueKey = toRouteIstKey(p.dueDate);
        const isPartialP = p.status === 'PARTIAL' || (pPaid > 0 && pBal > 0);
        const isOverdueP = !isPartialP && Boolean(pDueKey && pDueKey < todayKey) && Boolean(member.isLastInstallmentCrossed || p.status === 'OVERDUE');
        const alreadyQueuedP = activeCollectOutbox.some((q) => q.installmentId === pId);
        return {
          key: `INST:${pId}`,
          kind: 'PRIOR_SINGLE' as const,
          title: `${mUnits.shortCode}${p.installmentNumber} • Previous Pending${isPartialP ? ' (Partial)' : ''}`,
          badgeText: isPartialP ? `PARTIAL (Paid ₹${pPaid.toLocaleString('en-IN')})` : (isOverdueP ? 'OVERDUE' : 'PENDING'),
          badgeTone: isPartialP ? 'orange' as const : (isOverdueP ? 'rose' as const : 'amber' as const),
          installmentId: pId,
          installmentNumber: p.installmentNumber,
          dueDate: p.dueDate,
          expectedAmount: pExp,
          paidAmount: pPaid,
          balanceAmount: pBal,
          targetInstallmentOnly: true,
          remarks: `${isPartialP ? 'Previous partial' : 'Previous pending'} ${mUnits.lowerSingular} ${p.installmentNumber} payment`,
          paidPreviousPending: true,
          disabledOffline: alreadyQueuedP
        };
      });

      if (priorPending.length > 1) {
        const allBal = priorPending.reduce((s: number, p: any) => s + Math.max(0, Number(p.balanceAmount || 0)), 0);
        const firstP = priorPending[0];
        const lastP = priorPending[priorPending.length - 1];
        choices.push({
          key: 'ALL_PENDING',
          kind: 'ALL_PRIOR_PENDING',
          title: `All Previous Pending (${priorPending.length} ${mUnits.lowerPlural}: ${mUnits.shortCode}${firstP.installmentNumber}–${mUnits.shortCode}${lastP.installmentNumber})`,
          badgeText: 'ALL PENDING',
          badgeTone: 'rose',
          installmentId: String(firstP._id),
          installmentNumber: firstP.installmentNumber,
          dueDate: firstP.dueDate,
          expectedAmount: allBal,
          paidAmount: 0,
          balanceAmount: allBal,
          targetInstallmentOnly: false,
          remarks: `Previous pending (${mUnits.shortCode}${firstP.installmentNumber}-${mUnits.shortCode}${lastP.installmentNumber}) payment`,
          paidPreviousPending: true,
          disabledOffline: activeCollectOutbox.length > 0
        });
      }

      const twPaid = Math.max(0, Number(member.installmentPaid || 0));
      const twExp = Math.max(expAmt, Number(member.installmentExpected || expAmt));
      const isTwPartial = member.installmentStatus === 'PARTIAL' || (twPaid > 0 && expAmt > 0);
      const alreadyQueuedTw = activeCollectOutbox.some((q) => q.installmentId === targetInstId);
      choices.push({
        key: 'THIS_WEEK',
        kind: 'THIS_WEEK',
        title: `${mUnits.shortCode}${member.installmentNumber} • This Week (${formatChoiceDueDate(member.dueDate)})`,
        badgeText: isTwPartial
          ? `PARTIAL (Paid ₹${twPaid.toLocaleString('en-IN')})`
          : (targetDueKey > todayKey ? 'UPCOMING' : 'PENDING'),
        badgeTone: isTwPartial ? 'orange' : 'sky',
        installmentId: targetInstId,
        installmentNumber: member.installmentNumber,
        dueDate: member.dueDate,
        expectedAmount: twExp,
        paidAmount: twPaid,
        balanceAmount: expAmt,
        targetInstallmentOnly: true,
        remarks: `Full ${mUnits.lowerSingular} ${member.installmentNumber || ''} payment`,
        paidPreviousPending: false,
        disabledOffline: alreadyQueuedTw
      });
      installmentChoices = choices;
    } else {
      const alreadyQueued = activeCollectOutbox.some((i) => !targetInstId || i.installmentId === targetInstId);
      if (alreadyQueued) return;
      if (!navigator.onLine) {
        if (!canUseOfflineOutbox) {
          uiAlert('You are currently offline. Only Field Collection Staff can queue offline cash receipts.');
          return;
        }
        executeQuickMarkPaid(member, groupObj, 'CASH');
        return;
      }
    }

    if (!navigator.onLine && !canUseOfflineOutbox) {
      uiAlert('You are currently offline. Only Field Collection Staff can queue offline cash receipts.');
      return;
    }

    const closingSavings =
      !installmentChoices && savAmt > 0 && outAmt > 0 && expAmt >= outAmt - 0.01 ? savAmt : 0;

    setPayModePrompt({
      type: 'MEMBER',
      title: `Confirm Payment — ${member.customer?.name || 'Customer'}`,
      subtitle: `${groupObj?.name || ''} • ${formatShortLoanNumber(member.loanNumber)}`,
      amount: expAmt,
      branchId: groupObj?.branchId,
      member,
      groupObj,
      closingSavings,
      returnSavings: true,
      assignedStaffLabel: member.assignedStaffName || groupObj?.staffName || 'Assigned Staff',
      installmentChoices,
      selectedChoiceKey: undefined,
      isOfflinePrompt: !navigator.onLine
    });
  };

  // Execute 1-click Mark Whole Group as Paid with chosen payment mode (CASH / BANK_TRANSFER)
  const executeMarkWholeGroupPaid = async (
    item: any,
    chosenMethod: 'CASH' | 'BANK_TRANSFER',
    selectedCa?: { _id?: string; label?: string; accountNumber: string },
    returnSavings = true,
    savingsReturnSource?: 'BRANCH_VAULT' | 'STAFF_HANDOVER',
    collectionSource?: 'BRANCH_VAULT' | 'STAFF_HANDOVER'
  ) => {
    const groupKey = String(item.group?._id || '');
    if (!groupKey || payingGroupId === groupKey || payingGroupIdRef.current === groupKey) return;
    const unpaidMembers = item.members?.filter((m: any) => {
      const queuedForLoan = (outboxByLoanId[m.loanId] || []).some(
        (q) => (q.status === 'PENDING' || q.status === 'SYNCING' || q.status === 'FAILED' || q.status === 'CONFLICT') && q.actionType === 'COLLECT'
      );
      const isAlreadyPaid = Boolean(optimisticPaidLoans[m.loanId]) || queuedForLoan || Boolean(m.isCurrentPeriodPaid) || m.isPaidToday || m.installmentStatus === 'PAID' || m.loanStatus === 'BAD_DEBT' || m.status === 'BAD_DEBT' || !m.installmentNumber || m.expectedAmount <= 0;
      return !isAlreadyPaid;
    }) || [];
    if (unpaidMembers.length === 0) return;

    if (!navigator.onLine && !canUseOfflineOutbox) {
      uiAlert('You are currently offline. Only Field Collection Staff can queue offline group receipts.');
      return;
    }

    payingGroupIdRef.current = groupKey;
    setPayingGroupId(item.group?._id);

    const authAndLoc = await resolveCollectionSubmitAuthAndLocation().catch(() => null);
    if (!authAndLoc) {
      payingGroupIdRef.current = null;
      setPayingGroupId(null);
      return;
    }

    const queueGroupItemsOffline = async () => {
      const itemsToQueue: OfflineCollectionItem[] = unpaidMembers.map((m: any) => ({
        clientMutationId: generateClientMutationId(),
        userId: activeUserId,
        userName: user?.name || 'Staff',
        branchId: activeBranchId,
        groupId: String(item.group?._id || ''),
        groupName: item.group?.name || 'Route Group',
        loanId: String(m.loanId),
        loanNumber: m.loanNumber || '',
        customerId: m.customer?._id ? String(m.customer._id) : undefined,
        customerName: m.customer?.name || 'Customer',
        installmentId: m.installmentId ? String(m.installmentId) : undefined,
        installmentNumber: m.installmentNumber,
        expectedInstallmentBalance: m.expectedAmount,
        targetInstallmentOnly: Boolean(m.installmentId),
        amount: m.expectedAmount,
        paymentMethod: 'CASH',
        weekday: selectedDay === 'WEEKLY' ? (item.collectionDay || todayWeekday) : selectedDay,
        collectionDate: entryCollectionDate,
        actionType: 'COLLECT',
        remarks: `Full group collection - ${getInstallmentUnits({ ...m, group: item.group, collectionDay: m.collectionDay || item.collectionDay || (selectedDay === 'MONTHLY' ? 'MONTHLY' : undefined) }).shortCode}${m.installmentNumber || ''}`,
        recordedAtClient: Date.now(),
        syncedSnapshotAt: dailySheetUpdatedAt || Date.now(),
        status: 'PENDING',
        ...(authAndLoc.collectionLocation ? { collectionLocation: authAndLoc.collectionLocation } : {})
      }));
      await addManyToOutbox(itemsToQueue);
      registerBgSync();
      const totalOffline = itemsToQueue.reduce((s, x) => s + x.amount, 0);
      setOfflineBannerMsg(`Group "${item.group?.name}" (₹${totalOffline.toLocaleString('en-IN')} across ${itemsToQueue.length} customers) queued offline for auto-sync.`);
    };

    setPayingGroupId(item.group?._id);

    if (!navigator.onLine) {
      try {
        await queueGroupItemsOffline();
      } finally {
        setPayingGroupId(null);
      }
      return;
    }

    const newOpts: Record<string, { amount: number; time: number; collectionDate?: string }> = {};
    unpaidMembers.forEach((m: any) => {
      newOpts[m.loanId] = { amount: m.expectedAmount, time: Date.now(), collectionDate: entryCollectionDate };
    });
    setOptimisticPaidLoans(prev => ({ ...prev, ...newOpts }));

    try {
      const caLast4 = chosenMethod === 'BANK_TRANSFER'
        ? (selectedCa?.accountNumber ? String(selectedCa.accountNumber).slice(-4) : getBranchCaLast4(item.group?.branchId))
        : '';
      const grpRes = await api.recordGroupCollection({
        groupId: item.group?._id,
        weekday: selectedDay === 'WEEKLY' ? (item.collectionDay || todayWeekday) : selectedDay,
        date: selectedDate,
        mode: collectionMode,
        paymentMethod: chosenMethod,
        referenceNo: chosenMethod === 'BANK_TRANSFER' && caLast4 ? `CA ****${caLast4}${selectedCa?.label ? ` (${selectedCa.label})` : ''}` : undefined,
        currentAccountId: chosenMethod === 'BANK_TRANSFER' ? selectedCa?._id : undefined,
        collectionDate: entryCollectionDate,
        returnSavings,
        ...(chosenMethod === 'CASH' && returnSavings && savingsReturnSource ? { savingsReturnSource } : {}),
        ...(chosenMethod === 'CASH' && collectionSource ? { collectionSource } : {}),
        ...(authAndLoc.collectionLocation ? { collectionLocation: authAndLoc.collectionLocation } : {})
      });

      const collectedAmt = Number(grpRes?.totalAmount || unpaidMembers.reduce((s: number, m: any) => s + (m.expectedAmount || 0), 0));
      const paidSet = new Set(unpaidMembers.map((m: any) => String(m.loanId)));
      const isMatchingSelectedDate = collectionMode === 'OVERDUE' || !entryCollectionDate || entryCollectionDate === selectedDate;
      const patchGroup = (grpItem: any) => {
        if (String(grpItem?.group?._id) !== String(item.group?._id)) return grpItem;
        return {
          ...grpItem,
          collectedToday: (grpItem.collectedToday || 0) + (isMatchingSelectedDate ? collectedAmt : 0),
          remainingDue: Math.max(0, (grpItem.remainingDue ?? 0) - (isMatchingSelectedDate ? collectedAmt : 0)),
          liveRemainingDue: grpItem.liveRemainingDue !== undefined ? Math.max(0, (grpItem.liveRemainingDue ?? 0) - collectedAmt) : undefined,
          members: (grpItem.members || []).map((m: any) =>
            paidSet.has(String(m.loanId))
              ? {
                  ...m,
                  isPaidToday: true,
                  installmentStatus: 'PAID',
                  todayPaid: (m.todayPaid || 0) + (m.expectedAmount || 0),
                  totalOverdueDue: Math.max(0, (m.totalOverdueDue || 0) - (m.expectedAmount || 0)),
                  outstandingTotal: Math.max(0, (m.outstandingTotal || 0) - (m.expectedAmount || 0)),
                  liveRemaining: 0,
                  expectedAmount: 0
                }
              : m
          )
        };
      };
      queryClient.setQueriesData({ queryKey: ['dailySheet'] }, (old: any) =>
        old?.groups
          ? {
              ...old,
              ...(old.collectedOnCollectionDate !== undefined && old.collectionDate === entryCollectionDate
                ? { collectedOnCollectionDate: (old.collectedOnCollectionDate || 0) + collectedAmt }
                : {}),
              groups: old.groups.map(patchGroup)
            }
          : old
      );
      queryClient.setQueriesData({ queryKey: ['weeklySheet'] }, (old: any) =>
        old?.groups ? { ...old, groups: old.groups.map(patchGroup) } : old
      );

      setOptimisticPaidLoans(prev => {
        const next = { ...prev };
        unpaidMembers.forEach((m: any) => delete next[m.loanId]);
        return next;
      });
      invalidateLedgerAndDashboardQueries(queryClient, [
        ['dailySheet'],
        ['weeklySheet'],
        ['staffCollections'],
        ['loans']
      ]);
    } catch (err: any) {
      // Clear optimistic marks if falling back to IndexedDB queue or failing
      setOptimisticPaidLoans(prev => {
        const next = { ...prev };
        unpaidMembers.forEach((m: any) => delete next[m.loanId]);
        return next;
      });
      if (isOfflineOrNetworkError(err) && canUseOfflineOutbox) {
        await queueGroupItemsOffline();
      } else {
        uiAlert(err.message || 'Failed to record group collection');
      }
    } finally {
      payingGroupIdRef.current = null;
      setPayingGroupId(null);
    }
  };

  const handleMarkWholeGroupPaid = (item: any) => {
    if (payingGroupId === item.group?._id) return;
    const unpaidMembers = item.members?.filter((m: any) => {
      const queuedForLoan = (outboxByLoanId[m.loanId] || []).some(
        (q) => (q.status === 'PENDING' || q.status === 'SYNCING' || q.status === 'FAILED' || q.status === 'CONFLICT') && q.actionType === 'COLLECT'
      );
      const isAlreadyPaid = Boolean(optimisticPaidLoans[m.loanId]) || queuedForLoan || Boolean(m.isCurrentPeriodPaid) || m.isPaidToday || m.installmentStatus === 'PAID' || m.loanStatus === 'BAD_DEBT' || m.status === 'BAD_DEBT' || !m.installmentNumber || m.expectedAmount <= 0;
      return !isAlreadyPaid;
    }) || [];
    if (unpaidMembers.length === 0) return;

    if (!navigator.onLine) {
      if (!canUseOfflineOutbox) {
        uiAlert('You are currently offline. Only Field Collection Staff can queue offline group receipts.');
        return;
      }
      void executeMarkWholeGroupPaid(item, 'CASH');
      return;
    }

    const totalAmt = unpaidMembers.reduce((s: number, m: any) => s + Number(m.expectedAmount || 0), 0);
    const closingSavings = unpaidMembers.reduce((s: number, m: any) => {
      const mSav = Number(m.savingsAmount || 0);
      const mOut = Number(m.outstandingTotal || 0);
      const mExp = Number(m.expectedAmount || 0);
      return s + (mSav > 0 && mOut > 0 && mExp >= mOut - 0.01 ? mSav : 0);
    }, 0);
    setPayModePrompt({
      type: 'GROUP',
      title: `Mark Full Paid — ${item.group?.name || 'Group'}`,
      subtitle: `${unpaidMembers.length} pending member(s) in group`,
      amount: totalAmt,
      branchId: item.group?.branchId,
      groupItem: item,
      closingSavings,
      returnSavings: true,
      assignedStaffLabel: item.group?.staffName || 'Assigned Staff'
    });
  };

  // Open Unified Action Modal (Collect / Advance / Request Reverse)
  const handleOpenActionModal = (member: any, defaultTab?: 'COLLECT' | 'ADVANCE' | 'REVERSE', groupObj?: any) => {
    setActionMember({ ...member, _groupObj: groupObj });
    const hasAnyCollectableDue = (member.overdueWeeks || 0) > 0 || (member.balanceDueUpToToday || 0) > 0 || (member.expectedAmount || 0) > 0;
    const isPaid = !hasAnyCollectableDue && (Boolean(member.isCurrentPeriodPaid) || member.isPaidToday || member.installmentStatus === 'PAID');
    const initialTab = defaultTab || (isPaid ? 'ADVANCE' : 'COLLECT');
    setActionTab(initialTab);
    setReversalReason('');

    if (initialTab === 'ADVANCE') {
      const nextInst = getNextAdvanceInstallment(member, selectedDate, outboxByLoanId[member.loanId]);
      setActionAmount(String(nextInst?.balanceAmount ?? nextInst?.expectedAmount ?? member.installmentExpected ?? ''));
    } else {
      const defaultCollectAmt = member.expectedAmount > 0
        ? member.expectedAmount
        : (member.upcomingInstallments?.[0]?.balanceAmount || member.balanceDueUpToToday || member.installmentExpected || '');
      setActionAmount(String(defaultCollectAmt));
    }

    setPaymentMethod('CASH');
    const firstCa = getBranchCurrentAccounts(groupObj?.branchId)[0];
    setSelectedCurrentAccountKey(firstCa ? (firstCa._id || firstCa.accountNumber) : '');
    setActionReturnSavings(true);
    setActionSavingsSource('');
    setActionCollectionSource('');
    setActionTargetInstId(null);
    setActionTargetLabel('');
    setRemarks('');
    setModalCollectionDate(entryCollectionDate);
    setIsActionModalOpen(true);
  };

  const handleOpenReverseFromCollectedRow = (row: any) => {
    const revPaymentId =
      row.paymentId ||
      (!/^(LEDGER-|offline-|route-)/.test(String(row.id || '')) ? String(row.id) : '');
    if (!revPaymentId) return;

    let matchedGroup: any = row._group || null;
    let matchedMember: any = row._member || null;
    if (!matchedMember && row.loanId) {
      for (const g of rawGroups) {
        const m = (g.members || []).find((mem: any) => String(mem.loanId) === String(row.loanId));
        if (m) {
          matchedMember = m;
          matchedGroup = g.group;
          break;
        }
      }
    }

    const modalMember = matchedMember
      ? {
          ...matchedMember,
          _groupObj: matchedGroup || { _id: row.groupId, name: row.groupName, branchId: row.branchId },
          lastPaymentId: revPaymentId,
          lastReceiptNumber: row.receiptNumber || matchedMember.lastReceiptNumber || 'Receipt',
          lastPaymentAmount: Number(row.amount || matchedMember.lastPaymentAmount || 0),
          lastPaymentMethod: row.paymentMethod || matchedMember.lastPaymentMethod || 'CASH',
          lastPaymentDate: row.paymentDate || matchedMember.lastPaymentDate || null,
          reversalPending: Boolean(row.reversalPending || (matchedMember.lastPaymentId && String(matchedMember.lastPaymentId) === String(revPaymentId) && matchedMember.reversalPending))
        }
      : {
          loanId: String(row.loanId || ''),
          loanNumber: row.loanNumber || '',
          customer: { name: row.customerName || 'Customer', phone: row.customerPhone || '' },
          _groupObj: { _id: row.groupId, name: row.groupName, branchId: row.branchId },
          lastPaymentId: revPaymentId,
          lastReceiptNumber: row.receiptNumber || 'Receipt',
          lastPaymentAmount: Number(row.amount || 0),
          lastPaymentMethod: row.paymentMethod || 'CASH',
          lastPaymentDate: row.paymentDate || null,
          reversalPending: Boolean(row.reversalPending),
          _isFromCollectedRow: true
        };

    setActionMember(modalMember);
    setActionTab('REVERSE');
    setReversalReason('');
    setIsActionModalOpen(true);
  };

  const handleActionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (recordMutation.isPending || isSubmittingActionRef.current) return;

    const parsedAmt = parseFloat(actionAmount);
    if (!actionMember) return;
    if (isNaN(parsedAmt) || parsedAmt <= 0) {
      uiAlert('Please enter a valid collection amount greater than zero.');
      return;
    }
    const maxCollectible = Number(actionMember.outstandingTotal || 0);
    if (maxCollectible > 0 && parsedAmt > maxCollectible) {
      uiAlert(`Amount ₹${parsedAmt.toLocaleString('en-IN')} exceeds remaining loan balance ₹${maxCollectible.toLocaleString('en-IN')}.`);
      return;
    }

    if (!navigator.onLine) {
      if (!canUseOfflineOutbox) {
        uiAlert('Internet connection required to record collections.');
        return;
      }
      if (paymentMethod !== 'CASH') {
        uiAlert('Offline mode strictly supports CASH collections only.');
        return;
      }
    }

    if (!isCollectionStaff && paymentMethod === 'CASH' && !actionCollectionSource) {
      uiAlert('Please select whether this cash collection is held with Assigned Staff or at Office Vault (Counter).');
      return;
    }

    const isFinalClosingWithCashSav = Boolean(
      !isCollectionStaff &&
      paymentMethod === 'CASH' &&
      actionReturnSavings &&
      Number(actionMember.savingsAmount || 0) > 0 &&
      parsedAmt >= Number(actionMember.outstandingTotal || 0) - 0.01 &&
      Number(actionMember.outstandingTotal || 0) > 0
    );
    if (isFinalClosingWithCashSav && !actionSavingsSource) {
      uiAlert(`Please select whether ₹${Number(actionMember.savingsAmount || 0).toLocaleString('en-IN')} savings cash was paid from Branch Vault or deducted from Staff Handover.`);
      return;
    }

    isSubmittingActionRef.current = true;
    setIsSubmittingAction(true);
    let authAndLoc: { ok: boolean; collectionLocation?: CapturedLocation } | null = null;
    try {
      authAndLoc = await resolveCollectionSubmitAuthAndLocation();
    } finally {
      isSubmittingActionRef.current = false;
      setIsSubmittingAction(false);
    }
    if (!authAndLoc) return;

    const isAdvance = actionTab === 'ADVANCE';
    const targetInstObj = isAdvance ? getNextAdvanceInstallment(actionMember, selectedDate, outboxByLoanId[actionMember.loanId]) : null;
    const effectiveCollDate = modalCollectionDate || entryCollectionDate;
    const isTargetRouteToday = Boolean(
      actionMember &&
        ((actionMember.dueDate && getIstDateString(actionMember.dueDate) === effectiveCollDate) ||
          (selectedDate === effectiveCollDate && (selectedDay === todayWeekday || actionMember.collectionDay === todayWeekday)))
    );
    const targetInstId = isAdvance
      ? (targetInstObj?._id || actionMember.installmentId)
      : (actionTargetInstId || (isTargetRouteToday ? actionMember.installmentId : undefined));

    const aUnits = getInstallmentUnits({
      ...actionMember,
      group: actionMember._groupObj,
      collectionDay: actionMember.collectionDay || (selectedDay === 'MONTHLY' ? 'MONTHLY' : undefined)
    });
    const defaultRemark = isAdvance
      ? `Advance collection (${targetInstObj?.installmentNumber ? `${aUnits.singular} ${targetInstObj.installmentNumber}` : 'future'})`
      : actionTargetInstId && actionTargetLabel
        ? `Pending collection — ${actionTargetLabel}`
        : (parsedAmt < actionMember.expectedAmount ? 'Partial payment received' : 'Full payment received');
    const branchCas = getBranchCurrentAccounts(actionMember._groupObj?.branchId);
    const chosenCa = branchCas.find((c: any) => (c._id || c.accountNumber) === selectedCurrentAccountKey) || branchCas[0];
    const actionCaLast4 = paymentMethod === 'BANK_TRANSFER' && chosenCa ? String(chosenCa.accountNumber).slice(-4) : '';

    recordMutation.mutate({
      clientMutationId: generateClientMutationId(),
      loanId: actionMember.loanId,
      amount: parsedAmt,
      paymentMethod: !navigator.onLine ? 'CASH' : paymentMethod,
      referenceNo: paymentMethod === 'BANK_TRANSFER' && actionCaLast4
        ? `CA ****${actionCaLast4}${chosenCa?.label ? ` (${chosenCa.label})` : ''}`
        : undefined,
      currentAccountId: paymentMethod === 'BANK_TRANSFER' ? chosenCa?._id : undefined,
      remarks: remarks || defaultRemark,
      weekday: selectedDay === 'WEEKLY' ? (actionMember.collectionDay || todayWeekday) : selectedDay,
      installmentId: targetInstId,
      actionType: isAdvance ? 'ADVANCE' : 'COLLECT',
      targetInstallmentOnly: false,
      collectionDate: effectiveCollDate,
      returnSavings: actionReturnSavings,
      ...(paymentMethod === 'CASH' && actionReturnSavings && !isCollectionStaff && actionSavingsSource ? { savingsReturnSource: actionSavingsSource } : {}),
      ...(paymentMethod === 'CASH' && !isCollectionStaff && actionCollectionSource ? { collectionSource: actionCollectionSource } : {}),
      ...(authAndLoc.collectionLocation ? { collectionLocation: authAndLoc.collectionLocation } : {}),
      _offlineMeta: {
        member: actionMember,
        group: actionMember._groupObj,
        actionType: actionTab,
        installmentNumber: isAdvance ? targetInstObj?.installmentNumber : actionMember.installmentNumber,
        expectedInstallmentBalance: isAdvance
          ? (targetInstObj?.balanceAmount || targetInstObj?.expectedAmount)
          : actionMember.expectedAmount,
        customerName: actionMember.customer?.name
      }
    });
  };

  // Live Waterfall Allocation Preview (Principal -> Interest -> Savings)
  const liveWaterfallBreakdown = useMemo(() => {
    if (!actionMember || !actionAmount) return null;
    const amt = parseFloat(actionAmount);
    if (isNaN(amt) || amt <= 0) return null;

    let targetInsts: any[] = [];
    if (actionTab === 'ADVANCE') {
      targetInsts = getAdvanceOrderedInstallments(actionMember, selectedDate, outboxByLoanId[actionMember.loanId]);
    } else {
      const effectiveCollDate = modalCollectionDate || getTodayDateString();
      const isTargetRouteToday = Boolean(
        (actionMember.dueDate && getIstDateString(actionMember.dueDate) === effectiveCollDate) ||
          (selectedDate === effectiveCollDate && (selectedDay === todayWeekday || actionMember.collectionDay === todayWeekday))
      );
      const upcoming = [...(actionMember.upcomingInstallments || [])].sort(
        (a: any, b: any) => Number(a.installmentNumber || 0) - Number(b.installmentNumber || 0)
      );
      if (actionTargetInstId) {
        const selIdx = upcoming.findIndex((i: any) => String(i._id) === String(actionTargetInstId));
        if (selIdx > 0) {
          const [selInst] = upcoming.splice(selIdx, 1);
          upcoming.unshift(selInst);
        }
      } else if (actionMember.installmentId && actionMember.expectedAmount > 0) {
        const curIdx = upcoming.findIndex((i: any) => String(i._id) === String(actionMember.installmentId));
        if (isTargetRouteToday) {
          if (curIdx > 0) {
            const [curInst] = upcoming.splice(curIdx, 1);
            upcoming.unshift(curInst);
          } else if (curIdx === -1) {
            upcoming.unshift({
              _id: actionMember.installmentId,
              installmentNumber: actionMember.installmentNumber,
              expectedAmount: actionMember.routeExpected || actionMember.expectedAmount || actionMember.installmentExpected || 0,
              balanceAmount: actionMember.expectedAmount || 0,
              allocatedPrincipal: actionMember.allocatedPrincipal || 0,
              allocatedInterest: actionMember.allocatedInterest || 0,
              allocatedSavings: actionMember.allocatedSavings || 0
            });
          }
        } else if (curIdx === -1) {
          upcoming.push({
            _id: actionMember.installmentId,
            installmentNumber: actionMember.installmentNumber,
            expectedAmount: actionMember.routeExpected || actionMember.expectedAmount || actionMember.installmentExpected || 0,
            balanceAmount: actionMember.expectedAmount || 0,
            allocatedPrincipal: actionMember.allocatedPrincipal || 0,
            allocatedInterest: actionMember.allocatedInterest || 0,
            allocatedSavings: actionMember.allocatedSavings || 0
          });
          upcoming.sort((a: any, b: any) => Number(a.installmentNumber || 0) - Number(b.installmentNumber || 0));
        }
      }
      targetInsts = upcoming.length > 0
        ? upcoming
        : [{
            installmentNumber: actionMember.installmentNumber,
            expectedAmount: actionMember.expectedAmount || actionMember.installmentExpected || 0,
            balanceAmount: actionMember.expectedAmount || actionMember.installmentExpected || 0,
            allocatedPrincipal: actionMember.allocatedPrincipal || 0,
            allocatedInterest: actionMember.allocatedInterest || 0,
            allocatedSavings: actionMember.allocatedSavings || 0
          }];
    }

    let remaining = amt;
    let totalP = 0;
    let totalI = 0;
    let totalS = 0;
    const weeksSummary: { week: number; amount: number; isFull: boolean }[] = [];

    for (const inst of targetInsts) {
      if (remaining <= 0) break;
      const due = inst.balanceAmount ?? inst.expectedAmount ?? 0;
      const alloc = Math.min(remaining, due);
      const prevPaid = Math.max(0, (inst.expectedAmount || due) - due);

      const prevP = Math.min(prevPaid, inst.allocatedPrincipal || 0);
      const prevI = Math.min(Math.max(0, prevPaid - prevP), inst.allocatedInterest || 0);
      const prevS = Math.min(Math.max(0, prevPaid - prevP - prevI), inst.allocatedSavings || 0);

      const capP = Math.max(0, (inst.allocatedPrincipal || 0) - prevP);
      const capI = Math.max(0, (inst.allocatedInterest || 0) - prevI);
      const capS = Math.max(0, (inst.allocatedSavings || 0) - prevS);

      let p = Math.min(alloc, capP);
      let rem = alloc - p;
      let i = Math.min(rem, capI);
      rem -= i;
      let s = Math.min(rem, capS);
      rem -= s;
      if (rem > 0) p += rem;

      totalP += p;
      totalI += i;
      totalS += s;
      remaining -= alloc;

      weeksSummary.push({
        week: inst.installmentNumber,
        amount: alloc,
        isFull: alloc >= due
      });
    }

    if (remaining > 0) {
      totalP += remaining;
    }

    return {
      totalP,
      totalI,
      totalS,
      weeksSummary
    };
  }, [actionMember, actionAmount, actionTab, modalCollectionDate, selectedDate, selectedDay, todayWeekday, outboxByLoanId]);

  const actionUnits = getInstallmentUnits(
    actionMember
      ? {
          ...actionMember,
          group: actionMember._groupObj,
          collectionDay: actionMember.collectionDay || (selectedDay === 'MONTHLY' ? 'MONTHLY' : undefined)
        }
      : undefined
  );

  const isWeekly = selectedDay === 'WEEKLY' && isManagerOrAdmin;
  const isLoading = isWeekly ? isWeeklyLoading : isDailyLoading;
  const isFetching = isWeekly ? isWeeklyFetching : isDailyFetching;
  const modeCounts = (isWeekly ? weeklySheetData?.modeCounts : dailySheetData?.modeCounts) || { live: 0, overdue: 0, all: 0 };
  const rawGroups = useMemo(
    () => (isWeekly ? (weeklySheetData?.groups || []) : (dailySheetData?.groups || [])),
    [isWeekly, weeklySheetData, dailySheetData]
  );
  const isRouteSkeleton = (isLoading && rawGroups.length === 0) || (isWeekly ? isWeeklyPlaceholder : isDailyPlaceholder);

  // Filter groups and members by search term
  const groups = useMemo(() => {
    if (!search.trim()) return rawGroups;
    const term = search.toLowerCase();
    return rawGroups
      .map((item: any) => {
        const matchGroup = item.group?.name?.toLowerCase().includes(term) ||
                           matchesGroupCodeSearch(item.group?.groupCode, term) ||
                           item.group?.area?.toLowerCase().includes(term) ||
                           item.group?.staffName?.toLowerCase().includes(term) ||
                           item.group?.headName?.toLowerCase().includes(term) ||
                           String(item.group?.headPhone || '').toLowerCase().includes(term) ||
                           item.collectionDay?.toLowerCase().includes(term);

        const matchingMembers = item.members?.filter((m: any) =>
          m.customer?.name?.toLowerCase().includes(term) ||
          m.customer?.phone?.toLowerCase().includes(term) ||
          matchesCustomerIdSearch(m.customer?.customerId, term) ||
          m.customer?.area?.toLowerCase().includes(term) ||
          (m.customer?.nomineeName || m.nomineeName || '').toLowerCase().includes(term) ||
          (m.customer?.nomineePhone || m.nomineePhone || '').toLowerCase().includes(term) ||
          matchesLoanNumberSearch(m.loanNumber, term)
        );

        if (matchGroup) return item;
        if (matchingMembers && matchingMembers.length > 0) {
          return { ...item, members: matchingMembers };
        }
        return null;
      })
      .filter(Boolean);
  }, [rawGroups, search]);

  const getMemberQueuedAmounts = (mem: any) => {
    const items = (outboxByLoanId[mem.loanId] || []).filter(
      (q) =>
        (q.status === 'PENDING' || q.status === 'SYNCING') &&
        q.actionType === 'COLLECT' &&
        (q.collectionDate === selectedDate || (mem.installmentId && q.installmentId === mem.installmentId)) &&
        !mem.isPaidToday
    );
    let queuedLiveAmt = 0;
    let queuedOnDateAmt = 0;
    for (const q of items) {
      const a = Number(q.amount || 0);
      queuedLiveAmt += a;
      if (!q.collectionDate || q.collectionDate === selectedDate) {
        queuedOnDateAmt += a;
      }
    }
    const opt = optimisticPaidLoans[mem.loanId];
    const optLiveAmt = opt && !mem.isPaidToday ? Number(opt.amount || 0) : 0;
    const optOnDateAmt =
      opt && !mem.isPaidToday && (!opt.collectionDate || opt.collectionDate === selectedDate)
        ? Number(opt.amount || 0)
        : 0;
    return {
      items,
      queuedLiveAmt,
      queuedOnDateAmt,
      optInfo: opt,
      optLiveAmt,
      optOnDateAmt,
      totalLiveAdded: queuedLiveAmt + optLiveAmt,
      totalOnDateAdded: queuedOnDateAmt + optOnDateAmt
    };
  };

  // Show pending groups first and move fully settled (100% collected) groups to the bottom
  const displayGroups = useMemo(() => {
    const isGroupFullySettled = (item: any) => {
      let optOnDateGroup = 0;
      let optLiveGroup = 0;
      for (const mem of item.members || []) {
        const qa = getMemberQueuedAmounts(mem);
        optOnDateGroup += qa.totalOnDateAdded;
        optLiveGroup += qa.totalLiveAdded;
      }
      const grpExpected = item.expectedTotal || 0;
      const grpCollected = (item.collectedToday || 0) + optOnDateGroup;
      const rawGrpRem = item.liveRemainingDue !== undefined
        ? item.liveRemainingDue
        : item.remainingDue !== undefined
        ? item.remainingDue
        : Math.max(0, grpExpected - grpCollected);
      const grpRemaining = Math.max(0, rawGrpRem - optLiveGroup);
      const hasUnpaidMemberDues = Boolean(
        item.members?.some((mem: any) => {
          if (mem.installmentStatus === 'BAD_DEBT' || mem.isBadDebt) {
            return false;
          }
          const qa = getMemberQueuedAmounts(mem);
          const dueAmt = getMemberDueAmountForMode(mem, collectionMode);
          const liveBase = collectionMode === 'OVERDUE' ? dueAmt : Number(mem.liveRemaining ?? dueAmt ?? 0);
          const netDue = Math.max(0, liveBase - qa.totalLiveAdded);
          if (collectionMode === 'OVERDUE') {
            return netDue > 0;
          }
          const isPeriodDone = Boolean(mem.isCurrentPeriodPaid) || mem.isPaidToday || mem.installmentStatus === 'PAID';
          return !isPeriodDone && netDue > 0;
        })
      );
      return grpRemaining <= 0 && !hasUnpaidMemberDues;
    };

    return [...groups].sort((a: any, b: any) => {
      const aDone = isGroupFullySettled(a) ? 1 : 0;
      const bDone = isGroupFullySettled(b) ? 1 : 0;
      return aDone - bDone;
    });
  }, [groups, outboxByLoanId, optimisticPaidLoans, selectedDate, collectionMode]);

  const collectionsViewMode: 'MODERN' | 'CLASSIC' = user?.collectionsViewMode === 'CLASSIC' ? 'CLASSIC' : 'MODERN';
  const isModernView = collectionsViewMode === 'MODERN';

  // In Modern view, all groups default collapsed with a "Pay" / "Paid" toggle on load/refresh/route change
  const [expandedGroupIds, setExpandedGroupIds] = useScopedState<Record<string, boolean>>(
    EMPTY_EXPANDED_GROUPS,
    `${selectedDay}|${selectedDate}|${collectionMode}|${selectedStaffId}|${collectionsViewMode}`
  );

  const visibleGroupCount = useProgressiveRender(
    displayGroups.length,
    isModernView ? 25 : 6,
    isModernView ? 25 : 8,
    Boolean(search.trim())
  );
  const renderedGroups = useMemo(
    () => displayGroups.slice(0, visibleGroupCount),
    [displayGroups, visibleGroupCount]
  );

  // Overall route statistics (include queued offline collections matching the active route/date)
  const { visibleRouteOfflineAdded, visibleRouteOfflineLiveAdded } = useMemo(() => {
    let onDateTotal = 0;
    let liveTotal = 0;
    for (const g of rawGroups) {
      for (const m of g.members || []) {
        const qa = getMemberQueuedAmounts(m);
        onDateTotal += isWeekly ? qa.queuedLiveAmt : qa.queuedOnDateAmt;
        liveTotal += qa.queuedLiveAmt;
      }
    }
    return { visibleRouteOfflineAdded: onDateTotal, visibleRouteOfflineLiveAdded: liveTotal };
  }, [isWeekly, rawGroups, outboxByLoanId, selectedDate, optimisticPaidLoans]);

  const totalRouteExpected = isWeekly 
    ? (weeklySheetData?.weeklySummary?.weeklyExpected || 0)
    : rawGroups.reduce((sum: number, g: any) => sum + (g.expectedTotal || 0), 0);

  const isMonthlySheet = selectedDay === 'MONTHLY';
  const totalRouteCollected = isWeekly
    ? ((weeklySheetData?.weeklySummary?.weeklyCollected || 0) + visibleRouteOfflineAdded)
    : isMonthlySheet
    ? (rawGroups.reduce((sum: number, g: any) => sum + (g.collectedToday || 0), 0) + visibleRouteOfflineAdded)
    : ((dailySheetData?.collectedOnCollectionDate ?? rawGroups.reduce((sum: number, g: any) => sum + (g.collectedToday || 0), 0)) + visibleRouteOfflineAdded);

  const { collectedMembersCount, notCollectedMembersCount } = useMemo(() => {
    const offlineQueuedLoanIds = new Set<string>();
    let paidInRoute = 0;
    let unpaidInRoute = 0;
    for (const g of rawGroups) {
      for (const m of g.members || []) {
        const qa = getMemberQueuedAmounts(m);
        const queuedForDate = isWeekly ? qa.queuedLiveAmt > 0 : qa.queuedOnDateAmt > 0;
        if (queuedForDate) offlineQueuedLoanIds.add(String(m.loanId));
        const isBadDebt = m.installmentStatus === 'BAD_DEBT' || m.status === 'BAD_DEBT' || m.loanStatus === 'BAD_DEBT';
        const hasTodayOrQueuedPay = (m.todayPaid || 0) > 0 || m.isPaidToday || (isWeekly ? qa.totalLiveAdded > 0 : qa.totalOnDateAdded > 0);
        if (hasTodayOrQueuedPay) {
          paidInRoute++;
        }
        const dueAmt = getMemberDueAmountForMode(m, collectionMode);
        const rawLive = collectionMode === 'OVERDUE' ? dueAmt : Number(m.liveRemaining ?? dueAmt ?? 0);
        const netLiveDue = Math.max(0, rawLive - qa.totalLiveAdded);
        if (!isBadDebt && netLiveDue > 0) {
          unpaidInRoute++;
        }
      }
    }
    const collectedCnt = isWeekly && typeof weeklySheetData?.weeklySummary?.collectedMembersCount === 'number'
      ? weeklySheetData.weeklySummary.collectedMembersCount + offlineQueuedLoanIds.size
      : !isWeekly && !isMonthlySheet && typeof dailySheetData?.collectedMembersCount === 'number'
      ? dailySheetData.collectedMembersCount + offlineQueuedLoanIds.size
      : paidInRoute;
    return { collectedMembersCount: collectedCnt, notCollectedMembersCount: unpaidInRoute };
  }, [rawGroups, outboxByLoanId, optimisticPaidLoans, selectedDate, collectionMode, isWeekly, isMonthlySheet, dailySheetData, weeklySheetData]);

  const { summaryCollectedRows, summaryShortfallRows, summaryNotCollectedRows } = useMemo(() => {
    const collectedRows: any[] = [];
    const shortfallRows: any[] = [];
    const notCollectedRows: any[] = [];

    for (const g of rawGroups) {
      const grpDay = String(g.group?.collectionDay || '').toUpperCase();
      for (const m of g.members || []) {
        const qa = getMemberQueuedAmounts(m);
        const isBadDebt = m.installmentStatus === 'BAD_DEBT' || m.status === 'BAD_DEBT' || m.loanStatus === 'BAD_DEBT';
        const dueAmt = getMemberDueAmountForMode(m, collectionMode);
        const rawLive = collectionMode === 'OVERDUE' ? dueAmt : Number(m.liveRemaining ?? dueAmt ?? 0);
        const netLiveDue = Math.max(0, rawLive - qa.totalLiveAdded);

        if (!isBadDebt && netLiveDue > 0) {
          notCollectedRows.push({
            id: String(m.loanId),
            loanId: String(m.loanId),
            loanNumber: m.loanNumber || '',
            customerName: m.customer?.name || 'Customer',
            customerPhone: m.customer?.phone || '',
            groupId: String(g.group?._id || ''),
            groupKey: String(g.group?._id || g.group?.groupCode || ''),
            groupName: g.group?.name || 'Group',
            collectionDay: grpDay,
            repaymentFrequency: String(m.repaymentFrequency || (grpDay === 'MONTHLY' ? 'MONTHLY' : 'WEEKLY')).toUpperCase(),
            staffName: g.group?.staffName || 'Branch Staff',
            installmentNumber: m.installmentNumber || null,
            tenureWeeks: m.tenureWeeks || null,
            dueDate: m.dueDate || null,
            dueAmt: netLiveDue,
            overdueWeeks: Number(m.overdueWeeks || 0),
            status: m.installmentStatus === 'CLOSED_OD' || m.loanStatus === 'CLOSED_OD'
              ? 'OVERDUE'
              : m.installmentStatus === 'BAD_DEBT' || m.loanStatus === 'BAD_DEBT'
              ? 'BAD DEBTS'
              : (m.todayPaid || 0) > 0 || m.installmentStatus === 'PARTIAL'
              ? 'PARTIAL'
              : (m.installmentStatus === 'LIVE_OD' || m.installmentStatus === 'OVERDUE' || m.loanStatus === 'LIVE_OD' || Number(m.overdueWeeks || 0) > 0)
              ? 'PENDING'
              : 'UPCOMING'
          });
        }

        const routeShortfallRaw = collectionMode === 'OVERDUE'
          ? (!isBadDebt ? Math.max(0, dueAmt - qa.totalOnDateAdded) : 0)
          : Math.max(0, Number(m.routeRemaining || 0) - qa.totalOnDateAdded);
        if (routeShortfallRaw > 0 && !isBadDebt) {
          const liveNow = Math.min(routeShortfallRaw, netLiveDue);
          const paidLaterAmt = Math.max(0, routeShortfallRaw - liveNow);
          shortfallRows.push({
            id: `sf-${m.loanId}`,
            loanId: String(m.loanId),
            loanNumber: m.loanNumber || '',
            customerName: m.customer?.name || 'Customer',
            customerPhone: m.customer?.phone || '',
            groupId: String(g.group?._id || ''),
            groupKey: String(g.group?._id || g.group?.groupCode || ''),
            groupName: g.group?.name || 'Group',
            collectionDay: grpDay,
            repaymentFrequency: String(m.repaymentFrequency || (grpDay === 'MONTHLY' ? 'MONTHLY' : 'WEEKLY')).toUpperCase(),
            staffName: g.group?.staffName || 'Branch Staff',
            installmentNumber: m.installmentNumber || null,
            tenureWeeks: m.tenureWeeks || null,
            dueDate: m.dueDate || null,
            dueAmt: routeShortfallRaw,
            liveDueAmt: liveNow,
            paidLaterAmt,
            paidLaterDate: m.paidAfterRouteAt || (paidLaterAmt > 0 ? m.paidDate : null),
            isClearedLater: paidLaterAmt > 0 && liveNow <= 0,
            overdueWeeks: Number(m.overdueWeeks || 0),
            status: paidLaterAmt > 0 && liveNow <= 0 ? 'PAID_LATER' : paidLaterAmt > 0 ? 'PARTIAL_LATER' : 'UNPAID'
          });
        }

        const useRawGroupsForCollected = isMonthlySheet || (isWeekly && !Array.isArray(weeklySheetData?.collectedEntries));
        if (useRawGroupsForCollected) {
          const hasRouteColl = (m.todayPaid || 0) > 0 || m.isPaidToday || (isWeekly ? qa.totalLiveAdded > 0 : qa.totalOnDateAdded > 0);
          if (hasRouteColl) {
            const offlineAmt = isWeekly ? qa.queuedLiveAmt : qa.queuedOnDateAmt;
            const optCollAmt = isWeekly ? qa.optLiveAmt : qa.optOnDateAmt;
            const paidAmt = (m.todayPaid || 0) + offlineAmt + optCollAmt;
            collectedRows.push({
              id: `route-${m.loanId}`,
              paymentId: m.lastPaymentId ? String(m.lastPaymentId) : '',
              reversalPending: Boolean(m.reversalPending),
              branchId: g.group?.branchId,
              receiptNumber: m.lastReceiptNumber || (offlineAmt > 0 ? 'OFFLINE QUEUED' : 'RECORDED'),
              loanId: String(m.loanId),
              loanNumber: m.loanNumber || '',
              customerName: m.customer?.name || 'Customer',
              customerPhone: m.customer?.phone || '',
              groupId: String(g.group?._id || ''),
              groupKey: String(g.group?._id || g.group?.groupCode || ''),
              groupName: g.group?.name || 'Group',
              collectionDay: grpDay,
              repaymentFrequency: String(m.repaymentFrequency || (grpDay === 'MONTHLY' ? 'MONTHLY' : 'WEEKLY')).toUpperCase(),
              isOffRoute: false,
              staffName: g.group?.staffName || 'Branch Staff',
              installmentNumbers: m.installmentNumber ? [m.installmentNumber] : [],
              paymentMethod: m.lastPaymentMethod || 'CASH',
              paymentDate: m.lastPaymentDate || m.paidDate || (qa.optInfo ? new Date(qa.optInfo.time).toISOString() : selectedDate),
              recordedAt: m.lastPaymentDate || m.paidDate || (qa.optInfo ? new Date(qa.optInfo.time).toISOString() : selectedDate),
              amount: paidAmt,
              _member: m,
              _group: g.group
            });
          }
        }
      }
    }

    if (!isMonthlySheet && (!isWeekly || Array.isArray(weeklySheetData?.collectedEntries))) {
      const apiEntries = isWeekly
        ? (Array.isArray(weeklySheetData?.collectedEntries) ? weeklySheetData.collectedEntries : [])
        : (Array.isArray(dailySheetData?.collectedEntries) ? dailySheetData.collectedEntries : []);
      for (const e of apiEntries) {
        collectedRows.push({
          ...e,
          paymentId: !/^(LEDGER-|offline-|route-)/.test(String(e.id || '')) ? String(e.id) : '',
          groupKey: String(e.groupId || e.groupCode || '')
        });
      }
      for (const g of rawGroups) {
        for (const m of g.members || []) {
          const qa = getMemberQueuedAmounts(m);
          if (qa.queuedOnDateAmt > 0) {
            collectedRows.unshift({
              id: `offline-${m.loanId}`,
              receiptNumber: 'OFFLINE QUEUED',
              loanId: String(m.loanId),
              loanNumber: m.loanNumber || '',
              customerName: m.customer?.name || 'Customer',
              customerPhone: m.customer?.phone || '',
              groupId: String(g.group?._id || ''),
              groupKey: String(g.group?._id || g.group?.groupCode || ''),
              groupName: g.group?.name || 'Group',
              collectionDay: String(g.group?.collectionDay || '').toUpperCase(),
              repaymentFrequency: String(m.repaymentFrequency || (String(g.group?.collectionDay || '').toUpperCase() === 'MONTHLY' ? 'MONTHLY' : 'WEEKLY')).toUpperCase(),
              isOffRoute: false,
              staffName: g.group?.staffName || 'Branch Staff',
              installmentNumbers: m.installmentNumber ? [m.installmentNumber] : [],
              paymentMethod: qa.items[0]?.paymentMethod || 'CASH',
              paymentDate: selectedDate,
              recordedAt: new Date().toISOString(),
              amount: qa.queuedOnDateAmt
            });
          }
        }
      }
    }

    return { summaryCollectedRows: collectedRows, summaryShortfallRows: shortfallRows, summaryNotCollectedRows: notCollectedRows };
  }, [rawGroups, outboxByLoanId, optimisticPaidLoans, selectedDate, collectionMode, isWeekly, isMonthlySheet, dailySheetData, weeklySheetData]);

  // Historical shortfall on the selected route date (uncollected as of that route day end)
  const totalRouteRemaining = isWeekly
    ? Math.max(0, (weeklySheetData?.weeklySummary?.weeklyRemaining ?? rawGroups.reduce((sum: number, g: any) => sum + (g.remainingDue || 0), 0)) - visibleRouteOfflineAdded)
    : Math.max(0, rawGroups.reduce((sum: number, g: any) => sum + (g.remainingDue !== undefined ? g.remainingDue : Math.max(0, (g.expectedTotal || 0) - (g.collectedToday || 0))), 0) - visibleRouteOfflineAdded);

  // Live unpaid remaining balance right now (drops to ₹0 once later-day payments clear the route shortfall)
  const totalLiveRemaining = isWeekly
    ? Math.max(0, (weeklySheetData?.weeklySummary?.weeklyLiveRemaining ?? totalRouteRemaining) - visibleRouteOfflineLiveAdded)
    : Math.max(0, rawGroups.reduce((sum: number, g: any) => sum + (g.liveRemainingDue !== undefined ? g.liveRemainingDue : (g.remainingDue !== undefined ? g.remainingDue : Math.max(0, (g.expectedTotal || 0) - (g.collectedToday || 0)))), 0) - visibleRouteOfflineLiveAdded);

  const totalPaidAfterRoute = Math.max(0, totalRouteRemaining - totalLiveRemaining);

  const totalRouteMembers = isWeekly
    ? (weeklySheetData?.weeklySummary?.totalMembers || 0)
    : rawGroups.reduce((sum: number, g: any) => sum + (g.members?.length || 0), 0);

  const totalRouteGroups = isWeekly
    ? (weeklySheetData?.weeklySummary?.totalGroups || 0)
    : rawGroups.length;

  const weeklyDays = weeklySheetData?.days || {};

  const handleDownloadRoutesOffline = async () => {
    if (!navigator.onLine) {
      uiAlert('Connect to internet once to download all 7 weekday routes onto this phone.');
      return;
    }
    if (!activeBranchId || !activeUserId) return;
    setIsPrefetchingRoutes(true);
    try {
      const res = await prefetchStaffRoutesForOffline(queryClient, {
        branchId: activeBranchId,
        userId: activeUserId
      });
      setLastPrefetchAt(Date.now());
      setOfflineBannerMsg(`Downloaded ${res.cachedDays} weekday route schedules cleanly to your phone for offline use.`);
    } catch (err: any) {
      uiAlert(err?.message || 'Failed to download offline routes');
    } finally {
      setIsPrefetchingRoutes(false);
    }
  };

  const handleManualSyncNow = async () => {
    if (!navigator.onLine) {
      uiAlert('Still offline. Sync will run automatically as soon as mobile data / Wi-Fi returns.');
      return;
    }
    setIsManualSyncing(true);
    try {
      const summary = await syncOfflineOutbox(queryClient, {
        userId: activeUserId
      });
      if (summary.conflicts > 0) {
        setIsConflictModalOpen(true);
      } else if (summary.synced > 0 || summary.alreadySynced > 0) {
        const receiptList = summary.syncedReceipts.map((r) => r.receiptNumber).join(', ');
        setOfflineBannerMsg(
          `Synced ${summary.synced + summary.alreadySynced} offline collection(s) successfully${receiptList ? ` (${receiptList})` : ''}.`
        );
      } else if (summary.failed > 0) {
        setIsConflictModalOpen(true);
      }
    } finally {
      setIsManualSyncing(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Staff GPS Status Banner (visible only for COLLECTION_STAFF when GPS is OFF, blocked, or not yet enabled) */}
      {isCollectionStaffRole && (gpsStatus === 'prompt' || gpsStatus === 'denied' || gpsStatus === 'off') && (
        <div
          className={`rounded-2xl border p-3.5 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs ${
            gpsStatus === 'prompt'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
              : 'bg-rose-50 border-rose-200 text-rose-950'
          }`}
        >
          <div className="flex items-start sm:items-center gap-3">
            <div
              className={`w-9 h-9 rounded-xl flex items-center justify-center border shrink-0 ${
                gpsStatus === 'prompt'
                  ? 'bg-emerald-100 border-emerald-300 text-emerald-700'
                  : 'bg-rose-100 border-rose-300 text-rose-700'
              }`}
            >
              {gpsStatus === 'denied' ? (
                <ShieldAlert className="w-4 h-4" />
              ) : gpsStatus === 'off' ? (
                <WifiOff className="w-4 h-4" />
              ) : (
                <Navigation className="w-4 h-4" />
              )}
            </div>
            <div className="text-xs leading-snug">
              <p className="font-black">
                {gpsStatus === 'denied'
                  ? 'Browser Location Permission is Blocked'
                  : gpsStatus === 'off'
                    ? 'Device GPS / Location is Turned OFF'
                    : 'GPS Location is Not Enabled'}
              </p>
              <p className="text-[11px] opacity-85 mt-0.5">
                {gpsStatus === 'denied'
                  ? 'Tap the lock/settings icon in your browser bar -> Allow Location, then click Enable GPS.'
                  : gpsStatus === 'off'
                    ? 'Turn ON Location / GPS in your phone settings so Paid receipts can be marked.'
                    : 'Enable GPS now so Paid taps lock location immediately without waiting.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={enablingGps}
            onClick={async () => {
              setEnablingGps(true);
              try {
                await requestEnableGps(true);
              } finally {
                setEnablingGps(false);
              }
            }}
            className={`inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-xs font-black text-white shadow-xs transition cursor-pointer shrink-0 disabled:opacity-60 ${
              gpsStatus === 'prompt'
                ? 'bg-emerald-600 hover:bg-emerald-500'
                : 'bg-rose-600 hover:bg-rose-500'
            }`}
          >
            {enablingGps ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Navigation className="w-3.5 h-3.5" />}
            <span>{enablingGps ? 'Enabling GPS...' : gpsStatus === 'prompt' ? 'Enable GPS' : 'Retry / Enable GPS'}</span>
          </button>
        </div>
      )}

      {/* Header: Title and Quick Action Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-3">
            <h2 className="text-2xl font-black text-stone-900 tracking-tight">
              Daily Collections & Route Register
            </h2>
            {isFetching && !isLoading && (
              <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-500/10 border border-amber-500/20 text-amber-800 text-[11px] font-bold backdrop-blur-xs animate-pulse">
                <RotateCcw className="w-3 h-3 animate-spin text-amber-600" />
                <span>Syncing live route...</span>
              </div>
            )}
          </div>
          <p className="text-xs text-stone-500 font-medium mt-0.5">
            Organized by collection weekday and consolidated weekly routes. Mark installments as Paid or record partial amounts.
          </p>
        </div>

        {/* Action Buttons: Date Selector & Staff Denominations */}
        <div className="flex items-center gap-2 flex-wrap">
          {/* Date Selector for Viewing Collections & Denominations for a Specific Route Schedule Date */}
          <div className="flex items-center gap-2">
          <DateInputWithArrows
            compact={false}
            value={selectedDate}
            title="Filter route & scheduled installments by date"
            onChange={(newDate) => {
              if (!newDate) return;
              setSelectedDate(newDate);
              setDenomDate(newDate);
              const dayNames = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
              const parts = newDate.split('-');
              const dateObj = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
              const correspondingDay = dayNames[dateObj.getDay()];
              if (selectedDay !== 'WEEKLY' && selectedDay !== 'MONTHLY') {
                setSelectedDay(correspondingDay);
              }
            }}
          />
            {selectedDate !== getTodayDateString() && (
              <button
                type="button"
                onClick={() => {
                  const today = getTodayDateString();
                  setSelectedDate(today);
                  setDenomDate(today);
                  if (selectedDay !== 'WEEKLY' && selectedDay !== 'MONTHLY') {
                    setSelectedDay(todayWeekday);
                  }
                }}
                className="text-[10px] bg-amber-100 hover:bg-amber-200 text-amber-900 px-1.5 py-0.5 rounded font-black cursor-pointer transition"
                title="Reset to today's date"
              >
                Today
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={handleOpenStaffDenomModal}
            className="px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center gap-2 cursor-pointer shadow-xs border bg-white text-stone-800 border-[#cde0d3] hover:bg-[#edf5ef]"
            title="Open staff field collection denominations handover dialog"
          >
            <Wallet className="w-4 h-4 text-amber-700" />
            <span>{isCollectionStaff ? 'My Handover Denominations' : 'Staff Denominations'}</span>
          </button>

          {/* Compact Download All Routes Button with Permanent Last-Synced Timestamp (Collection Staff) */}
          {canUseOfflineOutbox && (
            <button
              type="button"
              onClick={handleDownloadRoutesOffline}
              disabled={isPrefetchingRoutes || isOffline}
              className="px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-2 cursor-pointer shadow-xs border bg-white dark:bg-[#112419] text-stone-800 dark:text-stone-100 border-[#cde0d3] dark:border-[#244733] hover:bg-[#edf5ef] dark:hover:bg-[#173122] disabled:opacity-60 shrink-0"
              title={
                isOffline
                  ? 'Offline: Showing last downloaded route sync time'
                  : 'Download all 7 weekday routes onto this phone before heading to zero-network villages'
              }
            >
              <CloudDownload className={`w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 ${isPrefetchingRoutes ? 'animate-bounce' : ''}`} />
              <span>{isPrefetchingRoutes ? 'Downloading...' : 'Download All Routes'}</span>
              {lastPrefetchAt && (
                <span className="text-[10px] font-black text-emerald-900 dark:text-emerald-300 bg-emerald-100 dark:bg-emerald-950/90 border border-emerald-300 dark:border-emerald-700/70 px-2 py-0.5 rounded-md whitespace-nowrap">
                  Synced {new Date(lastPrefetchAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
                </span>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Active Offline / Queue / Conflict / Feedback Banner (hidden when online & synced) */}
      {(isOffline || outboxItems.length > 0 || Boolean(offlineBannerMsg)) && (
        <div
          className={`rounded-2xl p-3.5 border shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-3 transition ${
            conflictOutboxItems.length > 0
              ? 'bg-rose-50 dark:bg-rose-950/30 border-rose-300 dark:border-rose-800 text-rose-950 dark:text-rose-100'
              : isOffline
              ? 'bg-amber-50 dark:bg-amber-950/30 border-amber-300 dark:border-amber-800 text-amber-950 dark:text-amber-100'
              : pendingOutboxItems.length > 0
              ? 'bg-sky-50 dark:bg-sky-950/30 border-sky-300 dark:border-sky-800 text-sky-950 dark:text-sky-100'
              : 'bg-emerald-50/70 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-900/50 text-emerald-950 dark:text-emerald-100'
          }`}
        >
          <div className="flex items-start sm:items-center gap-2.5 text-xs">
            {conflictOutboxItems.length > 0 ? (
              <AlertTriangle className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5 sm:mt-0" />
            ) : isOffline ? (
              <WifiOff className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5 sm:mt-0" />
            ) : pendingOutboxItems.length > 0 ? (
              <CloudUpload className="w-5 h-5 text-sky-600 dark:text-sky-400 shrink-0 mt-0.5 sm:mt-0" />
            ) : (
              <Wifi className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5 sm:mt-0" />
            )}

            <div className="space-y-0.5">
              <div className="font-black flex items-center gap-2 flex-wrap">
                {conflictOutboxItems.length > 0 ? (
                  <span>{conflictOutboxItems.length} Sync Conflict(s) Require Your Review</span>
                ) : isOffline ? (
                  <span>
                    Offline Field Mode Active {canUseOfflineOutbox ? '• Cash Collections Queue Enabled' : '• Read-Only Cached View'}
                  </span>
                ) : pendingOutboxItems.length > 0 ? (
                  <span>
                    {pendingOutboxItems.length} Offline Cash Collection(s) Queued (₹{offlineCollectedCashTotal.toLocaleString('en-IN')})
                  </span>
                ) : (
                  <span>Offline Route Sync Updated</span>
                )}

                {lastPrefetchAt && (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-white/80 dark:bg-black/30 border border-black/10 dark:border-white/10">
                    Routes synced {new Date(lastPrefetchAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
                  </span>
                )}
              </div>

              <p className="text-[11px] opacity-85 font-medium">
                {offlineBannerMsg
                  ? offlineBannerMsg
                  : isOffline
                  ? canUseOfflineOutbox
                    ? 'You can view downloaded routes and mark CASH receipts offline. Everything syncs safely with sequential receipts once signal returns.'
                    : 'Viewing cached routes offline. Internet connection is required for non-field accounts to modify records.'
                  : conflictOutboxItems.length > 0
                  ? 'Some offline receipts overlapped with online collections or loan closures while you were away. Tap Review Conflicts to resolve.'
                  : 'All 7 weekday routes stay cached in IndexedDB for zero-network villages and fast 0ms loading.'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap shrink-0">
            {offlineBannerMsg && (
              <button
                type="button"
                onClick={() => setOfflineBannerMsg(null)}
                className="p-1 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 text-xs opacity-70 cursor-pointer"
                title="Dismiss notice"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}

            {canUseOfflineOutbox && !isOffline && pendingOutboxItems.length > 0 && (
              <button
                type="button"
                onClick={handleManualSyncNow}
                disabled={isManualSyncing}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-sky-700 hover:bg-sky-600 text-white rounded-xl text-xs font-black shadow-xs transition cursor-pointer disabled:opacity-50"
              >
                <CloudUpload className={`w-3.5 h-3.5 ${isManualSyncing ? 'animate-pulse' : ''}`} />
                <span>{isManualSyncing ? 'Syncing...' : `Sync Now (${pendingOutboxItems.length})`}</span>
              </button>
            )}

            {outboxItems.some((i) => i.status === 'CONFLICT' || i.status === 'FAILED') && (
              <button
                type="button"
                onClick={() => setIsConflictModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-rose-700 hover:bg-rose-600 text-white rounded-xl text-xs font-black shadow-xs transition cursor-pointer"
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                <span>Review Conflicts ({outboxItems.filter((i) => i.status === 'CONFLICT' || i.status === 'FAILED').length})</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Route & Officer Selection Bar */}
      <div className="flex flex-col gap-3">
        {/* Officer Switcher (Left) + Live / Overdue / All Switcher (Right Corner) */}
        <div className="flex items-center justify-between gap-2 flex-wrap bg-[#f9fcfa] dark:bg-[#112419] p-2 rounded-2xl border border-[#cde0d3] dark:border-[#244733]">
          {isManagerOrAdmin && staffList.length > 0 ? (
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs font-bold text-stone-600 dark:text-stone-300 flex items-center gap-1.5 pl-1 shrink-0">
                <Users className="w-4 h-4 text-amber-700 dark:text-amber-400" />
                Officer View:
              </span>
              <div className="flex items-center bg-[#dcebe0] dark:bg-[#163322] p-1 rounded-xl border border-[#cde0d3] dark:border-[#244733] shadow-xs flex-wrap gap-1">
                <button
                  type="button"
                  onClick={() => setSelectedStaffId('ALL')}
                  className={`px-3 py-1 rounded-lg text-xs font-bold transition cursor-pointer ${
                    selectedStaffId === 'ALL'
                      ? 'bg-[#1f6337] text-white shadow-xs'
                      : 'text-stone-700 dark:text-stone-300 hover:text-stone-900'
                  }`}
                >
                  All Officers
                </button>
                {staffList.map((st: any) => (
                  <button
                    key={st._id}
                    type="button"
                    onClick={() => setSelectedStaffId(st._id)}
                    className={`px-3 py-1 rounded-lg text-xs font-bold transition cursor-pointer ${
                      selectedStaffId === st._id
                        ? 'bg-[#1f6337] text-white shadow-xs'
                        : 'text-stone-700 dark:text-stone-300 hover:text-stone-900'
                    }`}
                  >
                    {st.name}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div />
          )}

          {/* Search Bar + Collection View Switcher: Live | Overdue (CLOSED_OD) | All */}
          <div className="flex items-center gap-2 flex-wrap ml-auto w-full xl:w-auto justify-end">
            <div className="relative flex-1 min-w-[210px] sm:w-64 sm:flex-initial">
              <Search className="w-4 h-4 text-stone-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search customer, phone, group code, area..."
                className="w-full pl-9 pr-8 py-2 bg-white border border-[#cde0d3] rounded-xl text-xs font-medium text-stone-800 focus:outline-none focus:border-emerald-600 shadow-xs"
              />
              {search && (
                <button
                  onClick={() => setSearch('')}
                  className="absolute right-2.5 top-2.5 text-stone-400 hover:text-stone-700 cursor-pointer"
                  title="Clear search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5 bg-[#edf5ef] dark:bg-[#163322] p-1 rounded-xl border border-[#cde0d3] dark:border-[#244733] shadow-xs w-fit flex-wrap">
            <button
              type="button"
              onClick={() => setCollectionMode('LIVE')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-extrabold transition cursor-pointer flex items-center gap-2 border ${
                collectionMode === 'LIVE'
                  ? 'bg-[#1f6337] text-white border-amber-700 shadow-sm'
                  : 'bg-white text-stone-800 border-[#cde0d3] hover:bg-[#edf5ef] dark:bg-[#0d1d14] dark:text-stone-200 dark:border-[#244733]'
              }`}
              title="Loans within regular route schedule (last installment date not crossed)"
            >
              <span>Live</span>
              <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                collectionMode === 'LIVE' ? 'bg-amber-400 text-stone-950 dark:!text-[#0c2215]' : 'bg-[#dcebe0] text-stone-900 dark:!text-emerald-100'
              }`}>
                {modeCounts.live}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setCollectionMode('OVERDUE')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-extrabold transition cursor-pointer flex items-center gap-2 border ${
                collectionMode === 'OVERDUE'
                  ? 'bg-rose-800 text-white border-rose-900 shadow-sm'
                  : 'bg-white text-rose-900 border-rose-200 hover:bg-rose-50 dark:bg-[#0d1d14] dark:text-rose-300 dark:border-rose-900/50'
              }`}
              title="Loans whose final installment date has passed (CLOSED_OD)"
            >
              <span>Overdue</span>
              <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                collectionMode === 'OVERDUE' ? 'bg-rose-200 text-rose-950' : 'bg-rose-100 text-rose-800'
              }`}>
                {modeCounts.overdue}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setCollectionMode('ALL')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-extrabold transition cursor-pointer flex items-center gap-2 border ${
                collectionMode === 'ALL'
                  ? 'bg-[#1f6337] text-white border-[#164b29] shadow-sm'
                  : 'bg-white text-stone-800 border-[#cde0d3] hover:bg-[#edf5ef] dark:bg-[#0d1d14] dark:text-stone-200 dark:border-[#244733]'
              }`}
              title="Combined view of both Live and Overdue (CLOSED_OD) accounts"
            >
              <span>All</span>
              <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                collectionMode === 'ALL' ? 'bg-[#ecc26a] text-[#0c2215] dark:!text-[#0c2215]' : 'bg-[#dcebe0] text-stone-900 dark:!text-emerald-100'
              }`}>
                {modeCounts.all}
              </span>
            </button>
          </div>
          </div>
        </div>

        {/* Route Tabs Bar (Dedicated horizontal scrollable bar with shrink-0 buttons) */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1.5 max-w-full">
          {/* Weekly View Button for Manager and Admin */}
          {isManagerOrAdmin && (
            <button
              onClick={() => setSelectedDay('WEEKLY')}
              className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center gap-2 cursor-pointer whitespace-nowrap shrink-0 ${
                selectedDay === 'WEEKLY'
                  ? 'bg-[#1f6337] text-white border border-emerald-800/60 shadow-xs'
                  : 'bg-white border border-[#cde0d3] text-stone-700 hover:bg-[#edf5ef]'
              }`}
            >
              <FolderTree className="w-3.5 h-3.5 text-amber-500" />
              <span>WEEKLY VIEW</span>
            </button>
          )}

          {/* Daily Route Tabs */}
          {DAYS.map((day) => {
            const isToday = day === todayWeekday;
            const isSelected = selectedDay === day;

            return (
              <button
                key={day}
                onClick={() => handleDaySelect(day)}
                className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center gap-2 cursor-pointer whitespace-nowrap shrink-0 ${
                  isSelected
                    ? 'bg-[#1f6337] text-white border border-emerald-800/60 shadow-xs'
                    : 'bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] text-stone-600 dark:text-stone-300 hover:bg-[#edf5ef] dark:hover:bg-[#163322]'
                }`}
              >
                <Calendar className="w-3.5 h-3.5 text-amber-500" />
                <span>{day}</span>
                {isToday && (
                  <span
                    className="inline-flex items-center text-[9px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded-full border shadow-2xs"
                    style={{ color: '#fbbf24', borderColor: '#d97706', backgroundColor: '#112419' }}
                  >
                    TODAY
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

          {/* WEEKLY BREAKDOWN CARDS (When Weekly View is Selected) */}
          {isWeekly && (
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
              {WEEKLY_DAYS.map((day) => {
                const dayStat = weeklyDays[day] || { expected: 0, collected: 0, remaining: 0, groupsCount: 0 };
                const isToday = day === todayWeekday;

                return (
                  <div
                    key={day}
                    onClick={() => handleDaySelect(day)}
                    className="bg-[#ffffff] dark:bg-[#112419] p-3.5 rounded-2xl border border-[#cde0d3] dark:border-[#244733] shadow-xs cursor-pointer hover:border-amber-600/50 transition group"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-black uppercase text-[#164b29] dark:text-amber-200 flex items-center gap-1.5">
                        <span>{day}</span>
                        {isToday && (
                          <span
                            className="inline-flex items-center text-[8.5px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded-full border shadow-2xs"
                            style={{ color: '#fbbf24', borderColor: '#d97706', backgroundColor: '#112419' }}
                          >
                            TODAY
                          </span>
                        )}
                      </span>
                      <ArrowRight className="w-3 h-3 text-stone-400 group-hover:text-[#1f6337] transition" />
                    </div>
                    <p className="text-base font-black text-stone-900 dark:text-white mt-1">
                      ₹{dayStat.expected?.toLocaleString('en-IN')}
                    </p>
                    <div className="flex items-center justify-between text-[10px] text-stone-500 dark:text-stone-400 font-medium mt-1">
                      <span className="text-emerald-700 dark:text-emerald-400 font-bold">₹{dayStat.collected?.toLocaleString('en-IN')} paid</span>
                      <span>{dayStat.groupsCount || 0} groups</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Route Quick Summary Cards with Frosted Glass Effect */}
          {isRouteSkeleton ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
              <GlassStatCardSkeleton count={5} variant="compact" />
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
              <div className="glass-card p-3.5 rounded-2xl">
                <p className="text-[10px] font-bold text-stone-500 dark:text-stone-300 uppercase tracking-wider">
                  {isWeekly ? 'Weekly Scheduled Groups' : 'Scheduled Groups'}
                </p>
                <p className="text-xl font-black text-stone-900 dark:text-white mt-0.5">
                  {totalRouteGroups} Groups
                </p>
                <span className="text-[10px] text-amber-800 dark:text-amber-400 font-semibold">
                  {totalRouteMembers} Active Customers
                </span>
              </div>
              <div className="glass-card p-3.5 rounded-2xl">
                <p className="text-[10px] font-bold text-stone-500 dark:text-stone-300 uppercase tracking-wider">
                  {collectionMode === 'OVERDUE'
                    ? 'Route Expected OverDue'
                    : selectedDay === 'MONTHLY'
                    ? 'Monthly Expected Due'
                    : isWeekly
                    ? 'Weekly Total Expected Due'
                    : 'Route Expected Due'}
                </p>
                <p className="text-xl font-black text-[#164b29] dark:text-amber-300 mt-0.5">₹{totalRouteExpected.toLocaleString('en-IN')}</p>
                <span className="text-[10px] text-stone-500 dark:text-stone-300 font-medium">
                  {collectionMode === 'OVERDUE'
                    ? 'Past-due arrears to collect'
                    : selectedDay === 'MONTHLY'
                    ? `For ${new Date(selectedDate + 'T12:00:00').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })} collection`
                    : isWeekly
                    ? 'Consolidated 7-day weekly routes'
                    : `For ${selectedDay} collection`}
                </span>
              </div>
              <div
                role="button"
                tabIndex={0}
                onClick={() => {
                  setSummaryPanelSearch('');
                  setActiveSummaryPanel(prev => (prev === 'COLLECTED' ? null : 'COLLECTED'));
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setSummaryPanelSearch('');
                    setActiveSummaryPanel(prev => (prev === 'COLLECTED' ? null : 'COLLECTED'));
                  }
                }}
                title="Click to view collected members below"
                className={`glass-card p-3.5 rounded-2xl cursor-pointer transition ${
                  activeSummaryPanel === 'COLLECTED'
                    ? 'ring-2 ring-emerald-500 border-emerald-500/80 shadow-md'
                    : 'hover:border-emerald-500/60 hover:shadow-md'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <p className="text-[10px] font-bold text-stone-500 dark:text-stone-300 uppercase tracking-wider">
                    {selectedDay === 'MONTHLY'
                      ? 'Monthly Collected'
                      : isWeekly
                      ? 'Weekly Collected'
                      : selectedDate === getTodayDateString()
                      ? 'Collected Today'
                      : 'Route Collected'}
                  </p>
                  {activeSummaryPanel === 'COLLECTED' ? (
                    <ChevronUp className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5 text-emerald-600/70 shrink-0" />
                  )}
                </div>
                <p className="text-xl font-black text-emerald-700 dark:text-emerald-400 mt-0.5">₹{totalRouteCollected.toLocaleString('en-IN')}</p>
                <span className="text-[10px] text-emerald-800 dark:text-emerald-300 font-semibold">
                  {`${collectedMembersCount} Member(s) Collected`}
                </span>
              </div>
              <div
                role="button"
                tabIndex={0}
                onClick={() => {
                  setSummaryPanelSearch('');
                  setActiveSummaryPanel(prev => (prev === 'SHORTFALL' ? null : 'SHORTFALL'));
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setSummaryPanelSearch('');
                    setActiveSummaryPanel(prev => (prev === 'SHORTFALL' ? null : 'SHORTFALL'));
                  }
                }}
                title="Click to inspect today shortfall & paid-later breakdown below"
                className={`glass-card p-3.5 rounded-2xl cursor-pointer transition ${
                  activeSummaryPanel === 'SHORTFALL'
                    ? 'ring-2 ring-amber-500 border-amber-500/80 shadow-md'
                    : 'hover:border-amber-500/60 hover:shadow-md'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <p className="text-[10px] font-bold text-stone-500 dark:text-stone-300 uppercase tracking-wider">
                    {collectionMode === 'OVERDUE' ? 'Route Overdue Shortfall' : 'Today Shortfall'}
                  </p>
                  {activeSummaryPanel === 'SHORTFALL' ? (
                    <ChevronUp className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5 text-amber-600/70 shrink-0" />
                  )}
                </div>
                <p className="text-xl font-black text-amber-800 dark:text-amber-300 mt-0.5">
                  ₹{totalRouteRemaining.toLocaleString('en-IN')}
                </p>
                <span className={`text-[10px] font-semibold ${totalPaidAfterRoute > 0 ? 'text-sky-700 dark:text-sky-300' : 'text-amber-800 dark:text-amber-300'}`}>
                  {totalPaidAfterRoute > 0
                    ? `₹${totalPaidAfterRoute.toLocaleString('en-IN')} Paid Later • ${summaryShortfallRows.length} Short on Day`
                    : `${summaryShortfallRows.length} Member(s) Short on Day`}
                </span>
              </div>
              <div
                role="button"
                tabIndex={0}
                onClick={() => {
                  setSummaryPanelSearch('');
                  setActiveSummaryPanel(prev => (prev === 'NOT_COLLECTED' ? null : 'NOT_COLLECTED'));
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setSummaryPanelSearch('');
                    setActiveSummaryPanel(prev => (prev === 'NOT_COLLECTED' ? null : 'NOT_COLLECTED'));
                  }
                }}
                title="Click to view customers who still owe live balance right now"
                className={`glass-card p-3.5 rounded-2xl cursor-pointer transition ${
                  activeSummaryPanel === 'NOT_COLLECTED'
                    ? 'ring-2 ring-rose-500 border-rose-500/80 shadow-md'
                    : 'hover:border-rose-500/60 hover:shadow-md'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <p className="text-[10px] font-bold text-stone-500 dark:text-stone-300 uppercase tracking-wider">
                    {collectionMode === 'OVERDUE' ? 'Remaining Balance Overdue' : 'Live Balance Due Now'}
                  </p>
                  {activeSummaryPanel === 'NOT_COLLECTED' ? (
                    <ChevronUp className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5 text-rose-600/70 shrink-0" />
                  )}
                </div>
                <div className="flex items-baseline justify-between gap-1.5 mt-0.5">
                  <p className={`text-xl font-black ${totalLiveRemaining <= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'}`}>
                    ₹{totalLiveRemaining.toLocaleString('en-IN')}
                  </p>
                  <span className="text-xs font-black px-2 py-0.5 rounded-md bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800 shrink-0" title="Live Collection Efficiency">
                    {totalRouteExpected > 0
                      ? `${Math.round((Math.max(0, totalRouteExpected - totalLiveRemaining) / totalRouteExpected) * 100)}%`
                      : '100%'}
                  </span>
                </div>
                <span className={`text-[10px] font-semibold ${totalLiveRemaining <= 0 ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-700 dark:text-rose-300'}`}>
                  {`${notCollectedMembersCount} Member(s) Not Collected`}
                </span>
              </div>
            </div>
          )}

          {/* Inline Breakdown Panel (Shown inside Collections page when Collected / Today Shortfall / Live Balance Due card is clicked) */}
          {!isRouteSkeleton && activeSummaryPanel && (() => {
            const term = summaryPanelSearch.trim().toLowerCase();
            const isCollectedTab = activeSummaryPanel === 'COLLECTED';
            const isShortfallTab = activeSummaryPanel === 'SHORTFALL';
            const sourceRows = isCollectedTab
              ? summaryCollectedRows
              : isShortfallTab
              ? summaryShortfallRows
              : summaryNotCollectedRows;
            const filteredRows = term
              ? sourceRows.filter((r: any) =>
                  String(r.customerName || '').toLowerCase().includes(term) ||
                  String(r.customerPhone || '').toLowerCase().includes(term) ||
                  matchesCustomerIdSearch(r.customerCode || r.customerId, term) ||
                  String(r.groupName || '').toLowerCase().includes(term) ||
                  matchesGroupCodeSearch(r.groupCode, term) ||
                  String(r.receiptNumber || '').toLowerCase().includes(term) ||
                  String(r.staffName || '').toLowerCase().includes(term) ||
                  String(r.nomineeName || '').toLowerCase().includes(term) ||
                  String(r.nomineePhone || '').toLowerCase().includes(term) ||
                  matchesLoanNumberSearch(r.loanNumber || '', term)
                )
              : sourceRows;

            const sortedPanelRows = summaryPanelSort
              ? sortRowsByKey(filteredRows, summaryPanelSort, {
                  customerName: (r: any) => r.customerName || '',
                  groupName: (r: any) => `${r.groupName || ''} ${r.collectionDay || ''}`,
                  staffName: (r: any) => r.assignedStaffName || r.staffName || '',
                  detail: (r: any) =>
                    isCollectedTab
                      ? (r.receiptNumber || r.recordedAt || '')
                      : Number(r.installmentNumber || 0),
                  amount: (r: any) => Number(isCollectedTab ? r.amount || 0 : r.dueAmt || 0)
                })
              : filteredRows;

            const panelTotalAmount = sortedPanelRows.reduce(
              (sum: number, r: any) => sum + Number(isCollectedTab ? r.amount || 0 : r.dueAmt || 0),
              0
            );
            const panelClearedLaterTotal = isShortfallTab
              ? sortedPanelRows.reduce((sum: number, r: any) => sum + Number(r.paidLaterAmt || 0), 0)
              : 0;

            const focusGroupInList = (groupKey: string, customerName?: string, groupName?: string) => {
              if (groupKey) {
                setExpandedGroupIds(prev => ({ ...prev, [groupKey]: true }));
              }
              if (customerName || groupName) {
                setSearch(groupName || customerName || '');
              }
              setActiveSummaryPanel(null);
              setTimeout(() => {
                if (groupKey) {
                  document.getElementById(`route-group-${groupKey}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }
              }, 80);
            };

            return (
              <div className={`glass-card rounded-2xl overflow-hidden border-2 ${
                isCollectedTab
                  ? 'border-emerald-500/40'
                  : isShortfallTab
                  ? 'border-amber-500/40'
                  : 'border-rose-500/40'
              }`}>
                <div className={`px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b ${
                  isCollectedTab
                    ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900/60'
                    : isShortfallTab
                    ? 'bg-amber-50/70 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900/60'
                    : 'bg-rose-50/70 dark:bg-rose-950/30 border-rose-200 dark:border-rose-900/60'
                }`}>
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-black ${
                      isCollectedTab
                        ? 'bg-emerald-600 text-white'
                        : isShortfallTab
                        ? 'bg-amber-600 text-white'
                        : 'bg-rose-600 text-white'
                    }`}>
                      {isCollectedTab ? (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      ) : (
                        <AlertCircle className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {isCollectedTab
                          ? `Collected Details (${filteredRows.length} payment${filteredRows.length === 1 ? '' : 's'} • ${collectedMembersCount} customer${collectedMembersCount === 1 ? '' : 's'})`
                          : isShortfallTab
                          ? `Today Shortfall Details (${filteredRows.length} member${filteredRows.length === 1 ? '' : 's'})`
                          : `Not Collected Customers (${filteredRows.length} member${filteredRows.length === 1 ? '' : 's'})`}
                      </span>
                    </span>
                    <span className={`text-sm font-black font-mono ${
                      isCollectedTab ? 'text-emerald-800 dark:text-emerald-300' : isShortfallTab ? 'text-amber-900 dark:text-amber-300' : 'text-rose-800 dark:text-rose-300'
                    }`}>
                      Total: ₹{panelTotalAmount.toLocaleString('en-IN')}
                      {isShortfallTab && panelClearedLaterTotal > 0 && (
                        <span className="ml-2 text-xs text-sky-700 dark:text-sky-300">
                          (₹{panelClearedLaterTotal.toLocaleString('en-IN')} Cleared Later)
                        </span>
                      )}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-stone-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={summaryPanelSearch}
                        onChange={(e) => setSummaryPanelSearch(e.target.value)}
                        placeholder="Filter customer, group, receipt..."
                        className="pl-8 pr-2.5 py-1 text-xs rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 text-stone-900 dark:text-stone-100 focus:outline-none focus:ring-2 focus:ring-emerald-500 w-52"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        navigate(
                          `/reports/daily?date=${isCollectedTab ? effectiveSheetCollectionDate : selectedDate}&focus=${
                            isCollectedTab ? 'collections' : 'pending'
                          }&mode=${collectionMode}${selectedStaffId !== 'ALL' ? `&staffId=${selectedStaffId}` : ''}`
                        )
                      }
                      className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-white/80 dark:bg-stone-900/70 text-stone-700 dark:text-stone-200 border border-stone-300 dark:border-stone-700 hover:bg-white transition cursor-pointer inline-flex items-center gap-1"
                    >
                      <span>Full Report</span>
                      <ArrowRight className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveSummaryPanel(null)}
                      className="p-1 rounded-lg bg-white/80 dark:bg-stone-900/70 text-stone-600 dark:text-stone-300 border border-stone-300 dark:border-stone-700 hover:text-stone-950 transition cursor-pointer"
                      title="Close breakdown"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {filteredRows.length === 0 ? (
                  <div className="p-8 text-center text-xs font-semibold text-stone-500">
                    {isCollectedTab
                      ? 'No collections recorded matching this filter.'
                      : isShortfallTab
                      ? 'No today shortfalls on this date.'
                      : 'All due members on this route have been collected!'}
                  </div>
                ) : (
                  <div className="overflow-x-auto max-h-[420px] overflow-y-auto">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead className="sticky top-0 bg-emerald-50/90 dark:bg-[#0d2219] text-stone-700 dark:text-stone-200 uppercase text-[10px] font-black tracking-wider border-b border-emerald-200 dark:border-emerald-900/60">
                        <tr>
                          <th className="py-2.5 px-3 w-10">#</th>
                          <SortableTh label="Customer" sortKey="customerName" sortState={summaryPanelSort} onSort={toggleSummaryPanelSort} className="!py-2.5 !px-3" />
                          <SortableTh label={<>Group &amp; Route</>} sortKey="groupName" sortState={summaryPanelSort} onSort={toggleSummaryPanelSort} className="!py-2.5 !px-3" />
                          <SortableTh label="Staff" sortKey="staffName" sortState={summaryPanelSort} onSort={toggleSummaryPanelSort} className="!py-2.5 !px-3" />
                          <SortableTh
                            label={
                              isCollectedTab
                                ? 'Receipt / Mode / Time'
                                : isShortfallTab
                                ? 'Installment / Later Payment Status'
                                : 'Installment / Due'
                            }
                            sortKey="detail"
                            sortState={summaryPanelSort}
                            onSort={toggleSummaryPanelSort}
                            className="!py-2.5 !px-3"
                          />
                          <SortableTh
                            label={isCollectedTab ? 'Collected (₹)' : isShortfallTab ? 'Shortfall (₹)' : 'Balance Due (₹)'}
                            sortKey="amount"
                            sortState={summaryPanelSort}
                            onSort={toggleSummaryPanelSort}
                            align="right"
                            defaultDir="desc"
                            className={`!py-2.5 !px-3 ${isCollectedTab ? '!pr-7 sm:!pr-10' : ''}`}
                          />
                          <th className="py-2.5 px-3 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-200 dark:divide-emerald-950/60">
                        {sortedPanelRows.map((row: any, idx: number) => (
                          <tr key={row.id || idx} className="hover:bg-emerald-50/40 dark:hover:bg-emerald-950/20 transition">
                            <td className="py-2.5 px-3 font-mono text-stone-500">{idx + 1}</td>
                            <td className="py-2.5 px-3">
                              <div className="font-bold text-stone-900 dark:text-stone-100">{row.customerName}</div>
                              <div className="flex items-center gap-1.5 flex-wrap text-[10px] text-stone-500 font-mono mt-0.5">
                                {row.customerPhone && String(row.customerPhone).trim() !== '-' && (
                                  <a
                                    href={`tel:${String(row.customerPhone).replace(/[^0-9+]/g, '')}`}
                                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 font-bold transition cursor-pointer"
                                    title={`Click to call ${row.customerName} (${row.customerPhone})`}
                                  >
                                    <Phone className="w-2.5 h-2.5 shrink-0" />
                                    <span>{row.customerPhone}</span>
                                  </a>
                                )}
                                <span title={row.loanNumber}>{formatShortLoanNumber(row.loanNumber)}</span>
                              </div>
                            </td>
                            <td className="py-2.5 px-3">
                              <div className="font-semibold text-stone-800 dark:text-stone-200">{row.groupName}</div>
                              <div className="flex items-center gap-1.5 mt-0.5">
                                {row.collectionDay && (
                                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-300">
                                    {row.collectionDay}
                                  </span>
                                )}
                                {row.isOffRoute && (
                                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300">
                                    Off-Route
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-stone-700 dark:text-stone-300 font-medium">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span>{row.assignedStaffName || row.staffName}</span>
                                {row.collectionLocation?.lat != null && row.collectionLocation?.lng != null && (
                                  <a
                                    href={buildGoogleMapsUrl(row.collectionLocation)}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className={`inline-flex items-center gap-1 rounded-md border transition ${
                                      row.collectionLocation.isCachedFallback
                                        ? 'px-1.5 py-0.5 bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-700 hover:bg-amber-100'
                                        : 'justify-center p-1 bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800 hover:bg-sky-100'
                                    }`}
                                    title={`Receipt Location: ${Number(row.collectionLocation.lat).toFixed(5)}, ${Number(row.collectionLocation.lng).toFixed(5)}${row.collectionLocation.accuracy ? ` (±${Math.round(row.collectionLocation.accuracy)}m)` : ''}${row.collectionLocation.isCachedFallback ? ' • Weak-signal cached' : ''}`}
                                  >
                                    <MapPin className="w-3.5 h-3.5" />
                                    {row.collectionLocation.isCachedFallback && (
                                      <span className="text-[9px] font-black uppercase tracking-wide">Weak-signal cached</span>
                                    )}
                                  </a>
                                )}
                              </div>
                              {row.isMarkedByOther && row.collectorName && (
                                <div className="text-[10px] font-bold text-amber-800 dark:text-amber-300 mt-0.5">
                                  (Marked by: {row.collectorName})
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-3">
                              {(() => {
                                const rowUnits = getInstallmentUnits(row);
                                if (isCollectedTab) {
                                  return (
                                    <div className="space-y-0.5">
                                      <div className="flex items-center gap-1.5">
                                        <span className="font-mono font-bold text-stone-900 dark:text-stone-100">
                                          {row.receiptNumber || '—'}
                                        </span>
                                        <span className={`text-[10px] font-black px-1.5 py-0.5 rounded ${
                                          row.paymentMethod === 'CASH'
                                            ? 'bg-emerald-100 text-emerald-800'
                                            : 'bg-sky-100 text-sky-800'
                                        }`}>
                                          {row.paymentMethod || 'CASH'}
                                        </span>
                                        {row.directToOfficeCa && (
                                          <span className="text-[10px] font-black px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 border border-indigo-200">
                                            Office CA
                                          </span>
                                        )}
                                      </div>
                                      <div className="text-[10px] text-stone-500">
                                        {row.installmentNumbers?.length > 0 ? `${rowUnits.isMonthly ? 'Mo' : 'Wk'} ${row.installmentNumbers.join(', ')} • ` : ''}
                                        {row.recordedAt ? new Date(row.recordedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : ''}
                                      </div>
                                    </div>
                                  );
                                }
                                if (isShortfallTab) {
                                  return (
                                    <div className="space-y-0.5">
                                      <div className="font-semibold text-stone-800 dark:text-stone-200">
                                        {row.installmentNumber ? `${rowUnits.singular} ${row.installmentNumber}${row.tenureWeeks ? ` of ${row.tenureWeeks}` : ''}` : 'Due'}
                                      </div>
                                      <div className="flex items-center gap-1.5 text-[10px] flex-wrap">
                                        <span className="text-stone-500">
                                          Due: {row.dueDate ? new Date(row.dueDate).toLocaleDateString('en-IN') : '—'}
                                        </span>
                                        {row.isClearedLater ? (
                                          <span className="px-1.5 py-0.5 rounded font-black bg-emerald-100 text-emerald-800 border border-emerald-300">
                                            Paid Later{row.paidLaterDate ? ` (${formatCollectedDateTime(row.paidLaterDate, row.paidLaterDate)})` : ''}
                                          </span>
                                        ) : row.paidLaterAmt > 0 ? (
                                          <span className="px-1.5 py-0.5 rounded font-black bg-sky-100 text-sky-900 border border-sky-300">
                                            ₹{row.paidLaterAmt.toLocaleString('en-IN')} Paid Later • ₹{row.liveDueAmt.toLocaleString('en-IN')} Still Due
                                          </span>
                                        ) : (
                                          <span className="px-1.5 py-0.5 rounded font-black bg-rose-100 text-rose-800 border border-rose-300">
                                            Still Unpaid
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                  );
                                }
                                return (
                                  <div className="space-y-0.5">
                                    <div className="font-semibold text-stone-800 dark:text-stone-200">
                                      {row.installmentNumber ? `${rowUnits.singular} ${row.installmentNumber}${row.tenureWeeks ? ` of ${row.tenureWeeks}` : ''}` : 'Due'}
                                    </div>
                                    <div className="flex items-center gap-1.5 text-[10px]">
                                      <span className="text-stone-500">
                                        {row.dueDate ? new Date(row.dueDate).toLocaleDateString('en-IN') : '—'}
                                      </span>
                                      <span className={`px-1.5 py-0.5 rounded font-black ${
                                        row.status === 'OVERDUE'
                                          ? 'bg-rose-100 text-rose-800 border border-rose-300'
                                          : row.status === 'BAD DEBTS'
                                          ? 'bg-purple-100 text-purple-900 border border-purple-300'
                                          : row.status === 'UPCOMING'
                                          ? 'bg-sky-100 text-sky-900 border border-sky-300 dark:bg-sky-900/70 dark:text-sky-200 dark:border-sky-500'
                                          : 'bg-amber-100 text-amber-900 border border-amber-300'
                                      }`}>
                                        {row.status}{row.overdueWeeks > 0 && (row.status === 'PENDING' || row.status === 'OVERDUE') ? ` (${row.overdueWeeks}${rowUnits.shortCode})` : ''}
                                      </span>
                                    </div>
                                  </div>
                                );
                              })()}
                            </td>
                            <td className={`py-2.5 px-3 text-right font-black font-mono ${isCollectedTab ? 'pr-7 sm:pr-10' : ''} ${
                              isCollectedTab
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : isShortfallTab
                                ? (row.isClearedLater ? 'text-amber-700 dark:text-amber-300' : 'text-rose-700 dark:text-rose-400')
                                : 'text-rose-700 dark:text-rose-400'
                            }`}>
                              <div>₹{Number(isCollectedTab ? row.amount || 0 : row.dueAmt || 0).toLocaleString('en-IN')}</div>
                              {isShortfallTab && row.paidLaterAmt > 0 && (
                                <div className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400">
                                  Now: ₹{Number(row.liveDueAmt || 0).toLocaleString('en-IN')}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-right">
                              <div className="inline-flex items-center justify-end gap-1.5">
                                {(!isCollectedTab || !row.isOffRoute) && row.groupKey ? (
                                  <button
                                    type="button"
                                    onClick={() => focusGroupInList(row.groupKey, row.customerName, row.groupName)}
                                    className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-[#0c3122] text-emerald-300 hover:bg-[#144732] transition cursor-pointer"
                                  >
                                    {isCollectedTab || (isShortfallTab && row.isClearedLater) ? 'Locate' : 'Open Group'}
                                  </button>
                                ) : (
                                  <span className="text-[10px] text-stone-400 font-medium">Off-Route</span>
                                )}
                                {isCollectedTab && row.paymentId && canEdit && getPageCapabilities(user, 'collections', extractBranchId(row.branchId) || selectedBranchId).canEdit && !isOffline && (
                                  <button
                                    type="button"
                                    onClick={() => handleOpenReverseFromCollectedRow(row)}
                                    title={row.reversalPending ? 'Reversal request pending approval' : 'Request Reverse'}
                                    aria-label={row.reversalPending ? 'Reversal request pending approval' : 'Request Reverse'}
                                    className={`p-1.5 rounded-lg border transition cursor-pointer ${
                                      row.reversalPending
                                        ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border-amber-300 dark:border-amber-700'
                                        : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800 hover:bg-rose-100 dark:hover:bg-rose-900/60'
                                    }`}
                                  >
                                    {row.reversalPending ? <Clock className="w-3.5 h-3.5" /> : <Undo2 className="w-3.5 h-3.5" />}
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })()}

          {/* Active Search / Focused Group Filter Banner */}
          {search.trim() !== '' && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 rounded-xl bg-amber-50 dark:bg-[#112419] border border-amber-300 dark:border-emerald-700/60 shadow-xs text-xs">
              <div className="flex items-center gap-2 text-amber-950 dark:text-emerald-100 font-semibold">
                <Search className="w-3.5 h-3.5 text-amber-700 dark:text-emerald-400 shrink-0" />
                <span>
                  Showing <strong className="font-black">{renderedGroups.length}</strong> matching group{renderedGroups.length === 1 ? '' : 's'} for{' '}
                  <strong className="font-mono text-amber-900 dark:text-amber-300">"{search.trim()}"</strong>
                </span>
              </div>
              <button
                type="button"
                onClick={() => setSearch('')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#163322] hover:bg-[#1f422e] dark:bg-emerald-600 dark:hover:bg-emerald-500 text-amber-300 dark:text-white font-bold text-xs cursor-pointer transition shadow-2xs"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Show All Groups</span>
              </button>
            </div>
          )}

          {/* Groups in the Route */}
          <MemoFreeze
            frozen={Boolean(isActionModalOpen || isStaffDenomModalOpen || payModePrompt)}
            version={`${dailySheetUpdatedAt || 0}|${weeklySheetUpdatedAt || 0}|${outboxItems.length}|${payingGroupId || ''}`}
          >
          <div className="space-y-6">
            {isRouteSkeleton ? (
              <div className="space-y-4">
                <GlassGroupSkeleton showTable={!isModernView} />
                <GlassGroupSkeleton showTable={!isModernView} />
                <GlassGroupSkeleton showTable={!isModernView} />
              </div>
            ) : renderedGroups.length > 0 ? (
              renderedGroups.map((item: any) => {
                let optOnDateGroup = 0;
                let optLiveGroup = 0;
                for (const mem of item.members || []) {
                  const qa = getMemberQueuedAmounts(mem);
                  optOnDateGroup += qa.totalOnDateAdded;
                  optLiveGroup += qa.totalLiveAdded;
                }
                const grpExpected = item.expectedTotal || 0;
                const grpCollected = (item.collectedToday || 0) + optOnDateGroup;
                const rawGrpRemaining = item.liveRemainingDue !== undefined
                  ? item.liveRemainingDue
                  : item.remainingDue !== undefined
                  ? item.remainingDue
                  : Math.max(0, grpExpected - grpCollected);
                const grpRemaining = Math.max(0, rawGrpRemaining - optLiveGroup);
                const grpRouteShortfall = Math.max(0, (item.remainingDue !== undefined ? item.remainingDue : Math.max(0, grpExpected - grpCollected)) - optOnDateGroup);
                const grpPaidAfterRoute = Math.max(0, grpRouteShortfall - grpRemaining);
                const groupKey = String(item.group?._id || item.group?.groupCode || '');
                const isGroupExpanded = Boolean(expandedGroupIds[groupKey]);
                const hasUnpaidMemberDues = Boolean(
                  item.members?.some((mem: any) => {
                    if (mem.installmentStatus === 'BAD_DEBT' || mem.isBadDebt) {
                      return false;
                    }
                    const qa = getMemberQueuedAmounts(mem);
                    const dueAmt = getMemberDueAmountForMode(mem, collectionMode);
                    const offRouteDue = !mem.hasScheduledOnRoute ? Number(mem.balanceDueUpToToday || 0) : 0;
                    const liveBase = collectionMode === 'OVERDUE'
                      ? dueAmt
                      : Math.max(Number(mem.liveRemaining ?? dueAmt ?? 0), offRouteDue);
                    const netDue = Math.max(0, liveBase - qa.totalLiveAdded);
                    if (collectionMode === 'OVERDUE') {
                      return netDue > 0;
                    }
                    const isPeriodDone = Boolean(mem.isCurrentPeriodPaid) || mem.isPaidToday || mem.installmentStatus === 'PAID';
                    return !isPeriodDone && netDue > 0;
                  })
                );
                const offRouteArrearsDue = Math.max(0, Number(item.dueUpToTodayTotal || 0) - optLiveGroup);
                const isGroupNoDue = grpExpected <= 0 && grpCollected <= 0 && grpRemaining <= 0 && !hasUnpaidMemberDues;
                const isGroupPaid = !isGroupNoDue && grpRemaining <= 0 && !hasUnpaidMemberDues;
                const showMembersTable = !isModernView || isGroupExpanded;
                const canCollectThisGroup = canEdit && getPageCapabilities(user, 'collections', extractBranchId(item.group?.branchId) || selectedBranchId).canEdit;
                const markFullPayAmt = item.members?.reduce((sum: number, mem: any) => {
                  const qa = getMemberQueuedAmounts(mem);
                  const remainingExp = Math.max(0, Number(mem.expectedAmount || 0) - qa.totalLiveAdded);
                  const isPaidMem = Boolean(mem.isCurrentPeriodPaid) || mem.isPaidToday || mem.installmentStatus === 'PAID' || mem.installmentStatus === 'BAD_DEBT' || !mem.installmentNumber || remainingExp <= 0;
                  return isPaidMem ? sum : sum + remainingExp;
                }, 0) || 0;

                return (
                  <div key={item.group?._id} id={groupKey ? `route-group-${groupKey}` : undefined} className="glass-card perf-list-card rounded-2xl overflow-hidden">
                    {/* Group Card Header */}
                    <div className={`p-4 bg-[#edf5ef] dark:bg-[#163322] ${showMembersTable ? 'border-b border-[#cde0d3] dark:border-[#244733]' : ''} flex flex-col sm:flex-row sm:items-center justify-between gap-3`}>
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <h3 className="text-base font-black text-stone-900 dark:text-stone-100">{item.group?.name}</h3>
                          {(item.group?.headName || item.group?.headPhone) && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-950 dark:text-amber-200 border border-amber-300 dark:border-amber-700 shadow-2xs">
                              <span>Head : {item.group?.headName || '-'}</span>
                              {item.group?.headPhone && (
                                <>
                                  <span>-</span>
                                  <a
                                    href={`tel:${String(item.group.headPhone).replace(/[^0-9+]/g, '')}`}
                                    className="font-mono hover:text-emerald-700 dark:hover:text-emerald-300 underline decoration-amber-700/40"
                                    title={`Call Group Head (${item.group.headPhone})`}
                                  >
                                    {item.group.headPhone}
                                  </a>
                                </>
                              )}
                            </span>
                          )}
                          {formatMonthlyScheduleLabel(item.group) && (
                            <span className="inline-flex items-center text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-950/60 text-indigo-800 dark:text-indigo-300 border border-indigo-300 dark:border-indigo-700">
                              {formatMonthlyScheduleLabel(item.group)}
                            </span>
                          )}
                          {isWeekly && item.collectionDay && (
                            <div className="inline-flex items-center gap-1.5">
                              <span
                                className="inline-flex items-center text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border shadow-2xs"
                                style={{ color: '#fbbf24', borderColor: '#d97706', backgroundColor: '#112419' }}
                              >
                                {item.collectionDay}
                              </span>
                              {item.collectionDay === todayWeekday && (
                                <span
                                  className="inline-flex items-center text-[8.5px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded-full border shadow-2xs"
                                  style={{ color: '#fbbf24', borderColor: '#d97706', backgroundColor: '#112419' }}
                                >
                                  TODAY
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                        <p className="text-xs text-stone-500 dark:text-stone-400 mt-1 font-medium">
                          Area: <strong className="text-stone-800 dark:text-stone-200">{item.group?.area || 'General Area'}</strong>
                          {!isCollectionStaff && (
                            <>
                              {' '}&bull; Collector:{' '}
                              <strong className="text-amber-900 dark:text-amber-400">{item.group?.staffName || 'Staff'}</strong>
                            </>
                          )}
                        </p>
                      </div>

                      {/* Group Totals */}
                      <div className="flex flex-wrap items-center gap-3 sm:gap-4 text-xs font-semibold bg-[#f5faf6] dark:bg-[#0d1d14] px-3.5 py-2 rounded-xl border border-[#dcebe0] dark:border-[#244733]">
                        <div>
                          <span className="text-stone-500 dark:text-stone-400 text-[10px] uppercase block font-bold">
                            {collectionMode === 'OVERDUE' ? 'Expected OverDue' : 'Expected Due'}
                          </span>
                          <strong className="text-stone-900 dark:text-white font-black text-sm">₹{grpExpected.toLocaleString('en-IN')}</strong>
                        </div>
                        <div className="h-6 w-px bg-[#cde0d3] dark:bg-[#244733]" />
                        <div>
                          <span className="text-stone-500 dark:text-stone-400 text-[10px] uppercase block font-bold">
                            {collectionMode === 'OVERDUE' ? 'Collected Overdue' : selectedDay === 'MONTHLY' ? 'Collected This Month' : 'Collected Today'}
                          </span>
                          <strong className="text-emerald-700 dark:text-emerald-400 font-black text-sm">₹{grpCollected.toLocaleString('en-IN')}</strong>
                          {grpPaidAfterRoute > 0 && collectionMode !== 'OVERDUE' && (
                            <span className="block text-[9.5px] font-bold text-sky-700 dark:text-sky-300 whitespace-nowrap">
                              +₹{grpPaidAfterRoute.toLocaleString('en-IN')} paid later
                            </span>
                          )}
                        </div>
                        <div className="h-6 w-px bg-[#cde0d3] dark:bg-[#244733]" />
                        <div>
                          <span className="text-stone-500 dark:text-stone-400 text-[10px] uppercase block font-bold">
                            {collectionMode === 'OVERDUE' ? 'Remaining Overdue' : 'Remaining Due'}
                          </span>
                          <strong className={`${grpRemaining <= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'} font-black text-sm`}>
                            ₹{grpRemaining.toLocaleString('en-IN')}
                          </strong>
                          {grpRemaining <= 0 && offRouteArrearsDue > 0 && collectionMode !== 'OVERDUE' && (
                            <span className="block text-[9.5px] font-bold text-amber-700 dark:text-amber-300 whitespace-nowrap">
                              Off-route arrears: ₹{offRouteArrearsDue.toLocaleString('en-IN')}
                            </span>
                          )}
                        </div>

                        {/* Group Collection Action Button (Mobile swaps Pay/Close Pay left <-> Mark Full Paid right to prevent accidental taps) */}
                        <div className="w-full sm:w-auto sm:ml-auto flex flex-wrap sm:flex-nowrap items-center justify-between sm:justify-end gap-2">
                          {isModernView ? (
                            <>
                              {isGroupExpanded && canCollectThisGroup && (grpRemaining > 0 || offRouteArrearsDue > 0) && hasUnpaidMemberDues && markFullPayAmt > 0 && (
                                <button
                                  type="button"
                                  onClick={() => handleMarkWholeGroupPaid(item)}
                                  disabled={payingGroupId === item.group?._id || (isOffline && !canUseOfflineOutbox)}
                                  className="order-2 sm:order-1 inline-flex items-center gap-1.5 px-3 py-1.5 bg-gradient-to-r from-emerald-700 to-teal-800 hover:from-emerald-600 hover:to-teal-700 text-white rounded-xl text-xs font-bold shadow-xs transition cursor-pointer disabled:opacity-50 whitespace-nowrap"
                                  title={isOffline && !canUseOfflineOutbox ? 'Requires internet connection' : `Mark all unpaid customers in this group paid (₹${markFullPayAmt.toLocaleString('en-IN')})`}
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-200" />
                                  <span>{payingGroupId === item.group?._id ? 'Marking...' : `Mark Full Paid (₹${markFullPayAmt.toLocaleString('en-IN')})`}</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedGroupIds((prev) => ({
                                    ...prev,
                                    [groupKey]: !isGroupExpanded
                                  }))
                                }
                                className={`order-1 sm:order-2 inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-bold shadow-xs transition cursor-pointer border whitespace-nowrap ${
                                  isGroupExpanded
                                    ? 'bg-[#163322] hover:bg-[#1f422e] text-amber-300 border-amber-700/70'
                                    : isGroupPaid
                                    ? 'bg-emerald-100 hover:bg-emerald-200 text-emerald-800 border-emerald-300 dark:bg-emerald-950/60 dark:hover:bg-emerald-900/70 dark:text-emerald-300 dark:border-emerald-700'
                                    : isGroupNoDue
                                    ? 'bg-stone-100 hover:bg-stone-200 text-stone-700 border-stone-300 dark:bg-stone-800/70 dark:hover:bg-stone-800 dark:text-stone-300 dark:border-stone-700'
                                    : 'bg-gradient-to-r from-emerald-700 to-teal-800 hover:from-emerald-600 hover:to-teal-700 text-white border-emerald-800'
                                }`}
                                title={
                                  isGroupExpanded
                                    ? 'Close customer list'
                                    : isGroupPaid
                                    ? 'View or manage paid group installments'
                                    : isGroupNoDue
                                    ? 'No installments due for this period — click to view members'
                                    : 'Open group customer list for collection'
                                }
                              >
                                {isGroupExpanded ? (
                                  <>
                                    <ChevronUp className="w-3.5 h-3.5 text-amber-300" />
                                    <span>Close Pay</span>
                                  </>
                                ) : isGroupPaid ? (
                                  <>
                                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                                    <span>Paid</span>
                                  </>
                                ) : isGroupNoDue ? (
                                  <>
                                    <Clock className="w-3.5 h-3.5 text-stone-500 dark:text-stone-400" />
                                    <span>No Due</span>
                                  </>
                                ) : (
                                  <>
                                    <HandCoins className="w-3.5 h-3.5 text-emerald-200" />
                                    <span>Pay</span>
                                  </>
                                )}
                              </button>
                            </>
                          ) : !canCollectThisGroup ? (
                            <span className="text-stone-400 font-mono text-[11px]">Read-Only</span>
                          ) : (grpRemaining > 0 || offRouteArrearsDue > 0) && hasUnpaidMemberDues && markFullPayAmt > 0 ? (
                            <button
                              type="button"
                              onClick={() => handleMarkWholeGroupPaid(item)}
                              disabled={payingGroupId === item.group?._id || (isOffline && !canUseOfflineOutbox)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-gradient-to-r from-emerald-700 to-teal-800 hover:from-emerald-600 hover:to-teal-700 text-white rounded-xl text-xs font-bold shadow-xs transition cursor-pointer disabled:opacity-50"
                              title={isOffline && !canUseOfflineOutbox ? 'Requires internet connection' : `Mark all unpaid customers in this group paid (₹${markFullPayAmt.toLocaleString('en-IN')})`}
                            >
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-200" />
                              <span>{payingGroupId === item.group?._id ? 'Marking...' : `Mark Full Paid (₹${markFullPayAmt.toLocaleString('en-IN')})`}</span>
                            </button>
                          ) : isGroupNoDue ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 bg-stone-100 text-stone-700 rounded-lg text-xs font-bold border border-stone-300">
                              <Clock className="w-3.5 h-3.5 text-stone-500" />
                              <span>No Due</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-100 text-emerald-800 rounded-lg text-xs font-bold border border-emerald-300">
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                              <span>Group 100% Cleared</span>
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Group Members Table */}
                    {showMembersTable && (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-[#f2f8f4] text-[#164b29] font-bold uppercase tracking-wider border-b border-[#cde0d3]">
                          <tr>
                            <SortableTh label="Customer Name & Contact" sortKey="customerName" sortState={memberSort} onSort={toggleMemberSort} />
                            <SortableTh label="Principal & Balance" sortKey="principal" sortState={memberSort} onSort={toggleMemberSort} defaultDir="desc" />
                            <SortableTh
                              label={
                                item.collectionDay === 'MONTHLY' || selectedDay === 'MONTHLY' || ((item.members || []).length > 0 && (item.members || []).every((mem: any) => isMonthlyLoan({ ...mem, group: item.group })))
                                  ? 'Month Due'
                                  : (item.members || []).some((mem: any) => isMonthlyLoan({ ...mem, group: item.group }))
                                    ? 'Due Period'
                                    : 'Week Due'
                              }
                              sortKey="installmentNumber"
                              sortState={memberSort}
                              onSort={toggleMemberSort}
                            />
                            <SortableTh label="Expected (₹)" sortKey="expectedAmount" sortState={memberSort} onSort={toggleMemberSort} defaultDir="desc" />
                            <SortableTh label="Status" sortKey="status" sortState={memberSort} onSort={toggleMemberSort} />
                            <th className="px-4 py-3 text-right">Collection Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#dcebe0]">
                          {item.members?.length > 0 ? (
                            (memberSort
                              ? sortRowsByKey(item.members, memberSort, {
                                  customerName: (m: any) => m.customer?.name || '',
                                  principal: (m: any) => Number(m.principal || 0),
                                  installmentNumber: (m: any) => Number(m.installmentNumber || 0),
                                  expectedAmount: (m: any) => getMemberExpectedDisplayForMode(m, collectionMode),
                                  status: (m: any) => m.installmentStatus || (m.isPaidToday ? 'PAID' : 'PENDING')
                                })
                              : [...item.members].sort((a: any, b: any) => {
                                  const aBad = (a.installmentStatus === 'BAD_DEBT' || a.isBadDebt) ? 1 : 0;
                                  const bBad = (b.installmentStatus === 'BAD_DEBT' || b.isBadDebt) ? 1 : 0;
                                  return aBad - bBad;
                                })
                            ).map((m: any) => {
                              const opt = optimisticPaidLoans[m.loanId];
                              const loanOutbox = outboxByLoanId[m.loanId] || [];
                              const offlineQueuedCollect = loanOutbox.find(
                                (q) =>
                                  (q.status === 'PENDING' || q.status === 'SYNCING') &&
                                  q.actionType === 'COLLECT' &&
                                  (q.collectionDate === selectedDate || (m.installmentId && q.installmentId === m.installmentId))
                              );
                              const offlineQueuedAdvance = loanOutbox.filter(
                                (q) =>
                                  (q.status === 'PENDING' || q.status === 'SYNCING') &&
                                  q.actionType === 'ADVANCE' &&
                                  q.collectionDate === selectedDate
                              );
                              const offlineConflictItem = loanOutbox.find((q) => q.status === 'CONFLICT' || q.status === 'FAILED');
                              const offlineCollectAmt = offlineQueuedCollect ? (offlineQueuedCollect.amount || 0) : 0;
                              const isOfflineQueued = Boolean(offlineQueuedCollect);
                              const isOptPaid = Boolean(opt) || (isOfflineQueued && offlineCollectAmt >= (m.expectedAmount || 0));
                              const isCurrentPeriodPaid = isOptPaid || Boolean(m.isCurrentPeriodPaid) || m.isPaidToday || m.installmentStatus === 'PAID' || !m.installmentNumber || m.expectedAmount <= 0;
                              const isFullyPaid = isCurrentPeriodPaid && !(m.overdueWeeks > 0);
                              const isPartial = !isCurrentPeriodPaid && (m.installmentStatus === 'PARTIAL' || (m.installmentPaid > 0 && m.expectedAmount > 0));
                              const isPayingThis = Boolean(payingLoanIds[m.loanId]);
                              const displayExpected = getMemberExpectedDisplayForMode(m, collectionMode, isCurrentPeriodPaid);
                              const offlineAdvAmt = offlineQueuedAdvance.reduce((s, q) => s + (q.amount || 0), 0);
                              const displayTodayPaid = (m.todayPaid || 0) + (!m.isPaidToday ? offlineCollectAmt : 0) + offlineAdvAmt + (opt && !m.isPaidToday && !offlineQueuedCollect ? opt.amount : 0);

                              const mUnits = getInstallmentUnits({
                                ...m,
                                group: item.group,
                                collectionDay: m.collectionDay || item.collectionDay || (selectedDay === 'MONTHLY' ? 'MONTHLY' : undefined)
                              });

                              return (
                                <tr key={m.loanId} className="hover:bg-[#f2f8f4] transition">
                                  {/* Customer: Name, Contact & Nominee Contact */}
                                  <td className="px-4 py-3.5 space-y-0.5">
                                    <span className="font-bold text-stone-900 dark:text-stone-100 block text-xs">{m.customer?.name}</span>
                                    
                                    {/* Primary Contact */}
                                    {m.customer?.phone && m.customer.phone !== '-' && m.customer.phone.toLowerCase() !== 'no phone' ? (
                                      <div className="flex flex-wrap items-center gap-1">
                                        {m.customer.phone.split(/[/,]/).map((num: string, idx: number) => {
                                          const cleanNum = num.trim();
                                          if (!cleanNum) return null;
                                          return (
                                            <a
                                              key={idx}
                                              href={`tel:${cleanNum.replace(/[^0-9+]/g, '')}`}
                                              className="inline-flex items-center gap-1 text-[11px] font-mono text-stone-600 dark:text-stone-300 hover:text-emerald-700 dark:hover:text-emerald-400 font-bold transition cursor-pointer"
                                              title={`Click to call customer ${m.customer.name} (${cleanNum})`}
                                            >
                                              <Phone className="w-2.5 h-2.5 text-emerald-600" />
                                              <span>{cleanNum}</span>
                                            </a>
                                          );
                                        })}
                                      </div>
                                    ) : (
                                      <span className="font-mono text-[11px] text-stone-400 block">-</span>
                                    )}

                                    {/* Nominee Contact */}
                                    {(m.nomineePhone || m.customer?.nomineePhone) && (m.nomineePhone || m.customer?.nomineePhone) !== '-' && (m.nomineePhone || m.customer?.nomineePhone || '').toLowerCase() !== 'no phone' && (
                                      <div className="flex flex-wrap items-center gap-1 pt-0.5">
                                        {String(m.nomineePhone || m.customer?.nomineePhone || '').split(/[/,]/).map((num: string, idx: number) => {
                                          const cleanNomNum = num.trim();
                                          if (!cleanNomNum) return null;
                                          return (
                                            <a
                                              key={idx}
                                              href={`tel:${cleanNomNum.replace(/[^0-9+]/g, '')}`}
                                              className="inline-flex items-center gap-1 text-[10px] font-mono text-amber-800 dark:text-amber-400 hover:text-amber-600 dark:hover:text-amber-300 font-semibold transition cursor-pointer"
                                              title={`Click to call nominee ${m.nomineeName || m.customer?.nomineeName || ''} (${cleanNomNum})`}
                                            >
                                              <Phone className="w-2.5 h-2.5 text-amber-600 dark:text-amber-400" />
                                              <span>{(() => { const rn = String(m.nomineeName || m.customer?.nomineeName || '').trim(); return rn && rn !== '-' ? rn : 'Nominee'; })()}: {cleanNomNum}</span>
                                            </a>
                                          );
                                        })}
                                      </div>
                                    )}
                                  </td>

                                  {/* Principal & Balance */}
                                  <td className="px-4 py-3.5">
                                    <span className="font-mono font-bold text-stone-800 dark:text-stone-100 block text-xs">
                                      Prin: ₹{Number(m.principal || 0).toLocaleString('en-IN')}
                                    </span>
                                    <span className="text-[11px] font-mono text-stone-600 dark:text-stone-400 block">
                                      Bal: ₹{Number(m.outstandingTotal || 0).toLocaleString('en-IN')}
                                    </span>
                                  </td>

                                  {/* Week Due */}
                                  <td className="px-4 py-3.5">
                                    {m.installmentNumber ? (
                                      <div>
                                        <span className={`font-mono font-bold px-2 py-0.5 rounded-lg border text-xs ${
                                          m.installmentStatus === 'OVERDUE' || m.installmentStatus === 'LIVE_OD' || m.installmentStatus === 'CLOSED_OD' || (m.overdueWeeks && m.overdueWeeks > 0)
                                            ? 'bg-rose-50 text-rose-900 border-rose-300 font-black'
                                            : 'bg-[#edf5ef] text-[#164b29] border-[#cde0d3]'
                                        }`}>
                                          {mUnits.singular} {m.installmentNumber} of {m.tenureWeeks || (mUnits.isMonthly ? 12 : 32)}
                                        </span>
                                        {m.dueDate && (
                                          <span className="text-[10px] text-stone-500 font-medium block mt-1">
                                            Due: {new Date(m.dueDate).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' })}
                                          </span>
                                        )}
                                        {m.paidDate && (
                                          <div className="flex items-center gap-1 mt-0.5">
                                            <span className="text-[10px] text-emerald-800 font-bold">
                                              Collected: {formatCollectedDateTime(m.paidDate, m.paidCreatedAt)}
                                            </span>
                                          </div>
                                        )}
                                        {m.overdueWeeks > 1 && (
                                          <span className="text-[10px] text-rose-700 font-bold block mt-1">
                                            {m.overdueWeeks} {mUnits.lowerPlural} due up to today
                                          </span>
                                        )}
                                      </div>
                                    ) : (
                                      <span className="font-bold text-emerald-700">All {mUnits.plural} Cleared</span>
                                    )}
                                  </td>

                                  {/* Expected Amount */}
                                  <td className="px-4 py-3.5">
                                    <div className="flex items-center gap-1.5">
                                      <span className="font-black text-stone-900 text-sm">
                                        ₹{displayExpected.toLocaleString('en-IN')}
                                      </span>
                                      {isValidLatLng(m.customer?.location?.lat, m.customer?.location?.lng) && (
                                        <button
                                          type="button"
                                          onClick={async (e) => {
                                            e.stopPropagation();
                                            const mapsUrl = buildGoogleMapsUrl(m.customer.location);
                                            if (!mapsUrl) return;
                                            const openOk = await promptOpenMapsCard(m.customer?.name || 'this customer', m.customer.location);
                                            if (openOk) {
                                              window.open(mapsUrl, '_blank', 'noopener,noreferrer');
                                            }
                                          }}
                                          className="inline-flex items-center justify-center p-1 rounded-md bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 transition cursor-pointer shrink-0"
                                          title={`Customer Location: ${Number(m.customer.location.lat).toFixed(5)}, ${Number(m.customer.location.lng).toFixed(5)} (Click to open Maps)`}
                                          aria-label={`Open Maps for ${m.customer?.name || 'customer'}`}
                                        >
                                          <MapPin className="w-3.5 h-3.5" />
                                        </button>
                                      )}
                                    </div>
                                    {isPartial && (
                                      <span className="text-[10px] text-amber-800 block font-semibold">
                                        Recd: ₹{m.installmentPaid?.toLocaleString('en-IN')}
                                      </span>
                                    )}
                                  </td>

                                  {/* Status Badge */}
                                  <td className="px-4 py-3.5">
                                    {isFullyPaid ? (
                                      <div>
                                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                                          <CheckCircle2 className="w-3 h-3" />
                                          <span>Paid</span>
                                        </span>
                                        {displayTodayPaid > 0 && (
                                          <span className="text-[10px] text-emerald-700 font-bold block mt-0.5">
                                            +₹{displayTodayPaid.toLocaleString('en-IN')} Collected
                                          </span>
                                        )}
                                        {Number(m.paidAfterRouteDate || 0) > 0 && !opt && (
                                          <span className="text-[10px] text-sky-700 font-bold block">
                                            +₹{Number(m.paidAfterRouteDate).toLocaleString('en-IN')} Paid Later
                                          </span>
                                        )}
                                      </div>
                                    ) : m.installmentStatus === 'BAD_DEBT' ? (
                                      <div>
                                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-black bg-purple-100 text-purple-900 border border-purple-300">
                                          <span>BAD DEBTS</span>
                                        </span>
                                        <span className="text-[10px] text-purple-700 font-semibold block mt-0.5">
                                          Uncollectible
                                        </span>
                                      </div>
                                    ) : m.installmentStatus === 'CLOSED_OD' ? (
                                      <div>
                                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-black bg-rose-100 text-rose-800 border border-rose-300">
                                          <AlertCircle className="w-3 h-3 text-rose-600" />
                                          <span>OVERDUE {m.overdueWeeks > 1 ? `(${m.overdueWeeks} ${mUnits.plural})` : m.overdueWeeks === 1 ? `(1 ${mUnits.singular})` : ''}</span>
                                        </span>
                                        {isPartial && (
                                          <span className="text-[10px] text-amber-800 font-bold block mt-0.5">
                                            Partial (₹{m.installmentPaid?.toLocaleString('en-IN')} Recd{m.instLastPaidDate ? ` • Last Paid: ${new Date(m.instLastPaidDate).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}` : ''})
                                          </span>
                                        )}
                                        {Number(m.daysNotPaid || 0) > 0 && (
                                          <span className="text-[10px] text-rose-700 font-bold block mt-0.5">
                                            Unpaid: {m.daysNotPaid} day{m.daysNotPaid === 1 ? '' : 's'}
                                          </span>
                                        )}
                                        {displayTodayPaid > 0 && (
                                          <span className="text-[10px] text-emerald-700 font-bold block mt-0.5">
                                            +₹{displayTodayPaid.toLocaleString('en-IN')} Collected
                                          </span>
                                        )}
                                        {Number(m.paidAfterRouteDate || 0) > 0 && !opt && (
                                          <span className="text-[10px] text-sky-700 font-bold block">
                                            +₹{Number(m.paidAfterRouteDate).toLocaleString('en-IN')} Paid Later
                                          </span>
                                        )}
                                      </div>
                                    ) : m.installmentStatus === 'LIVE_OD' || m.installmentStatus === 'OVERDUE' || (m.overdueWeeks && m.overdueWeeks > 0) ? (
                                      <div>
                                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-black bg-amber-100 text-amber-900 border border-amber-300">
                                          <AlertCircle className="w-3 h-3 text-amber-700" />
                                          <span>PENDING {m.overdueWeeks > 1 ? `(${m.overdueWeeks} ${mUnits.plural})` : `(1 ${mUnits.singular})`}</span>
                                        </span>
                                        {isPartial && (
                                          <span className="text-[10px] text-amber-800 font-bold block mt-0.5">
                                            Partial (₹{m.installmentPaid?.toLocaleString('en-IN')} Recd{m.instLastPaidDate ? ` • Last Paid: ${new Date(m.instLastPaidDate).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}` : ''})
                                          </span>
                                        )}
                                        {Number(m.daysNotPaid || 0) > 0 && (
                                          <span className="text-[10px] text-rose-700 font-bold block mt-0.5">
                                            Unpaid: {m.daysNotPaid} day{m.daysNotPaid === 1 ? '' : 's'}
                                          </span>
                                        )}
                                        {displayTodayPaid > 0 && (
                                          <span className="text-[10px] text-emerald-700 font-bold block mt-0.5">
                                            +₹{displayTodayPaid.toLocaleString('en-IN')} Collected
                                          </span>
                                        )}
                                        {Number(m.paidAfterRouteDate || 0) > 0 && !opt && (
                                          <span className="text-[10px] text-sky-700 font-bold block">
                                            +₹{Number(m.paidAfterRouteDate).toLocaleString('en-IN')} Paid Later
                                          </span>
                                        )}
                                      </div>
                                    ) : isPartial ? (
                                      <div>
                                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300">
                                          <Clock className="w-3 h-3 text-amber-700" />
                                          <span>Partial (₹{m.installmentPaid} Recd{m.instLastPaidDate ? ` • Last Paid: ${new Date(m.instLastPaidDate).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}` : ''})</span>
                                        </span>
                                        {Number(m.daysNotPaid || 0) > 0 && (
                                          <span className="text-[10px] text-rose-700 font-bold block mt-0.5">
                                            Unpaid: {m.daysNotPaid} day{m.daysNotPaid === 1 ? '' : 's'}
                                          </span>
                                        )}
                                        {displayTodayPaid > 0 && (
                                          <span className="text-[10px] text-emerald-700 font-bold block mt-0.5">
                                            +₹{displayTodayPaid.toLocaleString('en-IN')} Collected
                                          </span>
                                        )}
                                        {Number(m.paidAfterRouteDate || 0) > 0 && !opt && (
                                          <span className="text-[10px] text-sky-700 font-bold block">
                                            +₹{Number(m.paidAfterRouteDate).toLocaleString('en-IN')} Paid Later
                                          </span>
                                        )}
                                      </div>
                                    ) : (
                                      <div>
                                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-sky-100 text-sky-900 border border-sky-300 dark:bg-sky-900/70 dark:text-sky-200 dark:border-sky-500">
                                          <span>UPCOMING</span>
                                        </span>
                                        {Number(m.daysNotPaid || 0) > 0 && (
                                          <span className="text-[10px] text-rose-700 font-bold block mt-0.5">
                                            Unpaid: {m.daysNotPaid} day{m.daysNotPaid === 1 ? '' : 's'}
                                          </span>
                                        )}
                                        {displayTodayPaid > 0 && (
                                          <span className="text-[10px] text-emerald-700 font-bold block mt-0.5">
                                            +₹{displayTodayPaid.toLocaleString('en-IN')} Collected
                                          </span>
                                        )}
                                        {Number(m.paidAfterRouteDate || 0) > 0 && !opt && (
                                          <span className="text-[10px] text-sky-700 font-bold block">
                                            +₹{Number(m.paidAfterRouteDate).toLocaleString('en-IN')} Paid Later
                                          </span>
                                        )}
                                      </div>
                                    )}
                                  </td>

                                  {/* Actions */}
                                  <td className="px-4 py-3.5 text-right">
                                    {!(canEdit && getPageCapabilities(user, 'collections', extractBranchId(item.group?.branchId) || selectedBranchId).canEdit) ? (
                                      <div className="flex items-center justify-end">
                                        {isFullyPaid ? (
                                          <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 font-bold text-xs bg-emerald-50 dark:bg-emerald-950/40 px-2.5 py-1 rounded-lg border border-emerald-200 dark:border-emerald-800">
                                            <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                                            <span>Payment Recorded</span>
                                          </span>
                                        ) : (
                                          <span className="text-stone-400 font-mono text-[11px]">Read-Only</span>
                                        )}
                                      </div>
                                    ) : offlineConflictItem ? (
                                      <div className="flex items-center justify-end gap-1.5 flex-wrap">
                                        <button
                                          type="button"
                                          onClick={() => setIsConflictModalOpen(true)}
                                          className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-rose-100 hover:bg-rose-200 text-rose-800 font-black rounded-xl text-xs border border-rose-300 transition cursor-pointer"
                                          title={offlineConflictItem.conflictMessage || 'Offline conflict requires review'}
                                        >
                                          <AlertTriangle className="w-3.5 h-3.5" />
                                          <span>Review Sync Conflict</span>
                                        </button>
                                      </div>
                                    ) : isOfflineQueued ? (
                                      <div className="flex items-center justify-end gap-1.5 flex-wrap">
                                        <span className="inline-flex items-center gap-1.5 text-sky-800 dark:text-sky-300 font-bold text-xs bg-sky-50 dark:bg-sky-950/40 px-2.5 py-1 rounded-lg border border-sky-300 dark:border-sky-800">
                                          <CloudUpload className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                                          <span>Queued Offline (₹{offlineQueuedCollect?.amount?.toLocaleString('en-IN')})</span>
                                        </span>
                                        <button
                                          type="button"
                                          onClick={async () => {
                                            if (!offlineQueuedCollect) return;
                                            const ok = await uiConfirm({
                                              title: 'Undo Offline Queued Payment',
                                              subtitle: m.customer?.name || 'Customer',
                                              message: `Remove offline queued payment of ₹${offlineQueuedCollect.amount} for ${m.customer?.name}?`,
                                              details: 'This unsynced offline receipt will be discarded from this device.',
                                              tone: 'danger',
                                              confirmLabel: 'Yes, Remove'
                                            });
                                            if (ok) {
                                              void removeOutboxItem(offlineQueuedCollect.clientMutationId);
                                            }
                                          }}
                                          className="inline-flex items-center gap-1 px-2 py-1 bg-rose-50 hover:bg-rose-100 text-rose-700 font-bold rounded-lg text-[11px] border border-rose-200 transition cursor-pointer"
                                          title="Remove unsynced offline entry"
                                        >
                                          <Trash2 className="w-3 h-3" />
                                          <span>Undo</span>
                                        </button>
                                      </div>
                                    ) : !isCurrentPeriodPaid ? (
                                      m.installmentStatus === 'BAD_DEBT' ? (
                                        <div className="flex items-center justify-end gap-2">
                                          <button
                                            onClick={() => handleQuickMarkPaid(m, item.group)}
                                            disabled={isPayingThis || (isOffline && !canUseOfflineOutbox)}
                                            className="inline-flex items-center gap-1 px-3 py-1.5 bg-purple-700 hover:bg-purple-600 text-white rounded-xl text-xs font-bold shadow-xs transition cursor-pointer disabled:opacity-50"
                                            title="Record recovery payment for this bad debt"
                                          >
                                            <CheckCircle2 className="w-3.5 h-3.5" />
                                            <span>{isPayingThis ? 'Recording...' : `Recover (₹${(m.expectedAmount || m.installmentExpected || 0).toLocaleString('en-IN')})`}</span>
                                          </button>
                                          <button
                                            onClick={() => handleOpenActionModal(m, undefined, item.group)}
                                            disabled={isPayingThis || (isOffline && !canUseOfflineOutbox)}
                                            className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-[#edf5ef] dark:bg-[#163322] hover:bg-[#dcebe0] dark:hover:bg-[#1f422e] text-[#164b29] dark:text-amber-200 font-bold rounded-xl text-xs border border-[#cde0d3] dark:border-[#244733] transition cursor-pointer disabled:opacity-50"
                                            title="Record recovery payment or account actions"
                                          >
                                            <SlidersHorizontal className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                                            <span>Action</span>
                                          </button>
                                        </div>
                                      ) : (
                                        <div className="flex items-center justify-end gap-2">
                                          {/* 1-Click Fast Mark Paid Button */}
                                          <button
                                            onClick={() => handleQuickMarkPaid(m, item.group)}
                                            disabled={isPayingThis || (isOffline && !canUseOfflineOutbox)}
                                            className="inline-flex items-center gap-1 px-3 py-1.5 bg-emerald-700 hover:bg-emerald-600 text-white rounded-xl text-xs font-bold shadow-xs transition cursor-pointer disabled:opacity-50"
                                            title={isOffline && canUseOfflineOutbox ? 'Queue CASH collection offline' : 'Mark full installment as collected'}
                                          >
                                            <CheckCircle2 className="w-3.5 h-3.5" />
                                            <span>{isPayingThis ? 'Recording...' : `Mark Paid (₹${m.expectedAmount?.toLocaleString('en-IN')})`}</span>
                                          </button>

                                          {/* Action Button */}
                                          <button
                                            onClick={() => handleOpenActionModal(m, undefined, item.group)}
                                            disabled={isPayingThis || (isOffline && !canUseOfflineOutbox)}
                                            className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#edf5ef] dark:bg-[#163322] hover:bg-[#dcebe0] dark:hover:bg-[#1f422e] text-[#164b29] dark:text-amber-200 font-bold rounded-xl text-xs border border-[#cde0d3] dark:border-[#244733] shadow-2xs transition cursor-pointer disabled:opacity-50"
                                            title="Record partial repayment, mark advance due, or request collection reversal"
                                          >
                                            <SlidersHorizontal className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                                            <span>Action</span>
                                          </button>

                                          <CustomerContactActions
                                            phone={m.customer?.phone}
                                            kind="REMINDER"
                                            compact
                                            payload={{
                                              customerName: m.customer?.name || 'Customer',
                                              loanNumber: m.loanNumber,
                                              amount: m.expectedAmount || m.installmentExpected || 0,
                                              statusLabel: m.installmentStatus === 'CLOSED_OD' ? 'Overdue' : 'Pending Due'
                                            }}
                                          />

                                          {m.reversalPending && (
                                            <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border border-amber-300 dark:border-amber-700 text-[10px] font-black">
                                              <Clock className="w-3 h-3" />
                                              <span>Reversal Pending</span>
                                            </span>
                                          )}
                                        </div>
                                      )
                                    ) : (
                                      <div className="flex items-center justify-end gap-1.5 flex-wrap">
                                        {offlineQueuedAdvance.length > 0 && (
                                          <span className="inline-flex items-center gap-1 text-sky-800 dark:text-sky-300 font-bold text-[11px] bg-sky-50 dark:bg-sky-950/40 px-2 py-1 rounded-lg border border-sky-300 dark:border-sky-800">
                                            <CloudUpload className="w-3 h-3" />
                                            <span>+{offlineQueuedAdvance.length} Adv Queued</span>
                                          </span>
                                        )}
                                        {m.installmentStatus !== 'BAD_DEBT' && (m.overdueWeeks || 0) > 0 && Number(m.totalOverdueDue || 0) > 0 ? (
                                          <button
                                            onClick={() => handleOpenActionModal(m, undefined, item.group)}
                                            disabled={isOffline && !canUseOfflineOutbox}
                                            className="inline-flex items-center gap-1 px-2.5 py-1 bg-amber-600 hover:bg-amber-700 text-white font-bold rounded-lg text-xs shadow-2xs transition cursor-pointer disabled:opacity-50"
                                            title="Current period paid, but prior arrears remain — collect overdue balance"
                                          >
                                            <AlertCircle className="w-3.5 h-3.5" />
                                            <span>Collect Arrears</span>
                                          </button>
                                        ) : (
                                          <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 font-bold text-xs bg-emerald-50 dark:bg-emerald-950/40 px-2.5 py-1 rounded-lg border border-emerald-200 dark:border-emerald-800">
                                            <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                                            <span>Payment Recorded</span>
                                          </span>
                                        )}

                                        {m.reversalPending && (
                                          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border border-amber-300 dark:border-amber-700 text-[10px] font-black">
                                            <Clock className="w-3 h-3" />
                                            <span>Reversal Pending</span>
                                          </span>
                                        )}

                                        <button
                                          onClick={() => handleOpenActionModal(m, undefined, item.group)}
                                          disabled={isOffline && !canUseOfflineOutbox}
                                          className="inline-flex items-center gap-1 px-2.5 py-1 bg-white dark:bg-[#0d1d14] hover:bg-[#edf5ef] dark:hover:bg-[#173122] text-stone-700 dark:text-stone-300 font-bold rounded-lg text-xs border border-[#cde0d3] dark:border-[#244733] shadow-2xs transition cursor-pointer disabled:opacity-50"
                                          title="Record advance due or request collection reversal"
                                        >
                                          <SlidersHorizontal className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                                          <span>Action</span>
                                        </button>

                                        <CustomerContactActions
                                          phone={m.customer?.phone}
                                          kind="RECEIPT"
                                          compact
                                          payload={{
                                            customerName: m.customer?.name || 'Customer',
                                            loanNumber: m.loanNumber,
                                            receiptNumber: m.lastReceiptNumber,
                                            amount: displayTodayPaid || m.lastPaymentAmount || m.installmentPaid || m.installmentExpected || 0,
                                            balanceRemaining: m.outstandingTotal || 0,
                                            dateText: m.paidDate ? new Date(m.paidDate).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }) : undefined
                                          }}
                                        />
                                      </div>
                                    )}
                                  </td>
                                </tr>
                              );
                            })
                          ) : (
                            <tr>
                              <td colSpan={6} className="text-center py-6 text-stone-400 font-medium">
                                No active loan installments pending in this group.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                    )}
                  </div>
                );
              })
            ) : (
              <div className="bg-white/95 dark:bg-[#112419] p-12 text-center text-xs text-stone-500 font-medium rounded-2xl border border-[#cde0d3]/80 dark:border-emerald-900/40 shadow-xs space-y-3">
                {user?.role === 'COLLECTION_STAFF' ? (
                  <div className="space-y-2 max-w-md mx-auto py-4">
                    <p className="text-sm font-black text-stone-900">
                      No routes scheduled for {user?.name || 'you'} on {selectedDay}.
                    </p>
                    <p className="text-stone-500 leading-relaxed">
                      Field routes are organized by weekday schedule. If your assigned routes run on <strong>Tuesday & Thursday</strong> (or <strong>Monday & Wednesday</strong>), click the route day tabs above to view your assigned groups and collect installments.
                    </p>
                  </div>
                ) : (
                  <p>No collection groups scheduled for {selectedDay}.</p>
                )}
              </div>
            )}
          </div>
          </MemoFreeze>

      {/* Unified Collection & Account Action Modal */}
      {isActionModalOpen && actionMember && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/70 p-4">
          <div className="bg-[#ffffff] dark:bg-[#112419] rounded-2xl max-w-lg w-full p-6 space-y-4 shadow-2xl border border-emerald-900/30 dark:border-amber-700/30 max-h-[92vh] overflow-y-auto">
            
            {/* Header */}
            <div className="border-b border-[#cde0d3] dark:border-[#244733] pb-3 flex items-start justify-between">
              <div>
                <h3 className="text-base font-black text-stone-900 dark:text-amber-100 flex items-center gap-2">
                  <SlidersHorizontal className="w-5 h-5 text-amber-700 dark:text-amber-400" />
                  <span>Account Action Center</span>
                </h3>
                <p className="text-xs text-stone-500 dark:text-stone-400 font-medium mt-0.5">
                  Collection, advance realization waterfall, and payment reversal.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsActionModalOpen(false)}
                className="p-1 rounded-lg hover:bg-stone-100 dark:hover:bg-[#173122] text-stone-400 hover:text-stone-700 dark:hover:text-amber-200 transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Customer & Loan Snapshot Card */}
            <div className="bg-[#edf5ef] dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733] rounded-xl p-3 text-xs space-y-1.5 font-medium">
              <div className="flex justify-between items-center">
                <span className="text-stone-600 dark:text-stone-400">Customer:</span>
                <span className="font-bold text-stone-900 dark:text-stone-100">{actionMember.customer?.name}</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-stone-600 dark:text-stone-400">Loan Account:</span>
                <span title={actionMember.loanNumber} className="font-mono text-stone-800 dark:text-amber-200 font-bold">{formatShortLoanNumber(actionMember.loanNumber)}</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-stone-600 dark:text-stone-400">Savings:</span>
                <span className="font-bold text-emerald-700 dark:text-emerald-400">
                  ₹{(actionMember.savingsAmount || 0).toLocaleString('en-IN')}
                </span>
              </div>
              {!actionMember._isFromCollectedRow && (
                <>
                  <div className="flex justify-between items-center">
                    <span className="text-stone-600 dark:text-stone-400">Current {actionUnits.singular} Status:</span>
                    {actionMember.isCurrentPeriodPaid || actionMember.isPaidToday ? (
                      <span className="inline-flex items-center gap-1 text-emerald-800 dark:text-emerald-300 font-bold bg-emerald-100 dark:bg-emerald-950/60 px-2 py-0.5 rounded-md text-[11px]">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                        {actionUnits.singular} {actionMember.installmentNumber} Paid (₹{actionMember.todayPaid} Collected)
                      </span>
                    ) : (
                      <span className="font-bold text-[#164b29] dark:text-amber-300">
                        {actionUnits.singular} {actionMember.installmentNumber} • ₹{(actionMember.expectedAmount || actionMember.installmentExpected || 0).toLocaleString('en-IN')} Due
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-3 border-t border-[#cde0d3] dark:border-[#244733] pt-2">
                    <div>
                      <span className="text-[11px] text-stone-600 dark:text-stone-400 font-bold block">Remaining Loan Balance:</span>
                      <span className="font-black text-[#164b29] dark:text-amber-200 text-sm">
                        ₹{(actionMember.outstandingTotal || 0).toLocaleString('en-IN')}
                      </span>
                    </div>
                    <div className="text-right">
                      <span className="text-[11px] text-stone-600 dark:text-stone-400 font-bold block">Balance to Pay Up To Today:</span>
                      <span className="font-black text-rose-700 dark:text-rose-400 text-sm">
                        ₹{(
                          actionMember.balanceDueUpToToday !== undefined
                            ? actionMember.balanceDueUpToToday
                            : (actionMember.isPaidToday ? 0 : (actionMember.totalOverdueDue ?? actionMember.expectedAmount ?? 0))
                        ).toLocaleString('en-IN')}
                      </span>
                    </div>
                  </div>
                </>
              )}
              {actionMember.customer?.phone && actionMember.customer.phone !== '-' && (
                <div className="flex items-center justify-between gap-2 border-t border-[#cde0d3] dark:border-[#244733] pt-2">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-stone-600 dark:text-stone-400">
                    Notify Customer (WhatsApp / SMS):
                  </span>
                  <CustomerContactActions
                    phone={actionMember.customer.phone}
                    kind={actionMember._isFromCollectedRow || actionMember.isCurrentPeriodPaid || actionMember.isPaidToday ? 'RECEIPT' : 'REMINDER'}
                    compact
                    payload={
                      actionMember._isFromCollectedRow || actionMember.isCurrentPeriodPaid || actionMember.isPaidToday
                        ? {
                            customerName: actionMember.customer?.name || 'Customer',
                            loanNumber: actionMember.loanNumber,
                            amount: actionMember.todayPaid || actionMember.lastPaymentAmount || 0,
                            receiptNumber: actionMember.lastReceiptNumber,
                            balanceRemaining: actionMember.outstandingTotal,
                            dateText: formatChoiceDueDate(actionMember.lastPaymentDate || actionMember.paidDate)
                          }
                        : {
                            customerName: actionMember.customer?.name || 'Customer',
                            loanNumber: actionMember.loanNumber,
                            amount: actionMember.balanceDueUpToToday ?? actionMember.totalOverdueDue ?? actionMember.expectedAmount ?? actionMember.installmentExpected ?? 0,
                            balanceRemaining: actionMember.outstandingTotal,
                            dateText: formatChoiceDueDate(actionMember.dueDate),
                            statusLabel: actionMember.installmentStatus === 'CLOSED_OD' ? 'Overdue' : 'Pending Due'
                          }
                    }
                  />
                </div>
              )}
            </div>

            {/* Segmented Mode Tabs */}
            <div className="flex items-center gap-1 bg-[#d9e8de] dark:bg-[#173122] p-1 rounded-xl border border-[#cde0d3] dark:border-[#244733]">
              {!actionMember._isFromCollectedRow && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setActionTab('COLLECT');
                      setActionAmount(String(actionMember.expectedAmount || actionMember.installmentExpected || ''));
                    }}
                    className={`flex-1 py-1.5 px-2 rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 cursor-pointer ${
                      actionTab === 'COLLECT'
                        ? 'bg-[#1f6337] dark:bg-emerald-600/35 text-white dark:!text-[#ecc26a] border border-transparent dark:border-[#ecc26a]/40 shadow-xs'
                        : 'text-stone-700 dark:text-stone-300 hover:text-stone-950'
                    }`}
                  >
                    <Coins className="w-3.5 h-3.5" />
                    <span>Collection / Partial</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setActionTab('ADVANCE');
                      const nextInst = getNextAdvanceInstallment(actionMember, selectedDate, outboxByLoanId[actionMember.loanId]);
                      setActionAmount(String(nextInst?.balanceAmount ?? nextInst?.expectedAmount ?? actionMember.installmentExpected ?? ''));
                    }}
                    className={`flex-1 py-1.5 px-2 rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 cursor-pointer ${
                      actionTab === 'ADVANCE'
                        ? 'bg-[#1f6337] dark:bg-emerald-600/35 text-white dark:!text-[#ecc26a] border border-transparent dark:border-[#ecc26a]/40 shadow-xs'
                        : 'text-stone-700 dark:text-stone-300 hover:text-stone-950'
                    }`}
                  >
                    <FastForward className="w-3.5 h-3.5" />
                    <span>Mark Advance Due</span>
                  </button>
                </>
              )}

              {actionMember.lastPaymentId && canEdit && getPageCapabilities(user, 'collections', extractBranchId(actionMember._groupObj?.branchId) || selectedBranchId).canEdit && !isOffline && (
                <button
                  type="button"
                  onClick={() => {
                    setReversalReason('');
                    setActionTab('REVERSE');
                  }}
                  className={`flex-1 py-1.5 px-2 rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 cursor-pointer ${
                    actionTab === 'REVERSE'
                      ? 'bg-rose-700 text-white shadow-xs'
                      : 'text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40'
                  }`}
                >
                  <Undo2 className="w-3.5 h-3.5" />
                  <span>Request Reverse</span>
                </button>
              )}
            </div>

            {/* TAB 1: Collection / Partial Form */}
            {actionTab === 'COLLECT' && (
              <form onSubmit={handleActionSubmit} className="space-y-4 text-xs">
                {actionMember.isPaidToday && (
                  <div className="p-3 bg-emerald-50 dark:bg-emerald-950/40 rounded-xl border border-emerald-200 dark:border-emerald-800 space-y-2">
                    <p className="text-emerald-900 dark:text-emerald-200 font-bold flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                      <span>Today's installment is already paid (₹{actionMember.todayPaid} received).</span>
                    </p>
                    <p className="text-stone-600 dark:text-stone-300 text-[11px]">
                      If the customer is paying for next {actionUnits.lowerSingular} or future installments right now, switch to the <strong>Mark Advance Due</strong> tab.
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setActionTab('ADVANCE');
                        const nextInst = getNextAdvanceInstallment(actionMember, selectedDate, outboxByLoanId[actionMember.loanId]);
                        setActionAmount(String(nextInst?.balanceAmount ?? nextInst?.expectedAmount ?? actionMember.installmentExpected ?? ''));
                      }}
                      className="inline-flex items-center gap-1 px-3 py-1 bg-[#1f6337] hover:bg-[#164b29] text-white font-bold rounded-lg text-xs transition cursor-pointer"
                    >
                      <span>Switch to Mark Advance Due</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {/* Amount Input */}
                <div>
                  <label className="block font-bold text-stone-800 dark:text-stone-200 mb-1">
                    Amount Received (₹) *
                  </label>
                  <input
                    type="number"
                    required
                    min="1"
                    step="1"
                    value={actionAmount}
                    onChange={(e) => setActionAmount(e.target.value)}
                    placeholder="Enter received amount..."
                    className="w-full px-3 py-2.5 bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-lg font-black text-stone-900 dark:text-amber-200 focus:outline-none focus:border-emerald-600 shadow-xs"
                  />

                  {/* Quick Presets & Pending-Only Selector */}
                  {(() => {
                    const todayIst = getIstDateString();
                    const curInstNum = Number(actionMember.installmentNumber || 0);
                    const sortedUpcoming = [...(actionMember.upcomingInstallments || [])].sort(
                      (a: any, b: any) => Number(a.installmentNumber || 0) - Number(b.installmentNumber || 0)
                    );
                    const pastPendingInsts = sortedUpcoming.filter((inst: any) => {
                      const bal = Number(inst.balanceAmount ?? inst.expectedAmount ?? 0);
                      if (bal <= 0) return false;
                      const isPastByDate = Boolean(inst.dueDate && getIstDateString(inst.dueDate) < todayIst);
                      const isBeforeCurrent = curInstNum > 0 && Number(inst.installmentNumber || 0) < curInstNum;
                      return isPastByDate || isBeforeCurrent;
                    });
                    const totalPastPendingAmt = pastPendingInsts.reduce(
                      (s: number, i: any) => s + Number(i.balanceAmount ?? i.expectedAmount ?? 0),
                      0
                    );

                    return (
                      <div className="space-y-2 mt-2">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {[actionMember.expectedAmount, actionMember.totalOverdueDue, 500].filter(Boolean).filter((val, i, arr) => arr.indexOf(val) === i).map((amt, idx) => (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => {
                                setActionTargetInstId(null);
                                setActionTargetLabel('');
                                setActionAmount(String(amt));
                              }}
                              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer ${
                                !actionTargetInstId && String(actionAmount) === String(amt)
                                  ? 'bg-[#1f6337] dark:bg-emerald-600/35 text-white dark:!text-[#ecc26a] border-emerald-700 dark:border-[#ecc26a]/40'
                                  : 'bg-white dark:bg-[#0d1d14] border-[#cde0d3] dark:border-[#244733] text-stone-700 dark:text-stone-300 hover:bg-[#edf5ef] dark:hover:bg-[#173122]'
                              }`}
                            >
                              {amt === actionMember.totalOverdueDue && actionMember.overdueWeeks > 1
                                ? `Full Overdue (${actionMember.overdueWeeks} ${actionUnits.shortAbbrPlural}): ₹${amt}`
                                : amt === actionMember.expectedAmount
                                  ? `This ${actionUnits.singular}: ₹${amt}`
                                  : `₹${amt}`}
                            </button>
                          ))}
                          {pastPendingInsts.length > 0 && totalPastPendingAmt > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                const firstPast = pastPendingInsts[0];
                                setActionTargetInstId(firstPast?._id ? String(firstPast._id) : null);
                                setActionTargetLabel(
                                  pastPendingInsts.length === 1
                                    ? `${actionUnits.singular} ${firstPast.installmentNumber} (Pending Only)`
                                    : `${actionUnits.singular} ${firstPast.installmentNumber}–${pastPendingInsts[pastPendingInsts.length - 1].installmentNumber} (Pending Only)`
                                );
                                setActionAmount(String(totalPastPendingAmt));
                              }}
                              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer ${
                                actionTargetInstId && String(actionTargetInstId) === String(pastPendingInsts[0]?._id)
                                  ? 'bg-rose-700 text-white border-rose-800 shadow-xs'
                                  : 'bg-rose-50 dark:bg-rose-950/30 border-rose-300 dark:border-rose-800 text-rose-800 dark:text-rose-200 hover:bg-rose-100'
                              }`}
                              title={`Pay ONLY older pending ${actionUnits.lowerPlural} without collecting today's ${actionUnits.lowerSingular}`}
                            >
                              {pastPendingInsts.length === 1
                                ? `Pay Pending Only (${actionUnits.shortAbbr}${pastPendingInsts[0].installmentNumber}): ₹${totalPastPendingAmt}`
                                : `Pay Past Pending Only (${actionUnits.shortAbbr}${pastPendingInsts[0].installmentNumber}–${pastPendingInsts[pastPendingInsts.length - 1].installmentNumber}): ₹${totalPastPendingAmt}`}
                            </button>
                          )}
                        </div>

                        {actionTargetInstId && (
                          <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/30 border border-rose-300 dark:border-rose-800 text-[11px]">
                            <span className="font-bold text-rose-900 dark:text-rose-200">
                              Paying Only: {actionTargetLabel || 'Selected Pending'} (Current period stays open if unpaid)
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setActionTargetInstId(null);
                                setActionTargetLabel('');
                              }}
                              className="text-[10px] font-black underline text-rose-700 dark:text-rose-300 cursor-pointer shrink-0"
                            >
                              Reset
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {/* Live Waterfall Realization Breakdown Card */}
                  {liveWaterfallBreakdown && (
                    <div className="mt-3 p-3 bg-[#edf5ef] dark:bg-[#173122] rounded-xl border border-[#dcebe0] dark:border-[#244733] space-y-2">
                      <div className="flex items-center justify-between text-[11px] font-bold text-[#164b29] dark:text-amber-200 border-b border-[#dcebe0] dark:border-[#244733] pb-1.5">
                        <span className="flex items-center gap-1">
                          <SlidersHorizontal className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                          Realization Waterfall (Exact Allocation)
                        </span>
                        <span className="text-[10px] text-stone-500 dark:text-stone-400 font-medium">Principal ➔ Interest ➔ Savings</span>
                      </div>
                      
                      <div className="grid grid-cols-3 gap-2 text-center">
                        <div className="p-1.5 bg-white dark:bg-[#112419] rounded-lg border border-[#cde0d3] dark:border-[#244733]">
                          <span className="text-[10px] text-stone-500 dark:text-stone-400 block font-medium">Principal</span>
                          <span className="font-bold text-stone-900 dark:text-stone-100 text-xs">
                            ₹{liveWaterfallBreakdown.totalP.toLocaleString('en-IN')}
                          </span>
                        </div>
                        <div className="p-1.5 bg-white dark:bg-[#112419] rounded-lg border border-[#cde0d3] dark:border-[#244733]">
                          <span className="text-[10px] text-stone-500 dark:text-stone-400 block font-medium">Interest</span>
                          <span className="font-bold text-amber-900 dark:text-amber-300 text-xs">
                            ₹{liveWaterfallBreakdown.totalI.toLocaleString('en-IN')}
                          </span>
                        </div>
                        <div className="p-1.5 bg-white dark:bg-[#112419] rounded-lg border border-[#cde0d3] dark:border-[#244733]">
                          <span className="text-[10px] text-stone-500 dark:text-stone-400 block font-medium">Savings</span>
                          <span className="font-bold text-emerald-800 dark:text-emerald-300 text-xs">
                            ₹{liveWaterfallBreakdown.totalS.toLocaleString('en-IN')}
                          </span>
                        </div>
                      </div>

                      {liveWaterfallBreakdown.weeksSummary && liveWaterfallBreakdown.weeksSummary.length > 0 && (
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {liveWaterfallBreakdown.weeksSummary.map((w: any, idx: number) => (
                            <span
                              key={idx}
                              className={`px-2 py-0.5 rounded-md font-bold text-[10px] ${
                                w.isFull
                                  ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800'
                                  : 'bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border border-amber-300 dark:border-amber-800'
                              }`}
                            >
                              {actionUnits.singular} {w.week}: ₹{w.amount} ({w.isFull ? 'Full Paid ✓' : 'Partial'})
                            </span>
                          ))}
                        </div>
                      )}

                      {/* Status indicator */}
                      <div className="text-[11px] pt-1">
                        {liveWaterfallBreakdown.weeksSummary.length > 1 ? (
                          <span className="text-emerald-800 dark:text-emerald-300 font-bold flex items-center gap-1">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                            Splitting across {liveWaterfallBreakdown.weeksSummary.length} {actionUnits.plural.toLowerCase()} ({liveWaterfallBreakdown.weeksSummary.map((w) => `${actionUnits.shortCode}${w.week}`).join(', ')})!
                          </span>
                        ) : parseFloat(actionAmount) >= (actionMember.expectedAmount || 0) ? (
                          <span className="text-emerald-800 dark:text-emerald-300 font-bold flex items-center gap-1">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                            Full installment will be marked as Paid!
                          </span>
                        ) : (
                          <span className="text-amber-900 dark:text-amber-300 font-semibold flex items-center gap-1">
                            <Clock className="w-3.5 h-3.5 text-amber-600" />
                            Partial payment. Remaining {actionUnits.singular} Due: <strong className="text-rose-700 dark:text-rose-300 font-bold ml-1">₹{Math.max(0, (actionMember.expectedAmount || 0) - parseFloat(actionAmount))}</strong>
                          </span>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* Collection Entry Date */}
                <div>
                  <label className="block font-bold text-stone-800 dark:text-stone-200 mb-1 flex items-center justify-between">
                    <span>Collection Date *</span>
                    <span className="text-[10px] text-stone-500 dark:text-stone-400 font-medium">Recorded in DB & ledger</span>
                  </label>
                  <DateInputWithArrows
                    required
                    value={modalCollectionDate}
                    onChange={setModalCollectionDate}
                    className="w-full"
                  />
                </div>

                {/* Payment Method */}
                <div>
                  <label className="block font-bold text-stone-800 dark:text-stone-200 mb-1">
                    Payment Method
                    {isOffline && (
                      <span className="ml-2 text-[10px] font-black text-amber-700 dark:text-amber-400">
                        (Offline: CASH Only)
                      </span>
                    )}
                  </label>
                  <select
                    value={isOffline ? 'CASH' : paymentMethod}
                    disabled={isOffline}
                    onChange={(e) => setPaymentMethod(e.target.value as any)}
                    className="w-full px-3 py-2 bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl font-bold text-stone-800 dark:text-stone-200 focus:outline-none focus:border-emerald-600 disabled:opacity-75"
                  >
                    <option value="CASH">CASH (Field / Hand Collection)</option>
                    {!isOffline && <option value="BANK_TRANSFER">CA (Current Account)</option>}
                  </select>
                  {!isOffline && paymentMethod === 'BANK_TRANSFER' && (() => {
                    const branchCas = getBranchCurrentAccounts(actionMember?._groupObj?.branchId);
                    return (
                      <div className="mt-2 space-y-2">
                        {branchCas.length > 0 && (
                          <select
                            value={selectedCurrentAccountKey || (branchCas[0]._id || branchCas[0].accountNumber)}
                            onChange={(e) => setSelectedCurrentAccountKey(e.target.value)}
                            className="w-full px-3 py-2 bg-sky-50/70 dark:bg-[#0d1d14] border border-sky-300 dark:border-sky-800 rounded-xl font-bold text-xs text-sky-950 dark:text-sky-200 focus:outline-none"
                          >
                            {branchCas.map((ca: any, idx: number) => {
                              const keyVal = ca._id || ca.accountNumber;
                              return (
                                <option key={keyVal || idx} value={keyVal}>
                                  {`${ca.label || `CA #${idx + 1}`} — ****${String(ca.accountNumber).slice(-4)} (${ca.accountNumber})`}
                                </option>
                              );
                            })}
                          </select>
                        )}
                      </div>
                    );
                  })()}
                  {!isCollectionStaff && (isOffline || paymentMethod === 'CASH') && (
                    <div className="mt-2 p-2.5 rounded-xl bg-[#f4faf6] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] space-y-1.5">
                      <p className="text-[10px] font-black text-stone-800 dark:text-stone-200 uppercase tracking-wider">
                        Cash Collected / Held By *
                      </p>
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => setActionCollectionSource('STAFF_HANDOVER')}
                          className={`text-left px-2.5 py-2 rounded-lg text-[11px] border transition cursor-pointer ${
                            actionCollectionSource === 'STAFF_HANDOVER'
                              ? 'bg-amber-700 text-white border-amber-800 font-black shadow-xs'
                              : 'bg-white dark:bg-[#0a160f] text-stone-700 dark:text-stone-300 border-[#cde0d3] dark:border-[#244733] font-semibold hover:bg-[#edf5ef]'
                          }`}
                        >
                          <div>With Staff ({actionMember?.assignedStaffName || actionMember?._groupObj?.staffName || 'Staff'})</div>
                          <div className={`text-[9px] font-medium ${actionCollectionSource === 'STAFF_HANDOVER' ? 'text-amber-100' : 'text-stone-500'}`}>
                            In staff handover tally
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => setActionCollectionSource('BRANCH_VAULT')}
                          className={`text-left px-2.5 py-2 rounded-lg text-[11px] border transition cursor-pointer ${
                            actionCollectionSource === 'BRANCH_VAULT'
                              ? 'bg-emerald-700 text-white border-emerald-800 font-black shadow-xs'
                              : 'bg-white dark:bg-[#0a160f] text-stone-700 dark:text-stone-300 border-[#cde0d3] dark:border-[#244733] font-semibold hover:bg-[#edf5ef]'
                          }`}
                        >
                          <div>Office Vault (Counter)</div>
                          <div className={`text-[9px] font-medium ${actionCollectionSource === 'BRANCH_VAULT' ? 'text-emerald-100' : 'text-stone-500'}`}>
                            Direct office safe receipt
                          </div>
                        </button>
                      </div>
                    </div>
                  )}
                  <input
                    type="text"
                    value={remarks}
                    onChange={(e) => setRemarks(e.target.value)}
                    placeholder="e.g. Paid in morning / will clear balance tomorrow"
                    className="w-full px-3 py-2 bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl font-medium text-stone-800 dark:text-stone-200 focus:outline-none focus:border-emerald-600"
                  />
                </div>

                {/* Final Installment Closure Savings Return Choice */}
                {(Number(actionMember.savingsAmount || 0) > 0 && parseFloat(actionAmount || '0') >= Number(actionMember.outstandingTotal || 0) - 0.01 && Number(actionMember.outstandingTotal || 0) > 0) && (
                  <div className="p-3 rounded-xl bg-amber-50/90 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 space-y-1.5">
                    <p className="text-[11px] font-black text-amber-950 dark:text-amber-300 uppercase tracking-wider">
                      Loan Closing — Savings Return (₹{Number(actionMember.savingsAmount || 0).toLocaleString('en-IN')})
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setActionReturnSavings(true)}
                        className={`px-2.5 py-2 rounded-lg text-[11px] font-bold border transition cursor-pointer ${
                          actionReturnSavings
                            ? 'bg-emerald-600 text-white border-emerald-700 shadow-xs'
                            : 'bg-white dark:bg-[#0d1d14] text-stone-700 dark:text-stone-300 border-[#cde0d3]'
                        }`}
                      >
                        Savings Returned
                      </button>
                      <button
                        type="button"
                        onClick={() => setActionReturnSavings(false)}
                        className={`px-2.5 py-2 rounded-lg text-[11px] font-bold border transition cursor-pointer ${
                          !actionReturnSavings
                            ? 'bg-amber-700 text-white border-amber-800 shadow-xs'
                            : 'bg-white dark:bg-[#0d1d14] text-stone-700 dark:text-stone-300 border-[#cde0d3]'
                        }`}
                      >
                        Savings Not Returned
                      </button>
                    </div>
                    {actionReturnSavings && paymentMethod === 'CASH' && !isCollectionStaff && (
                      <div className="pt-2 border-t border-amber-300/60 dark:border-amber-700/60 space-y-1">
                        <p className="text-[10px] font-black text-amber-950 dark:text-amber-200 uppercase tracking-wider">
                          Where was ₹{Number(actionMember.savingsAmount || 0).toLocaleString('en-IN')} cash paid from? *
                        </p>
                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={() => setActionSavingsSource('BRANCH_VAULT')}
                            className={`px-2 py-1.5 rounded-lg text-[10px] font-bold border transition cursor-pointer ${
                              actionSavingsSource === 'BRANCH_VAULT'
                                ? 'bg-emerald-700 text-white border-emerald-800 shadow-xs'
                                : 'bg-white dark:bg-[#0d1d14] text-stone-700 dark:text-stone-300 border-[#cde0d3]'
                            }`}
                          >
                            Branch Vault (Office)
                          </button>
                          <button
                            type="button"
                            onClick={() => setActionSavingsSource('STAFF_HANDOVER')}
                            className={`px-2 py-1.5 rounded-lg text-[10px] font-bold border transition cursor-pointer ${
                              actionSavingsSource === 'STAFF_HANDOVER'
                                ? 'bg-rose-700 text-white border-rose-800 shadow-xs'
                                : 'bg-white dark:bg-[#0d1d14] text-stone-700 dark:text-stone-300 border-[#cde0d3]'
                            }`}
                          >
                            Staff Cash ({actionMember.assignedStaffName || actionMember._groupObj?.staffName || 'Staff'})
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Action Buttons */}
                <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#cde0d3] dark:border-[#244733]">
                  <button
                    type="button"
                    onClick={() => setIsActionModalOpen(false)}
                    className="px-4 py-2 border border-[#cde0d3] dark:border-[#244733] rounded-xl font-bold text-stone-700 dark:text-stone-300 hover:bg-[#edf5ef] dark:hover:bg-[#173122] transition cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={recordMutation.isPending || isSubmittingAction}
                    className="px-4 py-2 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white rounded-xl font-bold shadow-md shadow-emerald-950/20 transition cursor-pointer disabled:opacity-50"
                  >
                    {recordMutation.isPending || isSubmittingAction ? 'Saving...' : 'Save Payment'}
                  </button>
                </div>
              </form>
            )}

            {/* TAB 2: Mark Advance Due Form */}
            {actionTab === 'ADVANCE' && (
              <form onSubmit={handleActionSubmit} className="space-y-4 text-xs">
                <div className="p-3 bg-amber-50 dark:bg-amber-950/40 rounded-xl border border-amber-200 dark:border-amber-800 text-[11px] text-amber-950 dark:text-amber-200 leading-relaxed">
                  <strong>Mark Advance Collection:</strong> Collect upcoming future installments in advance before their scheduled route date. Money is distributed strictly by waterfall (Principal ➔ Interest ➔ Savings) across future installments.
                </div>

                {/* Upcoming Installments List Preview */}
                {actionMember.upcomingInstallments && actionMember.upcomingInstallments.length > 0 && (() => {
                  const orderedUpcoming = getAdvanceOrderedInstallments(
                    actionMember,
                    selectedDate,
                    outboxByLoanId[actionMember.loanId]
                  );
                  const nextDueInst = orderedUpcoming[0];
                  const todayIst = getIstDateString();
                  const nextDueDateStr = nextDueInst?.dueDate
                    ? new Date(nextDueInst.dueDate).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' })
                    : 'Future';
                  const nextDueAmt = Number(nextDueInst?.balanceAmount ?? nextDueInst?.expectedAmount ?? 0);

                  return (
                    <div className="space-y-2">
                      <div className="p-2.5 rounded-xl bg-white dark:bg-[#0d1d14] border border-amber-300 dark:border-amber-800">
                        <span className="block text-[10px] font-bold uppercase text-amber-800 dark:text-amber-300">
                          Next Due Installment
                        </span>
                        <span className="text-sm font-black text-[#164b29] dark:text-amber-200 block">
                          {nextDueInst
                            ? `${actionUnits.singular} ${nextDueInst.installmentNumber} (${nextDueDateStr}) • ₹${nextDueAmt.toLocaleString('en-IN')}`
                            : '—'}
                        </span>
                      </div>

                      {(() => {
                        const nextDueNum = Number(nextDueInst?.installmentNumber || 0);
                        const earlierPendingInsts = orderedUpcoming.filter(
                          (inst: any) => Number(inst.installmentNumber || 0) < nextDueNum
                        );
                        const advanceFutureInsts = orderedUpcoming.filter(
                          (inst: any) => Number(inst.installmentNumber || 0) >= nextDueNum
                        );

                        return (
                          <>
                            {earlierPendingInsts.length > 0 && (
                              <div className="space-y-1">
                                <div className="flex items-center justify-between pt-0.5 px-1">
                                  <span className="text-[10px] font-bold uppercase tracking-wider text-rose-700 dark:text-rose-300">
                                    Pending / Current Due ({earlierPendingInsts.length} • Covered on Full Balance):
                                  </span>
                                  <span className="text-[10px] text-rose-600 dark:text-rose-400">
                                    Click row to pay ONLY that pending
                                  </span>
                                </div>
                                <div className="space-y-1 max-h-32 overflow-y-auto pr-1">
                                  {earlierPendingInsts.map((inst: any, idx: number) => {
                                    const dueStr = inst.dueDate
                                      ? new Date(inst.dueDate).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' })
                                      : 'Future';
                                    const instBal = Number(inst.balanceAmount ?? inst.expectedAmount ?? 0);
                                    const isPastDue = Boolean(inst.dueDate && getIstDateString(inst.dueDate) < todayIst);
                                    const isDueToday = Boolean(inst.dueDate && getIstDateString(inst.dueDate) === todayIst);
                                    const isPartial = Number(inst.expectedAmount || 0) > instBal && instBal > 0;
                                    return (
                                      <button
                                        key={inst._id || `pending-${idx}`}
                                        type="button"
                                        onClick={() => {
                                          setActionTab('COLLECT');
                                          setActionTargetInstId(inst._id ? String(inst._id) : null);
                                          setActionTargetLabel(`${actionUnits.singular} ${inst.installmentNumber} (${isPastDue ? 'Pending Only' : isDueToday ? 'Due Today' : 'Pending'})`);
                                          setActionAmount(String(instBal));
                                        }}
                                        className="w-full text-left flex items-center justify-between p-2 rounded-lg text-xs border transition cursor-pointer bg-rose-50/60 dark:bg-rose-950/20 border-rose-200 dark:border-rose-900/60 hover:bg-rose-100/70 dark:hover:bg-rose-950/40"
                                      >
                                        <span className="font-bold text-stone-900 dark:text-stone-100 flex items-center gap-1.5 flex-wrap">
                                          <Coins className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                                          <span>{actionUnits.singular} {inst.installmentNumber}</span>
                                          <span className="text-[10px] text-stone-500 font-normal">({dueStr})</span>
                                          {isPastDue && (
                                            <span className="px-1.5 py-0.2 rounded text-[9px] font-black bg-rose-100 text-rose-800 border border-rose-300">
                                              Past Due
                                            </span>
                                          )}
                                          {isDueToday && (
                                            <span className="px-1.5 py-0.2 rounded text-[9px] font-black bg-amber-100 text-amber-900 border border-amber-300">
                                              Due Today
                                            </span>
                                          )}
                                          {isPartial && (
                                            <span className="px-1.5 py-0.2 rounded text-[9px] font-bold bg-sky-100 text-sky-800 border border-sky-300">
                                              Partial Bal
                                            </span>
                                          )}
                                        </span>
                                        <span className="font-black text-rose-800 dark:text-rose-200 shrink-0">
                                          ₹{instBal.toLocaleString('en-IN')}
                                        </span>
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>
                            )}

                            <div className="flex items-center justify-between pt-1">
                              <label className="block font-bold text-stone-700 dark:text-stone-300 text-[11px]">
                                All Remaining Installments ({earlierPendingInsts.length > 0 ? `${advanceFutureInsts.length} Advance / ${orderedUpcoming.length} Total` : orderedUpcoming.length}):
                              </label>
                              <span className="text-[10px] text-stone-500 dark:text-stone-400">
                                Click any row to pay up to it
                              </span>
                            </div>
                            <div className="space-y-1 max-h-52 overflow-y-auto pr-1">
                              {advanceFutureInsts.map((inst: any, idx: number) => {
                                const dueStr = inst.dueDate
                                  ? new Date(inst.dueDate).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' })
                                  : 'Future';
                                const instBal = Number(inst.balanceAmount ?? inst.expectedAmount ?? 0);
                                const isNextDue = idx === 0;
                                const isPastDue = Boolean(inst.dueDate && getIstDateString(inst.dueDate) < todayIst);
                                const isDueToday = Boolean(inst.dueDate && getIstDateString(inst.dueDate) === todayIst);
                                const isPartial = Number(inst.expectedAmount || 0) > instBal && instBal > 0;
                                const cumAmt = advanceFutureInsts
                                  .slice(0, idx + 1)
                                  .reduce((s: number, x: any) => s + Number(x.balanceAmount ?? x.expectedAmount ?? 0), 0);
                                return (
                                  <button
                                    key={inst._id || idx}
                                    type="button"
                                    onClick={() => setActionAmount(String(cumAmt))}
                                    className={`w-full text-left flex items-center justify-between p-2 rounded-lg text-xs border transition cursor-pointer ${
                                      isNextDue
                                        ? 'bg-amber-50/90 dark:bg-amber-950/40 border-amber-400 dark:border-amber-700'
                                        : 'bg-white dark:bg-[#0d1d14] border-[#cde0d3] dark:border-[#244733] hover:bg-[#edf5ef] dark:hover:bg-[#173122]'
                                    }`}
                                  >
                                    <span className="font-bold text-stone-900 dark:text-stone-100 flex items-center gap-1.5 flex-wrap">
                                      <FastForward className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                                      <span>{actionUnits.singular} {inst.installmentNumber}</span>
                                      <span className="text-[10px] text-stone-500 font-normal">({dueStr})</span>
                                      {isNextDue && (
                                        <span className="px-1.5 py-0.2 rounded text-[9px] font-black bg-amber-200 text-amber-950 border border-amber-400">
                                          Next Due
                                        </span>
                                      )}
                                      {isPastDue && (
                                        <span className="px-1.5 py-0.2 rounded text-[9px] font-black bg-rose-100 text-rose-800 border border-rose-300">
                                          Past Due
                                        </span>
                                      )}
                                      {isDueToday && (
                                        <span className="px-1.5 py-0.2 rounded text-[9px] font-black bg-amber-100 text-amber-900 border border-amber-300">
                                          Due Today
                                        </span>
                                      )}
                                      {isPartial && (
                                        <span className="px-1.5 py-0.2 rounded text-[9px] font-bold bg-sky-100 text-sky-800 border border-sky-300">
                                          Partial Bal
                                        </span>
                                      )}
                                    </span>
                                    <span className="font-black text-[#164b29] dark:text-amber-200 shrink-0">
                                      ₹{instBal.toLocaleString('en-IN')}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          </>
                        );
                      })()}
                    </div>
                  );
                })()}

                {/* Amount Input */}
                <div>
                  <label className="block font-bold text-stone-800 dark:text-stone-200 mb-1">
                    Advance Amount Received (₹) *
                  </label>
                  <input
                    type="number"
                    required
                    min="1"
                    step="1"
                    value={actionAmount}
                    onChange={(e) => setActionAmount(e.target.value)}
                    placeholder="Enter advance amount..."
                    className="w-full px-3 py-2.5 bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-lg font-black text-stone-900 dark:text-amber-200 focus:outline-none focus:border-emerald-600 shadow-xs"
                  />

                  {/* Quick Advance Week Presets */}
                  {actionMember.upcomingInstallments && actionMember.upcomingInstallments.length > 0 && (() => {
                    const orderedUpcoming = getAdvanceOrderedInstallments(
                      actionMember,
                      selectedDate,
                      outboxByLoanId[actionMember.loanId]
                    );
                    const allSum = orderedUpcoming.reduce(
                      (s: number, i: any) => s + Number(i.balanceAmount ?? i.expectedAmount ?? 0),
                      0
                    );
                    return (
                      <div className="flex items-center gap-1.5 mt-2 flex-wrap">
                        {[1, 2, 3].map((numWks) => {
                          if (orderedUpcoming.length < numWks) return null;
                          const sumWks = orderedUpcoming
                            .slice(0, numWks)
                            .reduce((s: number, i: any) => s + Number(i.balanceAmount ?? i.expectedAmount ?? 0), 0);
                          if (sumWks <= 0) return null;
                          return (
                            <button
                              key={numWks}
                              type="button"
                              onClick={() => setActionAmount(String(sumWks))}
                              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer ${
                                String(actionAmount) === String(sumWks)
                                  ? 'bg-[#1f6337] dark:bg-emerald-600/35 text-white dark:!text-[#ecc26a] border-emerald-700 dark:border-[#ecc26a]/40'
                                  : 'bg-white dark:bg-[#0d1d14] border-[#cde0d3] dark:border-[#244733] text-stone-700 dark:text-stone-300 hover:bg-[#edf5ef] dark:hover:bg-[#173122]'
                              }`}
                            >
                              +{numWks} {numWks === 1 ? actionUnits.singular : actionUnits.plural} Advance (₹{sumWks.toLocaleString('en-IN')})
                            </button>
                          );
                        })}
                        {orderedUpcoming.length > 3 && allSum > 0 && (
                          <button
                            type="button"
                            onClick={() => setActionAmount(String(allSum))}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer ${
                              String(actionAmount) === String(allSum)
                                ? 'bg-[#1f6337] dark:bg-emerald-600/35 text-white dark:!text-[#ecc26a] border-emerald-700 dark:border-[#ecc26a]/40'
                                : 'bg-rose-50 dark:bg-rose-950/30 border-rose-300 dark:border-rose-800 text-rose-800 dark:text-rose-200 hover:bg-rose-100'
                            }`}
                          >
                            Full Balance (₹{allSum.toLocaleString('en-IN')})
                          </button>
                        )}
                      </div>
                    );
                  })()}

                  {/* Live Waterfall Advance Breakdown */}
                  {liveWaterfallBreakdown && (
                    <div className="mt-3 p-3 bg-[#edf5ef] dark:bg-[#173122] rounded-xl border border-[#dcebe0] dark:border-[#244733] space-y-2">
                      <div className="flex items-center justify-between text-[11px] font-bold text-[#164b29] dark:text-amber-200 border-b border-[#dcebe0] dark:border-[#244733] pb-1.5">
                        <span className="flex items-center gap-1">
                          <SlidersHorizontal className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                          Advance Realization Breakdown
                        </span>
                        <span className="text-[10px] text-stone-500 dark:text-stone-400 font-medium">Waterfall Priority</span>
                      </div>
                      
                      <div className="grid grid-cols-3 gap-2 text-center">
                        <div className="p-1.5 bg-white dark:bg-[#112419] rounded-lg border border-[#cde0d3] dark:border-[#244733]">
                          <span className="text-[10px] text-stone-500 dark:text-stone-400 block font-medium">Principal</span>
                          <span className="font-bold text-stone-900 dark:text-stone-100 text-xs">
                            ₹{liveWaterfallBreakdown.totalP.toLocaleString('en-IN')}
                          </span>
                        </div>
                        <div className="p-1.5 bg-white dark:bg-[#112419] rounded-lg border border-[#cde0d3] dark:border-[#244733]">
                          <span className="text-[10px] text-stone-500 dark:text-stone-400 block font-medium">Interest</span>
                          <span className="font-bold text-amber-900 dark:text-amber-300 text-xs">
                            ₹{liveWaterfallBreakdown.totalI.toLocaleString('en-IN')}
                          </span>
                        </div>
                        <div className="p-1.5 bg-white dark:bg-[#112419] rounded-lg border border-[#cde0d3] dark:border-[#244733]">
                          <span className="text-[10px] text-stone-500 dark:text-stone-400 block font-medium">Savings</span>
                          <span className="font-bold text-emerald-800 dark:text-emerald-300 text-xs">
                            ₹{liveWaterfallBreakdown.totalS.toLocaleString('en-IN')}
                          </span>
                        </div>
                      </div>

                      {/* Advance Weeks Covered Indicator */}
                      {liveWaterfallBreakdown.weeksSummary && liveWaterfallBreakdown.weeksSummary.length > 0 && (
                        <div className="text-[11px] pt-1 space-y-1">
                          <span className="text-stone-600 dark:text-stone-400 font-medium block">
                            Installments Covered by this Advance:
                          </span>
                          <div className="flex flex-wrap gap-1">
                            {liveWaterfallBreakdown.weeksSummary.map((w: any, idx: number) => (
                              <span
                                key={idx}
                                className={`px-2 py-0.5 rounded-md font-bold text-[10px] ${
                                  w.isFull
                                    ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800'
                                    : 'bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border border-amber-300 dark:border-amber-800'
                                }`}
                              >
                                {actionUnits.singular} {w.week}: ₹{w.amount} ({w.isFull ? 'Full Paid ✓' : 'Partial'})
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Collection Entry Date */}
                <div>
                  <label className="block font-bold text-stone-800 dark:text-stone-200 mb-1 flex items-center justify-between">
                    <span>Payment Date *</span>
                    <span className="text-[10px] text-stone-500 dark:text-stone-400 font-medium">Physical cash realization date</span>
                  </label>
                  <DateInputWithArrows
                    required
                    value={modalCollectionDate}
                    onChange={setModalCollectionDate}
                    className="w-full"
                  />
                </div>

                {/* Payment Method */}
                <div>
                  <label className="block font-bold text-stone-800 dark:text-stone-200 mb-1">
                    Payment Method
                    {isOffline && (
                      <span className="ml-2 text-[10px] font-black text-amber-700 dark:text-amber-400">
                        (Offline: CASH Only)
                      </span>
                    )}
                  </label>
                  <select
                    value={isOffline ? 'CASH' : paymentMethod}
                    disabled={isOffline}
                    onChange={(e) => setPaymentMethod(e.target.value as any)}
                    className="w-full px-3 py-2 bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl font-bold text-stone-800 dark:text-stone-200 focus:outline-none focus:border-emerald-600 disabled:opacity-75"
                  >
                    <option value="CASH">CASH (Field / Hand Collection)</option>
                    {!isOffline && <option value="BANK_TRANSFER">CA (Current Account)</option>}
                  </select>
                  {!isOffline && paymentMethod === 'BANK_TRANSFER' && (() => {
                    const branchCas = getBranchCurrentAccounts(actionMember?._groupObj?.branchId);
                    return (
                      <div className="mt-2 space-y-2">
                        {branchCas.length > 0 && (
                          <select
                            value={selectedCurrentAccountKey || (branchCas[0]._id || branchCas[0].accountNumber)}
                            onChange={(e) => setSelectedCurrentAccountKey(e.target.value)}
                            className="w-full px-3 py-2 bg-sky-50/70 dark:bg-[#0d1d14] border border-sky-300 dark:border-sky-800 rounded-xl font-bold text-xs text-sky-950 dark:text-sky-200 focus:outline-none"
                          >
                            {branchCas.map((ca: any, idx: number) => {
                              const keyVal = ca._id || ca.accountNumber;
                              return (
                                <option key={keyVal || idx} value={keyVal}>
                                  {`${ca.label || `CA #${idx + 1}`} — ****${String(ca.accountNumber).slice(-4)} (${ca.accountNumber})`}
                                </option>
                              );
                            })}
                          </select>
                        )}
                      </div>
                    );
                  })()}
                  {!isCollectionStaff && (isOffline || paymentMethod === 'CASH') && (
                    <div className="mt-2 p-2.5 rounded-xl bg-[#f4faf6] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] space-y-1.5">
                      <p className="text-[10px] font-black text-stone-800 dark:text-stone-200 uppercase tracking-wider">
                        Cash Collected / Held By *
                      </p>
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => setActionCollectionSource('STAFF_HANDOVER')}
                          className={`text-left px-2.5 py-2 rounded-lg text-[11px] border transition cursor-pointer ${
                            actionCollectionSource === 'STAFF_HANDOVER'
                              ? 'bg-amber-700 text-white border-amber-800 font-black shadow-xs'
                              : 'bg-white dark:bg-[#0a160f] text-stone-700 dark:text-stone-300 border-[#cde0d3] dark:border-[#244733] font-semibold hover:bg-[#edf5ef]'
                          }`}
                        >
                          <div>With Staff ({actionMember?.assignedStaffName || actionMember?._groupObj?.staffName || 'Staff'})</div>
                          <div className={`text-[9px] font-medium ${actionCollectionSource === 'STAFF_HANDOVER' ? 'text-amber-100' : 'text-stone-500'}`}>
                            In staff handover tally
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => setActionCollectionSource('BRANCH_VAULT')}
                          className={`text-left px-2.5 py-2 rounded-lg text-[11px] border transition cursor-pointer ${
                            actionCollectionSource === 'BRANCH_VAULT'
                              ? 'bg-emerald-700 text-white border-emerald-800 font-black shadow-xs'
                              : 'bg-white dark:bg-[#0a160f] text-stone-700 dark:text-stone-300 border-[#cde0d3] dark:border-[#244733] font-semibold hover:bg-[#edf5ef]'
                          }`}
                        >
                          <div>Office Vault (Counter)</div>
                          <div className={`text-[9px] font-medium ${actionCollectionSource === 'BRANCH_VAULT' ? 'text-emerald-100' : 'text-stone-500'}`}>
                            Direct office safe receipt
                          </div>
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Optional Notes */}
                <div>
                  <label className="block font-bold text-stone-800 dark:text-stone-200 mb-1">Advance Notes (Optional)</label>
                  <input
                    type="text"
                    value={remarks}
                    onChange={(e) => setRemarks(e.target.value)}
                    placeholder={`e.g. Customer traveling next ${actionUnits.lowerSingular} / paid in advance`}
                    className="w-full px-3 py-2 bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl font-medium text-stone-800 dark:text-stone-200 focus:outline-none focus:border-emerald-600"
                  />
                </div>

                {/* Final Balance Advance Closure Savings Return Choice */}
                {(Number(actionMember.savingsAmount || 0) > 0 && parseFloat(actionAmount || '0') >= Number(actionMember.outstandingTotal || 0) - 0.01 && Number(actionMember.outstandingTotal || 0) > 0) && (
                  <div className="p-3 rounded-xl bg-amber-50/90 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 space-y-1.5">
                    <p className="text-[11px] font-black text-amber-950 dark:text-amber-300 uppercase tracking-wider">
                      Full Closure — Savings Return (₹{Number(actionMember.savingsAmount || 0).toLocaleString('en-IN')})
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setActionReturnSavings(true)}
                        className={`px-2.5 py-2 rounded-lg text-[11px] font-bold border transition cursor-pointer ${
                          actionReturnSavings
                            ? 'bg-emerald-600 text-white border-emerald-700 shadow-xs'
                            : 'bg-white dark:bg-[#0d1d14] text-stone-700 dark:text-stone-300 border-[#cde0d3]'
                        }`}
                      >
                        Savings Returned
                      </button>
                      <button
                        type="button"
                        onClick={() => setActionReturnSavings(false)}
                        className={`px-2.5 py-2 rounded-lg text-[11px] font-bold border transition cursor-pointer ${
                          !actionReturnSavings
                            ? 'bg-amber-700 text-white border-amber-800 shadow-xs'
                            : 'bg-white dark:bg-[#0d1d14] text-stone-700 dark:text-stone-300 border-[#cde0d3]'
                        }`}
                      >
                        Savings Not Returned
                      </button>
                    </div>
                    {actionReturnSavings && paymentMethod === 'CASH' && !isCollectionStaff && (
                      <div className="pt-2 border-t border-amber-300/60 dark:border-amber-700/60 space-y-1">
                        <p className="text-[10px] font-black text-amber-950 dark:text-amber-200 uppercase tracking-wider">
                          Where was ₹{Number(actionMember.savingsAmount || 0).toLocaleString('en-IN')} cash paid from? *
                        </p>
                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={() => setActionSavingsSource('BRANCH_VAULT')}
                            className={`px-2 py-1.5 rounded-lg text-[10px] font-bold border transition cursor-pointer ${
                              actionSavingsSource === 'BRANCH_VAULT'
                                ? 'bg-emerald-700 text-white border-emerald-800 shadow-xs'
                                : 'bg-white dark:bg-[#0d1d14] text-stone-700 dark:text-stone-300 border-[#cde0d3]'
                            }`}
                          >
                            Branch Vault (Office)
                          </button>
                          <button
                            type="button"
                            onClick={() => setActionSavingsSource('STAFF_HANDOVER')}
                            className={`px-2 py-1.5 rounded-lg text-[10px] font-bold border transition cursor-pointer ${
                              actionSavingsSource === 'STAFF_HANDOVER'
                                ? 'bg-rose-700 text-white border-rose-800 shadow-xs'
                                : 'bg-white dark:bg-[#0d1d14] text-stone-700 dark:text-stone-300 border-[#cde0d3]'
                            }`}
                          >
                            Staff Cash ({actionMember.assignedStaffName || actionMember._groupObj?.staffName || 'Staff'})
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Action Buttons */}
                <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#cde0d3] dark:border-[#244733]">
                  <button
                    type="button"
                    onClick={() => setIsActionModalOpen(false)}
                    className="px-4 py-2 border border-[#cde0d3] dark:border-[#244733] rounded-xl font-bold text-stone-700 dark:text-stone-300 hover:bg-[#edf5ef] dark:hover:bg-[#173122] transition cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={recordMutation.isPending || isSubmittingAction}
                    className="px-4 py-2 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white rounded-xl font-bold shadow-md shadow-emerald-950/20 transition cursor-pointer disabled:opacity-50"
                  >
                    {recordMutation.isPending || isSubmittingAction ? 'Recording Advance...' : 'Record Advance Collection'}
                  </button>
                </div>
              </form>
            )}

            {/* TAB 3: Request Reverse / Delete Collection Entry */}
            {actionTab === 'REVERSE' && actionMember.lastPaymentId && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!reversalReason.trim() || actionMember.reversalPending) return;
                  const amt = Number(actionMember.lastPaymentAmount || actionMember.todayPaid || 0);
                  const ok = await uiConfirm({
                    title: 'Submit Reversal Deletion Request?',
                    subtitle: `${actionMember.customer?.name || 'Customer'} • ${actionMember.lastReceiptNumber || 'Receipt'}`,
                    message: `Are you sure you want to request deletion/reversal for receipt ${actionMember.lastReceiptNumber || ''} (₹${amt.toLocaleString('en-IN')})?`,
                    details: `Reason: ${reversalReason.trim()}`,
                    tone: 'danger',
                    confirmLabel: 'Yes, Request Reversal'
                  });
                  if (!ok) return;
                  requestReversalMutation.mutate({
                    paymentId: String(actionMember.lastPaymentId),
                    reason: reversalReason.trim()
                  });
                }}
                className="space-y-4 text-xs"
              >
                <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 space-y-1.5">
                  <div className="flex justify-between">
                    <span className="text-stone-600 dark:text-stone-400">Receipt #:</span>
                    <span className="font-mono font-black text-rose-800 dark:text-rose-300">
                      {actionMember.lastReceiptNumber || 'Receipt'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-stone-600 dark:text-stone-400">Amount Recorded:</span>
                    <span className="font-black text-rose-800 dark:text-rose-300">
                      ₹{Number(actionMember.lastPaymentAmount || actionMember.todayPaid || 0).toLocaleString('en-IN')}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-stone-600 dark:text-stone-400">Method / Date:</span>
                    <span className="font-bold text-stone-800 dark:text-stone-200">
                      {actionMember.lastPaymentMethod || 'CASH'} •{' '}
                      {actionMember.lastPaymentDate ? formatCollectedDateTime(actionMember.lastPaymentDate, actionMember.lastPaymentCreatedAt) : '-'}
                    </span>
                  </div>
                </div>

                {actionMember.reversalPending ? (
                  <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-300 font-bold flex items-center gap-2">
                    <Clock className="w-4 h-4 shrink-0" />
                    <span>A deletion request for this collection is already pending Branch Manager / Admin approval.</span>
                  </div>
                ) : (
                  <>
                    <p className="text-[11px] text-stone-600 dark:text-stone-400 leading-relaxed">
                      Once approved by Branch Manager, Branch Admin, or Main Admin, the receipt and ledger entry will be{' '}
                      <strong>permanently deleted</strong> (no reversal entry added), the installment restored as unpaid, and saved in{' '}
                      <strong>Audit Logs</strong>.
                    </p>
                    <div>
                      <label className="block font-bold text-stone-800 dark:text-stone-200 mb-1">
                        Reason for Deleting Marked Entry *
                      </label>
                      <textarea
                        rows={3}
                        required
                        value={reversalReason}
                        onChange={(e) => setReversalReason(e.target.value)}
                        placeholder="e.g. Wrong customer marked paid / incorrect amount entered"
                        className="w-full px-3 py-2 bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl font-medium text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-600"
                      />
                    </div>
                  </>
                )}

                <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#cde0d3] dark:border-[#244733]">
                  <button
                    type="button"
                    onClick={() => setIsActionModalOpen(false)}
                    className="px-4 py-2 border border-[#cde0d3] dark:border-[#244733] rounded-xl font-bold text-stone-700 dark:text-stone-300 hover:bg-[#edf5ef] dark:hover:bg-[#173122] transition cursor-pointer"
                  >
                    Cancel
                  </button>
                  {!actionMember.reversalPending && (
                    <button
                      type="submit"
                      disabled={requestReversalMutation.isPending || !reversalReason.trim()}
                      className="px-4 py-2 bg-rose-700 hover:bg-rose-600 text-white rounded-xl font-black shadow-sm transition cursor-pointer disabled:opacity-50"
                    >
                      {requestReversalMutation.isPending ? 'Submitting...' : 'Submit Reverse Request'}
                    </button>
                  )}
                </div>
              </form>
            )}

          </div>
        </div>
      )}

      {/* Collection Deletion / Reversal Request Toast */}
      {reversalFeedbackMsg && (
        <div className="fixed bottom-4 right-4 z-50 max-w-sm bg-emerald-800 text-white px-4 py-3 rounded-2xl shadow-2xl text-xs font-bold flex items-center gap-2 border border-emerald-500">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{reversalFeedbackMsg}</span>
        </div>
      )}

      {/* Cash vs CA Payment Method Prompt Modal (1-Click Mark Paid / Mark Full Paid) */}
      {payModePrompt && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-stone-950/75 p-4">
          <div className="bg-[#ffffff] dark:bg-[#0d1d14] rounded-2xl max-w-sm w-full p-5 space-y-4 shadow-2xl border border-emerald-900/40 dark:border-[#244733]">
            <div className="flex items-start justify-between gap-2 border-b border-[#cde0d3] dark:border-[#244733] pb-3">
              <div>
                <h3 className="text-sm font-black text-stone-900 dark:text-white">{payModePrompt.title}</h3>
                {payModePrompt.subtitle && (
                  <p className="text-[11px] font-medium text-stone-500 dark:text-stone-400 mt-0.5">{payModePrompt.subtitle}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setPayModePrompt(null)}
                className="p-1 text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {Array.isArray(payModePrompt.installmentChoices) && payModePrompt.installmentChoices.length > 0 && (
              <div className="p-3 rounded-xl bg-amber-50/90 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800/60 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-black uppercase tracking-wider text-amber-950 dark:text-amber-200">
                    Previous Pending Found — Choose Installment *
                  </span>
                </div>
                <div className="space-y-1.5 max-h-56 overflow-y-auto pr-0.5">
                  {payModePrompt.installmentChoices.map((ch) => {
                    const isSelected = payModePrompt.selectedChoiceKey === ch.key;
                    const toneCls =
                      ch.badgeTone === 'rose'
                        ? 'bg-rose-100 text-rose-800 dark:bg-rose-900/50 dark:text-rose-200'
                        : ch.badgeTone === 'orange'
                          ? 'bg-orange-100 text-orange-800 dark:bg-orange-900/50 dark:text-orange-200'
                          : ch.badgeTone === 'sky'
                            ? 'bg-sky-100 text-sky-800 dark:bg-sky-900/50 dark:text-sky-200'
                            : 'bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200';
                    return (
                      <button
                        key={ch.key}
                        type="button"
                        disabled={Boolean(ch.disabledOffline)}
                        onClick={() => {
                          setPayModePrompt((prev) => {
                            if (!prev) return prev;
                            const outAmt = Number(prev.member?.outstandingTotal || 0);
                            const savAmt = Number(prev.member?.savingsAmount || 0);
                            const nextClosing = savAmt > 0 && outAmt > 0 && ch.balanceAmount >= outAmt - 0.01 ? savAmt : 0;
                            return {
                              ...prev,
                              selectedChoiceKey: ch.key,
                              amount: ch.balanceAmount,
                              closingSavings: nextClosing
                            };
                          });
                        }}
                        className={`w-full text-left p-2.5 rounded-xl border transition cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                          isSelected
                            ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-600 ring-1 ring-emerald-500 shadow-xs'
                            : 'bg-white dark:bg-[#0d1d14] border-[#cde0d3] dark:border-[#244733] hover:border-emerald-500'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-[11px] font-black text-stone-900 dark:text-white leading-tight">
                              {ch.title}
                            </p>
                            <p className="text-[10px] font-semibold text-stone-600 dark:text-stone-300 mt-0.5">
                              Date: {formatChoiceDueDate(ch.dueDate)}
                              {ch.paidAmount > 0 && (
                                <span className="ml-1.5 text-orange-700 dark:text-orange-300 font-bold">
                                  • Partial Paid: ₹{ch.paidAmount.toLocaleString('en-IN')} / ₹{ch.expectedAmount.toLocaleString('en-IN')}
                                </span>
                              )}
                            </p>
                          </div>
                          <div className="text-right shrink-0">
                            <span className="text-xs font-black font-mono text-stone-900 dark:text-white block">
                              ₹{ch.balanceAmount.toLocaleString('en-IN')}
                            </span>
                            <span className={`inline-block mt-0.5 px-1.5 py-0.5 rounded text-[9px] font-black uppercase ${toneCls}`}>
                              {ch.disabledOffline ? 'QUEUED OFFLINE' : ch.badgeText}
                            </span>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="p-3 rounded-xl bg-[#edf5ef]/70 dark:bg-[#112419] border border-[#cde0d3] dark:border-[#244733] text-center">
              <span className="text-[10px] font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400 block">
                Collection Amount
              </span>
              <span className="text-2xl font-black font-mono text-emerald-700 dark:text-emerald-400">
                ₹{Number(payModePrompt.amount || 0).toLocaleString('en-IN')}
              </span>
            </div>

            {(payModePrompt.closingSavings || 0) > 0 && (
              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 space-y-1.5">
                <p className="text-[11px] font-black text-amber-950 dark:text-amber-300 uppercase tracking-wider">
                  Final Installment Closure — Return Savings (₹{Number(payModePrompt.closingSavings || 0).toLocaleString('en-IN')})?
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setPayModePrompt(p => p ? { ...p, returnSavings: true } : p)}
                    className={`px-2.5 py-2 rounded-lg text-[11px] font-bold border transition cursor-pointer ${
                      payModePrompt.returnSavings !== false
                        ? 'bg-emerald-600 text-white border-emerald-700 shadow-xs'
                        : 'bg-white dark:bg-[#0d1d14] text-stone-700 dark:text-stone-300 border-[#cde0d3]'
                    }`}
                  >
                    Savings Returned
                  </button>
                  <button
                    type="button"
                    onClick={() => setPayModePrompt(p => p ? { ...p, returnSavings: false } : p)}
                    className={`px-2.5 py-2 rounded-lg text-[11px] font-bold border transition cursor-pointer ${
                      payModePrompt.returnSavings === false
                        ? 'bg-amber-700 text-white border-amber-800 shadow-xs'
                        : 'bg-white dark:bg-[#0d1d14] text-stone-700 dark:text-stone-300 border-[#cde0d3]'
                    }`}
                  >
                    Savings Not Returned
                  </button>
                </div>
                {payModePrompt.returnSavings !== false && !isCollectionStaff && (
                  <div className="pt-2 border-t border-amber-300/60 dark:border-amber-700/60 space-y-1">
                    <p className="text-[10px] font-black text-amber-950 dark:text-amber-200 uppercase tracking-wider">
                      If paying by CASH, where is ₹{Number(payModePrompt.closingSavings || 0).toLocaleString('en-IN')} deducted? *
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setPayModePrompt(p => p ? { ...p, savingsReturnSource: 'BRANCH_VAULT' } : p)}
                        className={`px-2 py-1.5 rounded-lg text-[10px] font-bold border transition cursor-pointer ${
                          payModePrompt.savingsReturnSource === 'BRANCH_VAULT'
                            ? 'bg-emerald-700 text-white border-emerald-800 shadow-xs'
                            : 'bg-white dark:bg-[#0d1d14] text-stone-700 dark:text-stone-300 border-[#cde0d3]'
                        }`}
                      >
                        Branch Vault (Office)
                      </button>
                      <button
                        type="button"
                        onClick={() => setPayModePrompt(p => p ? { ...p, savingsReturnSource: 'STAFF_HANDOVER' } : p)}
                        className={`px-2 py-1.5 rounded-lg text-[10px] font-bold border transition cursor-pointer ${
                          payModePrompt.savingsReturnSource === 'STAFF_HANDOVER'
                            ? 'bg-rose-700 text-white border-rose-800 shadow-xs'
                            : 'bg-white dark:bg-[#0d1d14] text-stone-700 dark:text-stone-300 border-[#cde0d3]'
                        }`}
                      >
                        Staff Cash ({payModePrompt.assignedStaffLabel || 'Staff'})
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {!isCollectionStaff && (
              <div className="p-3 rounded-xl bg-[#f4faf6] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] space-y-1.5">
                <p className="text-[10px] font-black text-stone-800 dark:text-stone-200 uppercase tracking-wider">
                  Cash Collected / Held By (If CASH) *
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setPayModePrompt(p => p ? { ...p, collectionSource: 'STAFF_HANDOVER' } : p)}
                    className={`px-2 py-1.5 rounded-lg text-[10px] font-bold border transition cursor-pointer ${
                      payModePrompt.collectionSource === 'STAFF_HANDOVER'
                        ? 'bg-amber-700 text-white border-amber-800 shadow-xs'
                        : 'bg-white dark:bg-[#0a160f] text-stone-700 dark:text-stone-300 border-[#cde0d3]'
                    }`}
                  >
                    With Staff ({payModePrompt.assignedStaffLabel || 'Staff'})
                  </button>
                  <button
                    type="button"
                    onClick={() => setPayModePrompt(p => p ? { ...p, collectionSource: 'BRANCH_VAULT' } : p)}
                    className={`px-2 py-1.5 rounded-lg text-[10px] font-bold border transition cursor-pointer ${
                      payModePrompt.collectionSource === 'BRANCH_VAULT'
                        ? 'bg-emerald-700 text-white border-emerald-800 shadow-xs'
                        : 'bg-white dark:bg-[#0a160f] text-stone-700 dark:text-stone-300 border-[#cde0d3]'
                    }`}
                  >
                    Office Vault (Counter)
                  </button>
                </div>
              </div>
            )}

            <div className="space-y-2">
              <p className="text-[11px] font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400">
                Select Payment Mode
              </p>
              {(() => {
                const cas = getBranchCurrentAccounts(payModePrompt.branchId);
                const retSav = payModePrompt.returnSavings !== false;
                const needsInstallmentPick =
                  Array.isArray(payModePrompt.installmentChoices) &&
                  payModePrompt.installmentChoices.length > 0 &&
                  !payModePrompt.selectedChoiceKey;
                const selectedChoice = Array.isArray(payModePrompt.installmentChoices) && payModePrompt.selectedChoiceKey
                  ? payModePrompt.installmentChoices.find((c) => c.key === payModePrompt.selectedChoiceKey)
                  : undefined;
                return (
                  <div className="grid grid-cols-1 gap-2">
                    {needsInstallmentPick && (
                      <p className="text-[10px] font-bold text-amber-800 dark:text-amber-300 text-center bg-amber-50 dark:bg-amber-950/30 py-1.5 px-2 rounded-lg border border-amber-200 dark:border-amber-800">
                        Select Previous Pending or This Week above to continue.
                      </p>
                    )}
                    <button
                      type="button"
                      disabled={needsInstallmentPick || recordMutation.isPending || Boolean(payingGroupId)}
                      onClick={() => {
                        if (needsInstallmentPick) {
                          uiAlert('Please select Previous Pending or This Week first.');
                          return;
                        }
                        if (!isCollectionStaff && !payModePrompt.collectionSource) {
                          uiAlert('Please select whether this CASH collection is held with Assigned Staff or at Office Vault before clicking CASH.');
                          return;
                        }
                        if ((payModePrompt.closingSavings || 0) > 0 && retSav && !isCollectionStaff && !payModePrompt.savingsReturnSource) {
                          uiAlert(`Please select whether the ₹${Number(payModePrompt.closingSavings || 0).toLocaleString('en-IN')} savings cash return is from Branch Vault or Staff Handover before clicking CASH.`);
                          return;
                        }
                        const promptData = payModePrompt;
                        setPayModePrompt(null);
                        if (promptData.type === 'MEMBER' && promptData.member) {
                          executeQuickMarkPaid(promptData.member, promptData.groupObj, 'CASH', undefined, retSav, promptData.savingsReturnSource, promptData.collectionSource, selectedChoice);
                        } else if (promptData.type === 'GROUP' && promptData.groupItem) {
                          void executeMarkWholeGroupPaid(promptData.groupItem, 'CASH', undefined, retSav, promptData.savingsReturnSource, promptData.collectionSource);
                        }
                      }}
                      className="px-3 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-black text-xs shadow-md transition cursor-pointer flex items-center justify-center gap-2"
                    >
                      <Coins className="w-4 h-4" />
                      <span>
                        {recordMutation.isPending || payingGroupId
                          ? 'Updating...'
                          : payModePrompt.isOfflinePrompt
                            ? 'CASH (Queue Offline)'
                            : 'CASH (Hand Collection)'}
                      </span>
                    </button>
                    {!payModePrompt.isOfflinePrompt && (cas.length > 0 ? (
                      cas.map((ca: any, idx: number) => (
                        <button
                          key={ca._id || idx}
                          type="button"
                          disabled={needsInstallmentPick || recordMutation.isPending || Boolean(payingGroupId)}
                          onClick={() => {
                            if (needsInstallmentPick) {
                              uiAlert('Please select Previous Pending or This Week first.');
                              return;
                            }
                            const promptData = payModePrompt;
                            setPayModePrompt(null);
                            if (promptData.type === 'MEMBER' && promptData.member) {
                              executeQuickMarkPaid(promptData.member, promptData.groupObj, 'BANK_TRANSFER', ca, retSav, undefined, undefined, selectedChoice);
                            } else if (promptData.type === 'GROUP' && promptData.groupItem) {
                              void executeMarkWholeGroupPaid(promptData.groupItem, 'BANK_TRANSFER', ca, retSav);
                            }
                          }}
                          className="px-3 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white font-black text-xs shadow-md transition cursor-pointer flex items-center justify-between gap-2"
                        >
                          <span className="flex items-center gap-2">
                            <Building2 className="w-4 h-4 shrink-0" />
                            <span>CA {ca.label ? `• ${ca.label}` : `#${idx + 1}`}</span>
                          </span>
                          <span className="text-[11px] font-mono font-semibold text-sky-100">
                            A/C ****{String(ca.accountNumber).slice(-4)}
                          </span>
                        </button>
                      ))
                    ) : (
                      <button
                        type="button"
                        disabled={needsInstallmentPick || recordMutation.isPending || Boolean(payingGroupId)}
                        onClick={() => {
                          if (needsInstallmentPick) {
                            uiAlert('Please select Previous Pending or This Week first.');
                            return;
                          }
                          const promptData = payModePrompt;
                          setPayModePrompt(null);
                          if (promptData.type === 'MEMBER' && promptData.member) {
                            executeQuickMarkPaid(promptData.member, promptData.groupObj, 'BANK_TRANSFER', undefined, retSav, undefined, undefined, selectedChoice);
                          } else if (promptData.type === 'GROUP' && promptData.groupItem) {
                            void executeMarkWholeGroupPaid(promptData.groupItem, 'BANK_TRANSFER', undefined, retSav);
                          }
                        }}
                        className="px-3 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white font-black text-xs shadow-md transition cursor-pointer flex items-center justify-center gap-2"
                      >
                        <Building2 className="w-4 h-4" />
                        <span>{recordMutation.isPending || payingGroupId ? 'Updating...' : 'CA (Current Account)'}</span>
                      </button>
                    ))}
                  </div>
                );
              })()}
            </div>
          </div>
        </div>
      )}

      {/* Staff Field Collection Denominations Handover Modal */}
      {isStaffDenomModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/80 p-4">
          <div className="bg-[#ffffff] dark:bg-[#0d1d14] rounded-2xl max-w-4xl w-full p-5 sm:p-6 space-y-4 shadow-2xl border border-emerald-900/40 dark:border-[#244733] max-h-[92vh] overflow-y-auto">
            {/* Modal Header */}
            <div className="flex flex-col gap-3 border-b border-[#cde0d3] dark:border-[#244733] pb-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-black text-stone-900 dark:text-white flex items-center gap-2">
                    <Wallet className="w-5 h-5 text-amber-600 dark:text-amber-400" />
                    <span>{isCollectionStaff ? 'My Route Collection Denominations' : 'Staff Field Collection Denominations'}</span>
                  </h3>
                  <p className="text-xs text-stone-500 dark:text-stone-300 font-medium mt-0.5">
                    {isCollectionStaff 
                      ? `Enter currency notes and bank payments collected on your route (${user?.name || ''})`
                      : `Enter currency notes and bank payments collected by field officers (${activeStaffList.map((s: any) => s.name).join(', ')})`}
                  </p>
                </div>

                <div className="flex items-center gap-2 self-end sm:self-auto">
                  <DateInputWithArrows
                    value={denomDate}
                    onChange={setDenomDate}
                  />
                  <button
                    type="button"
                    onClick={() => setIsStaffDenomModalOpen(false)}
                    className="p-1.5 text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 hover:bg-[#edf5ef] dark:hover:bg-[#173122] rounded-lg transition cursor-pointer"
                    title="Close"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Staff Switcher inside Modal for Manager / Admin */}
              {!isCollectionStaff && (
                <div className="flex items-center gap-2 pt-1 border-t border-[#dcebe0] dark:border-[#244733] overflow-x-auto pb-1">
                  <span className="text-xs font-bold text-stone-600 dark:text-stone-300 shrink-0">Officer View:</span>
                  <div className="flex items-center gap-1.5 p-1 bg-[#dcebe0]/60 dark:bg-[#173122] rounded-xl">
                    <button
                      type="button"
                      onClick={() => setModalStaffTab('ALL')}
                      className={`px-3 py-1 rounded-lg text-xs font-bold transition cursor-pointer whitespace-nowrap ${
                        modalStaffTab === 'ALL'
                          ? 'bg-[#1f6337] dark:bg-emerald-600/35 text-white dark:!text-[#ecc26a] shadow-xs'
                          : 'text-stone-700 dark:text-stone-300 hover:text-stone-900 dark:hover:text-white'
                      }`}
                    >
                      All Staff (Consolidated)
                    </button>
                    {activeStaffList.map((s: any) => {
                      const sKey = s.name.toUpperCase().trim();
                      return (
                        <button
                          key={sKey}
                          type="button"
                          onClick={() => setModalStaffTab(sKey)}
                          className={`px-3 py-1 rounded-lg text-xs font-bold transition cursor-pointer whitespace-nowrap ${
                            modalStaffTab === sKey
                              ? 'bg-[#1f6337] dark:bg-emerald-600/35 text-white dark:!text-[#ecc26a] shadow-xs'
                              : 'text-stone-700 dark:text-stone-300 hover:text-stone-900 dark:hover:text-white'
                          }`}
                        >
                          {s.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Dynamic Staff Denomination Tables — 2 Separate Submissions Per Day */}
            {([1, 2] as const).map((sessNum) => {
              const filteredStaff = modalStaffTab === 'ALL'
                ? activeStaffList
                : activeStaffList.filter((s: any) => s.name.toUpperCase().trim() === modalStaffTab);
              const savedList = denomData?.denomination?.staffDenominations || [];

              return (
                <div key={`session-block-${sessNum}`} className="space-y-2.5 pt-2 border-t border-[#dcebe0] dark:border-[#244733] first:border-t-0 first:pt-0">
                  <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#edf5ef] dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733]">
                    <div>
                      <h4 className="text-xs font-black uppercase tracking-wider text-[#164b29] dark:text-amber-300 flex items-center gap-2">
                        <span className={`px-2 py-0.5 rounded-md text-[10px] font-black ${
                          sessNum === 1 ? 'bg-[#1f6337] text-white' : 'bg-sky-700 text-white'
                        }`}>
                          Session #{sessNum}
                        </span>
                        <span>
                          {sessNum === 1
                            ? 'Morning / First Handover Submission'
                            : 'Evening / Second Handover (Collections After Session #1 Close)'}
                        </span>
                      </h4>
                    </div>
                  </div>

                  <div className={modalStaffTab === 'ALL' && activeStaffList.length > 1 ? "grid grid-cols-1 md:grid-cols-2 gap-4" : "max-w-md mx-auto w-full"}>
                    {filteredStaff.map((staffObj: any) => {
                      const sKey = staffObj.name.toUpperCase().trim();
                      const normLookupKey = sKey.replace(/[^A-Z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
                      const compositeKey = `${sKey}::${sessNum}`;
                      const form = staffDenomForms[compositeKey] || emptyStaffForm;
                      const staffTotal = calcStaffTotal(form);
                      const expectedInfo = lookupStaffExpectedInfo(sKey);
                      const expectedSess = sessNum === 2 ? expectedInfo?.session2 : expectedInfo?.session1;
                      const expectedAmt = Number(expectedSess?.total ?? (sessNum === 1 ? expectedInfo?.total : 0) ?? 0);
                      const expectedCashAmt = Number(expectedSess?.cashTotal ?? expectedAmt);
                      const expectedDigitalAmt = Number(expectedSess?.digitalTotal || 0);
                      const expectedReimburseAmt = Math.max(0, -expectedCashAmt);
                      const expectedSubmittableAmt = expectedCashAmt < 0 ? expectedDigitalAmt : expectedAmt;
                      const expectedGrossAmt = Number(expectedSess?.grossTotal ?? expectedAmt);
                      const expectedSavingsRefund = Number(expectedSess?.savingsRefundDeduction || 0);
                      const expectedCaAmt = Number(expectedSess?.caTotal || 0);
                      const diffAmt = staffTotal - expectedSubmittableAmt;

                      const findSaved = (snTarget: 1 | 2) => {
                        const candidates = savedList.filter((sd: any) => (Number(sd.sessionNumber || 1) === 2 ? 2 : 1) === snTarget);
                        const exact = candidates.find((sd: any) => {
                          const sn = String(sd.staffName || '').toUpperCase().trim();
                          const snNorm = sn.replace(/[^A-Z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
                          return sn === sKey || snNorm === normLookupKey;
                        });
                        if (exact) return exact;
                        const keyFirst = normLookupKey.split(' ')[0];
                        const tokenMatches = candidates.filter((sd: any) => {
                          const snNorm = String(sd.staffName || '').toUpperCase().replace(/[^A-Z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
                          return snNorm && (!snNorm.includes(' ') || !normLookupKey.includes(' ')) && snNorm.split(' ')[0] === keyFirst;
                        });
                        return tokenMatches.length === 1 ? tokenMatches[0] : undefined;
                      };

                      const savedS1 = findSaved(1);
                      const savedEntry = findSaved(sessNum);
                      const isS1Approved = savedS1?.approvalStatus === 'APPROVED';
                      const isSessionLockedByS1 = sessNum === 2 && !isS1Approved;
                      const approvalStatus: string = savedEntry?.approvalStatus || (savedEntry ? 'PENDING' : 'NOT_SUBMITTED');
                      const isApprovedLocked = (isCollectionStaff && approvalStatus === 'APPROVED') || isPastDenomDate || isSessionLockedByS1;
                      const rejectKey = `${sKey}::${sessNum}`;

                      return (
                        <div key={compositeKey} className="bg-white dark:bg-[#112419] rounded-2xl border border-[#cde0d3] dark:border-[#244733] shadow-sm overflow-hidden">
                          <div className="p-3 bg-gradient-to-r from-[#173122] via-[#112419] to-[#173122] border-b border-emerald-900/50 space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <h4 className="text-xs font-black text-amber-300 tracking-widest uppercase flex items-center gap-2">
                                <Users className="w-3.5 h-3.5 text-amber-400" />
                                <span>{staffObj.name}</span>
                                <span className={`text-[9px] px-1.5 py-0.5 rounded font-black ${
                                  sessNum === 1 ? 'bg-emerald-500/25 text-emerald-200' : 'bg-sky-500/25 text-sky-200'
                                }`}>
                                  S{sessNum}
                                </span>
                              </h4>
                              {isSessionLockedByS1 ? (
                                <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-stone-500/30 text-stone-300 border border-stone-400/40">
                                  WAIT FOR S1 APPROVAL
                                </span>
                              ) : approvalStatus === 'APPROVED' ? (
                                <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
                                  APPROVED{savedEntry?.approvedByName ? ` • ${savedEntry.approvedByName}` : ''}
                                </span>
                              ) : approvalStatus === 'PENDING' ? (
                                <span className={`text-[10px] font-black px-2 py-0.5 rounded-full ${
                                  isPastDenomDate && expectedAmt > 0
                                    ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                                    : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                                }`}>
                                  {isPastDenomDate && expectedAmt > 0 ? 'UNAPPROVED (LOCKED)' : 'PENDING APPROVAL'}
                                </span>
                              ) : approvalStatus === 'REJECTED' ? (
                                <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-300 border border-rose-500/40">
                                  REJECTED
                                </span>
                              ) : (
                                <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-white/10 text-stone-300 border border-white/20">
                                  NOT SUBMITTED
                                </span>
                              )}
                            </div>

                            <div className="flex items-center justify-between text-[11px] font-mono">
                              <span className="text-stone-300">
                                Expected S{sessNum}: <strong className={expectedAmt < 0 ? 'text-rose-300 font-black' : 'text-white'}>{expectedAmt < 0 ? `-₹${Math.abs(expectedAmt).toLocaleString('en-IN')}` : `₹${expectedAmt.toLocaleString('en-IN')}`}</strong>
                                {expectedCaAmt > 0 && (
                                  <span className="ml-1.5 text-[10px] text-sky-300">(incl. CA ₹{expectedCaAmt.toLocaleString('en-IN')})</span>
                                )}
                              </span>
                              {!isSessionLockedByS1 && (
                                <span
                                  className={`font-black px-2 py-0.5 rounded-md ${
                                    diffAmt === 0
                                      ? 'bg-emerald-500/20 text-emerald-300'
                                      : 'bg-rose-500/25 text-rose-200'
                                  }`}
                                >
                                  {diffAmt === 0
                                    ? (expectedReimburseAmt > 0 ? `Matched ✓ (Reimburse ₹${expectedReimburseAmt.toLocaleString('en-IN')})` : 'Matched ✓')
                                    : diffAmt > 0
                                    ? `Excess +₹${diffAmt.toLocaleString('en-IN')}`
                                    : `Short -₹${Math.abs(diffAmt).toLocaleString('en-IN')}`}
                                </span>
                              )}
                            </div>

                            {expectedReimburseAmt > 0 && (
                              <div className="px-2 py-1 rounded bg-amber-500/20 border border-amber-400/40 text-amber-200 font-mono text-[10px] font-bold">
                                Excess Refund Paid by Staff: ₹{expectedReimburseAmt.toLocaleString('en-IN')} — Submit {expectedDigitalAmt > 0 ? `₹${expectedDigitalAmt.toLocaleString('en-IN')} Digital / ` : ''}₹0 Cash (Office Reimburses)
                              </div>
                            )}

                            {expectedSavingsRefund > 0 && (
                              <div className="px-2 py-1 rounded bg-rose-500/20 border border-rose-400/35 text-rose-200 font-mono text-[10px] font-semibold">
                                Gross ₹{expectedGrossAmt.toLocaleString('en-IN')} − Savings Refund ₹{expectedSavingsRefund.toLocaleString('en-IN')} = Net {expectedAmt < 0 ? `-₹${Math.abs(expectedAmt).toLocaleString('en-IN')}` : `₹${expectedAmt.toLocaleString('en-IN')}`}
                              </div>
                            )}

                            {sessNum === 1 && Number(expectedInfo?.carriedForwardTotal || 0) > 0 && (
                              <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono pt-0.5">
                                <span className="px-2 py-0.5 rounded bg-sky-500/20 text-sky-200 border border-sky-400/30">
                                  Prev Post-Close Carried: +₹{Number(expectedInfo.carriedForwardTotal).toLocaleString('en-IN')}
                                </span>
                              </div>
                            )}

                            {sessNum === 2 && Number(expectedInfo?.postCloseNextDayTotal || 0) > 0 && (Boolean(expectedInfo?.s2ClosedAt || denomData?.collectionBreakdown?.vaultClosedAt) || Number(expectedInfo.postCloseNextDayTotal) > Number(expectedInfo?.session2?.total || 0)) && (
                              <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono pt-0.5">
                                <button
                                  type="button"
                                  onClick={() => setExpandedPostCloseStaff(prev => ({ ...prev, [sKey]: !prev[sKey] }))}
                                  className="px-2 py-0.5 rounded bg-amber-500/25 hover:bg-amber-500/40 text-amber-200 border border-amber-400/40 font-bold cursor-pointer transition inline-flex items-center gap-1"
                                  title="Click to view receipts collected after handover close"
                                >
                                  <span>After-Close (Next Handover): ₹{Number(expectedInfo.postCloseNextDayTotal).toLocaleString('en-IN')}</span>
                                  <span>{expandedPostCloseStaff[sKey] ? '▲' : '▼'}</span>
                                </button>
                              </div>
                            )}

                            {sessNum === 2 && expandedPostCloseStaff[sKey] && (() => {
                              const firstTok = normLookupKey.split(' ')[0];
                              const postPays = (denomData?.collectionBreakdown?.payments || []).filter(
                                (p: any) =>
                                  p.afterStaffClose &&
                                  (p.staffKey === normLookupKey || (firstTok && p.staffKey?.split(' ')[0] === firstTok))
                              );
                              if (postPays.length === 0) return null;
                              return (
                                <div className="mt-1.5 rounded-lg bg-black/30 border border-amber-400/30 p-2 space-y-1 max-h-36 overflow-y-auto text-[10px]">
                                  <div className="text-amber-300 font-black uppercase tracking-wider">
                                    After-Close Receipts ({postPays.length})
                                  </div>
                                  {postPays.map((p: any) => (
                                    <div key={p.id} className="flex items-center justify-between gap-2 text-stone-200 border-t border-white/10 pt-1">
                                      <div className="min-w-0">
                                        <div className="font-bold truncate">{p.customerName} • {p.groupName}</div>
                                        <div className="text-[9px] text-stone-400 font-mono">
                                          {p.receiptNumber} • {p.paymentMethod} • {p.recordedAt ? new Date(p.recordedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : ''}
                                        </div>
                                      </div>
                                      <span className="font-mono font-black text-amber-300 shrink-0">
                                        ₹{Number(p.amount || 0).toLocaleString('en-IN')}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              );
                            })()}

                            {approvalStatus === 'REJECTED' && savedEntry?.rejectionReason && (
                              <p className="text-[10px] text-rose-300 font-semibold">
                                Reason: {savedEntry.rejectionReason}
                              </p>
                            )}
                            {(savedEntry?.submittedByName || savedEntry?.remarks) && (
                              <div className="flex flex-col gap-0.5 text-[10px] text-stone-300 pt-0.5">
                                {savedEntry?.submittedByName && (
                                  <span>
                                    Submitted by: <strong className="text-emerald-200">{savedEntry.submittedByName}</strong>
                                  </span>
                                )}
                                {savedEntry?.remarks && (
                                  <span className="text-stone-200 break-words">
                                    Remarks: <strong className="text-white">{savedEntry.remarks}</strong>
                                  </span>
                                )}
                              </div>
                            )}
                          </div>

                          {isSessionLockedByS1 ? (
                            <div className="p-4 text-center text-xs text-stone-500 dark:text-stone-400 font-semibold bg-[#edf5ef]/50 dark:bg-[#0d1d14]">
                              Session #2 unlocks automatically once Session #1 is approved by Manager.
                            </div>
                          ) : (
                            <div className="p-3 bg-[#edf5ef]/50 dark:bg-[#0d1d14] overflow-x-auto">
                              <table className="w-full min-w-[320px] text-center text-xs font-semibold">
                                <thead className="bg-[#edf5ef] dark:bg-[#173122] text-[#164b29] dark:text-amber-300 border-b border-[#cde0d3] dark:border-[#244733] text-[11px] font-bold uppercase tracking-wider">
                                  <tr>
                                    <th className="py-2 px-3 text-left">Denomination</th>
                                    <th className="py-2 px-2 text-center">Count</th>
                                    <th className="py-2 px-3 text-right">Amount (₹)</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-[#dcebe0] dark:divide-[#244733]">
                                  {[500, 200, 100, 50, 20, 10].map((denom) => {
                                    const fieldKey = `notes${denom}` as keyof StaffDenomForm;
                                    const countVal = Number(form[fieldKey] || 0);
                                    return (
                                      <tr key={denom} className="hover:bg-[#edf5ef]/60 dark:hover:bg-[#173122]/60 transition">
                                        <td className="py-2 px-3 text-left">
                                          <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-amber-100/70 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 font-mono font-black text-xs border border-amber-300/50 dark:border-emerald-800/50">
                                            ₹{denom}
                                          </span>
                                        </td>
                                        <td className="py-2 px-2 text-center">
                                          <input
                                            type="number"
                                            min="0"
                                            disabled={!canEdit || isApprovedLocked}
                                            value={countVal === 0 ? '' : countVal}
                                            placeholder="0"
                                            onChange={(e) => {
                                              const v = e.target.value;
                                              handleUpdateStaffField(sKey, sessNum, fieldKey, v === '' ? 0 : (parseInt(v, 10) || 0));
                                            }}
                                            className="w-18 px-2 py-1 text-center font-bold text-stone-900 dark:text-white bg-white dark:bg-[#173122] border border-stone-300 dark:border-[#244733] rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 transition shadow-inner font-mono text-xs disabled:opacity-60 disabled:bg-stone-100 dark:disabled:bg-stone-900"
                                          />
                                        </td>
                                        <td className="py-2 px-3 text-right font-black font-mono text-stone-900 dark:text-white">
                                          {(countVal * denom).toLocaleString('en-IN')}
                                        </td>
                                      </tr>
                                    );
                                  })}
                                  <tr className="hover:bg-[#edf5ef]/60 dark:hover:bg-[#173122]/60 transition">
                                    <td className="py-2 px-3 text-left">
                                      <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-amber-100/70 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 font-mono font-black text-xs border border-amber-300/50 dark:border-emerald-800/50">
                                        Coins (₹)
                                      </span>
                                    </td>
                                    <td className="py-2 px-2 text-center">
                                      <input
                                        type="number"
                                        min="0"
                                        disabled={!canEdit || isApprovedLocked}
                                        value={form.coins === 0 ? '' : form.coins}
                                        placeholder="0"
                                        onChange={(e) => {
                                          const v = e.target.value;
                                          handleUpdateStaffField(sKey, sessNum, 'coins', v === '' ? 0 : Math.max(0, parseFloat(v) || 0));
                                        }}
                                        className="w-22 px-2 py-1 text-center font-bold text-stone-900 dark:text-white bg-white dark:bg-[#173122] border border-stone-300 dark:border-[#244733] rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 transition shadow-inner font-mono text-xs disabled:opacity-60 disabled:bg-stone-100 dark:disabled:bg-stone-900"
                                      />
                                    </td>
                                    <td className="py-2 px-3 text-right font-black font-mono text-stone-900 dark:text-white">
                                      {(form.coins || 0).toLocaleString('en-IN')}
                                    </td>
                                  </tr>
                                  <tr className="hover:bg-[#edf5ef]/60 dark:hover:bg-[#173122]/60 transition">
                                    <td className="py-2 px-3 text-left">
                                      <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-sky-100 dark:bg-sky-950/60 text-sky-900 dark:text-sky-300 font-mono font-black text-xs border border-sky-300/50 dark:border-sky-800/50">
                                        SB Acc
                                      </span>
                                    </td>
                                    <td className="py-2 px-2 text-center">
                                      <input
                                        type="number"
                                        min="0"
                                        disabled={!canEdit || isApprovedLocked}
                                        value={form.sbAcc === 0 ? '' : form.sbAcc}
                                        placeholder="0"
                                        onChange={(e) => {
                                          const v = e.target.value;
                                          handleUpdateStaffField(sKey, sessNum, 'sbAcc', v === '' ? 0 : Math.max(0, parseFloat(v) || 0));
                                        }}
                                        className="w-22 px-2 py-1 text-center font-bold text-stone-900 dark:text-white bg-white dark:bg-[#173122] border border-stone-300 dark:border-[#244733] rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 transition shadow-inner font-mono text-xs disabled:opacity-60 disabled:bg-stone-100 dark:disabled:bg-stone-900"
                                      />
                                    </td>
                                    <td className="py-2 px-3 text-right font-black font-mono text-stone-900 dark:text-white">
                                      {form.sbAcc.toLocaleString('en-IN')}
                                    </td>
                                  </tr>
                                  <tr className="hover:bg-[#edf5ef]/60 dark:hover:bg-[#173122]/60 transition">
                                    <td className="py-2 px-3 text-left">
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-blue-100 dark:bg-blue-950/60 text-blue-900 dark:text-blue-300 font-mono font-black text-xs border border-blue-300/50 dark:border-blue-800/50">
                                          CA Acc
                                        </span>
                                        {expectedCaAmt > 0 && (
                                          <span className="text-[10px] font-mono font-bold text-blue-700 dark:text-blue-300">
                                            ({approvalStatus === 'APPROVED' ? 'Approved CA' : 'Pending CA'}: ₹{expectedCaAmt.toLocaleString('en-IN')})
                                          </span>
                                        )}
                                      </div>
                                    </td>
                                    <td className="py-2 px-2 text-center">
                                      <input
                                        type="number"
                                        min="0"
                                        disabled={!canEdit || isApprovedLocked}
                                        value={form.caAcc === 0 ? '' : form.caAcc}
                                        placeholder="0"
                                        onChange={(e) => {
                                          const v = e.target.value;
                                          handleUpdateStaffField(sKey, sessNum, 'caAcc', v === '' ? 0 : Math.max(0, parseFloat(v) || 0));
                                        }}
                                        className="w-22 px-2 py-1 text-center font-bold text-stone-900 dark:text-white bg-white dark:bg-[#173122] border border-stone-300 dark:border-[#244733] rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 transition shadow-inner font-mono text-xs disabled:opacity-60 disabled:bg-stone-100 dark:disabled:bg-stone-900"
                                      />
                                    </td>
                                    <td className="py-2 px-3 text-right font-black font-mono text-stone-900 dark:text-white">
                                      {form.caAcc.toLocaleString('en-IN')}
                                    </td>
                                  </tr>
                                </tbody>
                                <tfoot>
                                  <tr className="border-t-2 border-emerald-600/70 bg-gradient-to-r from-emerald-500/10 via-emerald-500/20 to-emerald-500/10 dark:from-emerald-950/50 dark:via-emerald-900/40 dark:to-emerald-950/50 font-black text-xs text-stone-950 dark:text-white">
                                    <td colSpan={2} className="py-2.5 px-3 text-center tracking-wider text-[#164b29] dark:text-[#ecc26a] font-bold uppercase">
                                      SESSION #{sessNum} TOTAL
                                    </td>
                                    <td className="py-2.5 px-3 text-right font-black font-mono text-sm text-[#164b29] dark:text-[#ecc26a]">
                                      ₹{staffTotal.toLocaleString('en-IN')}
                                    </td>
                                  </tr>
                                </tfoot>
                              </table>

                              {canEdit && !isApprovedLocked && (
                                <div className="mt-2 space-y-2">
                                  {(openRemarksMap[compositeKey] || Boolean(form.remarks)) && (
                                    <div className="p-2 rounded-lg bg-white dark:bg-[#0d2219] border border-[#cde0d3] dark:border-[#244733]">
                                      <label className="block text-[10px] font-bold text-stone-600 dark:text-stone-300 mb-1">
                                        Handover Remarks (Optional — e.g. Customer sent to CA)
                                      </label>
                                      <input
                                        type="text"
                                        value={form.remarks || ''}
                                        onChange={(e) => handleUpdateStaffField(sKey, sessNum, 'remarks' as any, e.target.value as any)}
                                        placeholder="Enter remarks..."
                                        className="w-full px-2.5 py-1 text-xs font-semibold text-stone-900 dark:text-white bg-[#f5faf6] dark:bg-[#112419] border border-[#cde0d3] dark:border-[#244733] rounded-lg focus:outline-none focus:border-emerald-500"
                                      />
                                    </div>
                                  )}
                                  <div className="flex items-center justify-between gap-2">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setOpenRemarksMap(prev => ({
                                          ...prev,
                                          [compositeKey]: !prev[compositeKey]
                                        }))
                                      }
                                      className="px-2.5 py-1 bg-stone-100 hover:bg-stone-200 dark:bg-[#0d2219] dark:hover:bg-[#163322] text-stone-700 dark:text-stone-200 border border-[#cde0d3] dark:border-[#244733] rounded-lg text-[11px] font-bold cursor-pointer"
                                    >
                                      {openRemarksMap[compositeKey] || form.remarks ? 'Remarks' : '+ Add Remarks'}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={saveDenomMutation.isPending}
                                      onClick={() => handleSaveStaffSession(sessNum, sKey)}
                                      className="px-2.5 py-1 bg-[#1f6337] hover:bg-emerald-700 text-white rounded-lg text-[11px] font-black cursor-pointer disabled:opacity-50"
                                    >
                                      {saveDenomMutation.isPending ? 'Saving...' : expectedReimburseAmt > 0 ? `Settle S${sessNum} (₹${expectedSubmittableAmt.toLocaleString('en-IN')})` : `Save ${staffObj.name} (S${sessNum})`}
                                    </button>
                                  </div>
                                </div>
                              )}

                              {canReviewStaffDenom && !isPastDenomDate && !savedEntry && expectedReimburseAmt > 0 && expectedDigitalAmt === 0 && !isSessionLockedByS1 && (
                                <div className="mt-2 pt-2 border-t border-[#dcebe0] dark:border-[#244733]">
                                  <button
                                    type="button"
                                    disabled={reviewDenomMutation.isPending}
                                    onClick={async () => {
                                      const ok = await uiConfirm({
                                        title: `Settle & Approve ${staffObj.name} (Session #${sessNum})?`,
                                        subtitle: `${denomDate}`,
                                        message: `Approve ₹0 handover & reimburse ₹${expectedReimburseAmt.toLocaleString('en-IN')} excess savings refund paid by ${staffObj.name}?`,
                                        details: 'Directly settles Session #' + sessNum + ' without waiting for staff submission.',
                                        tone: 'warning',
                                        confirmLabel: `Yes, Approve S${sessNum}`
                                      });
                                      if (!ok) return;
                                      reviewDenomMutation.mutate({
                                        branchId: selectedBranchId,
                                        date: denomDate,
                                        staffName: staffObj.name,
                                        sessionNumber: sessNum,
                                        action: 'APPROVE'
                                      });
                                    }}
                                    className="w-full py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-[11px] font-black transition cursor-pointer disabled:opacity-50"
                                  >
                                    {reviewDenomMutation.isPending ? 'Approving...' : `Approve Directly (₹0 Handover • Reimburse ₹${expectedReimburseAmt.toLocaleString('en-IN')})`}
                                  </button>
                                </div>
                              )}

                              {isPastDenomDate && expectedAmt > 0 && approvalStatus !== 'APPROVED' && !isSessionLockedByS1 && (
                                <div className="mt-2 flex items-start gap-2 px-3 py-2 rounded-xl bg-amber-50/90 dark:bg-amber-950/30 border border-amber-300/80 dark:border-amber-800/50 text-amber-950 dark:text-amber-200 shadow-2xs">
                                  <div className="p-1 rounded-lg bg-amber-200/80 dark:bg-amber-900/60 text-amber-800 dark:text-amber-300 shrink-0 mt-0.5">
                                    <Lock className="w-3.5 h-3.5" />
                                  </div>
                                  <div className="min-w-0 leading-tight">
                                    <span className="block text-[10px] font-black uppercase tracking-wider text-amber-900 dark:text-amber-300">
                                      Past Day Locked
                                    </span>
                                    <span className="block text-[11px] font-semibold text-amber-800/90 dark:text-amber-200/90 mt-0.5">
                                      {savedEntry ? 'Unapproved' : 'Not submitted'} — rolled forward to next day
                                    </span>
                                  </div>
                                </div>
                              )}
                              {canReviewStaffDenom && !isPastDenomDate && savedEntry && approvalStatus !== 'APPROVED' && (
                                <div className="mt-2.5 pt-2.5 border-t border-[#dcebe0] dark:border-[#244733] space-y-2">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-[11px] font-bold text-stone-600 dark:text-stone-300">
                                      Manager Review (Session #{sessNum}):
                                    </span>
                                    <div className="flex items-center gap-1.5">
                                      {approvalStatus !== 'APPROVED' && (
                                        <button
                                          type="button"
                                          disabled={reviewDenomMutation.isPending}
                                          onClick={async () => {
                                            const ok = await uiConfirm({
                                              title: `Approve ${staffObj.name} (Session #${sessNum})?`,
                                              subtitle: `${denomDate}`,
                                              message: `Are you sure you want to approve ${staffObj.name}'s Session #${sessNum} handover denomination (Submitted: ₹${Number(savedEntry.total || staffTotal || 0).toLocaleString('en-IN')} vs Expected: ₹${expectedAmt.toLocaleString('en-IN')})?`,
                                              details: 'Approving certifies this handover and credits any linked Current Account receipts.',
                                              tone: 'info',
                                              confirmLabel: `Yes, Approve S${sessNum}`
                                            });
                                            if (!ok) return;
                                            reviewDenomMutation.mutate({
                                              branchId: selectedBranchId,
                                              date: denomDate,
                                              staffName: savedEntry.staffName || staffObj.name,
                                              sessionNumber: sessNum,
                                              action: 'APPROVE'
                                            });
                                          }}
                                          className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[11px] font-black transition cursor-pointer disabled:opacity-50"
                                        >
                                          {reviewDenomMutation.isPending ? 'Approving...' : 'Approve'}
                                        </button>
                                      )}
                                      {approvalStatus !== 'REJECTED' && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setRejectTargetStaff(rejectKey);
                                            setRejectReasonText('');
                                          }}
                                          className="px-2.5 py-1 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-[11px] font-black transition cursor-pointer"
                                        >
                                          Reject
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                  {rejectTargetStaff === rejectKey && (
                                    <div className="flex items-center gap-1.5">
                                      <input
                                        type="text"
                                        value={rejectReasonText}
                                        onChange={(e) => setRejectReasonText(e.target.value)}
                                        placeholder="Reason for rejection..."
                                        className="flex-1 px-2.5 py-1 text-xs bg-white dark:bg-[#173122] border border-rose-300 dark:border-rose-700 rounded-lg text-stone-900 dark:text-white focus:outline-none"
                                      />
                                      <button
                                        type="button"
                                        disabled={reviewDenomMutation.isPending}
                                        onClick={() =>
                                          reviewDenomMutation.mutate({
                                            branchId: selectedBranchId,
                                            date: denomDate,
                                            staffName: savedEntry.staffName || staffObj.name,
                                            sessionNumber: sessNum,
                                            action: 'REJECT',
                                            rejectionReason: rejectReasonText.trim() || 'Mismatch with collection total'
                                          })
                                        }
                                        className="px-2.5 py-1 bg-rose-700 text-white rounded-lg text-[11px] font-black cursor-pointer disabled:opacity-50"
                                      >
                                        {reviewDenomMutation.isPending ? 'Rejecting...' : 'Confirm'}
                                      </button>
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}

            {/* Handover Summary & Modal Footer */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-[#cde0d3] dark:border-[#244733]">
              <div className="text-xs font-bold text-stone-700 dark:text-stone-300">
                {modalStaffTab === 'ALL' ? (
                  <>
                    Combined Staff Handover Total (S1 + S2):{' '}
                    <strong className="text-emerald-700 dark:text-emerald-400 text-sm font-black font-mono">
                      ₹{grandCombinedTotal.toLocaleString('en-IN')}
                    </strong>
                  </>
                ) : (
                  <>
                    {activeStaffList.find((s: any) => s.name.toUpperCase().trim() === modalStaffTab)?.name || modalStaffTab} Handover Total (S1 + S2):{' '}
                    <strong className="text-emerald-700 dark:text-emerald-400 text-sm font-black font-mono">
                      ₹{(calcStaffTotal(staffDenomForms[`${modalStaffTab}::1`]) + calcStaffTotal(staffDenomForms[`${modalStaffTab}::2`])).toLocaleString('en-IN')}
                    </strong>
                  </>
                )}
              </div>
              <div className="flex items-center gap-2">
                {!canEdit ? (
                  <div className="px-3 py-1.5 bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-emerald-800/40 rounded-xl text-xs text-amber-800 dark:text-amber-300 font-bold">
                    🔒 Read-Only Mode: Handover saving requires EDIT permission on Collections.
                  </div>
                ) : isPastDenomDate ? (
                  <div className="px-3 py-2 bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-emerald-800/40 rounded-xl text-xs text-amber-900 dark:text-amber-200 font-bold flex items-center gap-2">
                    <Lock className="w-3.5 h-3.5 shrink-0 text-amber-700 dark:text-amber-300" />
                    <span>Past-date denominations ({denomDate}) are locked and cannot be altered.</span>
                  </div>
                ) : null}
                <button
                  type="button"
                  onClick={() => setIsStaffDenomModalOpen(false)}
                  className="px-4 py-2 border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-bold text-stone-700 dark:text-stone-300 hover:bg-[#edf5ef] dark:hover:bg-[#173122] transition cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Offline Sync Conflict & Queue Review Modal */}
      {isConflictModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/70 p-3 sm:p-4 overflow-y-auto">
          <div className="bg-[#ffffff] dark:bg-[#112419] rounded-2xl max-w-2xl w-full max-h-[90vh] flex flex-col p-6 shadow-2xl border border-[#cde0d3] dark:border-[#244733] my-auto">
            <div className="flex items-start justify-between border-b border-[#cde0d3] dark:border-[#244733] pb-3 shrink-0">
              <div>
                <h3 className="text-base font-black text-stone-900 dark:text-amber-100 flex items-center gap-2">
                  <AlertTriangle className="w-5 h-5 text-rose-600 dark:text-rose-400" />
                  <span>Offline Collection Sync Review & Conflicts</span>
                </h3>
                <p className="text-xs text-stone-500 dark:text-stone-400 mt-0.5 font-medium">
                  No duplicate receipts were posted. Review each overlapped collection below and choose Discard or Apply to Next Week.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsConflictModalOpen(false)}
                className="p-1.5 rounded-lg hover:bg-stone-100 dark:hover:bg-[#173122] text-stone-400 hover:text-stone-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="overflow-y-auto space-y-3 my-4 pr-1">
              {outboxItems.filter((i) => i.status === 'CONFLICT' || i.status === 'FAILED').length === 0 ? (
                <div className="text-center py-8 text-xs font-bold text-emerald-700 dark:text-emerald-400">
                  All conflicts resolved!
                </div>
              ) : (
                outboxItems
                  .filter((i) => i.status === 'CONFLICT' || i.status === 'FAILED')
                  .map((item) => {
                    const isClosedLoan = item.conflictReason === 'LOAN_CLOSED';
                    return (
                      <div
                        key={item.clientMutationId}
                        className="p-4 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/60 dark:bg-rose-950/20 space-y-2.5 text-xs"
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <div>
                            <p className="font-black text-stone-900 dark:text-stone-100 text-sm">
                              {item.customerName}{' '}
                              <span title={item.loanNumber} className="font-mono text-xs text-amber-800 dark:text-amber-300">
                                ({formatShortLoanNumber(item.loanNumber)})
                              </span>
                            </p>
                            <p className="text-[11px] text-stone-600 dark:text-stone-400">
                              {item.groupName} &bull; Queued offline: ₹{item.amount.toLocaleString('en-IN')} CASH on{' '}
                              {new Date(item.recordedAtClient).toLocaleTimeString('en-IN', {
                                hour: '2-digit',
                                minute: '2-digit'
                              })}
                            </p>
                          </div>
                          <span className="self-start px-2 py-0.5 rounded-full text-[10px] font-black uppercase bg-rose-200 dark:bg-rose-900/70 text-rose-900 dark:text-rose-200">
                            {item.conflictReason || item.status}
                          </span>
                        </div>

                        <div className="p-2.5 rounded-lg bg-white dark:bg-[#09150e] border border-rose-200/70 dark:border-rose-900/50 text-[11px] text-stone-700 dark:text-stone-300 space-y-1">
                          <p className="font-bold text-rose-800 dark:text-rose-300">
                            {item.conflictMessage || 'This installment overlapped with an online record.'}
                          </p>
                          {item.existingPaymentInfo && (
                            <p className="text-stone-600 dark:text-stone-400">
                              Online record: <strong>{item.existingPaymentInfo.receiptNumber}</strong> &bull; ₹
                              {(item.existingPaymentInfo.amount || 0).toLocaleString('en-IN')} collected by{' '}
                              <strong>{item.existingPaymentInfo.collectorName}</strong>
                            </p>
                          )}
                        </div>

                        <div className="flex items-center justify-end gap-2 pt-1 flex-wrap">
                          <button
                            type="button"
                            onClick={async () => {
                              await resolveConflictDiscard(item.clientMutationId);
                            }}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-white dark:bg-[#112419] border border-[#cde0d3] dark:border-[#244733] text-stone-700 dark:text-stone-200 font-bold hover:bg-stone-100 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5 text-rose-600" />
                            <span>Discard Offline Duplicate</span>
                          </button>
                          {!isClosedLoan && !isOffline && (
                            <button
                              type="button"
                              onClick={async () => {
                                const res = await resolveConflictApplyNextWeek(item.clientMutationId, queryClient, {
                                  userId: activeUserId,
                                  branchId: activeBranchId
                                });
                                if (res.synced > 0) {
                                  setOfflineBannerMsg(
                                    `Applied ₹${item.amount.toLocaleString('en-IN')} to next unpaid installment for ${item.customerName}.`
                                  );
                                }
                              }}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-[#1f6337] hover:bg-[#164b29] text-white font-black shadow-xs cursor-pointer"
                            >
                              <FastForward className="w-3.5 h-3.5" />
                              <span>Apply as Next {item.weekday === 'MONTHLY' || (item as any).repaymentFrequency === 'MONTHLY' ? 'Month' : 'Week'} Advance</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
              )}
            </div>

            <div className="flex justify-end pt-3 border-t border-[#cde0d3] dark:border-[#244733] shrink-0">
              <button
                type="button"
                onClick={() => setIsConflictModalOpen(false)}
                className="px-4 py-2 border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-bold text-stone-700 dark:text-stone-300 hover:bg-[#edf5ef] dark:hover:bg-[#173122] cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};