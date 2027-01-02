import React, { useState, useEffect, useMemo } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { invalidateLedgerAndDashboardQueries } from '../utils/queryInvalidation';
import {
  ArrowDownRight,
  ArrowLeftRight,
  ArrowUpRight,
  Search,
  Calendar,
  Coins,
  CheckCircle2,
  AlertTriangle,
  FileSpreadsheet,
  Save,
  ChevronRight,
  ChevronLeft,
  ChevronDown,
  X,
  HandCoins,
  Layers,
  Loader2,
  ClipboardList,
  MapPin,
  Eye,
  Plus,
  Lock
} from 'lucide-react';
import { api, API_BASE } from '../services/api';
import { authStorage } from '../utils/authStorage';
import { useAuth, useBranch } from '../context/appContexts';
import { usePagePermission } from '../hooks/usePagePermission';
import { GlassStatCardSkeleton } from '../components/GlassStatCardSkeleton';
import { GlassTableSkeleton } from '../components/GlassTableSkeleton';
import { TakeToCoverPanel } from '../components/TakeToCoverPanel';
import { CashBankNotesPanel } from '../components/CashBankNotesPanel';
import { SortableTh } from '../components/SortableTh';
import { ShowFilterBar } from '../components/ShowFilterBar';
import { sortRowsByKey, SortDirection, SortState } from '../utils/tableSort';
import { getIstDateString } from '../utils/dateUtils';
import { formatLoanStatusLabel } from '../utils/loanStatusLabel';
import { formatLoanNumbersInText, formatLoanVoucherDisplay, formatShortLoanNumber, matchesCustomerIdSearch, matchesGroupCodeSearch, matchesLoanNumberSearch } from '../utils/loanNumber';
import { buildGoogleMapsUrl } from '../utils/location';
import { uiAlert, uiConfirm } from '../utils/uiConfirm';

const normalizeStaffMatchKey = (name?: string): string =>
  String(name || '').toUpperCase().replace(/\./g, ' ').trim().replace(/\s+/g, ' ');

const findSavedStaffDenomEntry = (savedList: any[], normKey: string, sessNum: 1 | 2) => {
  const candidates = (savedList || []).filter((s: any) => (Number(s?.sessionNumber || 1) === 2 ? 2 : 1) === sessNum);
  const exact = candidates.find((s: any) => normalizeStaffMatchKey(s.staffName) === normKey);
  if (exact) return exact;
  const keyFirst = normKey.split(' ')[0];
  const tokenMatches = candidates.filter((s: any) => {
    const sn = normalizeStaffMatchKey(s.staffName);
    if (!sn) return false;
    return (!sn.includes(' ') || !normKey.includes(' ')) && sn.split(' ')[0] === keyFirst;
  });
  return tokenMatches.length === 1 ? tokenMatches[0] : undefined;
};

const isAutoVarianceNote = (text?: string): boolean => {
  const t = String(text || '').trim();
  if (!t) return true;
  return (
    t.startsWith('Unapproved staff handover(s)') ||
    t.startsWith('Counted cash includes unapproved staff rollover') ||
    t.startsWith('Unapproved staff rollover:') ||
    t.startsWith('Vault tally variance of ₹')
  );
};

type CashbookTab = 'DAILY_LEDGER' | 'DENOMINATIONS' | 'TAKE_TO_COVER' | 'CASH_BANK_NOTES';

const pathToTab: Record<string, CashbookTab> = {
  'ledger': 'DAILY_LEDGER',
  'daily-ledger': 'DAILY_LEDGER',
  'tally': 'DENOMINATIONS',
  'denominations': 'DENOMINATIONS',
  'take-to-cover': 'TAKE_TO_COVER',
  'km-ledger': 'TAKE_TO_COVER',
  'km': 'TAKE_TO_COVER',
  'cash-bank-notes': 'CASH_BANK_NOTES',
  'cash-bank': 'CASH_BANK_NOTES'
};

const tabToPath: Record<CashbookTab, string> = {
  'DAILY_LEDGER': '/cashbook/ledger',
  'DENOMINATIONS': '/cashbook/tally',
  'TAKE_TO_COVER': '/cashbook/take-to-cover',
  'CASH_BANK_NOTES': '/cashbook/cash-bank-notes'
};

const formatCollectedTimestamp = (dt?: any): string => {
  if (!dt) return '';
  const parsed = new Date(dt);
  if (isNaN(parsed.getTime())) return '';
  return parsed.toLocaleString('en-IN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
};

export const Cashbook: React.FC = () => {
  const { subtab } = useParams<{ subtab?: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { selectedBranchId, selectedBranch, isReadOnlyBranch } = useBranch();
  const { isAdmin, isBranchAdmin, isManager } = useAuth();
  const isConsolidated = !selectedBranchId || selectedBranchId === 'ALL' || isReadOnlyBranch;
  const { canCreate, canEdit } = usePagePermission('cashbook');
  const { canEdit: canEditCollections } = usePagePermission('collections');
  const canReviewStaffDenom = (isAdmin || isBranchAdmin || isManager) && !isConsolidated && (canEdit || canEditCollections);
  const queryClient = useQueryClient();

  const [ledgerSorts, setLedgerSorts] = useState<Record<string, SortState | null>>({});
  const toggleLedgerSort = (tableKey: string, colKey: string, defaultDir: SortDirection = 'asc') => {
    setLedgerSorts((prev) => {
      const cur = prev[tableKey];
      return {
        ...prev,
        [tableKey]: cur && cur.key === colKey
          ? { key: colKey, dir: cur.dir === 'asc' ? 'desc' : 'asc' }
          : { key: colKey, dir: defaultDir }
      };
    });
  };

  const activeTab: CashbookTab = (subtab && pathToTab[subtab.toLowerCase()]) || 'DAILY_LEDGER';

  useEffect(() => {
    if (!subtab) {
      navigate('/cashbook/ledger', { replace: true });
    }
  }, [subtab, navigate]);

  const handleTabChange = (tab: CashbookTab) => {
    navigate(tabToPath[tab]);
  };
  const [selectedDate, setSelectedDate] = useState<string>(() => {
    const qDate = searchParams.get('date');
    return qDate && /^\d{4}-\d{2}-\d{2}$/.test(qDate) ? qDate : getIstDateString();
  });

  useEffect(() => {
    const qDate = searchParams.get('date');
    if (qDate && /^\d{4}-\d{2}-\d{2}$/.test(qDate)) {
      setSelectedDate(qDate);
    }
  }, [searchParams]);
  const [detailTab, setDetailTab] = useState<'ALL' | 'COLLECTIONS' | 'DISBURSEMENTS' | 'EXPENSES' | 'TRANSFERS' | 'PARTNER'>('ALL');
  const [detailSearch, setDetailSearch] = useState('');
  const [ledgerStaffFilter, setLedgerStaffFilter] = useState('ALL');
  const [ledgerStatusFilter, setLedgerStatusFilter] = useState('ALL');
  const [denomBreakdownFilter, setDenomBreakdownFilter] = useState<'AUTO' | 'AFTER_CLOSE' | 'BEFORE_CLOSE' | 'UNAPPROVED_ROLLOUT' | 'CARRIED_IN' | 'TODAY_ONLY' | 'DIRECT_OFFICE_CA' | 'ALL'>('AUTO');
  const [denomBreakdownStaff, setDenomBreakdownStaff] = useState<string>('ALL');
  const [collectionBreakdownOpen, setCollectionBreakdownOpen] = useState(false);
  const [ledgerCollectionSplit, setLedgerCollectionSplit] = useState<'ALL' | 'CARRIED_IN' | 'TODAY' | 'DIRECT_CA'>('ALL');
  const [pendingScrollBreakdown, setPendingScrollBreakdown] = useState(false);

  useEffect(() => {
    setLedgerCollectionSplit('ALL');
  }, [selectedDate, selectedBranchId]);

  const handleSelectLedgerCollectionSplit = (target: 'CARRIED_IN' | 'TODAY' | 'DIRECT_CA') => {
    const nextSplit = ledgerCollectionSplit === target ? 'ALL' : target;
    setLedgerCollectionSplit(nextSplit);
    if (detailTab !== 'ALL' && detailTab !== 'COLLECTIONS') {
      setDetailTab('COLLECTIONS');
    }
    setTimeout(() => {
      document.getElementById('ledger-collections-table')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 40);
  };
  const [isEntryModalOpen, setIsEntryModalOpen] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [takeToCoverAddSignal, setTakeToCoverAddSignal] = useState(0);
  const [takeToCoverSearch, setTakeToCoverSearch] = useState('');
  const [cashBankAddSignal, setCashBankAddSignal] = useState(0);
  const [cashBankSearch, setCashBankSearch] = useState('');
  const [partnerFormData, setPartnerFormData] = useState({
    type: 'CREDIT' as 'CREDIT' | 'DEBIT',
    partnerId: '',
    partnerName: '',
    reasonPreset: 'PARTNER CAPITAL CONTRIBUTION',
    customCategory: '',
    amount: '',
    vNo: '',
    description: ''
  });

  const { data: partnerOptionsData } = useQuery({
    queryKey: ['partnerOptions'],
    queryFn: () => api.getPartnerOptions(),
    staleTime: 5 * 60 * 1000
  });
  const partnerMasterOptions: Array<{ _id: string; code: string; name: string; status: string }> =
    partnerOptionsData?.partners || [];

  const { data: staffUsersData } = useQuery({
    queryKey: ['staffUsersList', selectedBranchId],
    queryFn: () => api.getUsers({ role: 'COLLECTION_STAFF', branchId: selectedBranchId }),
    staleTime: 5 * 60 * 1000
  });

  // Daily Ledger Query (includes granular payments, disbursements, expenses & transfers in a single call)
  const { data: ledgerData, isLoading: isLedgerLoading, isPlaceholderData: isLedgerPlaceholder } = useQuery({
    queryKey: ['dailyLedger', selectedBranchId, selectedDate],
    queryFn: () => api.getDailyLedger({ branchId: selectedBranchId, date: selectedDate }),
    placeholderData: keepPreviousData,
    enabled: true
  });

  // Partner Transactions (Common / Non-branch siloed Partner Capital Movements)
  const partnerTransactions = useMemo(() => {
    const credits = (ledgerData?.credits || [])
      .filter((c: any) => c.entityType === 'ADJUSTMENT' || c.entityType === 'CASH_TX' || c.category?.includes('PARTNER') || c.particulars?.includes('PARTNER') || c.details?.includes('Partner:'))
      .map((c: any, idx: number) => ({
        id: `${selectedDate}-credit-${idx}-${c.vNo || c.id || ''}`,
        vNo: c.vNo || `PTS-${selectedDate.replace(/-/g, '').slice(2)}-${String(idx + 1).padStart(2, '0')}`,
        type: 'CREDIT' as const,
        category: c.category || 'PARTNER CAPITAL',
        particulars: c.particulars,
        details: c.details,
        amount: c.amount,
        partnerName: c.details?.match(/\[Partner:\s*([^\]]+)\]/)?.[1] || c.particulars?.replace(/.*PARTNER.*-\s*/i, '') || 'Partner'
      }));

    const debits = (ledgerData?.debits || [])
      .filter((d: any) => d.entityType === 'ADJUSTMENT' || d.entityType === 'CASH_TX' || d.category?.includes('PARTNER') || d.particulars?.includes('PARTNER') || d.details?.includes('Partner:'))
      .map((d: any, idx: number) => ({
        id: `${selectedDate}-debit-${idx}-${d.vNo || d.id || ''}`,
        vNo: d.vNo || `PTR-${selectedDate.replace(/-/g, '').slice(2)}-${String(idx + 1).padStart(2, '0')}`,
        type: 'DEBIT' as const,
        category: d.category || 'PARTNER DRAWINGS',
        particulars: d.particulars,
        details: d.details,
        amount: d.amount,
        partnerName: d.details?.match(/\[Partner:\s*([^\]]+)\]/)?.[1] || d.particulars?.replace(/.*PARTNER.*-\s*/i, '') || 'Partner'
      }));

    return [...credits, ...debits];
  }, [ledgerData, selectedDate]);

  // Denominations Query
  const { data: denomData, isLoading: isDenomLoading } = useQuery({
    queryKey: ['denominations', selectedBranchId, selectedDate],
    queryFn: () => api.getDenominations({ branchId: selectedBranchId, date: selectedDate }),
    enabled: activeTab === 'DENOMINATIONS'
  });

  useEffect(() => {
    if (activeTab === 'DENOMINATIONS' && pendingScrollBreakdown && denomData) {
      const timer = setTimeout(() => {
        document.getElementById('denom-collection-breakdown')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        setPendingScrollBreakdown(false);
      }, 120);
      return () => clearTimeout(timer);
    }
  }, [activeTab, pendingScrollBreakdown, denomData]);

  const emptyDenomForm = useMemo(() => ({
    notes500: 0,
    notes200: 0,
    notes100: 0,
    notes50: 0,
    notes20: 0,
    notes10: 0,
    coins: 0,
    sbAcc: 0,
    caAcc: 0,
    notes: ''
  }), []);

  const baseDenomForm = useMemo(() => {
    const d = denomData?.denomination;
    if (!d) return emptyDenomForm;
    return {
      notes500: d.notes500 || 0,
      notes200: d.notes200 || 0,
      notes100: d.notes100 || 0,
      notes50: d.notes50 || 0,
      notes20: d.notes20 || 0,
      notes10: d.notes10 || 0,
      coins: d.coins || 0,
      sbAcc: d.sbAcc || 0,
      caAcc: d.caAcc || 0,
      notes: d.notes || ''
    };
  }, [denomData, emptyDenomForm]);

  const [editedDenomState, setEditedDenomState] = useState<{
    base: typeof emptyDenomForm;
    form: typeof emptyDenomForm;
  } | null>(null);
  const denomForm = editedDenomState && editedDenomState.base === baseDenomForm ? editedDenomState.form : baseDenomForm;
  const setDenomForm = (
    updater: typeof emptyDenomForm | ((prev: typeof emptyDenomForm) => typeof emptyDenomForm)
  ) => {
    setEditedDenomState((prev) => {
      const current = prev && prev.base === baseDenomForm ? prev.form : baseDenomForm;
      const next = typeof updater === 'function' ? updater(current) : updater;
      return { base: baseDenomForm, form: next };
    });
  };

  const [saveConfirmModal, setSaveConfirmModal] = useState<{
    reasonInput: string;
    certifyVault: boolean;
  } | null>(null);
  const [officeAuditFlowFilter, setOfficeAuditFlowFilter] = useState<'ALL' | 'INCOMING' | 'OUTGOING'>('ALL');
  const [manualNotesTouched, setManualNotesTouched] = useState<{
    base: typeof emptyDenomForm;
    touched: boolean;
  } | null>(null);
  const [viewingStaffDenom, setViewingStaffDenom] = useState<{
    staffName: string;
    sessionNumber: 1 | 2;
    saved: any | null;
    expectedTotal: number;
    grossTotal: number;
    savingsRefundDeduction: number;
    caExpectedTotal: number;
    statusLabel: string;
    closedAt?: any;
  } | null>(null);

  // Denomination Save Mutation
  const saveDenomMutation = useMutation({
    mutationFn: (payload: any) => api.saveDenominations(payload),
    onSuccess: (res: any) => {
      setEditedDenomState(null);
      setManualNotesTouched(null);
      queryClient.invalidateQueries({ queryKey: ['denominations'] });
      queryClient.invalidateQueries({ queryKey: ['dailyLedger'] });
      queryClient.invalidateQueries({ queryKey: ['previousDayDenomRequests'] });
      if (res?.pendingApproval) {
        uiAlert(res.message || 'Previous-day denomination request submitted for Main Admin approval.');
      } else {
        uiAlert('Denomination tally successfully saved.');
      }
    },
    onError: (err: any) => {
      uiAlert(err.message || 'Failed to save denominations');
    }
  });

  const { data: prevDayReqData } = useQuery({
    queryKey: ['previousDayDenomRequests', selectedBranchId],
    queryFn: () => api.getPreviousDayDenomRequests({ branchId: selectedBranchId, status: 'PENDING' }),
    enabled: activeTab === 'DENOMINATIONS' && (isAdmin || isBranchAdmin || isManager)
  });

  const reviewPrevDayMutation = useMutation({
    mutationFn: (payload: { id: string; action: 'APPROVE' | 'REJECT'; reviewNotes?: string }) =>
      api.reviewPreviousDayDenomRequest(payload.id, { action: payload.action, reviewNotes: payload.reviewNotes }),
    onSuccess: (_res, vars) => {
      queryClient.invalidateQueries({ queryKey: ['previousDayDenomRequests'] });
      queryClient.invalidateQueries({ queryKey: ['denominations'] });
      queryClient.invalidateQueries({ queryKey: ['dailyLedger'] });
      queryClient.invalidateQueries({ queryKey: ['dashboardMetrics'] });
      uiAlert(vars.action === 'APPROVE' ? 'Previous-day denomination request approved and applied.' : 'Previous-day denomination request rejected.');
    },
    onError: (err: any) => {
      uiAlert(err.message || 'Failed to review previous-day request');
    }
  });

  const reviewDenomMutation = useMutation({
    mutationFn: (payload: { branchId?: string; date: string; staffName: string; sessionNumber?: 1 | 2; action: 'APPROVE' | 'REJECT'; rejectionReason?: string }) =>
      api.reviewStaffDenomination(payload),
    onSuccess: (_res, vars) => {
      queryClient.invalidateQueries({ queryKey: ['denominations'] });
      queryClient.invalidateQueries({ queryKey: ['dailyLedger'] });
      uiAlert(vars.action === 'APPROVE' ? `${vars.staffName} Session #${vars.sessionNumber || 1} handover approved.` : `${vars.staffName} Session #${vars.sessionNumber || 1} handover rejected.`);
    },
    onError: (err: any) => {
      uiAlert(err.message || 'Failed to review staff denomination');
    }
  });

  // Calculate live Vault Physical Cash & Bank
  const physicalCashCounted =
    (denomForm.notes500 * 500) +
    (denomForm.notes200 * 200) +
    (denomForm.notes100 * 100) +
    (denomForm.notes50 * 50) +
    (denomForm.notes20 * 20) +
    (denomForm.notes10 * 10) +
    denomForm.coins;

  const totalVaultCounted = physicalCashCounted + denomForm.sbAcc + denomForm.caAcc;
  const currentSystemCash = denomData?.currentSystemBalance !== undefined
    ? Number(denomData.currentSystemBalance)
    : (!isLedgerPlaceholder ? (ledgerData?.closingBalance ?? 0) : 0);
  const unfrozenClosingBalance = denomData?.unfrozenClosingBalance !== undefined
    ? Number(denomData.unfrozenClosingBalance)
    : currentSystemCash;
  const pendingRecloseNet = Number(denomData?.pendingRecloseNet || 0);
  const postCloseVaultNet = Number(denomData?.postCloseVaultNet || 0);
  const variance = totalVaultCounted - currentSystemCash;
  const isTallied = Math.abs(variance) < 1;

  const isPastDenomDate = Boolean(selectedDate && selectedDate < getIstDateString());
  const canRequestPastDenom = isPastDenomDate && isBranchAdmin && canEdit;
  const canEditPastDenomDirectly = isPastDenomDate && isAdmin && canEdit;
  const canEditDenom = canEdit && (!isPastDenomDate || isAdmin || isBranchAdmin);
  const isVaultClosed = Boolean(denomData?.collectionBreakdown?.vaultClosedAt);
  const isTalliedForReclose = isVaultClosed && Math.abs(totalVaultCounted - unfrozenClosingBalance) < 1;

  const unapprovedStaffInfo = useMemo(() => {
    const savedStaffList: any[] = denomData?.denomination?.staffDenominations || [];
    const expectedMap = denomData?.staffExpectedCollections || {};
    const sessions: Array<{ label: string; staffName: string; sessionNumber: 1 | 2; amount: number; status: string }> = [];

    for (const [normKey, info] of Object.entries<any>(expectedMap)) {
      ([1, 2] as const).forEach((sessNum) => {
        const sessInfo = sessNum === 2 ? info?.session2 : info?.session1;
        const sessAmt = Number(sessInfo?.total || 0);
        const sessCash = Number(sessInfo?.cashTotal ?? sessAmt);
        if (sessAmt === 0 && sessCash >= 0) return;
        const saved = findSavedStaffDenomEntry(savedStaffList, normKey, sessNum);
        if (saved?.approvalStatus !== 'APPROVED') {
          sessions.push({
            label: `${info.staffName} (S${sessNum})`,
            staffName: info.staffName,
            sessionNumber: sessNum,
            amount: sessAmt,
            status: saved?.approvalStatus || 'NOT SUBMITTED'
          });
        }
      });
    }

    const totalUnapproved = sessions.reduce((s, x) => s + x.amount, 0);
    return { sessions, totalUnapproved };
  }, [denomData]);

  // Pre-vault-close system balance includes unapproved staff collections; after vault close they roll out to tomorrow.
  const netVarianceExcludingUnapproved = isVaultClosed
    ? (variance > 0 ? Math.max(0, variance - unapprovedStaffInfo.totalUnapproved) : variance)
    : variance + unapprovedStaffInfo.totalUnapproved;
  const isExactUnapprovedMatch =
    unapprovedStaffInfo.sessions.length > 0 &&
    !isTallied &&
    ((!isVaultClosed && variance < 0 && Math.abs(variance + unapprovedStaffInfo.totalUnapproved) < 1) ||
      (isVaultClosed && variance > 0 && Math.abs(variance - unapprovedStaffInfo.totalUnapproved) < 1));

  const suggestedVarianceNote = useMemo(() => {
    const { sessions, totalUnapproved } = unapprovedStaffInfo;
    const listText = sessions.map((x) => `${x.label} ₹${x.amount.toLocaleString('en-IN')} (${x.status})`).join(', ');
    if (sessions.length > 0 && !isTallied) {
      if (!isVaultClosed && variance < 0 && Math.abs(variance + totalUnapproved) < 1) {
        return `Unapproved staff handover(s) not submitted/approved: ${listText} — matches ₹${Math.abs(variance).toLocaleString('en-IN')} variance.`;
      }
      if (!isVaultClosed) {
        const remSigned = variance + totalUnapproved;
        const remAbs = Math.abs(remSigned);
        return `Unapproved staff handover(s): ${listText}. Remaining ₹${remAbs.toLocaleString('en-IN')} ${remSigned < 0 ? 'uncounted / lower' : 'higher'} in vault count.`;
      }
      if (variance > 0 && Math.abs(variance - totalUnapproved) < 1) {
        return `Counted cash includes unapproved staff rollover (${listText}) that moved to tomorrow because S1/S2 was not approved.`;
      }
      return `Unapproved staff rollover: ${listText}. Vault variance: ₹${Math.abs(variance).toLocaleString('en-IN')} (${variance > 0 ? 'higher' : 'lower'}).`;
    }
    if (!isTallied) {
      return `Vault tally variance of ₹${Math.abs(variance).toLocaleString('en-IN')} (${variance > 0 ? 'higher' : 'lower'} than system balance).`;
    }
    if (sessions.length > 0) {
      return `Unapproved staff handover(s) carried to tomorrow: ${listText}.`;
    }
    return '';
  }, [unapprovedStaffInfo, isTallied, isVaultClosed, variance]);

  const isUserEditingNotes = Boolean(
    manualNotesTouched && manualNotesTouched.base === baseDenomForm && manualNotesTouched.touched
  );
  const displayedNotes = useMemo(() => {
    if (editedDenomState && editedDenomState.base === baseDenomForm && isUserEditingNotes) {
      return editedDenomState.form.notes;
    }
    const baseNote = isAutoVarianceNote(baseDenomForm.notes) ? suggestedVarianceNote : baseDenomForm.notes;
    if (editedDenomState && editedDenomState.base === baseDenomForm) {
      return isAutoVarianceNote(editedDenomState.form.notes) ? suggestedVarianceNote : editedDenomState.form.notes;
    }
    return baseNote;
  }, [editedDenomState, baseDenomForm, isUserEditingNotes, suggestedVarianceNote]);

  const handleSaveDenominations = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (isPastDenomDate && !isAdmin && !isBranchAdmin) {
      uiAlert('Locked: Only Branch Admin (with Main Admin approval) or Main Admin can submit/resubmit previous-day denominations.');
      return;
    }
    if (isConsolidated || !selectedBranchId || isDenomLoading || isLedgerLoading) return;

    const hasUnapproved = unapprovedStaffInfo.sessions.length > 0;
    const hasVariance = !(isTallied || isTalliedForReclose);

    if (hasUnapproved || hasVariance) {
      setSaveConfirmModal({
        reasonInput: (displayedNotes || '').trim() || suggestedVarianceNote,
        certifyVault: hasUnapproved
      });
      return;
    }

    const compareExpectedCash = isTalliedForReclose ? unfrozenClosingBalance : currentSystemCash;
    const ok = await uiConfirm({
      title: isVaultClosed ? 'Re-Save & Certify Daily Denomination?' : 'Save & Certify Daily Denomination?',
      subtitle: `${selectedBranch?.name || 'Branch'} • ${selectedDate}`,
      message: `${isVaultClosed ? 'Vault denomination is already closed for this date. Confirm updating Vault Close to now' : 'Confirm saving'} physical vault tally: Total Counted ₹${totalVaultCounted.toLocaleString('en-IN')} vs System Balance ₹${compareExpectedCash.toLocaleString('en-IN')} (0 Variance).`,
      tone: 'warning',
      confirmLabel: isVaultClosed ? 'Yes, Re-Save Tally' : 'Yes, Save & Certify'
    });
    if (!ok) return;

    saveDenomMutation.mutate({
      branchId: selectedBranchId,
      date: selectedDate,
      vaultOnly: true,
      ...(isVaultClosed ? { recloseVault: true } : {}),
      ...denomForm,
      notes: displayedNotes
    });
  };

  const handleConfirmSaveDenominations = () => {
    if (!saveConfirmModal || !selectedBranchId) return;
    const cleanedReason = saveConfirmModal.reasonInput.trim();
    setDenomForm((prev) => ({ ...prev, notes: cleanedReason }));
    saveDenomMutation.mutate({
      branchId: selectedBranchId,
      date: selectedDate,
      vaultOnly: true,
      ...(isVaultClosed ? { recloseVault: true } : {}),
      ...(saveConfirmModal.certifyVault ? { certifyVault: true } : {}),
      ...denomForm,
      notes: cleanedReason
    });
    setSaveConfirmModal(null);
  };

  // Partner Cash Flow Mutation (Add / Withdraw from Branch Cash Balance)
  const entryMutation = useMutation({
    mutationFn: (newTx: any) => api.createCashbookEntry(newTx),
    onSuccess: () => {
      invalidateLedgerAndDashboardQueries(queryClient, [['partners'], ['partnerOptions']]);
      setIsEntryModalOpen(false);
      setPartnerFormData({
        type: 'CREDIT',
        partnerId: '',
        partnerName: '',
        reasonPreset: 'PARTNER CAPITAL CONTRIBUTION',
        customCategory: '',
        amount: '',
        vNo: '',
        description: ''
      });
    },
    onError: (err: any) => {
      uiAlert(err.message || 'Failed to record partner cash entry');
    }
  });

  const handleEntrySubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isConsolidated) {
      uiAlert('Please select a specific branch before recording Partner Cash entries.');
      return;
    }
    if (!partnerFormData.partnerName.trim()) {
      uiAlert('Please enter the Partner / Owner name.');
      return;
    }
    const parsedAmt = parseFloat(partnerFormData.amount);
    if (!Number.isFinite(parsedAmt) || parsedAmt <= 0) {
      uiAlert('Please enter a valid positive amount greater than zero.');
      return;
    }
    if (partnerFormData.reasonPreset === 'OTHER' && !partnerFormData.customCategory.trim()) {
      uiAlert('Please specify a custom purpose / category.');
      return;
    }
    const cat = partnerFormData.reasonPreset === 'OTHER'
      ? partnerFormData.customCategory.trim().toUpperCase()
      : partnerFormData.reasonPreset;

    const partnerPrefix = partnerFormData.partnerName.trim() ? `[Partner: ${partnerFormData.partnerName.trim()}] ` : '';
    const fullDesc = `${partnerPrefix}${partnerFormData.description.trim()}`.trim();

    const prefix = partnerFormData.type === 'DEBIT' ? 'PTR' : 'PTS';
    const autoVoucherNo = `${prefix}-${selectedDate.replace(/-/g, '').slice(2)}-${String(partnerTransactions.length + 1).padStart(2, '0')}`;
    const voucherNo = partnerFormData.vNo.trim() || autoVoucherNo;

    const derivedPurpose =
      partnerFormData.type === 'CREDIT'
        ? 'CAPITAL_CONTRIBUTION'
        : /profit|dividend/i.test(cat)
          ? 'PROFIT_PAYOUT'
          : /reliev|exit|settlement/i.test(cat)
            ? 'PARTNER_RELIEVING_SETTLEMENT'
            : 'CAPITAL_WITHDRAWAL';

    entryMutation.mutate({
      type: partnerFormData.type,
      accountType: 'CASH',
      category: cat,
      amount: parseFloat(partnerFormData.amount),
      vNo: voucherNo,
      description: fullDesc,
      transactionDate: selectedDate,
      branchId: selectedBranchId,
      partnerId: partnerFormData.partnerId || undefined,
      partnerName: partnerFormData.partnerName.trim(),
      partnerPurpose: derivedPurpose
    });
  };

  // Date stepper
  const handleShiftDate = (days: number) => {
    const [y, m, d] = selectedDate.split('-').map(Number);
    const dateObj = new Date(y, m - 1, d + days);
    const newY = dateObj.getFullYear();
    const newM = String(dateObj.getMonth() + 1).padStart(2, '0');
    const newD = String(dateObj.getDate()).padStart(2, '0');
    setSelectedDate(`${newY}-${newM}-${newD}`);
  };

  // Excel Export Handler for Cashbook & Vault Tally Workbook
  const handleExportCashbook = async () => {
    try {
      setIsExporting(true);
      const token = authStorage.getToken();
      const searchParams = new URLSearchParams();
      if (token) searchParams.append('token', token);
      if (selectedBranchId) searchParams.append('branchId', selectedBranchId);
      if (selectedDate) searchParams.append('date', selectedDate);

      const res = await fetch(`${API_BASE}/cashbook/export?${searchParams.toString()}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {}
      });

      if (!res.ok) {
        const errorJson = await res.json().catch(() => ({}));
        throw new Error(errorJson.message || `Download failed with status ${res.status}`);
      }

      const blob = await res.blob();
      const disposition = res.headers.get('content-disposition');
      const branchCode = selectedBranch?.code || (selectedBranchId ? 'BRANCH' : 'ALL');
      let filename = `VIGO_Cashbook_${branchCode}_${selectedDate}.xlsx`;
      if (disposition && disposition.includes('filename=')) {
        const match = disposition.match(/filename="?([^";]+)"?/);
        if (match && match[1]) filename = match[1];
      }

      const blobUrl = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(blobUrl);
    } catch (err: any) {
      uiAlert(`Cashbook Export Failed: ${err.message || 'Please check your connection and try again.'}`);
    } finally {
      setIsExporting(false);
    }
  };

  // Excel Export Handler for Take to Cover Register
  const handleExportTakeToCover = async () => {
    try {
      setIsExporting(true);
      const token = authStorage.getToken();
      const searchParams = new URLSearchParams();
      if (selectedBranchId) searchParams.append('branchId', selectedBranchId);
      if (takeToCoverSearch.trim()) searchParams.append('search', takeToCoverSearch.trim());

      const res = await fetch(`${API_BASE}/cashbook/take-to-cover/export?${searchParams.toString()}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {}
      });

      if (!res.ok) {
        const errorJson = await res.json().catch(() => ({}));
        throw new Error(errorJson.message || `Download failed with status ${res.status}`);
      }

      const blob = await res.blob();
      const disposition = res.headers.get('content-disposition');
      const branchCode = selectedBranch?.code || (selectedBranchId ? 'BRANCH' : 'ALL');
      let filename = `VIGO_TakeToCover_${branchCode}_${getIstDateString()}.xlsx`;
      if (disposition && disposition.includes('filename=')) {
        const match = disposition.match(/filename="?([^";]+)"?/);
        if (match && match[1]) filename = match[1];
      }

      const blobUrl = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(blobUrl);
    } catch (err: any) {
      uiAlert(`Take to Cover Export Failed: ${err.message || 'Please check your connection and try again.'}`);
    } finally {
      setIsExporting(false);
    }
  };

  const handleExportCashBankNotes = async () => {
    try {
      setIsExporting(true);
      const token = authStorage.getToken();
      const searchParams = new URLSearchParams();
      if (selectedBranchId) searchParams.append('branchId', selectedBranchId);
      if (cashBankSearch.trim()) searchParams.append('search', cashBankSearch.trim());

      const res = await fetch(`${API_BASE}/cashbook/cash-bank-notes/export?${searchParams.toString()}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {}
      });

      if (!res.ok) {
        const errorJson = await res.json().catch(() => ({}));
        throw new Error(errorJson.message || `Download failed with status ${res.status}`);
      }

      const blob = await res.blob();
      const disposition = res.headers.get('content-disposition');
      const branchCode = selectedBranch?.code || (selectedBranchId ? 'PP' : 'ALL');
      let filename = `Vigo_CashBankNotes_${branchCode}_${getIstDateString()}.xlsx`;
      if (disposition && disposition.includes('filename=')) {
        const match = disposition.match(/filename="?([^";]+)"?/);
        if (match && match[1]) filename = match[1];
      }

      const blobUrl = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(blobUrl);
    } catch (err: any) {
      uiAlert(`Cash <-> Bank Notes Export Failed: ${err.message || 'Please check your connection and try again.'}`);
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-black text-stone-900 tracking-tight">
            {activeTab === 'DENOMINATIONS'
              ? 'Denomination Counter & Tally'
              : activeTab === 'TAKE_TO_COVER'
                ? 'Take to Cover Amount'
                : activeTab === 'CASH_BANK_NOTES'
                  ? 'Cash <-> Bank Notes'
                  : 'Cashbook & General Ledger'}
          </h2>
          <p className="text-xs text-stone-500 font-medium mt-0.5">
            {activeTab === 'DENOMINATIONS'
              ? 'Physical vault cash counting, staff handover approvals, and daily branch tally verification'
              : activeTab === 'TAKE_TO_COVER'
                ? 'Standalone branch memo register for incoming credits and taken debits — kept separate from Cashbook Balance, Vault Tally, Loans, and Reports'
                : activeTab === 'CASH_BANK_NOTES'
                  ? 'Unlinked Cash <-> Bank handover memo log capturing live Cash Vault and Bank/CA balances at entry time'
                  : 'Double-entry financial journal tracking physical vault cash, collections, loan disbursements, and bank transactions'}
          </p>
        </div>

        {/* Global Action / Date / New Journal Entry (changes cleanly for Take to Cover & Cash-Bank Notes tabs) */}
        <div className="flex flex-wrap items-center gap-2.5">
          {activeTab === 'TAKE_TO_COVER' ? (
            <>
              {canCreate && !isConsolidated && (
                <button
                  onClick={() => setTakeToCoverAddSignal((n) => n + 1)}
                  className="inline-flex items-center gap-2 px-3.5 py-2 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] text-white rounded-xl text-xs font-bold shadow-md shadow-emerald-950/20 hover:from-emerald-600 hover:to-[#1f6337] transition cursor-pointer"
                  title="Add a new Take to Cover entry"
                >
                  <Plus className="w-4 h-4" />
                  <span>Add Take to Cover</span>
                </button>
              )}

              <button
                onClick={handleExportTakeToCover}
                disabled={isExporting}
                className="inline-flex items-center gap-2 px-3.5 py-2 bg-gradient-to-r from-emerald-800 to-stone-900 text-emerald-200 hover:text-white border border-emerald-700/60 rounded-xl text-xs font-bold shadow-md shadow-stone-900/20 hover:from-emerald-700 hover:to-stone-800 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                title="Export Take to Cover register to Excel"
              >
                {isExporting ? (
                  <Loader2 className="w-4 h-4 animate-spin text-emerald-400" />
                ) : (
                  <FileSpreadsheet className="w-4 h-4 text-emerald-400" />
                )}
                <span>{isExporting ? 'Exporting...' : 'Export Take to Cover'}</span>
              </button>
            </>
          ) : activeTab === 'CASH_BANK_NOTES' ? (
            <>
              {canCreate && !isConsolidated && (
                <button
                  onClick={() => setCashBankAddSignal((n) => n + 1)}
                  className="inline-flex items-center gap-2 px-3.5 py-2 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] text-white rounded-xl text-xs font-bold shadow-md shadow-emerald-950/20 hover:from-emerald-600 hover:to-[#1f6337] transition cursor-pointer"
                  title="Log a new Cash <-> Bank note"
                >
                  <Plus className="w-4 h-4" />
                  <span>Log Cash ↔ Bank Note</span>
                </button>
              )}

              <button
                onClick={handleExportCashBankNotes}
                disabled={isExporting}
                className="inline-flex items-center gap-2 px-3.5 py-2 bg-gradient-to-r from-emerald-800 to-stone-900 text-emerald-200 hover:text-white border border-emerald-700/60 rounded-xl text-xs font-bold shadow-md shadow-stone-900/20 hover:from-emerald-700 hover:to-stone-800 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                title="Export Cash <-> Bank Notes log to Excel"
              >
                {isExporting ? (
                  <Loader2 className="w-4 h-4 animate-spin text-emerald-400" />
                ) : (
                  <FileSpreadsheet className="w-4 h-4 text-emerald-400" />
                )}
                <span>{isExporting ? 'Exporting...' : 'Export Cash-Bank Notes'}</span>
              </button>
            </>
          ) : (
            <>
              {/* Date Selector */}
              <div className="flex items-center bg-[#ffffff] border border-[#cde0d3] rounded-2xl p-1 shadow-xs">
                <button
                  onClick={() => handleShiftDate(-1)}
                  className="p-1.5 text-stone-500 hover:text-stone-900 hover:bg-[#edf5ef] rounded-xl transition cursor-pointer"
                  title="Previous day"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <div className="flex items-center gap-1.5 px-2">
                  <Calendar className="w-3.5 h-3.5 text-amber-700" />
                  <input
                    type="date"
                    value={selectedDate}
                    onChange={(e) => setSelectedDate(e.target.value)}
                    className="bg-transparent text-xs font-bold text-stone-900 focus:outline-none cursor-pointer"
                  />
                </div>
                <button
                  onClick={() => handleShiftDate(1)}
                  className="p-1.5 text-stone-500 hover:text-stone-900 hover:bg-[#edf5ef] rounded-xl transition cursor-pointer"
                  title="Next day"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Navigation Tabs Bar with Right-Corner Export Action */}
      <div className="flex flex-wrap items-center justify-between gap-3 -mt-1 pb-3 border-b border-[#dcebe0]">
        <div className="flex items-center gap-2 overflow-x-auto">
          <button
            onClick={() => handleTabChange('DAILY_LEDGER')}
            className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition whitespace-nowrap cursor-pointer ${activeTab === 'DAILY_LEDGER'
                ? 'bg-[#1f6337] text-white border border-emerald-800/60 shadow-xs'
                : 'bg-white border border-[#cde0d3] text-stone-600 hover:bg-[#edf5ef]'
              }`}
          >
            <FileSpreadsheet className="w-4 h-4 text-amber-500" />
            <span>Daily Ledger Cashbook (Double-Entry)</span>
          </button>

          <button
            onClick={() => handleTabChange('DENOMINATIONS')}
            className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition whitespace-nowrap cursor-pointer ${activeTab === 'DENOMINATIONS'
                ? 'bg-[#1f6337] text-white border border-emerald-800/60 shadow-xs'
                : 'bg-white border border-[#cde0d3] text-stone-600 hover:bg-[#edf5ef]'
              }`}
          >
            <Coins className="w-4 h-4 text-amber-500" />
            <span>Denomination Counter & Tally</span>
          </button>

          <button
            onClick={() => handleTabChange('TAKE_TO_COVER')}
            className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition whitespace-nowrap cursor-pointer ${activeTab === 'TAKE_TO_COVER'
                ? 'bg-[#1f6337] text-white border border-emerald-800/60 shadow-xs'
                : 'bg-white border border-[#cde0d3] text-stone-600 hover:bg-[#edf5ef]'
              }`}
          >
            <ClipboardList className="w-4 h-4 text-amber-500" />
            <span>Take to Cover Amount</span>
          </button>

          <button
            onClick={() => handleTabChange('CASH_BANK_NOTES')}
            className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition whitespace-nowrap cursor-pointer ${activeTab === 'CASH_BANK_NOTES'
                ? 'bg-[#1f6337] text-white border border-emerald-800/60 shadow-xs'
                : 'bg-white border border-[#cde0d3] text-stone-600 hover:bg-[#edf5ef]'
              }`}
          >
            <ArrowLeftRight className="w-4 h-4 text-amber-500" />
            <span>Cash ↔ Bank Notes</span>
          </button>
        </div>

        {/* Right Corner: Export Cashbook Button (Ledger & Denom tabs only) */}
        {activeTab !== 'TAKE_TO_COVER' && activeTab !== 'CASH_BANK_NOTES' && (
          <button
            onClick={handleExportCashbook}
            disabled={isExporting}
            className="inline-flex items-center gap-2 px-3.5 py-2 bg-gradient-to-r from-emerald-800 to-stone-900 text-emerald-200 hover:text-white border border-emerald-700/60 rounded-xl text-xs font-bold shadow-md shadow-stone-900/20 hover:from-emerald-700 hover:to-stone-800 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            title="Export full double-entry statement, physical vault denomination tally, and detailed registers to Excel"
          >
            {isExporting ? (
              <Loader2 className="w-4 h-4 animate-spin text-emerald-400" />
            ) : (
              <FileSpreadsheet className="w-4 h-4 text-emerald-400" />
            )}
            <span>{isExporting ? 'Exporting...' : 'Export Cashbook'}</span>
          </button>
        )}
      </div>

      {/* ======================================================== */}
      {/* 1. DAILY DOUBLE-ENTRY CASHBOOK LEDGER VIEW               */}
      {/* ======================================================== */}
      {activeTab === 'DAILY_LEDGER' && (
        <div className="space-y-6">
          {/* Daily KPI Summary Cards */}
          {(isLedgerLoading && !ledgerData) || isLedgerPlaceholder ? (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <GlassStatCardSkeleton count={4} variant="metric" />
            </div>
          ) : (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div className="glass-card p-4 rounded-2xl">
                <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Opening Balance</p>
                <p className="text-xl font-black text-stone-900 dark:text-white mt-0.5">
                  ₹{(ledgerData?.openingBalance || 0).toLocaleString('en-IN')}
                </p>
                <span className="text-[10px] text-stone-500 font-medium">Brought forward from previous day</span>
              </div>

              <div className="glass-card p-4 rounded-2xl">
                <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Total Inflows (Credits)</p>
                <p className="text-xl font-black text-emerald-700 dark:text-emerald-400 mt-0.5">
                  ₹{(ledgerData?.summary?.totalCredits || 0).toLocaleString('en-IN')}
                </p>
                <span className="text-[10px] text-emerald-800 dark:text-emerald-300 font-semibold">Collections & receipts</span>
              </div>

              <div className="glass-card p-4 rounded-2xl">
                <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">Total Outflows (Debits)</p>
                <p className="text-xl font-black text-rose-700 dark:text-rose-400 mt-0.5">
                  ₹{(ledgerData?.summary?.totalDebits || 0).toLocaleString('en-IN')}
                </p>
                <span className="text-[10px] text-rose-800 dark:text-rose-300 font-semibold">Disbursements & expenses</span>
              </div>

              <div className="glass-card p-4 rounded-2xl">
                <p className="text-[10px] font-bold text-stone-500 dark:text-stone-300 uppercase tracking-wider">Closing Cash Balance</p>
                <p className="text-xl font-black text-[#164b29] dark:text-white mt-0.5">
                  {isLedgerPlaceholder ? '...' : `₹${(ledgerData?.closingBalance || 0).toLocaleString('en-IN')}`}
                </p>
                <span className="text-[10px] text-amber-800 dark:text-stone-300 font-semibold">Physical vault cash in safe</span>
              </div>
            </div>
          )}

          {/* Double Entry Side-by-Side Table (Receipts vs Payments) */}
          <div className="glass-card rounded-2xl overflow-hidden">
            <div className="p-4 bg-[#edf5ef] border-b border-[#cde0d3] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="w-4 h-4 text-amber-800" />
                <h3 className="text-sm font-black text-stone-900">
                  Daily Cashbook Statement — {selectedDate} ({ledgerData?.branchName || selectedBranch?.name || 'All Branches'})
                </h3>
              </div>
              <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-black ${ledgerData?.summary?.isTallied
                  ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                  : 'bg-amber-100 text-amber-900 border border-amber-300'
                }`}>
                {ledgerData?.summary?.isTallied ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Double-Entry Balanced (₹{(ledgerData?.summary?.totalReceiptsSide || 0).toLocaleString('en-IN')})</span>
                  </>
                ) : (
                  <>
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                    <span>Unbalanced Variance</span>
                  </>
                )}
              </span>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-[#cde0d3]">
              {/* Receipts / Credits (Inflows) */}
              <div className="p-4 space-y-3">
                <div className="flex items-center justify-between border-b border-[#dcebe0] pb-2">
                  <h4 className="text-xs font-black uppercase tracking-wider text-emerald-900 flex items-center gap-1.5">
                    <ArrowDownRight className="w-4 h-4 text-emerald-600" />
                    <span>Receipts / Credits (Inflows)</span>
                  </h4>
                  <span className="text-xs font-bold text-stone-500">Amount (₹)</span>
                </div>

                <div className="space-y-2 text-xs">
                  {/* Opening Balance Row */}
                  <div className="flex items-center justify-between p-2.5 rounded-xl bg-[#f5faf6] dark:bg-[#173122] border border-[#dcebe0] dark:border-[#244733]">
                    <div>
                      <span className="font-bold text-stone-900 dark:text-white block">OPENING BALANCE</span>
                      <span className="text-[10px] text-stone-500 dark:text-stone-300 font-medium">Brought forward cash in safe</span>
                    </div>
                    <span className="font-black text-stone-900 dark:text-white text-sm">
                      ₹{(ledgerData?.openingBalance || 0).toLocaleString('en-IN')}
                    </span>
                  </div>

                  {/* Individual Inflow Entries */}
                  {ledgerData?.credits?.length > 0 ? (
                    ledgerData.credits.map((cr: any, idx: number) => {
                      const isRouteCollection = cr.category === 'ROUTE_COLLECTION';
                      const carriedAmt = Number(cr.carriedOverFromPrevDayAmount || 0);
                      const carriedCnt = Number(cr.carriedOverFromPrevDayCount || 0);
                      const directCaAmt = Number(cr.directOfficeCaAmount || 0);
                      const directCaCnt = Number(cr.directOfficeCaCount || 0);
                      const todayAmt = Number(cr.todayCollectionsAmount ?? (cr.amount || 0));
                      const todayCnt = Number(cr.todayCollectionsCount ?? (ledgerData?.payments?.filter((p: any) => !p.isCarriedOverFromPrevDay).length || 0));
                      return (
                        <div key={idx} className="space-y-1.5">
                          <div
                            onClick={isRouteCollection ? () => setCollectionBreakdownOpen((o) => !o) : undefined}
                            className={`group flex items-center justify-between p-2.5 rounded-xl bg-white dark:bg-[#0d1d14] border border-[#dcebe0] dark:border-[#244733] hover:bg-[#edf5ef] dark:hover:bg-[#163322] transition ${isRouteCollection ? 'cursor-pointer' : ''}`}
                          >
                            <div className="flex-1 pr-3">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="font-bold text-stone-900 dark:text-stone-100 uppercase flex items-center gap-1.5">
                                  <span>{cr.particulars}</span>
                                  {isRouteCollection && (
                                    collectionBreakdownOpen
                                      ? <ChevronDown className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-300" />
                                      : <ChevronRight className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-300" />
                                  )}
                                </span>
                                {cr.vNo && (
                                  <span title={cr.vNo} className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800 font-bold">
                                    #{formatLoanVoucherDisplay(cr.vNo)}
                                  </span>
                                )}
                                {isRouteCollection && carriedAmt > 0 && (
                                  <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/50 text-amber-900 dark:text-amber-300 border border-amber-300 dark:border-amber-700 font-bold">
                                    Incl. ₹{carriedAmt.toLocaleString('en-IN')} Yesterday Carryover
                                  </span>
                                )}
                                {isRouteCollection && directCaAmt > 0 && (
                                  <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-950/50 text-indigo-900 dark:text-indigo-200 border border-indigo-300 dark:border-indigo-700 font-bold">
                                    Direct Office CA: ₹{directCaAmt.toLocaleString('en-IN')} ({directCaCnt})
                                  </span>
                                )}
                              </div>
                              <span title={cr.details || cr.category} className="text-[10px] text-stone-500 dark:text-stone-400 font-medium">
                                {formatLoanNumbersInText(cr.details) || cr.category}
                                {isRouteCollection ? ' • Click to view Carryover vs Today split' : ''}
                              </span>
                            </div>
                            <span className="font-black text-emerald-700 dark:text-emerald-400 text-sm whitespace-nowrap">
                              ₹{cr.amount?.toLocaleString('en-IN')}
                            </span>
                          </div>

                          {isRouteCollection && collectionBreakdownOpen && (
                            <div className={`grid grid-cols-1 ${directCaCnt > 0 ? 'sm:grid-cols-3' : 'sm:grid-cols-2'} gap-2 pl-3`}>
                              <button
                                type="button"
                                onClick={() => handleSelectLedgerCollectionSplit('CARRIED_IN')}
                                className={`flex items-center justify-between p-2.5 rounded-xl bg-amber-50/90 hover:bg-amber-100 dark:bg-amber-950/30 dark:hover:bg-amber-950/50 border text-left transition cursor-pointer ${
                                  ledgerCollectionSplit === 'CARRIED_IN'
                                    ? 'border-amber-600 ring-2 ring-amber-400/70'
                                    : 'border-amber-300 dark:border-amber-800'
                                }`}
                              >
                                <div>
                                  <div className="text-[11px] font-black text-amber-950 dark:text-amber-200">
                                    Yesterday After-Close / Unsubmitted
                                  </div>
                                  <div className="text-[10px] text-amber-800 dark:text-amber-300 font-semibold">
                                    {carriedCnt} receipt{carriedCnt === 1 ? '' : 's'} • View Below ↓
                                  </div>
                                </div>
                                <span className="font-mono font-black text-xs text-amber-900 dark:text-amber-200">
                                  ₹{carriedAmt.toLocaleString('en-IN')}
                                </span>
                              </button>

                              <button
                                type="button"
                                onClick={() => handleSelectLedgerCollectionSplit('TODAY')}
                                className={`flex items-center justify-between p-2.5 rounded-xl bg-emerald-50/90 hover:bg-emerald-100 dark:bg-emerald-950/30 dark:hover:bg-emerald-950/50 border text-left transition cursor-pointer ${
                                  ledgerCollectionSplit === 'TODAY'
                                    ? 'border-emerald-600 ring-2 ring-emerald-400/70'
                                    : 'border-emerald-300 dark:border-emerald-800'
                                }`}
                              >
                                <div>
                                  <div className="text-[11px] font-black text-emerald-950 dark:text-emerald-200">
                                    Today Collections
                                  </div>
                                  <div className="text-[10px] text-emerald-800 dark:text-emerald-300 font-semibold">
                                    {todayCnt} receipt{todayCnt === 1 ? '' : 's'} • View Below ↓
                                  </div>
                                </div>
                                <span className="font-mono font-black text-xs text-emerald-800 dark:text-emerald-300">
                                  ₹{todayAmt.toLocaleString('en-IN')}
                                </span>
                              </button>

                              {directCaCnt > 0 && (
                                <button
                                  type="button"
                                  onClick={() => handleSelectLedgerCollectionSplit('DIRECT_CA')}
                                  className={`flex items-center justify-between p-2.5 rounded-xl bg-indigo-50/90 hover:bg-indigo-100 dark:bg-indigo-950/30 dark:hover:bg-indigo-950/50 border text-left transition cursor-pointer ${
                                    ledgerCollectionSplit === 'DIRECT_CA'
                                      ? 'border-indigo-600 ring-2 ring-indigo-400/70'
                                      : 'border-indigo-300 dark:border-indigo-800'
                                  }`}
                                >
                                  <div>
                                    <div className="text-[11px] font-black text-indigo-950 dark:text-indigo-200">
                                      Direct Office CA (No Staff Handover)
                                    </div>
                                    <div className="text-[10px] text-indigo-800 dark:text-indigo-300 font-semibold">
                                      {directCaCnt} receipt{directCaCnt === 1 ? '' : 's'} • View Below ↓
                                    </div>
                                  </div>
                                  <span className="font-mono font-black text-xs text-indigo-800 dark:text-indigo-200">
                                    ₹{directCaAmt.toLocaleString('en-IN')}
                                  </span>
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })
                  ) : (
                    <div className="text-center py-6 text-stone-400 font-medium">
                      No additional receipts recorded for this date.
                    </div>
                  )}
                </div>

                {/* Subtotal Credits */}
                <div className="flex items-center justify-between p-3 rounded-xl bg-[#edf5ef] dark:bg-[#163322] border border-[#cde0d3] dark:border-[#244733] font-black text-xs text-[#164b29] dark:text-amber-300 mt-4">
                  <span>TOTAL RECEIPTS SIDE (Opening + Inflows)</span>
                  <span className="text-sm text-emerald-800 dark:text-emerald-400">
                    ₹{(ledgerData?.summary?.totalReceiptsSide || (ledgerData?.openingBalance + ledgerData?.summary?.totalCredits) || 0).toLocaleString('en-IN')}
                  </span>
                </div>
              </div>

              {/* Payments / Debits (Outflows) */}
              <div className="p-4 space-y-3">
                <div className="flex items-center justify-between border-b border-[#dcebe0] dark:border-[#244733] pb-2">
                  <h4 className="text-xs font-black uppercase tracking-wider text-rose-900 dark:text-rose-400 flex items-center gap-1.5">
                    <ArrowUpRight className="w-4 h-4 text-rose-600 dark:text-rose-400" />
                    <span>Payments / Debits (Outflows)</span>
                  </h4>
                  <span className="text-xs font-bold text-stone-500 dark:text-stone-400">Amount (₹)</span>
                </div>

                <div className="space-y-2 text-xs">
                  {/* Individual Outflow Entries */}
                  {ledgerData?.debits?.length > 0 ? (
                    ledgerData.debits.map((db: any, idx: number) => {
                      return (
                        <div key={idx} className="group flex items-center justify-between p-2.5 rounded-xl bg-white dark:bg-[#0d1d14] border border-[#dcebe0] dark:border-[#244733] hover:bg-[#edf5ef] dark:hover:bg-[#163322] transition">
                          <div className="flex-1 pr-3">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-bold text-stone-900 dark:text-stone-100 block uppercase">{db.particulars}</span>
                              {db.vNo && (
                                <span title={db.vNo} className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-300 border border-stone-200 dark:border-stone-700 font-bold">
                                  #{formatLoanVoucherDisplay(db.vNo)}
                                </span>
                              )}
                            </div>
                            <span title={db.details || db.category} className="text-[10px] text-stone-500 dark:text-stone-400 font-medium">{formatLoanNumbersInText(db.details) || db.category}</span>
                          </div>
                          <span className="font-black text-rose-700 dark:text-rose-400 text-sm whitespace-nowrap">
                            ₹{db.amount?.toLocaleString('en-IN')}
                          </span>
                        </div>
                      );
                    })
                  ) : (
                    <div className="text-center py-6 text-stone-400 font-medium">
                      No debits or disbursements recorded on this date.
                    </div>
                  )}

                  {/* Closing Balance Row */}
                  <div className="flex items-center justify-between p-2.5 rounded-xl bg-[#f5faf6] dark:bg-[#173122] border border-[#dcebe0] dark:border-[#244733]">
                    <div>
                      <span className="font-bold text-[#164b29] dark:text-white block">CLOSING BALANCE</span>
                      <span className="text-[10px] text-stone-500 dark:text-stone-300 font-medium">Physical cash in office vault / safe</span>
                    </div>
                    <span className="font-black text-[#164b29] dark:text-white text-sm">
                      ₹{(ledgerData?.closingBalance || 0).toLocaleString('en-IN')}
                    </span>
                  </div>
                </div>

                {/* Subtotal Debits */}
                <div className="flex items-center justify-between p-3 rounded-xl bg-[#edf5ef] dark:bg-[#163322] border border-[#cde0d3] dark:border-[#244733] font-black text-xs text-[#164b29] dark:text-amber-300 mt-4">
                  <span>TOTAL PAYMENTS SIDE (Outflows + Closing)</span>
                  <span className="text-sm text-stone-900 dark:text-white">
                    ₹{(ledgerData?.summary?.totalPaymentsSide || (ledgerData?.summary?.totalDebits + ledgerData?.closingBalance) || 0).toLocaleString('en-IN')}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* ======================================================== */}
          {/* SUPPORTING TRANSACTION REGISTERS & DETAILED TABLES       */}
          {/* ======================================================== */}
          <div className="space-y-4 pt-2">
            {/* Registers Header & Filter Bar */}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 p-4 bg-[#f2f8f4] dark:bg-[#112419] rounded-2xl border border-[#cde0d3] dark:border-[#244733]">
              <div>
                <h3 className="text-sm font-black text-stone-900 dark:text-stone-100 flex items-center gap-2">
                  <Layers className="w-4 h-4 text-amber-700" />
                  <span>Transaction Registers & Supporting Records</span>
                </h3>
                <p className="text-[11px] text-stone-500 dark:text-stone-400 mt-0.5">
                  Direct itemized ledger registers for {selectedDate} (No external navigation required)
                </p>
              </div>

              {/* Sub-Tabs Switcher */}
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  onClick={() => setDetailTab('ALL')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                    detailTab === 'ALL'
                      ? 'bg-[#1f6337] text-white border border-emerald-800/60 shadow-xs'
                      : 'bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] text-stone-700 dark:text-stone-300 hover:bg-[#edf5ef]'
                  }`}
                >
                  All Records
                </button>
                <button
                  type="button"
                  onClick={() => setDetailTab('COLLECTIONS')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer flex items-center gap-1.5 ${
                    detailTab === 'COLLECTIONS'
                      ? 'bg-[#1f6337] text-white border border-emerald-800/60 shadow-xs'
                      : 'bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] text-stone-700 dark:text-stone-300 hover:bg-[#edf5ef]'
                  }`}
                >
                  <Coins className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Collections ({ledgerData?.payments?.length || 0})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDetailTab('DISBURSEMENTS')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer flex items-center gap-1.5 ${
                    detailTab === 'DISBURSEMENTS'
                      ? 'bg-[#1f6337] text-white border border-emerald-800/60 shadow-xs'
                      : 'bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] text-stone-700 dark:text-stone-300 hover:bg-[#edf5ef]'
                  }`}
                >
                  <HandCoins className="w-3.5 h-3.5 text-amber-600" />
                  <span>Disbursements ({ledgerData?.disbursements?.length || 0})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDetailTab('EXPENSES')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer flex items-center gap-1.5 ${
                    detailTab === 'EXPENSES'
                      ? 'bg-[#1f6337] text-white border border-emerald-800/60 shadow-xs'
                      : 'bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] text-stone-700 dark:text-stone-300 hover:bg-[#edf5ef]'
                  }`}
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-rose-600" />
                  <span>Expenses ({ledgerData?.expenses?.length || 0})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDetailTab('TRANSFERS')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer flex items-center gap-1.5 ${
                    detailTab === 'TRANSFERS'
                      ? 'bg-[#1f6337] text-white border border-emerald-800/60 shadow-xs'
                      : 'bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] text-stone-700 dark:text-stone-300 hover:bg-[#edf5ef]'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5 text-sky-600" />
                  <span>Transfers ({ledgerData?.transfers?.length || 0})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDetailTab('PARTNER')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer flex items-center gap-1.5 ${
                    detailTab === 'PARTNER'
                      ? 'bg-[#1f6337] text-white border border-emerald-800/60 shadow-xs'
                      : 'bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] text-stone-700 dark:text-stone-300 hover:bg-[#edf5ef]'
                  }`}
                >
                  <HandCoins className="w-3.5 h-3.5 text-amber-500" />
                  <span>Partner Cash ({partnerTransactions.length})</span>
                </button>
              </div>
            </div>

            {/* Register Search & Show Filters */}
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
              <div className="relative flex-1 max-w-md">
                <Search className="w-4 h-4 text-stone-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={detailSearch}
                  onChange={(e) => setDetailSearch(e.target.value)}
                  placeholder="Search customer, receipt #, group name, collector, or voucher..."
                  className="w-full pl-9 pr-8 py-2 bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-medium text-stone-800 dark:text-stone-200 focus:outline-none focus:border-emerald-600 shadow-2xs"
                />
                {detailSearch && (
                  <button
                    type="button"
                    onClick={() => setDetailSearch('')}
                    className="absolute right-2.5 top-2.5 text-stone-400 hover:text-stone-700 cursor-pointer"
                    title="Clear search"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <ShowFilterBar
                staffList={staffUsersData?.users || []}
                staffValue={ledgerStaffFilter}
                onStaffChange={setLedgerStaffFilter}
                statusValue={ledgerStatusFilter}
                onStatusChange={setLedgerStatusFilter}
                statusOptions={[
                  { value: 'ALL', label: 'All Statuses / Modes' },
                  { value: 'CASH', label: 'Mode: CASH' },
                  { value: 'BANK', label: 'Mode: BANK' },
                  { value: 'DIRECT_CA', label: 'Mode: Direct Office CA' },
                  { value: 'ACTIVE', label: 'Loan: ACTIVE' },
                  { value: 'LIVE_OD', label: 'Loan: PENDING' },
                  { value: 'CLOSED_OD', label: 'Loan: OVERDUE' },
                  { value: 'CLOSED', label: 'Loan: CLOSED' },
                  { value: 'APPROVED', label: 'Expense: APPROVED' },
                  { value: 'COMPLETED', label: 'Transfer: COMPLETED' },
                  { value: 'PENDING', label: 'Transfer: PENDING' }
                ]}
              />
            </div>

            {/* 1. COLLECTIONS RECEIVED TABLE */}
            {(detailTab === 'ALL' || detailTab === 'COLLECTIONS') && (() => {
              const q = detailSearch.trim().toLowerCase();
              const selectedStaff = (staffUsersData?.users || []).find((u: any) => u._id === ledgerStaffFilter);
              const selectedStaffNames = new Set(
                [selectedStaff?.name, selectedStaff?.username].filter(Boolean).map((s: any) => String(s).trim().toLowerCase())
              );
              const baseAllPayments = ledgerData?.payments || [];
              const carryCount = baseAllPayments.filter((p: any) => Boolean(p.isCarriedOverFromPrevDay)).length;
              const todayCount = baseAllPayments.filter((p: any) => !p.isCarriedOverFromPrevDay).length;
              const directCaCount = baseAllPayments.filter((p: any) => Boolean(p.directToOfficeCa)).length;
              const payments = baseAllPayments.filter((p: any) => {
                if (ledgerCollectionSplit === 'CARRIED_IN' && !p.isCarriedOverFromPrevDay) return false;
                if (ledgerCollectionSplit === 'TODAY' && p.isCarriedOverFromPrevDay) return false;
                if (ledgerCollectionSplit === 'DIRECT_CA' && !p.directToOfficeCa) return false;
                if (ledgerStaffFilter !== 'ALL') {
                  const cid = String(p.collectorId?._id || p.collectorId || '');
                  const gSid = String(p.groupId?.staffId || '');
                  const cname = String(p.collectorId?.name || p.collectorName || p.loanId?.assignedStaffName || p.groupId?.staffName || '').trim().toLowerCase();
                  if (cid !== ledgerStaffFilter && gSid !== ledgerStaffFilter && !selectedStaffNames.has(cname)) return false;
                }
                if (ledgerStatusFilter !== 'ALL') {
                  const method = (p.paymentMethod || '').toUpperCase();
                  const loanSt = (p.loanId?.status || '').toUpperCase();
                  if (ledgerStatusFilter === 'DIRECT_CA') {
                    if (!p.directToOfficeCa) return false;
                  } else if (['CASH', 'UPI', 'BANK'].includes(ledgerStatusFilter)) {
                    if (ledgerStatusFilter === 'UPI') { if (method !== 'UPI' && method !== 'DIGITAL') return false; }
                    else if (!method.includes(ledgerStatusFilter)) return false;
                  } else if (loanSt !== ledgerStatusFilter) {
                    return false;
                  }
                }
                if (!q) return true;
                const rNo = (p.receiptNumber || '').toLowerCase();
                const bName = (p.customerId?.name || '').toLowerCase();
                const bPhone = (p.customerId?.phone || '').toLowerCase();
                const gName = (p.groupId?.name || '').toLowerCase();
                const matchesGrpCode = matchesGroupCodeSearch(p.groupId?.groupCode, q);
                const staff = (p.collectorId?.name || p.collectorName || p.loanId?.assignedStaffName || p.groupId?.staffName || '').toLowerCase();
                const rem = (p.remarks || '').toLowerCase();
                const refNo = (p.referenceNo || '').toLowerCase();
                const amtStr = String(p.amount ?? '');
                return (
                  rNo.includes(q) ||
                  bName.includes(q) ||
                  bPhone.includes(q) ||
                  matchesCustomerIdSearch(p.customerId?.customerId, q) ||
                  gName.includes(q) ||
                  matchesGrpCode ||
                  staff.includes(q) ||
                  rem.includes(q) ||
                  refNo.includes(q) ||
                  amtStr.includes(q) ||
                  matchesLoanNumberSearch(p.loanId?.loanNumber, q)
                );
              });
              const colSort = ledgerSorts.collections || null;
              const sortedPayments = sortRowsByKey(payments, colSort, {
                receiptNumber: (p: any) => p.receiptNumber || '',
                customerName: (p: any) => p.customerId?.name || '',
                groupName: (p: any) => p.groupId?.name || '',
                collectorName: (p: any) => p.collectorId?.name || p.collectorName || p.loanId?.assignedStaffName || p.groupId?.staffName || 'Staff',
                paymentMethod: (p: any) => p.paymentMethod || '',
                amount: (p: any) => Number(p.amount || 0)
              });

              return (
                <div id="ledger-collections-table" className="glass-card rounded-2xl overflow-hidden">
                  <div className="p-4 bg-[#edf5ef] dark:bg-[#163322] border-b border-[#cde0d3] dark:border-[#244733] flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="text-xs font-black text-stone-900 dark:text-stone-100 flex items-center gap-2">
                        <Coins className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
                        <span>Collections Received ({payments.length})</span>
                      </h4>
                      <div className="flex flex-wrap items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setLedgerCollectionSplit('ALL')}
                          className={`px-2 py-0.5 rounded-lg text-[10px] font-bold border transition cursor-pointer ${
                            ledgerCollectionSplit === 'ALL'
                              ? 'bg-[#1f6337] text-white border-emerald-800'
                              : 'bg-white dark:bg-[#0d1d14] text-stone-600 dark:text-stone-300 border-[#cde0d3] dark:border-[#244733] hover:bg-[#edf5ef]'
                          }`}
                        >
                          All ({baseAllPayments.length})
                        </button>
                        {(carryCount > 0 || ledgerCollectionSplit === 'CARRIED_IN') && (
                          <button
                            type="button"
                            onClick={() => setLedgerCollectionSplit('CARRIED_IN')}
                            className={`px-2 py-0.5 rounded-lg text-[10px] font-bold border transition cursor-pointer ${
                              ledgerCollectionSplit === 'CARRIED_IN'
                                ? 'bg-amber-600 text-white border-amber-700'
                                : 'bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-300 border-amber-300 dark:border-amber-800 hover:bg-amber-100'
                            }`}
                          >
                            Yesterday After-Close / Unsubmitted ({carryCount})
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setLedgerCollectionSplit('TODAY')}
                          className={`px-2 py-0.5 rounded-lg text-[10px] font-bold border transition cursor-pointer ${
                            ledgerCollectionSplit === 'TODAY'
                              ? 'bg-emerald-600 text-white border-emerald-700'
                              : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800 hover:bg-emerald-100'
                          }`}
                        >
                          Today Collections ({todayCount})
                        </button>
                        {(directCaCount > 0 || ledgerCollectionSplit === 'DIRECT_CA') && (
                          <button
                            type="button"
                            onClick={() => setLedgerCollectionSplit('DIRECT_CA')}
                            className={`px-2 py-0.5 rounded-lg text-[10px] font-bold border transition cursor-pointer ${
                              ledgerCollectionSplit === 'DIRECT_CA'
                                ? 'bg-indigo-600 text-white border-indigo-700'
                                : 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-900 dark:text-indigo-200 border-indigo-300 dark:border-indigo-800 hover:bg-indigo-100'
                            }`}
                          >
                            Direct Office CA ({directCaCount})
                          </button>
                        )}
                      </div>
                    </div>
                    <span className="text-xs font-black text-emerald-800 dark:text-emerald-400">
                      Total: ₹{payments.reduce((s: number, p: any) => s + (p.amount || 0), 0).toLocaleString('en-IN')}
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[#f2f8f4] dark:bg-[#0d1d14] text-[#164b29] dark:text-amber-200 font-bold uppercase tracking-wider border-b border-[#cde0d3] dark:border-[#244733]">
                        <tr>
                          <SortableTh label="Receipt #" sortKey="receiptNumber" sortState={colSort} onSort={(k, d) => toggleLedgerSort('collections', k, d)} className="py-2.5" />
                          <SortableTh label="Customer / Contact" sortKey="customerName" sortState={colSort} onSort={(k, d) => toggleLedgerSort('collections', k, d)} className="py-2.5" />
                          <SortableTh label="Group & Day" sortKey="groupName" sortState={colSort} onSort={(k, d) => toggleLedgerSort('collections', k, d)} className="py-2.5" />
                          <SortableTh label="Collector" sortKey="collectorName" sortState={colSort} onSort={(k, d) => toggleLedgerSort('collections', k, d)} className="py-2.5" />
                          <SortableTh label="Mode" sortKey="paymentMethod" sortState={colSort} onSort={(k, d) => toggleLedgerSort('collections', k, d)} className="py-2.5" />
                          <SortableTh label="Amount (₹)" sortKey="amount" sortState={colSort} onSort={(k, d) => toggleLedgerSort('collections', k, d)} align="right" className="py-2.5" defaultDir="desc" />
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#dcebe0] dark:divide-[#244733]">
                        {(isLedgerLoading || isLedgerPlaceholder) ? (
                          <GlassTableSkeleton rows={4} columns={6} hasActionColumn={false} />
                        ) : sortedPayments.length > 0 ? (
                          sortedPayments.map((p: any) => {
                            const collectedTs = formatCollectedTimestamp(p.collectedAt || p.createdAt || p.paymentDate);
                            const isCarried = Boolean(p.isCarriedOverFromPrevDay);
                            const carryBadgeLabel =
                              p.carryoverReason === 'UNAPPROVED_HANDOVER'
                                ? 'Prev Day • Unapproved'
                                : p.carryoverReason === 'AFTER_S2_CLOSE'
                                ? 'Prev Day • After S2 Close'
                                : 'Prev Day • After Close';
                            return (
                            <tr key={p._id} className={isCarried ? 'bg-amber-50/40 dark:bg-amber-950/15 hover:bg-amber-50/80 dark:hover:bg-amber-950/30 transition' : 'hover:bg-[#edf5ef] dark:hover:bg-[#163322] transition'}>
                              <td className="px-4 py-3">
                                <span className="font-mono font-bold text-stone-800 dark:text-stone-200 block">{p.receiptNumber}</span>
                                {collectedTs && (
                                  <span className={`inline-block mt-0.5 text-[10px] font-mono px-1.5 py-0.5 rounded ${
                                    isCarried
                                      ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border border-amber-300 dark:border-amber-700 font-black'
                                      : 'text-stone-500 dark:text-stone-400 font-semibold'
                                  }`}>
                                    {collectedTs}
                                  </span>
                                )}
                              </td>
                              <td className="px-4 py-3">
                                <span className="font-bold text-stone-900 dark:text-white block">{p.customerId?.name}</span>
                                <span className="font-mono text-[11px] text-stone-500 dark:text-stone-400">{p.customerId?.phone || '-'}</span>
                              </td>
                              <td className="px-4 py-3">
                                <span className="font-semibold text-stone-800 dark:text-stone-200 block">{p.groupId?.name}</span>
                                <div className="flex flex-wrap items-center gap-1 mt-0.5">
                                  <span className={`text-[10px] font-black uppercase px-1.5 py-0.5 rounded ${
                                    p.isOffRoute
                                      ? 'bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300 border border-rose-300 dark:border-rose-700'
                                      : 'text-amber-800 dark:text-amber-400'
                                  }`}>
                                    {p.groupId?.collectionDay}{p.isOffRoute ? ' • Off-Route' : ''}
                                  </span>
                                  {isCarried && (
                                    <span className="text-[10px] font-black px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border border-amber-300 dark:border-amber-700">
                                      {carryBadgeLabel}
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="px-4 py-3 font-medium text-stone-700 dark:text-stone-300">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span>{p.collectorId?.name || p.collectorName || p.loanId?.assignedStaffName || p.groupId?.staffName || 'Staff'}</span>
                                  {p.collectionLocation?.lat != null && p.collectionLocation?.lng != null && (
                                    <a
                                      href={buildGoogleMapsUrl(p.collectionLocation)}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className={`inline-flex items-center gap-1 rounded-md border transition ${
                                        p.collectionLocation.isCachedFallback
                                          ? 'px-1.5 py-0.5 bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-700 hover:bg-amber-100'
                                          : 'justify-center p-1 bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800 hover:bg-sky-100'
                                      }`}
                                      title={`Receipt Location: ${Number(p.collectionLocation.lat).toFixed(5)}, ${Number(p.collectionLocation.lng).toFixed(5)}${p.collectionLocation.accuracy ? ` (±${Math.round(p.collectionLocation.accuracy)}m)` : ''}${p.collectionLocation.isCachedFallback ? ' • Weak-signal cached' : ''}`}
                                    >
                                      <MapPin className="w-3.5 h-3.5" />
                                      {p.collectionLocation.isCachedFallback && (
                                        <span className="text-[9px] font-black uppercase tracking-wide">Weak-signal cached</span>
                                      )}
                                    </a>
                                  )}
                                </div>
                              </td>
                              <td className="px-4 py-3">
                                <div className="flex flex-wrap items-center gap-1">
                                  <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-[#edf5ef] dark:bg-[#173122] text-stone-800 dark:text-stone-200 border border-[#cde0d3] dark:border-[#244733]">
                                    {p.paymentMethod}
                                  </span>
                                  {p.directToOfficeCa && (
                                    <span className="px-2 py-0.5 rounded text-[10px] font-black bg-indigo-100 dark:bg-indigo-950/60 text-indigo-800 dark:text-indigo-200 border border-indigo-200 dark:border-indigo-700">
                                      Direct Office CA
                                    </span>
                                  )}
                                </div>
                                {p.directToOfficeCa && p.referenceNo && (
                                  <div className="text-[10px] text-indigo-700 dark:text-indigo-300 font-mono mt-0.5">{p.referenceNo}</div>
                                )}
                              </td>
                              <td className="px-4 py-3 text-right font-black text-emerald-700 dark:text-emerald-400 text-sm">
                                ₹{p.amount?.toLocaleString('en-IN')}
                              </td>
                            </tr>
                            );
                          })
                        ) : (
                          <tr><td colSpan={6} className="text-center py-6 text-stone-400 font-medium">No collections found matching criteria.</td></tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            })()}

            {/* 2. LOANS DISBURSED TABLE */}
            {(detailTab === 'ALL' || detailTab === 'DISBURSEMENTS') && (() => {
              const q = detailSearch.trim().toLowerCase();
              const selectedStaff = (staffUsersData?.users || []).find((u: any) => u._id === ledgerStaffFilter);
              const selectedStaffNames = new Set(
                [selectedStaff?.name, selectedStaff?.username].filter(Boolean).map((s: any) => String(s).trim().toLowerCase())
              );
              const disbursements = (ledgerData?.disbursements || []).filter((d: any) => {
                if (ledgerStaffFilter !== 'ALL') {
                  const sid = String(d.assignedStaffId?._id || d.assignedStaffId || d.groupId?.staffId || '');
                  const sname = String(d.assignedStaffId?.name || d.assignedStaffName || d.groupId?.staffName || '').trim().toLowerCase();
                  if (sid !== ledgerStaffFilter && !selectedStaffNames.has(sname)) return false;
                }
                if (ledgerStatusFilter !== 'ALL' && !['CASH', 'UPI', 'BANK'].includes(ledgerStatusFilter)) {
                  if ((d.status || '').toUpperCase() !== ledgerStatusFilter) return false;
                }
                if (!q) return true;
                const bName = (d.customerId?.name || '').toLowerCase();
                const bPhone = (d.customerId?.phone || '').toLowerCase();
                const gName = (d.groupId?.name || '').toLowerCase();
                const amtStr = String(d.principal ?? '');
                return matchesLoanNumberSearch(d.loanNumber, q) || bName.includes(q) || bPhone.includes(q) || matchesCustomerIdSearch(d.customerId?.customerId, q) || gName.includes(q) || matchesGroupCodeSearch(d.groupId?.groupCode, q) || amtStr.includes(q);
              });
              const disbSort = ledgerSorts.disbursements || null;
              const sortedDisbursements = sortRowsByKey(disbursements, disbSort, {
                loanNumber: (d: any) => d.loanNumber || '',
                customerName: (d: any) => d.customerId?.name || '',
                groupName: (d: any) => d.groupId?.name || '',
                principal: (d: any) => Number(d.principal || 0),
                docCharges: (d: any) => Number(d.docCharges || 0),
                totalPayable: (d: any) => Number(d.totalPayable || 0),
                status: (d: any) => formatLoanStatusLabel(d.status || '')
              });

              return (
                <div className="glass-card rounded-2xl overflow-hidden">
                  <div className="p-4 bg-[#edf5ef] dark:bg-[#163322] border-b border-[#cde0d3] dark:border-[#244733] flex items-center justify-between">
                    <h4 className="text-xs font-black text-stone-900 dark:text-stone-100 flex items-center gap-2">
                      <HandCoins className="w-4 h-4 text-amber-800 dark:text-amber-400" />
                      <span>Loans Disbursed ({disbursements.length})</span>
                    </h4>
                    <span className="text-xs font-black text-[#164b29] dark:text-amber-300">
                      Total Principal: ₹{disbursements.reduce((s: number, d: any) => s + (d.principal || 0), 0).toLocaleString('en-IN')}
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[#f2f8f4] dark:bg-[#0d1d14] text-[#164b29] dark:text-amber-200 font-bold uppercase tracking-wider border-b border-[#cde0d3] dark:border-[#244733]">
                        <tr>
                          <SortableTh label="Account #" sortKey="loanNumber" sortState={disbSort} onSort={(k, d) => toggleLedgerSort('disbursements', k, d)} className="py-2.5" />
                          <SortableTh label="Customer / Phone" sortKey="customerName" sortState={disbSort} onSort={(k, d) => toggleLedgerSort('disbursements', k, d)} className="py-2.5" />
                          <SortableTh label="Group Name" sortKey="groupName" sortState={disbSort} onSort={(k, d) => toggleLedgerSort('disbursements', k, d)} className="py-2.5" />
                          <SortableTh label="Principal (₹)" sortKey="principal" sortState={disbSort} onSort={(k, d) => toggleLedgerSort('disbursements', k, d)} className="py-2.5" defaultDir="desc" />
                          <SortableTh label="Doc Charges (₹)" sortKey="docCharges" sortState={disbSort} onSort={(k, d) => toggleLedgerSort('disbursements', k, d)} className="py-2.5" defaultDir="desc" />
                          <SortableTh label="Payable (₹)" sortKey="totalPayable" sortState={disbSort} onSort={(k, d) => toggleLedgerSort('disbursements', k, d)} className="py-2.5" defaultDir="desc" />
                          <SortableTh label="Status" sortKey="status" sortState={disbSort} onSort={(k, d) => toggleLedgerSort('disbursements', k, d)} align="right" className="py-2.5" />
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#dcebe0] dark:divide-[#244733]">
                        {(isLedgerLoading || isLedgerPlaceholder) ? (
                          <GlassTableSkeleton rows={4} columns={7} hasActionColumn={false} />
                        ) : sortedDisbursements.length > 0 ? (
                          sortedDisbursements.map((d: any) => (
                            <tr key={d._id} className="hover:bg-[#edf5ef] dark:hover:bg-[#163322] transition font-medium">
                              <td className="px-4 py-3 font-mono font-bold text-stone-800 dark:text-stone-200" title={d.loanNumber}>{formatShortLoanNumber(d.loanNumber)}</td>
                              <td className="px-4 py-3">
                                <span className="font-bold text-stone-900 dark:text-white block">{d.customerId?.name}</span>
                                <span className="font-mono text-[11px] text-stone-500 dark:text-stone-400">{d.customerId?.phone || '-'}</span>
                              </td>
                              <td className="px-4 py-3 font-semibold text-[#164b29] dark:text-amber-300">{d.groupId?.name || '-'}</td>
                              <td className="px-4 py-3 font-black text-stone-900 dark:text-white">₹{d.principal?.toLocaleString('en-IN')}</td>
                              <td className="px-4 py-3 font-bold text-amber-800 dark:text-amber-400">₹{d.docCharges?.toLocaleString('en-IN')}</td>
                              <td className="px-4 py-3 font-bold text-stone-700 dark:text-stone-300">₹{d.totalPayable?.toLocaleString('en-IN')}</td>
                              <td className="px-4 py-3 text-right">
                                <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                                  d.status === 'CLOSED_OD' || d.status === 'OVERDUE'
                                    ? 'bg-rose-100 text-rose-800 border-rose-300'
                                    : d.status === 'LIVE_OD'
                                      ? 'bg-amber-100 text-amber-900 border-amber-300'
                                      : d.status === 'BAD_DEBT'
                                        ? 'bg-purple-100 text-purple-900 border-purple-300'
                                        : d.status === 'CLOSED' || d.status === 'SETTLED'
                                          ? 'bg-stone-100 text-stone-700 border-stone-300'
                                          : 'bg-emerald-100 text-emerald-800 border-emerald-300'
                                }`}>
                                  {formatLoanStatusLabel(d.status)}
                                </span>
                              </td>
                            </tr>
                          ))
                        ) : (
                          <tr><td colSpan={7} className="text-center py-6 text-stone-400 font-medium">No loans disbursed on this date.</td></tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            })()}

            {/* 3. OPERATING EXPENSES & VOUCHERS TABLE */}
            {(detailTab === 'ALL' || detailTab === 'EXPENSES') && (() => {
              const q = detailSearch.trim().toLowerCase();
              const selectedStaff = (staffUsersData?.users || []).find((u: any) => u._id === ledgerStaffFilter);
              const selectedStaffNames = new Set(
                [selectedStaff?.name, selectedStaff?.username].filter(Boolean).map((s: any) => String(s).trim().toLowerCase())
              );
              const expenses = (ledgerData?.expenses || []).filter((e: any) => {
                if (ledgerStaffFilter !== 'ALL') {
                  const sid = String(e.staffId?._id || e.staffId || '');
                  const sname = String(e.staffName || '').trim().toLowerCase();
                  if (sid !== ledgerStaffFilter && !selectedStaffNames.has(sname)) return false;
                }
                if (ledgerStatusFilter !== 'ALL') {
                  const method = (e.paymentMethod || '').toUpperCase();
                  const st = (e.status || 'APPROVED').toUpperCase();
                  if (ledgerStatusFilter === 'DIRECT_CA') {
                    return false;
                  } else if (['CASH', 'UPI', 'BANK'].includes(ledgerStatusFilter)) {
                    if (ledgerStatusFilter === 'UPI') { if (method !== 'UPI' && method !== 'DIGITAL') return false; }
                    else if (!method.includes(ledgerStatusFilter)) return false;
                  } else if (st !== ledgerStatusFilter) {
                    return false;
                  }
                }
                if (!q) return true;
                const vNo = (e.voucherNumber || e.billRef || '').toLowerCase();
                const billRef = (e.billRef || '').toLowerCase();
                const cat = (e.category || '').toLowerCase();
                const desc = (e.description || '').toLowerCase();
                const staff = (e.staffName || '').toLowerCase();
                const amtStr = String(e.amount ?? '');
                return vNo.includes(q) || billRef.includes(q) || cat.includes(q) || desc.includes(q) || staff.includes(q) || amtStr.includes(q);
              });
              const expSort = ledgerSorts.expenses || null;
              const sortedExpenses = sortRowsByKey(expenses, expSort, {
                voucherNumber: (e: any) => e.voucherNumber || e.billRef || '',
                category: (e: any) => e.category || '',
                description: (e: any) => e.description || '',
                staffName: (e: any) => e.staffName || '',
                paymentMethod: (e: any) => e.paymentMethod || '',
                amount: (e: any) => Number(e.amount || 0)
              });

              return (
                <div className="glass-card rounded-2xl overflow-hidden">
                  <div className="p-4 bg-[#edf5ef] dark:bg-[#163322] border-b border-[#cde0d3] dark:border-[#244733] flex items-center justify-between">
                    <h4 className="text-xs font-black text-stone-900 dark:text-stone-100 flex items-center gap-2">
                      <FileSpreadsheet className="w-4 h-4 text-rose-700 dark:text-rose-400" />
                      <span>Operational Expenses & Vouchers ({expenses.length})</span>
                    </h4>
                    <span className="text-xs font-black text-rose-800 dark:text-rose-400">
                      Total Expenses: ₹{expenses.reduce((s: number, e: any) => s + (e.amount || 0), 0).toLocaleString('en-IN')}
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[#f2f8f4] dark:bg-[#0d1d14] text-[#164b29] dark:text-amber-200 font-bold uppercase tracking-wider border-b border-[#cde0d3] dark:border-[#244733]">
                        <tr>
                          <SortableTh label="Voucher / Ref #" sortKey="voucherNumber" sortState={expSort} onSort={(k, d) => toggleLedgerSort('expenses', k, d)} className="py-2.5" />
                          <SortableTh label="Category" sortKey="category" sortState={expSort} onSort={(k, d) => toggleLedgerSort('expenses', k, d)} className="py-2.5" />
                          <SortableTh label="Description" sortKey="description" sortState={expSort} onSort={(k, d) => toggleLedgerSort('expenses', k, d)} className="py-2.5" />
                          <SortableTh label="Claimed / Staff" sortKey="staffName" sortState={expSort} onSort={(k, d) => toggleLedgerSort('expenses', k, d)} className="py-2.5" />
                          <SortableTh label="Mode" sortKey="paymentMethod" sortState={expSort} onSort={(k, d) => toggleLedgerSort('expenses', k, d)} className="py-2.5" />
                          <SortableTh label="Amount (₹)" sortKey="amount" sortState={expSort} onSort={(k, d) => toggleLedgerSort('expenses', k, d)} align="right" className="py-2.5" defaultDir="desc" />
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#dcebe0] dark:divide-[#244733]">
                        {(isLedgerLoading || isLedgerPlaceholder) ? (
                          <GlassTableSkeleton rows={4} columns={6} hasActionColumn={false} />
                        ) : sortedExpenses.length > 0 ? (
                          sortedExpenses.map((e: any) => (
                            <tr key={e._id} className="hover:bg-[#edf5ef] dark:hover:bg-[#163322] transition font-medium">
                              <td className="px-4 py-3 font-mono font-bold text-stone-800 dark:text-stone-200">{e.voucherNumber || e.billRef || '-'}</td>
                              <td className="px-4 py-3">
                                <span className="font-bold text-stone-900 dark:text-stone-100 block">{e.category}</span>
                              </td>
                              <td className="px-4 py-3 text-stone-600 dark:text-stone-300">{e.description || '-'}</td>
                              <td className="px-4 py-3 font-semibold text-stone-700 dark:text-stone-300">{e.staffName || '-'}</td>
                              <td className="px-4 py-3">
                                <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-[#edf5ef] dark:bg-[#173122] text-stone-800 dark:text-stone-200 border border-[#cde0d3] dark:border-[#244733]">
                                  {e.paymentMethod}
                                </span>
                              </td>
                              <td className="px-4 py-3 text-right font-black text-rose-700 dark:text-rose-400 text-sm">
                                ₹{e.amount?.toLocaleString('en-IN')}
                              </td>
                            </tr>
                          ))
                        ) : (
                          <tr><td colSpan={6} className="text-center py-6 text-stone-400 font-medium">No operating expenses recorded on this date.</td></tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            })()}

            {/* 4. BRANCH TRANSFERS TABLE */}
            {(detailTab === 'ALL' || detailTab === 'TRANSFERS') && (() => {
              const q = detailSearch.trim().toLowerCase();
              const transfers = (ledgerData?.transfers || []).filter((t: any) => {
                if (ledgerStatusFilter !== 'ALL') {
                  const st = (t.status || '').toUpperCase();
                  const acc = (t.accountType || '').toUpperCase();
                  if (ledgerStatusFilter === 'DIRECT_CA') {
                    return false;
                  } else if (['CASH', 'UPI', 'BANK'].includes(ledgerStatusFilter)) {
                    if (!acc.includes(ledgerStatusFilter)) return false;
                  } else if (st !== ledgerStatusFilter) {
                    return false;
                  }
                }
                if (!q) return true;
                const ref = (t.transferNumber || '').toLowerCase();
                const send = (t.sendingBranch || '').toLowerCase();
                const recv = (t.receivingBranch || '').toLowerCase();
                const purp = (t.purpose || '').toLowerCase();
                const rem = (t.remarks || '').toLowerCase();
                const amtStr = String(t.amount ?? '');
                return ref.includes(q) || send.includes(q) || recv.includes(q) || purp.includes(q) || rem.includes(q) || amtStr.includes(q);
              });
              const trfSort = ledgerSorts.transfers || null;
              const sortedTransfers = sortRowsByKey(transfers, trfSort, {
                transferNumber: (t: any) => t.transferNumber || '',
                transferDate: (t: any) => t.transferDate || '',
                direction: (t: any) => t.direction || '',
                status: (t: any) => t.status || '',
                sendingBranch: (t: any) => t.sendingBranch || '',
                receivingBranch: (t: any) => t.receivingBranch || '',
                accountType: (t: any) => t.accountType || '',
                amount: (t: any) => Number(t.amount || 0),
                remarks: (t: any) => t.remarks || t.purpose || ''
              });

              return (
                <div className="glass-card rounded-2xl overflow-hidden">
                  <div className="p-4 bg-[#edf5ef] dark:bg-[#163322] border-b border-[#cde0d3] dark:border-[#244733] flex items-center justify-between">
                    <h4 className="text-xs font-black text-stone-900 dark:text-stone-100 flex items-center gap-2">
                      <Layers className="w-4 h-4 text-sky-800 dark:text-sky-400" />
                      <span>Branch Transfers ({transfers.length})</span>
                    </h4>
                    <span className="text-xs font-black text-stone-700 dark:text-stone-300">
                      Total Volume: ₹{transfers.reduce((s: number, t: any) => s + (t.amount || 0), 0).toLocaleString('en-IN')}
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[#f2f8f4] dark:bg-[#0d1d14] text-[#164b29] dark:text-amber-200 font-bold uppercase tracking-wider border-b border-[#cde0d3] dark:border-[#244733]">
                        <tr>
                          <SortableTh label="Transfer Ref #" sortKey="transferNumber" sortState={trfSort} onSort={(k, d) => toggleLedgerSort('transfers', k, d)} className="py-2.5" />
                          <SortableTh label="Transfer Date" sortKey="transferDate" sortState={trfSort} onSort={(k, d) => toggleLedgerSort('transfers', k, d)} className="py-2.5" defaultDir="desc" />
                          <SortableTh label="Direction" sortKey="direction" sortState={trfSort} onSort={(k, d) => toggleLedgerSort('transfers', k, d)} className="py-2.5" />
                          <SortableTh label="Status" sortKey="status" sortState={trfSort} onSort={(k, d) => toggleLedgerSort('transfers', k, d)} className="py-2.5" />
                          <SortableTh label="Sending Branch" sortKey="sendingBranch" sortState={trfSort} onSort={(k, d) => toggleLedgerSort('transfers', k, d)} className="py-2.5" />
                          <SortableTh label="Receiving Branch" sortKey="receivingBranch" sortState={trfSort} onSort={(k, d) => toggleLedgerSort('transfers', k, d)} className="py-2.5" />
                          <SortableTh label="Account" sortKey="accountType" sortState={trfSort} onSort={(k, d) => toggleLedgerSort('transfers', k, d)} className="py-2.5" />
                          <SortableTh label="Transfer Amount (₹)" sortKey="amount" sortState={trfSort} onSort={(k, d) => toggleLedgerSort('transfers', k, d)} align="right" className="py-2.5" defaultDir="desc" />
                          <SortableTh label="Purpose & Ledger Remarks" sortKey="remarks" sortState={trfSort} onSort={(k, d) => toggleLedgerSort('transfers', k, d)} className="py-2.5" />
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#dcebe0] dark:divide-[#244733]">
                        {isLedgerLoading ? (
                          <tr><td colSpan={9} className="text-center py-6 text-stone-400 font-medium">Loading branch transfers...</td></tr>
                        ) : sortedTransfers.length > 0 ? (
                          sortedTransfers.map((t: any) => (
                            <tr key={t.id || t.transferNumber} className="hover:bg-[#edf5ef] dark:hover:bg-[#163322] transition font-medium">
                              <td className="px-4 py-3 font-mono font-bold">
                                <span className="text-sky-900 dark:!text-sky-300">{t.transferNumber}</span>
                              </td>
                              <td className="px-4 py-3 font-mono">
                                <span className="text-stone-600 dark:!text-stone-400">{t.transferDate}</span>
                              </td>
                              <td className="px-4 py-3">
                                <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black tracking-wider uppercase border ${
                                  !t.isOutgoing
                                    ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800'
                                    : 'bg-rose-50 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300 border-rose-300 dark:border-rose-800'
                                }`}>
                                  {t.direction}
                                </span>
                              </td>
                              <td className="px-4 py-3">
                                <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-stone-100 dark:bg-stone-800 text-stone-800 dark:text-stone-200 border border-stone-300 dark:border-stone-700">
                                  {t.status}
                                </span>
                              </td>
                              <td className="px-4 py-3 font-semibold text-stone-900 dark:text-stone-100">
                                {t.sendingBranch}
                              </td>
                              <td className="px-4 py-3 font-semibold text-stone-900 dark:text-stone-100">
                                {t.receivingBranch}
                              </td>
                              <td className="px-4 py-3">
                                <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                                  {t.accountType}
                                </span>
                              </td>
                              <td className="px-4 py-3 text-right font-black text-sm whitespace-nowrap">
                                <span className={!t.isOutgoing ? 'text-emerald-700 dark:!text-emerald-400' : 'text-rose-700 dark:!text-rose-400'}>
                                  {!t.isOutgoing ? '+' : '-'}₹{(t.amount ?? 0).toLocaleString('en-IN')}
                                </span>
                              </td>
                              <td className="px-4 py-3 min-w-[200px] whitespace-normal break-words" title={t.remarks || t.purpose}>
                                <span className="text-stone-700 dark:!text-stone-300">{t.remarks || t.purpose || '-'}</span>
                              </td>
                            </tr>
                          ))
                        ) : (
                          <tr><td colSpan={9} className="text-center py-6 text-stone-400 font-medium">No branch transfers recorded on this date.</td></tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            })()}

            {/* 5. PARTNER CASH FLOW & CAPITAL ADJUSTMENTS TABLE */}
            {(detailTab === 'ALL' || detailTab === 'PARTNER') && (() => {
              const q = detailSearch.trim().toLowerCase();
              const items = partnerTransactions.filter((p: any) => {
                if (!q) return true;
                const v = (p.vNo || '').toLowerCase();
                const name = (p.partnerName || '').toLowerCase();
                const cat = (p.category || '').toLowerCase();
                const part = (p.particulars || '').toLowerCase();
                const det = (p.details || '').toLowerCase();
                const amtStr = String(p.amount ?? '');
                return v.includes(q) || name.includes(q) || cat.includes(q) || part.includes(q) || det.includes(q) || amtStr.includes(q);
              });
              const partSort = ledgerSorts.partner || null;
              const sortedItems = sortRowsByKey(items, partSort, {
                vNo: (t: any) => t.vNo || '',
                partnerName: (t: any) => t.partnerName || '',
                type: (t: any) => t.type || '',
                category: (t: any) => t.category || '',
                branch: () => ledgerData?.branchName || 'Branch Safe',
                details: (t: any) => t.details?.replace(/\[Partner:\s*[^\]]+\]\s*/, '') || t.particulars || '',
                amount: (t: any) => Number(t.amount || 0)
              });

              return (
                <div className="glass-card rounded-2xl overflow-hidden">
                  <div className="p-4 bg-[#edf5ef] dark:bg-[#163322] border-b border-[#cde0d3] dark:border-[#244733] flex items-center justify-between">
                    <h4 className="text-xs font-black text-stone-900 dark:text-stone-100 flex items-center gap-2">
                      <HandCoins className="w-4 h-4 text-amber-700 dark:text-amber-400" />
                      <span>Partner Cash Flow & Capital Adjustments ({items.length})</span>
                    </h4>
                    <span className="text-xs font-black text-stone-700 dark:text-stone-300">
                      Common Firm Capital & Drawings
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[#f2f8f4] dark:bg-[#0d1d14] text-[#164b29] dark:text-amber-200 font-bold uppercase tracking-wider border-b border-[#cde0d3] dark:border-[#244733]">
                        <tr>
                          <SortableTh label="PTS / PTR #" sortKey="vNo" sortState={partSort} onSort={(k, d) => toggleLedgerSort('partner', k, d)} className="py-2.5" />
                          <SortableTh label="Partner / Owner Name" sortKey="partnerName" sortState={partSort} onSort={(k, d) => toggleLedgerSort('partner', k, d)} className="py-2.5" />
                          <SortableTh label="Type / Flow" sortKey="type" sortState={partSort} onSort={(k, d) => toggleLedgerSort('partner', k, d)} className="py-2.5" />
                          <SortableTh label="Arrangement / Reason" sortKey="category" sortState={partSort} onSort={(k, d) => toggleLedgerSort('partner', k, d)} className="py-2.5" />
                          <SortableTh label="Branch Vault" sortKey="branch" sortState={partSort} onSort={(k, d) => toggleLedgerSort('partner', k, d)} className="py-2.5" />
                          <SortableTh label="Notes / Purpose" sortKey="details" sortState={partSort} onSort={(k, d) => toggleLedgerSort('partner', k, d)} className="py-2.5" />
                          <SortableTh label="Cash Amount (₹)" sortKey="amount" sortState={partSort} onSort={(k, d) => toggleLedgerSort('partner', k, d)} align="right" className="py-2.5" defaultDir="desc" />
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#dcebe0] dark:divide-[#244733]">
                        {isLedgerLoading ? (
                          <tr><td colSpan={7} className="text-center py-6 text-stone-400 font-medium">Loading partner transactions...</td></tr>
                        ) : sortedItems.length > 0 ? (
                          sortedItems.map((t: any) => (
                            <tr key={t.id} className="hover:bg-[#edf5ef] dark:hover:bg-[#163322] transition font-medium">
                              <td className="px-4 py-3 font-mono font-bold">
                                <span className="text-amber-900 dark:!text-amber-400">{t.vNo || '-'}</span>
                              </td>
                              <td className="px-4 py-3 font-bold">
                                <span className="text-stone-900 dark:!text-stone-100">{t.partnerName}</span>
                              </td>
                              <td className="px-4 py-3">
                                <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black tracking-wider uppercase border ${
                                  t.type === 'CREDIT'
                                    ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800'
                                    : 'bg-rose-50 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300 border-rose-300 dark:border-rose-800'
                                }`}>
                                  {t.type === 'CREDIT' ? '+ ADD CASH' : '- WITHDRAW CASH'}
                                </span>
                              </td>
                              <td className="px-4 py-3 font-semibold">
                                <span className="text-stone-800 dark:!text-stone-200">{t.category}</span>
                              </td>
                              <td className="px-4 py-3 font-mono">
                                <span className="text-stone-600 dark:!text-stone-400">{ledgerData?.branchName || 'Branch Safe'}</span>
                              </td>
                              <td className="px-4 py-3">
                                <span className="text-stone-600 dark:!text-stone-400">{t.details?.replace(/\[Partner:\s*[^\]]+\]\s*/, '') || t.particulars || '-'}</span>
                              </td>
                              <td className="px-4 py-3 text-right font-black text-sm whitespace-nowrap">
                                <span className={t.type === 'CREDIT' ? 'text-emerald-700 dark:!text-emerald-400' : 'text-rose-700 dark:!text-rose-400'}>
                                  {t.type === 'CREDIT' ? '+' : '-'}₹{(t.amount ?? 0).toLocaleString('en-IN')}
                                </span>
                              </td>
                            </tr>
                          ))
                        ) : (
                          <tr><td colSpan={7} className="text-center py-6 text-stone-400 font-medium">No partner transactions recorded on this date.</td></tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* 2. DENOMINATION COUNTER & TALLY VIEW                      */}
      {/* ======================================================== */}
      {activeTab === 'DENOMINATIONS' && (
        <div className="space-y-6">
          {(prevDayReqData?.requests || []).length > 0 && (
            <div className="glass-card p-4 rounded-2xl border border-emerald-300 dark:border-emerald-800/50 bg-emerald-50/60 dark:bg-emerald-950/20 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-xs font-black text-emerald-950 dark:text-emerald-200 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-emerald-600" />
                  <span>Pending Previous-Day Denomination Requests ({prevDayReqData.requests.length})</span>
                </h4>
              </div>
              <div className="space-y-2">
                {prevDayReqData.requests.map((reqItem: any) => (
                  <div
                    key={reqItem._id}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 rounded-xl bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] text-xs"
                  >
                    <div className="space-y-0.5">
                      <p className="font-black text-stone-900 dark:text-white">
                        Date: {reqItem.dateKey} • {reqItem.branchRef?.name || 'Branch'} • By {reqItem.requestedByName}
                      </p>
                      <p className="text-[11px] text-stone-600 dark:text-stone-300 font-semibold">
                        Counted: ₹{Number(reqItem.totalCounted || 0).toLocaleString('en-IN')} • System: ₹{Number(reqItem.systemBalance || 0).toLocaleString('en-IN')} • Variance: {Number(reqItem.variance || 0) >= 0 ? '+' : ''}₹{Number(reqItem.variance || 0).toLocaleString('en-IN')}
                        {reqItem.notes ? ` • Note: "${reqItem.notes}"` : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => setSelectedDate(reqItem.dateKey)}
                        className="px-2.5 py-1 rounded-lg border border-[#cde0d3] text-[11px] font-bold text-stone-700 dark:text-stone-200 hover:bg-[#edf5ef] cursor-pointer"
                      >
                        View {reqItem.dateKey}
                      </button>
                      {isAdmin ? (
                        <>
                          <button
                            type="button"
                            disabled={reviewPrevDayMutation.isPending}
                            onClick={async () => {
                              const ok = await uiConfirm({
                                title: `Approve ${reqItem.dateKey} Denomination?`,
                                message: `Apply previous-day denomination requested by ${reqItem.requestedByName} (Counted: ₹${Number(reqItem.totalCounted || 0).toLocaleString('en-IN')})?`,
                                tone: 'warning',
                                confirmLabel: 'Approve & Apply'
                              });
                              if (ok) reviewPrevDayMutation.mutate({ id: reqItem._id, action: 'APPROVE' });
                            }}
                            className="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-black cursor-pointer disabled:opacity-50"
                          >
                            Approve & Apply
                          </button>
                          <button
                            type="button"
                            disabled={reviewPrevDayMutation.isPending}
                            onClick={() => reviewPrevDayMutation.mutate({ id: reqItem._id, action: 'REJECT', reviewNotes: 'Rejected by Main Admin' })}
                            className="px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-black cursor-pointer disabled:opacity-50"
                          >
                            Reject
                          </button>
                        </>
                      ) : (
                        <span className="px-2.5 py-1 rounded-lg bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300 text-[10px] font-black uppercase">
                          Pending Main Admin Approval
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Left 2 Cols: Interactive Denomination Entry Table */}
            <div className="lg:col-span-2 glass-card rounded-2xl overflow-hidden">
              <div className="p-4 bg-[#edf5ef] border-b border-[#cde0d3] flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-black text-stone-900 flex items-center gap-2">
                    <Coins className="w-4 h-4 text-amber-800" />
                    <span>Physical Vault Cash Denominations (Daily Tally)</span>
                  </h3>
                  <p className="text-[10px] text-stone-500 font-medium">
                    Count notes and coins in the physical vault and tally with the system ledger balance
                  </p>
                </div>
                {canEditDenom && !isConsolidated && !isDenomLoading && !isLedgerLoading && !isLedgerPlaceholder && (
                  <button
                    type="button"
                    onClick={handleSaveDenominations}
                    disabled={saveDenomMutation.isPending}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white font-bold rounded-xl text-xs transition cursor-pointer shadow-md shadow-emerald-950/20 disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{saveDenomMutation.isPending ? 'Saving...' : 'Save Tally'}</span>
                  </button>
                )}
              </div>

              <div className="p-5 space-y-4">
                {isPastDenomDate && (
                  <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-emerald-800/40 text-amber-900 dark:text-amber-200 text-xs font-bold flex items-center gap-2.5 shadow-2xs">
                    <div className="p-1.5 rounded-lg bg-amber-200/70 dark:bg-amber-900/60 text-amber-800 dark:text-amber-300 shrink-0">
                      <Lock className="w-3.5 h-3.5" />
                    </div>
                    <span>
                      {canEditPastDenomDirectly
                        ? `Previous-Day Admin Edit (${selectedDate}): Main Admin can directly update and certify this past-day denomination.`
                        : canRequestPastDenom
                          ? `Previous-Day Approval Required (${selectedDate}): Submitting changes here sends an approval request to Main Admin.`
                          : `Locked Past Date (${selectedDate}): Only Branch Admin (via Main Admin approval) or Main Admin can submit/resubmit previous-day denominations.`}
                    </span>
                  </div>
                )}
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[420px] text-left text-xs">
                  <thead className="bg-[#f5faf6] text-[#164b29] font-bold uppercase tracking-wider border-b border-[#dcebe0]">
                    <tr>
                      <th className="px-4 py-2.5">Currency Note / Coin</th>
                      <th className="px-4 py-2.5 w-32 text-center">Count / Quantity</th>
                      <th className="px-4 py-2.5 text-right">Subtotal (₹)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#dcebe0]">
                    {/* 500 */}
                    <tr className="hover:bg-[#edf5ef] transition">
                      <td className="px-4 py-3 font-bold text-stone-900">₹500 Notes</td>
                      <td className="px-4 py-3 text-center">
                        <input
                          type="number"
                          min="0"
                          disabled={!canEditDenom}
                          value={denomForm.notes500 === 0 ? '' : denomForm.notes500}
                          placeholder="0"
                          onChange={(e) => {
                            const v = e.target.value;
                            setDenomForm(prev => ({ ...prev, notes500: v === '' ? 0 : (parseInt(v, 10) || 0) }));
                          }}
                          className="w-24 px-2.5 py-1 text-center font-bold text-stone-900 bg-white border border-[#cde0d3] rounded-lg focus:outline-none focus:border-emerald-600 shadow-2xs disabled:bg-stone-100 disabled:text-stone-500"
                        />
                      </td>
                      <td className="px-4 py-3 text-right font-black text-stone-900">
                        ₹{(denomForm.notes500 * 500).toLocaleString('en-IN')}
                      </td>
                    </tr>

                    {/* 200 */}
                    <tr className="hover:bg-[#edf5ef] transition">
                      <td className="px-4 py-3 font-bold text-stone-900">₹200 Notes</td>
                      <td className="px-4 py-3 text-center">
                        <input
                          type="number"
                          min="0"
                          disabled={!canEditDenom}
                          value={denomForm.notes200 === 0 ? '' : denomForm.notes200}
                          placeholder="0"
                          onChange={(e) => {
                            const v = e.target.value;
                            setDenomForm(prev => ({ ...prev, notes200: v === '' ? 0 : (parseInt(v, 10) || 0) }));
                          }}
                          className="w-24 px-2.5 py-1 text-center font-bold text-stone-900 bg-white border border-[#cde0d3] rounded-lg focus:outline-none focus:border-emerald-600 shadow-2xs disabled:bg-stone-100 disabled:text-stone-500"
                        />
                      </td>
                      <td className="px-4 py-3 text-right font-black text-stone-900">
                        ₹{(denomForm.notes200 * 200).toLocaleString('en-IN')}
                      </td>
                    </tr>

                    {/* 100 */}
                    <tr className="hover:bg-[#edf5ef] transition">
                      <td className="px-4 py-3 font-bold text-stone-900">₹100 Notes</td>
                      <td className="px-4 py-3 text-center">
                        <input
                          type="number"
                          min="0"
                          disabled={!canEditDenom}
                          value={denomForm.notes100 === 0 ? '' : denomForm.notes100}
                          placeholder="0"
                          onChange={(e) => {
                            const v = e.target.value;
                            setDenomForm(prev => ({ ...prev, notes100: v === '' ? 0 : (parseInt(v, 10) || 0) }));
                          }}
                          className="w-24 px-2.5 py-1 text-center font-bold text-stone-900 bg-white border border-[#cde0d3] rounded-lg focus:outline-none focus:border-emerald-600 shadow-2xs disabled:bg-stone-100 disabled:text-stone-500"
                        />
                      </td>
                      <td className="px-4 py-3 text-right font-black text-stone-900">
                        ₹{(denomForm.notes100 * 100).toLocaleString('en-IN')}
                      </td>
                    </tr>

                    {/* 50 */}
                    <tr className="hover:bg-[#edf5ef] transition">
                      <td className="px-4 py-3 font-bold text-stone-900">₹50 Notes</td>
                      <td className="px-4 py-3 text-center">
                        <input
                          type="number"
                          min="0"
                          disabled={!canEditDenom}
                          value={denomForm.notes50 === 0 ? '' : denomForm.notes50}
                          placeholder="0"
                          onChange={(e) => {
                            const v = e.target.value;
                            setDenomForm(prev => ({ ...prev, notes50: v === '' ? 0 : (parseInt(v, 10) || 0) }));
                          }}
                          className="w-24 px-2.5 py-1 text-center font-bold text-stone-900 bg-white border border-[#cde0d3] rounded-lg focus:outline-none focus:border-emerald-600 shadow-2xs disabled:bg-stone-100 disabled:text-stone-500"
                        />
                      </td>
                      <td className="px-4 py-3 text-right font-black text-stone-900">
                        ₹{(denomForm.notes50 * 50).toLocaleString('en-IN')}
                      </td>
                    </tr>

                    {/* 20 */}
                    <tr className="hover:bg-[#edf5ef] transition">
                      <td className="px-4 py-3 font-bold text-stone-900">₹20 Notes</td>
                      <td className="px-4 py-3 text-center">
                        <input
                          type="number"
                          min="0"
                          disabled={!canEditDenom}
                          value={denomForm.notes20 === 0 ? '' : denomForm.notes20}
                          placeholder="0"
                          onChange={(e) => {
                            const v = e.target.value;
                            setDenomForm(prev => ({ ...prev, notes20: v === '' ? 0 : (parseInt(v, 10) || 0) }));
                          }}
                          className="w-24 px-2.5 py-1 text-center font-bold text-stone-900 bg-white border border-[#cde0d3] rounded-lg focus:outline-none focus:border-emerald-600 shadow-2xs disabled:bg-stone-100 disabled:text-stone-500"
                        />
                      </td>
                      <td className="px-4 py-3 text-right font-black text-stone-900">
                        ₹{(denomForm.notes20 * 20).toLocaleString('en-IN')}
                      </td>
                    </tr>

                    {/* 10 */}
                    <tr className="hover:bg-[#edf5ef] transition">
                      <td className="px-4 py-3 font-bold text-stone-900">₹10 Notes</td>
                      <td className="px-4 py-3 text-center">
                        <input
                          type="number"
                          min="0"
                          disabled={!canEditDenom}
                          value={denomForm.notes10 === 0 ? '' : denomForm.notes10}
                          placeholder="0"
                          onChange={(e) => {
                            const v = e.target.value;
                            setDenomForm(prev => ({ ...prev, notes10: v === '' ? 0 : (parseInt(v, 10) || 0) }));
                          }}
                          className="w-24 px-2.5 py-1 text-center font-bold text-stone-900 bg-white border border-[#cde0d3] rounded-lg focus:outline-none focus:border-emerald-600 shadow-2xs disabled:bg-stone-100 disabled:text-stone-500"
                        />
                      </td>
                      <td className="px-4 py-3 text-right font-black text-stone-900">
                        ₹{(denomForm.notes10 * 10).toLocaleString('en-IN')}
                      </td>
                    </tr>

                    {/* Coins */}
                    <tr className="hover:bg-[#edf5ef] transition">
                      <td className="px-4 py-3 font-bold text-stone-900">Coins (Total)</td>
                      <td className="px-4 py-3 text-center">
                        <input
                          type="number"
                          min="0"
                          disabled={!canEditDenom}
                          value={denomForm.coins === 0 ? '' : denomForm.coins}
                          placeholder="0"
                          onChange={(e) => {
                            const v = e.target.value;
                            setDenomForm(prev => ({ ...prev, coins: v === '' ? 0 : (parseInt(v, 10) || 0) }));
                          }}
                          className="w-24 px-2.5 py-1 text-center font-bold text-stone-900 bg-white border border-[#cde0d3] rounded-lg focus:outline-none focus:border-emerald-600 shadow-2xs disabled:bg-stone-100 disabled:text-stone-500"
                        />
                      </td>
                      <td className="px-4 py-3 text-right font-black text-stone-900">
                        ₹{denomForm.coins.toLocaleString('en-IN')}
                      </td>
                    </tr>

                    {/* Subtotal Physical Vault Cash */}
                    <tr className="bg-[#edf5ef] font-black text-[#164b29]">
                      <td colSpan={2} className="px-4 py-3">SUBTOTAL: PHYSICAL VAULT CASH</td>
                      <td className="px-4 py-3 text-right text-sm">
                        ₹{physicalCashCounted.toLocaleString('en-IN')}
                      </td>
                    </tr>

                    {/* SB Acc */}
                    <tr className="hover:bg-[#edf5ef] transition">
                      <td className="px-4 py-3 font-bold text-blue-900">SB Acc (Bank Savings Receipts)</td>
                      <td className="px-4 py-3 text-center">
                        <input
                          type="number"
                          min="0"
                          disabled={!canEditDenom}
                          value={denomForm.sbAcc === 0 ? '' : denomForm.sbAcc}
                          placeholder="0"
                          onChange={(e) => {
                            const v = e.target.value;
                            setDenomForm(prev => ({ ...prev, sbAcc: v === '' ? 0 : (parseFloat(v) || 0) }));
                          }}
                          className="w-24 px-2.5 py-1 text-center font-bold text-stone-900 bg-white border border-[#cde0d3] rounded-lg focus:outline-none focus:border-emerald-600 shadow-2xs disabled:bg-stone-100 disabled:text-stone-500"
                        />
                      </td>
                      <td className="px-4 py-3 text-right font-black text-blue-900">
                        ₹{denomForm.sbAcc.toLocaleString('en-IN')}
                      </td>
                    </tr>

                    {/* CA Acc */}
                    <tr className="hover:bg-[#edf5ef] transition">
                      <td className="px-4 py-3 font-bold text-blue-900">
                        <div>
                          CA Acc (Current Account Cash Balance)
                          {Number(denomData?.pendingStaffCaTotal || 0) > 0 && (
                            <span className="ml-1.5 text-[11px] font-mono font-bold text-amber-800">
                              (Pending Staff CA: ₹{Number(denomData.pendingStaffCaTotal).toLocaleString('en-IN')})
                            </span>
                          )}
                        </div>
                        {denomData?.liveBranchCaBalance !== undefined && (
                          <div className="text-[10px] font-semibold text-blue-700 mt-0.5 flex flex-wrap items-center gap-1.5">
                            <span>Live Branch CA: ₹{Number(denomData.liveBranchCaBalance || 0).toLocaleString('en-IN')}</span>
                            {denomData?.caAutoSynced && (
                              <span className="px-1.5 py-0.5 rounded bg-blue-100 text-blue-800 border border-blue-200 font-black">
                                Auto-Synced
                              </span>
                            )}
                            {Number(denomData?.pendingStaffCaTotal || 0) > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-200 font-bold">
                                Credits CA on S1/S2 Approve
                              </span>
                            )}
                            {Number(denomData?.collectionBreakdown?.directOfficeCaCount || 0) > 0 && (
                              <button
                                type="button"
                                onClick={() => {
                                  setDenomBreakdownFilter('DIRECT_OFFICE_CA');
                                  setDenomBreakdownStaff('ALL');
                                  document.getElementById('denom-collection-breakdown')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                                }}
                                className="px-1.5 py-0.5 rounded bg-indigo-100 hover:bg-indigo-200 text-indigo-900 border border-indigo-300 font-black transition cursor-pointer"
                              >
                                Direct Office CA: ₹{Number(denomData.collectionBreakdown.directOfficeCaTotal || 0).toLocaleString('en-IN')} ({denomData.collectionBreakdown.directOfficeCaCount}) →
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-center">
                        <input
                          type="number"
                          min="0"
                          disabled={!canEditDenom}
                          value={denomForm.caAcc === 0 ? '' : denomForm.caAcc}
                          placeholder="0"
                          onChange={(e) => {
                            const v = e.target.value;
                            setDenomForm(prev => ({ ...prev, caAcc: v === '' ? 0 : (parseFloat(v) || 0) }));
                          }}
                          className="w-24 px-2.5 py-1 text-center font-bold text-stone-900 bg-white border border-[#cde0d3] rounded-lg focus:outline-none focus:border-emerald-600 shadow-2xs disabled:bg-stone-100 disabled:text-stone-500"
                        />
                      </td>
                      <td className="px-4 py-3 text-right font-black text-blue-900">
                        ₹{denomForm.caAcc.toLocaleString('en-IN')}
                      </td>
                    </tr>

                    {/* Total Counted Cash + SB + CA */}
                    <tr className="bg-[#edf5ef] font-black text-[#164b29] border-t-2 border-[#cde0d3]">
                      <td colSpan={2} className="px-4 py-3 uppercase tracking-wide">
                        TOTAL COUNTED (Physical Cash + SB + CA)
                      </td>
                      <td className="px-4 py-3 text-right text-sm font-mono">
                        ₹{totalVaultCounted.toLocaleString('en-IN')}
                      </td>
                    </tr>
                  </tbody>
                </table>
                </div>
              </div>
            </div>

            {/* Right 1 Col: Live Tally & Verification Card */}
            <div className="space-y-4">
              <div className="glass-card p-5 rounded-2xl space-y-4">
                <h3 className="text-sm font-black text-stone-900">Tally Verification</h3>

                <div className="space-y-2.5 text-xs">
                  <div className="flex items-center justify-between p-2.5 rounded-xl bg-[#f5faf6] border border-[#dcebe0]">
                    <span className="font-semibold text-stone-600">Physical Vault Cash</span>
                    {isDenomLoading ? (
                      <span className="h-4 w-20 glass-skeleton rounded inline-block" />
                    ) : (
                      <strong className="font-black text-stone-900">₹{physicalCashCounted.toLocaleString('en-IN')}</strong>
                    )}
                  </div>

                  <div className="flex items-center justify-between p-2.5 rounded-xl bg-[#f5faf6] border border-[#dcebe0]">
                    <span className="font-semibold text-stone-600">Bank Accounts (SB + CA)</span>
                    {isDenomLoading ? (
                      <span className="h-4 w-20 glass-skeleton rounded inline-block" />
                    ) : (
                      <strong className="font-black text-blue-900">₹{(denomForm.sbAcc + denomForm.caAcc).toLocaleString('en-IN')}</strong>
                    )}
                  </div>

                  <div className="flex items-center justify-between p-2.5 rounded-xl bg-[#edf5ef] border border-[#cde0d3]">
                    <span className="font-bold text-stone-900">Total Counted Cash & Accounts</span>
                    {isDenomLoading ? (
                      <span className="h-5 w-24 glass-skeleton rounded inline-block" />
                    ) : (
                      <strong className="font-black text-stone-900 text-sm">₹{totalVaultCounted.toLocaleString('en-IN')}</strong>
                    )}
                  </div>

                  <div className="flex items-center justify-between p-2.5 rounded-xl bg-[#edf5ef] border border-[#cde0d3]">
                    <span className="font-bold text-[#164b29]">
                      {postCloseVaultNet !== 0 && denomData?.collectionBreakdown?.vaultClosedAt
                        ? 'System Balance (As of Vault Close)'
                        : 'System Ledger Cash Balance'}
                    </span>
                    {(isDenomLoading || isLedgerLoading) ? (
                      <span className="h-5 w-24 glass-skeleton rounded inline-block" />
                    ) : (
                      <strong className="font-black text-[#164b29] text-sm">₹{currentSystemCash.toLocaleString('en-IN')}</strong>
                    )}
                  </div>

                  {denomData?.collectionBreakdown?.vaultClosedAt && (
                    <div className="flex items-center justify-between px-2.5 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-[11px]">
                      <span className="font-bold">Vault Denomination Closed</span>
                      <span className="font-mono font-black">
                        {new Date(denomData.collectionBreakdown.vaultClosedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Kolkata' })}
                        {denomData.collectionBreakdown.vaultClosedByName ? ` • ${denomData.collectionBreakdown.vaultClosedByName}` : ''}
                      </span>
                    </div>
                  )}

                  {pendingRecloseNet !== 0 && denomData?.collectionBreakdown?.vaultClosedAt && (
                    <div className="flex items-center justify-between px-2.5 py-2 rounded-xl bg-emerald-50/80 border border-emerald-300 text-emerald-950 text-[11px] font-bold">
                      <span>Post-Close Activity (Rolls to Tomorrow unless Re-Closed)</span>
                      <span className="font-mono font-black">
                        {pendingRecloseNet > 0 ? '+' : ''}₹{pendingRecloseNet.toLocaleString('en-IN')} (Now: ₹{unfrozenClosingBalance.toLocaleString('en-IN')})
                      </span>
                    </div>
                  )}

                  {Number(denomData?.collectionBreakdown?.afterAnyCloseTotal || 0) > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setDenomBreakdownFilter('AFTER_CLOSE');
                        setDenomBreakdownStaff('ALL');
                        document.getElementById('denom-collection-breakdown')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                      }}
                      className="w-full flex items-center justify-between px-2.5 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-950 text-[11px] font-bold transition cursor-pointer"
                    >
                      <span>Collected After Close</span>
                      <span className="font-mono font-black">
                        ₹{Number(denomData.collectionBreakdown.afterAnyCloseTotal).toLocaleString('en-IN')} →
                      </span>
                    </button>
                  )}
                </div>

                {/* Tally Status Banner */}
                {(isDenomLoading || isLedgerLoading) ? (
                  <div className="p-4 rounded-xl glass-skeleton text-center space-y-2">
                    <div className="h-4 w-32 bg-stone-200/80 rounded mx-auto" />
                    <div className="h-3 w-48 bg-stone-200/60 rounded mx-auto" />
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    <div className={`p-4 rounded-xl border text-center space-y-1 ${isTallied
                        ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                        : 'bg-rose-50 border-rose-300 text-rose-900'
                      }`}>
                      <div className="flex items-center justify-center gap-1.5 font-black text-sm">
                        {isTallied ? (
                          <>
                            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                            <span>TALLIED (0 Variance)</span>
                          </>
                        ) : (
                          <>
                            <AlertTriangle className="w-4 h-4 text-rose-600" />
                            <span>VARIANCE: ₹{Math.abs(variance).toLocaleString('en-IN')}</span>
                          </>
                        )}
                      </div>
                      <p className="text-[11px] font-medium opacity-90">
                        {isTallied
                          ? 'Counted cash and bank accounts perfectly match the canonical ledger balance.'
                          : variance > 0
                            ? `Counted physical cash is ₹${variance.toLocaleString('en-IN')} higher than system balance.`
                            : `Counted physical cash is ₹${Math.abs(variance).toLocaleString('en-IN')} lower than system balance.`}
                      </p>
                    </div>

                    {/* Variance & Unapproved Staff Explanation + Reason Box */}
                    {(!isTallied || unapprovedStaffInfo.sessions.length > 0 || Boolean((displayedNotes || '').trim())) && (
                      <div className={`p-3 rounded-xl border space-y-2 text-[11px] ${
                        !isTallied
                          ? 'bg-amber-50/90 dark:bg-amber-950/30 border-amber-300 dark:border-amber-800/50 text-stone-800 dark:text-stone-200'
                          : 'bg-sky-50/80 dark:bg-sky-950/30 border-sky-200 dark:border-sky-800/50 text-sky-950 dark:text-sky-200'
                      }`}>
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-black">
                            {!isTallied ? 'Why is this variance showing?' : 'Unapproved Staff Carryover / Note'}
                          </span>
                          {unapprovedStaffInfo.sessions.length > 0 ? (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-200/80 dark:bg-amber-900/60 text-amber-950 dark:text-amber-200">
                              {unapprovedStaffInfo.sessions.length} Unapproved Staff • ₹{unapprovedStaffInfo.totalUnapproved.toLocaleString('en-IN')}
                            </span>
                          ) : !isTallied ? (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-100 dark:bg-emerald-900/50 text-emerald-800 dark:text-emerald-200">
                              All Staff Approved
                            </span>
                          ) : null}
                        </div>

                        {unapprovedStaffInfo.sessions.length > 0 && (
                          <div className="space-y-1">
                            {unapprovedStaffInfo.sessions.map((u) => (
                              <div
                                key={`${u.staffName}-${u.sessionNumber}`}
                                className="flex items-center justify-between gap-2 px-2 py-1 rounded-lg bg-white/80 dark:bg-[#0d1d14]/80 border border-amber-200/80 dark:border-amber-800/40"
                              >
                                <span className="font-bold">
                                  {u.label}{' '}
                                  <span className="text-[10px] font-black text-rose-700 dark:text-rose-400">
                                    • {u.status}
                                  </span>
                                </span>
                                <span className="font-mono font-black">₹{u.amount.toLocaleString('en-IN')}</span>
                              </div>
                            ))}

                            {!isTallied && !isVaultClosed && (
                              <div className="flex items-center justify-between gap-2 px-2 py-1 rounded-lg bg-white/60 dark:bg-[#0d1d14]/60 border border-amber-200/60 dark:border-amber-800/30">
                                <span className="font-semibold text-stone-600 dark:text-stone-300">
                                  {isExactUnapprovedMatch
                                    ? 'Remaining Cash / Bank Difference'
                                    : 'Remaining Diff (excl. unapproved staff)'}
                                </span>
                                <span className={`font-mono font-black ${isExactUnapprovedMatch ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'}`}>
                                  {isExactUnapprovedMatch
                                    ? '₹0 (Exact match to unapproved staff)'
                                    : `₹${Math.abs(netVarianceExcludingUnapproved).toLocaleString('en-IN')} ${netVarianceExcludingUnapproved < 0 ? 'lower' : 'higher'}`}
                                </span>
                              </div>
                            )}

                            {isVaultClosed && (
                              <p className="text-[10px] font-semibold text-amber-900 dark:text-amber-300 px-0.5">
                                {variance > 0 && isExactUnapprovedMatch
                                  ? `Unapproved staff collection(s) (₹${unapprovedStaffInfo.totalUnapproved.toLocaleString('en-IN')}) rolled to tomorrow on Vault Close, but counted vault cash still includes that amount (+₹${variance.toLocaleString('en-IN')} excess).`
                                  : `Unapproved staff handover(s) totaling ₹${unapprovedStaffInfo.totalUnapproved.toLocaleString('en-IN')} moved to tomorrow on Vault Close.`}
                              </p>
                            )}
                          </div>
                        )}

                        {unapprovedStaffInfo.sessions.length === 0 && !isTallied && (
                          <p className="text-[10px] font-medium text-stone-700 dark:text-stone-300">
                            All staff handovers are approved. Difference is between counted Vault Cash/SB/CA (₹{totalVaultCounted.toLocaleString('en-IN')}) and System Balance (₹{currentSystemCash.toLocaleString('en-IN')}).
                          </p>
                        )}

                        {canEditDenom && !isConsolidated && selectedBranchId ? (
                          <div className="space-y-1 pt-0.5">
                            <div className="flex items-center justify-between gap-2">
                              <label className="font-bold text-stone-700 dark:text-stone-300 text-[10px] uppercase tracking-wider">
                                Variance / Handover Reason (Auto-updated, Editable)
                              </label>
                            </div>
                            <textarea
                              rows={2}
                              value={displayedNotes}
                              onChange={(e) => {
                                const val = e.target.value;
                                setManualNotesTouched({ base: baseDenomForm, touched: val.trim() !== '' });
                                setDenomForm((prev) => ({ ...prev, notes: val }));
                              }}
                              placeholder={suggestedVarianceNote || 'Enter reason for variance or unapproved staff handover...'}
                              className="w-full px-2.5 py-1.5 bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-lg text-[11px] font-medium text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-600"
                            />
                          </div>
                        ) : (displayedNotes || '').trim() ? (
                          <div className="px-2 py-1.5 rounded-lg bg-white/80 dark:bg-[#0d1d14]/80 border border-amber-200/80 dark:border-amber-800/40">
                            <span className="font-bold text-[10px] uppercase tracking-wider text-stone-500 dark:text-stone-400 block">
                              Saved Reason / Note
                            </span>
                            <span className="font-semibold text-stone-900 dark:text-stone-100">{displayedNotes}</span>
                          </div>
                        ) : null}
                      </div>
                    )}
                  </div>
                )}

                {!canEdit ? (
                  <div className="w-full py-2.5 px-3 bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-emerald-800/40 rounded-xl text-xs text-amber-800 dark:text-amber-300 font-bold text-center">
                    🔒 Read-Only Mode: Denomination certification requires EDIT permission.
                  </div>
                ) : isPastDenomDate && !isAdmin && !isBranchAdmin ? (
                  <div className="w-full py-2.5 px-3 bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-emerald-800/40 rounded-xl text-xs text-amber-900 dark:text-amber-200 font-bold flex items-center justify-center gap-2">
                    <Lock className="w-3.5 h-3.5 shrink-0 text-amber-700 dark:text-amber-300" />
                    <span>Past-date denominations ({selectedDate}) require Branch Admin request + Main Admin approval.</span>
                  </div>
                ) : !selectedBranchId ? (
                  <div className="w-full py-2.5 px-3 bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-emerald-800/40 rounded-xl text-xs text-amber-800 dark:text-amber-300 font-bold text-center">
                    Select a specific branch above to save &amp; certify denominations.
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleSaveDenominations()}
                    disabled={saveDenomMutation.isPending || isDenomLoading || isLedgerLoading || isLedgerPlaceholder}
                    className="w-full py-2.5 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white rounded-xl text-xs font-black shadow-md shadow-emerald-950/20 transition cursor-pointer disabled:opacity-50"
                  >
                    {saveDenomMutation.isPending
                      ? 'Submitting...'
                      : canRequestPastDenom
                        ? 'Request Previous-Day Approval'
                        : canEditPastDenomDirectly
                          ? 'Update & Certify Previous-Day Denomination'
                          : 'Save & Certify Daily Denomination'}
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Staff Handovers & Post-Close Carry-Forward Overview — 2 Separate Sessions */}
          {Object.keys(denomData?.staffExpectedCollections || {}).length > 0 && (
            <div className="glass-card p-5 rounded-2xl space-y-5">
              <div>
                <h3 className="text-sm font-black text-stone-900 dark:text-stone-100">Staff Handovers &amp; Post-Close Collections ({selectedDate})</h3>
                <p className="text-[11px] text-stone-500 dark:text-stone-400">
                  Separate Session #1 (morning/first submission) and Session #2 (evening/post-S1 submission) handovers, approval status, and any after-close carryover.
                </p>
              </div>

              {([1, 2] as const).map((sessNum) => (
                <div key={`cashbook-sess-${sessNum}`} className="space-y-2.5 pt-3 border-t border-[#dcebe0] dark:border-[#244733] first:border-t-0 first:pt-0">
                  <div className="flex items-center gap-2">
                    <span className={`px-2 py-0.5 rounded-md text-[10px] font-black ${
                      sessNum === 1 ? 'bg-[#1f6337] text-white' : 'bg-sky-700 text-white'
                    }`}>
                      Session #{sessNum}
                    </span>
                    <h4 className="text-xs font-black uppercase tracking-wider text-stone-800 dark:text-stone-200">
                      {sessNum === 1
                        ? 'Session #1 Handovers (Morning / First Submission)'
                        : 'Session #2 Handovers (Evening / After Session #1 Close)'}
                    </h4>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                    {Object.entries(denomData?.staffExpectedCollections || {}).map(([normKey, info]: [string, any]) => {
                      const saved = findSavedStaffDenomEntry(denomData?.denomination?.staffDenominations || [], normKey, sessNum);
                      const sessInfo = sessNum === 2 ? info.session2 : info.session1;
                      const sessExpectedTotal = Number(sessInfo?.total ?? (sessNum === 1 ? info.total : 0) ?? 0);
                      const sessCashTotal = Number(sessInfo?.cashTotal ?? sessExpectedTotal);
                      const sessDigitalTotal = Number(sessInfo?.digitalTotal || 0);
                      const sessReimburseAmt = Math.max(0, -sessCashTotal);
                      const sessSubmittableTotal = sessCashTotal < 0 ? sessDigitalTotal : sessExpectedTotal;
                      const sessGrossTotal = Number(sessInfo?.grossTotal ?? sessExpectedTotal);
                      const sessSavingsRefundDeduction = Number(sessInfo?.savingsRefundDeduction || 0);
                      const sessCaTotal = Number(sessInfo?.caTotal || 0);
                      const sessClosedAt = sessInfo?.closedAt || (sessNum === 1 ? info.s1ClosedAt : info.s2ClosedAt);

                      const statusLabel = saved?.approvalStatus
                        ? (isPastDenomDate && (sessExpectedTotal !== 0 || sessReimburseAmt > 0) && saved.approvalStatus !== 'APPROVED'
                            ? (saved.approvalStatus === 'REJECTED' ? 'REJECTED • UNAPPROVED' : 'UNAPPROVED')
                            : saved.approvalStatus)
                        : (sessNum === 2 && !info.s1ClosedAt
                            ? 'WAIT FOR S1'
                            : 'NOT SUBMITTED');
                      const isUnapprovedHighlight =
                        (saved?.approvalStatus === 'REJECTED') ||
                        (isPastDenomDate && (sessExpectedTotal !== 0 || sessReimburseAmt > 0) && saved?.approvalStatus !== 'APPROVED') ||
                        (!saved && (sessExpectedTotal !== 0 || sessReimburseAmt > 0) && !(sessNum === 2 && !info.s1ClosedAt));

                      return (
                        <div key={`${normKey}-${sessNum}`} className="p-3.5 rounded-xl bg-[#f5faf6] dark:bg-[#112419] border border-[#cde0d3] dark:border-[#244733] text-xs space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-black text-stone-900 dark:text-stone-100 uppercase">{info.staffName} (S{sessNum})</span>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() =>
                                  setViewingStaffDenom({
                                    staffName: saved?.staffName || info.staffName,
                                    sessionNumber: sessNum,
                                    saved: saved || null,
                                    expectedTotal: sessExpectedTotal,
                                    grossTotal: sessGrossTotal,
                                    savingsRefundDeduction: sessSavingsRefundDeduction,
                                    caExpectedTotal: sessCaTotal,
                                    statusLabel,
                                    closedAt: saved?.closedAt || sessClosedAt
                                  })
                                }
                                title={`View ${info.staffName} Session #${sessNum} denomination breakdown`}
                                className="p-1 rounded-lg bg-white dark:bg-[#102218] hover:bg-emerald-50 dark:hover:bg-[#173122] border border-[#cde0d3] dark:border-[#244733] text-stone-700 dark:text-stone-200 hover:text-emerald-900 transition cursor-pointer shadow-2xs"
                              >
                                <Eye className="w-3.5 h-3.5" />
                              </button>
                              <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                                saved?.approvalStatus === 'APPROVED'
                                  ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800'
                                  : isUnapprovedHighlight
                                  ? 'bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300 border border-rose-300 dark:border-rose-800'
                                  : (sessNum === 2 && !info.s1ClosedAt) || (!saved && sessExpectedTotal === 0)
                                  ? 'bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-300 border border-stone-300 dark:border-stone-700'
                                  : 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800'
                              }`}>
                                {statusLabel}
                              </span>
                            </div>
                          </div>
                          <div className="flex justify-between font-mono text-[11px] text-stone-700 dark:text-stone-300">
                            <span>S{sessNum} Handover Due:</span>
                            <strong className={sessExpectedTotal < 0 ? 'text-rose-700 dark:text-rose-400 font-black' : 'text-stone-950 dark:text-white'}>
                              {sessExpectedTotal < 0 ? `-₹${Math.abs(sessExpectedTotal).toLocaleString('en-IN')}` : `₹${sessExpectedTotal.toLocaleString('en-IN')}`}
                            </strong>
                          </div>
                          {sessReimburseAmt > 0 && (
                            <div className="px-2 py-1 rounded bg-rose-100/90 dark:bg-rose-950/50 border border-rose-300 dark:border-rose-800 text-rose-950 dark:text-rose-200 font-mono text-[10px] font-bold">
                              Office Owes / Reimburse Staff: ₹{sessReimburseAmt.toLocaleString('en-IN')} {sessDigitalTotal > 0 ? `(Submit Digital: ₹${sessDigitalTotal.toLocaleString('en-IN')})` : '(Submit ₹0 Cash)'}
                            </div>
                          )}
                          {sessSavingsRefundDeduction > 0 && (
                            <div className="px-2 py-1 rounded bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-900 dark:text-rose-200 font-mono text-[10px] font-semibold">
                              Gross ₹{sessGrossTotal.toLocaleString('en-IN')} − Savings Refund ₹{sessSavingsRefundDeduction.toLocaleString('en-IN')} = Net {sessExpectedTotal < 0 ? `-₹${Math.abs(sessExpectedTotal).toLocaleString('en-IN')}` : `₹${sessExpectedTotal.toLocaleString('en-IN')}`}
                            </div>
                          )}
                          {sessCaTotal > 0 && (
                            <div className="flex justify-between font-mono text-[10px] text-blue-800 dark:text-blue-300">
                              <span>CA Acc ({saved?.approvalStatus === 'APPROVED' ? 'Approved CA' : 'Pending CA'}: ₹{sessCaTotal.toLocaleString('en-IN')}):</span>
                              <strong className="font-black">₹{Number(saved?.caAcc || 0).toLocaleString('en-IN')}</strong>
                            </div>
                          )}
                          <div className="flex justify-between font-mono text-[11px] text-stone-700 dark:text-stone-300">
                            <span>Submitted Tally:</span>
                            <strong className="text-emerald-800 dark:text-emerald-400">₹{Number(saved?.total || 0).toLocaleString('en-IN')}</strong>
                          </div>
                          {sessNum === 1 && Number(info.carriedForwardTotal || 0) > 0 && (
                            <div className="px-2 py-1 rounded bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800 text-sky-900 dark:text-sky-200 font-mono text-[10px] font-semibold">
                              Includes Prior Post-Close: +₹{Number(info.carriedForwardTotal).toLocaleString('en-IN')}
                            </div>
                          )}
                          {saved?.submittedByName && (
                            <div className="text-[10px] text-stone-600 dark:text-stone-300 font-semibold">
                              Submitted by: <strong className="text-stone-900 dark:text-white">{saved.submittedByName}</strong>
                            </div>
                          )}
                          {saved?.remarks && (
                            <div className="text-[10px] text-stone-700 dark:text-stone-200 bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded px-2 py-0.5 break-words">
                              Remarks: <strong>{saved.remarks}</strong>
                            </div>
                          )}
                          {saved?.approvalStatus === 'APPROVED' && sessClosedAt && (
                            <div className="text-[10px] text-emerald-800 dark:text-emerald-300 font-mono font-semibold">
                              Closed at {new Date(saved.closedAt || sessClosedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Kolkata' })}
                            </div>
                          )}
                          {isPastDenomDate && sessExpectedTotal > 0 && saved?.approvalStatus !== 'APPROVED' && (
                            <div className="mt-1 flex items-start gap-2 px-2.5 py-2 rounded-xl bg-amber-50/90 dark:bg-amber-950/30 border border-amber-300/80 dark:border-amber-800/50 text-amber-950 dark:text-amber-200 shadow-2xs">
                              <div className="p-1 rounded-lg bg-amber-200/80 dark:bg-amber-900/60 text-amber-800 dark:text-amber-300 shrink-0 mt-0.5">
                                <Lock className="w-3 h-3" />
                              </div>
                              <div className="min-w-0 leading-tight">
                                <span className="block text-[10px] font-black uppercase tracking-wider text-amber-900 dark:text-amber-300">
                                  Past Day Locked
                                </span>
                                <span className="block text-[10px] font-semibold text-amber-800/90 dark:text-amber-200/90 mt-0.5">
                                  {saved ? 'Unapproved' : 'Not submitted'} — rolled forward to next day
                                </span>
                              </div>
                            </div>
                          )}
                          {canReviewStaffDenom && !isPastDenomDate && selectedBranchId && saved && saved.approvalStatus !== 'APPROVED' && (
                            <div className="flex items-center gap-1.5 pt-1">
                              <button
                                type="button"
                                disabled={reviewDenomMutation.isPending}
                                onClick={async () => {
                                  const ok = await uiConfirm({
                                    title: `Approve ${info.staffName} (Session #${sessNum})?`,
                                    subtitle: `${selectedDate} • ${selectedBranch?.name || 'Branch'}`,
                                    message: `Are you sure you want to approve ${info.staffName}'s Session #${sessNum} handover (Submitted: ₹${Number(saved?.total || 0).toLocaleString('en-IN')} vs Expected: ${sessExpectedTotal < 0 ? `-₹${Math.abs(sessExpectedTotal).toLocaleString('en-IN')} • Settle ₹${sessSubmittableTotal.toLocaleString('en-IN')}` : `₹${sessExpectedTotal.toLocaleString('en-IN')}`})?`,
                                    details: sessReimburseAmt > 0
                                      ? `Approving settles this negative handover cleanly (Office reimburses ₹${sessReimburseAmt.toLocaleString('en-IN')} excess savings cash paid by ${info.staffName}).`
                                      : 'Approving certifies this handover and credits any linked Current Account receipts to the branch balance.',
                                    tone: 'info',
                                    confirmLabel: `Yes, Approve S${sessNum}`
                                  });
                                  if (!ok) return;
                                  reviewDenomMutation.mutate({
                                    branchId: selectedBranchId,
                                    date: selectedDate,
                                    staffName: saved.staffName || info.staffName,
                                    sessionNumber: sessNum,
                                    action: 'APPROVE'
                                  });
                                }}
                                className="flex-1 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[10px] font-black cursor-pointer disabled:opacity-50"
                              >
                                {reviewDenomMutation.isPending ? 'Approving...' : `Approve S${sessNum}`}
                              </button>
                              <button
                                type="button"
                                disabled={reviewDenomMutation.isPending}
                                onClick={async () => {
                                  const ok = await uiConfirm({
                                    title: `Reject ${info.staffName} (Session #${sessNum})?`,
                                    subtitle: `${selectedDate} • ${selectedBranch?.name || 'Branch'}`,
                                    message: `Are you sure you want to reject ${info.staffName}'s Session #${sessNum} denomination submission (₹${Number(saved?.total || 0).toLocaleString('en-IN')})?`,
                                    details: 'Staff will need to recount and re-submit their handover denomination.',
                                    tone: 'danger',
                                    confirmLabel: `Yes, Reject S${sessNum}`
                                  });
                                  if (!ok) return;
                                  reviewDenomMutation.mutate({
                                    branchId: selectedBranchId,
                                    date: selectedDate,
                                    staffName: saved.staffName || info.staffName,
                                    sessionNumber: sessNum,
                                    action: 'REJECT',
                                    rejectionReason: 'Rejected from Cashbook verification'
                                  });
                                }}
                                className="px-2.5 py-1 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-[10px] font-black cursor-pointer disabled:opacity-50"
                              >
                                {reviewDenomMutation.isPending ? 'Rejecting...' : 'Reject'}
                              </button>
                            </div>
                          )}
                          {canReviewStaffDenom && !isPastDenomDate && selectedBranchId && !saved && sessReimburseAmt > 0 && sessDigitalTotal === 0 && !(sessNum === 2 && !info.s1ClosedAt) && (
                            <div className="pt-1">
                              <button
                                type="button"
                                disabled={reviewDenomMutation.isPending}
                                onClick={async () => {
                                  const ok = await uiConfirm({
                                    title: `Settle & Approve ${info.staffName} (Session #${sessNum})?`,
                                    subtitle: `${selectedDate} • ${selectedBranch?.name || 'Branch'}`,
                                    message: `${info.staffName} collected ₹${sessGrossTotal.toLocaleString('en-IN')} cash and paid ₹${sessSavingsRefundDeduction.toLocaleString('en-IN')} savings refund (Net: -₹${sessReimburseAmt.toLocaleString('en-IN')}). Approve ₹0 cash handover & reimburse ₹${sessReimburseAmt.toLocaleString('en-IN')} from Branch Vault?`,
                                    details: 'Certifies Session #' + sessNum + ' directly without waiting for a ₹0 denomination submission.',
                                    tone: 'warning',
                                    confirmLabel: `Yes, Settle & Approve S${sessNum}`
                                  });
                                  if (!ok) return;
                                  reviewDenomMutation.mutate({
                                    branchId: selectedBranchId,
                                    date: selectedDate,
                                    staffName: info.staffName,
                                    sessionNumber: sessNum,
                                    action: 'APPROVE'
                                  });
                                }}
                                className="w-full py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-[10px] font-black cursor-pointer disabled:opacity-50"
                              >
                                {reviewDenomMutation.isPending ? 'Settling...' : `Settle & Approve S${sessNum} (Reimburse ₹${sessReimburseAmt.toLocaleString('en-IN')})`}
                              </button>
                            </div>
                          )}
                          {sessNum === 2 && Number(info.postCloseNextDayTotal || 0) > 0 && (Boolean(info.s2ClosedAt || denomData?.collectionBreakdown?.vaultClosedAt || isPastDenomDate) || Number(info.postCloseNextDayTotal) > Number(info.session2?.total || 0)) && (
                            <button
                              type="button"
                              onClick={() => {
                                setDenomBreakdownFilter('AFTER_CLOSE');
                                setDenomBreakdownStaff(normKey);
                                document.getElementById('denom-collection-breakdown')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                              }}
                              className="w-full text-left px-2 py-1 rounded bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200 font-mono text-[10px] font-bold transition cursor-pointer flex items-center justify-between"
                              title="Click to inspect itemized post-close receipts below"
                            >
                              <span>After-Close (Next Day): ₹{Number(info.postCloseNextDayTotal).toLocaleString('en-IN')}</span>
                              <span>View →</span>
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}

              {/* Option A: Read-Only Office Counter & Branch Vault Cash Summary */}
              {(() => {
                const os = denomData?.collectionBreakdown?.officeSummary;
                if (!os) return null;
                const hasActivity =
                  Number(os.officeCounterCount || 0) > 0 ||
                  Number(os.vaultRefundCount || 0) > 0 ||
                  Number(os.directOfficeCaCount || 0) > 0 ||
                  Number(os.postCloseOfficeCounterTotal || 0) > 0 ||
                  Number(os.postCloseVaultRefundTotal || 0) > 0;
                if (!hasActivity) return null;
                const netImpact = Number(os.netOfficeCashImpact || 0);
                return (
                  <div className="pt-3 border-t border-[#dcebe0] dark:border-[#244733] space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="px-2 py-0.5 rounded-md text-[10px] font-black bg-emerald-900 text-emerald-100">
                          Office Vault
                        </span>
                        <h4 className="text-xs font-black uppercase tracking-wider text-stone-800 dark:text-stone-100">
                          Office Counter Closures &amp; Branch Vault Refunds (Non-Staff)
                        </h4>
                      </div>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-sky-100 dark:bg-sky-950/60 text-sky-900 dark:text-sky-200 border border-sky-200 dark:border-sky-800">
                        VAULT CERTIFIED DIRECTLY
                      </span>
                    </div>
                    <div className="p-3.5 rounded-xl bg-[#f5faf6] dark:bg-[#112419] border border-[#cde0d3] dark:border-[#244733] text-xs space-y-1.5">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 font-mono text-[11px]">
                        <div className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#102218] border border-[#dcebe0] dark:border-[#244733]">
                          <span className="text-stone-600 dark:text-stone-300">Office Counter Receipts ({Number(os.officeCounterCount || 0)}):</span>
                          <strong className="text-emerald-800 dark:text-emerald-400 font-black">+₹{Number(os.officeCounterCashTotal || 0).toLocaleString('en-IN')}</strong>
                        </div>
                        <div className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#102218] border border-[#dcebe0] dark:border-[#244733]">
                          <span className="text-stone-600 dark:text-stone-300">Vault Savings Refunds ({Number(os.vaultRefundCount || 0)}):</span>
                          <strong className="text-rose-800 dark:text-rose-400 font-black">−₹{Number(os.vaultRefundTotal || 0).toLocaleString('en-IN')}</strong>
                        </div>
                        <div className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-emerald-50/70 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800">
                          <span className="font-bold text-stone-800 dark:text-stone-100">Net Office Cash Impact:</span>
                          <strong className={`font-black ${netImpact < 0 ? 'text-rose-800 dark:text-rose-400' : 'text-emerald-800 dark:text-emerald-400'}`}>
                            {netImpact < 0 ? `−₹${Math.abs(netImpact).toLocaleString('en-IN')}` : `+₹${netImpact.toLocaleString('en-IN')}`}
                          </strong>
                        </div>
                      </div>
                      {(Number(os.directOfficeCaCount || 0) > 0 || Number(os.postCloseOfficeCounterTotal || 0) > 0 || Number(os.postCloseVaultRefundTotal || 0) > 0) && (
                        <div className="flex flex-wrap gap-2 pt-0.5 text-[10px] font-mono text-stone-600 dark:text-stone-300">
                          {Number(os.directOfficeCaCount || 0) > 0 && (
                            <span className="px-2 py-0.5 rounded bg-blue-50 dark:bg-blue-950/50 text-blue-900 dark:text-blue-200 border border-blue-200 dark:border-blue-800 font-bold">
                              Direct Office CA ({os.directOfficeCaCount}): ₹{Number(os.directOfficeCaTotal || 0).toLocaleString('en-IN')}
                            </span>
                          )}
                          {(Number(os.postCloseOfficeCounterTotal || 0) > 0 || Number(os.postCloseVaultRefundTotal || 0) > 0) && (
                            <span className="px-2 py-0.5 rounded bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 border border-amber-200 dark:border-amber-800 font-bold">
                              After Vault Close: +₹{Number(os.postCloseOfficeCounterTotal || 0).toLocaleString('en-IN')} / −₹{Number(os.postCloseVaultRefundTotal || 0).toLocaleString('en-IN')}
                            </span>
                          )}
                        </div>
                      )}
                      <p className="text-[10px] text-stone-500 dark:text-stone-400 pt-0.5">
                        Regular route collections entered by Manager for a field officer stay in that officer&apos;s handover card; direct Office Vault closures &amp; payouts are verified directly in Physical Vault Cash above.
                      </p>
                    </div>
                  </div>
                );
              })()}
            </div>
          )}

          {/* Office Vault Cash & Savings Audit (Incoming Counter Receipts + Outgoing Savings Refunds) */}
          {(() => {
            const srList: any[] = denomData?.collectionBreakdown?.savingsRefunds || [];
            const officeVaultIncoming: any[] = (denomData?.collectionBreakdown?.payments || []).filter(
              (p: any) => p.sessionTag === 'OFFICE_COUNTER' || p.staffKey === 'OFFICE_COUNTER' || Boolean(p.directToOfficeCa)
            );
            if (srList.length === 0 && officeVaultIncoming.length === 0) return null;
            const srSum = denomData?.collectionBreakdown?.savingsRefundSummary || {
              count: srList.length,
              totalAmount: srList.reduce((s: number, r: any) => s + Number(r.amount || 0), 0),
              staffDeductedTotal: srList.reduce((s: number, r: any) => s + Number(r.deductedAmount || 0), 0),
              branchVaultTotal: srList.filter((r: any) => r.savingsReturnSource === 'BRANCH_VAULT').reduce((s: number, r: any) => s + Number(r.amount || 0), 0),
              bankTotal: srList.filter((r: any) => r.savingsReturnSource === 'BANK_CA').reduce((s: number, r: any) => s + Number(r.amount || 0), 0)
            };
            const incomingTotal = officeVaultIncoming.reduce((s: number, p: any) => s + Number(p.amount || 0), 0);

            const normalizedRows = [
              ...officeVaultIncoming.map((p: any) => ({
                rowId: `in-${p.id}`,
                direction: 'INCOMING' as const,
                recordedAt: p.recordedAt || p.paymentDate,
                afterVaultClose: Boolean(p.afterVaultClose),
                customerName: p.customerName || 'Customer',
                customerPhone: p.customerPhone || '',
                loanNumber: p.loanNumber || '',
                groupName: p.groupName || 'Group',
                assignedStaffName: p.assignedStaffName || '—',
                handledByName: p.collectedByName || p.staffName || 'Branch Manager',
                mode: p.paymentMethod || 'CASH',
                accountType: p.directToOfficeCa ? 'BANK' : 'CASH',
                sourceKind: p.directToOfficeCa ? 'DIRECT_CA' : 'OFFICE_COUNTER',
                deductedStaffName: '',
                deductedSessionNumber: null as number | null,
                amount: Number(p.amount || 0)
              })),
              ...srList.map((sr: any) => ({
                rowId: `out-${sr.id}`,
                direction: 'OUTGOING' as const,
                recordedAt: sr.recordedAt,
                afterVaultClose: Boolean(sr.afterVaultClose),
                customerName: sr.customerName || 'Customer',
                customerPhone: sr.customerPhone || '',
                loanNumber: sr.loanNumber || '',
                groupName: sr.groupName || 'Group',
                assignedStaffName: sr.assignedStaffName || '—',
                handledByName: sr.issuedByName || 'Branch Manager',
                mode: sr.paymentMethod || sr.accountType || 'CASH',
                accountType: sr.accountType || 'CASH',
                sourceKind: sr.savingsReturnSource || 'BRANCH_VAULT',
                deductedStaffName: sr.deductedStaffName || '',
                deductedSessionNumber: sr.deductedSessionNumber || 1,
                amount: Number(sr.amount || 0)
              }))
            ].sort((a, b) => new Date(b.recordedAt || 0).getTime() - new Date(a.recordedAt || 0).getTime());

            const visibleRows =
              officeAuditFlowFilter === 'INCOMING'
                ? normalizedRows.filter((r) => r.direction === 'INCOMING')
                : officeAuditFlowFilter === 'OUTGOING'
                ? normalizedRows.filter((r) => r.direction === 'OUTGOING')
                : normalizedRows;

            return (
              <div className="glass-card p-5 rounded-2xl space-y-3">
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
                  <div>
                    <h3 className="text-sm font-black text-stone-900">
                      Office Vault Cash &amp; Savings Audit ({selectedDate})
                    </h3>
                    <p className="text-[11px] text-stone-500">
                      Incoming direct Office Vault / Counter collections (+₹) and outgoing customer savings refunds (−₹) recorded today.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] font-black font-mono">
                    <span className="px-2.5 py-1 rounded-xl bg-emerald-50 text-emerald-900 border border-emerald-300">
                      Office Vault Incoming ({officeVaultIncoming.length}): +₹{incomingTotal.toLocaleString('en-IN')}
                    </span>
                    <span className="px-2.5 py-1 rounded-xl bg-rose-50 text-rose-900 border border-rose-200">
                      Savings Refund Outgoing ({srSum.count}): −₹{Number(srSum.totalAmount || 0).toLocaleString('en-IN')}
                    </span>
                    <span className="px-2.5 py-1 rounded-xl bg-amber-50 text-amber-900 border border-amber-300">
                      Paid from Branch Vault: ₹{Number(srSum.branchVaultTotal || 0).toLocaleString('en-IN')}
                    </span>
                    <span className="px-2.5 py-1 rounded-xl bg-sky-50 text-sky-900 border border-sky-200">
                      Deducted from Staff: ₹{Number(srSum.staffDeductedTotal || 0).toLocaleString('en-IN')}
                    </span>
                    {Number(srSum.bankTotal || 0) > 0 && (
                      <span className="px-2.5 py-1 rounded-xl bg-blue-50 text-blue-900 border border-blue-200">
                        Paid via Bank / CA: ₹{Number(srSum.bankTotal || 0).toLocaleString('en-IN')}
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-bold">
                  <button
                    type="button"
                    onClick={() => setOfficeAuditFlowFilter('ALL')}
                    className={`px-3 py-1 rounded-lg border transition cursor-pointer ${
                      officeAuditFlowFilter === 'ALL'
                        ? 'bg-emerald-900 text-white border-emerald-950 shadow-xs'
                        : 'bg-white text-stone-700 border-[#cde0d3] hover:bg-[#edf5ef]'
                    }`}
                  >
                    All ({normalizedRows.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setOfficeAuditFlowFilter('INCOMING')}
                    className={`px-3 py-1 rounded-lg border transition cursor-pointer ${
                      officeAuditFlowFilter === 'INCOMING'
                        ? 'bg-emerald-700 text-white border-emerald-800 shadow-xs'
                        : 'bg-white text-emerald-800 border-emerald-300 hover:bg-emerald-50'
                    }`}
                  >
                    Incoming ({officeVaultIncoming.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setOfficeAuditFlowFilter('OUTGOING')}
                    className={`px-3 py-1 rounded-lg border transition cursor-pointer ${
                      officeAuditFlowFilter === 'OUTGOING'
                        ? 'bg-rose-700 text-white border-rose-800 shadow-xs'
                        : 'bg-white text-rose-800 border-rose-300 hover:bg-rose-50'
                    }`}
                  >
                    Outgoing ({srList.length})
                  </button>
                </div>
                <div className="overflow-x-auto max-h-[320px] overflow-y-auto rounded-xl border border-[#cde0d3]">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="sticky top-0 bg-[#f6f0e4] text-emerald-950 uppercase text-[10px] font-black tracking-wider border-b border-[#cde0d3]">
                      <tr>
                        <th className="py-2 px-3">Time (IST)</th>
                        <th className="py-2 px-3">Type</th>
                        <th className="py-2 px-3">Customer &amp; Loan</th>
                        <th className="py-2 px-3">Group</th>
                        <th className="py-2 px-3">Assigned Staff</th>
                        <th className="py-2 px-3">Handled By</th>
                        <th className="py-2 px-3">Mode</th>
                        <th className="py-2 px-3">Vault / Handover Account</th>
                        <th className="py-2 px-3 text-right">Amount (₹)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#cde0d3] bg-white">
                      {visibleRows.length === 0 ? (
                        <tr>
                          <td colSpan={9} className="py-4 px-3 text-center text-stone-500 text-xs">
                            No {officeAuditFlowFilter === 'INCOMING' ? 'incoming office vault receipts' : officeAuditFlowFilter === 'OUTGOING' ? 'outgoing savings refunds' : 'entries'} recorded on {selectedDate}.
                          </td>
                        </tr>
                      ) : (
                        visibleRows.map((row) => (
                          <tr key={row.rowId} className="hover:bg-[#edf5ef] transition">
                            <td className="py-2 px-3 font-mono text-stone-600 whitespace-nowrap">
                              <div>
                                {row.recordedAt ? new Date(row.recordedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Kolkata' }) : '—'}
                              </div>
                              {row.afterVaultClose && (
                                <span className="inline-block mt-0.5 text-[9px] font-black px-1.5 py-0.2 rounded bg-amber-100 text-amber-900 border border-amber-300">
                                  After Vault Close
                                </span>
                              )}
                            </td>
                            <td className="py-2 px-3 whitespace-nowrap">
                              {row.direction === 'INCOMING' ? (
                                <span className="text-[10px] font-black px-2 py-0.5 rounded bg-emerald-100 text-emerald-900 border border-emerald-300">
                                  INCOMING
                                </span>
                              ) : (
                                <span className="text-[10px] font-black px-2 py-0.5 rounded bg-rose-100 text-rose-900 border border-rose-300">
                                  OUTGOING
                                </span>
                              )}
                            </td>
                            <td className="py-2 px-3">
                              <div className="font-bold text-stone-900">{row.customerName}</div>
                              <div className="text-[10px] text-stone-500 font-mono">
                                {row.customerPhone ? `${row.customerPhone} • ` : ''}{formatShortLoanNumber(row.loanNumber || '')}
                              </div>
                            </td>
                            <td className="py-2 px-3 font-semibold text-stone-700">{row.groupName}</td>
                            <td className="py-2 px-3 text-stone-800 font-semibold">{row.assignedStaffName}</td>
                            <td className="py-2 px-3 text-stone-700 font-medium">{row.handledByName}</td>
                            <td className="py-2 px-3">
                              <span className={`text-[10px] font-black px-1.5 py-0.5 rounded ${
                                row.accountType === 'CASH' ? 'bg-emerald-100 text-emerald-800' : 'bg-blue-100 text-blue-800'
                              }`}>
                                {row.mode}
                              </span>
                            </td>
                            <td className="py-2 px-3 whitespace-nowrap">
                              {row.direction === 'INCOMING' ? (
                                row.sourceKind === 'DIRECT_CA' ? (
                                  <span className="text-[10px] font-black px-2 py-0.5 rounded bg-blue-100 text-blue-900 border border-blue-200">
                                    Direct Office CA
                                  </span>
                                ) : (
                                  <span className="text-[10px] font-black px-2 py-0.5 rounded bg-emerald-100 text-emerald-900 border border-emerald-300">
                                    Received at Office Vault
                                  </span>
                                )
                              ) : row.sourceKind === 'STAFF_HANDOVER' ? (
                                <span className="text-[10px] font-black px-2 py-0.5 rounded bg-rose-100 text-rose-900 border border-rose-300">
                                  Deducted: {row.deductedStaffName} (S{row.deductedSessionNumber || 1})
                                </span>
                              ) : row.sourceKind === 'BANK_CA' ? (
                                <span className="text-[10px] font-black px-2 py-0.5 rounded bg-blue-100 text-blue-900 border border-blue-200">
                                  Bank / CA Account
                                </span>
                              ) : (
                                <span className="text-[10px] font-black px-2 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300">
                                  Paid from Branch Vault
                                </span>
                              )}
                            </td>
                            <td className={`py-2 px-3 text-right font-black font-mono whitespace-nowrap ${
                              row.direction === 'INCOMING' ? 'text-emerald-800' : 'text-rose-800'
                            }`}>
                              {row.direction === 'INCOMING' ? '+' : '−'}₹{Number(row.amount || 0).toLocaleString('en-IN')}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}

          {/* Post-Close & Denomination Day Collection Register */}
          {denomData?.collectionBreakdown && (denomData.collectionBreakdown.payments?.length > 0 || (denomData.collectionBreakdown.carriedInPayments?.length || 0) > 0 || denomData.collectionBreakdown.vaultClosedAt) && (() => {
            const cb = denomData.collectionBreakdown;
            const allPays: any[] = cb.payments || [];
            const carriedInPays: any[] = cb.carriedInPayments || [];
            const allCombinedPays: any[] = [...allPays, ...carriedInPays];
            const directOfficeCaPays = allPays.filter(p => Boolean(p.directToOfficeCa));
            const afterPays = allPays.filter(p => p.isAfterAnyClose);
            const unapprovedRolloutPays = allCombinedPays.filter(p => Boolean(p.unapprovedRolledOut));
            const beforePays = allPays.filter(p => !p.isAfterAnyClose && !p.unapprovedRolledOut);
            const effectiveTab = denomBreakdownFilter === 'AUTO'
              ? 'ALL'
              : denomBreakdownFilter;

            const baseList = effectiveTab === 'AFTER_CLOSE'
              ? afterPays
              : effectiveTab === 'UNAPPROVED_ROLLOUT'
              ? unapprovedRolloutPays
              : effectiveTab === 'BEFORE_CLOSE'
              ? beforePays
              : effectiveTab === 'CARRIED_IN'
              ? carriedInPays
              : effectiveTab === 'TODAY_ONLY'
              ? allPays
              : effectiveTab === 'DIRECT_OFFICE_CA'
              ? directOfficeCaPays
              : allCombinedPays;

            const filteredPays = denomBreakdownStaff === 'ALL'
              ? baseList
              : baseList.filter(p => p.staffKey === denomBreakdownStaff);

            const filteredSum = filteredPays.reduce((s, p) => s + Number(p.amount || 0), 0);
            const combinedSum = Number(cb.totalDayCollected || 0) + Number(cb.carriedInTotal || 0);
            const staffOptionsMap = new Map<string, string>();
            for (const p of allCombinedPays) {
              if (p.staffKey && !staffOptionsMap.has(p.staffKey)) {
                staffOptionsMap.set(p.staffKey, p.staffName);
              }
            }

            return (
              <div id="denom-collection-breakdown" className="glass-card p-5 rounded-2xl space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-black text-stone-900 dark:text-stone-100">
                      Collected Money Register — After Close &amp; Denomination Audit ({selectedDate})
                    </h3>
                    <p className="text-[11px] text-stone-500 dark:text-stone-400">
                      View every collection recorded after staff handover close or branch vault denomination close, alongside pre-close settled receipts.
                    </p>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <select
                      value={denomBreakdownStaff}
                      onChange={(e) => setDenomBreakdownStaff(e.target.value)}
                      className="px-2.5 py-1.5 rounded-xl bg-white dark:bg-[#112419] border border-[#cde0d3] dark:border-[#244733] text-xs font-bold text-stone-800 dark:text-stone-100 focus:outline-none focus:border-emerald-600 cursor-pointer"
                    >
                      <option value="ALL">All Staff ({allCombinedPays.length})</option>
                      {Array.from(staffOptionsMap.entries()).map(([k, name]) => (
                        <option key={k} value={k}>{name}</option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Filter Pills */}
                <div className="flex flex-wrap items-center gap-2">
                  {(carriedInPays.length > 0 || effectiveTab === 'CARRIED_IN') && (
                    <>
                      <button
                        type="button"
                        onClick={() => setDenomBreakdownFilter('CARRIED_IN')}
                        className={`px-3 py-1.5 rounded-xl text-xs font-black transition cursor-pointer border ${
                          effectiveTab === 'CARRIED_IN'
                            ? 'bg-sky-700 text-white border-sky-800 shadow-xs'
                            : 'bg-sky-50 text-sky-900 border-sky-200 hover:bg-sky-100'
                        }`}
                      >
                        From Prior Carryover: ₹{Number(cb.carriedInTotal || 0).toLocaleString('en-IN')} ({carriedInPays.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setDenomBreakdownFilter('TODAY_ONLY')}
                        className={`px-3 py-1.5 rounded-xl text-xs font-black transition cursor-pointer border ${
                          effectiveTab === 'TODAY_ONLY'
                            ? 'bg-amber-700 text-white border-amber-800 shadow-xs'
                            : 'bg-amber-50 text-amber-900 border-amber-200 hover:bg-amber-100'
                        }`}
                      >
                        Same-Day Receipts: ₹{Number(cb.totalDayCollected || 0).toLocaleString('en-IN')} ({allPays.length})
                      </button>
                    </>
                  )}
                  {(unapprovedRolloutPays.length > 0 || effectiveTab === 'UNAPPROVED_ROLLOUT') && (
                    <button
                      type="button"
                      onClick={() => setDenomBreakdownFilter('UNAPPROVED_ROLLOUT')}
                      className={`px-3 py-1.5 rounded-xl text-xs font-black transition cursor-pointer border ${
                        effectiveTab === 'UNAPPROVED_ROLLOUT'
                          ? 'bg-rose-700 text-white border-rose-800 shadow-xs'
                          : 'bg-rose-50 text-rose-900 border-rose-200 hover:bg-rose-100'
                      }`}
                    >
                      Unapproved • Rolled Over: ₹{unapprovedRolloutPays.reduce((s, p) => s + Number(p.amount || 0), 0).toLocaleString('en-IN')} ({unapprovedRolloutPays.length})
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setDenomBreakdownFilter('BEFORE_CLOSE')}
                    className={`px-3 py-1.5 rounded-xl text-xs font-black transition cursor-pointer border ${
                      effectiveTab === 'BEFORE_CLOSE'
                        ? 'bg-emerald-700 text-white border-emerald-800 shadow-xs'
                        : 'bg-emerald-50 text-emerald-900 border-emerald-200 hover:bg-emerald-100'
                    }`}
                  >
                    Before Close / Settled: ₹{Number(cb.beforeCloseTotal || 0).toLocaleString('en-IN')} ({beforePays.length})
                  </button>
                  {(directOfficeCaPays.length > 0 || effectiveTab === 'DIRECT_OFFICE_CA') && (
                    <button
                      type="button"
                      onClick={() => setDenomBreakdownFilter('DIRECT_OFFICE_CA')}
                      className={`px-3 py-1.5 rounded-xl text-xs font-black transition cursor-pointer border ${
                        effectiveTab === 'DIRECT_OFFICE_CA'
                          ? 'bg-indigo-700 text-white border-indigo-800 shadow-xs'
                          : 'bg-indigo-50 text-indigo-900 border-indigo-200 hover:bg-indigo-100'
                      }`}
                    >
                      Direct Office CA: ₹{Number(cb.directOfficeCaTotal || 0).toLocaleString('en-IN')} ({directOfficeCaPays.length})
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setDenomBreakdownFilter('ALL')}
                    className={`px-3 py-1.5 rounded-xl text-xs font-black transition cursor-pointer border ${
                      effectiveTab === 'ALL'
                        ? 'bg-[#0c3122] text-emerald-300 border-emerald-800/50 shadow-xs'
                        : 'bg-white text-stone-700 border-[#cde0d3] hover:bg-[#f5faf6]'
                    }`}
                  >
                    All Day Collections: ₹{combinedSum.toLocaleString('en-IN')} ({allCombinedPays.length})
                  </button>
                  <span className="ml-auto text-xs font-black font-mono text-stone-800 dark:text-stone-200">
                    Showing: ₹{filteredSum.toLocaleString('en-IN')} ({filteredPays.length} receipt{filteredPays.length === 1 ? '' : 's'})
                  </span>
                </div>

                {filteredPays.length === 0 ? (
                  <div className="p-6 text-center rounded-xl bg-[#f5faf6] dark:bg-[#112419] border border-[#cde0d3] dark:border-[#244733] text-xs font-semibold text-stone-500">
                    {effectiveTab === 'AFTER_CLOSE'
                      ? 'No collections were recorded after staff/vault denomination close on this date.'
                      : 'No collections found matching the selected filter.'}
                  </div>
                ) : (
                  <div className="overflow-x-auto max-h-[380px] overflow-y-auto rounded-xl border border-[#cde0d3] dark:border-[#244733]">
                    {(() => {
                      const regSort = ledgerSorts.collectedMoneyReg || null;
                      const onSortReg = (k: string, d?: SortDirection) => toggleLedgerSort('collectedMoneyReg', k, d);
                      const sortedRegPays = regSort
                        ? sortRowsByKey(filteredPays, regSort, {
                            recordedAt: (p: any) => (p.recordedAt ? new Date(p.recordedAt).getTime() : 0),
                            receiptNumber: (p: any) => p.receiptNumber || '',
                            customerName: (p: any) => p.customerName || '',
                            groupName: (p: any) => p.groupName || '',
                            staffName: (p: any) => p.staffName || '',
                            paymentMethod: (p: any) => `${p.paymentMethod || ''} ${p.directToOfficeCa ? 'Office CA' : ''}`,
                            denomStatus: (p: any) => `${p.sessionTag || ''} ${p.afterVaultClose ? '1' : '0'}`,
                            amount: (p: any) => Number(p.amount || 0)
                          })
                        : filteredPays;
                      return (
                    <table className="w-full text-left text-xs border-collapse">
                      <thead className="sticky top-0 bg-emerald-50/90 dark:bg-[#0d2219] text-stone-800 dark:text-stone-200 uppercase text-[10px] font-black tracking-wider border-b border-[#cde0d3] dark:border-[#244733]">
                        <tr>
                          <SortableTh label="Time" sortKey="recordedAt" sortState={regSort} onSort={onSortReg} defaultDir="desc" className="!py-2.5 !px-3" />
                          <SortableTh label="Receipt #" sortKey="receiptNumber" sortState={regSort} onSort={onSortReg} className="!py-2.5 !px-3" />
                          <SortableTh label="Customer" sortKey="customerName" sortState={regSort} onSort={onSortReg} className="!py-2.5 !px-3" />
                          <SortableTh label="Group" sortKey="groupName" sortState={regSort} onSort={onSortReg} className="!py-2.5 !px-3" />
                          <SortableTh label="Collector" sortKey="staffName" sortState={regSort} onSort={onSortReg} className="!py-2.5 !px-3" />
                          <SortableTh label="Mode" sortKey="paymentMethod" sortState={regSort} onSort={onSortReg} className="!py-2.5 !px-3" />
                          <SortableTh label="Denomination Status" sortKey="denomStatus" sortState={regSort} onSort={onSortReg} className="!py-2.5 !px-3" />
                          <SortableTh label="Amount (₹)" sortKey="amount" sortState={regSort} onSort={onSortReg} align="right" defaultDir="desc" className="!py-2.5 !px-3" />
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#e4efe8] dark:divide-[#1f3b2c] bg-white dark:bg-[#15281e]">
                        {sortedRegPays.map((p: any) => (
                          <tr key={p.id} className={p.isAfterAnyClose ? 'bg-amber-50/40 dark:bg-amber-950/20 hover:bg-amber-50/80 transition' : 'hover:bg-[#f5faf6] dark:hover:bg-[#1a3326] transition'}>
                            <td className="py-2 px-3 font-mono text-stone-600 dark:text-stone-300 whitespace-nowrap">
                              {p.recordedAt ? new Date(p.recordedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Kolkata' }) : '—'}
                            </td>
                            <td className="py-2 px-3 font-mono font-bold text-stone-900 dark:text-stone-100 whitespace-nowrap">
                              {p.receiptNumber || '—'}
                            </td>
                            <td className="py-2 px-3">
                              <div className="font-bold text-stone-900 dark:text-stone-100">{p.customerName}</div>
                              <div className="text-[10px] text-stone-500 font-mono">
                                {p.customerPhone ? `${p.customerPhone} • ` : ''}{formatShortLoanNumber(p.loanNumber || '')}
                              </div>
                            </td>
                            <td className="py-2 px-3 font-semibold text-stone-700 dark:text-stone-300">{p.groupName}</td>
                            <td className="py-2 px-3 text-stone-700 dark:text-stone-300 font-medium">{p.staffName}</td>
                            <td className="py-2 px-3">
                              <div className="flex flex-wrap gap-1">
                                <span className={`text-[10px] font-black px-1.5 py-0.5 rounded ${
                                  p.paymentMethod === 'CASH' ? 'bg-emerald-100 text-emerald-800' : 'bg-sky-100 text-sky-800'
                                }`}>
                                  {p.paymentMethod}
                                </span>
                                {p.directToOfficeCa && (
                                  <span className="text-[10px] font-black px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 border border-indigo-200">
                                    Direct Office CA
                                  </span>
                                )}
                              </div>
                              {p.directToOfficeCa && p.referenceNo && (
                                <div className="text-[10px] text-indigo-700 font-mono mt-0.5">{p.referenceNo}</div>
                              )}
                            </td>
                            <td className="py-2 px-3">
                              <div className="flex flex-wrap gap-1">
                                {p.sessionTag && p.sessionTag !== 'POST_CLOSE' && (
                                  <span className={`text-[10px] font-black px-1.5 py-0.5 rounded border ${
                                    p.sessionTag === 'CARRIED_IN'
                                      ? 'bg-amber-50 text-amber-900 border-amber-300'
                                      : p.sessionTag === 'DIRECT_OFFICE_CA'
                                      ? 'bg-indigo-50 text-indigo-900 border-indigo-300'
                                      : p.sessionTag === 'OFFICE_COUNTER'
                                      ? 'bg-teal-100 text-teal-900 border-teal-300'
                                      : p.sessionTag === 'SESSION_2'
                                      ? 'bg-sky-50 text-sky-900 border-sky-200'
                                      : 'bg-stone-100 text-stone-700 border-stone-200'
                                  }`}>
                                    {p.sessionTag === 'CARRIED_IN'
                                      ? `${p.carriedFromDate ? new Date(`${p.carriedFromDate}T12:00:00Z`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: 'UTC' }) : 'Prev Day'} • ${p.carryoverReason === 'UNAPPROVED_HANDOVER' ? 'Unapproved' : 'After Close'}`
                                      : p.sessionTag === 'DIRECT_OFFICE_CA'
                                      ? 'Direct Office CA'
                                      : p.sessionTag === 'OFFICE_COUNTER'
                                      ? 'Office Vault'
                                      : p.sessionTag === 'SESSION_2'
                                      ? 'Session #2'
                                      : 'Session #1'}
                                  </span>
                                )}
                                {p.afterVaultClose ? (
                                  <span className="text-[10px] font-black px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300">
                                    After Vault Close • Moved to Tomorrow
                                  </span>
                                ) : (p.sessionTag === 'POST_CLOSE' || (p.afterStaffClose && p.sessionTag !== 'SESSION_2')) ? (
                                  <span className="text-[10px] font-black px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300">
                                    After Close • Moved to Tomorrow
                                  </span>
                                ) : p.unapprovedRolledOut ? (
                                  <span className="text-[10px] font-black px-1.5 py-0.5 rounded bg-rose-100 text-rose-900 border border-rose-300">
                                    Unapproved • Moved to Next Day
                                  </span>
                                ) : p.sessionTag === 'SESSION_2' && p.isAfterAnyClose ? (
                                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 border border-sky-200">
                                    In S2 Handover
                                  </span>
                                ) : !p.isAfterAnyClose ? (
                                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800">
                                    In Denomination
                                  </span>
                                ) : null}
                              </div>
                            </td>
                            <td className="py-2 px-3 text-right font-black font-mono text-stone-950 dark:text-white">
                              ₹{Number(p.amount || 0).toLocaleString('en-IN')}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                      );
                    })()}
                  </div>
                )}
              </div>
            );
          })()}
        </div>
      )}

      {activeTab === 'TAKE_TO_COVER' && (
        <TakeToCoverPanel
          openCreateSignal={takeToCoverAddSignal}
          searchText={takeToCoverSearch}
          onSearchTextChange={setTakeToCoverSearch}
        />
      )}

      {activeTab === 'CASH_BANK_NOTES' && (
        <CashBankNotesPanel
          openCreateSignal={cashBankAddSignal}
          searchText={cashBankSearch}
          onSearchTextChange={setCashBankSearch}
        />
      )}



      {/* Partner Cash Flow / Capital Adjustment Modal */}
      {isEntryModalOpen && (
        <div className="fixed inset-0 bg-stone-900/60 flex items-center justify-center p-4 z-50">
          <div className="bg-[#ffffff] dark:bg-[#112419] rounded-3xl max-w-lg w-full p-6 shadow-2xl border border-[#cde0d3] dark:border-[#244733] space-y-5 animate-in fade-in duration-200">
            <div className="flex items-center justify-between border-b border-[#dcebe0] dark:border-[#244733] pb-3">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-amber-500/10 text-amber-700 dark:text-amber-400">
                  <HandCoins className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-black text-stone-900 dark:text-stone-100">
                    Partner Cash Flow & Capital Adjustment
                  </h3>
                  <p className="text-[11px] text-stone-500 dark:text-stone-400 font-medium">
                    Directly introduce or withdraw cash from branch vault balance
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsEntryModalOpen(false)}
                className="text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleEntrySubmit} className="space-y-4 text-xs">
              {/* Type Switcher */}
              <div>
                <label className="block text-[11px] font-bold text-stone-700 dark:text-stone-300 uppercase tracking-wider mb-1.5">
                  Action Type *
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setPartnerFormData(prev => ({
                      ...prev,
                      type: 'CREDIT',
                      reasonPreset: 'PARTNER CAPITAL CONTRIBUTION'
                    }))}
                    className={`py-2.5 px-3 rounded-xl text-xs font-black transition cursor-pointer flex items-center justify-center gap-1.5 ${
                      partnerFormData.type === 'CREDIT'
                        ? 'bg-emerald-600 text-white shadow-md shadow-emerald-900/20'
                        : 'bg-[#edf5ef] dark:bg-[#173122] text-stone-700 dark:text-stone-300 border border-[#cde0d3] dark:border-[#244733]'
                    }`}
                  >
                    <ArrowDownRight className="w-4 h-4" />
                    <span>ADD CASH (Inflow / Capital)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPartnerFormData(prev => ({
                      ...prev,
                      type: 'DEBIT',
                      reasonPreset: 'PARTNER PERSONAL DRAWINGS'
                    }))}
                    className={`py-2.5 px-3 rounded-xl text-xs font-black transition cursor-pointer flex items-center justify-center gap-1.5 ${
                      partnerFormData.type === 'DEBIT'
                        ? 'bg-rose-600 text-white shadow-md shadow-rose-900/20'
                        : 'bg-[#edf5ef] dark:bg-[#173122] text-stone-700 dark:text-stone-300 border border-[#cde0d3] dark:border-[#244733]'
                    }`}
                  >
                    <ArrowUpRight className="w-4 h-4" />
                    <span>WITHDRAW CASH (Outflow / Relieving)</span>
                  </button>
                </div>
              </div>

              {/* Partner Name */}
              <div>
                <label className="block text-[11px] font-bold text-stone-700 dark:text-stone-300 uppercase tracking-wider mb-1">
                  Partner / Owner Name *
                </label>
                {partnerMasterOptions.length > 0 && (
                  <select
                    value={partnerFormData.partnerId || (partnerFormData.partnerName ? '__CUSTOM__' : '')}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (!val) {
                        setPartnerFormData({ ...partnerFormData, partnerId: '', partnerName: '' });
                      } else if (val === '__CUSTOM__') {
                        setPartnerFormData({ ...partnerFormData, partnerId: '', partnerName: '' });
                      } else {
                        const picked = partnerMasterOptions.find((p) => String(p._id) === val);
                        setPartnerFormData({
                          ...partnerFormData,
                          partnerId: val,
                          partnerName: picked?.name || ''
                        });
                      }
                    }}
                    className="w-full px-3 py-2 mb-2 bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-bold text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-600 shadow-2xs cursor-pointer"
                  >
                    <option value="">-- Select Partner from Master List --</option>
                    {partnerMasterOptions.map((p) => (
                      <option key={p._id} value={p._id}>
                        {p.name} ({p.code}{p.status === 'RELIEVED' ? ' • Relieved' : ''})
                      </option>
                    ))}
                    <option value="__CUSTOM__">+ Enter New / Custom Partner Name...</option>
                  </select>
                )}
                {(partnerMasterOptions.length === 0 || !partnerFormData.partnerId) && (
                  <input
                    type="text"
                    required
                    placeholder="Enter partner name"
                    value={partnerFormData.partnerName}
                    onChange={(e) => setPartnerFormData({ ...partnerFormData, partnerId: '', partnerName: e.target.value })}
                    className="w-full px-3 py-2 bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-bold text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-600 shadow-2xs"
                  />
                )}
              </div>

              {/* Purpose / Preset Category */}
              <div>
                <label className="block text-[11px] font-bold text-stone-700 dark:text-stone-300 uppercase tracking-wider mb-1">
                  Reason / Arrangement *
                </label>
                <select
                  value={partnerFormData.reasonPreset}
                  onChange={(e) => setPartnerFormData({ ...partnerFormData, reasonPreset: e.target.value })}
                  className="w-full px-3 py-2 bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-bold text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-600 shadow-2xs cursor-pointer"
                >
                  {partnerFormData.type === 'CREDIT' ? (
                    <>
                      <option value="PARTNER CAPITAL CONTRIBUTION">Partner Capital Contribution (Introducing Fresh Funds)</option>
                      <option value="EMERGENCY DISBURSEMENT FUND">Emergency Disbursement Fund (Added to fund loans)</option>
                      <option value="TEMPORARY CASH FLOAT">Temporary Cash Float / Deposit</option>
                      <option value="OTHER">Other Inflow (Custom)</option>
                    </>
                  ) : (
                    <>
                      <option value="PARTNER PERSONAL DRAWINGS">Partner Personal Drawings (Taken for own personal use)</option>
                      <option value="PARTNER RELIEVING / EXIT SETTLEMENT">Partner Relieving / Exit Settlement (Relieving as partner)</option>
                      <option value="PROFIT SHARE / DIVIDEND DISTRIBUTION">Profit Share / Dividend Distribution</option>
                      <option value="OTHER">Other Outflow (Custom)</option>
                    </>
                  )}
                </select>
              </div>

              {partnerFormData.reasonPreset === 'OTHER' && (
                <div>
                  <label className="block text-[11px] font-bold text-stone-700 dark:text-stone-300 uppercase tracking-wider mb-1">
                    Custom Purpose / Category *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="Enter custom description..."
                    value={partnerFormData.customCategory}
                    onChange={(e) => setPartnerFormData({ ...partnerFormData, customCategory: e.target.value.toUpperCase() })}
                    className="w-full px-3 py-2 bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-semibold text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-600 shadow-2xs"
                  />
                </div>
              )}

              {/* Amount and Voucher Ref */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-stone-700 dark:text-stone-300 uppercase tracking-wider mb-1">
                    Amount (₹) *
                  </label>
                  <input
                    type="number"
                    required
                    min="1"
                    step="any"
                    placeholder="0"
                    value={partnerFormData.amount}
                    onChange={(e) => setPartnerFormData({ ...partnerFormData, amount: e.target.value })}
                    className="w-full px-3 py-2 bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-sm font-black text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-600 shadow-2xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-stone-700 dark:text-stone-300 uppercase tracking-wider mb-1">
                    Receipt / Voucher Ref (Optional)
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. PTR-101"
                    value={partnerFormData.vNo}
                    onChange={(e) => setPartnerFormData({ ...partnerFormData, vNo: e.target.value })}
                    className="w-full px-3 py-2 bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-semibold text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-600 shadow-2xs"
                  />
                </div>
              </div>

              {/* Remarks / Description */}
              <div>
                <label className="block text-[11px] font-bold text-stone-700 dark:text-stone-300 uppercase tracking-wider mb-1">
                  Particulars / Description
                </label>
                <textarea
                  rows={2}
                  placeholder="Additional notes about partner transaction or settlement agreement..."
                  value={partnerFormData.description}
                  onChange={(e) => setPartnerFormData({ ...partnerFormData, description: e.target.value })}
                  className="w-full px-3 py-2 bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-medium text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-600 shadow-2xs"
                />
              </div>

              {/* Impact Banner */}
              <div className={`p-3 rounded-xl border text-[11px] font-medium flex items-center justify-between gap-2 ${
                partnerFormData.type === 'CREDIT'
                  ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
                  : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-900 dark:text-rose-200'
              }`}>
                <span>
                  {partnerFormData.type === 'CREDIT'
                    ? `Will directly ADD cash to the physical vault safe for ${selectedDate}`
                    : `Will directly WITHDRAW cash from the physical vault safe for ${selectedDate}`}
                </span>
                <span className="font-black text-xs">
                  {Number.isFinite(parseFloat(partnerFormData.amount))
                    ? `₹${parseFloat(partnerFormData.amount).toLocaleString('en-IN')}`
                    : '₹0'}
                </span>
              </div>

              {/* Actions */}
              <div className="flex items-center justify-end gap-3 pt-3 border-t border-[#dcebe0] dark:border-[#244733]">
                <button
                  type="button"
                  onClick={() => setIsEntryModalOpen(false)}
                  className="px-4 py-2 bg-[#edf5ef] dark:bg-[#173122] hover:bg-[#dcebe0] dark:hover:bg-[#1c3b29] text-stone-700 dark:text-stone-300 rounded-xl text-xs font-bold transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={entryMutation.isPending}
                  className={`px-4 py-2 text-white rounded-xl text-xs font-black shadow-xs transition cursor-pointer disabled:opacity-50 flex items-center gap-1.5 ${
                    partnerFormData.type === 'CREDIT'
                      ? 'bg-emerald-700 hover:bg-emerald-600'
                      : 'bg-rose-700 hover:bg-rose-600'
                  }`}
                >
                  <HandCoins className="w-3.5 h-3.5" />
                  <span>{entryMutation.isPending ? 'Recording...' : partnerFormData.type === 'CREDIT' ? 'Record Cash Addition' : 'Record Cash Withdrawal'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Combined Warning Modal before saving Vault Denomination with unapproved staff and/or variance */}
      {saveConfirmModal && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white dark:bg-[#102218] border border-[#cde0d3] dark:border-[#244733] rounded-2xl shadow-2xl max-w-md w-full overflow-hidden">
            <div className="bg-[#edf5ef] dark:bg-[#173122] px-5 py-4 flex items-center justify-between border-b border-[#dcebe0] dark:border-[#244733]">
              <div className="flex items-center gap-2 text-rose-800 dark:text-rose-300">
                <AlertTriangle className="w-4 h-4" />
                <h3 className="text-sm font-black">Confirm Before Saving Vault Denomination</h3>
              </div>
              <button
                type="button"
                onClick={() => setSaveConfirmModal(null)}
                className="p-1 rounded-lg hover:bg-[#dcebe0] dark:hover:bg-[#1c3b29] text-stone-600 dark:text-stone-400 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3 text-xs">
              {unapprovedStaffInfo.sessions.length > 0 && (
                <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800/50 space-y-1.5">
                  <div className="font-black text-amber-950 dark:text-amber-200 flex items-center justify-between">
                    <span>1. Unapproved / Unsubmitted Staff Handover</span>
                    <span className="font-mono">₹{unapprovedStaffInfo.totalUnapproved.toLocaleString('en-IN')}</span>
                  </div>
                  <div className="space-y-1">
                    {unapprovedStaffInfo.sessions.map((u) => (
                      <div key={`m-${u.staffName}-${u.sessionNumber}`} className="flex items-center justify-between text-[11px] font-semibold text-stone-800 dark:text-stone-200">
                        <span>• {u.label} ({u.status})</span>
                        <span className="font-mono font-bold">₹{u.amount.toLocaleString('en-IN')}</span>
                      </div>
                    ))}
                  </div>
                  <p className="text-[11px] text-amber-900 dark:text-amber-300 font-medium">
                    Saving &amp; closing the vault now will move unapproved collection(s) to tomorrow&apos;s Cashbook <strong>COLLECTION AMOUNT RECEIVED</strong>.
                  </p>
                </div>
              )}

              {!isTallied && (
                <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-300 dark:border-rose-800/50 space-y-1">
                  <div className="font-black text-rose-900 dark:text-rose-200 flex items-center justify-between">
                    <span>{unapprovedStaffInfo.sessions.length > 0 ? '2. ' : ''}Vault Tally Variance</span>
                    <span className="font-mono">₹{Math.abs(variance).toLocaleString('en-IN')}</span>
                  </div>
                  <p className="text-[11px] text-rose-900 dark:text-rose-200 font-medium">
                    Total Counted (₹{totalVaultCounted.toLocaleString('en-IN')}) is{' '}
                    <strong>₹{Math.abs(variance).toLocaleString('en-IN')} {variance > 0 ? 'higher' : 'lower'}</strong>{' '}
                    than System Balance (₹{currentSystemCash.toLocaleString('en-IN')}).
                    {unapprovedStaffInfo.sessions.length > 0 && !isVaultClosed && (
                      <> (₹{unapprovedStaffInfo.totalUnapproved.toLocaleString('en-IN')} unapproved staff + ₹{Math.abs(netVarianceExcludingUnapproved).toLocaleString('en-IN')} remaining cash/bank diff)</>
                    )}
                  </p>
                </div>
              )}

              <div className="space-y-1">
                <label className="block text-[11px] font-bold text-stone-700 dark:text-stone-300">
                  Reason for variance / unapproved handover (saved with tally)
                </label>
                <textarea
                  rows={2}
                  value={saveConfirmModal.reasonInput}
                  onChange={(e) => setSaveConfirmModal((prev) => (prev ? { ...prev, reasonInput: e.target.value } : prev))}
                  placeholder="Enter reason why this denomination has variance or unapproved staff..."
                  className="w-full px-3 py-2 bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl text-xs font-medium text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-[#dcebe0] dark:border-[#244733]">
                <button
                  type="button"
                  onClick={() => setSaveConfirmModal(null)}
                  className="px-4 py-2 bg-[#edf5ef] dark:bg-[#173122] hover:bg-[#dcebe0] dark:hover:bg-[#1c3b29] text-stone-700 dark:text-stone-300 rounded-xl text-xs font-bold transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleConfirmSaveDenominations}
                  disabled={saveDenomMutation.isPending}
                  className="px-4 py-2 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white rounded-xl text-xs font-black shadow-md shadow-emerald-950/20 transition cursor-pointer disabled:opacity-50 flex items-center gap-1.5"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{saveDenomMutation.isPending ? 'Saving...' : 'Save Denomination Anyway'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Read-Only Staff Denomination Breakdown Modal */}
      {viewingStaffDenom && (() => {
        const s = viewingStaffDenom.saved || {};
        const n500 = Number(s.notes500 || 0);
        const n200 = Number(s.notes200 || 0);
        const n100 = Number(s.notes100 || 0);
        const n50 = Number(s.notes50 || 0);
        const n20 = Number(s.notes20 || 0);
        const n10 = Number(s.notes10 || 0);
        const coins = Number(s.coins || 0);
        const physTotal = n500 * 500 + n200 * 200 + n100 * 100 + n50 * 50 + n20 * 20 + n10 * 10 + coins;
        const sbAcc = Number(s.sbAcc || 0);
        const caAcc = Number(s.caAcc || 0);
        const submittedTotal = Number(s.total ?? (physTotal + sbAcc + caAcc));
        const dueTotal = Number(viewingStaffDenom.expectedTotal || 0);
        const diff = submittedTotal - dueTotal;
        const rows = [
          { label: '₹500 Notes', qty: n500, amt: n500 * 500 },
          { label: '₹200 Notes', qty: n200, amt: n200 * 200 },
          { label: '₹100 Notes', qty: n100, amt: n100 * 100 },
          { label: '₹50 Notes', qty: n50, amt: n50 * 50 },
          { label: '₹20 Notes', qty: n20, amt: n20 * 20 },
          { label: '₹10 Notes', qty: n10, amt: n10 * 10 }
        ];

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4">
            <div className="bg-white dark:bg-[#102218] border border-[#cde0d3] dark:border-[#244733] rounded-2xl shadow-2xl max-w-md w-full overflow-hidden">
              <div className="bg-[#edf5ef] dark:bg-[#173122] px-5 py-3.5 flex items-center justify-between border-b border-[#dcebe0] dark:border-[#244733]">
                <div className="flex items-center gap-2">
                  <Eye className="w-4 h-4 text-emerald-800 dark:text-emerald-400" />
                  <h3 className="text-sm font-black text-stone-900 dark:text-stone-100 uppercase">
                    {viewingStaffDenom.staffName} (S{viewingStaffDenom.sessionNumber}) Denomination
                  </h3>
                </div>
                <div className="flex items-center gap-2">
                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                    viewingStaffDenom.statusLabel === 'APPROVED'
                      ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                      : viewingStaffDenom.statusLabel.includes('REJECTED') || viewingStaffDenom.statusLabel.includes('UNAPPROVED') || viewingStaffDenom.statusLabel === 'NOT SUBMITTED'
                      ? 'bg-rose-100 text-rose-800 border border-rose-300'
                      : viewingStaffDenom.statusLabel === 'WAIT FOR S1'
                      ? 'bg-stone-100 text-stone-600 border border-stone-300'
                      : 'bg-amber-100 text-amber-800 border border-amber-300'
                  }`}>
                    {viewingStaffDenom.statusLabel}
                  </span>
                  <button
                    type="button"
                    onClick={() => setViewingStaffDenom(null)}
                    className="p-1 rounded-lg hover:bg-[#dcebe0] dark:hover:bg-[#1c3b29] text-stone-600 dark:text-stone-400 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="p-5 space-y-3 text-xs">
                {!viewingStaffDenom.saved && (
                  <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800/50 text-amber-900 dark:text-amber-200 font-semibold text-[11px]">
                    No tally submitted by {viewingStaffDenom.staffName} for Session #{viewingStaffDenom.sessionNumber} on {selectedDate}.
                  </div>
                )}

                <div className="rounded-xl border border-[#cde0d3] dark:border-[#244733] overflow-hidden">
                  <table className="w-full text-[11px]">
                    <thead className="bg-[#f5faf6] dark:bg-[#173122] border-b border-[#cde0d3] dark:border-[#244733] text-stone-600 dark:text-stone-300 font-bold">
                      <tr>
                        <th className="py-2 px-3 text-left">Denomination</th>
                        <th className="py-2 px-3 text-right">Count</th>
                        <th className="py-2 px-3 text-right">Amount (₹)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#e4efe8] dark:divide-[#1f3b2c] font-mono">
                      {rows.map((r) => (
                        <tr key={r.label} className="text-stone-800 dark:text-stone-200">
                          <td className="py-1.5 px-3 font-sans font-semibold">{r.label}</td>
                          <td className="py-1.5 px-3 text-right">{r.qty}</td>
                          <td className="py-1.5 px-3 text-right font-bold">₹{r.amt.toLocaleString('en-IN')}</td>
                        </tr>
                      ))}
                      <tr className="text-stone-800 dark:text-stone-200">
                        <td className="py-1.5 px-3 font-sans font-semibold">Coins (Total)</td>
                        <td className="py-1.5 px-3 text-right">—</td>
                        <td className="py-1.5 px-3 text-right font-bold">₹{coins.toLocaleString('en-IN')}</td>
                      </tr>
                      <tr className="bg-[#f5faf6] dark:bg-[#173122] font-bold text-stone-900 dark:text-stone-100">
                        <td className="py-1.5 px-3 font-sans" colSpan={2}>Physical Cash Subtotal</td>
                        <td className="py-1.5 px-3 text-right">₹{physTotal.toLocaleString('en-IN')}</td>
                      </tr>
                      <tr className="text-stone-800 dark:text-stone-200">
                        <td className="py-1.5 px-3 font-sans font-semibold" colSpan={2}>SB Acc (Bank Savings Receipts)</td>
                        <td className="py-1.5 px-3 text-right font-bold">₹{sbAcc.toLocaleString('en-IN')}</td>
                      </tr>
                      <tr className="text-stone-800 dark:text-stone-200">
                        <td className="py-1.5 px-3 font-sans font-semibold" colSpan={2}>CA Acc (Current Account)</td>
                        <td className="py-1.5 px-3 text-right font-bold">₹{caAcc.toLocaleString('en-IN')}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <div className="p-3 rounded-xl bg-[#edf5ef] dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733] space-y-1 font-mono text-[11px]">
                  <div className="flex justify-between">
                    <span className="font-sans font-semibold text-stone-600 dark:text-stone-300">Handover Due (S{viewingStaffDenom.sessionNumber}):</span>
                    <strong className="text-stone-950 dark:text-stone-100">₹{dueTotal.toLocaleString('en-IN')}</strong>
                  </div>
                  {viewingStaffDenom.savingsRefundDeduction > 0 && (
                    <div className="text-[10px] text-rose-800 dark:text-rose-300">
                      Gross ₹{viewingStaffDenom.grossTotal.toLocaleString('en-IN')} − Savings Refund ₹{viewingStaffDenom.savingsRefundDeduction.toLocaleString('en-IN')}
                    </div>
                  )}
                  <div className="flex justify-between">
                    <span className="font-sans font-semibold text-stone-600 dark:text-stone-300">Total Submitted Tally:</span>
                    <strong className="text-emerald-800 dark:text-emerald-400">₹{submittedTotal.toLocaleString('en-IN')}</strong>
                  </div>
                  {Math.abs(diff) >= 1 && (
                    <div className="flex justify-between text-rose-700 dark:text-rose-400 font-bold">
                      <span className="font-sans">Difference:</span>
                      <span>{diff > 0 ? `+₹${diff.toLocaleString('en-IN')}` : `-₹${Math.abs(diff).toLocaleString('en-IN')}`}</span>
                    </div>
                  )}
                </div>

                {(s.submittedByName || s.approvedByName || viewingStaffDenom.closedAt || s.remarks) && (
                  <div className="p-2.5 rounded-xl bg-[#f5faf6] dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] space-y-1 text-[11px] text-stone-700 dark:text-stone-300">
                    {s.submittedByName && (
                      <div>
                        Submitted by: <strong className="text-stone-900 dark:text-stone-100">{s.submittedByName}</strong>
                        {s.submittedAt ? ` • ${new Date(s.submittedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Kolkata' })}` : ''}
                      </div>
                    )}
                    {s.approvedByName && (
                      <div>
                        Reviewed by: <strong className="text-stone-900 dark:text-stone-100">{s.approvedByName}</strong>
                        {viewingStaffDenom.closedAt ? ` • ${new Date(viewingStaffDenom.closedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Kolkata' })}` : ''}
                      </div>
                    )}
                    {s.remarks && (
                      <div>Remarks: <strong className="text-stone-900 dark:text-stone-100">{s.remarks}</strong></div>
                    )}
                  </div>
                )}

                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    onClick={() => setViewingStaffDenom(null)}
                    className="px-4 py-2 bg-[#edf5ef] dark:bg-[#173122] hover:bg-[#dcebe0] dark:hover:bg-[#1c3b29] text-stone-800 dark:text-stone-200 rounded-xl text-xs font-bold transition cursor-pointer"
                  >
                    Close
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
