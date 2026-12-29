import React, { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useDebounce } from '../hooks/useDebounce';
import {
  Database,
  Users,
  HandCoins,
  Calendar,
  Layers,
  Search,
  Edit3,
  CheckCircle2,
  AlertTriangle,
  RotateCcw,
  X,
  MapPin,
  Check,
  CalendarDays,
  FileSpreadsheet,
  ArrowUp,
  ArrowDown,
  Loader2,
  ChevronDown,
  ChevronRight,
  Trash2,
  Receipt,
  FileText,
  GitMerge
} from 'lucide-react';
import { api } from '../services/api';
import { useAuth, useBranch } from '../context/appContexts';
import { usePagePermission } from '../hooks/usePagePermission';
import { useScopedState } from '../hooks/useScopedState';
import { extractBranchId, getPageCapabilities } from '../utils/permissions';
import { formatClockTimeIst, formatCollectedDateTime, getIstDateString, getLocalDateString } from '../utils/dateUtils';
import { getInstallmentUnits, isMonthlyLoan } from '../utils/scheduleLabel';
import { SortableTh } from '../components/SortableTh';
import { ShowFilterBar } from '../components/ShowFilterBar';
import { sortRowsByKey, SortDirection, SortState } from '../utils/tableSort';
import {
  formatShortCustomerId,
  formatShortGroupCode,
  formatShortLoanNumber,
  matchesCustomerIdSearch,
  matchesGroupCodeSearch,
  matchesLoanNumberSearch,
  validateShortOrCanonicalCustomerId,
  validateShortOrCanonicalGroupCode,
  validateShortOrCanonicalLoanNumber
} from '../utils/loanNumber';
import { formatInstallmentStatusLabel, formatLoanStatusLabel } from '../utils/loanStatusLabel';
import { GlassTableSkeleton } from '../components/GlassTableSkeleton';
import { DateInputWithArrows } from '../components/DateInputWithArrows';
import { uiConfirm, uiAlert } from '../utils/uiConfirm';
import { invalidateLedgerAndDashboardQueries } from '../utils/queryInvalidation';
import { numInputValue, parseNumInput } from '../utils/numberInput';
import {
  sanitizePhoneInput,
  validateOptionalPhone10,
  sanitizeAadhaarInput,
  sanitizeSmartCardInput,
  sanitizePanInput,
  validateAadhaar12,
  validateSmartCard12,
  validatePan10,
  validateVoterId
} from '../utils/phoneValidation';
import { AadhaarUidaiLinkButton } from '../components/AadhaarUidaiLinkButton';
import { GroupHeadCustomerSelect } from '../components/GroupHeadCustomerSelect';

type MasterTab = 'GROUPS' | 'INSTALLMENTS' | 'CUSTOMERS' | 'LOANS' | 'PAYMENTS' | 'CASH_TRANSACTIONS';

const pathToTab: Record<string, MasterTab> = {
  'groups': 'GROUPS',
  'installments': 'INSTALLMENTS',
  'schedules': 'INSTALLMENTS',
  'customers': 'CUSTOMERS',
  'loans': 'LOANS',
  'payments': 'PAYMENTS',
  'receipts': 'PAYMENTS',
  'cash-transactions': 'CASH_TRANSACTIONS',
  'transactions': 'CASH_TRANSACTIONS'
};

const tabToPath: Record<MasterTab, string> = {
  'GROUPS': '/master-data/groups',
  'INSTALLMENTS': '/master-data/installments',
  'CUSTOMERS': '/master-data/customers',
  'LOANS': '/master-data/loans',
  'PAYMENTS': '/master-data/payments',
  'CASH_TRANSACTIONS': '/master-data/cash-transactions'
};

// ==============================================================
// REUSABLE INLINE EDITABLE CELL COMPONENTS
// ==============================================================

const parseNonNegAmountOrThrow = (raw: string, label: string): number => {
  const num = Number(raw);
  if (!raw.trim() || !Number.isFinite(num) || num < 0) {
    const msg = `${label} must be a valid non-negative number.`;
    uiAlert(msg);
    throw new Error(msg);
  }
  return num;
};

const parsePositiveAmountOrThrow = (raw: string, label: string): number => {
  const num = Number(raw);
  if (!raw.trim() || !Number.isFinite(num) || num <= 0) {
    const msg = `${label} must be greater than zero.`;
    uiAlert(msg);
    throw new Error(msg);
  }
  return num;
};

const requireNonEmptyInlineOrThrow = (raw: string, label: string): string => {
  const clean = raw.trim();
  if (!clean) {
    const msg = `${label} cannot be blank.`;
    uiAlert(msg);
    throw new Error(msg);
  }
  return clean;
};

interface InlineTextCellProps {
  value: string | number;
  onSave: (val: string) => Promise<any> | void;
  type?: 'text' | 'number';
  placeholder?: string;
  className?: string;
  prefix?: string;
  suffix?: string;
  badge?: boolean;
  badgeClassName?: string;
  disabled?: boolean;
  title?: string;
  wrap?: boolean;
  nowrap?: boolean;
}

const InlineTextCell: React.FC<InlineTextCellProps> = ({
  value,
  onSave,
  type = 'text',
  placeholder = '-',
  className = '',
  prefix = '',
  suffix = '',
  badge = false,
  badgeClassName = '',
  disabled = false,
  title = 'Click to edit inline',
  wrap = false,
  nowrap = false
}) => {
  const { canEdit: canModify } = usePagePermission('master-data');
  const isDisabled = disabled || !canModify;
  const [isEditing, setIsEditing] = useState(false);
  const [currentVal, setCurrentVal] = useState(String(value ?? ''));
  const [isSaving, setIsSaving] = useState(false);
  const inputRef = React.useRef<HTMLInputElement | HTMLTextAreaElement>(null);

  React.useEffect(() => {
    if (isEditing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [isEditing]);

  const handleCommit = async () => {
    if (isDisabled || isSaving) return;
    const trimmed = currentVal.trim();
    if (trimmed === String(value ?? '').trim()) {
      setIsEditing(false);
      return;
    }
    try {
      setIsSaving(true);
      await onSave(trimmed);
      setIsEditing(false);
    } catch {
      setCurrentVal(String(value ?? ''));
      setIsEditing(false);
    } finally {
      setIsSaving(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleCommit();
    } else if (e.key === 'Escape') {
      setCurrentVal(String(value ?? ''));
      setIsEditing(false);
    }
  };

  if (isDisabled) {
    return (
      <span className={className}>
        {prefix}{value !== undefined && value !== null && value !== '' ? (typeof value === 'number' ? value.toLocaleString('en-IN') : value) : placeholder}{suffix}
      </span>
    );
  }

  if (isEditing) {
    return (
      <div className={`inline-flex items-center gap-1 relative z-10 ${wrap ? 'w-full max-w-full' : 'max-w-full'}`} onClick={(e) => e.stopPropagation()}>
        {wrap ? (
          <textarea
            ref={inputRef as any}
            value={currentVal}
            onChange={(e) => {
              const raw = e.target.value;
              if (type === 'number') {
                const cleaned = raw.replace(/^0+(?=\d)/, '');
                if (cleaned !== raw) e.target.value = cleaned;
                setCurrentVal(cleaned);
              } else {
                setCurrentVal(raw);
              }
            }}
            placeholder={type === 'number' ? '0' : placeholder}
            onBlur={handleCommit}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleCommit();
              } else if (e.key === 'Escape') {
                setCurrentVal(type === 'number' && (value === 0 || value === '0') ? '' : String(value ?? ''));
                setIsEditing(false);
              }
            }}
            disabled={isSaving}
            rows={2}
            className="w-full px-2 py-1 bg-white border-2 border-emerald-600 rounded-lg text-xs font-medium text-stone-900 shadow-md outline-none resize-y min-w-[200px]"
          />
        ) : (
          <input
            ref={inputRef as any}
            type={type}
            value={currentVal}
            onChange={(e) => {
              const raw = e.target.value;
              if (type === 'number') {
                const cleaned = raw.replace(/^0+(?=\d)/, '');
                if (cleaned !== raw) e.target.value = cleaned;
                setCurrentVal(cleaned);
              } else {
                setCurrentVal(raw);
              }
            }}
            placeholder={type === 'number' ? '0' : placeholder}
            onBlur={handleCommit}
            onKeyDown={handleKeyDown}
            disabled={isSaving}
            className="px-2 py-0.5 bg-white border-2 border-emerald-600 rounded-lg text-xs font-bold text-stone-900 shadow-md outline-none min-w-[70px] max-w-[280px]"
          />
        )}
        {isSaving && <Loader2 className="w-3 h-3 text-amber-700 animate-spin shrink-0" />}
      </div>
    );
  }

  return (
    <div
      onClick={(e) => {
        e.stopPropagation();
        setCurrentVal(type === 'number' && (value === 0 || value === '0') ? '' : String(value ?? ''));
        setIsEditing(true);
      }}
      title={title}
      className={`group/inline inline-flex ${wrap ? 'items-start whitespace-normal w-full' : 'items-center'} gap-1 cursor-pointer hover:bg-amber-100/70 hover:text-amber-950 px-1.5 py-0.5 -mx-1.5 rounded-md transition border border-transparent hover:border-amber-300/80 max-w-full min-w-0 ${className}`}
    >
      {badge ? (
        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${badgeClassName}`}>
          {prefix}{value !== undefined && value !== null && value !== '' ? value : placeholder}{suffix}
        </span>
      ) : wrap ? (
        <span className="whitespace-normal break-words leading-relaxed max-w-full">
          {prefix}{value !== undefined && value !== null && value !== '' ? (typeof value === 'number' ? value.toLocaleString('en-IN') : value) : placeholder}{suffix}
        </span>
      ) : nowrap ? (
        <span className="whitespace-nowrap shrink-0">
          {prefix}{value !== undefined && value !== null && value !== '' ? (typeof value === 'number' ? value.toLocaleString('en-IN') : value) : placeholder}{suffix}
        </span>
      ) : (
        <span className="whitespace-normal break-words">
          {prefix}{value !== undefined && value !== null && value !== '' ? (typeof value === 'number' ? value.toLocaleString('en-IN') : value) : placeholder}{suffix}
        </span>
      )}
      <Edit3 className="w-2.5 h-2.5 text-stone-300 group-hover/inline:text-amber-700 opacity-0 group-hover/inline:opacity-100 transition shrink-0" />
    </div>
  );
};

interface InlineSelectCellProps {
  value: string;
  options: { label: string; value: string }[];
  onSave: (val: string) => Promise<any> | void;
  badgeClassName?: (val: string, displayLabel?: string) => string;
  displayLabel?: string;
  disabled?: boolean;
}

const InlineSelectCell: React.FC<InlineSelectCellProps> = ({
  value,
  options,
  onSave,
  badgeClassName,
  displayLabel,
  disabled = false
}) => {
  const { canEdit: canModify } = usePagePermission('master-data');
  const isDisabled = disabled || !canModify;
  const [isEditing, setIsEditing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const selectRef = React.useRef<HTMLSelectElement>(null);
  const selectedOption = options.find((opt) => opt.value === value);
  const resolvedLabel = displayLabel || selectedOption?.label || value;

  React.useEffect(() => {
    if (isEditing && selectRef.current) {
      selectRef.current.focus();
    }
  }, [isEditing]);

  const handleChange = async (newVal: string) => {
    if (isDisabled || isSaving) return;
    if (newVal === value) {
      setIsEditing(false);
      return;
    }
    try {
      setIsSaving(true);
      await onSave(newVal);
      setIsEditing(false);
    } catch {
      setIsEditing(false);
    } finally {
      setIsSaving(false);
    }
  };

  if (isDisabled) {
    const badgeStyle = badgeClassName ? badgeClassName(value, resolvedLabel) : '';
    return <span className={badgeStyle}>{resolvedLabel}</span>;
  }

  if (isEditing) {
    return (
      <div className="inline-flex items-center gap-1 relative z-10" onClick={(e) => e.stopPropagation()}>
        <select
          ref={selectRef}
          value={value}
          onChange={(e) => handleChange(e.target.value)}
          onBlur={() => setIsEditing(false)}
          disabled={isSaving}
          className="px-2 py-0.5 bg-white border-2 border-emerald-600 rounded-lg text-xs font-bold text-stone-900 shadow-md outline-none"
        >
          {options.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        {isSaving && <Loader2 className="w-3 h-3 text-amber-700 animate-spin shrink-0" />}
      </div>
    );
  }

  const badgeStyle = badgeClassName
    ? badgeClassName(value, resolvedLabel)
    : 'px-2 py-0.5 rounded-lg text-[10px] font-bold bg-amber-50 text-amber-900 border border-amber-200';

  return (
    <div
      onClick={(e) => {
        e.stopPropagation();
        setIsEditing(true);
      }}
      title="Click to change"
      className="group/inline inline-flex items-center gap-1 cursor-pointer hover:opacity-85 transition"
    >
      <span className={badgeStyle}>{resolvedLabel}</span>
      <Edit3 className="w-2.5 h-2.5 text-stone-300 group-hover/inline:text-amber-700 opacity-0 group-hover/inline:opacity-100 transition shrink-0" />
    </div>
  );
};

const formatMasterDisplayDate = (value: any): string => {
  if (!value) return '-';
  const d = new Date(value);
  if (isNaN(d.getTime())) return '-';
  const tz = d.getUTCHours() === 0 && d.getUTCMinutes() === 0 ? 'UTC' : 'Asia/Kolkata';
  return d.toLocaleDateString('en-GB', { timeZone: tz });
};

const toMasterInputDate = (d: any): string => {
  if (!d) return '';
  try {
    if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.trim())) return d.trim();
    const dt = new Date(d);
    if (isNaN(dt.getTime())) return '';
    if (dt.getUTCHours() === 0 && dt.getUTCMinutes() === 0) {
      return dt.toISOString().split('T')[0];
    }
    return getLocalDateString(d);
  } catch {
    return '';
  }
};

const InlineDateCell: React.FC<{
  value: any;
  onSave: (val: string) => Promise<void>;
  disabled?: boolean;
}> = ({
  value,
  onSave,
  disabled = false
}) => {
  const { canEdit: canModify } = usePagePermission('master-data');
  const isDisabled = disabled || !canModify;
  const [isEditing, setIsEditing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);

  const getIsoDate = (d: any) => toMasterInputDate(d);

  const [dateStr, setDateStr] = useState(getIsoDate(value));

  React.useEffect(() => {
    if (isEditing && inputRef.current) {
      inputRef.current.focus();
    }
  }, [isEditing]);

  const handleCommit = async (valToSave?: string) => {
    const val = (valToSave !== undefined ? valToSave : dateStr).trim();
    if (isDisabled || isSaving) return;
    const origIso = getIsoDate(value);
    if (!val || val === origIso) {
      setDateStr(origIso);
      setIsEditing(false);
      return;
    }
    const d = new Date(val);
    if (isNaN(d.getTime())) {
      setDateStr(origIso);
      setIsEditing(false);
      return;
    }
    try {
      setIsSaving(true);
      await onSave(val);
      setIsEditing(false);
    } catch {
      setDateStr(origIso);
      setIsEditing(false);
    } finally {
      setIsSaving(false);
    }
  };

  if (isDisabled) {
    return (
      <span className="font-mono font-bold text-stone-800">
        {formatMasterDisplayDate(value)}
      </span>
    );
  }

  if (isEditing) {
    return (
      <div className="inline-flex items-center gap-1 relative z-10" onClick={(e) => e.stopPropagation()}>
        <DateInputWithArrows
          inputRef={inputRef}
          value={dateStr}
          onChange={setDateStr}
          onBlur={() => handleCommit()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              handleCommit();
            } else if (e.key === 'Escape') {
              setDateStr(getIsoDate(value));
              setIsEditing(false);
            }
          }}
          disabled={isSaving}
        />
        <button
          type="button"
          onMouseDown={(e) => {
            e.preventDefault();
            handleCommit();
          }}
          disabled={isSaving}
          title="Save Date (or press Enter)"
          className="p-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded cursor-pointer transition shadow-xs"
        >
          <Check className="w-3 h-3" />
        </button>
        <button
          type="button"
          onMouseDown={(e) => {
            e.preventDefault();
            setDateStr(getIsoDate(value));
            setIsEditing(false);
          }}
          disabled={isSaving}
          title="Cancel"
          className="p-1 bg-stone-200 hover:bg-stone-300 text-stone-700 rounded cursor-pointer transition"
        >
          <X className="w-3 h-3" />
        </button>
        {isSaving && <Loader2 className="w-3 h-3 text-amber-700 animate-spin shrink-0" />}
      </div>
    );
  }

  return (
    <div
      onClick={(e) => {
        e.stopPropagation();
        setDateStr(getIsoDate(value));
        setIsEditing(true);
      }}
      title="Click to edit due date"
      className="group/inline inline-flex items-center gap-1 cursor-pointer hover:bg-amber-100/70 hover:text-amber-950 px-1.5 py-0.5 -mx-1.5 rounded-md transition border border-transparent hover:border-amber-300/80 font-mono font-bold text-stone-800"
    >
      <span>{formatMasterDisplayDate(value)}</span>
      <CalendarDays className="w-2.5 h-2.5 text-stone-300 group-hover/inline:text-amber-700 opacity-0 group-hover/inline:opacity-100 transition shrink-0" />
    </div>
  );
};

// ==============================================================
// MAIN COMPONENT
// ==============================================================

export const MasterData: React.FC = () => {
  const { subtab } = useParams<{ subtab?: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { selectedBranchId, branches, isReadOnlyBranch } = useBranch();
  const isConsolidated = selectedBranchId === 'ALL' || isReadOnlyBranch;
  const [pendingCaSwitch, setPendingCaSwitch] = useState<{ payment: any; accounts: any[]; selectedCaId: string } | null>(null);
  const { canEdit, canDelete } = usePagePermission('master-data');
  const queryClient = useQueryClient();

  // Duplicate Customer Merge Modal State (Requires 'master-data' EDIT permission)
  const [isMergeModalOpen, setIsMergeModalOpen] = useState(false);
  const [mergeSourceId, setMergeSourceId] = useState('');
  const [mergeTargetId, setMergeTargetId] = useState('');
  const [mergeSourceCustomer, setMergeSourceCustomer] = useState<any | null>(null);
  const [mergeTargetCustomer, setMergeTargetCustomer] = useState<any | null>(null);
  const [mergeSourceSearch, setMergeSourceSearch] = useState('');
  const [mergeTargetSearch, setMergeTargetSearch] = useState('');
  const debouncedMergeSourceSearch = useDebounce(mergeSourceSearch, 250);
  const debouncedMergeTargetSearch = useDebounce(mergeTargetSearch, 250);
  const [showMergeSourceList, setShowMergeSourceList] = useState(false);
  const [showMergeTargetList, setShowMergeTargetList] = useState(false);

  const { data: mergeSourceData, isFetching: isMergeSourceFetching } = useQuery({
    queryKey: ['masterMergeSource', selectedBranchId, debouncedMergeSourceSearch],
    queryFn: () => api.getMasterCustomers({ branchId: selectedBranchId, search: debouncedMergeSourceSearch, page: 1, limit: 50 }),
    enabled: isMergeModalOpen
  });
  const { data: mergeTargetData, isFetching: isMergeTargetFetching } = useQuery({
    queryKey: ['masterMergeTarget', selectedBranchId, debouncedMergeTargetSearch],
    queryFn: () => api.getMasterCustomers({ branchId: selectedBranchId, search: debouncedMergeTargetSearch, page: 1, limit: 50 }),
    enabled: isMergeModalOpen
  });

  const mergeCustMutation = useMutation({
    mutationFn: (payload: { sourceCustomerId: string; targetCustomerId: string }) => api.mergeMasterCustomers(payload),
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ['customers'] });
      queryClient.invalidateQueries({ queryKey: ['customer'] });
      queryClient.invalidateQueries({ queryKey: ['masterCustomers'] });
      queryClient.invalidateQueries({ queryKey: ['masterLoans'] });
      queryClient.invalidateQueries({ queryKey: ['masterAllLoans'] });
      queryClient.invalidateQueries({ queryKey: ['loans'] });
      queryClient.invalidateQueries({ queryKey: ['loan'] });
      queryClient.invalidateQueries({ queryKey: ['collections'] });
      queryClient.invalidateQueries({ queryKey: ['dailySheet'] });
      queryClient.invalidateQueries({ queryKey: ['weeklySheet'] });
      queryClient.invalidateQueries({ queryKey: ['groups'] });
      queryClient.invalidateQueries({ queryKey: ['masterGroups'] });
      queryClient.invalidateQueries({ queryKey: ['masterDataStats'] });
      queryClient.invalidateQueries({ queryKey: ['dashboardMetrics'] });
      setIsMergeModalOpen(false);
      setMergeSourceId('');
      setMergeTargetId('');
      setMergeSourceCustomer(null);
      setMergeTargetCustomer(null);
      setMergeSourceSearch('');
      setMergeTargetSearch('');
      setShowMergeSourceList(false);
      setShowMergeTargetList(false);
      uiAlert(res?.message || 'Customers merged successfully!');
    },
    onError: (err: any) => uiAlert(err?.message || 'Failed to merge customers')
  });

  const { data: staffUsersData } = useQuery({
    queryKey: ['staffUsersList', selectedBranchId],
    queryFn: () => api.getUsers({ role: 'COLLECTION_STAFF', branchId: selectedBranchId }),
    staleTime: 5 * 60 * 1000
  });
  const staffUsers = (staffUsersData?.users || []).filter((u: any) => u.active !== false && u.status !== 'INACTIVE');

  const { data: presetsData } = useQuery({
    queryKey: ['loanPresets'],
    queryFn: () => api.getLoanPresets(),
    staleTime: 10 * 60 * 1000
  });
  const loanPresets: any[] = presetsData?.presets || [];

  const [masterSorts, setMasterSorts] = useState<Record<string, SortState | null>>({});
  const toggleMasterSort = (tableKey: string, colKey: string, defaultDir: SortDirection = 'asc') => {
    const cur = masterSorts[tableKey];
    const nextDir: SortDirection = cur && cur.key === colKey
      ? (cur.dir === 'asc' ? 'desc' : 'asc')
      : defaultDir;

    setMasterSorts((prev) => ({
      ...prev,
      [tableKey]: { key: colKey, dir: nextDir }
    }));

    if (tableKey === 'payments') {
      if (colKey === 'paymentDate') {
        setPaySortBy(nextDir === 'asc' ? 'date_asc' : 'date_desc');
        setPayPage(1);
      } else if (colKey === 'amount') {
        setPaySortBy(nextDir === 'asc' ? 'amount_asc' : 'amount_desc');
        setPayPage(1);
      } else if (colKey === 'receiptNumber') {
        setPaySortBy(nextDir === 'asc' ? 'receipt_asc' : 'receipt_desc');
        setPayPage(1);
      }
    } else if (tableKey === 'cashTx') {
      if (colKey === 'transactionDate') {
        setTxSortBy(nextDir === 'asc' ? 'date_asc' : 'date_desc');
        setTxPage(1);
      } else if (colKey === 'amount') {
        setTxSortBy(nextDir === 'asc' ? 'amount_asc' : 'amount_desc');
        setTxPage(1);
      } else if (colKey === 'vNo') {
        setTxSortBy(nextDir === 'asc' ? 'vno_asc' : 'vno_desc');
        setTxPage(1);
      }
    }
  };

  const activeTab: MasterTab = (subtab && pathToTab[subtab.toLowerCase()]) || 'GROUPS';

  useEffect(() => {
    if (!subtab) {
      navigate('/master-data/groups', { replace: true });
    }
  }, [subtab, navigate]);

  const handleTabChange = (tab: MasterTab) => {
    navigate(tabToPath[tab]);
  };

  // Overall Stats
  const { data: statsData } = useQuery({
    queryKey: ['masterDataStats', selectedBranchId],
    queryFn: () => api.getMasterDataStats({ branchId: selectedBranchId })
  });
  const stats = statsData?.stats;

  // ================= TAB 1: CUSTOMERS STATE =================
  const [custSearch, setCustSearch] = useState('');
  const debouncedCustSearch = useDebounce(custSearch, 300);
  const [custArea, setCustArea] = useState('');
  const [custPage, setCustPage] = useState(1);
  const [custLimit, setCustLimit] = useState(50);
  const [editingCustomer, setEditingCustomer] = useState<any | null>(null);
  const [custForm, setCustForm] = useState<any>({});

  const { data: custData, isLoading: isCustLoading } = useQuery({
    queryKey: ['masterCustomers', selectedBranchId, debouncedCustSearch, custArea, custPage, custLimit],
    queryFn: () => api.getMasterCustomers({ branchId: selectedBranchId, search: debouncedCustSearch, area: custArea, page: custPage, limit: custLimit }),
    enabled: activeTab === 'CUSTOMERS'
  });
  const customers = custData?.customers || [];
  const custPagination = custData?.pagination || { page: 1, limit: 50, total: 0, pages: 1 };

  const updateCustMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: any }) => api.updateMasterCustomer(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['masterCustomers'] });
      queryClient.invalidateQueries({ queryKey: ['customers'] });
      queryClient.invalidateQueries({ queryKey: ['masterLoans'] });
      queryClient.invalidateQueries({ queryKey: ['loans'] });
      queryClient.invalidateQueries({ queryKey: ['groups'] });
      queryClient.invalidateQueries({ queryKey: ['masterGroups'] });
      queryClient.invalidateQueries({ queryKey: ['dashboardMetrics'] });
      if (editingCustomer) {
        setEditingCustomer(null);
        uiAlert('Customer updated successfully in master database!');
      }
    },
    onError: (err: any) => uiAlert(err.message || 'Failed to update customer')
  });

  const deleteMasterCustomerMutation = useMutation({
    mutationFn: ({ id, cascade }: { id: string; cascade?: boolean }) => api.deleteMasterCustomer(id, cascade),
    onSuccess: (res: any, vars) => {
      if (editingCustomer?._id === vars.id) setEditingCustomer(null);
      if (scheduleLoan?.customerId?._id === vars.id || scheduleLoan?.customerId === vars.id) {
        setSelectedLoanId('');
      }
      invalidateMasterPortfolioQueries();
      uiAlert(res?.message || 'Customer deleted successfully from master database.');
    },
    onError: (err: any) => uiAlert(err?.message || 'Failed to delete customer')
  });

  const handleDeleteMasterCustomer = async (customer: any) => {
    if (!customer?._id) return;
    const linkedLoansCount = Array.isArray(customer.loans) ? customer.loans.length : 0;
    const activeLoansCount = Array.isArray(customer.loans)
      ? customer.loans.filter((ln: any) => ['ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD'].includes(String(ln.status || '').toUpperCase())).length
      : 0;
    if (linkedLoansCount > 0) {
      const ok = await uiConfirm({
        title: 'Cascade Delete Customer & Loans',
        subtitle: `${customer.name}${customer.customerId ? ` (${formatShortCustomerId(customer.customerId)})` : ''}`,
        message: `Are you sure you want to permanently delete "${customer.name}" and all ${linkedLoansCount} linked loan(s)?`,
        details: `Customer has ${linkedLoansCount} linked loan(s) (${activeLoansCount} active/overdue). This permanently deletes the customer, linked loans, installment schedules, payment receipts, follow-ups, and cashbook entries, and reverses affected branch vault balances.`,
        tone: 'danger',
        confirmLabel: 'Yes, Delete Customer & Loans'
      });
      if (!ok) return;
      deleteMasterCustomerMutation.mutate({ id: customer._id, cascade: true });
      return;
    }

    const ok = await uiConfirm({
      title: 'Delete Customer',
      subtitle: `${customer.name}${customer.customerId ? ` (${formatShortCustomerId(customer.customerId)})` : ''}`,
      message: `Are you sure you want to permanently delete customer "${customer.name}" (${customer.customerId ? formatShortCustomerId(customer.customerId) : ''})?`,
      tone: 'danger',
      confirmLabel: 'Yes, Delete Customer'
    });
    if (!ok) return;
    deleteMasterCustomerMutation.mutate({ id: customer._id, cascade: false });
  };

  // ================= TAB 2: LOANS STATE =================
  const [loanSearch, setLoanSearch] = useState('');
  const debouncedLoanSearch = useDebounce(loanSearch, 300);
  const [loanStatus, setLoanStatus] = useState('ALL');
  const [loanRouteDay, setLoanRouteDay] = useState('ALL');
  const [loanPage, setLoanPage] = useState(1);
  const [loanLimit, setLoanLimit] = useState(50);
  const [editingLoan, setEditingLoan] = useState<any | null>(null);
  const [loanForm, setLoanForm] = useState<any>({});

  const { data: loansData, isLoading: isLoansLoading } = useQuery({
    queryKey: ['masterLoans', selectedBranchId, debouncedLoanSearch, loanStatus, loanRouteDay, loanPage, loanLimit],
    queryFn: () => api.getMasterLoans({ branchId: selectedBranchId, search: debouncedLoanSearch, status: loanStatus, routeDay: loanRouteDay, page: loanPage, limit: loanLimit }),
    enabled: activeTab === 'LOANS'
  });
  const loans = loansData?.loans || [];
  const loanPagination = loansData?.pagination || { page: 1, limit: 50, total: 0, pages: 1 };

  const updateLoanMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: any }) => api.updateMasterLoan(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['masterLoans'] });
      queryClient.invalidateQueries({ queryKey: ['masterAllLoans'] });
      queryClient.invalidateQueries({ queryKey: ['loans'] });
      queryClient.invalidateQueries({ queryKey: ['loan'] });
      queryClient.invalidateQueries({ queryKey: ['customers'] });
      queryClient.invalidateQueries({ queryKey: ['customer'] });
      queryClient.invalidateQueries({ queryKey: ['masterCustomers'] });
      queryClient.invalidateQueries({ queryKey: ['collections'] });
      queryClient.invalidateQueries({ queryKey: ['groups'] });
      queryClient.invalidateQueries({ queryKey: ['masterGroups'] });
      queryClient.invalidateQueries({ queryKey: ['masterDataStats'] });
      queryClient.invalidateQueries({ queryKey: ['dashboardMetrics'] });
      if (editingLoan) {
        setEditingLoan(null);
        uiAlert('Loan updated successfully in master database!');
      }
    },
    onError: (err: any) => uiAlert(err.message || 'Failed to update loan')
  });

  // ================= TAB 3: INSTALLMENTS & SCHEDULE EDITOR STATE =================
  const [selectedLoanId, setSelectedLoanId] = useScopedState<string>('', selectedBranchId);
  const [instSearch, setInstSearch] = useState('');
  const debouncedInstSearch = useDebounce(instSearch, 300);
  const [instRouteFilter, setInstRouteFilter] = useState('ALL');
  const [instGroupFilter, setInstGroupFilter] = useState('ALL');
  const [editingInstallment, setEditingInstallment] = useState<any | null>(null);
  const [instForm, setInstForm] = useState<any>({});

  const { data: allInstallmentGrpData } = useQuery({
    queryKey: ['masterGroupsAllForInstallments', selectedBranchId],
    queryFn: () => api.getMasterGroups({ branchId: selectedBranchId }),
    enabled: activeTab === 'INSTALLMENTS',
    staleTime: 5 * 60 * 1000
  });
  const allInstallmentGroups: any[] = allInstallmentGrpData?.groups || [];

  // Search-driven bounded loan selector (up to 200 matching compact records instead of loading all loans)
  const { data: allLoansData, isLoading: isAllLoansLoading } = useQuery({
    queryKey: ['masterAllLoans', selectedBranchId, debouncedInstSearch, instRouteFilter, instGroupFilter],
    queryFn: () => api.getMasterLoans({
      branchId: selectedBranchId,
      search: debouncedInstSearch.trim() || undefined,
      routeDay: instRouteFilter !== 'ALL' ? instRouteFilter : undefined,
      groupId: instGroupFilter !== 'ALL' ? instGroupFilter : undefined,
      limit: 200,
      compact: 'true'
    }),
    enabled: activeTab === 'INSTALLMENTS',
    placeholderData: (prev) => prev,
    staleTime: 2 * 60 * 1000
  });
  const allLoans: any[] = React.useMemo(() => allLoansData?.loans || [], [allLoansData?.loans]);
  const allLoansTotalCount = Number(allLoansData?.pagination?.total ?? allLoans.length);

  const { data: instData, isLoading: isInstLoading } = useQuery({
    queryKey: ['masterLoanInstallments', selectedLoanId],
    queryFn: () => api.getMasterLoanInstallments(selectedLoanId),
    enabled: !!selectedLoanId
  });
  const scheduleLoan = instData?.loan;
  const installments = React.useMemo(() => instData?.installments || [], [instData?.installments]);
  const isScheduleLastCrossed = React.useMemo(() => {
    const lastDueKey = installments.reduce((maxKey: string, item: any) => {
      const k = item?.dueDate ? getIstDateString(item.dueDate) : '';
      return k > maxKey ? k : maxKey;
    }, '');
    return (
      String(scheduleLoan?.status || '').toUpperCase() === 'CLOSED_OD' ||
      (Boolean(lastDueKey) && lastDueKey < getIstDateString())
    );
  }, [installments, scheduleLoan?.status]);
  const [collapsedRows, setCollapsedRows] = useState<Record<string, boolean>>({});

  const updateInstMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: any }) => api.updateMasterInstallment(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['masterLoanInstallments', selectedLoanId] });
      queryClient.invalidateQueries({ queryKey: ['masterLoans'] });
      queryClient.invalidateQueries({ queryKey: ['masterAllLoans'] });
      queryClient.invalidateQueries({ queryKey: ['loans'] });
      queryClient.invalidateQueries({ queryKey: ['dailyCollections'] });
      queryClient.invalidateQueries({ queryKey: ['dailySheet'] });
      invalidateLedgerAndDashboardQueries(queryClient, [
        ['reportWeekly'],
        ['reportMonthly'],
        ['reportPendingEmi']
      ]);
      if (editingInstallment) {
        setEditingInstallment(null);
        uiAlert('Installment updated successfully!');
      }
    },
    onError: (err: any) => uiAlert(err.message || 'Failed to update installment')
  });

  const updatePaymentMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: any }) => api.updateMasterPayment(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['masterLoanInstallments', selectedLoanId] });
      queryClient.invalidateQueries({ queryKey: ['dailySheet'] });
      queryClient.invalidateQueries({ queryKey: ['dailyCollections'] });
      invalidateLedgerAndDashboardQueries(queryClient, [
        ['reportWeekly'],
        ['reportMonthly'],
        ['reportPendingEmi']
      ]);
    },
    onError: (err: any) => uiAlert(err.message || 'Failed to update payment')
  });

  const realignDatesMutation = useMutation({
    mutationFn: (loanId: string) => api.realignLoanScheduleDates(loanId),
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ['masterLoanInstallments', selectedLoanId] });
      queryClient.invalidateQueries({ queryKey: ['dailySheet'] });
      queryClient.invalidateQueries({ queryKey: ['reportPendingEmi'] });
      queryClient.invalidateQueries({ queryKey: ['dashboardMetrics'] });
      uiAlert(res?.message || 'Schedule dates realigned successfully!');
    },
    onError: (err: any) => uiAlert(err.message || 'Failed to realign schedule dates')
  });

  const invalidateMasterPortfolioQueries = () => {
    const keys = [
      'masterGroups',
      'masterGroupsAllForInstallments',
      'masterLoans',
      'masterAllLoans',
      'masterLoanInstallments',
      'masterCustomers',
      'masterPayments',
      'masterCashTransactions',
      'masterDataStats',
      'groups',
      'loans',
      'customers',
      'dailySheet',
      'dailyCollections',
      'reportWeekly',
      'reportMonthly',
      'reportPendingEmi'
    ];
    invalidateLedgerAndDashboardQueries(
      queryClient,
      keys.map((key) => [key])
    );
  };

  const deleteMasterLoanMutation = useMutation({
    mutationFn: (id: string) => api.deleteMasterLoan(id),
    onSuccess: (res: any, deletedId: string) => {
      if (selectedLoanId === deletedId) setSelectedLoanId('');
      if (editingLoan?._id === deletedId) setEditingLoan(null);
      invalidateMasterPortfolioQueries();
      uiAlert(res?.message || 'Loan account deleted successfully from master database.');
    },
    onError: (err: any) => uiAlert(err.message || 'Failed to delete loan account')
  });

  const handleDeleteMasterLoan = async (loan: any) => {
    if (!loan?._id) return;
    const customerName = loan.customerName || loan.customerId?.name || 'Unknown Customer';
    const ok = await uiConfirm({
      title: 'Delete Loan Account',
      subtitle: `${formatShortLoanNumber(loan.loanNumber)} • ${customerName}`,
      message: `Are you sure you want to PERMANENTLY delete loan ${formatShortLoanNumber(loan.loanNumber)} (${customerName}, Principal ₹${Number(loan.principal || 0).toLocaleString('en-IN')})?`,
      details: 'This deletes all installment schedules, payment receipts, follow-ups, and linked cashbook entries, and reverses affected branch vault balances.',
      tone: 'danger',
      confirmLabel: 'Yes, Delete Loan'
    });
    if (!ok) return;
    deleteMasterLoanMutation.mutate(loan._id);
  };

  // ================= TAB 4: GROUPS STATE =================
  const [grpSearch, setGrpSearch] = useState('');
  const debouncedGrpSearch = useDebounce(grpSearch, 300);
  const [grpDay, setGrpDay] = useState('ALL');
  const [grpStaffFilter, setGrpStaffFilter] = useState('ALL');
  const [grpStatusFilter, setGrpStatusFilter] = useState('ALL');
  const [grpPage, setGrpPage] = useState(1);
  const [grpLimit, setGrpLimit] = useState<number | 'ALL'>(50);
  const [grpSortBy, setGrpSortBy] = useState<
    | 'activeLoans_desc'
    | 'activeLoans_asc'
    | 'outstanding_desc'
    | 'outstanding_asc'
    | 'code_asc'
    | 'code_desc'
    | 'name_asc'
    | 'name_desc'
    | 'day_asc'
    | 'day_desc'
    | 'area_asc'
    | 'area_desc'
    | 'staff_asc'
    | 'staff_desc'
    | 'status_asc'
    | 'status_desc'
  >('activeLoans_desc');
  const [editingGroup, setEditingGroup] = useState<any | null>(null);
  const [grpForm, setGrpForm] = useState<any>({});

  const { data: grpData, isLoading: isGrpLoading } = useQuery({
    queryKey: ['masterGroups', selectedBranchId, debouncedGrpSearch, grpDay],
    queryFn: () => api.getMasterGroups({ branchId: selectedBranchId, search: debouncedGrpSearch, collectionDay: grpDay }),
    enabled: activeTab === 'GROUPS' || activeTab === 'INSTALLMENTS'
  });
  const groups: any[] = React.useMemo(() => grpData?.groups || [], [grpData?.groups]);

  const sortedGroups = React.useMemo(() => {
    const selectedStaff = (staffUsersData?.users || []).find((u: any) => u._id === grpStaffFilter);
    const staffNames = new Set(
      [selectedStaff?.name, selectedStaff?.username].filter(Boolean).map((s: any) => String(s).trim().toLowerCase())
    );
    const list = groups.filter((g: any) => {
      if (grpStatusFilter !== 'ALL' && g.status !== grpStatusFilter) return false;
      if (grpStaffFilter !== 'ALL') {
        const gSid = String(g.staffId?._id || g.staffId || '');
        const gSname = String(g.staffName || '').trim().toLowerCase();
        if (gSid !== grpStaffFilter && !staffNames.has(gSname)) return false;
      }
      return true;
    });
    list.sort((a: any, b: any) => {
      switch (grpSortBy) {
        case 'activeLoans_desc':
          return (b.activeLoans || 0) - (a.activeLoans || 0) || (b.totalOutstanding || 0) - (a.totalOutstanding || 0);
        case 'activeLoans_asc':
          return (a.activeLoans || 0) - (b.activeLoans || 0);
        case 'outstanding_desc':
          return (b.totalOutstanding || 0) - (a.totalOutstanding || 0);
        case 'outstanding_asc':
          return (a.totalOutstanding || 0) - (b.totalOutstanding || 0);
        case 'code_asc':
          return (a.groupCode || 0) - (b.groupCode || 0);
        case 'code_desc':
          return (b.groupCode || 0) - (a.groupCode || 0);
        case 'name_asc':
          return (a.name || '').localeCompare(b.name || '', undefined, { numeric: true });
        case 'name_desc':
          return (b.name || '').localeCompare(a.name || '', undefined, { numeric: true });
        case 'day_asc': {
          const order: Record<string, number> = { MONDAY: 1, TUESDAY: 2, WEDNESDAY: 3, THURSDAY: 4, FRIDAY: 5, SATURDAY: 6, SUNDAY: 7, MONTHLY: 8 };
          return (order[a.collectionDay] || 99) - (order[b.collectionDay] || 99);
        }
        case 'day_desc': {
          const order: Record<string, number> = { MONDAY: 1, TUESDAY: 2, WEDNESDAY: 3, THURSDAY: 4, FRIDAY: 5, SATURDAY: 6, SUNDAY: 7, MONTHLY: 8 };
          return (order[b.collectionDay] || 99) - (order[a.collectionDay] || 99);
        }
        case 'area_asc':
          return (a.area || '').localeCompare(b.area || '');
        case 'area_desc':
          return (b.area || '').localeCompare(a.area || '');
        case 'staff_asc':
          return (a.staffName || '').localeCompare(b.staffName || '');
        case 'staff_desc':
          return (b.staffName || '').localeCompare(a.staffName || '');
        case 'status_asc':
          return (a.status || '').localeCompare(b.status || '');
        case 'status_desc':
          return (b.status || '').localeCompare(a.status || '');
        default:
          return 0;
      }
    });
    return list;
  }, [groups, grpSortBy, grpStatusFilter, grpStaffFilter, staffUsersData]);

  const grpTotalCount = sortedGroups.length;
  const grpTotalPages = grpLimit === 'ALL' ? 1 : Math.max(1, Math.ceil(grpTotalCount / grpLimit));
  const safeGrpPage = Math.min(grpPage, grpTotalPages);
  const pagedGroups = React.useMemo(() => {
    if (grpLimit === 'ALL') return sortedGroups;
    const startIdx = (safeGrpPage - 1) * grpLimit;
    return sortedGroups.slice(startIdx, startIdx + grpLimit);
  }, [sortedGroups, safeGrpPage, grpLimit]);

  const updateGroupMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: any }) => api.updateMasterGroup(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['masterGroups'] });
      queryClient.invalidateQueries({ queryKey: ['groups'] });
      queryClient.invalidateQueries({ queryKey: ['masterLoans'] });
      queryClient.invalidateQueries({ queryKey: ['loans'] });
      queryClient.invalidateQueries({ queryKey: ['dailySheet'] });
      queryClient.invalidateQueries({ queryKey: ['weeklySheet'] });
      queryClient.invalidateQueries({ queryKey: ['staffCollections'] });
      queryClient.invalidateQueries({ queryKey: ['pendingFollowUps'] });
      queryClient.invalidateQueries({ queryKey: ['dashboardMetrics'] });
      if (editingGroup) {
        setEditingGroup(null);
        uiAlert('Group updated successfully!');
      }
    },
    onError: (err: any) => uiAlert(err.message || 'Failed to update group')
  });

  const deleteMasterGroupMutation = useMutation({
    mutationFn: ({ id, cascade }: { id: string; cascade?: boolean }) => api.deleteMasterGroup(id, cascade),
    onSuccess: (res: any, vars) => {
      if (editingGroup?._id === vars.id) setEditingGroup(null);
      const selectedGroupId = scheduleLoan?.groupId?._id || scheduleLoan?.groupId;
      if (selectedGroupId && String(selectedGroupId) === String(vars.id)) {
        setSelectedLoanId('');
      }
      if (instGroupFilter === vars.id) setInstGroupFilter('ALL');
      invalidateMasterPortfolioQueries();
      uiAlert(res?.message || 'Group deleted successfully from master database.');
    },
    onError: (err: any) => uiAlert(err.message || 'Failed to delete group')
  });

  const handleDeleteMasterGroup = async (group: any) => {
    if (!group?._id) return;
    const totalLoans = Number(group.totalLoans || 0);
    if (totalLoans > 0) {
      const ok = await uiConfirm({
        title: 'Cascade Delete Group & Loans',
        subtitle: `${group.name} (${formatShortGroupCode(group.groupCode) || `#${group.groupCode}`})`,
        message: `Are you sure you want to permanently delete "${group.name}" and all ${totalLoans} linked loan(s)?`,
        details: `Group has ${totalLoans} linked loan(s) (${group.activeLoans || 0} active). This permanently deletes the group, linked loans, installment schedules, payment receipts, follow-ups, and cashbook entries, and reverses affected branch vault balances.`,
        tone: 'danger',
        confirmLabel: 'Yes, Delete Group & Loans'
      });
      if (!ok) return;
      deleteMasterGroupMutation.mutate({ id: group._id, cascade: true });
      return;
    }

    const ok = await uiConfirm({
      title: 'Delete Empty Group',
      subtitle: `${group.name} (${formatShortGroupCode(group.groupCode) || `#${group.groupCode}`})`,
      message: `Are you sure you want to permanently delete empty group "${group.name}" (${formatShortGroupCode(group.groupCode) || `#${group.groupCode}`})?`,
      tone: 'danger',
      confirmLabel: 'Yes, Delete Group'
    });
    if (!ok) return;
    deleteMasterGroupMutation.mutate({ id: group._id, cascade: false });
  };

  // ================= TAB 5: PAYMENTS & RECEIPTS MASTER STATE =================
  const [paySearch, setPaySearch] = useState('');
  const debouncedPaySearch = useDebounce(paySearch, 300);
  const [payMethod, setPayMethod] = useState('ALL');
  const [payStatus, setPayStatus] = useState('ALL');
  const [payStartDate, setPayStartDate] = useState('');
  const [payEndDate, setPayEndDate] = useState('');
  const [payPage, setPayPage] = useState(1);
  const [payLimit, setPayLimit] = useState(50);
  const [paySortBy, setPaySortBy] = useState<
    'date_desc' | 'date_asc' | 'amount_desc' | 'amount_asc' | 'receipt_desc' | 'receipt_asc'
  >('date_desc');

  const { data: payData, isLoading: isPayLoading } = useQuery({
    queryKey: [
      'masterPayments',
      selectedBranchId,
      debouncedPaySearch,
      payMethod,
      payStatus,
      payStartDate,
      payEndDate,
      payPage,
      payLimit,
      paySortBy
    ],
    queryFn: () =>
      api.getMasterPayments({
        branchId: selectedBranchId,
        search: debouncedPaySearch,
        paymentMethod: payMethod,
        isReversed: payStatus === 'ALL' ? undefined : payStatus === 'REVERSED',
        startDate: payStartDate || undefined,
        endDate: payEndDate || undefined,
        page: payPage,
        limit: payLimit,
        sortBy: paySortBy
      }),
    enabled: activeTab === 'PAYMENTS'
  });
  const paymentsList: any[] = payData?.payments || [];
  const payPagination = payData?.pagination || { page: 1, limit: 50, total: 0, pages: 1 };

  const updateMasterPaymentMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: any }) => api.updateMasterPayment(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['masterPayments'] });
      queryClient.invalidateQueries({ queryKey: ['masterLoanInstallments'] });
      queryClient.invalidateQueries({ queryKey: ['dailyCollections'] });
      queryClient.invalidateQueries({ queryKey: ['dailySheet'] });
      invalidateLedgerAndDashboardQueries(queryClient, [
        ['reportWeekly'],
        ['reportMonthly'],
        ['reportPendingEmi']
      ]);
    },
    onError: (err: any) => uiAlert(err.message || 'Failed to update payment receipt')
  });

  const deleteMasterPaymentMutation = useMutation({
    mutationFn: (id: string) => api.deleteMasterPayment(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['masterPayments'] });
      queryClient.invalidateQueries({ queryKey: ['masterDataStats'] });
      queryClient.invalidateQueries({ queryKey: ['masterLoanInstallments'] });
      queryClient.invalidateQueries({ queryKey: ['dailyCollections'] });
      queryClient.invalidateQueries({ queryKey: ['dailySheet'] });
      queryClient.invalidateQueries({ queryKey: ['loans'] });
      invalidateLedgerAndDashboardQueries(queryClient, [
        ['reportWeekly'],
        ['reportMonthly'],
        ['reportPendingEmi']
      ]);
      uiAlert('Payment receipt successfully deleted, linked installment reverted, and ledger updated.');
    },
    onError: (err: any) => uiAlert(err.message || 'Failed to delete payment receipt')
  });

  // ================= TAB 6: CASHBOOK TRANSACTIONS MASTER STATE =================
  const [txSearch, setTxSearch] = useState('');
  const debouncedTxSearch = useDebounce(txSearch, 300);
  const [txType, setTxType] = useState('ALL');
  const [txAccount, setTxAccount] = useState('ALL');
  const [txEntityType, setTxEntityType] = useState('ALL');
  const [txStartDate, setTxStartDate] = useState('');
  const [txEndDate, setTxEndDate] = useState('');
  const [txPage, setTxPage] = useState(1);
  const [txLimit, setTxLimit] = useState(50);
  const [txSortBy, setTxSortBy] = useState<'date_desc' | 'date_asc' | 'amount_desc' | 'amount_asc' | 'vno_asc' | 'vno_desc'>('date_desc');

  const { data: txData, isLoading: isTxLoading } = useQuery({
    queryKey: [
      'masterCashTransactions',
      selectedBranchId,
      debouncedTxSearch,
      txType,
      txAccount,
      txEntityType,
      txStartDate,
      txEndDate,
      txPage,
      txLimit,
      txSortBy
    ],
    queryFn: () =>
      api.getMasterCashTransactions({
        branchId: selectedBranchId,
        search: debouncedTxSearch,
        type: txType,
        accountType: txAccount,
        relatedEntityType: txEntityType,
        startDate: txStartDate || undefined,
        endDate: txEndDate || undefined,
        page: txPage,
        limit: txLimit,
        sortBy: txSortBy
      }),
    enabled: activeTab === 'CASH_TRANSACTIONS'
  });
  const cashTransactionsList: any[] = txData?.transactions || [];
  const txPagination = txData?.pagination || { page: 1, limit: 50, total: 0, pages: 1 };

  const updateMasterTxMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: any }) => api.updateMasterCashTransaction(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['masterCashTransactions'] });
      queryClient.invalidateQueries({ queryKey: ['dailySheet'] });
      invalidateLedgerAndDashboardQueries(queryClient, [
        ['reportWeekly'],
        ['reportMonthly'],
        ['reportPendingEmi']
      ]);
    },
    onError: (err: any) => uiAlert(err.message || 'Failed to update cashbook transaction')
  });

  const deleteMasterTxMutation = useMutation({
    mutationFn: (id: string) => api.deleteMasterCashTransaction(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['masterCashTransactions'] });
      queryClient.invalidateQueries({ queryKey: ['masterDataStats'] });
      queryClient.invalidateQueries({ queryKey: ['dailySheet'] });
      invalidateLedgerAndDashboardQueries(queryClient, [
        ['reportWeekly'],
        ['reportMonthly'],
        ['reportPendingEmi']
      ]);
      uiAlert('Cashbook transaction voucher successfully deleted and daily ledger recalculated.');
    },
    onError: (err: any) => uiAlert(err.message || 'Failed to delete cashbook transaction')
  });

  // Filtered loans for Tab 3 Schedule Selector
  const filteredScheduleLoans = React.useMemo(() => {
    return allLoans.filter((l: any) => {
      if (instRouteFilter !== 'ALL' && l.collectionDay !== instRouteFilter) return false;
      if (instGroupFilter !== 'ALL' && String(l.groupId?._id || l.groupId) !== instGroupFilter) return false;
      if (instSearch.trim()) {
        const s = instSearch.trim().toLowerCase();
        const matchCust = (l.customerName || l.customerId?.name || '').toLowerCase().includes(s);
        const matchCustId = matchesCustomerIdSearch(l.customerId?.customerId, s);
        const matchNum = matchesLoanNumberSearch(l.loanNumber, s);
        const matchGrp = (l.groupId?.name || l.groupName || '').toLowerCase().includes(s);
        const matchGrpCode = matchesGroupCodeSearch(l.groupId?.groupCode || l.groupNo, s);
        const matchPhone = (l.customerPhone || l.customerId?.phone || '').toLowerCase().includes(s);
        const matchStaff = (l.assignedStaffName || '').toLowerCase().includes(s);
        const matchArea = (l.area || '').toLowerCase().includes(s);
        return matchCust || matchCustId || matchNum || matchGrp || matchGrpCode || matchPhone || matchStaff || matchArea;
      }
      return true;
    });
  }, [allLoans, instRouteFilter, instGroupFilter, instSearch]);

  const handleOpenEditCust = (c: any) => {
    setEditingCustomer(c);
    setCustForm({
      customerId: formatShortCustomerId(c.customerId || ''),
      name: c.name || '',
      phone: c.phone || '',
      guardianRelation: c.guardianRelation || '',
      spouseName: c.spouseName || '',
      nomineeName: c.nomineeName || '',
      nomineeRelationship: c.nomineeRelationship || '',
      nomineePhone: c.nomineePhone || '',
      address: c.address || '',
      area: c.area || '',
      smartCardNumber: c.smartCardNumber || '',
      aadharNumber: c.aadharNumber || '',
      voterIdNumber: c.voterIdNumber || '',
      panNumber: c.panNumber || '',
      status: c.status || 'ACTIVE',
      notes: c.notes || ''
    });
  };

  const handleOpenEditLoan = (l: any) => {
    setEditingLoan(l);
    setLoanForm({
      loanNumber: formatShortLoanNumber(l.loanNumber || ''),
      productType: l.productType || '',
      principal: l.principal || 0,
      interestAmount: l.interestAmount || 0,
      docCharges: l.docCharges || 0,
      savingsAmount: l.savingsAmount || 0,
      totalPayable: l.totalPayable || 0,
      totalPaid: l.totalPaid || 0,
      outstandingTotal: l.outstandingTotal || 0,
      tenureWeeks: l.tenureWeeks || 32,
      cycle: l.cycle || 1,
      status: l.status || 'ACTIVE',
      collectionDay: l.collectionDay || 'MONDAY',
      repaymentFrequency: l.repaymentFrequency || 'WEEKLY',
      assignedStaffId: l.assignedStaffId?._id ? String(l.assignedStaffId._id) : (l.assignedStaffId ? String(l.assignedStaffId) : ''),
      assignedStaffName: l.assignedStaffName || l.assignedStaffId?.name || '',
      notes: l.notes || ''
    });
  };

  const handleOpenEditInst = (ins: any) => {
    setEditingInstallment(ins);
    const dStr = ins.dueDate ? toMasterInputDate(ins.dueDate) : '';
    const pStr = ins.paidDate ? toMasterInputDate(ins.paidDate) : '';
    setInstForm({
      dueDate: dStr,
      paidDate: pStr,
      expectedAmount: ins.expectedAmount || 0,
      allocatedPrincipal: ins.allocatedPrincipal || 0,
      allocatedInterest: ins.allocatedInterest || 0,
      allocatedSavings: ins.allocatedSavings || 0,
      paidAmount: ins.paidAmount || 0,
      balanceAmount: ins.balanceAmount || 0,
      status: ins.status || 'PENDING',
      remarks: ins.remarks || ''
    });
  };

  const handleOpenEditGroup = (g: any) => {
    setEditingGroup(g);
    const rawSid = g.staffId?._id ? String(g.staffId._id) : (g.staffId ? String(g.staffId) : '');
    const rawHeadId = g.headCustomerId?._id ? String(g.headCustomerId._id) : (g.headCustomerId ? String(g.headCustomerId) : '');
    setGrpForm({
      name: g.name || '',
      groupCode: formatShortGroupCode(g.groupCode) || '',
      collectionDay: g.collectionDay || 'MONDAY',
      area: g.area || '',
      staffId: rawSid,
      staffName: g.staffId?.name || g.assignedStaffName || g.staffName || '',
      assignedStaffName: g.staffId?.name || g.assignedStaffName || g.staffName || '',
      headCustomerId: rawHeadId,
      headName: g.headCustomerId?.name || g.headName || '',
      headPhone: g.headCustomerId?.phone || g.headPhone || '',
      status: g.status === 'CLOSED' ? 'CLOSED' : 'LIVE',
      notes: g.notes || ''
    });
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-black text-stone-900 tracking-tight flex items-center gap-2.5">
            <Database className="w-6 h-6 text-amber-700" />
            <span>Master Database & Ledger Management</span>
          </h2>
          <p className="text-xs text-stone-500 font-medium mt-0.5">
            Live administrative inspection, direct inline cell editing, customer consolidation, and installment schedule editor across the entire VIGO MFI database.
          </p>
        </div>
        {canEdit && !isConsolidated && (
          <button
            type="button"
            onClick={() => setIsMergeModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2.5 bg-[#163322] hover:bg-black text-amber-300 rounded-xl text-xs font-bold shadow-xs transition cursor-pointer shrink-0"
            title="Merge a duplicate customer profile into a primary customer"
          >
            <GitMerge className="w-4 h-4 text-amber-400" />
            <span>Duplicate Customer Merge</span>
          </button>
        )}
      </div>

      {/* Database KPI Overview */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-[#ffffff] p-4 rounded-2xl border border-[#cde0d3] shadow-xs flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-amber-500/15 flex items-center justify-center text-amber-800 shrink-0">
            <Users className="w-5 h-5" />
          </div>
          <div>
            <p className="text-[10px] font-bold uppercase tracking-wider text-stone-500">Unique Customers</p>
            <p className="text-xl font-black text-stone-900 mt-0.5">{stats?.customers?.total ?? 0}</p>
            <p className="text-[10px] text-stone-500 font-medium">{stats?.customers?.active ?? 0} Active in Master Directory</p>
          </div>
        </div>

        <div className="bg-[#ffffff] p-4 rounded-2xl border border-[#cde0d3] shadow-xs flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-500/15 flex items-center justify-center text-emerald-700 shrink-0">
            <HandCoins className="w-5 h-5" />
          </div>
          <div>
            <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-800">Total Loans</p>
            <p className="text-xl font-black text-emerald-800 mt-0.5">{stats?.loans?.total ?? 0}</p>
            <p className="text-[10px] text-stone-500 font-medium">{stats?.loans?.active ?? 0} Live • {stats?.loans?.closed ?? 0} Closed</p>
          </div>
        </div>

        <div className="bg-[#ffffff] p-4 rounded-2xl border border-[#cde0d3] shadow-xs flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-500/15 flex items-center justify-center text-[#1f6337] dark:text-[#ecc26a] shrink-0">
            <FileSpreadsheet className="w-5 h-5" />
          </div>
          <div>
            <p className="text-[10px] font-bold uppercase tracking-wider text-amber-900">Total Contractual</p>
            <p className="text-xl font-black text-amber-900 mt-0.5">₹{(stats?.loans?.totalContractual ?? 0).toLocaleString('en-IN')}</p>
            <p className="text-[10px] text-stone-500 font-medium">₹{(stats?.loans?.totalPaid ?? 0).toLocaleString('en-IN')} Paid</p>
          </div>
        </div>

        <div className="bg-[#ffffff] p-4 rounded-2xl border border-[#cde0d3] shadow-xs flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-stone-500/15 flex items-center justify-center text-stone-700 shrink-0">
            <Layers className="w-5 h-5" />
          </div>
          <div>
            <p className="text-[10px] font-bold uppercase tracking-wider text-stone-500">Groups & Schedules</p>
            <p className="text-xl font-black text-stone-900 mt-0.5">{stats?.groups ?? 0} Groups</p>
            <p className="text-[10px] text-stone-500 font-medium">{stats?.installments ?? 0} Weekly Installments</p>
          </div>
        </div>
      </div>

      {/* Master Navigation Tabs */}
      <div className="flex items-center gap-2 border-b border-[#cde0d3] pb-2 overflow-x-auto">
        <button
          onClick={() => handleTabChange('GROUPS')}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer whitespace-nowrap ${
            activeTab === 'GROUPS'
              ? 'bg-[#1f6337] text-white shadow-xs'
              : 'bg-white text-stone-700 border border-[#cde0d3] hover:bg-[#edf5ef]'
          }`}
        >
          <Layers className="w-3.5 h-3.5" />
          <span>Groups ({stats?.groups ?? 0})</span>
        </button>

        <button
          onClick={() => handleTabChange('INSTALLMENTS')}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer whitespace-nowrap ${
            activeTab === 'INSTALLMENTS'
              ? 'bg-[#1f6337] text-white shadow-xs'
              : 'bg-white text-stone-700 border border-[#cde0d3] hover:bg-[#edf5ef]'
          }`}
        >
          <CalendarDays className="w-3.5 h-3.5" />
          <span>Installments & Schedules Editor ({stats?.loans?.total ?? 0} Loans)</span>
        </button>

        <button
          onClick={() => handleTabChange('CUSTOMERS')}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer whitespace-nowrap ${
            activeTab === 'CUSTOMERS'
              ? 'bg-[#1f6337] text-white shadow-xs'
              : 'bg-white text-stone-700 border border-[#cde0d3] hover:bg-[#edf5ef]'
          }`}
        >
          <Users className="w-3.5 h-3.5" />
          <span>Customers ({stats?.customers?.total ?? 0})</span>
        </button>

        <button
          onClick={() => handleTabChange('LOANS')}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer whitespace-nowrap ${
            activeTab === 'LOANS'
              ? 'bg-[#1f6337] text-white shadow-xs'
              : 'bg-white text-stone-700 border border-[#cde0d3] hover:bg-[#edf5ef]'
          }`}
        >
          <HandCoins className="w-3.5 h-3.5" />
          <span>Loans ({stats?.loans?.total ?? 0})</span>
        </button>

        <button
          onClick={() => handleTabChange('PAYMENTS')}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer whitespace-nowrap ${
            activeTab === 'PAYMENTS'
              ? 'bg-[#1f6337] text-white shadow-xs'
              : 'bg-white text-stone-700 border border-[#cde0d3] hover:bg-[#edf5ef]'
          }`}
        >
          <Receipt className="w-3.5 h-3.5" />
          <span>Payments & Receipts ({stats?.payments ?? 0})</span>
        </button>

        <button
          onClick={() => handleTabChange('CASH_TRANSACTIONS')}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer whitespace-nowrap ${
            activeTab === 'CASH_TRANSACTIONS'
              ? 'bg-[#1f6337] text-white shadow-xs'
              : 'bg-white text-stone-700 border border-[#cde0d3] hover:bg-[#edf5ef]'
          }`}
        >
          <FileText className="w-3.5 h-3.5" />
          <span>Cashbook Transactions ({stats?.cashTransactions ?? 0})</span>
        </button>
      </div>

      {/* Read-Only Warning */}
      {!canEdit && (
        <div className="bg-gradient-to-r from-amber-50 via-amber-100/70 to-amber-50 dark:from-[#173122] dark:via-[#1f422e] dark:to-[#173122] border border-amber-300/90 dark:border-amber-700/70 rounded-2xl p-3.5 flex items-center justify-between text-xs text-[#164b29] dark:text-amber-200 shadow-xs">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-xl bg-amber-500/20 dark:bg-amber-500/25 border border-amber-400/40 dark:border-amber-600/40 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-4 h-4 text-amber-800 dark:text-amber-400 shrink-0" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full bg-amber-200 dark:bg-amber-900/80 text-amber-950 dark:text-amber-200 border border-amber-300 dark:border-amber-700/60">
                  Read-Only Inspection
                </span>
                <span className="font-bold text-xs text-[#164b29] dark:text-stone-100">
                  Cross-Branch Inspection Active
                </span>
              </div>
              <p className="text-[11px] text-amber-900/80 dark:text-amber-300/80 mt-0.5">
                Viewing another branch as Branch Admin / Manager. All inline cell editing, data modifications, and record deletions are locked.
              </p>
            </div>
          </div>
          <span className="hidden sm:inline-block px-2.5 py-1 rounded-xl text-[10px] font-black uppercase tracking-wider bg-amber-500/20 dark:bg-amber-500/30 text-amber-950 dark:text-amber-200 border border-amber-400/40 shrink-0">
            Locked
          </span>
        </div>
      )}

      {/* ============================================================== */}
      {/* TAB 4: GROUPS MASTER */}
      {/* ============================================================== */}
      {activeTab === 'GROUPS' && (
        <div className="space-y-4">
          {/* Controls Bar */}
          <div className="bg-[#ffffff] p-3 rounded-2xl border border-[#cde0d3] shadow-xs flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 flex-1">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-stone-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={grpSearch}
                  onChange={(e) => { setGrpSearch(e.target.value); setGrpPage(1); }}
                  placeholder="Search group code #, name, area, or collector..."
                  className="w-full pl-9 pr-3 py-2 bg-white border border-[#cde0d3] rounded-xl text-xs font-medium text-stone-800 focus:outline-none focus:border-emerald-600 shadow-xs"
                />
              </div>

              <ShowFilterBar
                staffList={staffUsersData?.users || []}
                staffValue={grpStaffFilter}
                onStaffChange={(val) => { setGrpStaffFilter(val); setGrpPage(1); }}
                statusValue={grpStatusFilter}
                onStatusChange={(val) => { setGrpStatusFilter(val); setGrpPage(1); }}
                statusOptions={[
                  { value: 'ALL', label: 'All Statuses' },
                  { value: 'LIVE', label: 'LIVE' },
                  { value: 'CLOSED', label: 'CLOSED' }
                ]}
              />

              <select
                value={grpDay}
                onChange={(e) => { setGrpDay(e.target.value); setGrpPage(1); }}
                className="px-3 py-2 bg-white border border-[#cde0d3] rounded-xl text-xs font-bold text-stone-800 focus:outline-none focus:border-emerald-600"
              >
                <option value="ALL">All Collection Days</option>
                <option value="MONDAY">MONDAY Route</option>
                <option value="TUESDAY">TUESDAY Route</option>
                <option value="WEDNESDAY">WEDNESDAY Route</option>
                <option value="THURSDAY">THURSDAY Route</option>
                <option value="FRIDAY">FRIDAY Route</option>
                <option value="SATURDAY">SATURDAY Route</option>
                <option value="MONTHLY">MONTHLY Route</option>
              </select>

              <select
                value={String(grpLimit)}
                onChange={(e) => {
                  const v = e.target.value;
                  setGrpLimit(v === 'ALL' ? 'ALL' : Number(v));
                  setGrpPage(1);
                }}
                className="px-2.5 py-2 bg-white border border-[#cde0d3] rounded-xl text-xs font-bold text-stone-800"
              >
                <option value="25">25 / page</option>
                <option value="50">50 / page</option>
                <option value="100">100 / page</option>
                <option value="200">200 / page</option>
                <option value="ALL">All ({grpTotalCount})</option>
              </select>
            </div>

            <div className="text-xs text-stone-500 font-bold self-end md:self-center whitespace-nowrap">
              Page {safeGrpPage} of {grpTotalPages} • {grpTotalCount} Groups
            </div>
          </div>

          {/* Table */}
          <div className="bg-[#ffffff] rounded-2xl border border-[#cde0d3] shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#edf5ef] text-[#164b29] font-bold uppercase tracking-wider border-b border-[#cde0d3]">
                  <tr>
                    <th
                      onClick={() => setGrpSortBy(s => s === 'code_asc' ? 'code_desc' : 'code_asc')}
                      className="px-4 py-3 cursor-pointer hover:bg-[#cce0d1] select-none transition"
                      title="Click to sort by Group Code"
                    >
                      <div className="flex items-center gap-1">
                        <span>Group Code</span>
                        {grpSortBy === 'code_asc' && <ArrowUp className="w-3 h-3 text-amber-800" />}
                        {grpSortBy === 'code_desc' && <ArrowDown className="w-3 h-3 text-amber-800" />}
                      </div>
                    </th>
                    <th
                      onClick={() => setGrpSortBy(s => s === 'name_asc' ? 'name_desc' : 'name_asc')}
                      className="px-4 py-3 cursor-pointer hover:bg-[#cce0d1] select-none transition"
                      title="Click to sort by Group Name"
                    >
                      <div className="flex items-center gap-1">
                        <span>Group Name</span>
                        {grpSortBy === 'name_asc' && <ArrowUp className="w-3 h-3 text-amber-800" />}
                        {grpSortBy === 'name_desc' && <ArrowDown className="w-3 h-3 text-amber-800" />}
                      </div>
                    </th>
                    <th
                      onClick={() => setGrpSortBy(s => s === 'day_asc' ? 'day_desc' : 'day_asc')}
                      className="px-4 py-3 cursor-pointer hover:bg-[#cce0d1] select-none transition"
                      title="Click to sort by Route Day"
                    >
                      <div className="flex items-center gap-1">
                        <span>Route Day</span>
                        {grpSortBy === 'day_asc' && <ArrowUp className="w-3 h-3 text-amber-800" />}
                        {grpSortBy === 'day_desc' && <ArrowDown className="w-3 h-3 text-amber-800" />}
                      </div>
                    </th>
                    <th
                      onClick={() => setGrpSortBy(s => s === 'area_asc' ? 'area_desc' : 'area_asc')}
                      className="px-4 py-3 cursor-pointer hover:bg-[#cce0d1] select-none transition"
                      title="Click to sort by Operational Area"
                    >
                      <div className="flex items-center gap-1">
                        <span>Operational Area</span>
                        {grpSortBy === 'area_asc' && <ArrowUp className="w-3 h-3 text-amber-800" />}
                        {grpSortBy === 'area_desc' && <ArrowDown className="w-3 h-3 text-amber-800" />}
                      </div>
                    </th>
                    <th
                      onClick={() => setGrpSortBy(s => s === 'staff_asc' ? 'staff_desc' : 'staff_asc')}
                      className="px-4 py-3 cursor-pointer hover:bg-[#cce0d1] select-none transition"
                      title="Click to sort by Collector Officer"
                    >
                      <div className="flex items-center gap-1">
                        <span>Collector Officer</span>
                        {grpSortBy === 'staff_asc' && <ArrowUp className="w-3 h-3 text-amber-800" />}
                        {grpSortBy === 'staff_desc' && <ArrowDown className="w-3 h-3 text-amber-800" />}
                      </div>
                    </th>
                    <th
                      onClick={() => setGrpSortBy(s => s === 'activeLoans_desc' ? 'activeLoans_asc' : 'activeLoans_desc')}
                      className="px-4 py-3 cursor-pointer hover:bg-[#cce0d1] select-none transition"
                      title="Click to toggle sort by Active Loans"
                    >
                      <div className="flex items-center gap-1">
                        <span>Active Loans</span>
                        {grpSortBy === 'activeLoans_desc' && <ArrowDown className="w-3 h-3 text-amber-800" />}
                        {grpSortBy === 'activeLoans_asc' && <ArrowUp className="w-3 h-3 text-amber-800" />}
                      </div>
                    </th>
                    <th
                      onClick={() => setGrpSortBy(s => s === 'outstanding_desc' ? 'outstanding_asc' : 'outstanding_desc')}
                      className="px-4 py-3 cursor-pointer hover:bg-[#cce0d1] select-none transition"
                      title="Click to toggle sort by Outstanding Balance"
                    >
                      <div className="flex items-center gap-1">
                        <span>Total Outstanding</span>
                        {grpSortBy === 'outstanding_desc' && <ArrowDown className="w-3 h-3 text-amber-800" />}
                        {grpSortBy === 'outstanding_asc' && <ArrowUp className="w-3 h-3 text-amber-800" />}
                      </div>
                    </th>
                    <th
                      onClick={() => setGrpSortBy(s => s === 'status_asc' ? 'status_desc' : 'status_asc')}
                      className="px-4 py-3 cursor-pointer hover:bg-[#cce0d1] select-none transition"
                      title="Click to sort by Status"
                    >
                      <div className="flex items-center gap-1">
                        <span>Status</span>
                        {grpSortBy === 'status_asc' && <ArrowUp className="w-3 h-3 text-amber-800" />}
                        {grpSortBy === 'status_desc' && <ArrowDown className="w-3 h-3 text-amber-800" />}
                      </div>
                    </th>
                    <th className="px-4 py-3 text-right">{(canEdit || canDelete) ? 'Actions' : ''}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#dcebe0]">
                  {isGrpLoading ? (
                    <GlassTableSkeleton rows={6} columns={9} hasActionColumn={canEdit || canDelete} />
                  ) : pagedGroups.length > 0 ? (
                    pagedGroups.map((g: any) => (
                      <tr key={g._id} className="hover:bg-[#f2f8f4] transition">
                        <td className="px-4 py-3 font-mono font-bold text-stone-900 whitespace-nowrap">
                          <InlineTextCell
                            value={formatShortGroupCode(g.groupCode)}
                            type="text"
                            placeholder="GRP-1"
                            nowrap={true}
                            className="font-mono font-bold text-stone-900"
                            onSave={async (val) => {
                              const check = validateShortOrCanonicalGroupCode(val);
                              if (!check.ok) {
                                uiAlert(check.message);
                                throw new Error(check.message);
                              }
                              await updateGroupMutation.mutateAsync({
                                id: g._id,
                                data: { groupCode: check.groupCode }
                              });
                            }}
                          />
                        </td>
                        <td className="px-4 py-3 font-bold text-stone-900">
                          <InlineTextCell
                            value={g.name}
                            className="font-bold text-stone-900"
                            onSave={async (val) => {
                              await updateGroupMutation.mutateAsync({
                                id: g._id,
                                data: { name: val }
                              });
                            }}
                          />
                        </td>
                        <td className="px-4 py-3">
                          <InlineSelectCell
                            value={g.collectionDay}
                            options={[
                              { label: 'MONDAY', value: 'MONDAY' },
                              { label: 'TUESDAY', value: 'TUESDAY' },
                              { label: 'WEDNESDAY', value: 'WEDNESDAY' },
                              { label: 'THURSDAY', value: 'THURSDAY' },
                              { label: 'FRIDAY', value: 'FRIDAY' },
                              { label: 'SATURDAY', value: 'SATURDAY' },
                              { label: 'SUNDAY', value: 'SUNDAY' },
                              { label: 'MONTHLY', value: 'MONTHLY' }
                            ]}
                            badgeClassName={() =>
                              'px-2 py-0.5 rounded-lg text-[10px] font-black uppercase bg-[#1f6337] text-white border border-emerald-800/60 shadow-2xs'
                            }
                            onSave={async (val) => {
                              await updateGroupMutation.mutateAsync({
                                id: g._id,
                                data: { collectionDay: val }
                              });
                            }}
                          />
                        </td>
                        <td className="px-4 py-3 font-medium text-stone-700">
                          <InlineTextCell
                            value={g.area || ''}
                            placeholder="Set area..."
                            className="font-medium text-stone-700"
                            onSave={async (val) => {
                              await updateGroupMutation.mutateAsync({
                                id: g._id,
                                data: { area: val }
                              });
                            }}
                          />
                        </td>
                        <td className="px-4 py-3 font-bold text-stone-800">
                          {(() => {
                            const rowSid = g.staffId?._id ? String(g.staffId._id) : (g.staffId ? String(g.staffId) : '');
                            const rowSname = g.staffId?.name || g.assignedStaffName || g.staffName || '';
                            const resolvedSid =
                              rowSid ||
                              staffUsers.find(
                                (u: any) => String(u.name || '').trim().toLowerCase() === String(rowSname).trim().toLowerCase()
                              )?._id ||
                              '';
                            return (
                              <select
                                value={resolvedSid || (rowSname ? '__LEGACY__' : '')}
                                disabled={!canEdit}
                                onChange={async (e) => {
                                  const nextId = e.target.value;
                                  if (nextId === '__LEGACY__') return;
                                  const matched = staffUsers.find((u: any) => String(u._id) === nextId);
                                  const nextName = matched?.name || '';
                                  await updateGroupMutation.mutateAsync({
                                    id: g._id,
                                    data: { staffId: nextId, staffName: nextName, assignedStaffName: nextName }
                                  });
                                }}
                                className="px-2 py-1 bg-white border border-[#cde0d3] rounded-lg text-xs font-bold text-stone-800 focus:outline-none focus:border-emerald-600 disabled:opacity-60 cursor-pointer"
                              >
                                <option value="">-- Unassigned --</option>
                                {!resolvedSid && rowSname && (
                                  <option value="__LEGACY__">{rowSname} (Unlinked)</option>
                                )}
                                {staffUsers.map((u: any) => (
                                  <option key={u._id} value={u._id}>{u.name}</option>
                                ))}
                              </select>
                            );
                          })()}
                        </td>
                        <td className="px-4 py-3">
                          <div>
                            <span className={`inline-block font-black text-xs px-2 py-0.5 rounded-md ${
                              (g.activeLoans || 0) > 0 ? 'bg-amber-100 text-amber-950 border border-amber-300 dark:bg-amber-950/40 dark:text-amber-300 dark:border-emerald-800/60' : 'text-stone-400'
                            }`}>
                              {g.activeLoans || 0} Active
                            </span>
                            <span className="block text-stone-400 dark:text-stone-400 text-[11px] mt-0.5">
                              ({g.totalLoans || 0} total)
                            </span>
                          </div>
                        </td>
                        <td className="px-4 py-3 font-mono font-black text-rose-800">
                          ₹{(g.totalOutstanding || 0).toLocaleString('en-IN')}
                        </td>
                        <td className="px-4 py-3">
                          <InlineSelectCell
                            value={g.status === 'CLOSED' ? 'CLOSED' : 'LIVE'}
                            options={[
                              { label: 'LIVE', value: 'LIVE' },
                              { label: 'CLOSED', value: 'CLOSED' }
                            ]}
                            badgeClassName={(v) =>
                              v === 'LIVE'
                                ? 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300'
                                : 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-stone-100 text-stone-700 border border-stone-300'
                            }
                            onSave={async (val) => {
                              await updateGroupMutation.mutateAsync({
                                id: g._id,
                                data: { status: val }
                              });
                            }}
                          />
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          {(() => {
                            const rowCanDelete = canDelete && getPageCapabilities(user, 'master-data', extractBranchId(g.branchId) || selectedBranchId).canDelete;
                            if (!canEdit && !rowCanDelete) {
                              return <span className="text-stone-400 font-mono text-[11px]">Read-Only</span>;
                            }
                            return (
                              <div className="flex items-center justify-end gap-1.5">
                                {canEdit && (
                                  <button
                                    type="button"
                                    onClick={() => handleOpenEditGroup(g)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-900 font-bold rounded-lg text-xs border border-amber-300 transition cursor-pointer"
                                    title="Open full edit modal"
                                  >
                                    <Edit3 className="w-3 h-3 text-amber-700" />
                                    <span>Edit</span>
                                  </button>
                                )}
                                {rowCanDelete && (
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteMasterGroup(g)}
                                    disabled={deleteMasterGroupMutation.isPending}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 font-bold rounded-lg text-xs border border-rose-200 transition cursor-pointer disabled:opacity-50"
                                    title="Permanently delete group"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                    <span>{deleteMasterGroupMutation.isPending ? 'Deleting...' : 'Delete'}</span>
                                  </button>
                                )}
                              </div>
                            );
                          })()}
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={9} className="py-12 text-center text-stone-400 font-medium">
                        No groups found matching filter.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Groups Pagination Controls */}
            <div className="px-4 py-3 bg-[#f4faf6] border-t border-[#cde0d3] flex items-center justify-between text-xs">
              <span className="text-stone-600 font-medium">
                Showing {pagedGroups.length} of {grpTotalCount} groups
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => setGrpPage((p) => Math.max(1, p - 1))}
                  disabled={safeGrpPage <= 1 || grpLimit === 'ALL'}
                  className="px-3 py-1 bg-white border border-[#cde0d3] rounded-lg font-bold text-stone-700 disabled:opacity-40 cursor-pointer"
                >
                  Prev
                </button>
                <span className="px-2 font-bold text-stone-900">
                  {safeGrpPage} / {grpTotalPages}
                </span>
                <button
                  onClick={() => setGrpPage((p) => Math.min(grpTotalPages, p + 1))}
                  disabled={safeGrpPage >= grpTotalPages || grpLimit === 'ALL'}
                  className="px-3 py-1 bg-white border border-[#cde0d3] rounded-lg font-bold text-stone-700 disabled:opacity-40 cursor-pointer"
                >
                  Next
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ============================================================== */}
      {/* TAB 3: INSTALLMENTS & SCHEDULE EDITOR */}
      {/* ============================================================== */}
      {activeTab === 'INSTALLMENTS' && (
        <div className="space-y-4">
          {/* Loan Picker / Search */}
          <div className="bg-[#ffffff] p-4 rounded-2xl border border-[#cde0d3] shadow-xs space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-black text-stone-900 flex items-center gap-2">
                  <CalendarDays className="w-4 h-4 text-amber-700" />
                  <span>{scheduleLoan ? `${getInstallmentUnits(scheduleLoan).isMonthly ? 'Monthly' : 'Weekly'} Installment Schedule & Ledger Editor` : 'Installment Schedule & Ledger Editor'}</span>
                </h3>
                <p className="text-xs text-stone-500 font-medium mt-0.5">
                  Select ANY customer across all loans in the database. Edit dates, dues, paid sums, and statuses inline with immediate live saving.
                </p>
              </div>

              {/* Realignment tool */}
              {canEdit && selectedLoanId && scheduleLoan && (
                <button
                  onClick={async () => {
                    const u = getInstallmentUnits(scheduleLoan);
                    const cadenceDesc = u.isMonthly ? 'exact monthly schedule intervals starting from month 1' : 'exact 7-day intervals starting from week 1';
                    const ok = await uiConfirm({
                      title: 'Auto-Align Schedule Dates',
                      subtitle: `${formatShortLoanNumber(scheduleLoan.loanNumber)} • ${scheduleLoan.collectionDay || ''}`,
                      message: `Re-align all ${installments.length} installment dates for loan ${formatShortLoanNumber(scheduleLoan.loanNumber)} based on its collection route (${scheduleLoan.collectionDay}) on ${cadenceDesc}?`,
                      details: 'This will fix any ledger sheet date typos or discrepancies and record the realignment in DB Logs.',
                      tone: 'warning',
                      confirmLabel: 'Yes, Re-align Dates'
                    });
                    if (ok) {
                      realignDatesMutation.mutate(selectedLoanId);
                    }
                  }}
                  disabled={realignDatesMutation.isPending}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-amber-50 hover:bg-amber-100 text-amber-900 rounded-xl text-xs font-bold border border-amber-300 shadow-2xs transition cursor-pointer disabled:opacity-50"
                  title={isMonthlyLoan(scheduleLoan) ? 'Align all monthly due dates cleanly' : 'Align all weekly dates on a strict 7-day cadence'}
                >
                  <RotateCcw className={`w-3.5 h-3.5 text-amber-700 ${realignDatesMutation.isPending ? 'animate-spin' : ''}`} />
                  <span>{realignDatesMutation.isPending ? 'Re-aligning Dates...' : (isMonthlyLoan(scheduleLoan) ? 'Auto-Align Monthly Dates' : 'Auto-Align Weekly Dates')}</span>
                </button>
              )}
            </div>

            {/* Filters Row */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
              <div className="relative">
                <Search className="w-4 h-4 text-stone-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={instSearch}
                  onChange={(e) => setInstSearch(e.target.value)}
                  placeholder="Filter by customer name, loan #, or phone..."
                  className="w-full pl-9 pr-3 py-2 bg-white border border-[#cde0d3] rounded-xl text-xs font-medium text-stone-800 focus:outline-none focus:border-emerald-600 shadow-xs"
                />
              </div>

              <select
                value={instRouteFilter}
                onChange={(e) => setInstRouteFilter(e.target.value)}
                className="px-3 py-2 bg-white border border-[#cde0d3] rounded-xl text-xs font-bold text-stone-800 focus:outline-none focus:border-emerald-600"
              >
                <option value="ALL">All Route Days ({allLoansTotalCount} Loans)</option>
                <option value="MONDAY">MONDAY Route</option>
                <option value="TUESDAY">TUESDAY Route</option>
                <option value="WEDNESDAY">WEDNESDAY Route</option>
                <option value="THURSDAY">THURSDAY Route</option>
                <option value="FRIDAY">FRIDAY Route</option>
                <option value="SATURDAY">SATURDAY Route</option>
                <option value="MONTHLY">MONTHLY Route</option>
              </select>

              <select
                value={instGroupFilter}
                onChange={(e) => setInstGroupFilter(e.target.value)}
                className="px-3 py-2 bg-white border border-[#cde0d3] rounded-xl text-xs font-bold text-stone-800 focus:outline-none focus:border-emerald-600 truncate"
              >
                <option value="ALL">All Groups ({allInstallmentGroups.length} Groups)</option>
                {allInstallmentGroups.map((g: any) => (
                  <option key={g._id} value={g._id}>
                    {formatShortGroupCode(g.groupCode) || `#${g.groupCode}`} - {g.name} ({g.collectionDay})
                  </option>
                ))}
              </select>
            </div>

            {/* Direct Loan Selector Dropdown */}
            <div className="space-y-1">
              <label className="text-[11px] font-bold text-stone-600 flex items-center justify-between">
                <span>Select Loan Account ({filteredScheduleLoans.length} available):</span>
                {selectedLoanId && (
                  <button
                    onClick={() => setSelectedLoanId('')}
                    className="text-amber-800 hover:underline text-[10px] cursor-pointer"
                  >
                    Clear Selection
                  </button>
                )}
              </label>
              <select
                value={selectedLoanId}
                onChange={(e) => setSelectedLoanId(e.target.value)}
                className="w-full px-3 py-2.5 bg-white border-2 border-amber-500/60 rounded-xl text-xs font-bold text-stone-900 focus:outline-none focus:border-amber-700 shadow-xs"
              >
                <option value="">-- Click to choose customer / loan account --</option>
                {filteredScheduleLoans.map((l: any) => (
                  <option key={l._id} value={l._id}>
                    [{l.collectionDay} • {formatShortGroupCode(l.groupId?.groupCode) || 'GRP-?'}] {l.customerName || l.customerId?.name} — {formatShortLoanNumber(l.loanNumber)} (₹{l.principal?.toLocaleString('en-IN')} | Bal: ₹{(l.outstandingTotal || 0).toLocaleString('en-IN')}) [{formatLoanStatusLabel(l.status)}]
                  </option>
                ))}
              </select>
            </div>

            {/* Quick Loan Selection Chips (Scrollable list of all matching loans) */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 max-h-28 overflow-y-auto flex-wrap border-t border-[#dcebe0] pt-2">
              {isAllLoansLoading ? (
                <span className="text-xs text-stone-400 py-1">Loading loans...</span>
              ) : filteredScheduleLoans.length > 0 ? (
                filteredScheduleLoans.map((l: any) => (
                  <button
                    key={l._id}
                    onClick={() => setSelectedLoanId(l._id)}
                    className={`px-2.5 py-1 rounded-xl text-xs font-bold transition cursor-pointer border flex items-center gap-1.5 ${
                      selectedLoanId === l._id
                        ? 'bg-[#1f6337] text-white border-emerald-800/60 shadow-xs ring-2 ring-amber-400/50'
                        : 'bg-white text-stone-700 border-[#cde0d3] hover:bg-[#edf5ef]'
                    }`}
                  >
                    <span>{l.customerName || l.customerId?.name}</span>
                    <span title={l.loanNumber} className="font-mono text-[10px] opacity-75">({formatShortLoanNumber(l.loanNumber)})</span>
                    <span className={`text-[9px] px-1 py-0.2 rounded font-black ${
                      (l.outstandingTotal || 0) > 0 ? 'bg-amber-100 text-amber-900' : 'bg-emerald-100 text-emerald-800'
                    }`}>
                      ₹{(l.outstandingTotal || 0).toLocaleString('en-IN')}
                    </span>
                  </button>
                ))
              ) : (
                <span className="text-xs text-stone-400 py-1">No loans matching current filter.</span>
              )}
            </div>
          </div>

          {/* Schedule Detail Table */}
          {selectedLoanId ? (
            scheduleLoan ? (
              <div className="bg-[#ffffff] rounded-2xl border border-[#cde0d3] shadow-xs overflow-hidden space-y-3">
                {/* Header Summary */}
                <div className="p-4 bg-[#edf5ef] border-b border-[#cde0d3] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <h4 className="font-black text-stone-900 text-sm">
                        {scheduleLoan.customerName || scheduleLoan.customerId?.name}
                      </h4>
                      <span title={scheduleLoan.loanNumber} className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-white border border-[#cde0d3]">
                        {formatShortLoanNumber(scheduleLoan.loanNumber)}
                      </span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300 uppercase">
                        {scheduleLoan.collectionDay} ROUTE
                      </span>
                    </div>
                    <p className="text-xs text-stone-600 mt-0.5 font-medium">
                      Group: {scheduleLoan.groupId?.name} &bull; Principal: ₹{scheduleLoan.principal?.toLocaleString('en-IN')} &bull; Tenure: {scheduleLoan.tenureWeeks} {getInstallmentUnits(scheduleLoan).plural}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-4 text-xs font-bold">
                    <div>
                      <span className="text-stone-500 text-[10px] uppercase block">Total Paid</span>
                      <span className="text-emerald-700 font-mono text-sm">₹{scheduleLoan.totalPaid?.toLocaleString('en-IN')}</span>
                    </div>
                    <div>
                      <span className="text-stone-500 text-[10px] uppercase block">Outstanding</span>
                      <span className="text-rose-800 font-mono text-sm">₹{scheduleLoan.outstandingTotal?.toLocaleString('en-IN')}</span>
                    </div>
                    {canDelete && getPageCapabilities(user, 'master-data', extractBranchId(scheduleLoan.branchId) || selectedBranchId).canDelete && (
                      <button
                        type="button"
                        onClick={() => handleDeleteMasterLoan(scheduleLoan)}
                        disabled={deleteMasterLoanMutation.isPending}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 font-bold rounded-xl text-xs border border-rose-300 shadow-2xs transition cursor-pointer disabled:opacity-50"
                        title="Permanently delete this loan and all its installments/payments"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>{deleteMasterLoanMutation.isPending ? 'Deleting...' : 'Delete Loan'}</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Installments Table with Direct Inline Editing */}
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#f5faf6] text-[#164b29] font-bold uppercase tracking-wider border-b border-[#dcebe0]">
                      <tr>
                        <SortableTh label={`${getInstallmentUnits(scheduleLoan).singular} #`} sortKey="installmentNumber" sortState={masterSorts.installments || null} onSort={(k, d) => toggleMasterSort('installments', k, d)} className="py-2.5" />
                        <SortableTh label="Due Date" sortKey="dueDate" sortState={masterSorts.installments || null} onSort={(k, d) => toggleMasterSort('installments', k, d)} className="py-2.5" />
                        <SortableTh label="Collected Date" sortKey="paidDate" sortState={masterSorts.installments || null} onSort={(k, d) => toggleMasterSort('installments', k, d)} className="py-2.5" />
                        <SortableTh label="Expected Due" sortKey="expectedAmount" sortState={masterSorts.installments || null} onSort={(k, d) => toggleMasterSort('installments', k, d)} className="py-2.5" defaultDir="desc" />
                        <SortableTh label="Principal" sortKey="allocatedPrincipal" sortState={masterSorts.installments || null} onSort={(k, d) => toggleMasterSort('installments', k, d)} className="py-2.5" defaultDir="desc" />
                        <SortableTh label="Interest" sortKey="allocatedInterest" sortState={masterSorts.installments || null} onSort={(k, d) => toggleMasterSort('installments', k, d)} className="py-2.5" defaultDir="desc" />
                        <SortableTh label="Savings" sortKey="allocatedSavings" sortState={masterSorts.installments || null} onSort={(k, d) => toggleMasterSort('installments', k, d)} className="py-2.5" defaultDir="desc" />
                        <SortableTh label="Paid Amount" sortKey="paidAmount" sortState={masterSorts.installments || null} onSort={(k, d) => toggleMasterSort('installments', k, d)} className="py-2.5" defaultDir="desc" />
                        <SortableTh label="Remaining Bal" sortKey="balanceAmount" sortState={masterSorts.installments || null} onSort={(k, d) => toggleMasterSort('installments', k, d)} className="py-2.5" defaultDir="desc" />
                        <SortableTh label="Status" sortKey="status" sortState={masterSorts.installments || null} onSort={(k, d) => toggleMasterSort('installments', k, d)} className="py-2.5" />
                        <SortableTh label="Remarks" sortKey="remarks" sortState={masterSorts.installments || null} onSort={(k, d) => toggleMasterSort('installments', k, d)} className="py-2.5" />
                        <th className="px-4 py-2.5 text-right">{canEdit ? 'Actions' : ''}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#dcebe0]">
                      {isInstLoading ? (
                        <GlassTableSkeleton rows={6} columns={12} density="compact" hasActionColumn={canEdit} />
                      ) : installments.length > 0 ? (
                        sortRowsByKey(installments, masterSorts.installments || null, {
                          installmentNumber: (i: any) => Number(i.installmentNumber || 0),
                          dueDate: (i: any) => i.dueDate || '',
                          paidDate: (i: any) => i.paidDate || '',
                          expectedAmount: (i: any) => Number(i.expectedAmount || 0),
                          allocatedPrincipal: (i: any) => Number(i.allocatedPrincipal || 0),
                          allocatedInterest: (i: any) => Number(i.allocatedInterest || 0),
                          allocatedSavings: (i: any) => Number(i.allocatedSavings || 0),
                          paidAmount: (i: any) => Number(i.paidAmount || 0),
                          balanceAmount: (i: any) => Number(i.balanceAmount || 0),
                          status: (i: any) => formatInstallmentStatusLabel(i.status, i.dueDate, isScheduleLastCrossed),
                          remarks: (i: any) => i.remarks || ''
                        }).map((ins: any) => {
                          const hasMulti = Boolean(ins.payments && ins.payments.length > 1);
                          // Default open: collapsedRows[ins._id] is undefined -> !collapsedRows[ins._id] is true
                          const isExpanded = !collapsedRows[ins._id];
                          const displayStatus = formatInstallmentStatusLabel(ins.status, ins.dueDate, isScheduleLastCrossed);

                          return (
                            <React.Fragment key={ins._id}>
                              <tr className={`transition ${hasMulti ? 'bg-amber-50/20 hover:bg-amber-50/40' : 'hover:bg-[#edf5ef]'}`}>
                                <td className="px-4 py-2.5 font-mono font-bold text-stone-900">
                                  <div className="flex items-center gap-1.5">
                                    {hasMulti && (
                                      <button
                                        type="button"
                                        onClick={() => setCollapsedRows(prev => ({ ...prev, [ins._id]: !prev[ins._id] }))}
                                        className="p-1 rounded-md bg-amber-100 hover:bg-amber-200 text-amber-950 transition cursor-pointer shadow-2xs"
                                        title={isExpanded ? "Collapse collection breakdown" : "Expand collection breakdown"}
                                      >
                                        {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                                      </button>
                                    )}
                                    <span>{getInstallmentUnits(scheduleLoan).shortCode}{ins.installmentNumber}</span>
                                  </div>
                                </td>
                                <td className="px-4 py-2.5">
                                  <InlineDateCell
                                    value={ins.dueDate}
                                    onSave={async (val) => {
                                      await updateInstMutation.mutateAsync({
                                        id: ins._id,
                                        data: { dueDate: val }
                                      });
                                    }}
                                  />
                                </td>
                                <td className="px-4 py-2.5">
                                  {hasMulti ? (
                                    <div className="flex flex-col gap-0.5">
                                      <div className="flex items-center gap-1">
                                        <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-black bg-amber-200 text-amber-950 border border-amber-300">
                                          {ins.payments.length} Collections
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() => setCollapsedRows(prev => ({ ...prev, [ins._id]: !prev[ins._id] }))}
                                          className="text-[10px] font-bold text-amber-800 hover:underline cursor-pointer"
                                        >
                                          {isExpanded ? 'Hide' : 'Show'}
                                        </button>
                                      </div>
                                      <span className="text-[10px] text-stone-500 font-medium">
                                        Latest: {formatCollectedDateTime(ins.paidDate, ins.paidCreatedAt)}
                                      </span>
                                    </div>
                                  ) : (
                                    <div className="flex items-center gap-1.5">
                                      <InlineDateCell
                                        value={ins.paidDate}
                                        onSave={async (val) => {
                                          await updateInstMutation.mutateAsync({
                                            id: ins._id,
                                            data: { paidDate: val }
                                          });
                                        }}
                                      />
                                      {formatClockTimeIst(ins.paidCreatedAt, ins.paidDate) && (
                                        <span className="text-[9px] font-mono font-bold text-stone-500">
                                          {formatClockTimeIst(ins.paidCreatedAt, ins.paidDate)}
                                        </span>
                                      )}
                                    </div>
                                  )}
                                </td>
                                <td className="px-4 py-2.5 font-mono font-black text-stone-900">
                                  <InlineTextCell
                                    value={ins.expectedAmount}
                                    type="number"
                                    prefix="₹"
                                    className="font-mono font-black text-stone-900"
                                    onSave={async (val) => {
                                      const exp = parseNonNegAmountOrThrow(val, 'Expected Amount');
                                      await updateInstMutation.mutateAsync({
                                        id: ins._id,
                                        data: {
                                          expectedAmount: exp,
                                          balanceAmount: Math.max(0, exp - (ins.paidAmount || 0))
                                        }
                                      });
                                    }}
                                  />
                                </td>
                                <td className="px-4 py-2.5 font-mono text-stone-600">
                                  <InlineTextCell
                                    value={ins.allocatedPrincipal || 0}
                                    type="number"
                                    prefix="₹"
                                    className="font-mono text-stone-600"
                                    onSave={async (val) => {
                                      const p = parseNonNegAmountOrThrow(val, 'Allocated Principal');
                                      await updateInstMutation.mutateAsync({
                                        id: ins._id,
                                        data: { allocatedPrincipal: p }
                                      });
                                    }}
                                  />
                                </td>
                                <td className="px-4 py-2.5 font-mono text-stone-600">
                                  <InlineTextCell
                                    value={ins.allocatedInterest || 0}
                                    type="number"
                                    prefix="₹"
                                    className="font-mono text-stone-600"
                                    onSave={async (val) => {
                                      const i = parseNonNegAmountOrThrow(val, 'Allocated Interest');
                                      await updateInstMutation.mutateAsync({
                                        id: ins._id,
                                        data: { allocatedInterest: i }
                                      });
                                    }}
                                  />
                                </td>
                                <td className="px-4 py-2.5 font-mono text-stone-600">
                                  <InlineTextCell
                                    value={ins.allocatedSavings || 0}
                                    type="number"
                                    prefix="₹"
                                    className="font-mono text-stone-600"
                                    onSave={async (val) => {
                                      const s = parseNonNegAmountOrThrow(val, 'Allocated Savings');
                                      await updateInstMutation.mutateAsync({
                                        id: ins._id,
                                        data: { allocatedSavings: s }
                                      });
                                    }}
                                  />
                                </td>
                                <td className="px-4 py-2.5 font-mono font-bold text-emerald-700">
                                  <InlineTextCell
                                    value={ins.paidAmount || 0}
                                    type="number"
                                    prefix="₹"
                                    className="font-mono font-bold text-emerald-700"
                                    onSave={async (val) => {
                                      const paid = parseNonNegAmountOrThrow(val, 'Paid Amount');
                                      const exp = ins.expectedAmount || 0;
                                      await updateInstMutation.mutateAsync({
                                        id: ins._id,
                                        data: {
                                          paidAmount: paid,
                                          balanceAmount: Math.max(0, exp - paid),
                                          status: paid >= exp && exp > 0 ? 'PAID' : (paid > 0 ? 'PARTIAL' : 'PENDING'),
                                          ...(paid === 0 ? { paidDate: '' } : {})
                                        }
                                      });
                                    }}
                                  />
                                </td>
                                <td className="px-4 py-2.5 font-mono font-bold text-rose-700">
                                  <InlineTextCell
                                    value={ins.balanceAmount || 0}
                                    type="number"
                                    prefix="₹"
                                    className="font-mono font-bold text-rose-700"
                                    onSave={async (val) => {
                                      const bal = parseNonNegAmountOrThrow(val, 'Remaining Balance');
                                      await updateInstMutation.mutateAsync({
                                        id: ins._id,
                                        data: { balanceAmount: bal }
                                      });
                                    }}
                                  />
                                </td>
                                <td className="px-4 py-2.5">
                                  <InlineSelectCell
                                    value={ins.status || 'PENDING'}
                                    displayLabel={displayStatus}
                                    options={[
                                      { label: 'PAID', value: 'PAID' },
                                      { label: 'PENDING', value: 'PENDING' },
                                      { label: 'OVERDUE', value: 'OVERDUE' },
                                      { label: 'PARTIAL', value: 'PARTIAL' }
                                    ]}
                                    badgeClassName={(v, label) => {
                                      const st = label || v;
                                      return st === 'PAID'
                                        ? 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300'
                                        : st === 'OVERDUE'
                                        ? 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-300'
                                        : st === 'UPCOMING'
                                        ? 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-200 text-sky-900 border border-sky-300 dark:bg-sky-900/70 dark:text-sky-200 dark:border-sky-500'
                                        : st === 'BAD_DEBT' || st === 'BAD DEBTS'
                                        ? 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-purple-100 text-purple-900 border border-purple-300'
                                        : st === 'DISCOUNT'
                                        ? 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-purple-100 text-purple-800 border border-purple-300'
                                        : st === 'WAIVED'
                                        ? 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-100 text-indigo-800 border border-indigo-200'
                                        : 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300';
                                    }}
                                    onSave={async (val) => {
                                      await updateInstMutation.mutateAsync({
                                        id: ins._id,
                                        data: val === 'PENDING'
                                          ? {
                                              status: 'PENDING',
                                              paidDate: '',
                                              paidAmount: 0,
                                              balanceAmount: ins.expectedAmount || 0
                                            }
                                          : { status: val }
                                      });
                                    }}
                                  />
                                </td>
                                <td className="px-4 py-2.5 min-w-[160px]">
                                  <InlineTextCell
                                    value={ins.remarks || ''}
                                    placeholder="Add note..."
                                    wrap={true}
                                    className="font-medium text-stone-500 italic"
                                    onSave={async (val) => {
                                      await updateInstMutation.mutateAsync({
                                        id: ins._id,
                                        data: { remarks: val }
                                      });
                                    }}
                                  />
                                </td>
                                <td className="px-4 py-2.5 text-right">
                                  {canEdit ? (
                                    <button
                                      onClick={() => handleOpenEditInst(ins)}
                                      className="inline-flex items-center gap-1 px-2 py-1 bg-amber-50 hover:bg-amber-100 text-amber-900 font-bold rounded-lg text-xs border border-amber-300 transition cursor-pointer"
                                      title={`Open ${getInstallmentUnits(scheduleLoan).lowerSingular} edit modal`}
                                    >
                                      <Edit3 className="w-3 h-3 text-amber-700" />
                                      <span>Edit</span>
                                    </button>
                                  ) : (
                                    <span className="text-stone-400 font-mono text-[11px]">Read-Only</span>
                                  )}
                                </td>
                              </tr>

                              {/* OPTION A: EXPANDABLE SUB-ROWS FOR MULTI-COLLECTION INSTALLMENTS (DEFAULT OPEN) */}
                              {hasMulti && isExpanded && ins.payments.map((p: any, pIdx: number) => (
                                <tr key={p._id || pIdx} className="bg-amber-50/40 hover:bg-amber-100/50 border-b border-amber-100 text-xs transition">
                                  {/* Sub-row label with indentation */}
                                  <td className="px-4 py-2 pl-9 font-mono font-bold text-[#164b29]">
                                    <span className="inline-flex items-center gap-1.5">
                                      <span className="text-amber-600 font-black text-sm">↳</span>
                                      <span className="px-1.5 py-0.5 rounded bg-amber-200/80 text-[10px] font-black text-amber-950">
                                        Part {pIdx + 1}
                                      </span>
                                    </span>
                                  </td>

                                  {/* Scheduled Due Date */}
                                  <td className="px-4 py-2 font-mono text-stone-400 text-[11px]">
                                    {formatMasterDisplayDate(ins.dueDate)}
                                  </td>

                                  {/* Collected Date: Live Editable Inline to Move Between Cashbook Days! */}
                                  <td className="px-4 py-2">
                                    <div className="flex items-center gap-1.5">
                                      <InlineDateCell
                                        value={p.paymentDate}
                                        onSave={async (newDate) => {
                                          await updatePaymentMutation.mutateAsync({
                                            id: p._id,
                                            data: { paymentDate: newDate }
                                          });
                                        }}
                                      />
                                      {formatClockTimeIst(p.createdAt, p.paymentDate) && (
                                        <span className="text-[9px] font-mono font-bold text-stone-500">
                                          {formatClockTimeIst(p.createdAt, p.paymentDate)}
                                        </span>
                                      )}
                                      <span className="text-[9px] font-black uppercase tracking-wider bg-stone-100 text-stone-700 px-1 py-0.5 rounded border border-stone-200">
                                        {p.paymentMethod || 'CASH'}
                                      </span>
                                    </div>
                                  </td>

                                  {/* Receipt Number */}
                                  <td className="px-4 py-2 font-mono font-bold text-[#164b29] text-[11px]">
                                    {p.receiptNumber}
                                  </td>

                                  {/* Principal portion */}
                                  <td className="px-4 py-2 font-mono text-stone-600 text-[11px]">
                                    ₹{p.principalPortion?.toLocaleString('en-IN') || 0}
                                  </td>

                                  {/* Interest portion */}
                                  <td className="px-4 py-2 font-mono text-stone-600 text-[11px]">
                                    ₹{p.interestPortion?.toLocaleString('en-IN') || 0}
                                  </td>

                                  {/* Savings portion */}
                                  <td className="px-4 py-2 font-mono text-stone-600 text-[11px]">
                                    ₹{p.savingsPortion?.toLocaleString('en-IN') || 0}
                                  </td>

                                  {/* Amount Collected in this Part */}
                                  <td className="px-4 py-2 font-mono font-black text-emerald-800 text-xs">
                                    ₹{p.amount?.toLocaleString('en-IN')}
                                  </td>

                                  {/* Sub-row has no separate remaining balance */}
                                  <td className="px-4 py-2 font-mono text-stone-400 text-[11px]">
                                    -
                                  </td>

                                  {/* Status badge */}
                                  <td className="px-4 py-2">
                                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300">
                                      COLLECTED
                                    </span>
                                  </td>

                                  {/* Remarks */}
                                  <td className="px-4 py-2 text-[11px] text-stone-600 italic min-w-[160px] whitespace-normal break-words" title={p.remarks}>
                                    {p.remarks || `Part ${pIdx + 1} collection`}
                                  </td>

                                  {/* Status / Sync pill */}
                                  <td className="px-4 py-2 text-right">
                                    <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                                      <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                                      <span>Cashbook Synced</span>
                                    </span>
                                  </td>
                                </tr>
                              ))}
                            </React.Fragment>
                          );
                        })
                      ) : (
                        <tr>
                          <td colSpan={12} className="py-12 text-center text-stone-400 font-medium">
                            No installments found for this loan.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              <div className="bg-[#ffffff] p-12 text-center text-xs text-stone-400 font-medium rounded-2xl border border-[#cde0d3]">
                Loading selected loan details...
              </div>
            )
          ) : (
            <div className="bg-[#ffffff] p-12 text-center text-stone-400 font-medium rounded-2xl border border-[#cde0d3] text-xs space-y-2">
              <CalendarDays className="w-8 h-8 text-stone-300 mx-auto" />
              <p className="font-bold text-stone-700 text-sm">Select a Loan Account Above</p>
              <p>Click on any customer chip or dropdown above to view and edit its entire repayment schedule.</p>
            </div>
          )}
        </div>
      )}

      {/* ============================================================== */}
      {/* TAB 1: CUSTOMERS MASTER */}
      {/* ============================================================== */}
      {activeTab === 'CUSTOMERS' && (
        <div className="space-y-4">
          {/* Controls Bar */}
          <div className="bg-[#ffffff] p-3 rounded-2xl border border-[#cde0d3] shadow-xs flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2 flex-1">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-stone-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={custSearch}
                  onChange={(e) => { setCustSearch(e.target.value); setCustPage(1); }}
                  placeholder="Search by customer name, phone, customer ID..."
                  className="w-full pl-9 pr-3 py-2 bg-white border border-[#cde0d3] rounded-xl text-xs font-medium text-stone-800 focus:outline-none focus:border-emerald-600 shadow-xs"
                />
              </div>
              <div className="relative sm:w-48">
                <MapPin className="w-4 h-4 text-stone-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={custArea}
                  onChange={(e) => { setCustArea(e.target.value); setCustPage(1); }}
                  placeholder="Filter area..."
                  className="w-full pl-9 pr-3 py-2 bg-white border border-[#cde0d3] rounded-xl text-xs font-medium text-stone-800 focus:outline-none focus:border-emerald-600 shadow-xs"
                />
              </div>
              <select
                value={custLimit}
                onChange={(e) => { setCustLimit(Number(e.target.value)); setCustPage(1); }}
                className="px-2.5 py-2 bg-white border border-[#cde0d3] rounded-xl text-xs font-bold text-stone-800"
              >
                <option value={25}>25 / page</option>
                <option value={50}>50 / page</option>
                <option value={100}>100 / page</option>
                <option value={200}>200 / page</option>
              </select>
            </div>

            <div className="text-xs text-stone-500 font-bold self-end sm:self-center">
              Page {custPagination.page} of {custPagination.pages || 1} • Total {custPagination.total} Customers
            </div>
          </div>

          {/* Table */}
          <div className="bg-[#ffffff] rounded-2xl border border-[#cde0d3] shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#edf5ef] text-[#164b29] font-bold uppercase tracking-wider border-b border-[#cde0d3]">
                  <tr>
                    <SortableTh label="Customer ID" sortKey="customerId" sortState={masterSorts.customers || null} onSort={(k, d) => toggleMasterSort('customers', k, d)} />
                    <SortableTh label="Customer Name" sortKey="name" sortState={masterSorts.customers || null} onSort={(k, d) => toggleMasterSort('customers', k, d)} />
                    <SortableTh label="Contact Number" sortKey="phone" sortState={masterSorts.customers || null} onSort={(k, d) => toggleMasterSort('customers', k, d)} />
                    <SortableTh label="Nominee Phone" sortKey="nomineePhone" sortState={masterSorts.customers || null} onSort={(k, d) => toggleMasterSort('customers', k, d)} />
                    <SortableTh label="Operational Area" sortKey="area" sortState={masterSorts.customers || null} onSort={(k, d) => toggleMasterSort('customers', k, d)} />
                    <SortableTh label="Active Group" sortKey="group" sortState={masterSorts.customers || null} onSort={(k, d) => toggleMasterSort('customers', k, d)} />
                    <SortableTh label="Loan Cycles" sortKey="cycles" sortState={masterSorts.customers || null} onSort={(k, d) => toggleMasterSort('customers', k, d)} defaultDir="desc" />
                    <SortableTh label="Status" sortKey="status" sortState={masterSorts.customers || null} onSort={(k, d) => toggleMasterSort('customers', k, d)} />
                    <th className="px-4 py-3 text-right">{(canEdit || canDelete) ? 'Actions' : ''}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#dcebe0]">
                  {isCustLoading ? (
                    <GlassTableSkeleton rows={6} columns={9} hasActionColumn={canEdit || canDelete} />
                  ) : customers.length > 0 ? (
                    sortRowsByKey(customers, masterSorts.customers || null, {
                      customerId: (c: any) => c.customerId || '',
                      name: (c: any) => c.name || '',
                      phone: (c: any) => c.phone || '',
                      nomineePhone: (c: any) => c.nomineePhone || '',
                      area: (c: any) => c.area || '',
                      group: (c: any) => c.activeGroupId?.name || '',
                      cycles: (c: any) => Number(c.loans?.length || 0),
                      status: (c: any) => c.status || 'ACTIVE'
                    }).map((c: any) => (
                      <tr key={c._id} className="hover:bg-[#f2f8f4] transition">
                        <td className="px-4 py-3 font-mono font-bold text-stone-900" title={c.customerId}>{formatShortCustomerId(c.customerId)}</td>
                        <td className="px-4 py-3 font-bold text-stone-900">
                          <InlineTextCell
                            value={c.name}
                            className="font-bold text-stone-900"
                            onSave={async (val) => {
                              const clean = requireNonEmptyInlineOrThrow(val, 'Customer Name');
                              await updateCustMutation.mutateAsync({
                                id: c._id,
                                data: { name: clean }
                              });
                            }}
                          />
                        </td>
                        <td className="px-4 py-3 font-mono text-stone-700">
                          <InlineTextCell
                            value={c.phone || ''}
                            placeholder="Set phone..."
                            className="font-mono text-stone-700"
                            onSave={async (val) => {
                              const err = validateOptionalPhone10(val, 'Customer Phone', c.phone || '');
                              if (err) {
                                uiAlert(err);
                                throw new Error(err);
                              }
                              await updateCustMutation.mutateAsync({
                                id: c._id,
                                data: { phone: val }
                              });
                            }}
                          />
                        </td>
                        <td className="px-4 py-3 font-mono text-stone-500">
                          <InlineTextCell
                            value={c.nomineePhone || ''}
                            placeholder="Set phone..."
                            className="font-mono text-stone-500"
                            onSave={async (val) => {
                              const err = validateOptionalPhone10(val, 'Nominee Phone', c.nomineePhone || '');
                              if (err) {
                                uiAlert(err);
                                throw new Error(err);
                              }
                              await updateCustMutation.mutateAsync({
                                id: c._id,
                                data: { nomineePhone: val }
                              });
                            }}
                          />
                        </td>
                        <td className="px-4 py-3 font-medium text-stone-700">
                          <InlineTextCell
                            value={c.area || ''}
                            placeholder="Set area..."
                            className="font-medium text-stone-700"
                            onSave={async (val) => {
                              await updateCustMutation.mutateAsync({
                                id: c._id,
                                data: { area: val }
                              });
                            }}
                          />
                        </td>
                        <td className="px-4 py-3">
                          {c.activeGroupId ? (
                            <div>
                              <span className="font-bold text-stone-900 block">{c.activeGroupId.name}</span>
                              <span className="text-[10px] text-amber-800 font-bold uppercase">{c.activeGroupId.collectionDay}</span>
                            </div>
                          ) : (
                            <span className="text-stone-400 italic text-[11px]">Unassigned</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap items-center gap-1">
                            {c.loans?.length > 0 ? (
                              c.loans.map((ln: any, idx: number) => (
                                <button
                                  key={idx}
                                  onClick={() => {
                                    setSelectedLoanId(ln._id);
                                    handleTabChange('INSTALLMENTS');
                                  }}
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-bold cursor-pointer transition hover:opacity-80 ${
                                    ln.status === 'ACTIVE' || ln.status === 'OVERDUE' || ln.status === 'LIVE_OD' || ln.status === 'CLOSED_OD'
                                      ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                                      : 'bg-stone-100 text-stone-600 border border-stone-200'
                                  }`}
                                  title={`${ln.loanNumber} (Cycle ${ln.cycle || idx + 1}) - ₹${(ln.principal || 0).toLocaleString('en-IN')} (${formatLoanStatusLabel(ln.status)}) - Click to open schedule`}
                                >
                                  C{ln.cycle || idx + 1}: ₹{((ln.principal || 0) / 1000)}k
                                </button>
                              ))
                            ) : (
                              <span className="text-stone-400 italic text-[10px]">No loans</span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <InlineSelectCell
                            value={c.status || 'ACTIVE'}
                            options={[
                              { label: 'ACTIVE', value: 'ACTIVE' },
                              { label: 'INACTIVE', value: 'INACTIVE' },
                              { label: 'BLOCKED', value: 'BLOCKED' }
                            ]}
                            badgeClassName={(v) =>
                              v === 'ACTIVE'
                                ? 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300'
                                : 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-stone-100 text-stone-600 border border-stone-200'
                            }
                            onSave={async (val) => {
                              await updateCustMutation.mutateAsync({
                                id: c._id,
                                data: { status: val }
                              });
                            }}
                          />
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            {canEdit ? (
                              <button
                                onClick={() => handleOpenEditCust(c)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-900 font-bold rounded-lg text-xs border border-amber-300 transition cursor-pointer"
                              >
                                <Edit3 className="w-3 h-3 text-amber-700" />
                                <span>Edit</span>
                              </button>
                            ) : (
                              <span className="text-stone-400 font-mono text-[11px]">Read-Only</span>
                            )}
                            {canDelete && getPageCapabilities(user, 'master-data', extractBranchId(c.branchId) || selectedBranchId).canDelete && (
                              <button
                                type="button"
                                onClick={() => handleDeleteMasterCustomer(c)}
                                disabled={deleteMasterCustomerMutation.isPending}
                                className="inline-flex items-center gap-1 p-1.5 rounded-lg text-stone-400 hover:text-rose-700 hover:bg-rose-50 border border-transparent hover:border-rose-200 transition cursor-pointer disabled:opacity-50 text-[11px] font-bold"
                                title="Permanently delete customer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                {deleteMasterCustomerMutation.isPending && <span>Deleting...</span>}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={9} className="py-12 text-center text-stone-400 font-medium">
                        No customers found matching filter.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination Controls */}
            <div className="px-4 py-3 bg-[#f2f8f4] border-t border-[#cde0d3] flex items-center justify-between text-xs">
              <span className="text-stone-600 font-medium">
                Showing {customers.length} of {custPagination.total} customers
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => setCustPage(p => Math.max(1, p - 1))}
                  disabled={custPage <= 1}
                  className="px-3 py-1 bg-white border border-[#cde0d3] rounded-lg font-bold text-stone-700 disabled:opacity-40"
                >
                  Prev
                </button>
                <span className="px-2 font-bold text-stone-900">
                  {custPage} / {custPagination.pages || 1}
                </span>
                <button
                  onClick={() => setCustPage(p => Math.min(custPagination.pages || 1, p + 1))}
                  disabled={custPage >= (custPagination.pages || 1)}
                  className="px-3 py-1 bg-white border border-[#cde0d3] rounded-lg font-bold text-stone-700 disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ============================================================== */}
      {/* TAB 2: LOANS MASTER */}
      {/* ============================================================== */}
      {activeTab === 'LOANS' && (
        <div className="space-y-4">
          {/* Controls Bar */}
          <div className="bg-[#ffffff] p-3 rounded-2xl border border-[#cde0d3] shadow-xs flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 flex-1">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-stone-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={loanSearch}
                  onChange={(e) => { setLoanSearch(e.target.value); setLoanPage(1); }}
                  placeholder="Search loan #, customer name, phone, area..."
                  className="w-full pl-9 pr-3 py-2 bg-white border border-[#cde0d3] rounded-xl text-xs font-medium text-stone-800 focus:outline-none focus:border-emerald-600 shadow-xs"
                />
              </div>

              <select
                value={loanRouteDay}
                onChange={(e) => { setLoanRouteDay(e.target.value); setLoanPage(1); }}
                className="px-3 py-2 bg-white border border-[#cde0d3] rounded-xl text-xs font-bold text-stone-800 focus:outline-none focus:border-emerald-600"
              >
                <option value="ALL">All Route Days</option>
                <option value="MONDAY">MONDAY Route</option>
                <option value="TUESDAY">TUESDAY Route</option>
                <option value="WEDNESDAY">WEDNESDAY Route</option>
                <option value="THURSDAY">THURSDAY Route</option>
                <option value="FRIDAY">FRIDAY Route</option>
                <option value="SATURDAY">SATURDAY Route</option>
                <option value="MONTHLY">MONTHLY Route</option>
              </select>

              <select
                value={loanStatus}
                onChange={(e) => { setLoanStatus(e.target.value); setLoanPage(1); }}
                className="px-3 py-2 bg-white border border-[#cde0d3] rounded-xl text-xs font-bold text-stone-800 focus:outline-none focus:border-emerald-600"
              >
                <option value="ALL">All Statuses</option>
                <option value="ACTIVE">ACTIVE</option>
                <option value="LIVE_OD">PENDING</option>
                <option value="CLOSED_OD">OVERDUE</option>
                <option value="BAD_DEBT">BAD DEBTS</option>
                <option value="CLOSED">CLOSED</option>
                <option value="SETTLED">SETTLED</option>
              </select>

              <select
                value={loanLimit}
                onChange={(e) => { setLoanLimit(Number(e.target.value)); setLoanPage(1); }}
                className="px-2.5 py-2 bg-white border border-[#cde0d3] rounded-xl text-xs font-bold text-stone-800"
              >
                <option value={25}>25 / page</option>
                <option value={50}>50 / page</option>
                <option value={100}>100 / page</option>
                <option value={200}>200 / page</option>
              </select>
            </div>

            <div className="text-xs text-stone-500 font-bold self-end md:self-center">
              Page {loanPagination.page} of {loanPagination.pages || 1} • Total {loanPagination.total} Loans
            </div>
          </div>

          {/* Table */}
          <div className="bg-[#ffffff] rounded-2xl border border-[#cde0d3] shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#edf5ef] text-[#164b29] font-bold uppercase tracking-wider border-b border-[#cde0d3]">
                  <tr>
                    <SortableTh label="Loan Account" sortKey="loanNumber" sortState={masterSorts.loans || null} onSort={(k, d) => toggleMasterSort('loans', k, d)} />
                    <SortableTh label="Customer / Member" sortKey="customerName" sortState={masterSorts.loans || null} onSort={(k, d) => toggleMasterSort('loans', k, d)} />
                    <SortableTh label="Group & Route" sortKey="groupRoute" sortState={masterSorts.loans || null} onSort={(k, d) => toggleMasterSort('loans', k, d)} />
                    <SortableTh label="Principal Amount" sortKey="principal" sortState={masterSorts.loans || null} onSort={(k, d) => toggleMasterSort('loans', k, d)} defaultDir="desc" />
                    <SortableTh label="Contractual Due" sortKey="totalPayable" sortState={masterSorts.loans || null} onSort={(k, d) => toggleMasterSort('loans', k, d)} defaultDir="desc" />
                    <SortableTh label="Paid Amount" sortKey="totalPaid" sortState={masterSorts.loans || null} onSort={(k, d) => toggleMasterSort('loans', k, d)} defaultDir="desc" />
                    <SortableTh label="Outstanding Balance" sortKey="outstandingTotal" sortState={masterSorts.loans || null} onSort={(k, d) => toggleMasterSort('loans', k, d)} defaultDir="desc" />
                    <SortableTh label="Status" sortKey="status" sortState={masterSorts.loans || null} onSort={(k, d) => toggleMasterSort('loans', k, d)} />
                    <th className="px-4 py-3 text-right">{(canEdit || canDelete) ? 'Actions' : ''}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#dcebe0]">
                  {isLoansLoading ? (
                    <GlassTableSkeleton rows={6} columns={9} hasActionColumn={canEdit || canDelete} />
                  ) : loans.length > 0 ? (
                    sortRowsByKey(loans, masterSorts.loans || null, {
                      loanNumber: (l: any) => l.loanNumber || '',
                      customerName: (l: any) => l.customerName || l.customerId?.name || '',
                      groupRoute: (l: any) => `${l.groupId?.name || ''} ${l.collectionDay || ''}`,
                      principal: (l: any) => Number(l.principal || 0),
                      totalPayable: (l: any) => Number(l.totalPayable || 0),
                      totalPaid: (l: any) => Number(l.totalPaid || 0),
                      outstandingTotal: (l: any) => Number(l.outstandingTotal || 0),
                      status: (l: any) => formatLoanStatusLabel(l.status || '')
                    }).map((l: any) => (
                      <tr key={l._id} className="hover:bg-[#f2f8f4] transition">
                        <td className="px-4 py-3 font-mono font-bold text-stone-900">
                          <div>
                            <span title={l.loanNumber}>{formatShortLoanNumber(l.loanNumber)}</span>
                            <span className="block text-[10px] text-amber-800 font-semibold">Cycle {l.cycle || 1}</span>
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <span className="font-bold text-stone-900 block">{l.customerName || l.customerId?.name}</span>
                          <span className="font-mono text-stone-500 text-[11px]">{l.customerPhone || l.customerId?.phone}</span>
                        </td>
                        <td className="px-4 py-3">
                          <span className="font-bold text-stone-900 block">{l.groupId?.name || 'Group'}</span>
                          <InlineSelectCell
                            value={l.collectionDay}
                            options={[
                              { label: 'MONDAY', value: 'MONDAY' },
                              { label: 'TUESDAY', value: 'TUESDAY' },
                              { label: 'WEDNESDAY', value: 'WEDNESDAY' },
                              { label: 'THURSDAY', value: 'THURSDAY' },
                              { label: 'FRIDAY', value: 'FRIDAY' },
                              { label: 'SATURDAY', value: 'SATURDAY' },
                              { label: 'SUNDAY', value: 'SUNDAY' },
                              { label: 'MONTHLY', value: 'MONTHLY' }
                            ]}
                            badgeClassName={() => 'text-[10px] font-bold text-amber-900 uppercase'}
                            onSave={async (val) => {
                              await updateLoanMutation.mutateAsync({
                                id: l._id,
                                data: { collectionDay: val }
                              });
                            }}
                          />
                        </td>
                        <td className="px-4 py-3 font-mono font-bold text-stone-900">
                          ₹{Number(l.principal || 0).toLocaleString('en-IN')}
                        </td>
                        <td className="px-4 py-3 font-mono text-stone-700">
                          ₹{Number(l.totalPayable || 0).toLocaleString('en-IN')}
                        </td>
                        <td className="px-4 py-3 font-mono font-bold text-emerald-700">₹{l.totalPaid?.toLocaleString('en-IN')}</td>
                        <td className="px-4 py-3 font-mono font-black text-rose-800">₹{l.outstandingTotal?.toLocaleString('en-IN')}</td>
                        <td className="px-4 py-3">
                          <InlineSelectCell
                            value={l.status || 'ACTIVE'}
                            options={[
                              { label: 'ACTIVE', value: 'ACTIVE' },
                              { label: 'PENDING', value: 'LIVE_OD' },
                              { label: 'OVERDUE', value: 'CLOSED_OD' },
                              { label: 'BAD DEBTS', value: 'BAD_DEBT' },
                              { label: 'CLOSED', value: 'CLOSED' },
                              { label: 'SETTLED', value: 'SETTLED' }
                            ]}
                            badgeClassName={(v) =>
                              v === 'ACTIVE'
                                ? 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300'
                                : v === 'CLOSED_OD'
                                ? 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-300'
                                : v === 'LIVE_OD'
                                ? 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300'
                                : v === 'BAD_DEBT'
                                ? 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-purple-100 text-purple-900 border border-purple-300'
                                : 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-stone-100 text-stone-600 border border-stone-300'
                            }
                            onSave={async (val) => {
                              await updateLoanMutation.mutateAsync({
                                id: l._id,
                                data: { status: val }
                              });
                            }}
                          />
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              onClick={() => {
                                setSelectedLoanId(l._id);
                                handleTabChange('INSTALLMENTS');
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-[#edf5ef] hover:bg-[#dcebe0] text-[#164b29] font-bold rounded-lg text-xs border border-[#cde0d3] transition cursor-pointer"
                              title={`Inspect ${getInstallmentUnits(l).lowerPlural} schedule`}
                            >
                              <CalendarDays className="w-3 h-3 text-amber-700" />
                              <span>Schedule</span>
                            </button>

                            {canEdit ? (
                              <button
                                onClick={() => handleOpenEditLoan(l)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-900 font-bold rounded-lg text-xs border border-amber-300 transition cursor-pointer"
                                title="Edit all fields of loan"
                              >
                                <Edit3 className="w-3 h-3 text-amber-700" />
                                <span>Edit</span>
                              </button>
                            ) : (
                              <span className="text-stone-400 font-mono text-[11px]">Read-Only</span>
                            )}

                            {canDelete && getPageCapabilities(user, 'master-data', extractBranchId(l.branchId) || selectedBranchId).canDelete && (
                              <button
                                type="button"
                                onClick={() => handleDeleteMasterLoan(l)}
                                disabled={deleteMasterLoanMutation.isPending}
                                className="inline-flex items-center gap-1 p-1.5 rounded-lg text-stone-400 hover:text-rose-700 hover:bg-rose-50 border border-transparent hover:border-rose-200 transition cursor-pointer disabled:opacity-50 text-[11px] font-bold"
                                title="Permanently delete loan"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                {deleteMasterLoanMutation.isPending && <span>Deleting...</span>}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={9} className="py-12 text-center text-stone-400 font-medium">
                        No loans found matching filter.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination Controls */}
            <div className="px-4 py-3 bg-[#f2f8f4] border-t border-[#cde0d3] flex items-center justify-between text-xs">
              <span className="text-stone-600 font-medium">
                Showing {loans.length} of {loanPagination.total} loans
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => setLoanPage(p => Math.max(1, p - 1))}
                  disabled={loanPage <= 1}
                  className="px-3 py-1 bg-white border border-[#cde0d3] rounded-lg font-bold text-stone-700 disabled:opacity-40"
                >
                  Prev
                </button>
                <span className="px-2 font-bold text-stone-900">
                  {loanPage} / {loanPagination.pages || 1}
                </span>
                <button
                  onClick={() => setLoanPage(p => Math.min(loanPagination.pages || 1, p + 1))}
                  disabled={loanPage >= (loanPagination.pages || 1)}
                  className="px-3 py-1 bg-white border border-[#cde0d3] rounded-lg font-bold text-stone-700 disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ============================================================== */}
      {/* TAB 5: PAYMENTS & RECEIPTS MASTER */}
      {/* ============================================================== */}
      {activeTab === 'PAYMENTS' && (
        <div className="space-y-4">
          {/* Controls Bar */}
          <div className="bg-[#ffffff] p-3 rounded-2xl border border-[#cde0d3] shadow-xs flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 flex-1 flex-wrap">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-4 h-4 text-stone-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={paySearch}
                  onChange={(e) => {
                    setPaySearch(e.target.value);
                    setPayPage(1);
                  }}
                  placeholder="Search receipt #, customer name, phone, loan #, or group..."
                  className="w-full pl-9 pr-3 py-2 bg-white border border-[#cde0d3] rounded-xl text-xs font-medium text-stone-800 focus:outline-none focus:border-emerald-600 shadow-xs"
                />
              </div>

              <select
                value={payMethod}
                onChange={(e) => {
                  setPayMethod(e.target.value);
                  setPayPage(1);
                }}
                className="px-3 py-2 bg-white border border-[#cde0d3] rounded-xl text-xs font-bold text-stone-800 focus:outline-none focus:border-emerald-600"
              >
                <option value="ALL">All Payment Modes</option>
                <option value="CASH">CASH Receipts</option>
                <option value="BANK_TRANSFER">Bank Transfer</option>
              </select>

              <select
                value={payStatus}
                onChange={(e) => {
                  setPayStatus(e.target.value);
                  setPayPage(1);
                }}
                className="px-3 py-2 bg-white border border-[#cde0d3] rounded-xl text-xs font-bold text-stone-800 focus:outline-none focus:border-emerald-600"
              >
                <option value="ALL">All Status</option>
                <option value="COMPLETED">Recorded Receipts</option>
                <option value="REVERSED">Reversed / Voided</option>
              </select>

              {/* Date Filter */}
              <div className="flex items-center gap-1.5 flex-wrap">
                <DateInputWithArrows
                  value={payStartDate}
                  onChange={(nextDate) => { setPayStartDate(nextDate); setPayPage(1); }}
                  title="Start Date"
                />
                <span className="text-stone-400 text-xs">to</span>
                <DateInputWithArrows
                  value={payEndDate}
                  onChange={(nextDate) => { setPayEndDate(nextDate); setPayPage(1); }}
                  title="End Date"
                />
                {(payStartDate || payEndDate) && (
                  <button
                    onClick={() => { setPayStartDate(''); setPayEndDate(''); setPayPage(1); }}
                    className="p-0.5 text-stone-400 hover:text-stone-700 cursor-pointer"
                    title="Clear date filter"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>

              {/* Page Limit */}
              <select
                value={payLimit}
                onChange={(e) => { setPayLimit(Number(e.target.value)); setPayPage(1); }}
                className="px-2.5 py-1.5 bg-white border border-[#cde0d3] rounded-xl text-xs font-bold text-stone-800"
              >
                <option value={25}>25 / page</option>
                <option value={50}>50 / page</option>
                <option value={100}>100 / page</option>
                <option value={250}>250 / page</option>
              </select>
            </div>

            <div className="text-xs text-stone-500 font-bold self-end md:self-center shrink-0">
              Showing {paymentsList.length} of {payPagination.total} Receipts
            </div>
          </div>

          {/* Table */}
          <div className="bg-[#ffffff] rounded-2xl border border-[#cde0d3] shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#edf5ef] text-[#164b29] font-bold uppercase tracking-wider border-b border-[#cde0d3]">
                  <tr>
                    <SortableTh label="Receipt #" sortKey="receiptNumber" sortState={masterSorts.payments || null} onSort={(k, d) => toggleMasterSort('payments', k, d)} className="whitespace-nowrap shrink-0 min-w-[170px]" />
                    <SortableTh label="Payment Date" sortKey="paymentDate" sortState={masterSorts.payments || null} onSort={(k, d) => toggleMasterSort('payments', k, d)} className="whitespace-nowrap" defaultDir="desc" />
                    <SortableTh label="Customer / Contact" sortKey="customerName" sortState={masterSorts.payments || null} onSort={(k, d) => toggleMasterSort('payments', k, d)} className="min-w-[150px]" />
                    <SortableTh label="Group & Route" sortKey="groupRoute" sortState={masterSorts.payments || null} onSort={(k, d) => toggleMasterSort('payments', k, d)} className="min-w-[140px]" />
                    <SortableTh label="Loan Account" sortKey="loanNumber" sortState={masterSorts.payments || null} onSort={(k, d) => toggleMasterSort('payments', k, d)} className="whitespace-nowrap" />
                    <SortableTh label="Mode" sortKey="paymentMethod" sortState={masterSorts.payments || null} onSort={(k, d) => toggleMasterSort('payments', k, d)} className="whitespace-nowrap" />
                    <SortableTh label="Amount (₹)" sortKey="amount" sortState={masterSorts.payments || null} onSort={(k, d) => toggleMasterSort('payments', k, d)} align="right" className="whitespace-nowrap shrink-0 min-w-[90px]" defaultDir="desc" />
                    <SortableTh label="Collector" sortKey="collector" sortState={masterSorts.payments || null} onSort={(k, d) => toggleMasterSort('payments', k, d)} className="min-w-[120px]" />
                    <SortableTh label="Remarks / Purpose" sortKey="remarks" sortState={masterSorts.payments || null} onSort={(k, d) => toggleMasterSort('payments', k, d)} className="min-w-[200px]" />
                    <SortableTh label="Status" sortKey="status" sortState={masterSorts.payments || null} onSort={(k, d) => toggleMasterSort('payments', k, d)} className="whitespace-nowrap" />
                    <th className="px-4 py-3 text-right whitespace-nowrap">{canDelete ? 'Delete' : ''}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#dcebe0]">
                  {isPayLoading ? (
                    <GlassTableSkeleton rows={6} columns={11} hasActionColumn={canDelete} />
                  ) : paymentsList.length > 0 ? (
                    sortRowsByKey(paymentsList, masterSorts.payments || null, {
                      receiptNumber: (p: any) => p.receiptNumber || '',
                      paymentDate: (p: any) => p.paymentDate || '',
                      customerName: (p: any) => p.customerId?.name || p.customerName || '',
                      groupRoute: (p: any) => p.groupId?.name || '',
                      loanNumber: (p: any) => p.loanId?.loanNumber || '',
                      paymentMethod: (p: any) => p.paymentMethod || 'CASH',
                      amount: (p: any) => Number(p.amount || 0),
                      collector: (p: any) => p.collectorId?.name || p.collectorName || 'Branch Manager',
                      remarks: (p: any) => p.remarks || p.referenceNo || '',
                      status: (p: any) => (p.isReversed ? 'REVERSED' : 'RECORDED')
                    }).map((p: any) => (
                      <tr key={p._id} className="hover:bg-[#f2f8f4] transition">
                        <td className="px-4 py-3 font-mono font-bold text-stone-900 whitespace-nowrap shrink-0 min-w-[170px]">
                          <InlineTextCell
                            value={p.receiptNumber}
                            nowrap={true}
                            className="font-mono font-bold text-[#164b29] whitespace-nowrap shrink-0"
                            onSave={async (val) => {
                              const clean = requireNonEmptyInlineOrThrow(val, 'Receipt Number');
                              await updateMasterPaymentMutation.mutateAsync({
                                id: p._id,
                                data: { receiptNumber: clean.toUpperCase() }
                              });
                            }}
                          />
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <InlineDateCell
                              value={p.paymentDate}
                              onSave={async (val) => {
                                await updateMasterPaymentMutation.mutateAsync({
                                  id: p._id,
                                  data: { paymentDate: val }
                                });
                              }}
                            />
                            {formatClockTimeIst(p.createdAt, p.paymentDate) && (
                              <span className="text-[10px] font-mono font-bold text-stone-500">
                                {formatClockTimeIst(p.createdAt, p.paymentDate)}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 min-w-[150px]">
                          <div className="font-bold text-stone-900 whitespace-normal break-words leading-tight">{p.customerId?.name || p.customerName || 'Unknown Customer'}</div>
                          <div className="text-[10px] text-stone-500 font-mono whitespace-normal break-words mt-0.5">
                            {p.customerId?.phone || p.customerPhone || '-'}
                            {p.customerId?.customerId ? ` • ${formatShortCustomerId(p.customerId.customerId)}` : ''}
                          </div>
                        </td>
                        <td className="px-4 py-3 min-w-[140px]">
                          <div className="font-semibold text-stone-800 whitespace-normal break-words leading-tight">{p.groupId?.name || '-'}</div>
                          <span className="text-[10px] font-bold text-stone-500 uppercase tracking-tight block mt-0.5">
                            {p.groupId?.collectionDay || p.collectionDay || '-'}
                          </span>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span title={p.loanId?.loanNumber || undefined} className="font-mono font-semibold text-stone-800">{formatShortLoanNumber(p.loanId?.loanNumber) || '-'}</span>
                          {p.loanId?.principal ? (
                            <p className="text-[10px] text-stone-500">₹{p.loanId.principal.toLocaleString('en-IN')}</p>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <InlineSelectCell
                            value={p.paymentMethod || 'CASH'}
                            options={[
                              { label: 'CASH', value: 'CASH' },
                              { label: 'BANK_TRANSFER', value: 'BANK_TRANSFER' }
                            ]}
                            badgeClassName={(val) => {
                              if (val === 'CASH') return 'px-2 py-0.5 rounded-lg text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300';
                              if (val === 'UPI') return 'px-2 py-0.5 rounded-lg text-[10px] font-bold bg-blue-100 text-blue-800 border border-blue-300';
                              if (val === 'BANK_TRANSFER') return 'px-2 py-0.5 rounded-lg text-[10px] font-bold bg-purple-100 text-purple-800 border border-purple-300';
                              return 'px-2 py-0.5 rounded-lg text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-300';
                            }}
                            onSave={async (val) => {
                              if (val === 'BANK_TRANSFER') {
                                const pBranchId = String(p.branchId?._id || p.branchId || '');
                                const pBranch = (branches || []).find((b: any) => String(b._id) === pBranchId);
                                const caList: any[] = Array.isArray(pBranch?.currentAccounts) ? pBranch.currentAccounts : [];
                                if (caList.length >= 2) {
                                  setPendingCaSwitch({
                                    payment: p,
                                    accounts: caList,
                                    selectedCaId: String(p.currentAccountId || caList[0]._id || '')
                                  });
                                  return;
                                }
                                if (caList.length === 1) {
                                  await updateMasterPaymentMutation.mutateAsync({
                                    id: p._id,
                                    data: { paymentMethod: val, currentAccountId: caList[0]._id }
                                  });
                                  return;
                                }
                              }
                              await updateMasterPaymentMutation.mutateAsync({
                                id: p._id,
                                data: { paymentMethod: val }
                              });
                            }}
                          />
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-black text-stone-900 whitespace-nowrap shrink-0 min-w-[90px]">
                          <InlineTextCell
                            value={p.amount}
                            type="number"
                            prefix="₹"
                            className="font-mono font-black text-stone-900 whitespace-nowrap justify-end"
                            onSave={async (val) => {
                              const amt = parsePositiveAmountOrThrow(val, 'Payment Amount');
                              await updateMasterPaymentMutation.mutateAsync({
                                id: p._id,
                                data: { amount: amt }
                              });
                            }}
                          />
                        </td>
                        <td className="px-4 py-3 min-w-[120px]">
                          <span className="text-stone-700 font-medium whitespace-normal break-words leading-snug">
                            {p.collectorId?.name || p.collectorName || 'Branch Manager'}
                          </span>
                        </td>
                        <td className="px-4 py-3 min-w-[200px]">
                          <InlineTextCell
                            value={p.remarks || p.referenceNo || ''}
                            placeholder="Add remarks..."
                            wrap={true}
                            className="text-stone-600 leading-relaxed font-normal whitespace-normal break-words"
                            title={p.remarks || p.referenceNo || 'Add remarks...'}
                            onSave={async (val) => {
                              await updateMasterPaymentMutation.mutateAsync({
                                id: p._id,
                                data: { remarks: val }
                              });
                            }}
                          />
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          {p.isReversed ? (
                            <span className="px-2 py-0.5 rounded-lg text-[10px] font-black bg-rose-100 text-rose-800 border border-rose-300">
                              REVERSED
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded-lg text-[10px] font-black bg-emerald-100 text-emerald-800 border border-emerald-300">
                              RECORDED
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          {canDelete && getPageCapabilities(user, 'master-data', extractBranchId(p.branchId) || selectedBranchId).canDelete && (
                            <button
                              type="button"
                              onClick={async () => {
                                const ok = await uiConfirm({
                                  title: 'Delete Payment Receipt',
                                  subtitle: `${p.receiptNumber || 'Receipt'} • ₹${(p.amount || 0).toLocaleString('en-IN')}`,
                                  message: `Are you sure you want to permanently delete payment receipt ${p.receiptNumber} of ₹${(p.amount || 0).toLocaleString('en-IN')}?`,
                                  details: "This will automatically revert the loan installment's paid amount and remove it from the daily cashbook ledger.",
                                  tone: 'danger',
                                  confirmLabel: 'Yes, Delete Receipt'
                                });
                                if (ok) {
                                  deleteMasterPaymentMutation.mutate(p._id);
                                }
                              }}
                              disabled={deleteMasterPaymentMutation.isPending}
                              title="Delete receipt and revert installment"
                              className="inline-flex items-center gap-1 p-1.5 rounded-lg text-stone-400 hover:text-rose-700 hover:bg-rose-50 border border-transparent hover:border-rose-200 transition cursor-pointer disabled:opacity-50 text-[11px] font-bold"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              {deleteMasterPaymentMutation.isPending && <span>Deleting...</span>}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={11} className="py-12 text-center text-stone-400 font-medium">
                        No payment receipts found matching filter.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination Controls */}
            <div className="px-4 py-3 bg-[#f2f8f4] border-t border-[#cde0d3] flex items-center justify-between text-xs">
              <span className="text-stone-600 font-medium">
                Showing {paymentsList.length} of {payPagination.total} receipts
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => setPayPage(p => Math.max(1, p - 1))}
                  disabled={payPage <= 1}
                  className="px-3 py-1 bg-white border border-[#cde0d3] rounded-lg font-bold text-stone-700 disabled:opacity-40 cursor-pointer"
                >
                  Prev
                </button>
                <span className="px-2 font-bold text-stone-900">
                  {payPage} / {payPagination.pages || 1}
                </span>
                <button
                  onClick={() => setPayPage(p => Math.min(payPagination.pages || 1, p + 1))}
                  disabled={payPage >= (payPagination.pages || 1)}
                  className="px-3 py-1 bg-white border border-[#cde0d3] rounded-lg font-bold text-stone-700 disabled:opacity-40 cursor-pointer"
                >
                  Next
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ============================================================== */}
      {/* TAB 6: CASHBOOK TRANSACTIONS MASTER */}
      {/* ============================================================== */}
      {activeTab === 'CASH_TRANSACTIONS' && (
        <div className="space-y-4">
          {/* Controls Bar */}
          <div className="bg-[#ffffff] p-3 rounded-2xl border border-[#cde0d3] shadow-xs flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 flex-1 flex-wrap">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-4 h-4 text-stone-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={txSearch}
                  onChange={(e) => {
                    setTxSearch(e.target.value);
                    setTxPage(1);
                  }}
                  placeholder="Search voucher / ref #, category, narration, or entity..."
                  className="w-full pl-9 pr-3 py-2 bg-white border border-[#cde0d3] rounded-xl text-xs font-medium text-stone-800 focus:outline-none focus:border-emerald-600 shadow-xs"
                />
              </div>

              <select
                value={txType}
                onChange={(e) => {
                  setTxType(e.target.value);
                  setTxPage(1);
                }}
                className="px-3 py-2 bg-white border border-[#cde0d3] rounded-xl text-xs font-bold text-stone-800 focus:outline-none focus:border-emerald-600"
              >
                <option value="ALL">All Flows (Credits & Debits)</option>
                <option value="CREDIT">CREDIT (Inflow / Receipts)</option>
                <option value="DEBIT">DEBIT (Outflow / Payments)</option>
              </select>

              <select
                value={txAccount}
                onChange={(e) => {
                  setTxAccount(e.target.value);
                  setTxPage(1);
                }}
                className="px-3 py-2 bg-white border border-[#cde0d3] rounded-xl text-xs font-bold text-stone-800 focus:outline-none focus:border-emerald-600"
              >
                <option value="ALL">All Accounts (Cash & Bank)</option>
                <option value="CASH">CASH (Physical Vault Safe)</option>
                <option value="BANK">BANK (Savings / Current)</option>
              </select>

              <select
                value={txEntityType}
                onChange={(e) => {
                  setTxEntityType(e.target.value);
                  setTxPage(1);
                }}
                className="px-3 py-2 bg-white border border-[#cde0d3] rounded-xl text-xs font-bold text-stone-800 focus:outline-none focus:border-emerald-600"
              >
                <option value="ALL">All Transaction Categories</option>
                <option value="COLLECTION">COLLECTION (Installment Receipts)</option>
                <option value="LOAN_DISBURSEMENT">LOAN_DISBURSEMENT (Loans Paid)</option>
                <option value="EXPENSE">EXPENSE (Vouchers &amp; Interest Discount)</option>
                <option value="BRANCH_TRANSFER">BRANCH_TRANSFER (Inter-Branch)</option>
                <option value="SETTLEMENT">SETTLEMENT (Pre-Close / Savings Refund)</option>
                <option value="PARTNER_CONTRIBUTION">PARTNER CASH ADDED</option>
                <option value="PARTNER_DRAWING">PARTNER CASH WITHDRAWN</option>
                <option value="ADJUSTMENT">ADJUSTMENT / OTHER</option>
              </select>

              {/* Date Filter */}
              <div className="flex items-center gap-1.5 flex-wrap">
                <DateInputWithArrows
                  value={txStartDate}
                  onChange={(nextDate) => { setTxStartDate(nextDate); setTxPage(1); }}
                  title="Start Date"
                />
                <span className="text-stone-400 text-xs">to</span>
                <DateInputWithArrows
                  value={txEndDate}
                  onChange={(nextDate) => { setTxEndDate(nextDate); setTxPage(1); }}
                  title="End Date"
                />
                {(txStartDate || txEndDate) && (
                  <button
                    onClick={() => { setTxStartDate(''); setTxEndDate(''); setTxPage(1); }}
                    className="p-0.5 text-stone-400 hover:text-stone-700 cursor-pointer"
                    title="Clear date filter"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>

              {/* Page Limit */}
              <select
                value={txLimit}
                onChange={(e) => { setTxLimit(Number(e.target.value)); setTxPage(1); }}
                className="px-2.5 py-1.5 bg-white border border-[#cde0d3] rounded-xl text-xs font-bold text-stone-800"
              >
                <option value={25}>25 / page</option>
                <option value={50}>50 / page</option>
                <option value={100}>100 / page</option>
                <option value={250}>250 / page</option>
              </select>
            </div>

            <div className="text-xs text-stone-500 font-bold self-end md:self-center shrink-0">
              Showing {cashTransactionsList.length} of {txPagination.total} Vouchers
            </div>
          </div>

          {/* Table */}
          <div className="bg-[#ffffff] rounded-2xl border border-[#cde0d3] shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#edf5ef] text-[#164b29] font-bold uppercase tracking-wider border-b border-[#cde0d3]">
                  <tr>
                    <SortableTh label="Voucher / Ref #" sortKey="vNo" sortState={masterSorts.cashTx || null} onSort={(k, d) => toggleMasterSort('cashTx', k, d)} className="whitespace-nowrap shrink-0 min-w-[170px]" />
                    <SortableTh label="Transaction Date" sortKey="transactionDate" sortState={masterSorts.cashTx || null} onSort={(k, d) => toggleMasterSort('cashTx', k, d)} className="whitespace-nowrap" defaultDir="desc" />
                    <SortableTh label="Flow / Direction" sortKey="type" sortState={masterSorts.cashTx || null} onSort={(k, d) => toggleMasterSort('cashTx', k, d)} className="whitespace-nowrap" />
                    <SortableTh label="Account" sortKey="accountType" sortState={masterSorts.cashTx || null} onSort={(k, d) => toggleMasterSort('cashTx', k, d)} className="whitespace-nowrap" />
                    <SortableTh label="Category" sortKey="category" sortState={masterSorts.cashTx || null} onSort={(k, d) => toggleMasterSort('cashTx', k, d)} className="min-w-[140px]" />
                    <SortableTh label="Description / Narration" sortKey="description" sortState={masterSorts.cashTx || null} onSort={(k, d) => toggleMasterSort('cashTx', k, d)} className="min-w-[220px]" />
                    <SortableTh label="Amount (₹)" sortKey="amount" sortState={masterSorts.cashTx || null} onSort={(k, d) => toggleMasterSort('cashTx', k, d)} align="right" className="whitespace-nowrap shrink-0 min-w-[90px]" defaultDir="desc" />
                    <SortableTh label="Branch" sortKey="branch" sortState={masterSorts.cashTx || null} onSort={(k, d) => toggleMasterSort('cashTx', k, d)} className="min-w-[120px]" />
                    <SortableTh label="Entity Type" sortKey="entityType" sortState={masterSorts.cashTx || null} onSort={(k, d) => toggleMasterSort('cashTx', k, d)} className="whitespace-nowrap" />
                    <th className="px-4 py-3 text-right whitespace-nowrap">{canDelete ? 'Delete' : ''}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#dcebe0]">
                  {isTxLoading ? (
                    <GlassTableSkeleton rows={6} columns={10} hasActionColumn={canDelete} />
                  ) : cashTransactionsList.length > 0 ? (
                    sortRowsByKey(cashTransactionsList, masterSorts.cashTx || null, {
                      vNo: (tx: any) => tx.vNo || '',
                      transactionDate: (tx: any) => tx.transactionDate || '',
                      type: (tx: any) => tx.type || '',
                      accountType: (tx: any) => tx.accountType || '',
                      category: (tx: any) => tx.category || '',
                      description: (tx: any) => tx.description || '',
                      amount: (tx: any) => Number(tx.amount || 0),
                      branch: (tx: any) => tx.branchId?.name || tx.branchName || '',
                      entityType: (tx: any) => tx.relatedEntityType || ''
                    }).map((tx: any) => (
                      <tr key={tx._id} className="hover:bg-[#f2f8f4] transition">
                        <td className="px-4 py-3 font-mono font-bold text-stone-900 whitespace-nowrap shrink-0 min-w-[170px]">
                          <InlineTextCell
                            value={tx.vNo || '-'}
                            nowrap={true}
                            className="font-mono font-bold text-[#164b29] whitespace-nowrap shrink-0"
                            onSave={async (val) => {
                              const clean = requireNonEmptyInlineOrThrow(val, 'Voucher Number');
                              await updateMasterTxMutation.mutateAsync({
                                id: tx._id,
                                data: { vNo: clean }
                              });
                            }}
                          />
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <InlineDateCell
                            value={tx.transactionDate}
                            onSave={async (val) => {
                              await updateMasterTxMutation.mutateAsync({
                                id: tx._id,
                                data: { transactionDate: val }
                              });
                            }}
                          />
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <InlineSelectCell
                            value={tx.type}
                            options={[
                              { label: 'CREDIT (Inflow)', value: 'CREDIT' },
                              { label: 'DEBIT (Outflow)', value: 'DEBIT' }
                            ]}
                            badgeClassName={(val) =>
                              val === 'CREDIT'
                                ? 'px-2 py-0.5 rounded-lg text-[10px] font-black bg-emerald-100 text-emerald-800 border border-emerald-300'
                                : 'px-2 py-0.5 rounded-lg text-[10px] font-black bg-rose-100 text-rose-800 border border-rose-300'
                            }
                            onSave={async (val) => {
                              await updateMasterTxMutation.mutateAsync({
                                id: tx._id,
                                data: { type: val }
                              });
                            }}
                          />
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <InlineSelectCell
                            value={tx.accountType || 'CASH'}
                            options={[
                              { label: 'CASH (Safe)', value: 'CASH' },
                              { label: 'BANK (Account)', value: 'BANK' }
                            ]}
                            badgeClassName={(val) =>
                              val === 'CASH'
                                ? 'px-2 py-0.5 rounded-lg text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300'
                                : 'px-2 py-0.5 rounded-lg text-[10px] font-bold bg-indigo-100 text-indigo-900 border border-indigo-300'
                            }
                            onSave={async (val) => {
                              await updateMasterTxMutation.mutateAsync({
                                id: tx._id,
                                data: { accountType: val }
                              });
                            }}
                          />
                        </td>
                        <td className="px-4 py-3 min-w-[140px]">
                          <InlineTextCell
                            value={tx.category || '-'}
                            wrap={true}
                            className="font-bold text-stone-900 leading-snug whitespace-normal break-words"
                            onSave={async (val) => {
                              const clean = requireNonEmptyInlineOrThrow(val, 'Category');
                              await updateMasterTxMutation.mutateAsync({
                                id: tx._id,
                                data: { category: clean }
                              });
                            }}
                          />
                        </td>
                        <td className="px-4 py-3 min-w-[220px]">
                          <InlineTextCell
                            value={tx.description || '-'}
                            wrap={true}
                            className="text-stone-700 leading-relaxed font-normal whitespace-normal break-words"
                            title={tx.description || 'Click to edit narration'}
                            onSave={async (val) => {
                              await updateMasterTxMutation.mutateAsync({
                                id: tx._id,
                                data: { description: val }
                              });
                            }}
                          />
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-black whitespace-nowrap shrink-0 min-w-[90px]">
                          <InlineTextCell
                            value={tx.amount}
                            type="number"
                            prefix="₹"
                            className={`font-mono font-black whitespace-nowrap justify-end ${tx.type === 'CREDIT' ? 'text-emerald-700' : 'text-rose-700'}`}
                            onSave={async (val) => {
                              const amt = parsePositiveAmountOrThrow(val, 'Transaction Amount');
                              await updateMasterTxMutation.mutateAsync({
                                id: tx._id,
                                data: { amount: amt }
                              });
                            }}
                          />
                        </td>
                        <td className="px-4 py-3 min-w-[120px]">
                          <span className="text-stone-600 font-medium whitespace-normal break-words leading-snug">
                            {tx.branchId?.name ? `${tx.branchId.name} (${tx.branchId.code || ''})` : '-'}
                          </span>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span className="px-2 py-0.5 rounded-md text-[10px] font-mono font-bold bg-stone-100 text-stone-700 border border-stone-200">
                            {tx.relatedEntityType || 'GENERAL'}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          {canDelete && getPageCapabilities(user, 'master-data', extractBranchId(tx.branchId) || selectedBranchId).canDelete && (
                            <button
                              type="button"
                              onClick={async () => {
                                const ok = await uiConfirm({
                                  title: 'Delete Cashbook Voucher',
                                  subtitle: `${tx.vNo || 'Voucher'} • ₹${(tx.amount || 0).toLocaleString('en-IN')}`,
                                  message: `Are you sure you want to permanently delete cash transaction voucher ${tx.vNo || 'entry'} of ₹${(tx.amount || 0).toLocaleString('en-IN')}?`,
                                  details: 'This will remove it from the double-entry daily ledger.',
                                  tone: 'danger',
                                  confirmLabel: 'Yes, Delete Voucher'
                                });
                                if (ok) {
                                  deleteMasterTxMutation.mutate(tx._id);
                                }
                              }}
                              disabled={deleteMasterTxMutation.isPending}
                              title="Delete voucher from cashbook ledger"
                              className="inline-flex items-center gap-1 p-1.5 rounded-lg text-stone-400 hover:text-rose-700 hover:bg-rose-50 border border-transparent hover:border-rose-200 transition cursor-pointer disabled:opacity-50 text-[11px] font-bold"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              {deleteMasterTxMutation.isPending && <span>Deleting...</span>}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={10} className="py-12 text-center text-stone-400 font-medium">
                        No cashbook transactions found matching filter.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination Controls */}
            <div className="px-4 py-3 bg-[#f2f8f4] border-t border-[#cde0d3] flex items-center justify-between text-xs">
              <span className="text-stone-600 font-medium">
                Showing {cashTransactionsList.length} of {txPagination.total} vouchers
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => setTxPage(p => Math.max(1, p - 1))}
                  disabled={txPage <= 1}
                  className="px-3 py-1 bg-white border border-[#cde0d3] rounded-lg font-bold text-stone-700 disabled:opacity-40 cursor-pointer"
                >
                  Prev
                </button>
                <span className="px-2 font-bold text-stone-900">
                  {txPage} / {txPagination.pages || 1}
                </span>
                <button
                  onClick={() => setTxPage(p => Math.min(txPagination.pages || 1, p + 1))}
                  disabled={txPage >= (txPagination.pages || 1)}
                  className="px-3 py-1 bg-white border border-[#cde0d3] rounded-lg font-bold text-stone-700 disabled:opacity-40 cursor-pointer"
                >
                  Next
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ============================================================== */}
      {/* EDIT CUSTOMER MODAL */}
      {/* ============================================================== */}
      {editingCustomer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/70 p-4 overflow-y-auto">
          <div className="bg-[#ffffff] rounded-2xl max-w-xl w-full p-6 space-y-4 shadow-2xl border border-emerald-900/30 my-8 max-h-[90vh] overflow-y-auto text-xs">
            <div className="flex items-center justify-between border-b border-[#cde0d3] pb-3">
              <div>
                <h3 className="text-base font-black text-stone-900 flex items-center gap-2">
                  <Edit3 className="w-5 h-5 text-amber-700" />
                  <span>Edit Customer: {editingCustomer.name}</span>
                </h3>
                <p className="text-xs text-stone-500 font-medium mt-0.5">
                  Update customer contact information, operational area, and permanent identity credentials.
                </p>
              </div>
              <button onClick={() => setEditingCustomer(null)} className="p-1 text-stone-400 hover:text-stone-700 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                const cidCheck = validateShortOrCanonicalCustomerId(custForm.customerId);
                if (!cidCheck.ok) {
                  uiAlert(cidCheck.message);
                  return;
                }
                if (!String(custForm.name || '').trim()) {
                  uiAlert('Customer Full Name is required.');
                  return;
                }
                const phErr = validateOptionalPhone10(custForm.phone, 'Primary Mobile Phone', editingCustomer?.phone || '');
                if (phErr) {
                  uiAlert(phErr);
                  return;
                }
                const nomErr = validateOptionalPhone10(custForm.nomineePhone, 'Nominee Contact Phone', editingCustomer?.nomineePhone || '');
                if (nomErr) {
                  uiAlert(nomErr);
                  return;
                }
                const aadharErr = validateAadhaar12(custForm.aadharNumber, { untouchedLegacyValue: editingCustomer?.aadharNumber || '' });
                if (aadharErr) {
                  uiAlert(aadharErr);
                  return;
                }
                const scErr = validateSmartCard12(custForm.smartCardNumber, { untouchedLegacyValue: editingCustomer?.smartCardNumber || '' });
                if (scErr) {
                  uiAlert(scErr);
                  return;
                }
                const panErr = validatePan10(custForm.panNumber, { untouchedLegacyValue: editingCustomer?.panNumber || '' });
                if (panErr) {
                  uiAlert(panErr);
                  return;
                }
                const voterErr = validateVoterId(custForm.voterIdNumber, { untouchedLegacyValue: editingCustomer?.voterIdNumber || '' });
                if (voterErr) {
                  uiAlert(voterErr);
                  return;
                }
                updateCustMutation.mutate({ id: editingCustomer._id, data: { ...custForm, name: String(custForm.name).trim() } });
              }}
              className="space-y-3.5"
            >
              <div>
                <label className="block font-bold text-stone-800 mb-1">
                  Customer ID / Number * <span className="text-[10px] font-medium text-amber-800">(Auto-updates linked Loan numbers)</span>
                </label>
                <input
                  type="text"
                  required
                  value={custForm.customerId || ''}
                  onChange={(e) => setCustForm({ ...custForm, customerId: e.target.value.toUpperCase() })}
                  placeholder="e.g. CUST-0045"
                  className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono font-bold uppercase text-stone-900 focus:outline-none focus:border-emerald-600"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Full Name *</label>
                  <input
                    type="text"
                    required
                    value={custForm.name || ''}
                    onChange={(e) => setCustForm({ ...custForm, name: e.target.value })}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Primary Mobile Phone</label>
                  <input
                    type="tel"
                    inputMode="numeric"
                    maxLength={10}
                    pattern="[0-9]{10}"
                    value={custForm.phone || ''}
                    onChange={(e) => setCustForm({ ...custForm, phone: sanitizePhoneInput(e.target.value) })}
                    placeholder="10-digit mobile"
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono text-stone-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Nominee Contact Phone</label>
                  <input
                    type="tel"
                    inputMode="numeric"
                    maxLength={10}
                    pattern="[0-9]{10}"
                    value={custForm.nomineePhone || ''}
                    onChange={(e) => setCustForm({ ...custForm, nomineePhone: sanitizePhoneInput(e.target.value) })}
                    placeholder="10-digit mobile"
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono text-stone-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Nominee Full Name</label>
                  <input
                    type="text"
                    value={custForm.nomineeName || ''}
                    onChange={(e) => setCustForm({ ...custForm, nomineeName: e.target.value })}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Husband / Father Name</label>
                  <div className="flex gap-2">
                    <select
                      value={custForm.guardianRelation || ''}
                      onChange={(e) => setCustForm({ ...custForm, guardianRelation: e.target.value })}
                      className="w-24 shrink-0 px-2 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                    >
                      <option value="">—</option>
                      <option value="W/O">W/O</option>
                      <option value="D/O">D/O</option>
                      <option value="S/O">S/O</option>
                      <option value="C/O">C/O</option>
                    </select>
                    <input
                      type="text"
                      value={custForm.spouseName || ''}
                      onChange={(e) => setCustForm({ ...custForm, spouseName: e.target.value })}
                      placeholder="Spouse / Father Name"
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>
                </div>
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Operational Area</label>
                  <input
                    type="text"
                    value={custForm.area || ''}
                    onChange={(e) => setCustForm({ ...custForm, area: e.target.value })}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Account Status</label>
                  <select
                    value={custForm.status || 'ACTIVE'}
                    onChange={(e) => setCustForm({ ...custForm, status: e.target.value })}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                  >
                    <option value="ACTIVE">ACTIVE</option>
                    <option value="INACTIVE">INACTIVE</option>
                    <option value="BLOCKED">BLOCKED</option>
                  </select>
                </div>
              </div>

              <div className="space-y-1">
                <label className="block font-bold text-stone-800">Residential Address</label>
                <input
                  type="text"
                  value={custForm.address || ''}
                  onChange={(e) => setCustForm({ ...custForm, address: e.target.value })}
                  className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900 focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div className="pt-2 border-t border-[#dcebe0] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[#164b29] text-[11px] uppercase tracking-wider">
                    KYC Credentials (Smart Card, Aadhaar, Voter ID, PAN)
                  </span>
                  <AadhaarUidaiLinkButton aadhaar={custForm.aadharNumber} phone={custForm.phone || editingCustomer?.phone} />
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <div>
                    <label className="block font-bold text-stone-700 mb-1 text-[10px]">Smart Card # (12)</label>
                    <input
                      type="text"
                      maxLength={12}
                      placeholder="12-char Smart Card"
                      value={custForm.smartCardNumber || ''}
                      onChange={(e) => setCustForm({ ...custForm, smartCardNumber: sanitizeSmartCardInput(e.target.value) })}
                      className="w-full px-2 py-1.5 bg-white border border-[#cde0d3] rounded-lg font-mono text-[11px] uppercase"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-stone-700 mb-1 text-[10px]">Aadhaar # (12)</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      placeholder="12-digit Aadhaar"
                      value={custForm.aadharNumber || ''}
                      onChange={(e) => setCustForm({ ...custForm, aadharNumber: sanitizeAadhaarInput(e.target.value) })}
                      className="w-full px-2 py-1.5 bg-white border border-[#cde0d3] rounded-lg font-mono text-[11px]"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-stone-700 mb-1 text-[10px]">Voter ID #</label>
                    <input
                      type="text"
                      value={custForm.voterIdNumber || ''}
                      onChange={(e) => setCustForm({ ...custForm, voterIdNumber: e.target.value.toUpperCase() })}
                      className="w-full px-2 py-1.5 bg-white border border-[#cde0d3] rounded-lg font-mono text-[11px] uppercase"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-stone-700 mb-1 text-[10px]">PAN # (10)</label>
                    <input
                      type="text"
                      maxLength={10}
                      placeholder="10-char PAN"
                      value={custForm.panNumber || ''}
                      onChange={(e) => setCustForm({ ...custForm, panNumber: sanitizePanInput(e.target.value) })}
                      className="w-full px-2 py-1.5 bg-white border border-[#cde0d3] rounded-lg font-mono text-[11px] uppercase"
                    />
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#cde0d3]">
                <button
                  type="button"
                  onClick={() => setEditingCustomer(null)}
                  className="px-4 py-2 border border-[#cde0d3] rounded-xl font-bold text-stone-700 hover:bg-[#edf5ef] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={updateCustMutation.isPending}
                  className="px-5 py-2 bg-gradient-to-r from-[#1f6337] to-[#2d7d46] text-white font-bold rounded-xl shadow-xs disabled:opacity-50 cursor-pointer"
                >
                  {updateCustMutation.isPending ? 'Saving...' : 'Save Customer Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ============================================================== */}
      {/* EDIT LOAN MODAL */}
      {/* ============================================================== */}
      {editingLoan && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/70 p-4 overflow-y-auto">
          <div className="bg-[#ffffff] rounded-2xl max-w-xl w-full p-6 space-y-4 shadow-2xl border border-emerald-900/30 my-8 max-h-[90vh] overflow-y-auto text-xs">
            <div className="flex items-center justify-between border-b border-[#cde0d3] pb-3">
              <div>
                <h3 className="text-base font-black text-stone-900 flex items-center gap-2">
                  <Edit3 className="w-5 h-5 text-amber-700" />
                  <span title={editingLoan.loanNumber}>Edit Loan: {formatShortLoanNumber(editingLoan.loanNumber)}</span>
                </h3>
              <p className="text-xs text-stone-500 font-medium mt-0.5">
                  Update route schedule, staff assignment, tier plan (if unpaid), and account status.
                </p>
              </div>
              <button onClick={() => setEditingLoan(null)} className="p-1 text-stone-400 hover:text-stone-700 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                const lnCheck = validateShortOrCanonicalLoanNumber(loanForm.loanNumber);
                if (!lnCheck.ok) {
                  uiAlert(lnCheck.message);
                  return;
                }
                if (!Number.isFinite(Number(loanForm.cycle)) || Number(loanForm.cycle) < 1) {
                  uiAlert('Loan Cycle must be at least 1.');
                  return;
                }
                updateLoanMutation.mutate({ id: editingLoan._id, data: loanForm });
              }}
              className="space-y-4"
            >
              <div className="space-y-3">
                <h4 className="font-bold text-[#164b29] uppercase tracking-wider text-[11px] border-b border-[#dcebe0] pb-1">
                  1. Loan Identification &amp; Routing
                </h4>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Loan Account *</label>
                    <input
                      type="text"
                      required
                      value={loanForm.loanNumber || ''}
                      placeholder="e.g. LN-26-C0042"
                      onChange={(e) => setLoanForm({ ...loanForm, loanNumber: e.target.value.toUpperCase() })}
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono font-bold uppercase text-stone-900"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Loan Status *</label>
                    <select
                      value={loanForm.status || 'ACTIVE'}
                      onChange={(e) => setLoanForm({ ...loanForm, status: e.target.value })}
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900"
                    >
                      <option value="ACTIVE">ACTIVE</option>
                      <option value="LIVE_OD">PENDING</option>
                      <option value="CLOSED_OD">OVERDUE</option>
                      <option value="BAD_DEBT">BAD_DEBT</option>
                      <option value="CLOSED">CLOSED</option>
                      <option value="SETTLED">SETTLED</option>
                    </select>
                  </div>
                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Route Day *</label>
                    <select
                      value={loanForm.collectionDay || 'MONDAY'}
                      onChange={(e) => {
                        const val = e.target.value;
                        setLoanForm({
                          ...loanForm,
                          collectionDay: val,
                          repaymentFrequency: val === 'MONTHLY' ? 'MONTHLY' : 'WEEKLY'
                        });
                      }}
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900"
                    >
                      <option value="MONDAY">MONDAY</option>
                      <option value="TUESDAY">TUESDAY</option>
                      <option value="WEDNESDAY">WEDNESDAY</option>
                      <option value="THURSDAY">THURSDAY</option>
                      <option value="FRIDAY">FRIDAY</option>
                      <option value="SATURDAY">SATURDAY</option>
                      <option value="MONTHLY">MONTHLY</option>
                    </select>
                  </div>
                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Frequency</label>
                    <select
                      value={loanForm.repaymentFrequency || 'WEEKLY'}
                      onChange={(e) => setLoanForm({ ...loanForm, repaymentFrequency: e.target.value })}
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900"
                    >
                      <option value="WEEKLY">WEEKLY</option>
                      <option value="MONTHLY">MONTHLY</option>
                      <option value="DAILY">DAILY</option>
                    </select>
                  </div>
                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Assigned Staff Collector</label>
                    {(() => {
                      const resolvedSid =
                        loanForm.assignedStaffId ||
                        staffUsers.find(
                          (u: any) =>
                            String(u.name || '').trim().toLowerCase() ===
                            String(loanForm.assignedStaffName || '').trim().toLowerCase()
                        )?._id ||
                        '';
                      return (
                        <select
                          value={resolvedSid || (loanForm.assignedStaffName ? '__LEGACY__' : '')}
                          onChange={(e) => {
                            const nextId = e.target.value;
                            if (nextId === '__LEGACY__') return;
                            const matched = staffUsers.find((u: any) => String(u._id) === nextId);
                            setLoanForm({
                              ...loanForm,
                              assignedStaffId: nextId,
                              assignedStaffName: matched?.name || ''
                            });
                          }}
                          className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900"
                        >
                          <option value="">-- Unassigned --</option>
                          {!resolvedSid && loanForm.assignedStaffName && (
                            <option value="__LEGACY__">{loanForm.assignedStaffName} (Unlinked)</option>
                          )}
                          {staffUsers.map((u: any) => (
                            <option key={u._id} value={u._id}>{u.name}</option>
                          ))}
                        </select>
                      );
                    })()}
                  </div>
                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Loan Cycle *</label>
                    <input
                      type="number"
                      min={1}
                      max={99}
                      value={numInputValue(loanForm.cycle)}
                      placeholder="1"
                      onChange={(e) => setLoanForm({ ...loanForm, cycle: parseNumInput(e, 'int', 1) })}
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono font-bold text-stone-900"
                    />
                  </div>
                  <div className="col-span-2">
                    <label className="block font-bold text-stone-800 dark:text-stone-100 mb-1">Loan Product Tier</label>
                    <select
                      value={loanForm.productType || ''}
                      onChange={(e) => {
                        const code = e.target.value;
                        const tier = loanPresets.find((p: any) => p.code === code);
                        if (!tier) return;
                        const tp = Number(tier.principal || 0) + Number(tier.interestAmount || 0) + Number(tier.savingsAmount || 0);
                        setLoanForm({
                          ...loanForm,
                          productType: tier.code,
                          principal: Number(tier.principal || 0),
                          interestAmount: Number(tier.interestAmount || 0),
                          docCharges: Number(tier.docCharges || 0),
                          savingsAmount: Number(tier.savingsAmount || 0),
                          tenureWeeks: Number(tier.tenureWeeks || 0),
                          repaymentFrequency: tier.frequency || loanForm.repaymentFrequency || 'WEEKLY',
                          totalPayable: tp,
                          outstandingTotal: Math.max(0, tp - Number(loanForm.totalPaid || 0))
                        });
                      }}
                      className="w-full px-3 py-2 bg-white dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733] rounded-xl font-bold text-stone-900 dark:text-stone-100"
                    >
                      {(!loanForm.productType || !loanPresets.some((p: any) => p.code === loanForm.productType)) && (
                        <option value={loanForm.productType || ''}>
                          {loanForm.productType && loanForm.productType !== 'CUSTOM'
                            ? loanForm.productType
                            : `Current Plan (₹${Number(loanForm.principal || 0).toLocaleString('en-IN')})`}
                        </option>
                      )}
                      {loanPresets.map((p: any) => (
                        <option key={p._id || p.code} value={p.code}>
                          ₹{Number(p.principal || 0).toLocaleString('en-IN')} • {p.tenureWeeks}{p.frequency === 'MONTHLY' ? 'M' : 'W'} ({p.name})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-bold text-stone-800 dark:text-stone-100 mb-1">Tenure ({isMonthlyLoan(loanForm) ? 'Months' : 'Weeks'})</label>
                    <input
                      type="text"
                      readOnly
                      value={`${loanForm.tenureWeeks || 0} ${isMonthlyLoan(loanForm) ? 'Months' : 'Weeks'}`}
                      className="w-full px-3 py-2 bg-stone-100 dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733] rounded-xl font-mono font-bold text-stone-700 dark:text-stone-200 cursor-not-allowed"
                    />
                  </div>
                </div>
              </div>

              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#dcebe0] dark:border-[#244733] pb-1">
                  <h4 className="font-bold text-[#164b29] dark:text-[#ecc26a] uppercase tracking-wider text-[11px]">
                    2. Tier Financial Terms &amp; Ledger Totals (Read-Only)
                  </h4>
                  <span className="text-[10px] font-bold text-stone-500 dark:text-emerald-200/80">
                    {(loanForm.totalPaid || 0) > 0
                      ? 'Switching Tier updates schedule & preserves Total Paid'
                      : 'Select a Loan Product Tier above to change plan'}
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="p-2.5 bg-stone-100 dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733] rounded-xl">
                    <span className="block text-[10px] font-bold text-stone-500 dark:text-emerald-200/80 uppercase">Principal (₹)</span>
                    <span className="font-mono font-bold text-stone-800 dark:text-stone-100 text-sm">₹{Number(loanForm.principal || 0).toLocaleString('en-IN')}</span>
                  </div>
                  <div className="p-2.5 bg-stone-100 dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733] rounded-xl">
                    <span className="block text-[10px] font-bold text-stone-500 dark:text-emerald-200/80 uppercase">Interest (₹)</span>
                    <span className="font-mono font-bold text-stone-800 dark:text-stone-100 text-sm">₹{Number(loanForm.interestAmount || 0).toLocaleString('en-IN')}</span>
                  </div>
                  <div className="p-2.5 bg-stone-100 dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733] rounded-xl">
                    <span className="block text-[10px] font-bold text-stone-500 dark:text-emerald-200/80 uppercase">Doc Charges (₹)</span>
                    <span className="font-mono font-bold text-stone-800 dark:text-stone-100 text-sm">₹{Number(loanForm.docCharges || 0).toLocaleString('en-IN')}</span>
                  </div>
                  <div className="p-2.5 bg-stone-100 dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733] rounded-xl">
                    <span className="block text-[10px] font-bold text-stone-500 dark:text-emerald-200/80 uppercase">Savings (₹)</span>
                    <span className="font-mono font-bold text-stone-800 dark:text-stone-100 text-sm">₹{Number(loanForm.savingsAmount || 0).toLocaleString('en-IN')}</span>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="p-2.5 bg-[#f5faf6] dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733] rounded-xl">
                    <span className="block text-[10px] font-bold text-stone-500 dark:text-emerald-200/80 uppercase">Total Payable (Locked)</span>
                    <span className="font-mono font-black text-[#164b29] dark:text-[#ecc26a] text-sm">
                      ₹{(Number(loanForm.principal || 0) + Number(loanForm.interestAmount || 0) + Number(loanForm.savingsAmount || 0)).toLocaleString('en-IN')}
                    </span>
                  </div>
                  <div className="p-2.5 bg-emerald-50/70 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 rounded-xl">
                    <span className="block text-[10px] font-bold text-emerald-800 dark:text-emerald-300 uppercase">Total Paid (Locked)</span>
                    <span className="font-mono font-black text-emerald-700 dark:text-emerald-400 text-sm">
                      ₹{Number(loanForm.totalPaid || 0).toLocaleString('en-IN')}
                    </span>
                  </div>
                  <div className="p-2.5 bg-rose-50/70 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 rounded-xl">
                    <span className="block text-[10px] font-bold text-rose-800 dark:text-rose-300 uppercase">Outstanding Balance (Locked)</span>
                    <span className="font-mono font-black text-rose-800 dark:text-rose-400 text-sm">
                      ₹{Number(loanForm.outstandingTotal || 0).toLocaleString('en-IN')}
                    </span>
                  </div>
                </div>
              </div>

              <div>
                <label className="block font-bold text-stone-800 mb-1">Internal Notes / Remarks</label>
                <input
                  type="text"
                  value={loanForm.notes || ''}
                  onChange={(e) => setLoanForm({ ...loanForm, notes: e.target.value })}
                  placeholder="Any account notes..."
                  className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#cde0d3]">
                <button
                  type="button"
                  onClick={() => setEditingLoan(null)}
                  className="px-4 py-2 border border-[#cde0d3] rounded-xl font-bold text-stone-700 hover:bg-[#edf5ef] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={updateLoanMutation.isPending}
                  className="px-5 py-2 bg-gradient-to-r from-[#1f6337] to-[#2d7d46] text-white font-bold rounded-xl shadow-xs disabled:opacity-50 cursor-pointer"
                >
                  {updateLoanMutation.isPending ? 'Saving...' : 'Save Loan Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ============================================================== */}
      {/* EDIT INSTALLMENT MODAL */}
      {/* ============================================================== */}
      {editingInstallment && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/70 p-4">
          <div className="bg-[#ffffff] rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-emerald-900/30 text-xs">
            <div className="flex items-center justify-between border-b border-[#cde0d3] pb-3">
              <div>
                <h3 className="text-base font-black text-stone-900 flex items-center gap-2">
                  <Edit3 className="w-5 h-5 text-amber-700" />
                  <span>Edit {getInstallmentUnits(scheduleLoan).singular} {editingInstallment.installmentNumber} Installment</span>
                </h3>
                <p className="text-xs text-stone-500 font-medium mt-0.5">
                  Adjust schedule due date, expected collection amount, or payment status.
                </p>
              </div>
              <button onClick={() => setEditingInstallment(null)} className="p-1 text-stone-400 hover:text-stone-700 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                const exp = Number(instForm.expectedAmount ?? 0);
                const paid = Number(instForm.paidAmount ?? 0);
                const bal = Number(instForm.balanceAmount ?? 0);
                if (!Number.isFinite(exp) || exp < 0 || !Number.isFinite(paid) || paid < 0 || !Number.isFinite(bal) || bal < 0) {
                  uiAlert('Expected, Paid, and Remaining Balance amounts cannot be negative.');
                  return;
                }
                updateInstMutation.mutate({ id: editingInstallment._id, data: instForm });
              }}
              className="space-y-3.5"
            >
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Due Date (Expected) *</label>
                  <DateInputWithArrows
                    required
                    value={instForm.dueDate || ''}
                    onChange={(nextDate) => setInstForm({ ...instForm, dueDate: nextDate })}
                    className="w-full"
                  />
                </div>
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Collected Date (Paid)</label>
                  <DateInputWithArrows
                    value={instForm.paidDate || ''}
                    onChange={(nextDate) => setInstForm({ ...instForm, paidDate: nextDate })}
                    className="w-full"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Expected Amount (₹) *</label>
                  <input
                    type="number"
                    required
                    value={numInputValue(instForm.expectedAmount)}
                    placeholder="0"
                    onChange={(e) => {
                      const exp = parseNumInput(e, 'float', 0);
                      setInstForm({
                        ...instForm,
                        expectedAmount: exp,
                        balanceAmount: Math.max(0, exp - (instForm.paidAmount || 0))
                      });
                    }}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono font-bold text-stone-900"
                  />
                </div>
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Paid Amount (₹)</label>
                  <input
                    type="number"
                    value={numInputValue(instForm.paidAmount)}
                    placeholder="0"
                    onChange={(e) => {
                      const paid = parseNumInput(e, 'float', 0);
                      const exp = instForm.expectedAmount || 0;
                      setInstForm({
                        ...instForm,
                        paidAmount: paid,
                        balanceAmount: Math.max(0, exp - paid),
                        status: paid >= exp && exp > 0 ? 'PAID' : (paid > 0 ? 'PARTIAL' : 'PENDING'),
                        ...(paid === 0 ? { paidDate: '' } : {})
                      });
                    }}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono font-bold text-emerald-700"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-stone-800 mb-1">
                    Status *
                    {(instForm.status === 'PENDING' || instForm.status === 'OVERDUE') && (
                      <span className="ml-2 text-[10px] font-bold text-sky-800 bg-sky-100 border border-sky-300 dark:bg-sky-900/70 dark:text-sky-200 dark:border-sky-500 px-1.5 py-0.5 rounded">
                        UI Label: {formatInstallmentStatusLabel(instForm.status, instForm.dueDate || editingInstallment?.dueDate, isScheduleLastCrossed)}
                      </span>
                    )}
                  </label>
                  <select
                    value={instForm.status || 'PENDING'}
                    onChange={(e) => {
                      const nextStatus = e.target.value;
                      if (nextStatus === 'PENDING') {
                        setInstForm({
                          ...instForm,
                          status: 'PENDING',
                          paidDate: '',
                          paidAmount: 0,
                          balanceAmount: instForm.expectedAmount || 0
                        });
                      } else if (nextStatus === 'OVERDUE' && (Number(instForm.paidAmount) || 0) <= 0) {
                        setInstForm({
                          ...instForm,
                          status: 'OVERDUE',
                          paidDate: '',
                          paidAmount: 0,
                          balanceAmount: instForm.expectedAmount || 0
                        });
                      } else {
                        setInstForm({ ...instForm, status: nextStatus });
                      }
                    }}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900"
                  >
                    <option value="PAID">PAID</option>
                    <option value="PENDING">PENDING</option>
                    <option value="OVERDUE">OVERDUE</option>
                    <option value="PARTIAL">PARTIAL</option>
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Remaining Balance (₹)</label>
                  <input
                    type="number"
                    value={numInputValue(instForm.balanceAmount)}
                    placeholder="0"
                    onChange={(e) => setInstForm({ ...instForm, balanceAmount: parseNumInput(e, 'float', 0) })}
                    className="w-full px-3 py-2 bg-[#f5faf6] border border-[#cde0d3] rounded-xl font-mono font-black text-rose-800"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-stone-800 mb-1">Internal Notes / Remarks</label>
                <input
                  type="text"
                  value={instForm.remarks || ''}
                  onChange={(e) => setInstForm({ ...instForm, remarks: e.target.value })}
                  placeholder="e.g. Account closure early payment"
                  className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#cde0d3]">
                <button
                  type="button"
                  onClick={() => setEditingInstallment(null)}
                  className="px-4 py-2 border border-[#cde0d3] rounded-xl font-bold text-stone-700 hover:bg-[#edf5ef] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={updateInstMutation.isPending}
                  className="px-5 py-2 bg-gradient-to-r from-[#1f6337] to-[#2d7d46] text-white font-bold rounded-xl shadow-xs disabled:opacity-50 cursor-pointer"
                >
                  {updateInstMutation.isPending ? 'Saving...' : `Save ${getInstallmentUnits(scheduleLoan).singular} Changes`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ============================================================== */}
      {/* EDIT GROUP MODAL */}
      {/* ============================================================== */}
      {editingGroup && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/70 p-4">
          <div className="bg-[#ffffff] rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-emerald-900/30 text-xs">
            <div className="flex items-center justify-between border-b border-[#cde0d3] pb-3">
              <div>
                <h3 className="text-base font-black text-stone-900 flex items-center gap-2">
                  <Edit3 className="w-5 h-5 text-amber-700" />
                  <span>Edit {formatShortGroupCode(editingGroup.groupCode) || `Group ${editingGroup.groupCode}`}</span>
                </h3>
                <p className="text-xs text-stone-500 font-medium mt-0.5">
                  Update group collection day, name, operational area, or collector officer.
                </p>
              </div>
              <button onClick={() => setEditingGroup(null)} className="p-1 text-stone-400 hover:text-stone-700 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                const cleanName = String(grpForm.name || '').trim();
                if (!cleanName) {
                  uiAlert('Group Name cannot be blank.');
                  return;
                }
                const codeCheck = validateShortOrCanonicalGroupCode(grpForm.groupCode);
                if (!codeCheck.ok) {
                  uiAlert(codeCheck.message);
                  return;
                }
                updateGroupMutation.mutate({
                  id: editingGroup._id,
                  data: { ...grpForm, name: cleanName, groupCode: codeCheck.groupCode }
                });
              }}
              className="space-y-3.5"
            >
              <div>
                <label className="block font-bold text-stone-800 mb-1">Group Name *</label>
                <input
                  type="text"
                  required
                  value={grpForm.name || ''}
                  onChange={(e) => setGrpForm({ ...grpForm, name: e.target.value })}
                  className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Group Code # *</label>
                  <input
                    type="text"
                    required
                    value={grpForm.groupCode || ''}
                    placeholder="e.g. GRP-106"
                    onChange={(e) => setGrpForm({ ...grpForm, groupCode: e.target.value.toUpperCase() })}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono font-bold text-stone-900"
                  />
                </div>
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Route Day *</label>
                  <select
                    value={grpForm.collectionDay || 'MONDAY'}
                    onChange={(e) => setGrpForm({ ...grpForm, collectionDay: e.target.value })}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900"
                  >
                    <option value="MONDAY">MONDAY</option>
                    <option value="TUESDAY">TUESDAY</option>
                    <option value="WEDNESDAY">WEDNESDAY</option>
                    <option value="THURSDAY">THURSDAY</option>
                    <option value="FRIDAY">FRIDAY</option>
                    <option value="SATURDAY">SATURDAY</option>
                    <option value="MONTHLY">MONTHLY</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Operational Area</label>
                  <input
                    type="text"
                    value={grpForm.area || ''}
                    onChange={(e) => setGrpForm({ ...grpForm, area: e.target.value })}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900"
                  />
                </div>
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Collector Staff</label>
                  {(() => {
                    const resolvedSid =
                      grpForm.staffId ||
                      staffUsers.find(
                        (u: any) =>
                          String(u.name || '').trim().toLowerCase() ===
                          String(grpForm.assignedStaffName || '').trim().toLowerCase()
                      )?._id ||
                      '';
                    return (
                      <select
                        value={resolvedSid || (grpForm.assignedStaffName ? '__LEGACY__' : '')}
                        onChange={(e) => {
                          const nextId = e.target.value;
                          if (nextId === '__LEGACY__') return;
                          const matched = staffUsers.find((u: any) => String(u._id) === nextId);
                          const nextName = matched?.name || '';
                          setGrpForm({
                            ...grpForm,
                            staffId: nextId,
                            staffName: nextName,
                            assignedStaffName: nextName
                          });
                        }}
                        className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900"
                      >
                        <option value="">-- Unassigned --</option>
                        {!resolvedSid && grpForm.assignedStaffName && (
                          <option value="__LEGACY__">{grpForm.assignedStaffName} (Unlinked)</option>
                        )}
                        {staffUsers.map((u: any) => (
                          <option key={u._id} value={u._id}>{u.name}</option>
                        ))}
                      </select>
                    );
                  })()}
                </div>
              </div>

              <GroupHeadCustomerSelect
                branchId={extractBranchId(editingGroup.branchId) || selectedBranchId}
                groupId={String(editingGroup._id)}
                existingDisplayCode={editingGroup.headCustomerId?.customerId}
                value={{
                  headCustomerId: grpForm.headCustomerId || '',
                  headName: grpForm.headName || '',
                  headPhone: grpForm.headPhone || ''
                }}
                onChange={(next) => setGrpForm((prev: any) => ({ ...prev, ...next }))}
              />

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#cde0d3]">
                <button
                  type="button"
                  onClick={() => setEditingGroup(null)}
                  className="px-4 py-2 border border-[#cde0d3] rounded-xl font-bold text-stone-700 hover:bg-[#edf5ef] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={updateGroupMutation.isPending}
                  className="px-5 py-2 bg-gradient-to-r from-[#1f6337] to-[#2d7d46] text-white font-bold rounded-xl shadow-xs disabled:opacity-50 cursor-pointer"
                >
                  {updateGroupMutation.isPending ? 'Saving...' : 'Save Group Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {pendingCaSwitch && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4">
          <div className="w-full max-w-md rounded-2xl bg-[#f4f8f5] border border-[#cde0d3] shadow-2xl overflow-hidden">
            <div className="px-5 py-3.5 bg-[#163322] text-amber-300 flex items-center justify-between">
              <h3 className="font-bold text-sm">Select Target Current Account (CA)</h3>
              <button type="button" onClick={() => setPendingCaSwitch(null)} className="text-amber-200 hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4 text-sm">
              <p className="text-stone-700">
                Receipt <span className="font-mono font-bold">{pendingCaSwitch.payment?.receiptNumber}</span> (₹{Number(pendingCaSwitch.payment?.amount || 0).toLocaleString('en-IN')}) is changing to <span className="font-bold text-purple-800">BANK_TRANSFER</span>. Choose which Current Account should receive this amount:
              </p>
              <select
                value={pendingCaSwitch.selectedCaId}
                onChange={(e) => setPendingCaSwitch({ ...pendingCaSwitch, selectedCaId: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-[#cde0d3] bg-white text-stone-900 font-semibold outline-none"
              >
                {pendingCaSwitch.accounts.map((ca: any) => (
                  <option key={ca._id} value={ca._id}>
                    {ca.label || 'CA'} ({ca.accountNumber || ''}) — Bal ₹{Number(ca.balance || 0).toLocaleString('en-IN')}
                  </option>
                ))}
              </select>
              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#cde0d3]">
                <button
                  type="button"
                  onClick={() => setPendingCaSwitch(null)}
                  className="px-4 py-2 border border-[#cde0d3] rounded-xl font-bold text-stone-700 hover:bg-[#edf5ef] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={updateMasterPaymentMutation.isPending || !pendingCaSwitch.selectedCaId}
                  onClick={async () => {
                    await updateMasterPaymentMutation.mutateAsync({
                      id: pendingCaSwitch.payment._id,
                      data: { paymentMethod: 'BANK_TRANSFER', currentAccountId: pendingCaSwitch.selectedCaId }
                    });
                    setPendingCaSwitch(null);
                  }}
                  className="px-4 py-2 bg-[#163322] hover:bg-black text-amber-300 font-bold rounded-xl shadow-xs disabled:opacity-50 cursor-pointer"
                >
                  {updateMasterPaymentMutation.isPending ? 'Saving...' : 'Confirm Bank Transfer CA'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {/* Duplicate Customer Merge Modal */}
      {isMergeModalOpen && (() => {
        const mergeSourceCandidates = mergeSourceData?.customers || [];
        const mergeTargetCandidates = mergeTargetData?.customers || [];
        const selectedSource = mergeSourceCustomer || mergeSourceCandidates.find((c: any) => c._id === mergeSourceId);
        const selectedTarget = mergeTargetCustomer || mergeTargetCandidates.find((c: any) => c._id === mergeTargetId);
        const sourceMatches = mergeSourceCandidates.filter((c: any) => c._id !== mergeTargetId);
        const targetMatches = mergeTargetCandidates.filter((c: any) => c._id !== mergeSourceId);
        const crossBranchSelected =
          selectedSource &&
          selectedTarget &&
          extractBranchId(selectedSource.branchId) !== extractBranchId(selectedTarget.branchId);

        const closeMergeModal = () => {
          setIsMergeModalOpen(false);
          setMergeSourceSearch('');
          setMergeTargetSearch('');
          setShowMergeSourceList(false);
          setShowMergeTargetList(false);
        };

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/70 p-4">
            <div className="bg-white rounded-2xl max-w-lg w-full max-h-[92vh] overflow-y-auto p-6 space-y-4 shadow-2xl border border-[#cde0d3] text-xs">
              <div className="flex items-center justify-between border-b border-[#cde0d3] pb-3">
                <div>
                  <h3 className="text-base font-black text-stone-900 flex items-center gap-2">
                    <GitMerge className="w-5 h-5 text-amber-700" />
                    <span>Duplicate Customer Merge</span>
                  </h3>
                  <p className="text-xs text-stone-500 font-medium mt-0.5">
                    Search by name, CUS ID, phone, area, or Aadhaar to consolidate a duplicate customer into a primary profile.
                  </p>
                </div>
                <button type="button" onClick={closeMergeModal} className="p-1 text-stone-400 hover:text-stone-700 cursor-pointer">
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="space-y-3">
                <div className="relative">
                  <label className="block font-bold text-stone-800 mb-1">
                    1. Duplicate Customer to Merge (Source — will be removed) *
                  </label>
                  {selectedSource ? (
                    <div className="flex items-center justify-between gap-2 px-3 py-2 bg-rose-50 border border-rose-300 rounded-xl">
                      <div className="min-w-0">
                        <p className="font-black text-rose-950 truncate">
                          {selectedSource.name} <span className="font-mono font-bold text-rose-700" title={selectedSource.customerId}>({formatShortCustomerId(selectedSource.customerId)})</span>
                        </p>
                        <p className="text-[11px] text-rose-800 truncate">
                          {selectedSource.phone || 'No phone'} • {selectedSource.area || 'No Area'}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setMergeSourceId('');
                          setMergeSourceCustomer(null);
                          setMergeSourceSearch('');
                          setShowMergeSourceList(true);
                        }}
                        className="p-1 rounded-lg text-rose-700 hover:bg-rose-100 cursor-pointer shrink-0"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  ) : (
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-stone-400 absolute left-3 top-2.5 pointer-events-none" />
                      <input
                        type="text"
                        value={mergeSourceSearch}
                        onFocus={() => {
                          setShowMergeSourceList(true);
                          setShowMergeTargetList(false);
                        }}
                        onChange={(e) => {
                          setMergeSourceSearch(e.target.value);
                          setShowMergeSourceList(true);
                        }}
                        placeholder="Search duplicate customer (name, CUS ID, phone, area)..."
                        className="w-full pl-8 pr-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-semibold text-stone-900 focus:outline-none focus:border-emerald-700"
                      />
                      {showMergeSourceList && (
                        <div className="mt-1 max-h-48 overflow-y-auto bg-white border border-[#cde0d3] rounded-xl shadow-lg divide-y divide-stone-100 z-20 relative">
                          {isMergeSourceFetching && sourceMatches.length === 0 ? (
                            <div className="px-3 py-2.5 text-stone-400 italic">Searching customers...</div>
                          ) : sourceMatches.length === 0 ? (
                            <div className="px-3 py-2.5 text-stone-400 italic">No matching customers found.</div>
                          ) : (
                            sourceMatches.map((c: any) => (
                              <button
                                key={c._id}
                                type="button"
                                onClick={() => {
                                  setMergeSourceId(c._id);
                                  setMergeSourceCustomer(c);
                                  setMergeSourceSearch('');
                                  setShowMergeSourceList(false);
                                }}
                                className="w-full text-left px-3 py-2 hover:bg-amber-50 transition cursor-pointer flex items-center justify-between gap-2"
                              >
                                <div className="min-w-0">
                                  <span className="font-bold text-stone-900 block truncate">
                                    {c.name} <span className="font-mono text-amber-800" title={c.customerId}>({formatShortCustomerId(c.customerId)})</span>
                                  </span>
                                  <span className="text-[10px] text-stone-500 block truncate">
                                    {c.phone || 'no phone'} • {c.area || 'No Area'}
                                  </span>
                                </div>
                              </button>
                            ))
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className="relative">
                  <label className="block font-bold text-stone-800 mb-1">
                    2. Primary Customer Profile to Keep (Target — will inherit all loans) *
                  </label>
                  {selectedTarget ? (
                    <div className="flex items-center justify-between gap-2 px-3 py-2 bg-emerald-50 border border-emerald-300 rounded-xl">
                      <div className="min-w-0">
                        <p className="font-black text-emerald-950 truncate">
                          {selectedTarget.name} <span className="font-mono font-bold text-emerald-700" title={selectedTarget.customerId}>({formatShortCustomerId(selectedTarget.customerId)})</span>
                        </p>
                        <p className="text-[11px] text-emerald-800 truncate">
                          {selectedTarget.phone || 'No phone'} • {selectedTarget.area || 'No Area'}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setMergeTargetId('');
                          setMergeTargetCustomer(null);
                          setMergeTargetSearch('');
                          setShowMergeTargetList(true);
                        }}
                        className="p-1 rounded-lg text-emerald-700 hover:bg-emerald-100 cursor-pointer shrink-0"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  ) : (
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-stone-400 absolute left-3 top-2.5 pointer-events-none" />
                      <input
                        type="text"
                        value={mergeTargetSearch}
                        onFocus={() => {
                          setShowMergeTargetList(true);
                          setShowMergeSourceList(false);
                        }}
                        onChange={(e) => {
                          setMergeTargetSearch(e.target.value);
                          setShowMergeTargetList(true);
                        }}
                        placeholder="Search primary customer to keep (name, CUS ID, phone, area)..."
                        className="w-full pl-8 pr-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-semibold text-stone-900 focus:outline-none focus:border-emerald-700"
                      />
                      {showMergeTargetList && (
                        <div className="mt-1 max-h-48 overflow-y-auto bg-white border border-[#cde0d3] rounded-xl shadow-lg divide-y divide-stone-100 z-20 relative">
                          {isMergeTargetFetching && targetMatches.length === 0 ? (
                            <div className="px-3 py-2.5 text-stone-400 italic">Searching customers...</div>
                          ) : targetMatches.length === 0 ? (
                            <div className="px-3 py-2.5 text-stone-400 italic">No matching customers found.</div>
                          ) : (
                            targetMatches.map((c: any) => (
                              <button
                                key={c._id}
                                type="button"
                                onClick={() => {
                                  setMergeTargetId(c._id);
                                  setMergeTargetCustomer(c);
                                  setMergeTargetSearch('');
                                  setShowMergeTargetList(false);
                                }}
                                className="w-full text-left px-3 py-2 hover:bg-emerald-50 transition cursor-pointer flex items-center justify-between gap-2"
                              >
                                <div className="min-w-0">
                                  <span className="font-bold text-stone-900 block truncate">
                                    {c.name} <span className="font-mono text-emerald-800" title={c.customerId}>({formatShortCustomerId(c.customerId)})</span>
                                  </span>
                                  <span className="text-[10px] text-stone-500 block truncate">
                                    {c.phone || 'no phone'} • {c.area || 'No Area'}
                                  </span>
                                </div>
                              </button>
                            ))
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {crossBranchSelected && (
                  <div className="p-2.5 bg-rose-50 border border-rose-300 rounded-xl text-rose-800 font-bold">
                    Cannot merge customers from different branches. Please select both customers from the same branch.
                  </div>
                )}

                <div className="p-3 bg-amber-50 rounded-xl border border-amber-200 text-stone-700 space-y-1">
                  <p className="font-bold text-amber-900 flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-700" />
                    <span>Merge Behavior:</span>
                  </p>
                  <p>• All past and active loans, installments, payments &amp; missing KYC fields transfer safely to the target profile.</p>
                  <p>• Loan cycles are chronologically sequenced by disbursed date (Cycle 1, Cycle 2, etc.).</p>
                  <p>• The source customer ID will be permanently removed after consolidation.</p>
                </div>

                <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#cde0d3]">
                  <button
                    type="button"
                    onClick={closeMergeModal}
                    className="px-4 py-2 border border-[#cde0d3] rounded-xl font-bold text-stone-700 hover:bg-[#edf5ef] cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={mergeCustMutation.isPending || !mergeSourceId || !mergeTargetId || mergeSourceId === mergeTargetId || Boolean(crossBranchSelected)}
                    onClick={async () => {
                      const srcName = selectedSource?.name || 'Source Customer';
                      const srcCode = selectedSource?.customerId ? formatShortCustomerId(selectedSource.customerId) : mergeSourceId;
                      const tgtName = selectedTarget?.name || 'Target Customer';
                      const tgtCode = selectedTarget?.customerId ? formatShortCustomerId(selectedTarget.customerId) : mergeTargetId;
                      const ok = await uiConfirm({
                        title: 'Permanently Merge Duplicate Customer?',
                        subtitle: `${srcName} (${srcCode}) → ${tgtName} (${tgtCode})`,
                        message: `Are you sure you want to merge ${srcName} (${srcCode}) into ${tgtName} (${tgtCode})?`,
                        details: 'All loans, installments, payments & KYC fields transfer to the primary profile and the duplicate customer ID will be permanently deleted.',
                        tone: 'danger',
                        confirmLabel: 'Yes, Merge & Delete Duplicate'
                      });
                      if (!ok) return;
                      mergeCustMutation.mutate({
                        sourceCustomerId: mergeSourceId,
                        targetCustomerId: mergeTargetId
                      });
                    }}
                    className="px-5 py-2 bg-[#163322] hover:bg-black text-amber-300 font-bold rounded-xl shadow-xs disabled:opacity-50 cursor-pointer"
                  >
                    {mergeCustMutation.isPending ? 'Merging...' : 'Confirm & Consolidate Profiles'}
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
export default MasterData;
